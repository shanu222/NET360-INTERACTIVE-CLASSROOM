/**
 * Reporting, and removing people, against a local stand-in for D1.
 *
 *   npx tsx scripts/safety-test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import type { ChatMessage, PersonPublic, RemovedPerson, SessionInfo, Welcome } from '../packages/protocol/src/index.ts';

const PORT = 4130;
const D1 = 8830;
const URL_ = `http://localhost:${PORT}`;
const KEY = 'test-admin-key';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = {
  ...process.env,
  PORT: String(PORT),
  FIREBASE_PROJECT_ID: '',
  CLOUDFLARE_API_BASE: `http://localhost:${D1}`,
  CLOUDFLARE_ACCOUNT_ID: 'test',
  CLOUDFLARE_D1_DATABASE_ID: 'test',
  CLOUDFLARE_API_TOKEN: 'test',
  ADMIN_API_KEY_SHA256: createHash('sha256').update(KEY).digest('hex'),
  ERASE_AFTER_END_SECONDS: '1',
};
let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) fails++;
};
function startServer(): Promise<ChildProcess> {
  const p = spawn('node', ['--import', 'tsx', 'apps/server/src/index.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr!.on('data', (d) => process.stderr.write(`  [server] ${d}`));
  return new Promise((ok) => p.stdout!.on('data', (d: Buffer) => void (/server on :/.test(d.toString()) && ok(p))));
}
const stop = (p: ChildProcess) => new Promise<void>((r) => (p.once('exit', () => r()), p.kill('SIGTERM')));

interface Screen { sock: Socket; w?: Welcome; error?: string; chats: ChatMessage[]; people: PersonPublic[]; removed: RemovedPerson[]; fail?: string; closed: boolean }
const open: Socket[] = [];
function join(s: SessionInfo, auth: object): Promise<Screen> {
  return new Promise((ok) => {
    const sock = io(URL_, { parser: msgpackParser, transports: ['websocket'], reconnection: false, auth: { sessionId: s.id, clientId: Math.random().toString(36), ...auth } });
    open.push(sock);
    const me: Screen = { sock, chats: [], people: [], removed: [], closed: false };
    sock.on('chat', (m: ChatMessage) => me.chats.push(m));
    sock.on('people', (p: PersonPublic[]) => (me.people = p));
    sock.on('removed', (r: RemovedPerson[]) => (me.removed = r));
    sock.on('fail', (m: string) => (me.fail = m));
    sock.on('disconnect', () => (me.closed = true));
    sock.on('welcome', (w: Welcome) => ok(Object.assign(me, { w })));
    sock.on('connect_error', (e) => ok(Object.assign(me, { error: e.message })));
  });
}
const guest = (s: SessionInfo, n: number) => join(s, { code: s.code, guest: { key: `guest-key-${String(n).padStart(8, '0')}`, name: `Guest ${n}` } });
const report = (x: Screen, r: object) => x.sock.timeout(4000).emitWithAck('report', r) as Promise<{ ok?: true; error?: string }>;
const admin = async (path: string, init: RequestInit = {}, key = KEY) => {
  const r = await fetch(`${URL_}/api/admin/reports${path}`, { ...init, headers: { 'Content-Type': 'application/json', 'x-rtl-admin-key': key } });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
};

async function main() {
  const d1 = spawn('node', ['scripts/d1-local.mjs', String(D1)], { stdio: 'ignore' });
  await sleep(600);
  let server = await startServer();
  try {
    const t = { uid: 't', name: 'Host T' };
    const res = await fetch(`${URL_}/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dev-User': encodeURIComponent(JSON.stringify(t)) }, body: JSON.stringify({ subject: 'Safety', kind: 'meeting' }) });
    const s = ((await res.json()) as any).session as SessionInfo;
    const host = await join(s, { dev: t });
    const [a, b] = [await guest(s, 1), await guest(s, 2)];
    const [aid, bid] = [a.w!.me.uid, b.w!.me.uid];
    a.sock.emit('chat', { text: 'something nasty' });
    await sleep(300);
    const nasty = host.chats.find((m) => m.text === 'something nasty')!;

    console.log('— reporting');
    check(Boolean((await report(b, { about: 'host', reason: 'Harassment or bullying', note: 'rude' })).ok), 'a participant can report the host');
    check(Boolean((await report(b, { about: 'content', reason: 'Sexual content' })).ok), 'or what is being shown');
    check(Boolean((await report(b, { about: aid, reason: 'Spam or scam' })).ok), 'or another participant');
    check(Boolean((await report(host, { about: '', messageId: nasty.id, reason: 'Hate or threats' })).ok), 'the host can report a message');
    check(Boolean((await report(b, { about: '', messageId: nasty.id, reason: 'Hate or threats' })).error), 'nobody can report a private message they weren’t sent');
    check(Boolean((await report(b, { about: bid, reason: 'Spam or scam' })).error), 'or themselves');
    check(Boolean((await report(b, { about: 'host', reason: 'made up' })).error), 'a reason from the list is needed');
    check((await admin('', {}, 'wrong')).status === 401 && (await admin('', {}, '')).status === 401, 'reports can’t be read without the admin key');

    console.log('— removing');
    b.sock.emit('removePerson', aid);
    await sleep(300);
    check(!a.closed && !a.fail, 'a participant can’t remove anyone');
    host.sock.emit('removePerson', aid);
    await sleep(100);
    const before = host.chats.length;
    a.sock.emit('chat', { text: 'one last word' });
    await sleep(900);
    check(/removed/.test(a.fail ?? '') && a.closed, 'the host can: the person is told, and disconnected');
    check(host.chats.length === before, 'nothing they send afterwards gets through');
    check(!b.people.some((p) => p.uid === aid) && b.people.some((p) => p.uid === bid), 'they leave the room; the others stay');
    check(host.removed.some((r) => r.uid === aid && r.name === 'Guest 1'), 'the host sees who was removed');
    check(/removed/.test((await guest(s, 1)).error ?? ''), 'they can’t come back with the code');
    check(Boolean((await report(host, { about: aid, reason: 'Hate or threats' })).ok), 'the host can still report them');
    const tok = await fetch(`${URL_}/api/sessions/${s.id}/media-token`, { method: 'POST', headers: { 'X-Dev-User': encodeURIComponent(JSON.stringify({ uid: 'stranger', name: 'Stranger' })) } });
    check(tok.status === 403, 'someone who never joined can’t get into the audio');

    console.log('— after a server restart');
    for (const x of [host, b]) x.sock.close();
    await stop(server);
    server = await startServer();
    check(/removed/.test((await guest(s, 1)).error ?? ''), 'a removed person is still kept out');
    const host2 = await join(s, { dev: t });
    await sleep(200);
    check(host2.removed.length === 1, 'and the host still sees them in the list');
    host2.sock.emit('allowBack', aid);
    await sleep(300);
    check(Boolean((await guest(s, 1)).w) && host2.removed.length === 0, 'the host can let them back in');

    console.log('— looking into reports');
    host2.sock.emit('end');
    await sleep(2500);
    const list = (await admin('')).body.reports as any[];
    check(list.length === 5, `reports outlive the meeting (${list.length}/5)`);
    const msg = list.find((r) => r.message);
    check(msg?.message === 'something nasty' && msg.about_name === 'Guest 1' && msg.from_name === 'Host T', 'a reported message keeps its text and who wrote it');
    await admin(`/${msg.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done', outcome: 'Warned' }) });
    check((await admin('')).body.reports.length === 4 && (await admin('?status=done')).body.reports[0]?.outcome === 'Warned', 'a report can be closed with what was done');
  } finally {
    for (const x of open) x.close();
    await stop(server);
    d1.kill();
  }
  console.log(fails ? `\n${fails} failed` : '\nAll passed');
  process.exit(fails ? 1 : 0);
}
void main();
