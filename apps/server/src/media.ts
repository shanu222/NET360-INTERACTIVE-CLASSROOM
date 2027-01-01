import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { config, mediaEnabled } from './config.ts';

/**
 * Class audio through LiveKit. There can be two servers: the main one and a backup
 * (e.g. our own server, with LiveKit Cloud behind it). Everyone in a class must be on
 * the same one, so each class has a current server; when that one stops working the
 * whole class moves to the other (see index.ts).
 *
 * The teacher always publishes; a student may publish their microphone only while
 * the teacher allows it. Permissions live in LiveKit itself, so a student's app
 * cannot get around a mute.
 */
const roomName = (sessionId: string) => `class-${sessionId}`;

interface MediaServer {
  name: string;
  url: string;
  key: string;
  secret: string;
  /** New classes go elsewhere once this many people are on it (0 = no limit). */
  maxPeople: number;
  admin: RoomServiceClient;
  /** Checks failed in a row; two mean it is down. */
  fails: number;
  people: number;
}

const servers: MediaServer[] = config.livekit.map((s) => ({
  ...s,
  admin: new RoomServiceClient(s.url.replace(/^ws/, 'http'), s.key, s.secret, { requestTimeout: 5 }),
  fails: 0,
  people: 0,
}));

const up = (i: number) => Boolean(servers[i]) && servers[i].fails < 2;
const full = (i: number) => servers[i].maxPeople > 0 && servers[i].people >= servers[i].maxPeople;

/** The server for a class that is starting its audio: the first that works and has room. */
export function pickServer(): number {
  const order = servers.map((_, i) => i);
  return order.find((i) => up(i) && !full(i)) ?? order.find(up) ?? 0;
}

/** Another working server to move a class to, if there is one. */
export const otherServer = (i: number): number | null => {
  const j = servers.findIndex((_, k) => k !== i && up(k));
  return j < 0 ? null : j;
};

/** Ask a server whether it works. */
export async function checkServer(i: number): Promise<boolean> {
  const s = servers[i];
  if (!s) return false;
  try {
    const rooms = await s.admin.listRooms();
    s.people = rooms.reduce((n, r) => n + r.numParticipants, 0);
    if (s.fails >= 2) console.log(`[media] ${s.name} is working again`);
    s.fails = 0;
    return true;
  } catch (e) {
    s.fails++;
    if (s.fails === 2) console.error(`[media] ${s.name} is down:`, (e as Error).message);
    return false;
  }
}

/** Check every server; returns the ones that are down. */
export async function checkServers(): Promise<number[]> {
  await Promise.all(servers.map((_, i) => checkServer(i)));
  return servers.map((_, i) => i).filter((i) => !up(i));
}

/** For the health page. */
export const mediaHealth = () => servers.map((s, i) => ({ name: s.name, ok: up(i) }));
export const serverName = (i: number) => servers[i]?.name ?? '?';

/** What someone may send: their microphone, and/or their screen. */
export interface Allow {
  mic: boolean;
  screen: boolean;
}
export const sourcesFor = (a: Allow): TrackSource[] => [
  ...(a.mic ? [TrackSource.MICROPHONE] : []),
  ...(a.screen ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : []),
];

export async function mediaToken(opts: {
  server: number;
  sessionId: string;
  identity: string;
  name: string;
  allow: Allow;
  teacher: boolean;
}): Promise<{ url: string; token: string; server: number } | null> {
  const s = servers[opts.server];
  if (!mediaEnabled || !s) return null;
  const at = new AccessToken(s.key, s.secret, {
    identity: opts.identity,
    name: opts.name,
    ttl: '8h',
    attributes: { role: opts.teacher ? 'teacher' : 'student' },
  });
  at.addGrant({
    room: roomName(opts.sessionId),
    roomJoin: true,
    canSubscribe: true,
    canPublish: opts.allow.mic || opts.allow.screen,
    canPublishSources: sourcesFor(opts.allow),
    canPublishData: false,
    canUpdateOwnMetadata: false,
  });
  return { url: s.url, token: await at.toJwt(), server: opts.server };
}

const notInRoom = (e: unknown) => /not found|not exist|404/i.test(String((e as Error)?.message ?? e));

/** Change what someone may send; anything no longer allowed is switched off at once. */
export async function setAllow(server: number, sessionId: string, identity: string, allow: Allow) {
  const admin = servers[server]?.admin;
  if (!admin) return;
  try {
    await admin.updateParticipant(roomName(sessionId), identity, undefined, {
      canSubscribe: true,
      canPublish: allow.mic || allow.screen,
      canPublishData: false,
      canPublishSources: sourcesFor(allow),
    });
    const off = [
      ...(allow.mic ? [] : [TrackSource.MICROPHONE]),
      ...(allow.screen ? [] : [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO]),
    ];
    if (off.length) await muteSources(admin, sessionId, identity, off);
  } catch (e) {
    if (!notInRoom(e)) console.error('[media] permission change failed:', (e as Error).message);
  }
}

/** Switch off someone's microphone and/or screen share right now. */
async function muteSources(admin: RoomServiceClient, sessionId: string, identity: string, sources: TrackSource[]) {
  try {
    const p = await admin.getParticipant(roomName(sessionId), identity);
    for (const t of p.tracks) {
      if (sources.includes(t.source) && !t.muted) await admin.mutePublishedTrack(roomName(sessionId), identity, t.sid, true);
    }
  } catch (e) {
    if (!notInRoom(e)) console.error('[media] mute failed:', (e as Error).message);
  }
}

/** Put someone out of the media room (the host removed them). */
export async function kick(server: number, sessionId: string, identity: string) {
  try {
    await servers[server]?.admin.removeParticipant(roomName(sessionId), identity);
  } catch (e) {
    if (!notInRoom(e)) console.error('[media] remove failed:', (e as Error).message);
  }
}

/** Everyone in the media room. */
export async function mediaParticipants(server: number, sessionId: string): Promise<string[]> {
  const admin = servers[server]?.admin;
  if (!admin) return [];
  try {
    return (await admin.listParticipants(roomName(sessionId))).map((p) => p.identity);
  } catch {
    return [];
  }
}

/** Close a class's room on a server it has left, so nobody stays behind alone. */
export async function closeRoom(server: number, sessionId: string) {
  await servers[server]?.admin.deleteRoom(roomName(sessionId)).catch(() => undefined);
}
