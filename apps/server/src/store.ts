import { customAlphabet, nanoid } from 'nanoid';
import {
  CODE_ALPHABET,
  TAIL_LIMIT,
  applyEvent,
  emptyBoard,
  type BoardEvent,
  type ChatMessage,
  type ChatSeen,
  type BoardState,
  type ClassState,
  type RosterEntry,
  type SessionInfo,
} from '@net360/protocol';
import { config } from './config.ts';

const makeCode = customAlphabet(CODE_ALPHABET, 6);

export interface Session {
  info: SessionInfo;
  teacherUid: string;
  boardKey: string;
  board: BoardState;
  /** Recent events for fast catch-up; `log[0].seq` is the oldest kept. */
  log: BoardEvent[];
  roster: Map<string, RosterEntry & { sockets: number }>;
  cls: ClassState;
  ended: boolean;
  lastActive: number;
  /** Private teacher–student messages (most recent kept in memory). */
  chats: ChatMessage[];
  /** Read receipts, keyed `${by}|${peer}`. */
  seen: Map<string, ChatSeen>;
  /** Who may speak (see AudioState). */
  audio: { open: boolean; allowed: Set<string>; blocked: Set<string> };
  /** Presenting: the student allowed to present (if any) and who's asking. */
  present: { uid: string | null; requests: Map<string, string> };
  /** Slide images uploaded in this class. */
  slides: number;
  /** Which audio server this class is on (see media.ts); null until someone joins the audio. */
  media: { server: number | null; movedAt: number; failed: Map<string, number> };
  /** People the host removed (uid → name); they can't come back unless the host allows it. */
  removed: Map<string, string>;
  /** Time warnings already given (free class). */
  warned: Set<number>;
}

/**
 * In-memory session store. One process holds every live classroom — enough for
 * the MVP (dozens of rooms of 40). Persistence to Firestore and a Redis adapter
 * for multiple instances slot in behind this module later.
 */
class Store {
  private byId = new Map<string, Session>();
  private byCode = new Map<string, string>();

  create(
    teacher: { uid: string; name: string },
    subject: string,
    topic: string,
    size = 40,
    kind: 'meeting' | 'class' = 'class',
    plan?: { startsAt: number; expiresAt: number },
    id = nanoid(12),
  ): Session {
    let code = makeCode();
    while (this.byCode.has(code) || this.gone.has(code)) code = makeCode();
    const s: Session = {
      info: {
        id, code, subject, topic, teacherName: teacher.name, startedAt: Date.now(), size, kind,
        state: plan ? 'scheduled' : 'live',
        ...(plan ? { startsAt: plan.startsAt, expiresAt: plan.expiresAt } : {}),
      },
      teacherUid: teacher.uid,
      boardKey: nanoid(24),
      board: emptyBoard(),
      log: [],
      roster: new Map(),
      cls: { showJoin: true, present: 0, live: !plan },
      ended: false,
      lastActive: Date.now(),
      chats: [],
      seen: new Map(),
      audio: { open: false, allowed: new Set(), blocked: new Set() },
      present: { uid: null, requests: new Map() },
      slides: 0,
      media: { server: null, movedAt: 0, failed: new Map() },
      removed: new Map(),
      warned: new Set(),
    };
    this.byId.set(id, s);
    this.byCode.set(code, id);
    return s;
  }

  /** Re-create a session restored from the database after a restart. */
  adopt(saved: Pick<Session, 'info' | 'teacherUid' | 'boardKey'>, board?: BoardState): Session {
    const s: Session = {
      ...saved,
      board: board ?? emptyBoard(),
      // The event log is not persisted: reconnecting clients get a snapshot (epoch changed).
      log: [],
      roster: new Map(),
      cls: { showJoin: !board || board.order.length === 0, present: 0, live: saved.info.state !== 'scheduled' },
      ended: false,
      lastActive: Date.now(),
      chats: [],
      seen: new Map(),
      audio: { open: false, allowed: new Set(), blocked: new Set() },
      present: { uid: null, requests: new Map() },
      slides: 0,
      media: { server: null, movedAt: 0, failed: new Map() },
      removed: new Map(),
      warned: new Set(),
    };
    this.byId.set(s.info.id, s);
    this.byCode.set(s.info.code, s.info.id);
    return s;
  }

