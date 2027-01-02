import { createHash } from 'node:crypto';
import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Server, type Socket } from 'socket.io';
import msgpackParser from 'socket.io-msgpack-parser';
import type {
  BoardEvent,
  BoardEventBody,
  ChatMessage,
  AudioState,
  PresentState,
  ClientToServer,
  PersonPublic,
  RosterEntry,
  Role,
  ServerToClient,
  SocketAuth,
  Tool,
} from '@net360/protocol';
import { authMode, config, dbEnabled, epoch, mediaEnabled, originAllowed, r2Enabled } from './config.ts';
import { putObject } from './storage.ts';
import { mayTeach, userFromRequest, verifyUser } from './auth.ts';
import { store, type Session } from './store.ts';
import { checkServer, checkServers, closeRoom, kick, mediaHealth, mediaParticipants, mediaToken, otherServer, pickServer, serverName, setAllow } from './media.ts';
import { accountsIn, allowSession, billingReady, billingState, forgetHost, giveBackFree, hostPlan, webhookAllowed } from './billing.ts';
import { adminAllowed, buildReport, closeReport, listReports, saveReport } from './reports.ts';
import { dropSlides, loadSlide, saveSlide } from './slides.ts';
import { BOARD_MODES, CLASS_SIZES, DURATIONS, MAX_CLASS, MAX_SCHEDULE_AHEAD_MS, MAX_SLIDES, SLIDE_RE, planById, validRect } from '@net360/protocol';
import { migrate } from './db.ts';
import { erase, flushAll, persist, purgeOld, restoreLiveSessions, startSnapshots } from './persist.ts';
import { padKeyFor } from './passes.ts';
import { nanoid } from 'nanoid';

const app = express();
app.set('trust proxy', true); // behind Railway's proxy
app.disable('x-powered-by');

// CORS: the web app (Vercel) calls this server (Railway) from another origin.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Dev-User');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(origin && originAllowed(origin) ? 204 : 403);
  next();
});
app.use(express.json({ limit: '64kb' }));

/* ------------------------------------------------------------------ */
/* REST                                                                */
/* ------------------------------------------------------------------ */

app.get('/api/config', (_req, res) => {
  res.json({ authMode, media: mediaEnabled, billing: { ready: billingReady, androidKey: config.billing.androidKey || null, appUrl: config.billing.appUrl } });
});

/** Slide images (public, unguessable names; cached forever). */
app.get('/api/slides/:sid/:file', async (req, res) => {
  const img = `${req.params.sid}/${req.params.file}`;
  if (!SLIDE_RE.test(img)) return res.status(404).end();
  try {
    const data = await loadSlide(img);
    if (!data) return res.status(404).end();
    res.setHeader('Content-Type', 'image/jpeg');
    // Only the viewer's own browser may keep a copy (no shared caches), for the day.
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    // Boards draw slides into canvases (and the 3D room uploads them to the GPU).
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.end(data);
  } catch (e) {
    console.error('[slides] read failed:', (e as Error).message);
    res.status(502).end();
  }
});

/** What this server can do — lets you confirm a deploy picked up the latest code. */
const VERSION = (process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.SOURCE_VERSION ?? 'local').slice(0, 7);
const FEATURES = ['name-code-join', 'live-chat', 'read-receipts', 'class-audio', 'screen-share', 'slides', 'round-table', 'plans', 'audio-backup', 'report-and-remove'];
app.get('/api/health', (_req, res) =>
  res.json({ ok: true, version: VERSION, features: FEATURES, epoch, db: dbEnabled, r2: r2Enabled, audio: mediaEnabled, audioServers: mediaHealth(), billing: { ready: billingReady, enforced: config.billing.enforce }, auth: authMode }),
);

/** Who is signed in, and whether they may start classes. */
app.get('/api/me', async (req, res) => {
  const user = await userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  res.json({ name: user.name, email: user.email ?? null, canTeach: mayTeach(user) });
});

/** Reports made in meetings, for the RTL team to look into. */
app.get('/api/admin/reports', async (req, res) => {
  if (!adminAllowed(req.headers['x-rtl-admin-key'])) return res.status(401).json({ error: 'Not allowed.' });
  try {
    res.json({ reports: await listReports(req.query.status === 'done' ? 'done' : 'open') });
  } catch (e) {
    console.error('[reports] list:', (e as Error).message);
    res.status(502).json({ error: 'The reports can’t be read just now.' });
  }
});
app.patch('/api/admin/reports/:id', async (req, res) => {
  if (!adminAllowed(req.headers['x-rtl-admin-key'])) return res.status(401).json({ error: 'Not allowed.' });
  try {
    await closeReport(req.params.id, req.body?.status === 'open' ? 'open' : 'done', String(req.body?.outcome ?? '').slice(0, 1000));
    res.json({ ok: true });
  } catch (e) {
    console.error('[reports] update:', (e as Error).message);
    res.status(502).json({ error: 'That couldn’t be saved just now.' });
  }
});

