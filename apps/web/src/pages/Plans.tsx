import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FREE_CLASS, PLANS, planById, type BillingState } from '@net360/protocol';
import { useAuth } from '../lib/auth.tsx';
import { api } from '../lib/api.ts';
import { isApp } from '../lib/native.ts';
import { MANAGE_URL, type Offer } from '../lib/store.ts';
import { Lobby } from '../components/Lobby.tsx';
import { SignIn } from '../components/SignIn.tsx';
import { Icon } from '../components/Icons.tsx';

/**
 * Plans for hosts. They are bought only in the Android app, at Google Play's own price.
 * The website says what each plan gives, sends people to the app, and uses the plan they have.
 */
export default function Plans() {
  const { ready, user, headers, storeKey, appUrl } = useAuth();
  const [state, setState] = useState<BillingState | null>(null);
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [tries, setTries] = useState(0);
  const signIn = useRef<HTMLDivElement>(null);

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
    setOffers(null);
    import('../lib/store.ts')
      .then((m) => m.offers(user.uid, storeKey))
      .then((o) => !off && setOffers(o))
      .catch((e) => {
        console.error('[plans] Google Play:', (e as Error)?.message);
        if (!off) setOffers([]);
      });
    return () => {
      off = true;
    };
  }, [user, storeKey, tries]);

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
  /** In the app, signed in: still asking Google Play for its prices. */
  const asking = isApp && Boolean(user) && Boolean(storeKey) && offers === null;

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
                {offer && (
                  <span className="plans__price">
                    <b>{offer.price}</b>
                    <small>a month</small>
                  </span>
                )}
                {mine ? (
                  <span className="plans__mine">Your plan</span>
                ) : (
                  isApp && (
                    <button
                      className="btn btn--primary btn--sm"
                      disabled={Boolean(busy) || !ready || (Boolean(user) && !offer)}
                      onClick={() => {
                        if (!user) signIn.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        else if (offer) void act(p.id, (m) => m.buy(user.uid, storeKey!, offer), `You now have ${p.name}.`);
                      }}
                    >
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

        {ready && !user && isApp && (
          <div className="plans__signin" ref={signIn}>
            <SignIn prompt="Sign in to see prices and subscribe. Google Play takes the payment." />
          </div>
        )}

        {asking && <p className="muted small">Getting prices from Google Play…</p>}
        {user && isApp && !buyable && !asking && (
          <p className="muted small">
            Google Play didn’t send the prices, so plans can’t be bought right now.{' '}
            {storeKey && <button className="link" onClick={() => setTries((n) => n + 1)}>Try again</button>}
          </p>
        )}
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
        {!isApp && ready && (
          appUrl ? (
            <>
              <a className="btn btn--primary btn--wide" href={appUrl} target="_blank" rel="noreferrer">
                Get the Android app
              </a>
              <p className="muted small">
                Plans are bought in the Meeto360 Android app. Sign in there with the same account{user?.email ? ` (${user.email})` : ''}, and your plan works here too.
              </p>
            </>
          ) : (
            <p className="plans__soon">
              <b>The Android app is coming soon to Google Play.</b> Plans are bought there, not on this website. Your plan will work here too.
            </p>
          )
        )}
        {!isApp && ready && !user && <SignIn prompt="Already have a plan? Sign in to see it." />}
        <p className="plans__legal">
          <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link>
        </p>
      </div>
    </Lobby>
  );
}