  all(): Session[] {
    return [...this.byId.values()];
  }

  get(id: string) {
    return this.byId.get(id);
  }

  byJoinCode(code: string) {
    const id = this.byCode.get(code.toUpperCase());
    return id ? this.byId.get(id) : undefined;
  }

  /** Stamp, apply and log one board event. */
  append(s: Session, ev: BoardEvent) {
    applyEvent(s.board, ev);
    s.log.push(ev);
    if (s.log.length > TAIL_LIMIT * 1.2) s.log.splice(0, s.log.length - TAIL_LIMIT);
    s.lastActive = Date.now();
  }

  /** Events after `lastSeq`, or null when the gap is too old (send a snapshot instead). */
  tailSince(s: Session, lastSeq: number): BoardEvent[] | null {
    if (lastSeq < 0) return null;
    if (lastSeq >= s.board.seq) return [];
    const first = s.log[0]?.seq ?? Infinity;
    if (lastSeq + 1 < first) return null;
    const idx = s.log.findIndex((e) => e.seq > lastSeq);
    return idx < 0 ? [] : s.log.slice(idx);
  }

  /** Every meeting a host has that hasn't ended: live ones first, then upcoming by start time. */
  forHost(uid: string): Session[] {
    return [...this.byId.values()]
      .filter((s) => s.teacherUid === uid && !s.ended)
      .sort((a, b) => (a.info.state === 'live' ? 0 : 1) - (b.info.state === 'live' ? 0 : 1) || (a.info.startsAt ?? a.info.startedAt) - (b.info.startsAt ?? b.info.startedAt));
  }

  /**
   * Codes of meetings that closed recently, so a late visitor is told why
   * ("expired", "cancelled", "ended") instead of "no such code". Kept for a day.
   */
  private gone = new Map<string, { why: GoneReason; at: number; subject: string; kind?: 'meeting' | 'class' }>();

  goneCode(code: string) {
    return this.gone.get(code.toUpperCase());
  }

  /** Forget a meeting entirely. */
  remove(id: string, why: GoneReason = 'ended') {
    const s = this.byId.get(id);
    if (!s) return;
    this.byId.delete(id);
    if (this.byCode.get(s.info.code) === id) this.byCode.delete(s.info.code);
    this.gone.set(s.info.code, { why, at: Date.now(), subject: s.info.subject, kind: s.info.kind });
    this.onRemove?.(id, s.info.state === 'scheduled');
  }

  /** Called when a meeting is forgotten (to erase its slides and saved data). */
  onRemove?: (id: string, neverStarted: boolean) => void;

  /**
   * Meetings left idle for a long time are closed and erased. A scheduled
   * meeting waits for its host until its link expires; a meeting still running
   * with people in it is never cut off by its expiry time.
   */
  sweep() {
    const now = Date.now();
    for (const [id, s] of this.byId) {
      const exp = s.info.expiresAt;
      if (s.info.state === 'scheduled') {
        if (exp && now > exp) this.remove(id, 'expired');
        continue;
      }
      const someoneIn = [...s.roster.values()].some((r) => r.online) || this.hostOnline?.(s);
      if (exp && now > exp && !someoneIn && now - s.lastActive > 15 * 60_000) this.remove(id, 'expired');
      else if (now - s.lastActive > config.sessionIdleMs && !someoneIn) this.remove(id, exp && now > exp ? 'expired' : 'ended');
    }
    for (const [code, g] of this.gone) if (now - g.at > 24 * 3600_000) this.gone.delete(code);
  }

  /** Set by the server: whether the host has a screen open in this meeting. */
  hostOnline?: (s: Session) => boolean;
}

export type GoneReason = 'ended' | 'expired' | 'cancelled';

export const store = new Store();
setInterval(() => store.sweep(), 60_000).unref();
