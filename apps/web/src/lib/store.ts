import { PLANS, type PlanId } from '@net360/protocol';
import type { PurchasesPackage } from '@revenuecat/purchases-capacitor';

/**
 * Buying a plan in the Android app: Google Play takes the payment, RevenueCat records
 * it under the host's account ID. The server then reads it from RevenueCat — nothing
 * here decides what a host may do.
 */
export interface Offer {
  plan: PlanId;
  /** Google Play's own price for this person, e.g. "$9.99" or "Rs 2,800". */
  price: string;
  pack: PurchasesPackage;
}

let account = '';

async function ready(uid: string, apiKey: string) {
  const { Purchases: P } = await import('@revenuecat/purchases-capacitor');
  if (!account) await P.configure({ apiKey, appUserID: uid });
  else if (account !== uid) await P.logIn({ appUserID: uid });
  account = uid;
  return P;
}

const planOf = (productId: string): PlanId | undefined => PLANS.find((p) => productId.split(':')[0] === `meeto360_${p.id}`)?.id;

export async function offers(uid: string, apiKey: string): Promise<Offer[]> {
  const P = await ready(uid, apiKey);
  const all = (await P.getOfferings()).current?.availablePackages ?? [];
  return PLANS.flatMap((p) => {
    const pack = all.find((x) => planOf(x.product.identifier) === p.id);
    return pack ? [{ plan: p.id, price: pack.product.priceString, pack }] : [];
  });
}

/** Returns false if the person closed Google Play's window. */
export async function buy(uid: string, apiKey: string, offer: Offer): Promise<boolean> {
  const P = await ready(uid, apiKey);
  // Changing plan replaces the old subscription, so nobody pays for two.
  const { customerInfo } = await P.getCustomerInfo();
  const old = customerInfo.activeSubscriptions.map((id) => id.split(':')[0]).find((id) => planOf(id) && planOf(id) !== offer.plan);
  const { STORE_REPLACEMENT_MODE: Mode } = await import('@revenuecat/purchases-capacitor');
  const people = (id?: PlanId) => PLANS.find((p) => p.id === id)?.people ?? 0;
  // Going up: pay the difference now. Going down: what was paid becomes extra time.
  const replacementMode = old && people(planOf(old)) < people(offer.plan) ? Mode.CHARGE_PRORATED_PRICE : Mode.WITH_TIME_PRORATION;
  try {
    await P.purchasePackage({ aPackage: offer.pack, ...(old ? { storeProductChangeInfo: { oldProductIdentifier: old, replacementMode } } : {}) });
    return true;
  } catch (e) {
    if ((e as { userCancelled?: boolean | null })?.userCancelled || /cancel/i.test(String((e as Error)?.message))) return false;
    throw e;
  }
}

/** Bring back a plan bought earlier with this Google Play account. */
export async function restore(uid: string, apiKey: string) {
  const P = await ready(uid, apiKey);
  await P.restorePurchases();
}

export const MANAGE_URL = 'https://play.google.com/store/account/subscriptions?package=com.sustainablesolution360.meeto360';
