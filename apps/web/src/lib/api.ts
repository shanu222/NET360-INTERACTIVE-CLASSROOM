import type { BillingState, SessionInfo } from '@net360/protocol';
import { apiPath } from './env.ts';
import { isApp } from './native.ts';

/** An answer that says no; `status` tells why (402 = a plan is needed). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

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
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status);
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
  billing: (headers: Record<string, string>) => call<BillingState>('/api/billing', { headers }),
  refreshBilling: (headers: Record<string, string>) => call<BillingState>('/api/billing/refresh', { method: 'POST', headers }),
  deleteAccount: (headers: Record<string, string>) => call<{ ok: true }>('/api/me', { method: 'DELETE', headers }),
  lookup: (code: string) => call<{ session: SessionInfo; present: number; now?: number }>(`/api/join/${encodeURIComponent(code)}`, { cache: 'no-store' }),
};

/** One of the host's own meetings (live now or scheduled). */
export type MySession = SessionInfo & { present: number; hostIn: boolean };

/** Join and board links always point at the web app, not the API server (in the Android app: the public site). */
const WEB = isApp ? 'https://www.meeto360.com' : location.origin;
export const joinUrl = (code: string) => `${WEB}/join?code=${code}`;
export const boardUrl = (sessionId: string, key: string) => `${WEB}/board/${sessionId}?k=${key}`;
export const padUrl = (sessionId: string, key: string) => `${WEB}/pad/${sessionId}?k=${key}`;