/** Start a class. */
app.post('/api/sessions', async (req, res) => {
  const user = await userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'Sign in to create a meeting or class.' });
  if (!mayTeach(user)) return res.status(403).json({ error: 'This account is not allowed to host.' });
  const subject = String(req.body?.subject ?? '').trim().slice(0, 80) || `${user.name}’s meeting`;
  const topic = String(req.body?.topic ?? '').slice(0, 120);
  const asked = Number(req.body?.size);
  const size = (CLASS_SIZES as readonly number[]).includes(asked) ? asked : CLASS_SIZES[0];
  const kind = req.body?.kind === 'class' ? 'class' : 'meeting';
  let plan: { startsAt: number; expiresAt: number } | undefined;
  if (req.body?.startsAt != null) {
    const p = planFrom(req.body);
    if ('error' in p) return res.status(400).json({ error: p.error });
    plan = p;
  }
  const id = nanoid(12);
  const ok = await allowSession(user, id, size, plan && Math.round((plan.expiresAt - plan.startsAt) / 60_000));
  if ('error' in ok) return res.status(402).json({ error: ok.error });
  const s = store.create(user, subject, topic, size, kind, plan, id);
  Object.assign(s.info, ok.limits);
  persist.sessionCreated(s);
  res.json({ session: s.info, boardKey: s.boardKey, padKey: padKeyFor(s.boardKey) });
});

/** The host's plan. */
app.get('/api/billing', async (req, res) => {
  const user = await userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  res.json(await billingState(user));
});

/** The app has just bought or restored a plan: check it now (a few times a minute at most). */
const refreshed = new Map<string, number>();
app.post('/api/billing/refresh', async (req, res) => {
  const user = await userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  const now = Date.now();
  const force = now - (refreshed.get(user.uid) ?? 0) > 3000;
  if (force) refreshed.set(user.uid, now);
  if (refreshed.size > 5000) for (const [k, t] of refreshed) if (now - t > 60_000) refreshed.delete(k);
  const state = await billingState(user, force);
  liftLimits(user.uid, state.plan);
  res.json(state);
});

/** RevenueCat tells us a purchase, renewal, cancellation or refund happened. */
app.post('/api/billing/revenuecat', async (req, res) => {
  if (!webhookAllowed(req.headers.authorization)) return res.status(401).end();
  // Its content is only a hint: what the account has is always asked from RevenueCat itself.
  for (const uid of accountsIn(req.body?.event)) liftLimits(uid, (await hostPlan(uid, true)).plan);
  res.json({ ok: true });
});

/** A host who buys a plan during a class gets its limits in that class too. */
function liftLimits(uid: string, planId: string | null) {
  const plan = planById(planId);
  if (!plan) return;
  for (const s of store.forHost(uid)) {
    const timed = s.info.maxMinutes !== undefined;
    if (!timed && (s.info.maxPeople === undefined || s.info.maxPeople >= plan.people)) continue;
    s.info.maxPeople = Math.max(plan.people, s.info.maxPeople ?? 0);
    delete s.info.maxMinutes;
    persist.limits(s);
    if (timed && s.warned.size) io.to(room(s)).emit('notice', 'The time limit has been lifted.');
  }
}

/** Delete my account: ends my meetings and erases what the server keeps about me. */
app.delete('/api/me', async (req, res) => {
  const user = await userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  for (const s of store.forHost(user.uid)) {
    if (s.info.state === 'scheduled') store.remove(s.info.id, 'cancelled');
    else endMeeting(s);
  }
  try {
    await forgetHost(user.uid);
    res.json({ ok: true });
  } catch (e) {
    console.error('[account] delete failed:', (e as Error).message);
    res.status(502).json({ error: 'Your data couldn’t be deleted just now. Please try again.' });
  }
});

/** A start time and duration from the request → when it starts and when its link expires. */
function planFrom(body: any): { startsAt: number; expiresAt: number } | { error: string } {
  const startsAt = Math.round(Number(body?.startsAt));
  const minutes = Number(body?.duration);
  const now = Date.now();
  if (!Number.isFinite(startsAt)) return { error: 'Choose a date and time.' };
  if (startsAt < now - 5 * 60_000) return { error: 'That time has already passed. Choose a later time.' };
  if (startsAt > now + MAX_SCHEDULE_AHEAD_MS) return { error: 'You can schedule up to 90 days ahead.' };
  if (!(DURATIONS as readonly number[]).includes(minutes)) return { error: 'Choose how long it will last.' };
  return { startsAt, expiresAt: startsAt + minutes * 60_000 };
}

/** Is the host's own screen open in this meeting? */
const hostIn = (s: Session) => (io.sockets.adapter.rooms.get(teacherRoom(s))?.size ?? 0) > 0;
store.hostOnline = hostIn;

/** The host's meetings: live now, and scheduled for later. */
app.get('/api/sessions/mine', async (req, res) => {
  const user = await userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  res.json({
    sessions: store.forHost(user.uid).map((s) => ({ ...s.info, present: s.cls.present, hostIn: hostIn(s) })),
  });
});

/** The host changes a scheduled meeting's name, agenda or time. */
app.patch('/api/sessions/:id', async (req, res) => {
  const user = await userFromRequest(req);
  const s = store.get(req.params.id);
  if (!s || s.ended) return res.status(404).json({ error: 'This meeting no longer exists.' });
  if (!user || user.uid !== s.teacherUid) return res.status(403).json({ error: 'Only the host can change this.' });
  if (req.body?.subject != null) s.info.subject = String(req.body.subject).trim().slice(0, 80) || s.info.subject;
  if (req.body?.topic != null) s.info.topic = String(req.body.topic).slice(0, 120);
  if (req.body?.startsAt != null) {
    if (s.info.state !== 'scheduled') return res.status(409).json({ error: 'It has already started, so its time can’t change.' });
    const p = planFrom(req.body);
    if ('error' in p) return res.status(400).json({ error: p.error });
    const max = s.info.maxMinutes;
    if (max && p.expiresAt - p.startsAt > max * 60_000) return res.status(402).json({ error: `Your free class can last up to ${max} minutes. Choose a shorter time, or a plan.` });
    Object.assign(s.info, p);
  }
  persist.schedule(s);
  res.json({ session: s.info });
});

