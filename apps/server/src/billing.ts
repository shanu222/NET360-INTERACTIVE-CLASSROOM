import { createHash, timingSafeEqual } from 'node:crypto';
import { FREE_CLASS, PLANS, planById, type BillingState, type PlanId } from '@net360/protocol';
import { config, dbEnabled } from './config.ts';
import { query } from './db.ts';
import type { User } from './auth.ts';

/**
 * Who may host what.
 *
 * Plans are bought only in the Android app (Google Play, through RevenueCat), with the
 * host's account ID as the RevenueCat customer. The server asks RevenueCat what that
 * account has paid for and keeps a copy, so the same plan works in the app and on the
 * website. Nothing a client says about its own plan is ever trusted.
 */
export const billingReady = Boolean(config.billing.revenuecatKey);
/** Limits apply only when switched on, so hosts are never asked to pay before they can. */
export const billingEnforced = config.billing.enforce;

interface Sub {
  plan: PlanId | null;
  expiresAt: number;
  renews: boolean;
  checkedAt: number;
}

const FRESH_MS = 5 * 60_000;
/** If RevenueCat can't be reached, a plan that has just run out keeps working this long. */
const GRACE_MS = 24 * 3600_000;
const NONE: Sub = { plan: null, expiresAt: 0, renews: false, checkedAt: 0 };
const cache = new Map<string, Sub>();

/* ------------------------------------------------------------------ */
/* Paid plans                                                          */
/* ------------------------------------------------------------------ */

interface RcEntitlement {
  expires_date: string | null;
  grace_period_expires_date?: string | null;
  product_identifier: string;
}
interface RcSubscription {
  unsubscribe_detected_at?: string | null;
}

/** The best plan in a RevenueCat customer record that is paid for right now. */
export function planFromCustomer(subscriber: { entitlements?: Record<string, RcEntitlement>; subscriptions?: Record<string, RcSubscription> }, now = Date.now()): Omit<Sub, 'checkedAt'> {
  // Largest plan first: an upgrade counts at once, even while the old one runs out.
  for (const p of [...PLANS].reverse()) {
    const e = subscriber.entitlements?.[p.id];
    if (!e) continue;
    const end = Math.max(e.expires_date ? Date.parse(e.expires_date) : Infinity, e.grace_period_expires_date ? Date.parse(e.grace_period_expires_date) : 0);
    if (!(end > now)) continue;
    const sub = Object.entries(subscriber.subscriptions ?? {}).find(([id]) => id.split(':')[0] === e.product_identifier.split(':')[0])?.[1];
    // A plan without an end date was granted by hand.
    const expiresAt = Number.isFinite(end) ? end : now + 365 * 24 * 3600_000;
    return { plan: p.id, expiresAt, renews: Boolean(sub) && !sub!.unsubscribe_detected_at };
  }
  return { plan: null, expiresAt: 0, renews: false };
}

