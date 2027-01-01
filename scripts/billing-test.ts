/**
 * Plans, the free class and the backup audio server, against local stand-ins:
 * D1 (scripts/d1-local.mjs), RevenueCat and two LiveKit servers.
 *
 *   npx tsx scripts/billing-test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { io, type Socket } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import type { BillingState, SessionInfo, Welcome } from '../packages/protocol/src/index.ts';

const PORT = 4120;
const D1 = 8820;
const RC = 8821;
const LK = [8822, 8823];
const URL_ = `http://localhost:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = {
  ...process.env,
  PORT: String(PORT),
  FIREBASE_PROJECT_ID: '',
  CLOUDFLARE_API_BASE: `http://localhost:${D1}`,
  CLOUDFLARE_ACCOUNT_ID: 'test',
  CLOUDFLARE_D1_DATABASE_ID: 'test',
  CLOUDFLARE_API_TOKEN: 'test',
  REVENUECAT_API_BASE: `http://localhost:${RC}`,
  REVENUECAT_SECRET_KEY: 'sk_test',
  REVENUECAT_WEBHOOK_AUTH: 'Bearer hook',
  BILLING_ENFORCE: '1',
  LIVEKIT_URL: `ws://localhost:${LK[0]}`,
  LIVEKIT_API_KEY: 'main',
  LIVEKIT_API_SECRET: 'x'.repeat(32),
  LIVEKIT_BACKUP_URL: `ws://localhost:${LK[1]}`,
  LIVEKIT_BACKUP_API_KEY: 'backup',
  LIVEKIT_BACKUP_API_SECRET: 'y'.repeat(32),
  MEDIA_CHECK_SECONDS: '1',
  ERASE_AFTER_END_SECONDS: '1',
};

let fails = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) fails++;
};

/* ---------- stand-ins ---------- */
const paid = new Map<string, { plan: string; until: number }>();
let rcDown = false;
const listen = (s: Server, port: number) => new Promise<void>((r) => s.listen(port, () => r()));
const revenuecat = createServer((req, res) => {
  if (rcDown || req.headers.authorization !== 'Bearer sk_test') return void res.writeHead(rcDown ? 500 : 401).end();
  const p = paid.get(decodeURIComponent(req.url!.split('/').pop()!));
  const expires_date = p ? new Date(p.until).toISOString() : null;
  const id = `meeto360_${p?.plan}`;
  const subscriber = p
    ? { entitlements: { [p.plan]: { expires_date, product_identifier: id } }, subscriptions: { [id]: { expires_date, unsubscribe_detected_at: null } } }
    : { entitlements: {}, subscriptions: {} };
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ subscriber }));
});
const livekit = () => createServer((_req, res) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"rooms":[],"participants":[]}'));

function startServer(): Promise<ChildProcess> {
  const p = spawn('node', ['--import', 'tsx', 'apps/server/src/index.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr!.on('data', (d) => process.stderr.write(`  [server] ${d}`));
  return new Promise((ok) => p.stdout!.on('data', (d: Buffer) => void (/server on :/.test(d.toString()) && ok(p))));
}
const stop = (p: ChildProcess) => new Promise<void>((r) => (p.once('exit', () => r()), p.kill('SIGTERM')));

/* ---------- people ---------- */
const host = (n: string) => ({ uid: n, name: `Host ${n}` });
const hdr = (u: { uid: string; name: string }) => ({ 'Content-Type': 'application/json', 'X-Dev-User': encodeURIComponent(JSON.stringify(u)) });
const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${URL_}${path}`, init);
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
};
const create = (u: ReturnType<typeof host>, more: object = {}) =>
  api('/api/sessions', { method: 'POST', headers: hdr(u), body: JSON.stringify({ subject: 'Test', kind: 'class', size: 40, ...more }) });
const billing = async (u: ReturnType<typeof host>) => (await api('/api/billing', { headers: hdr(u) })).body as BillingState;
const hook = (event: object, key = 'Bearer hook') =>
  api('/api/billing/revenuecat', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: key }, body: JSON.stringify({ event }) });
const sql = (q: string) =>
  fetch(`http://localhost:${D1}/client/v4/accounts/t/d1/database/t/query`, {
    method: 'POST',
    headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: q, params: [] }),
  });
const open: Socket[] = [];
function join(s: SessionInfo, auth: object): Promise<{ w?: Welcome; error?: string; sock: Socket }> {
  return new Promise((ok) => {
    const sock = io(URL_, { parser: msgpackParser, transports: ['websocket'], reconnection: false, auth: { sessionId: s.id, clientId: Math.random().toString(36), ...auth } });
    open.push(sock);
    sock.on('welcome', (w: Welcome) => ok({ w, sock }));
    sock.on('connect_error', (e) => ok({ error: e.message, sock }));
  });
}
const guest = (s: SessionInfo, n: number) => join(s, { code: s.code, guest: { key: `guest-key-${String(n).padStart(8, '0')}`, name: `Guest ${n}` } });
const media = (sock: Socket) => new Promise<any>((ok) => sock.emit('mediaJoin', ok));
/** The next event of a kind, or undefined if none comes in time. */
const next = (sock: Socket, ev: string, ms = 6000) =>
  new Promise<unknown>((ok) => {
    const t = setTimeout(() => ok(undefined), ms);
    sock.once(ev, (v: unknown) => {
      clearTimeout(t);
      ok(v ?? true);
    });
  });