/** The host cancels a scheduled meeting (or closes one that's running). */
app.delete('/api/sessions/:id', async (req, res) => {
  const user = await userFromRequest(req);
  const s = store.get(req.params.id);
  if (!s || s.ended) return res.json({ ok: true });
  if (!user || user.uid !== s.teacherUid) return res.status(403).json({ error: 'Only the host can cancel this.' });
  if (s.info.state === 'scheduled') store.remove(s.info.id, 'cancelled');
  else endMeeting(s);
  res.json({ ok: true });
});

/** Teacher re-opening their console: returns the board key again. */
app.get('/api/sessions/:id/owner', async (req, res) => {
  const user = await userFromRequest(req);
  const s = store.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Class not found.' });
  if (!user || user.uid !== s.teacherUid || !mayTeach(user)) return res.status(403).json({ error: 'Only the teacher can open this.' });
  res.json({ session: s.info, boardKey: s.boardKey, padKey: padKeyFor(s.boardKey) });
});

/** Look up a class by its join code (shown before the student enters). */
app.get('/api/join/:code', (req, res) => {
  const s = store.byJoinCode(req.params.code);
  if (!s || s.ended) {
    const g = store.goneCode(req.params.code);
    if (g) {
      const thing = g.kind === 'class' ? 'class' : 'meeting';
      const error = g.why === 'expired' ? `This ${thing} link has expired.` : g.why === 'cancelled' ? `The host cancelled this ${thing}.` : `This ${thing} has ended.`;
      return res.status(410).json({ error, gone: g.why, subject: g.subject, kind: g.kind });
    }
    return res.status(404).json({ error: 'No live class with that code.' });
  }
  if (s.info.state === 'scheduled' && s.info.expiresAt && Date.now() > s.info.expiresAt) {
    store.remove(s.info.id, 'expired');
    const thing = s.info.kind === 'class' ? 'class' : 'meeting';
    return res.status(410).json({ error: `This ${thing} link has expired.`, gone: 'expired', subject: s.info.subject, kind: s.info.kind });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ session: s.info, present: s.cls.present, now: Date.now() });
});

/** LiveKit token (Phase 4 media). Works with LiveKit Cloud or self-hosted. */
app.post('/api/sessions/:id/media-token', async (req, res) => {
  const user = await userFromRequest(req);
  const s = store.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Class not found.' });
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  // Only people in the class: its host, or someone who joined with the code and wasn't removed.
  if (user.uid !== s.teacherUid && !s.roster.has(user.uid)) return res.status(403).json({ error: 'Join the class first.' });
  const t = await mediaToken({
    server: mediaServer(s),
    sessionId: s.info.id,
    identity: user.uid,
    name: user.name,
    allow: user.uid === s.teacherUid ? { mic: true, screen: true } : { mic: false, screen: false },
    teacher: user.uid === s.teacherUid,
  });
  if (!t) return res.status(503).json({ error: 'Video is not configured on this server.' });
  res.json(t);
});

