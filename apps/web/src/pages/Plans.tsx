import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FREE_CLASS, PLANS, planById, type BillingState } from '@net360/protocol';
import { useAuth } from '../lib/auth.tsx';
import { api } from '../lib/api.ts';
import { isApp } from '../lib/native.ts';
import { MANAGE_URL, type Offer } from '../lib/store.ts';
import { Lobby } from '../components/Lobby.tsx';
import { SignIn } from '../components/SignIn.tsx';
import { Icon } from '../components/Icons.tsx';

/** Plans for hosts. They are bought in the Android app; the website shows them and uses them. */
export default function Plans() {
  const { ready, user, headers, storeKey } = useAuth();
  const [state, setState] = useState<BillingState | null>(null);
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(
    async (fresh = false) => {
      const h = await headers();
      const s = await (fresh ? api.refreshBilling(h) : api.billing(h));
      setState(s);
      return s;
    },
    [headers],
  );

  useEffect(() => {
    if (!user) return;
    load().catch((e) => setErr((e as Error).message));
  }, [user, load]);

  // In the app: Google Play's own prices.
  useEffect(() => {
    if (!isApp || !user || !storeKey) return;
    let off = false;
    import('../lib/store.ts')
      .then((m) => m.offers(user.uid, storeKey))
      .then((o) => !off && setOffers(o))
      .catch(() => !off && setOffers([]));
    return () => {
      off = true;
    };
  }, [user, storeKey]);

  const act = async (what: string, run: (m: typeof import('../lib/store.ts')) => Promise<unknown>, done: string) => {
    if (!user || !storeKey) return;
    setBusy(what);
    setErr('');
    setNote('');
    try {
      if ((await run(await import('../lib/store.ts'))) === false) return;
      // RevenueCat can take a few seconds to have the purchase.
      let s = await load(true);
      for (let i = 0; i < 4 && !s.plan; i++) {
        await new Promise((r) => setTimeout(r, 3500));
        s = await load(true);
      }
      setNote(s.plan ? done : what === 'restore' ? 'No earlier plan was found for this Google Play account.' : 'Payment received. Your plan will show here in a moment.');
    } catch (e) {
      setErr((e as Error).message || 'That didn’t work. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const cur = planById(state?.plan);
  const date = state?.renewsAt ? new Date(state.renewsAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const buyable = isApp && Boolean(storeKey) && Boolean(offers?.length);

  return (
    <Lobby>
      <div className="card plans">
        <Link to="/?create=1" className="plans__back">
          <Icon.left /> Back
        </Link>
        <h1 className="card__title">Plans for hosts</h1>
        <p className="card__lede">
          Your first meeting or class is free, for up to {FREE_CLASS.people} people and {FREE_CLASS.minutes} minutes. Joining is always free.
        </p>

        {cur && (
          <p className="plans__now">
            <Icon.check /> <span>You have <b>{cur.name}</b>{date && (state?.renews ? `. It renews on ${date}.` : `. It ends on ${date}.`)}</span>
          </p>
        )}

        <ul className="plans__list">
          {PLANS.map((p) => {
            const offer = offers?.find((o) => o.plan === p.id);
            const mine = cur?.id === p.id;
            return (
              <li key={p.id} className={mine ? 'is-mine' : ''}>
                <span className="plans__what">
                  <strong>{p.name}</strong>
                  <small>Up to {p.people} people in each meeting or class</small>
                </span>
                <span className="plans__price">
                  <b>{offer?.price ?? `$${p.usd.toFixed(2)}`}</b>
                  <small>a month</small>
                </span>
                {mine ? (
                  <span className="plans__mine">Your plan</span>
                ) : (
                  buyable && offer && (
                    <button className="btn btn--primary btn--sm" disabled={Boolean(busy)} onClick={() => act(p.id, (m) => m.buy(user!.uid, storeKey!, offer), `You now have ${p.name}.`)}>
                      {busy === p.id ? 'Opening…' : cur ? 'Switch' : 'Subscribe'}
                    </button>
                  )
                )}
              </li>
            );
          })}
        </ul>

        {note && <p className="plans__note">{note}</p>}
        {err && <p className="form-error">{err}</p>}

        {ready && !user && <SignIn prompt="Sign in to see your plan." />}

        {user && isApp && !buyable && (offers !== null || !storeKey) && <p className="muted small">Plans can’t be bought right now. Please try again later.</p>}
        {user && buyable && (
          <>
            <p className="muted small">
              Paid through Google Play. The plan renews every month until you cancel, which you can do at any time in Google Play. It also works on meeto360.com when you sign in with {user.email ?? 'this account'}.
            </p>
            <div className="plans__links">
              <button className="link" disabled={Boolean(busy)} onClick={() => act('restore', (m) => m.restore(user.uid, storeKey!), 'Your plan is back.')}>
                {busy === 'restore' ? 'Checking…' : 'Restore purchases'}
              </button>
              {cur && <a className="link" href={MANAGE_URL} target="_blank" rel="noreferrer">Manage or cancel</a>}
            </div>
          </>
        )}
        {user && !isApp && (
          <p className="muted small">
            {state?.appUrl ? (
              <>
                Subscribe in the <a href={state.appUrl}>Meeto360 Android app</a>. Your plan then works here too when you sign in with the same account{user.email ? ` (${user.email})` : ''}.
              </>
            ) : (
              <>Plans will be sold in the Meeto360 Android app, which is coming soon.</>
            )}
          </p>
        )}
        <p className="plans__legal">
          <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link>
        </p>
      </div>
    </Lobby>
  );
}
