/**
 * Scheduled meetings: create for later, list, change the time, survive a
 * restart, wait before the start, start by the host, cancel, and expire.
 *
 *   npx tsx scripts/schedule-test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { io } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import type { SessionInfo, Welcome } from '../packages/protocol/src/index.ts';

const PORT = 4110;
const D1_PORT = 8810;
const URL_ = `http://localhost:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = {
  ...process.env,
  PORT: String(PORT),
  CLOUDFLARE_API_BASE: `http://localhost:${D1_PORT}`,
  CLOUDFLARE_ACCOUNT_ID: 'test',
  CLOUDFLARE_D1_DATABASE_ID: 'test',
  CLOUDFLARE_API_TOKEN: 'test',
  ERASE_AFTER_END_SECONDS: '2',
};

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) fails++;
};

function startServer(): Promise<ChildProcess> {
  const p = spawn('node', ['--import', 'tsx', 'apps/server/src/index.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr!.on('data', (d) => process.stderr.write(`  [server] ${d}`));
  return new Promise((resolve) => {
    p.stdout!.on('data', (d: Buffer) => {
      if (/server on :/.test(d.toString())) resolve(p);
    });
  });
}
const stop = (p: ChildProcess) => new Promise<void>((r) => (p.once('exit', () => r()), p.kill('SIGTERM')));

const host = { uid: 'host-a', name: 'Ms. Planner' };
const other = { uid: 'host-b', name: 'Someone Else' };
const hdr = (u: { uid: string; name: string }) => ({ 'Content-Type': 'application/json', 'X-Dev-User': encodeURIComponent(JSON.stringify(u)) });
const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${URL_}${path}`, init);
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
};
const d1 = (sql: string, params: unknown[] = []) =>
  fetch(`http://localhost:${D1_PORT}/client/v4/accounts/t/d1/database/t/query`, {
    method: 'POST',
    headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  }).then((r) => r.json() as Promise<{ result: { results: any[] }[] }>).then((b) => b.result[0].results);

/** Connect a participant; resolves with 'welcome' or the server's error message. */
function guest(s: SessionInfo, name = 'Ali'): Promise<string> {
  return new Promise((resolve) => {
    const sock = io(URL_, {
      parser: msgpackParser,
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId: s.id, code: s.code, guest: { key: `key-${name}-${'x'.repeat(20)}`, name }, clientId: name },
    });
    sock.on('welcome', (w: Welcome) => {
      resolve(`welcome:${w.session.state}`);
      setTimeout(() => sock.close(), 200);
    });
    sock.on('connect_error', (e) => {
      resolve(e.message);
      sock.close();
    });
  });
}
function hostSocket(s: SessionInfo): Promise<{ w: Welcome; close: () => void }> {
  return new Promise((resolve, reject) => {
    const sock = io(URL_, { parser: msgpackParser, transports: ['websocket'], reconnection: false, auth: { sessionId: s.id, dev: host, clientId: 'host' } });
    sock.on('welcome', (w: Welcome) => resolve({ w, close: () => sock.close() }));
    sock.on('connect_error', (e) => reject(e));
  });
}

