import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { CLASS_SIZES, CODE_ALPHABET, FREE_CLASS, PLANS, planById, type BillingState, type SessionKind } from '@net360/protocol';
import { useAuth } from '../lib/auth.tsx';
import { api, ApiError } from '../lib/api.ts';
import { SignIn } from '../components/SignIn.tsx';
import { Lobby } from '../components/Lobby.tsx';
import { Agree, useTerms } from '../components/Safety.tsx';
import { Icon } from '../components/Icons.tsx';
import { MyMeetings, ScheduleFields, Scheduled, planProblem, planTime, type Plan } from '../components/Meetings.tsx';
import { nextSlot, toInputs } from '../lib/when.ts';
import type { SessionInfo } from '@net360/protocol';

const remembered = <T,>(key: string, ok: (v: string) => T | null, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return (v !== null ? ok(v) : null) ?? fallback;
  } catch {
    return fallback;
  }
};
const remember = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* private mode */
  }
};

/** The front door: join with a code, or sign in and create a meeting or class. */
export default function Home() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { ready, user, headers, signOut } = useAuth();
  const [tab, setTab] = useState<'join' | 'create'>(() => (params.has('create') || sessionStorage.getItem('n360.signingIn') ? 'create' : 'join'));
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<SessionKind>(() => remembered('n360.kind', (v) => (v === 'class' || v === 'meeting' ? v : null), 'meeting'));
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [size, setSize] = useState<number>(() =>
    remembered('n360.size', (v) => ((CLASS_SIZES as readonly number[]).includes(Number(v)) ? Number(v) : null), CLASS_SIZES[0]),
  );
  const terms = useTerms();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [when, setWhen] = useState<'now' | 'later'>(() => (params.has('schedule') ? 'later' : 'now'));
  const [plan, setPlan] = useState<Plan>(() => ({ ...toInputs(nextSlot()), duration: 60 }));
  const [scheduled, setScheduled] = useState<SessionInfo | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [needPlan, setNeedPlan] = useState(false);
  const [billing, setBilling] = useState<BillingState | null>(null);
  useEffect(() => {
    if (!user) return setBilling(null);
    headers()
      .then((h) => api.billing(h))
      .then(setBilling)
      .catch(() => setBilling(null)); // the server still checks when a class is created
  }, [user, headers, refresh]);
  const myPlan = planById(billing?.plan);
  /** Largest size this host can choose now (everything while limits are off). */
  const most = billing?.enforced ? (myPlan?.people ?? FREE_CLASS.people) : Infinity;
  useEffect(() => {
    if (size > most) setSize([...CLASS_SIZES].reverse().find((n) => n <= most) ?? CLASS_SIZES[0]);
  }, [size, most]);
  const thing = kind === 'meeting' ? 'meeting' : 'class';

  const join = (e: FormEvent) => {
    e.preventDefault();
    if (code.length === 6) nav(`/join?code=${code}`);
  };

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    setNeedPlan(false);
    remember('n360.size', String(size));
    remember('n360.kind', kind);
    try {
      const name = title.trim();
      if (when === 'later') {
        const t = planTime(plan);
        const p = planProblem(plan);
        if (p || t == null) throw new Error(p);
        const r = await api.startClass(await headers(), name, topic.trim(), size, kind, { startsAt: t, duration: plan.duration });
        setScheduled(r.session);
        setTitle('');
        setTopic('');
        setRefresh((n) => n + 1);
        setBusy(false);
        return;
      }
      const r = await api.startClass(await headers(), name, topic.trim(), size, kind);
      nav(`/host/${r.session.id}`, { state: { boardKey: r.boardKey, padKey: r.padKey } });
    } catch (ex) {
      const m = (ex as Error).message;
      setNeedPlan(ex instanceof ApiError && ex.status === 402);
      setErr(/not allowed|not set up/i.test(m) ? 'This account can’t host here. Sign in with another account.' : m);
      setBusy(false);
    }
  };

  return (
    <Lobby>
      <motion.div className="card home" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}>
        <div className="brand">
          <span className="brand__mark" />
          <span>
            Meeto<em>360</em>
          </span>
        </div>
        <h1 className="card__title">{tab === 'join' ? 'Join a meeting or class' : scheduled ? 'Scheduled' : 'Create a meeting or class'}</h1>
        <p className="card__lede">
          {tab === 'join'
            ? 'Enter the code the host shared with you. No account needed.'
            : 'Host live with voice, a shared whiteboard, slides and screen sharing. Everyone joins with a code.'}
        </p>

        <div className="tabs tabs--icons" role="tablist">
          <button role="tab" aria-selected={tab === 'join'} className={tab === 'join' ? 'is-on' : ''} onClick={() => setTab('join')}>
            <Icon.enter /> Join
          </button>
          <button role="tab" aria-selected={tab === 'create'} className={tab === 'create' ? 'is-on' : ''} onClick={() => setTab('create')}>
            <Icon.video /> Create
          </button>
        </div>

        {tab === 'join' ? (
          <form className="stack" onSubmit={join}>
            <label className="field">
              <span>Meeting or class code</span>
              <input
                className="input--code"
                value={code}
                onChange={(e) => setCode([...e.target.value.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join('').slice(0, 6))}
                placeholder="ABC123"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                aria-label="Meeting or class code"
              />
            </label>
            <button className="btn btn--primary btn--wide" disabled={code.length !== 6}>
              Join
            </button>
            <button type="button" className="btn btn--ghost btn--wide" onClick={() => nav('/join?scan=1')}>
              <Icon.scan /> Scan QR code
            </button>
          </form>
        ) : !ready ? (
          <div className="card__loading" />
        ) : !user ? (
          <SignIn prompt="Sign in to host. Participants won’t need an account." />
        ) : scheduled ? (
          <Scheduled session={scheduled} onDone={() => setScheduled(null)} />
        ) : (
          <form className="stack" onSubmit={start}>
            <div className="who">
              <span className="avatar">{user.name.slice(0, 1).toUpperCase()}</span>
              <span className="who__text">
                <strong>{user.name}</strong>
                <span>{user.email ?? 'Host'}</span>
              </span>
              <button type="button" className="link" onClick={signOut}>
                Sign out
              </button>
            </div>
            <div className="kindpick" role="radiogroup" aria-label="What are you hosting?">
              {(['meeting', 'class'] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'is-on' : ''} onClick={() => setKind(k)}>
                  {k === 'meeting' ? <Icon.users /> : <Icon.board />}
                  <span>
                    <strong>{k === 'meeting' ? 'Meeting' : 'Class'}</strong>
                    <small>{k === 'meeting' ? 'Talk, share and plan' : 'Teach with board and slides'}</small>
                  </span>
                </button>
              ))}
            </div>
            <label className="field">
              <span>{kind === 'meeting' ? 'Meeting name' : 'Class name'}</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={kind === 'meeting' ? 'Type a meeting name' : 'Type a class name'}
                maxLength={80}
                autoComplete="off"
              />
            </label>
            <label className="field">
              <span>{kind === 'meeting' ? 'Agenda (optional)' : 'Today’s topic (optional)'}</span>
              <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={kind === 'meeting' ? 'e.g. Plans for next week' : 'e.g. Heat and Thermodynamics'} maxLength={120} />
            </label>
            <fieldset className="field sizes">
              <legend>Participants expected (up to)</legend>
              <div className="sizes__row" role="radiogroup" aria-label="Participants expected">
                {CLASS_SIZES.map((n) => (
                  <button key={n} type="button" role="radio" aria-checked={size === n} className={size === n ? 'is-on' : ''} disabled={n > most} onClick={() => setSize(n)}>
                    {n}
                  </button>
                ))}
              </div>
              <span className="sizes__hint">
                {size <= 40 ? 'A room for up to 40.' : size <= 60 ? 'A larger room for up to 64.' : size <= 150 ? 'A lecture room for 150.' : size <= 300 ? 'A hall for 300.' : 'An auditorium for 500.'}
              </span>
            </fieldset>
            <div className="whenpick" role="radiogroup" aria-label="When?">
              <button type="button" role="radio" aria-checked={when === 'now'} className={when === 'now' ? 'is-on' : ''} onClick={() => setWhen('now')}>
                <Icon.video /> Start now
              </button>
              <button type="button" role="radio" aria-checked={when === 'later'} className={when === 'later' ? 'is-on' : ''} onClick={() => setWhen('later')}>
                <Icon.calendar /> Schedule for later
              </button>
            </div>
            {when === 'later' && <ScheduleFields plan={plan} onChange={setPlan} />}
            <Agree agreed={terms.agreed} onChange={terms.setAgreed} />
            <button className="btn btn--primary btn--wide" disabled={busy || !terms.agreed || title.trim().length < 2 || (when === 'later' && !!planProblem(plan))}>
              {when === 'later' ? (busy ? 'Scheduling…' : `Schedule ${thing}`) : busy ? `Opening your ${thing}…` : `Start ${thing}`}
            </button>
            {err && <p className="form-error">{err}</p>}
            {needPlan && (
              <Link className="btn btn--ghost btn--wide" to="/plans">
                See plans
              </Link>
            )}
          </form>
        )}
        {tab === 'create' && ready && user && <MyMeetings headers={headers} refresh={refresh} />}
        <Link className="planlink" to="/plans">
          <Icon.users />
          <span>
            <strong>{myPlan ? `Your plan: ${myPlan.name}` : 'Plans for hosts'}</strong>
            <small>
              {myPlan
                ? `Up to ${myPlan.people} people in each meeting or class`
                : billing?.enforced
                  ? billing.freeUsed
                    ? 'You have used your free class. Choose a plan to host more.'
                    : `Your first one is free: up to ${FREE_CLASS.people} people, ${FREE_CLASS.minutes} minutes`
                  : PLANS.map((p) => `${p.name} ${p.people}`).join(' · ') + ' people'}
            </small>
          </span>
          <b>{myPlan ? 'My plan' : 'See plans'}</b>
        </Link>
        <p className="plans__legal">
          <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link>
          {user && <> · <Link to="/delete-account">Delete account</Link></>}
        </p>
      </motion.div>
    </Lobby>
  );
}
