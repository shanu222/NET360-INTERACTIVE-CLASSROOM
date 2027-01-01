import { gunzipSync, gzipSync } from 'node:zlib';
import type { BoardState, ChatMessage } from '@net360/protocol';
import { config, dbEnabled, r2Enabled } from './config.ts';
import { query, write } from './db.ts';
import { boardKey, deleteObject, getObject, listKeys, putObject } from './storage.ts';
import { KEEP_MS } from './reports.ts';
import { store, type Session } from './store.ts';

/** D1 stores values up to 2 MB; stay safely under it. */
const MAX_SNAPSHOT_BYTES = 1_900_000;

/** Board → gzip JSON. Points are rounded to 0.01 board units (well below a pixel). */
export function encodeBoard(b: BoardState): Buffer {
  const slim: BoardState = {
    ...b,
    strokes: Object.fromEntries(
      Object.entries(b.strokes).map(([id, s]) => [id, { ...s, pts: s.pts.map((n) => Math.round(n * 100) / 100) }]),
    ),
  };
  return gzipSync(JSON.stringify(slim), { level: 6 });
}

export function decodeBoard(gz: Buffer): BoardState {
  return JSON.parse(gunzipSync(gz).toString('utf8')) as BoardState;
}

/* ------------------------------------------------------------------ */
/* Writes                                                              */
/* ------------------------------------------------------------------ */