async function main() {
  const d1p = spawn('node', ['scripts/d1-local.mjs', String(D1_PORT)], { stdio: 'ignore' });
  await sleep(600);
  let server = await startServer();
  try {
    const hour = 3600_000;
    const startsAt = Math.ceil((Date.now() + 2 * hour) / 60_000) * 60_000;

    // Validation
    let r = await api('/api/sessions', { method: 'POST', headers: hdr(host), body: JSON.stringify({ subject: 'X', kind: 'class', startsAt: Date.now() - hour, duration: 60 }) });
    check(r.status === 400 && /passed/.test(r.body.error), 'a time in the past is refused');
    r = await api('/api/sessions', { method: 'POST', headers: hdr(host), body: JSON.stringify({ subject: 'X', kind: 'class', startsAt, duration: 7 }) });
    check(r.status === 400, 'an odd duration is refused');
    r = await api('/api/sessions', { method: 'POST', headers: hdr(host), body: JSON.stringify({ subject: 'X', kind: 'class', startsAt: Date.now() + 200 * 24 * hour, duration: 60 }) });
    check(r.status === 400, 'more than 90 days ahead is refused');

    // Schedule a class for later
    r = await api('/api/sessions', { method: 'POST', headers: hdr(host), body: JSON.stringify({ subject: 'Physics', topic: 'Heat', kind: 'class', size: 60, startsAt, duration: 90 }) });
    const cls = r.body.session as SessionInfo;
    check(r.status === 200 && cls.state === 'scheduled' && cls.startsAt === startsAt && cls.expiresAt === startsAt + 90 * 60_000, 'scheduled for later, with its end time');

    r = await api('/api/sessions/mine', { headers: hdr(host) });
    check(r.body.sessions?.some((s: SessionInfo) => s.id === cls.id), 'it is in the host’s list');
    r = await api('/api/sessions/mine', { headers: hdr(other) });
    check(!r.body.sessions?.some((s: SessionInfo) => s.id === cls.id), 'not in anyone else’s list');

    r = await api(`/api/join/${cls.code}`);
    check(r.status === 200 && r.body.session.state === 'scheduled' && typeof r.body.now === 'number', 'the join page sees “not started yet” and the time');

    check(/NOT_STARTED/.test(await guest(cls)), 'a participant can’t get in before it starts');

    // Change the time
    const later = startsAt + hour;
    r = await api(`/api/sessions/${cls.id}`, { method: 'PATCH', headers: hdr(other), body: JSON.stringify({ startsAt: later, duration: 60 }) });
    check(r.status === 403, 'only the host can change it');
    r = await api(`/api/sessions/${cls.id}`, { method: 'PATCH', headers: hdr(host), body: JSON.stringify({ startsAt: later, duration: 60 }) });
    check(r.status === 200 && r.body.session.startsAt === later && r.body.session.expiresAt === later + hour, 'the host moves it an hour later');

    // A second one to cancel
    r = await api('/api/sessions', { method: 'POST', headers: hdr(host), body: JSON.stringify({ subject: 'Staff meeting', kind: 'meeting', startsAt, duration: 30 }) });
    const meet = r.body.session as SessionInfo;

    // Restart: scheduled meetings are kept
    await sleep(800); // fire-and-forget writes land
    await stop(server);
    server = await startServer();
    r = await api(`/api/join/${cls.code}`);
    check(r.status === 200 && r.body.session.state === 'scheduled' && r.body.session.startsAt === later, 'after a server restart it is still scheduled, at the new time');
    r = await api('/api/sessions/mine', { headers: hdr(host) });
    check(r.body.sessions?.length === 2, 'both meetings are back in the host’s list');

    // Cancel
    r = await api(`/api/sessions/${meet.id}`, { method: 'DELETE', headers: hdr(other) });
    check(r.status === 403, 'only the host can cancel');
    r = await api(`/api/sessions/${meet.id}`, { method: 'DELETE', headers: hdr(host) });
    r = await api(`/api/join/${meet.code}`);
    check(r.status === 410 && r.body.gone === 'cancelled' && /cancelled/.test(r.body.error), 'a cancelled meeting says so');

    // The host starts it early
    const h = await hostSocket(cls);
    check(h.w.session.state === 'live' && h.w.role === 'teacher', 'the host opening it starts it');
    r = await api(`/api/join/${cls.code}`);
    check(r.body.session.state === 'live', 'the join page now sees it live');
    check((await guest(cls)) === 'welcome:live', 'participants get in once it has started');
    r = await api(`/api/sessions/${cls.id}`, { method: 'PATCH', headers: hdr(host), body: JSON.stringify({ startsAt: later, duration: 60 }) });
    check(r.status === 409, 'a started meeting’s time can’t change');
    await sleep(500);
    const row = await d1(`SELECT status FROM class_sessions WHERE id = ?`, [cls.id]);
    check(row[0]?.status === 'live', 'saved as live in the database');
    h.close();

    // Instant meetings are unchanged
    r = await api('/api/sessions', { method: 'POST', headers: hdr(host), body: JSON.stringify({ subject: 'Quick chat', kind: 'meeting' }) });
    const now = r.body.session as SessionInfo;
    check(now.state === 'live' && !now.expiresAt, 'Start now still starts straight away');
    check((await guest(now)) === 'welcome:live', 'and people can join it at once');

    // Expiry: one whose time has passed is gone after a restart, and erased
    r = await api('/api/sessions', { method: 'POST', headers: hdr(host), body: JSON.stringify({ subject: 'Missed', kind: 'class', startsAt, duration: 30 }) });
    const missed = r.body.session as SessionInfo;
    await sleep(800);
    await d1(`UPDATE session_schedule SET starts_at = ?, expires_at = ? WHERE session_id = ?`, [Date.now() - 2 * hour, Date.now() - hour, missed.id]);
    await stop(server);
    server = await startServer();
    r = await api(`/api/join/${missed.code}`);
    check(r.status === 404 || r.status === 410, 'an expired link no longer works');
    await sleep(500);
    const left = await d1(`SELECT id FROM class_sessions WHERE id = ?`, [missed.id]);
    const sched = await d1(`SELECT session_id FROM session_schedule WHERE session_id = ?`, [missed.id]);
    check(left.length === 0 && sched.length === 0, 'and nothing of it is kept');
    r = await api(`/api/join/${cls.code}`);
    check(r.status === 200 && r.body.session.state === 'live', 'the started class is still running');
  } finally {
    await stop(server);
    d1p.kill();
  }
  console.log(fails ? `\n${fails} failed` : '\nAll scheduling checks passed');
  process.exit(fails ? 1 : 0);
}

void main();