async function main() {
  const d1 = spawn('node', ['scripts/d1-local.mjs', String(D1)], { stdio: 'ignore' });
  const lk = [livekit(), livekit()];
  await Promise.all([listen(revenuecat, RC), listen(lk[0], LK[0]), listen(lk[1], LK[1]), sleep(600)]);
  let server = await startServer();
  try {
    console.log('— the free class');
    const a = host('a');
    check((await create(a, { size: 60 })).status === 402, 'a free host can’t choose more than 40');
    const at = Date.now() + 3600_000;
    check((await create(a, { startsAt: at, duration: 90 })).status === 402, 'or schedule more than 60 minutes');
    const r = await create(a, { startsAt: at, duration: 60 });
    check(r.status === 200, 'a 60-minute free class can be scheduled');
    const longer = await api(`/api/sessions/${r.body.session.id}`, { method: 'PATCH', headers: hdr(a), body: JSON.stringify({ startsAt: at, duration: 120 }) });
    check(longer.status === 402, 'and can’t be stretched afterwards');
    check((await create(a)).status === 402, 'a second one is refused');
    await api(`/api/sessions/${r.body.session.id}`, { method: 'DELETE', headers: hdr(a) });
    await sleep(300);
    const three = await Promise.all([create(a), create(a), create(a)]);
    check(three.filter((x) => x.status === 200).length === 1, 'cancelled before it started: given back, and only one of three at once gets it');
    const free = three.find((x) => x.status === 200)!.body.session as SessionInfo;
    check(free.maxPeople === 40 && free.maxMinutes === 60, 'it runs under the free limits');

    console.log('— limits while it runs');
    const full = await Promise.all(Array.from({ length: 40 }, (_, i) => guest(free, i)));
    check(full.every((x) => x.w), '40 people get in');
    check(/full/.test((await guest(free, 99)).error ?? ''), 'the 41st is told it is full');
    await sleep(500);
    await stop(server);
    await sql(`UPDATE class_sessions SET started_at = ${Date.now() - 51 * 60_000} WHERE id = '${free.id}'`);
    server = await startServer();
    const h = await join(free, { dev: a });
    check(h.w?.session.maxMinutes === 60, 'the limits survive a server restart');
    check(/minutes left/.test(String(await next(h.sock, 'notice'))), 'everyone is warned before the time is up');

    console.log('— buying a plan');
    paid.set('dev:a', { plan: 'pro', until: Date.now() + 30 * 86400_000 });
    check((await hook({ app_user_id: 'dev:a' }, 'wrong')).status === 401, 'a webhook without the key is refused');
    const lifted = next(h.sock, 'notice');
    const bought = await hook({ type: 'INITIAL_PURCHASE', app_user_id: 'dev:a' });
    check(bought.status === 200 && /lifted/.test(String(await lifted)), 'buying a plan lifts the limit of the running class');
    await Promise.all(Array.from({ length: 41 }, (_, i) => guest(free, i)));
    check(Boolean((await guest(free, 99)).w), 'and lets more people in');
    const b = await billing(a);
    check(b.plan === 'pro' && b.renews && b.freeUsed, 'the website sees the plan bought in the app');
    check((await create(a, { size: 150 })).status === 200, 'Pro: a class of 150');
    check((await create(a, { size: 300 })).status === 402, 'Pro: not 300');
    await hook({ type: 'INITIAL_PURCHASE', app_user_id: 'dev:zz', product_id: 'meeto360_campus' });
    check((await billing(host('zz'))).plan === null, 'a webhook alone can’t give anyone a plan');

    rcDown = true;
    await hook({ type: 'RENEWAL', app_user_id: 'dev:a' });
    check((await create(a, { size: 150 })).status === 200, 'RevenueCat unreachable: paying hosts carry on');
    rcDown = false;
    paid.set('dev:a', { plan: 'pro', until: Date.now() - 1000 });
    await hook({ type: 'EXPIRATION', app_user_id: 'dev:a' });
    check((await create(a)).status === 402, 'after it runs out, no more classes');

    console.log('— backup audio server');
    const m = host('m');
    const cls = (await create(m)).body.session as SessionInfo;
    const t = await join(cls, { dev: m });
    const g = await guest(cls, 1);
    const first = await media(t.sock);
    check(first.server === 0 && first.url.endsWith(String(LK[0])) && (await media(g.sock)).server === 0, 'everyone starts on the main server');
    t.sock.emit('mediaFail', 0);
    check((await next(g.sock, 'mediaMove', 1500)) === undefined, 'one person’s bad connection doesn’t move the class');
    const moved = Promise.all([next(t.sock, 'mediaMove'), next(g.sock, 'mediaMove')]);
    lk[0].close();
    lk[0].closeAllConnections();
    check((await moved).every(Boolean), 'the main server goes down: everyone is told to move');
    const again = await media(g.sock);
    check(again.server === 1 && again.url.endsWith(String(LK[1])) && (await media(t.sock)).server === 1, 'and gets the backup server');
    check((await api('/api/health')).body.audioServers.map((x: any) => x.ok).join() === 'false,true', 'the health page shows which one is down');

    console.log('— deleting an account');
    check((await api('/api/me', { method: 'DELETE', headers: hdr(a) })).status === 200, 'the host’s data is erased');
    check((await billing(a)).freeUsed, 'but the free class stays used');
  } finally {
    for (const s of open) s.close();
    await stop(server);
    d1.kill();
    revenuecat.close();
    lk[1].close();
  }
  console.log(fails ? `\n${fails} failed` : '\nAll passed');
  process.exit(fails ? 1 : 0);
}
void main();