export const persist = {
  sessionCreated(s: Session) {
    const i = s.info;
    write(
      `INSERT INTO class_sessions (id, code, subject, topic, teacher_uid, teacher_name, board_key, status, started_at, last_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [i.id, i.code, i.subject, i.topic, s.teacherUid, i.teacherName, s.boardKey, i.state === 'scheduled' ? 'scheduled' : 'live', i.startedAt, Date.now()],
    );
    if (i.startsAt && i.expiresAt) this.schedule(s);
    write(`INSERT OR REPLACE INTO session_settings (session_id, size) VALUES (?, ?)`, [i.id, i.size ?? 40]);
    write(`INSERT OR REPLACE INTO session_kind (session_id, kind) VALUES (?, ?)`, [i.id, i.kind ?? 'class']);
    this.limits(s);
  },

  /** The plan limits it runs under (they can be lifted while it's live, when the host buys a plan). */
  limits(s: Session) {
    write(`INSERT OR REPLACE INTO session_limits (session_id, max_people, max_minutes) VALUES (?, ?, ?)`, [s.info.id, s.info.maxPeople ?? null, s.info.maxMinutes ?? null]);
  },

  /** A scheduled meeting's time (set when it's created or the host changes it). */
  schedule(s: Session) {
    const i = s.info;
    write(`INSERT OR REPLACE INTO session_schedule (session_id, starts_at, expires_at) VALUES (?, ?, ?)`, [i.id, i.startsAt, i.expiresAt]);
    write(`UPDATE class_sessions SET subject = ?, topic = ? WHERE id = ?`, [i.subject, i.topic, i.id]);
  },

  /** The host started a scheduled meeting. */
  started(s: Session) {
    write(`UPDATE class_sessions SET status = 'live', started_at = ?, last_active = ? WHERE id = ?`, [s.info.startedAt, Date.now(), s.info.id]);
  },

  chat(s: Session, m: ChatMessage) {
    write(`INSERT INTO chat_messages (id, session_id, from_uid, from_name, to_uid, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [
      m.id, s.info.id, m.from, m.fromName, m.to, m.text, m.at,
    ]);
  },

  /** The host removed someone, or let them back in. */
  removed(s: Session, uid: string) {
    const name = s.removed.get(uid);
    if (name === undefined) write(`DELETE FROM session_removed WHERE session_id = ? AND uid = ?`, [s.info.id, uid]);
    else write(`INSERT OR REPLACE INTO session_removed (session_id, uid, name) VALUES (?, ?, ?)`, [s.info.id, uid, name]);
  },

  /** The board changed; it will be snapshotted on the next tick. */
  boardChanged(s: Session) {
    if (dbEnabled) dirty.add(s.info.id);
  },

};

/* ------------------------------------------------------------------ */
/* Nothing is kept after a meeting                                     */
/* ------------------------------------------------------------------ */

/**
 * While a meeting is live, its whiteboard and private messages are kept so a
 * server update in the middle doesn't lose them. When it ends (or is left idle),
 * all of it is erased: the board, messages, settings and the meeting itself.
 * Slides are never stored at all (see slides.ts).
 */
export async function erase(sessionId: string) {
  dirty.delete(sessionId);
  if (!dbEnabled) return;
  for (const table of ['board_snapshots', 'chat_messages', 'session_participants', 'hand_raises', 'session_settings', 'session_kind', 'session_schedule', 'session_limits', 'session_removed']) {
    await query(`DELETE FROM ${table} WHERE session_id = ?`, [sessionId]).catch((e) => console.error(`[db] erase ${table}:`, (e as Error).message));
  }
  await query(`DELETE FROM class_sessions WHERE id = ?`, [sessionId]).catch((e) => console.error('[db] erase session:', (e as Error).message));
  if (r2Enabled) await deleteObject(boardKey(sessionId)).catch((e) => console.error('[r2] erase board:', (e as Error).message));
}

/**
 * Clear out anything left from meetings that are over: ended or long idle ones,
 * attendance and raised hands from older versions, and slides stored in R2 by
 * older versions. Runs when the server starts and every hour.
 */
export async function purgeOld(): Promise<number> {
  if (!dbEnabled) return 0;
  let n = 0;
  try {
    const now = Date.now();
    // Over: ended; scheduled but past its expiry; or live, idle too long and past any expiry.
    const old = await query<{ id: string }>(
      `SELECT s.id FROM class_sessions s LEFT JOIN session_schedule t ON t.session_id = s.id
       WHERE s.status = 'ended'
          OR (s.status = 'scheduled' AND (t.expires_at IS NULL OR t.expires_at < ?))
          OR (s.status = 'live' AND s.last_active < ? AND (t.expires_at IS NULL OR t.expires_at < ?))`,
      [now, now - config.sessionIdleMs, now],
    );
    // A scheduled free class whose time passed while the server was off was never used.
    await query(`DELETE FROM free_classes WHERE session_id IN (SELECT id FROM class_sessions WHERE status = 'scheduled' AND id IN (SELECT session_id FROM session_schedule WHERE expires_at < ?))`, [now]);
    for (const { id } of old) {
      if (store.get(id) && !store.get(id)!.ended) continue;
      await erase(id);
      n++;
    }
    await query(`DELETE FROM session_participants`);
    await query(`DELETE FROM hand_raises`);
    await query(`DELETE FROM reports WHERE at < ?`, [now - KEEP_MS]);
    for (const t of ['board_snapshots', 'chat_messages', 'session_settings', 'session_kind', 'session_schedule', 'session_limits', 'session_removed']) {
      await query(`DELETE FROM ${t} WHERE session_id NOT IN (SELECT id FROM class_sessions)`);
    }
  } catch (e) {
    console.error('[db] purge:', (e as Error).message);
  }
  if (r2Enabled) {
    try {
      const live = new Set((await query<{ id: string }>(`SELECT id FROM class_sessions`)).map((r) => r.id));
      for (const key of await listKeys('slides/')) await deleteObject(key);
      for (const key of await listKeys('boards/')) {
        const id = key.slice('boards/'.length).replace(/\.json\.gz$/, '');
        if (!live.has(id)) await deleteObject(key);
      }
    } catch (e) {
      console.error('[r2] purge:', (e as Error).message);
    }
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* Board snapshots                                                     */
/* ------------------------------------------------------------------ */

const dirty = new Set<string>();

async function snapshot(s: Session) {
  if (!dbEnabled) return;
  dirty.delete(s.info.id);
  const gz = encodeBoard(s.board);
  const now = Date.now();
  try {
    // The board goes to R2 when configured (no size limit); otherwise inline in D1.
    let location: 'r2' | 'd1' = 'd1';
    let data = '';
    if (r2Enabled) {
      try {
        await putObject(boardKey(s.info.id), gz, 'application/gzip');
        location = 'r2';
      } catch (e) {
        console.error('[r2] board save failed, keeping it in D1 instead:', (e as Error).message);
      }
    }
    if (location === 'd1') {
      data = gz.toString('base64');
      if (data.length > MAX_SNAPSHOT_BYTES) {
        console.warn(`[db] board for ${s.info.code} is ${data.length} bytes — too large for a D1 row; configure R2`);
        return;
      }
    }
    await query(
      `INSERT INTO board_snapshots (session_id, seq, pages, strokes, location, bytes, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id) DO UPDATE SET seq = excluded.seq, pages = excluded.pages, strokes = excluded.strokes,
         location = excluded.location, bytes = excluded.bytes, data = excluded.data, updated_at = excluded.updated_at`,
      [s.info.id, s.board.seq, s.board.pages, s.board.order.length, location, gz.length, data, now],
    );
    await query(`UPDATE class_sessions SET last_active = ? WHERE id = ?`, [now, s.info.id]);
  } catch (e) {
    dirty.add(s.info.id); // try again next tick
    console.error('[db] snapshot failed:', (e as Error).message);
  }
}

let running = false;
async function tick() {
  if (running || !dirty.size) return;
  running = true;
  try {
    for (const id of [...dirty]) {
      const s = store.get(id);
      if (s) await snapshot(s);
      else dirty.delete(id);
    }
  } finally {
    running = false;
  }
}

/** Save every changed board now (used on shutdown). */
export async function flushAll() {
  for (const id of [...dirty]) {
    const s = store.get(id);
    if (s) await snapshot(s);
  }
}

export function startSnapshots() {
  if (!dbEnabled) return;
  setInterval(() => void tick(), config.snapshotEveryMs).unref();
  setInterval(() => void purgeOld(), 3600_000).unref();
}

/* ------------------------------------------------------------------ */
/* Restore after a restart                                             */
/* ------------------------------------------------------------------ */

interface Row {
  id: string;
  code: string;
  subject: string;
  topic: string;
  teacher_uid: string;
  teacher_name: string;
  board_key: string;
  started_at: number;
  status: string;
  starts_at: number | null;
  expires_at: number | null;
  size: number | null;
  kind: string | null;
  max_people: number | null;
  max_minutes: number | null;
  location: 'r2' | 'd1' | null;
  data: string | null;
}

/** Bring back meetings that were live (with their boards) or scheduled when the server stopped. */
export async function restoreLiveSessions(): Promise<number> {
  if (!dbEnabled) return 0;
  const now = Date.now();
  const rows = await query<Row>(
    `SELECT s.id, s.code, s.subject, s.topic, s.teacher_uid, s.teacher_name, s.board_key, s.started_at, s.status, t.starts_at, t.expires_at, c.size, k.kind, l.max_people, l.max_minutes, b.location, b.data
     FROM class_sessions s LEFT JOIN board_snapshots b ON b.session_id = s.id LEFT JOIN session_settings c ON c.session_id = s.id
       LEFT JOIN session_kind k ON k.session_id = s.id LEFT JOIN session_schedule t ON t.session_id = s.id
       LEFT JOIN session_limits l ON l.session_id = s.id
     WHERE (s.status = 'live' AND (s.last_active > ? OR t.expires_at > ?)) OR (s.status = 'scheduled' AND t.expires_at > ?)`,
    [now - config.sessionIdleMs, now, now],
  );
  for (const r of rows) {
    let board: BoardState | undefined;
    try {
      if (r.location === 'r2') {
        const gz = await getObject(boardKey(r.id));
        if (gz) board = decodeBoard(gz);
      } else if (r.data) {
        board = decodeBoard(Buffer.from(r.data, 'base64'));
      }
    } catch (e) {
      console.error(`[db] could not read snapshot for ${r.code}:`, (e as Error).message);
    }
    const restored = store.adopt(
      {
        info: {
          id: r.id, code: r.code, subject: r.subject, topic: r.topic, teacherName: r.teacher_name, startedAt: r.started_at,
          size: r.size ?? 40, kind: r.kind === 'meeting' ? 'meeting' : 'class',
          state: r.status === 'scheduled' ? 'scheduled' : 'live',
          ...(r.starts_at && r.expires_at ? { startsAt: r.starts_at, expiresAt: r.expires_at } : {}),
          ...(r.max_people ? { maxPeople: r.max_people } : {}),
          ...(r.max_minutes ? { maxMinutes: r.max_minutes } : {}),
        },
        teacherUid: r.teacher_uid,
        boardKey: r.board_key,
      },
      board,
    );
    try {
      for (const p of await query<{ uid: string; name: string }>(`SELECT uid, name FROM session_removed WHERE session_id = ?`, [r.id])) restored.removed.set(p.uid, p.name);
    } catch (e) {
      console.error(`[db] could not read who was removed from ${r.code}:`, (e as Error).message);
    }
    // Bring the class's private messages back too.
    try {
      const msgs = await query<{ id: string; from_uid: string; from_name: string; to_uid: string; text: string; at: number }>(
        `SELECT id, from_uid, from_name, to_uid, text, at FROM chat_messages WHERE session_id = ? ORDER BY at DESC LIMIT 2500`,
        [r.id],
      );
      restored.chats = msgs.reverse().map((m) => ({ id: m.id, from: m.from_uid, fromName: m.from_name, to: m.to_uid, text: m.text, at: m.at }));
    } catch (e) {
      console.error(`[db] could not read messages for ${r.code}:`, (e as Error).message);
    }
  }
  return rows.length;
}
