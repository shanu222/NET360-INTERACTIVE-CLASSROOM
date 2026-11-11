import type { SessionInfo } from '@net360/protocol';
import { apiPath } from './env.ts';

async function call<T>(path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiPath(path), {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  } catch {
    throw new Error('Cannot reach Meeto360. Check your connection and try again.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  startClass: (
    headers: Record<string, string>,
    subject: string,
    topic: string,
    size: number,
    kind: 'meeting' | 'class' = 'class',
    plan?: { startsAt: number; duration: number },
  ) =>
    call<{ session: SessionInfo; boardKey: string; padKey: string }>('/api/sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject, topic, size, kind, ...(plan ?? {}) }),
    }),
  mine: (headers: Record<string, string>) => call<{ sessions: MySession[] }>('/api/sessions/mine', { headers }),
  update: (headers: Record<string, string>, id: string, changes: { subject?: string; topic?: string; startsAt?: number; duration?: number }) =>
    call<{ session: SessionInfo }>(`/api/sessions/${id}`, { method: 'PATCH', headers, body: JSON.stringify(changes) }),
  cancel: (headers: Record<string, string>, id: string) => call<{ ok: true }>(`/api/sessions/${id}`, { method: 'DELETE', headers }),
  owner: (headers: Record<string, string>, id: string) =>
    call<{ session: SessionInfo; boardKey: string; padKey: string }>(`/api/sessions/${id}/owner`, { headers }),
  me: (headers: Record<string, string>) => call<{ name: string; email: string | null; canTeach: boolean }>('/api/me', { headers }),
  lookup: (code: string) => call<{ session: SessionInfo; present: number; now?: number }>(`/api/join/${encodeURIComponent(code)}`, { cache: 'no-store' }),
};

/** One of the host's own meetings (live now or scheduled). */
export type MySession = SessionInfo & { present: number; hostIn: boolean };

/** Join and board links always point at the web app (this origin), not the API server. */
export const joinUrl = (code: string) => `${location.origin}/join?code=${code}`;
export const boardUrl = (sessionId: string, key: string) => `${location.origin}/board/${sessionId}?k=${key}`;
export const padUrl = (sessionId: string, key: string) => `${location.origin}/pad/${sessionId}?k=${key}`;