/** Serve the built web app in production (single deployable). */
const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
if (existsSync(webDist)) {
  app.use(express.static(webDist, { maxAge: '1h', index: false }));
  app.get(/^(?!\/api|\/socket\.io).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}

/* ------------------------------------------------------------------ */
/* Real-time                                                           */
/* ------------------------------------------------------------------ */

const http = createServer(app);
const io = new Server<ClientToServer, ServerToClient>(http, {
  parser: msgpackParser,
  cors: { origin: (origin, cb) => cb(null, originAllowed(origin)) },
  pingInterval: 10_000,
  pingTimeout: 8_000,
  maxHttpBufferSize: 2 * 1024 * 1024, // room for one slide image per message
});

const TOOLS: Tool[] = ['pen', 'highlighter', 'line', 'arrow', 'rect', 'circle'];
const isNums = (a: unknown, max = 3000): a is number[] =>
  Array.isArray(a) && a.length <= max && a.every((n) => typeof n === 'number' && Number.isFinite(n));
const isIds = (a: unknown): a is string[] =>
  Array.isArray(a) && a.length <= 5000 && a.every((x) => typeof x === 'string' && x.length <= 32);

/** Reject malformed board events before they reach every screen. */
function validEvent(ev: any): ev is BoardEventBody {
  if (!ev || typeof ev !== 'object') return false;
  switch (ev.t) {
    case 's':
      return (
        typeof ev.id === 'string' && ev.id.length <= 32 &&
        Number.isInteger(ev.pg) && ev.pg >= 0 && ev.pg < 500 &&
        ev.st && TOOLS.includes(ev.st.tool) &&
        typeof ev.st.c === 'string' && ev.st.c.length <= 32 &&
        typeof ev.st.w === 'number' && ev.st.w > 0 && ev.st.w <= 120 &&
        isNums(ev.p)
      );
    case 'p':
      return typeof ev.id === 'string' && isNums(ev.p) && typeof ev.d === 'number';
    case 'e':
      return typeof ev.id === 'string';
    case 'h':
    case 'u':
      return isIds(ev.ids);
    case 'pn':
      return true;
    case 'pg':
      return Number.isInteger(ev.pg);
    case 'sl':
      return (
        Array.isArray(ev.imgs) && ev.imgs.length >= 1 && ev.imgs.length <= MAX_SLIDES && ev.imgs.every((i: unknown) => typeof i === 'string' && SLIDE_RE.test(i)) &&
        (ev.fit === undefined || (Array.isArray(ev.fit) && ev.fit.length === ev.imgs.length && ev.fit.every(validRect)))
      );
    case 'md':
      return BOARD_MODES.includes(ev.m);
    default:
      return false;
  }
}

/** After the host ends a meeting, its content is erased this long later (screens finish saving notes). */
const ERASE_AFTER_END_MS = Number(process.env.ERASE_AFTER_END_SECONDS ?? 120) * 1000;
// A meeting that is over (ended, or idle too long) leaves nothing behind.
store.onRemove = (id, neverStarted) => {
  dropSlides(id);
  if (neverStarted) void giveBackFree(id);
  void erase(id);
};

const room = (s: Session) => `s:${s.info.id}`;
const teacherRoom = (s: Session) => `t:${s.info.id}`;
const userRoom = (s: Session, uid: string) => `u:${s.info.id}:${uid}`;

function rosterList(s: Session): RosterEntry[] {
  return [...s.roster.values()].map(({ sockets: _s, ...r }) => r);
}

function peopleList(s: Session): PersonPublic[] {
  return [...s.roster.values()].filter((r) => r.online).map((r) => ({ uid: r.uid, name: r.name, hand: r.hand, seat: r.seat }));
}

/** Presence changed: update counts, the teacher's roster and everyone's room. */
function pushPresence(s: Session) {
  s.cls.present = [...s.roster.values()].filter((r) => r.online).length;
  // In a big class many students join at once: send everyone one update for a
  // burst of joins instead of one per student.
  if (s.cls.present <= 60) return flushPresence(s);
  if (presenceDue.has(s.info.id)) return;
  presenceDue.set(
    s.info.id,
    setTimeout(() => {
      presenceDue.delete(s.info.id);
      flushPresence(s);
    }, 400),
  );
}
const presenceDue = new Map<string, NodeJS.Timeout>();
function flushPresence(s: Session) {
  const due = presenceDue.get(s.info.id);
  if (due) clearTimeout(due);
  presenceDue.delete(s.info.id);
  s.cls.present = [...s.roster.values()].filter((r) => r.online).length;
  io.to(room(s)).emit('cls', s.cls);
  io.to(teacherRoom(s)).emit('roster', rosterList(s));
  io.to(room(s)).emit('people', peopleList(s));
}

/** Who the host has removed, for the host's screens. */
const removedList = (s: Session) => [...s.removed].map(([uid, name]) => ({ uid, name }));
const REMOVED = 'You were removed from this meeting by the host.';

/** The host removes someone: out of the room and the audio at once, and kept out. */
function removePerson(s: Session, uid: string) {
  const r = s.roster.get(uid);
  if (!r) return;
  s.removed.set(uid, r.name);
  persist.removed(s, uid);
  s.roster.delete(uid);
  s.audio.allowed.delete(uid);
  s.audio.blocked.delete(uid);
  s.present.requests.delete(uid);
  if (s.present.uid === uid) s.present.uid = null;
  pushPresent(s);
  io.to(userRoom(s, uid)).emit('fail', REMOVED);
  setTimeout(() => io.in(userRoom(s, uid)).disconnectSockets(true), 500).unref();
  if (mediaEnabled && s.media.server !== null) void kick(s.media.server, s.info.id, uid);
  io.to(room(s)).emit('audio', audioState(s));
  io.to(teacherRoom(s)).emit('removed', removedList(s));
  pushPresence(s);
}

/** No room for one more student (anyone who has been in this class may always come back). */
function classFull(s: Session, uid: string) {
  if (s.roster.has(uid)) return false;
  let online = 0;
  for (const r of s.roster.values()) if (r.online) online++;
  return online >= Math.min(MAX_CLASS, s.info.maxPeople ?? MAX_CLASS);
}

/** The front-most seat no one in class is sitting in (a returning student keeps theirs if free). */
function seatFor(s: Session, uid: string, had?: number) {
  const taken = new Set<number>();
  for (const r of s.roster.values()) if (r.online && r.uid !== uid) taken.add(r.seat);
  if (had !== undefined && !taken.has(had)) return had;
  let seat = 0;
  while (taken.has(seat)) seat++;
  return seat;
}

/** Who may speak, as every screen sees it. */
function audioState(s: Session): AudioState {
  return { available: mediaEnabled, open: s.audio.open, allowed: [...s.audio.allowed], blocked: [...s.audio.blocked] };
}
const studentMaySpeak = (s: Session, uid: string) => !s.audio.blocked.has(uid) && (s.audio.open || s.audio.allowed.has(uid));
/** What a student may send in the media room right now. */
const studentAllow = (s: Session, uid: string) => ({ mic: studentMaySpeak(s, uid), screen: s.present.uid === uid });

/** Speaking rules changed: tell every screen, and apply them in the media room. */
async function pushAudio(s: Session, changed?: string[]) {
  io.to(room(s)).emit('audio', audioState(s));
  await applyMedia(s, changed);
}

/** Apply each student's permissions in the media room. */
async function applyMedia(s: Session, changed?: string[]) {
  if (!mediaEnabled) return;
  const on = mediaServer(s);
  const ids = changed ?? (await mediaParticipants(on, s.info.id)).filter((id) => s.roster.has(id));
  await Promise.all(ids.map((id) => setAllow(on, s.info.id, id, studentAllow(s, id))));
}

/** The audio server this class is on, chosen when the first person joins the audio. */
const mediaServer = (s: Session) => (s.media.server ??= pickServer());

/** Move a class's audio to the other server; every screen joins it again by itself. */
function moveMedia(s: Session): boolean {
  const from = s.media.server;
  if (from === null || Date.now() - s.media.movedAt < 30_000) return false;
  const to = otherServer(from);
  if (to === null) return false;
  s.media = { server: to, movedAt: Date.now(), failed: new Map() };
  console.warn(`[media] class ${s.info.code}: audio moved from ${serverName(from)} to ${serverName(to)}`);
  io.to(room(s)).emit('mediaMove');
  void closeRoom(from, s.info.id);
  return true;
}

/** A screen couldn't reach the audio. Is it that person's connection, or the server? */
async function mediaFailed(s: Session, who: string, server: number) {
  if (s.ended || server !== s.media.server) return; // already moved
  const now = Date.now();
  s.media.failed.set(who, now);
  for (const [k, t] of s.media.failed) if (now - t > 45_000) s.media.failed.delete(k);
  if (!(await checkServer(server)) && !(await checkServer(server))) {
    moveMedia(s);
    return;
  }
  // The server answers, but a good part of the class can't connect to it.
  const here = new Set([...s.roster.values()].filter((r) => r.online).map((r) => r.uid));
  if (hostIn(s)) here.add(s.teacherUid);
  if (server === s.media.server && s.media.failed.size >= Math.max(2, Math.ceil(here.size * 0.3))) moveMedia(s);
}

/** Audio servers are checked all the time, so a class moves before people notice. */
if (mediaEnabled) {
  const check = async () => {
    const down = await checkServers();
    if (down.length) for (const s of store.all()) if (!s.ended && s.media.server !== null && down.includes(s.media.server)) moveMedia(s);
  };
  void check();
  setInterval(() => void check(), Number(process.env.MEDIA_CHECK_SECONDS ?? 20) * 1000).unref();
}

/** The free class has a time limit: warn everyone, then end it. */
setInterval(() => {
  for (const s of store.all()) {
    const max = s.info.maxMinutes;
    if (!max || s.ended || s.info.state !== 'live') continue;
    const left = s.info.startedAt + max * 60_000 - Date.now();
    if (left <= 0) {
      endMeeting(s);
      continue;
    }
    const mark = [2, 10].find((m) => left <= m * 60_000);
    if (!mark || s.warned.has(mark)) continue;
    s.warned.add(mark);
    const n = Math.max(1, Math.round(left / 60_000));
    io.to(room(s)).emit('notice', `${n} ${n === 1 ? 'minute' : 'minutes'} left in this free ${s.info.kind === 'class' ? 'class' : 'meeting'}.`);
  }
}, 5000).unref();

/** Who may present, as each screen sees it (only the teacher sees requests). */
function presentState(s: Session, teacher: boolean): PresentState {
  const uid = s.present.uid;
  return {
    presenter: uid,
    presenterName: uid ? (s.roster.get(uid)?.name ?? null) : null,
    requests: teacher ? [...s.present.requests].map(([u, name]) => ({ uid: u, name })) : [],
  };
}
function pushPresent(s: Session) {
  io.to(room(s)).except(teacherRoom(s)).emit('present', presentState(s, false));
  io.to(teacherRoom(s)).emit('present', presentState(s, true));
}

/** A hand went up or down. */
function pushHands(s: Session) {
  if (s.cls.present > 60) return pushPresence(s);
  io.to(teacherRoom(s)).emit('roster', rosterList(s));
  io.to(room(s)).emit('people', peopleList(s));
}

interface SocketData {
  sessionId: string;
  role: Role;
  uid: string;
  name: string;
  clientId: string;
}

/**
 * Identify every socket BEFORE the connection handler runs, so its event
 * listeners are attached synchronously and no early board event is lost.
 * Errors reach the client as `connect_error` with the message below.
 */
io.use(async (socket, next) => {
  const auth = (socket.handshake.auth ?? {}) as SocketAuth;
  const s = store.get(String(auth.sessionId ?? ''));
  if (!s || s.ended) return next(new Error('This class has ended or does not exist.'));
  if (s.info.state === 'scheduled' && s.info.expiresAt && Date.now() > s.info.expiresAt) {
    store.remove(s.info.id, 'expired');
    return next(new Error('This class has ended or does not exist.'));
  }
  const data = socket.data as SocketData;
  data.sessionId = s.info.id;
  data.clientId = String(auth.clientId ?? socket.id).slice(0, 40);
  // The board display needs only its key; everyone else signs in.
  if (auth.boardKey) {
    if (auth.boardKey !== s.boardKey) return next(new Error('This board link is not valid for the class.'));
    Object.assign(data, { role: 'board', uid: `board:${s.info.id}`, name: 'Classroom board' });
    return next();
  }
  // The teacher's writing pad (a phone or iPad opened from the console's QR code).
  if (auth.padKey) {
    if (auth.padKey !== padKeyFor(s.boardKey)) return next(new Error('This writing pad link is not valid for the class.'));
    Object.assign(data, { role: 'teacher', uid: s.teacherUid, name: s.info.teacherName });
    return next();
  }
  // Before the host starts a scheduled meeting, participants wait on the join page.
  if (s.info.state === 'scheduled' && !auth.idToken && !auth.dev) {
    return next(new Error(`NOT_STARTED: This ${s.info.kind === 'class' ? 'class' : 'meeting'} has not started yet.`));
  }
  // Students join with their name and the code the teacher shared — no sign-in.
  if (auth.guest) {
    if (String(auth.code ?? '').trim().toUpperCase() !== s.info.code) return next(new Error('Wrong class code.'));
    const key = String(auth.guest.key ?? '');
    const name = String(auth.guest.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (key.length < 16 || key.length > 64) return next(new Error('Please join again.'));
    if (name.length < 2) return next(new Error('Please enter your name.'));
    const uid = `g:${createHash('sha256').update(`${s.info.id}:${key}`).digest('base64url').slice(0, 22)}`;
    if (s.removed.has(uid)) return next(new Error(REMOVED));
    if (classFull(s, uid)) return next(new Error('This class is full.'));
    Object.assign(data, { role: 'student', uid, name });
    return next();
  }
  const user = await verifyUser(auth.idToken, auth.dev);
  if (!user) return next(new Error('Please sign in to join the class.'));
  const isTeacher = user.uid === s.teacherUid && auth.as !== 'student';
  // Students get in only with the code the teacher shared, even with a valid link.
  if (!isTeacher && String(auth.code ?? '').toUpperCase() !== s.info.code) {
    return next(new Error('Enter the class code to join.'));
  }
  // The teacher's account opened from a student screen joins as a separate student.
  const uid = user.uid === s.teacherUid && !isTeacher ? `${user.uid}#student` : user.uid;
  if (s.info.state === 'scheduled') {
    if (!isTeacher) return next(new Error(`NOT_STARTED: This ${s.info.kind === 'class' ? 'class' : 'meeting'} has not started yet.`));
    // The host opening it starts it (early or on time), like Zoom.
    s.info.state = 'live';
    s.info.startedAt = Date.now();
    s.cls.live = true;
    s.lastActive = Date.now();
    persist.started(s);
  }
  if (!isTeacher && s.removed.has(uid)) return next(new Error(REMOVED));
  if (!isTeacher && classFull(s, uid)) return next(new Error('This class is full.'));
  Object.assign(data, { role: isTeacher ? 'teacher' : 'student', uid, name: user.name });
  next();
});

io.on('connection', (socket: Socket<ClientToServer, ServerToClient>) => {
  const { sessionId, role, uid, name, clientId } = socket.data as SocketData;
  const s = store.get(sessionId);
  if (!s) return socket.disconnect(true);
  const canWrite = role === 'teacher';
  // Removed while this screen was still connecting, or in the moment before it is closed.
  if (role === 'student') {
    if (s.removed.has(uid)) return socket.disconnect(true);
    socket.use((_ev, next) => {
      if (!s.removed.has(uid)) next();
    });
  }

  socket.join(room(s));
  if (role === 'teacher') socket.join(teacherRoom(s));
  socket.join(userRoom(s, uid));

  if (role === 'student') {
    const r = s.roster.get(uid);
    if (r) {
      if (!r.online) r.seat = seatFor(s, uid, r.seat);
      r.online = true;
      r.sockets++;
      r.name = name; // a student may fix their name when rejoining
    } else {
      s.roster.set(uid, { uid, name, online: true, hand: false, joinedAt: Date.now(), seat: seatFor(s, uid), sockets: 1 });
    }
  }

  socket.emit('welcome', { role, me: { uid, name, clientId }, session: s.info, cls: s.cls, canWrite, epoch });
  if (role === 'teacher') {
    socket.emit('roster', rosterList(s));
    socket.emit('removed', removedList(s));
  }
  if (role === 'student') socket.emit('hand', s.roster.get(uid)!.hand);
  socket.emit('audio', audioState(s));
  socket.emit('present', presentState(s, role === 'teacher'));
  pushPresence(s);

  // Class audio: the teacher is always heard; students speak when allowed.
  socket.on('mediaJoin', async (ack) => {
    if (typeof ack !== 'function') return;
    if (s.ended) return ack({ error: 'The class has ended.' });
    // The classroom screen only watches (shared screens); it never sends anything.
    const allow = role === 'teacher' ? { mic: true, screen: true } : role === 'board' ? { mic: false, screen: false } : studentAllow(s, uid);
    const t = await mediaToken({
      server: mediaServer(s),
      sessionId: s.info.id,
      identity: role === 'board' ? `board-${clientId}` : uid,
      name: role === 'board' ? 'Classroom screen' : name,
      allow,
      teacher: role === 'teacher',
    }).catch(() => null);
    ack(t ?? { error: 'Class audio is not set up yet.' });
  });
  let lastFail = 0;
  socket.on('mediaFail', (server) => {
    const now = Date.now();
    if (now - lastFail < 1500 || !Number.isInteger(server)) return;
    lastFail = now;
    void mediaFailed(s, role === 'board' ? `board-${clientId}` : uid, server);
  });
  // Presenting: students ask; the teacher decides; one student at a time.
  socket.on('presentAsk', (on) => {
    if (role !== 'student' || s.ended) return;
    if (on) {
      if (s.present.uid === uid) return;
      s.present.requests.set(uid, name);
    } else {
      s.present.requests.delete(uid);
      if (s.present.uid === uid) {
        s.present.uid = null;
        void applyMedia(s, [uid]);
      }
    }
    pushPresent(s);
  });
  socket.on('presentSet', (who) => {
    if (role !== 'teacher') return;
    const next = who && s.roster.has(String(who)) ? String(who) : null;
    const prev = s.present.uid;
    if (prev === next) return;
    s.present.uid = next;
    if (next) s.present.requests.delete(next);
    pushPresent(s);
    void applyMedia(s, [prev, next].filter((x): x is string => Boolean(x)));
  });
  socket.on('presentDecline', (who) => {
    if (role !== 'teacher') return;
    const u = String(who ?? '');
    if (!s.present.requests.delete(u)) return;
    io.to(userRoom(s, u)).emit('presentDeclined');
    pushPresent(s);
  });
  let slideTimes: number[] = [];
  socket.on('slideUpload', async (data, ack) => {
    if (typeof ack !== 'function') return;
    if (s.ended || !(role === 'teacher' || (role === 'student' && s.present.uid === uid))) return ack({ error: 'Not allowed to present.' });
    // Binary arrives as a Buffer, an ArrayBuffer or a typed array depending on the encoder.
    const raw = data as unknown;
    const buf = Buffer.isBuffer(raw)
      ? raw
      : raw instanceof ArrayBuffer
        ? Buffer.from(raw)
        : ArrayBuffer.isView(raw)
          ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
          : null;
    // JPEG only (they're made in the browser), up to 1.5 MB each.
    if (!buf || buf.length < 100 || buf.length > 1_500_000 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return ack({ error: 'That slide image could not be read.' });
    const now = Date.now();
    slideTimes = slideTimes.filter((t) => now - t < 60_000);
    if (slideTimes.length >= 120 || s.slides >= 1000) return ack({ error: 'Too many slides at once. Please wait a moment.' });
    slideTimes.push(now);
    s.slides++;
    const img = `${s.info.id}/${nanoid(16)}.jpg`;
    try {
      await saveSlide(img, buf);
      ack({ img });
    } catch (e) {
      console.error('[slides] save failed:', (e as Error).message);
      ack({ error: 'Could not save that slide. Please try again.' });
    }
  });

  socket.on('audioOpen', (open) => {
    if (role !== 'teacher') return;
    s.audio.open = Boolean(open);
    if (s.audio.open) s.audio.blocked.clear();
    else s.audio.allowed.clear();
    void pushAudio(s);
  });
  socket.on('allowSpeak', (msg) => {
    if (role !== 'teacher') return;
    const who = String(msg?.uid ?? '');
    if (!s.roster.has(who)) return;
    if (msg?.allow) {
      s.audio.allowed.add(who);
      s.audio.blocked.delete(who);
    } else {
      s.audio.allowed.delete(who);
      s.audio.blocked.add(who);
      io.to(userRoom(s, who)).emit('mutedByTeacher');
    }
    void pushAudio(s, [who]);
  });
  socket.on('muteAll', () => {
    if (role !== 'teacher') return;
    const speaking = [...s.roster.keys()].filter((id) => studentMaySpeak(s, id));
    s.audio.open = false;
    s.audio.allowed.clear();
    s.audio.blocked.clear();
    for (const id of speaking) io.to(userRoom(s, id)).emit('mutedByTeacher');
    void pushAudio(s);
  });

  socket.on('removePerson', (who) => {
    if (role === 'teacher') removePerson(s, String(who ?? ''));
  });
  socket.on('allowBack', (who) => {
    const u = String(who ?? '');
    if (role !== 'teacher' || !s.removed.delete(u)) return;
    persist.removed(s, u);
    io.to(teacherRoom(s)).emit('removed', removedList(s));
  });
  let reportTimes: number[] = [];
  socket.on('report', async (msg, ack) => {
    if (typeof ack !== 'function' || role === 'board') return;
    const now = Date.now();
    reportTimes = reportTimes.filter((t) => now - t < 600_000);
    if (reportTimes.length >= 10) return ack({ error: 'That’s a lot of reports at once. Please wait a few minutes.' });
    const r = buildReport(s, { uid, name, host: role === 'teacher' }, msg);
    if (!r) return ack({ error: 'Choose who or what it is about, and a reason.' });
    reportTimes.push(now);
    try {
      await saveReport(r);
      console.warn(`[reports] new report ${r.id}: ${r.reason}`);
      ack({ ok: true });
    } catch (e) {
      console.error('[reports] save failed:', (e as Error).message);
      ack({ error: 'Your report couldn’t be sent just now. Please try again.' });
    }
  });

  // Catch-up: replay what was missed, or send the whole board.
  socket.on('sync', (lastSeq) => {
    const tail = store.tailSince(s, Number(lastSeq));
    if (tail) socket.emit('tail', tail);
    else socket.emit('snap', s.board);
  });

  socket.on('b', (body) => {
    if (s.ended || !validEvent(body)) return;
    // The teacher writes; a student who is presenting may add slides and turn pages.
    const presenter = role === 'student' && s.present.uid === uid && (body.t === 'pg' || body.t === 'pn' || body.t === 'sl' || body.t === 'md');
    if (!canWrite && !presenter) return;
    if (body.t === 'sl' && !body.imgs.every((i) => i.startsWith(`${s.info.id}/`))) return;
    const ev = { ...body, seq: s.board.seq + 1, o: clientId, at: Date.now() } as BoardEvent;
    store.append(s, ev);
    io.to(room(s)).emit('b', ev);
    persist.boardChanged(s);
  });

  socket.on('hand', (up) => {
    if (role !== 'student') return;
    const r = s.roster.get(uid);
    if (!r || r.hand === Boolean(up)) return;
    r.hand = Boolean(up);
    r.handAt = r.hand ? Date.now() : undefined;
    io.to(userRoom(s, uid)).emit('hand', r.hand);
    pushHands(s);
  });

  socket.on('lower', (who) => {
    if (role !== 'teacher') return;
    const r = s.roster.get(String(who));
    if (!r) return;
    r.hand = false;
    r.handAt = undefined;
    io.to(userRoom(s, r.uid)).emit('hand', false);
    pushHands(s);
  });

  socket.on('cls', (patch) => {
    if (role !== 'teacher') return;
    if (typeof patch?.showJoin === 'boolean') s.cls.showJoin = patch.showJoin;
    io.to(room(s)).emit('cls', s.cls);
  });

  // Private chat: students ↔ teacher only. Each student sees only their own thread.
  socket.emit(
    'chatHistory',
    role === 'teacher' ? s.chats : role === 'student' ? s.chats.filter((m) => m.from === uid || m.to === uid) : [],
  );
  if (role !== 'board') {
    const mine = [...s.seen.values()].filter((r) => (role === 'teacher' ? true : r.by === uid || r.peer === uid));
    if (mine.length) socket.emit('chatSeen', mine);
  }
  /** The other side of a conversation: a student always talks to the teacher. */
  const peerOf = (to?: string) => (role === 'teacher' ? String(to ?? '') : s.teacherUid);
  /** Where a conversation's updates go: the teacher's screens and that student's screens. */
  const convo = (studentUid: string) => io.to(teacherRoom(s)).to(userRoom(s, studentUid));
  socket.on('chatSeen', (msg) => {
    if (role === 'board') return;
    const peer = peerOf(msg?.peer);
    const at = Number(msg?.at);
    if (!peer || !Number.isFinite(at) || (role === 'teacher' && !s.roster.has(peer))) return;
    const key = `${uid}|${peer}`;
    if ((s.seen.get(key)?.at ?? 0) >= at) return;
    const r = { by: uid, peer, at: Math.min(at, Date.now()) };
    s.seen.set(key, r);
    convo(role === 'teacher' ? peer : uid).emit('chatSeen', [r]);
  });
  let lastTyping = 0;
  socket.on('typing', (to) => {
    if (role === 'board') return;
    const now = Date.now();
    if (now - lastTyping < 800) return;
    lastTyping = now;
    if (role === 'teacher') {
      const peer = String(to ?? '');
      if (s.roster.has(peer)) io.to(userRoom(s, peer)).emit('typing', uid);
    } else io.to(teacherRoom(s)).emit('typing', uid);
  });
  let chatTimes: number[] = [];
  socket.on('chat', (msg) => {
    if (role === 'board' || s.ended) return;
    const text = String(msg?.text ?? '').trim().slice(0, 1000);
    if (!text) return;
    const now = Date.now();
    // Flood guard: up to 8 messages in any 5 seconds.
    chatTimes = chatTimes.filter((t) => now - t < 5000);
    if (chatTimes.length >= 8) return;
    chatTimes.push(now);
    let to: string;
    if (role === 'teacher') {
      to = String(msg?.to ?? '');
      if (!s.roster.has(to)) return;
    } else {
      to = s.teacherUid;
    }
    const cid = typeof msg?.cid === 'string' ? msg.cid.slice(0, 24) : undefined;
    const m: ChatMessage = { id: nanoid(10), from: uid, fromName: name, to, text, at: now, ...(cid ? { cid } : {}) };
    s.chats.push(m);
    if (s.chats.length > 3000) s.chats.splice(0, s.chats.length - 2500);
    const studentUid = role === 'teacher' ? to : uid;
    io.to(teacherRoom(s)).to(userRoom(s, studentUid)).emit('chat', m);
    persist.chat(s, m);
  });

  socket.on('end', () => {
    if (role !== 'teacher') return;
    endMeeting(s);
  });

  socket.on('disconnect', () => {
    if (role !== 'student') return;
    const r = s.roster.get(uid);
    if (!r) return;
    r.sockets = Math.max(0, r.sockets - 1);
    if (r.sockets === 0) r.online = false;
    pushPresence(s);
  });
});

/** The host ends the meeting: it ends for everyone, then is erased. */
function endMeeting(s: Session) {
  if (s.ended) return;
  s.ended = true;
  s.cls.live = false;
  io.to(room(s)).emit('ended');
  // Then close everyone's connection to it (each screen also leaves on its own).
  setTimeout(() => io.in(room(s)).disconnectSockets(true), 1500).unref();
  // Screens fetch any slides they haven't shown yet (for saving notes), then
  // everything of this meeting is erased from the server.
  setTimeout(() => store.remove(s.info.id), ERASE_AFTER_END_MS).unref();
}

/* ------------------------------------------------------------------ */
/* Start & stop                                                        */
/* ------------------------------------------------------------------ */

async function start() {
  if (dbEnabled) {
    try {
      await migrate();
      const gone = await purgeOld();
      if (gone) console.log(`Erased ${gone} finished ${gone === 1 ? 'meeting' : 'meetings'}`);
      const n = await restoreLiveSessions();
      if (n) console.log(`Restored ${n} live ${n === 1 ? 'meeting' : 'meetings'} from Cloudflare D1`);
    } catch (e) {
      // Keep teaching even if the database is unreachable; snapshots retry on their own.
      console.error('[db] startup failed — running without restore:', (e as Error).message);
    }
    startSnapshots();
  }
  if (r2Enabled) {
    try {
      await putObject('health/last-start.txt', new TextEncoder().encode(new Date().toISOString()), 'text/plain');
      console.log(`R2 bucket "${config.r2.bucket}" reachable`);
    } catch (e) {
      console.error('[r2] check failed — boards fall back to D1 rows until fixed:', (e as Error).message);
    }
  }
  if (process.env.NODE_ENV === 'production' && authMode === 'dev') {
    console.warn('WARNING: FIREBASE_PROJECT_ID is not set — anyone can sign in with any name. Set it before real classes.');
  }
  if (process.env.NODE_ENV === 'production' && !config.allowedOrigins.length) {
    console.warn('WARNING: ALLOWED_ORIGINS is empty — any website may call this server. Set it to your Vercel domain.');
  }
  http.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[version ${VERSION}] Meeto360 server on :${config.port} — auth: ${authMode}, database: ${dbEnabled ? 'Cloudflare D1' : 'memory only'}${r2Enabled ? ' + R2' : ''}, class audio: ${mediaEnabled ? 'on' : 'off'}`,
    );
  });
}

// Railway sends SIGTERM on redeploy: save every changed board before exiting.
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    console.log(`${sig}: saving boards…`);
    const timer = setTimeout(() => process.exit(0), 8000);
    try {
      await flushAll();
    } finally {
      clearTimeout(timer);
      process.exit(0);
    }
  });
}

void start();
