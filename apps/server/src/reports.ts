import { createHash, timingSafeEqual } from 'node:crypto';
import { nanoid } from 'nanoid';
import { REPORT_REASONS, type ReportInput } from '@net360/protocol';
import { config, dbEnabled } from './config.ts';
import { query } from './db.ts';
import type { Session } from './store.ts';

/**
 * Reports made inside a meeting. The meeting itself is erased when it ends, so a
 * report keeps its own copy of what it is about, for 90 days.
 */
export interface Report {
  id: string;
  at: number;
  session_id: string;
  code: string;
  host_uid: string;
  from_uid: string;
  from_name: string;
  about_uid: string | null;
  about_name: string;
  reason: string;
  note: string;
  message: string | null;
  status: 'open' | 'done';
  outcome: string;
}
export const KEEP_MS = 90 * 24 * 3600_000;

/** Without a database (local development) reports are kept in memory. */
const inMemory: Report[] = [];

/** Work out what a report is about from the server's own records; null if it isn't valid. */
export function buildReport(s: Session, from: { uid: string; name: string; host: boolean }, r: ReportInput): Report | null {
  const reason = REPORT_REASONS.find((x) => x === r?.reason);
  if (!reason) return null;
  let about: { uid: string | null; name: string } | null = null;
  let message: string | null = null;
  if (r.messageId) {
    // Only a message this person could see, written by someone else.
    const m = s.chats.find((x) => x.id === r.messageId && x.from !== from.uid && (from.host || x.to === from.uid));
    if (!m) return null;
    about = { uid: m.from, name: m.fromName };
    message = m.text;
  } else if (r.about === 'content') about = { uid: null, name: 'Shared content' };
  else if (r.about === 'host') about = from.host ? null : { uid: s.teacherUid, name: s.info.teacherName };
  else {
    const uid = String(r.about ?? '');
    const name = s.roster.get(uid)?.name ?? s.removed.get(uid);
    if (name !== undefined && uid !== from.uid) about = { uid, name };
  }
  if (!about) return null;
  return {
    id: nanoid(12), at: Date.now(), session_id: s.info.id, code: s.info.code, host_uid: s.teacherUid,
    from_uid: from.uid, from_name: from.name, about_uid: about.uid, about_name: about.name,
    reason, note: String(r.note ?? '').trim().slice(0, 1000), message, status: 'open', outcome: '',
  };
}

/** Throws if it can't be saved, so the person is told to write to us instead. */
export async function saveReport(r: Report) {
  if (!dbEnabled) {
    inMemory.push(r);
    return;
  }
  const cols = Object.keys(r) as (keyof Report)[];
  await query(`INSERT INTO reports (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map((c) => r[c]));
}

export async function listReports(status: 'open' | 'done'): Promise<Report[]> {
  if (!dbEnabled) return inMemory.filter((r) => r.status === status).reverse();
  return query<Report>(`SELECT * FROM reports WHERE status = ? ORDER BY at DESC LIMIT 500`, [status]);
}

export async function closeReport(id: string, status: 'open' | 'done', outcome: string) {
  const r = inMemory.find((x) => x.id === id);
  if (r) Object.assign(r, { status, outcome });
  if (dbEnabled) await query(`UPDATE reports SET status = ?, outcome = ? WHERE id = ?`, [status, outcome, id]);
}

/** The RTL team's key, sent as x-rtl-admin-key. Only its SHA-256 is set on the server. */
export function adminAllowed(key: unknown): boolean {
  if (!/^[0-9a-f]{64}$/.test(config.adminKeySha256) || typeof key !== 'string' || !key) return false;
  return timingSafeEqual(createHash('sha256').update(key).digest(), Buffer.from(config.adminKeySha256, 'hex'));
}