async function fetchPlan(uid: string): Promise<Sub> {
  const res = await fetch(`${config.billing.revenuecatApi}/v1/subscribers/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${config.billing.revenuecatKey}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`RevenueCat HTTP ${res.status}`);
  const body = (await res.json()) as { subscriber?: Parameters<typeof planFromCustomer>[0] };
  if (!body.subscriber) throw new Error('RevenueCat: unexpected answer');
  return { ...planFromCustomer(body.subscriber), checkedAt: Date.now() };
}

async function saved(uid: string): Promise<Sub | null> {
  const [r] = await query<{ plan: PlanId | null; expires_at: number; renews: number; checked_at: number }>(
    `SELECT plan, expires_at, renews, checked_at FROM host_plans WHERE uid = ?`,
    [uid],
  );
  return r ? { plan: r.plan, expiresAt: r.expires_at, renews: Boolean(r.renews), checkedAt: r.checked_at } : null;
}

const asking = new Map<string, Promise<Sub>>();

/** The host's plan. `force` skips the copy (after a purchase, or when RevenueCat says it changed). */
export async function hostPlan(uid: string, force = false): Promise<Sub> {
  const now = Date.now();
  let cur = cache.get(uid) ?? null;
  const fresh = (s: Sub | null) => Boolean(s && now - s.checkedAt < FRESH_MS && (!s.plan || s.expiresAt > now));
  if (!force && fresh(cur)) return cur!;
  if (!cur && dbEnabled) cur = await saved(uid).catch(() => null);
  if (!force && fresh(cur)) {
    cache.set(uid, cur!);
    return cur!;
  }
  if (!billingReady) return cur && cur.expiresAt > now ? cur : NONE;
  // Several screens asking at once share one request.
  let p = asking.get(uid);
  if (!p) {
    p = fetchPlan(uid).finally(() => asking.delete(uid));
    asking.set(uid, p);
  }
  try {
    const s = await p;
    cache.set(uid, s);
    if (dbEnabled) {
      await query(
        `INSERT INTO host_plans (uid, plan, expires_at, renews, checked_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (uid) DO UPDATE SET plan = excluded.plan, expires_at = excluded.expires_at, renews = excluded.renews, checked_at = excluded.checked_at`,
        [uid, s.plan, s.expiresAt, s.renews ? 1 : 0, s.checkedAt],
      ).catch((e) => console.error('[billing] save:', (e as Error).message));
    }
    return s;
  } catch (e) {
    console.error('[billing] could not check a plan:', (e as Error).message);
    return cur?.plan && cur.expiresAt + GRACE_MS > now ? cur : NONE;
  }
}

/* ------------------------------------------------------------------ */
/* The one free class                                                  */
/* ------------------------------------------------------------------ */

/** Without a database (local development) the free class is remembered in memory. */
const usedInMemory = new Map<string, string>();

/**
 * One free class per person: keyed by a one-way hash of the email address, so
 * deleting the account and signing up again doesn't give another one.
 */
export const hostKey = (u: User) => createHash('sha256').update(`free-class:${(u.email ?? u.uid).trim().toLowerCase()}`).digest('base64url');

async function freeUsed(key: string): Promise<boolean> {
  if (!dbEnabled) return usedInMemory.has(key);
  return (await query(`SELECT 1 FROM free_classes WHERE host_key = ?`, [key])).length > 0;
}

/** Take the free class for this session; false if it was used before. Safe if two requests race. */
async function takeFree(key: string, sessionId: string): Promise<boolean> {
  if (!dbEnabled) {
    if (usedInMemory.has(key)) return false;
    usedInMemory.set(key, sessionId);
    return true;
  }
  await query(`INSERT OR IGNORE INTO free_classes (host_key, session_id, used_at) VALUES (?, ?, ?)`, [key, sessionId, Date.now()]);
  const [r] = await query<{ session_id: string }>(`SELECT session_id FROM free_classes WHERE host_key = ?`, [key]);
  return r?.session_id === sessionId;
}

/** A scheduled free class that never started (cancelled or expired) doesn't count. */
export async function giveBackFree(sessionId: string) {
  for (const [k, id] of usedInMemory) if (id === sessionId) usedInMemory.delete(k);
  if (dbEnabled) await query(`DELETE FROM free_classes WHERE session_id = ?`, [sessionId]).catch((e) => console.error('[billing] free class:', (e as Error).message));
}

/* ------------------------------------------------------------------ */
/* Rules                                                               */
/* ------------------------------------------------------------------ */

export interface Limits {
  maxPeople?: number;
  maxMinutes?: number;
}

/**
 * May this host open a session of this size? Returns the limits it runs under, or
 * why not. `minutes` is the planned length of a scheduled one.
 */
export async function allowSession(user: User, sessionId: string, size: number, minutes?: number): Promise<{ limits: Limits } | { error: string }> {
  if (!billingEnforced) return { limits: {} };
  const plan = planById((await hostPlan(user.uid)).plan);
  if (plan) {
    if (size > plan.people) return { error: `Your ${plan.name} plan is for up to ${plan.people} people. Choose a smaller size or a bigger plan.` };
    return { limits: { maxPeople: plan.people } };
  }
  const limits = { maxPeople: FREE_CLASS.people, maxMinutes: FREE_CLASS.minutes };
  const key = hostKey(user);
  try {
    if (await freeUsed(key)) return { error: 'You have used your free class. Choose a plan to host more.' };
    if (size > FREE_CLASS.people) return { error: `Your free class is for up to ${FREE_CLASS.people} people. Choose ${FREE_CLASS.people}, or a plan for more.` };
    if (minutes && minutes > FREE_CLASS.minutes) return { error: `Your free class can last up to ${FREE_CLASS.minutes} minutes. Choose a shorter time, or a plan.` };
    if (!(await takeFree(key, sessionId))) return { error: 'You have used your free class. Choose a plan to host more.' };
  } catch (e) {
    // The database is unreachable: let the class go ahead, within the free limits.
    console.error('[billing] free class check:', (e as Error).message);
  }
  return { limits };
}

/** What the plans page and the create form show. */
export async function billingState(user: User, force = false): Promise<BillingState> {
  const s = await hostPlan(user.uid, force);
  const used = await freeUsed(hostKey(user)).catch(() => false);
  return {
    enforced: billingEnforced,
    plan: s.plan,
    renewsAt: s.plan ? s.expiresAt : null,
    renews: s.renews,
    freeUsed: used,
    appUrl: config.billing.appUrl,
  };
}

/** Everything about a deleted account, except the one-way mark that its free class was used. */
export async function forgetHost(uid: string) {
  cache.delete(uid);
  if (dbEnabled) await query(`DELETE FROM host_plans WHERE uid = ?`, [uid]);
}

/* ------------------------------------------------------------------ */
/* RevenueCat's messages                                               */
/* ------------------------------------------------------------------ */

export function webhookAllowed(header: string | undefined): boolean {
  const want = config.billing.webhookAuth;
  if (!want || !header) return false;
  const a = createHash('sha256').update(header).digest();
  const b = createHash('sha256').update(want).digest();
  return timingSafeEqual(a, b);
}

/** Accounts a RevenueCat event is about (a transfer names both sides). */
export function accountsIn(event: Record<string, unknown> | undefined): string[] {
  const ids = [event?.app_user_id, event?.original_app_user_id, ...['aliases', 'transferred_from', 'transferred_to'].flatMap((k) => (Array.isArray(event?.[k]) ? (event![k] as unknown[]) : []))];
  return [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 128 && !x.startsWith('$RCAnonymousID')))].slice(0, 20);
}
