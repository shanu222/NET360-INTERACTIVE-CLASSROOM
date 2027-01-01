import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DURATIONS, type SessionInfo } from '@net360/protocol';
import { api, type MySession } from '../lib/api.ts';
import {
  durationLabel, fmtDay, fmtSpan, fmtTime, fmtWhen, fromInputs, googleCalendarUrl, icsUrl, openIcs, shareInvite, toInputs, zoneName,
} from '../lib/when.ts';
import { isApp } from '../lib/native.ts';
import { Icon } from './Icons.tsx';

type Headers = () => Promise<Record<string, string>>;

/* ------------------------------------------------------------------ */
/* Date, time and duration                                             */
/* ------------------------------------------------------------------ */

export interface Plan {
  date: string;
  time: string;
  duration: number;
}

export function planTime(p: Plan) {
  return fromInputs(p.date, p.time);
}

/** Problems with a plan, in words (or '' when it's fine). */
export function planProblem(p: Plan): string {
  const t = planTime(p);
  if (t == null) return 'Choose a date and time.';
  if (t < Date.now() - 60_000) return 'That time has already passed.';
  return '';
}

export function ScheduleFields({ plan, onChange }: { plan: Plan; onChange: (p: Plan) => void }) {
  const today = toInputs(Date.now()).date;
  const t = planTime(plan);
  const problem = planProblem(plan);
  return (
    <div className="when">
      <div className="when__row">
        <label className="field">
          <span>Date</span>
          <input type="date" value={plan.date} min={today} onChange={(e) => onChange({ ...plan, date: e.target.value })} required />
        </label>
        <label className="field">
          <span>Time</span>
          <input type="time" value={plan.time} step={300} onChange={(e) => onChange({ ...plan, time: e.target.value })} required />
        </label>
      </div>
      <label className="field">
        <span>Duration</span>
        <select value={plan.duration} onChange={(e) => onChange({ ...plan, duration: Number(e.target.value) })}>
          {DURATIONS.map((m) => (
            <option key={m} value={m}>
              {durationLabel(m)}
            </option>
          ))}
        </select>
      </label>
      <p className={problem ? 'when__hint is-bad' : 'when__hint'}>
        {problem ||
          (t != null &&
            `${fmtDay(t)}, ${fmtTime(t)} – ${fmtTime(t + plan.duration * 60_000)}${zoneName() ? ` · ${zoneName()}` : ''}. The link works until it ends.`)}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Invite and calendar buttons                                         */
/* ------------------------------------------------------------------ */

export function InviteButtons({ session, primary = false }: { session: SessionInfo; primary?: boolean }) {
  const [copied, setCopied] = useState(false);
  const g = googleCalendarUrl(session);
  const ics = icsUrl(session);
  return (
    <div className="invbtns">
      <button
        type="button"
        className={`btn ${primary ? 'btn--primary' : 'btn--ghost'} btn--wide`}
        onClick={async () => {
          if (await shareInvite(session)) {
            setCopied(true);
            setTimeout(() => setCopied(false), 2200);
          }
        }}
      >
        {copied ? <><Icon.check /> Invite copied</> : <><Icon.copy /> Copy invite</>}
      </button>
      {g && ics && (
        <div className="invbtns__cal">
          <a className="btn btn--ghost" href={g} target="_blank" rel="noreferrer">
            <Icon.calendar /> Google Calendar
          </a>
          <a className="btn btn--ghost" href={ics} download={`${session.subject.replace(/[^\w -]+/g, '').trim() || 'meeting'}.ics`} onClick={(e) => { if (isApp) { e.preventDefault(); void openIcs(session, `${session.subject.replace(/[^\w -]+/g, '').trim() || 'meeting'}.ics`); } }}>
            <Icon.calendar /> Outlook / Apple
          </a>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* "Scheduled" confirmation                                            */
/* ------------------------------------------------------------------ */

export function Scheduled({ session, onDone }: { session: SessionInfo; onDone: () => void }) {
  const nav = useNavigate();
  const thing = session.kind === 'class' ? 'class' : 'meeting';
  const mins = session.startsAt && session.expiresAt ? Math.round((session.expiresAt - session.startsAt) / 60_000) : 0;
  return (
    <div className="stack scheduled">
      <div className="scheduled__ok">
        <span className="scheduled__tick"><Icon.check /></span>
        <span>
          <strong>Your {thing} is scheduled</strong>
          <small>Send the invite now. The link works until the {thing} ends.</small>
        </span>
      </div>
      <div className="mcard mcard--solo">
        <div className="mcard__main">
          <strong className="mcard__title">{session.subject}</strong>
          {session.topic && <span className="mcard__topic">{session.topic}</span>}
          <span className="mcard__when">
            <Icon.calendar /> {session.startsAt ? fmtWhen(session.startsAt) : ''} · {durationLabel(mins)}
          </span>
          <span className="mcard__code">
            Code <b>{session.code}</b>
          </span>
        </div>
      </div>
      <InviteButtons session={session} primary />
      <div className="scheduled__actions">
        <button type="button" className="btn btn--ghost" onClick={() => nav(`/host/${session.id}`)}>
          Start now
        </button>
        <button type="button" className="btn btn--ghost" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The host's meetings                                                 */
/* ------------------------------------------------------------------ */

export function MyMeetings({ headers, refresh }: { headers: Headers; refresh: number }) {
  const [list, setList] = useState<MySession[] | null>(null);
  const [, tick] = useState(0);

  const load = useCallback(() => {
    headers()
      .then((h) => api.mine(h))
      .then((r) => setList(r.sessions))
      .catch(() => setList((l) => l ?? []));
  }, [headers]);

  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    const c = setInterval(() => tick((n) => n + 1), 30_000); // "starts in …" stays current
    return () => {
      clearInterval(t);
      clearInterval(c);
    };
  }, [load, refresh]);

  if (!list || !list.length) return null;
  return (
    <section className="mymeet" aria-label="Your meetings">
      <h2 className="mymeet__title">
        <Icon.calendar /> Your meetings and classes
      </h2>
      <ul className="mymeet__list">
        {list.map((s) => (
          <MeetingRow key={s.id} s={s} headers={headers} onChanged={load} />
        ))}
      </ul>
    </section>
  );
}

function MeetingRow({ s, headers, onChanged }: { s: MySession; headers: Headers; onChanged: () => void }) {
  const nav = useNavigate();
  const [mode, setMode] = useState<'view' | 'edit' | 'cancel'>('view');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const mins = s.startsAt && s.expiresAt ? Math.round((s.expiresAt - s.startsAt) / 60_000) : 60;
  const [plan, setPlan] = useState<Plan>(() => ({ ...toInputs(s.startsAt ?? Date.now()), duration: (DURATIONS as readonly number[]).includes(mins) ? mins : 60 }));
  const thing = s.kind === 'class' ? 'class' : 'meeting';
  const live = s.state === 'live';
  const now = Date.now();
  const startsIn = (s.startsAt ?? now) - now;

  const status = live
    ? { cls: 'is-live', text: 'Live now' }
    : startsIn <= 0
      ? { cls: 'is-due', text: 'Ready to start' }
      : startsIn < 15 * 60_000
        ? { cls: 'is-soon', text: `Starts in ${fmtSpan(startsIn)}` }
        : { cls: '', text: 'Upcoming' };

  const save = async () => {
    const t = planTime(plan);
    const p = planProblem(plan);
    if (p || t == null) return setErr(p);
    setBusy(true);
    setErr('');
    try {
      await api.update(await headers(), s.id, { startsAt: t, duration: plan.duration });
      setMode('view');
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      await api.cancel(await headers(), s.id);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <li className={`mcard ${live ? 'mcard--live' : ''}`}>
      <div className="mcard__main">
        <span className={`mcard__status ${status.cls}`}>
          {live && <span className="live-dot" />} {status.text}
        </span>
        <strong className="mcard__title">{s.subject}</strong>
        <span className="mcard__when">
          {live ? (
            <>
              <Icon.users /> {s.present} {s.present === 1 ? 'person' : 'people'} in the {thing} · started {fmtTime(s.startedAt)}
            </>
          ) : (
            <>
              <Icon.clock /> {s.startsAt ? `${fmtDay(s.startsAt)}, ${fmtTime(s.startsAt)}` : ''} · {durationLabel(mins)}
            </>
          )}
        </span>
        <span className="mcard__code">
          {thing === 'class' ? 'Class' : 'Meeting'} code <b>{s.code}</b>
        </span>
      </div>

      {mode === 'view' && (
        <div className="mcard__actions">
          <button type="button" className="btn btn--primary btn--sm" onClick={() => nav(`/host/${s.id}`)}>
            {live ? 'Rejoin' : 'Start'}
          </button>
          <InviteIcon s={s} />
          {!live && (
            <button type="button" className="iconbtn" title="Change the time" aria-label="Change the time" onClick={() => setMode('edit')}>
              <Icon.edit />
            </button>
          )}
          <button type="button" className="iconbtn" title={live ? `End this ${thing}` : `Cancel this ${thing}`} aria-label={live ? `End this ${thing}` : `Cancel this ${thing}`} onClick={() => setMode('cancel')}>
            <Icon.trash />
          </button>
        </div>
      )}

      {mode === 'edit' && (
        <div className="mcard__edit">
          <ScheduleFields plan={plan} onChange={setPlan} />
          <div className="mcard__row">
            <button type="button" className="btn btn--primary btn--sm" disabled={busy || !!planProblem(plan)} onClick={save}>
              {busy ? 'Saving…' : 'Save new time'}
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setMode('view')}>
              Back
            </button>
          </div>
        </div>
      )}

      {mode === 'cancel' && (
        <div className="mcard__confirm">
          <p>{live ? `End this ${thing} for everyone?` : `Cancel this ${thing}? The invite link will stop working.`}</p>
          <div className="mcard__row">
            <button type="button" className="btn btn--danger btn--sm" disabled={busy} onClick={cancel}>
              {live ? `End ${thing}` : `Cancel ${thing}`}
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setMode('view')}>
              Keep it
            </button>
          </div>
        </div>
      )}
      {err && <p className="form-error">{err}</p>}
    </li>
  );
}

function InviteIcon({ s }: { s: SessionInfo }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="iconbtn"
      title="Copy invite"
      aria-label="Copy invite"
      onClick={async () => {
        if (await shareInvite(s)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }
      }}
    >
      {copied ? <Icon.check /> : <Icon.copy />}
    </button>
  );
}
