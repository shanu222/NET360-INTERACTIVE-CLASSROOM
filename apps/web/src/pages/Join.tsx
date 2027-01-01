import { Agree, useTerms } from '../components/Safety.tsx';
import { isApp } from '../lib/native.ts';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import type { SessionInfo } from '@net360/protocol';
import { CODE_ALPHABET } from '@net360/protocol';
import { api } from '../lib/api.ts';
import { Icon } from '../components/Icons.tsx';
import { Lobby } from '../components/Lobby.tsx';
import { lastName, rememberCode, rememberName } from '../lib/code.ts';
import { countdown, fmtTime, fmtWhen, googleCalendarUrl, icsUrl, openIcs, zoneName } from '../lib/when.ts';

/** Pull a class code from a scanned join URL or a typed code. */
function codeFrom(text: string): string | null {
  try {
    const c = new URL(text).searchParams.get('code');
    if (c) return c.toUpperCase();
  } catch {
    /* not a URL */
  }
  const t = text.trim().toUpperCase();
  return t.length === 6 && [...t].every((c) => CODE_ALPHABET.includes(c)) ? t : null;
}

export default function Join() {
  const terms = useTerms();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [code, setCode] = useState(params.get('code')?.toUpperCase() ?? '');
  const [scanning, setScanning] = useState(params.get('scan') === '1' && !params.get('code'));
  const [found, setFound] = useState<{ session: SessionInfo; present: number } | null>(null);
  const [err, setErr] = useState('');
  const [entering, setEntering] = useState(false);
  /** A participant who asked to be let in as soon as the host starts. */
  const [waiting, setWaiting] = useState(false);
  /** Server clock minus ours, so the countdown is right even if this device's clock is off. */
  const [skew, setSkew] = useState(0);
  const [, tick] = useState(0);
  const [name, setName] = useState(lastName);
  const cleanName = name.replace(/\s+/g, ' ').trim();
  const video = useRef<HTMLVideoElement>(null);


  // Look the class up as soon as there is a full code.
  useEffect(() => {
    if (code.length !== 6) return setFound(null);
    setErr('');
    api
      .lookup(code)
      .then((r) => {
        if (r.now) setSkew(r.now - Date.now());
        setFound(r);
      })
      .catch((e) => setErr(/expired|cancelled|ended/i.test((e as Error).message) ? (e as Error).message : 'No live meeting or class has this code. Check it and try again.'));
  }, [code]);

  // Not started yet: check back regularly (more often near the start time) and tick the countdown.
  const scheduled = found?.session.state === 'scheduled';
  const startsAt = found?.session.startsAt ?? 0;
  useEffect(() => {
    if (!scheduled) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      const left = startsAt - (Date.now() + skew);
      timer = setTimeout(
        () =>
          api
            .lookup(code)
            .then((r) => !stop && setFound(r))
            .catch((e) => {
              if (stop) return;
              setFound(null);
              setErr(/expired|cancelled|ended/i.test((e as Error).message) ? (e as Error).message : 'This meeting is no longer available.');
            })
            .finally(() => !stop && poll()),
        // Someone waiting to get in hears quickly when the host starts (even early).
        waiting || left < 10 * 60_000 ? 4_000 : 30_000,
      );
    };
    poll();
    const clock = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      stop = true;
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [scheduled, startsAt, code, skew, waiting]);

  // The host started it: anyone waiting goes straight in.
  useEffect(() => {
    if (waiting && found && found.session.state !== 'scheduled') enter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, found]);

  // QR scanning with the device camera.
  useEffect(() => {
    if (!scanning || !video.current) return;
    let scanner: { start: () => Promise<void>; stop: () => void; destroy: () => void } | null = null;
    let stopped = false;
    import('qr-scanner').then(({ default: QrScanner }) => {
      if (stopped || !video.current) return;
      scanner = new QrScanner(
        video.current,
        (r: { data: string }) => {
          const c = codeFrom(r.data);
          if (c) {
            setCode(c);
            setScanning(false);
          }
        },
        { preferredCamera: 'environment', highlightScanRegion: false, returnDetailedScanResult: true },
      );
      scanner.start().catch(() => {
        setErr('The camera is not available. Please type the code shown on the board.');
        setScanning(false);
      });
    });
    return () => {
      stopped = true;
      scanner?.stop();
      scanner?.destroy();
    };
  }, [scanning]);

  const enter = () => {
    if (!found || cleanName.length < 2 || !terms.agreed) return;
    rememberCode(found.session.id, found.session.code);
    rememberName(cleanName.slice(0, 40));
    setEntering(true);
    setTimeout(() => nav(`/live/${found.session.id}`, { state: { entering: true } }), 520);
  };

  const n = found?.present ?? 0;
  return (
    <Lobby>
      <AnimatePresence mode="wait">
        {!entering && (
          <motion.div
            key="card"
            className="card"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 1.05, filter: 'blur(6px)' }}
            transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="brand">
              <span className="brand__mark" />
              <span>
                Meeto<em>360</em>
              </span>
            </div>

            {scanning ? (
              <div className="scan">
                <h1 className="card__title">Scan the QR code</h1>
                <div className="scan__view">
                  <video ref={video} className="scan__video" muted playsInline />
                  <div className="scan__frame" />
                </div>
                <p className="card__lede">Point your camera at the host’s QR code.</p>
                <button className="btn btn--ghost btn--wide" onClick={() => setScanning(false)}>
                  Type the code instead
                </button>
              </div>
            ) : found && scheduled ? (
              <WaitCard
                session={found.session}
                now={Date.now() + skew}
                name={name}
                setName={setName}
                terms={terms}
                waiting={waiting}
                onWait={() => {
                  if (cleanName.length < 2 || !terms.agreed) return;
                  rememberName(cleanName.slice(0, 40));
                  setWaiting(true);
                }}
                onWrong={() => {
                  setWaiting(false);
                  setCode('');
                }}
              />
            ) : found ? (
              <div className="classcard">
                <span className="pill pill--live-light">
                  <span className="live-dot" /> Live {found.session.kind === 'meeting' ? 'meeting' : 'class'}
                </span>
                <h1 className="classcard__subject">{found.session.subject}</h1>
                {found.session.topic && <p className="classcard__topic">{found.session.topic}</p>}
                <div className="classcard__teacher">
                  <span className="avatar avatar--sm">{found.session.teacherName.slice(0, 1).toUpperCase()}</span>
                  <span>
                    <strong>{found.session.teacherName}</strong>
                    <small>Host{n === 0 ? ' · be the first to join' : ` · ${n} ${n === 1 ? 'person has' : 'people have'} joined`}</small>
                  </span>
                </div>
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    enter();
                  }}
                >
                  <label className="field">
                    <span>Your name</span>
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Ayesha Khan"
                      maxLength={40}
                      autoComplete="name"
                      autoCapitalize="words"
                      autoFocus
                      aria-label="Your name"
                    />
                  </label>
                  <Agree agreed={terms.agreed} onChange={terms.setAgreed} />
                  <button className="btn btn--primary btn--wide" disabled={cleanName.length < 2 || !terms.agreed}>
                    Join now
                  </button>
                </form>
                <button className="link" onClick={() => setCode('')}>
                  Wrong code?
                </button>
              </div>
            ) : (
              <div className="stack">
                <h1 className="card__title">Join a meeting or class</h1>
                <p className="card__lede">Enter the six-character code the host shared with you.</p>
                <label className="field">
                  <span>Code</span>
                  <input
                    className="input--code"
                    value={code}
                    onChange={(e) => setCode([...e.target.value.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join('').slice(0, 6))}
                    placeholder="ABC123"
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="characters"
                    aria-label="Meeting or class code"
                  />
                </label>
                {err &&
                  (/expired|cancelled|ended/i.test(err) ? (
                    <div className="gone">
                      <Icon.clock />
                      <span>
                        <strong>{err}</strong>
                        <small>Ask the host for a new invite.</small>
                      </span>
                    </div>
                  ) : (
                    <p className="form-error">{err}</p>
                  ))}
                <button className="btn btn--ghost btn--wide" onClick={() => setScanning(true)}>
                  <Icon.scan /> Scan QR code
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </Lobby>
  );
}

/** Shown when the meeting is scheduled and the host hasn't started it yet. */
function WaitCard({
  session,
  now,
  name,
  setName,
  terms,
  waiting,
  onWait,
  onWrong,
}: {
  session: SessionInfo;
  now: number;
  name: string;
  setName: (n: string) => void;
  terms: ReturnType<typeof useTerms>;
  waiting: boolean;
  onWait: () => void;
  onWrong: () => void;
}) {
  const thing = session.kind === 'class' ? 'class' : 'meeting';
  const startsAt = session.startsAt ?? now;
  const left = startsAt - now;
  const zone = zoneName();
  const g = googleCalendarUrl(session);
  const ics = icsUrl(session);
  const clean = name.replace(/\s+/g, ' ').trim();
  return (
    <div className="classcard waitcard">
      <span className="pill pill--soon">
        <Icon.clock /> Not started yet
      </span>
      <h1 className="classcard__subject">{session.subject}</h1>
      {session.topic && <p className="classcard__topic">{session.topic}</p>}
      <div className="classcard__teacher">
        <span className="avatar avatar--sm">{session.teacherName.slice(0, 1).toUpperCase()}</span>
        <span>
          <strong>{session.teacherName}</strong>
          <small>Host</small>
        </span>
      </div>

      <div className="waitcard__time" role="status" aria-live="polite">
        <span className="waitcard__label">
          This {thing} will start on
        </span>
        <strong className="waitcard__when">{fmtWhen(startsAt)}</strong>
        {zone && <span className="waitcard__zone">Your time ({zone})</span>}
        {left > 0 ? (
          <span className="waitcard__count">
            Starts in <b>{countdown(left)}</b>
          </span>
        ) : (
          <span className="waitcard__count is-due">
            It was set for {fmtTime(startsAt)}. Waiting for the host to start it…
          </span>
        )}
      </div>

      {waiting ? (
        <div className="waitcard__waiting">
          <span className="spinner" aria-hidden />
          <span>
            <strong>You’re on the list, {clean.split(' ')[0]}.</strong>
            <small>Keep this page open. You’ll join automatically as soon as the host starts.</small>
          </span>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            onWait();
          }}
        >
          <label className="field">
            <span>Your name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ayesha Khan"
              maxLength={40}
              autoComplete="name"
              autoCapitalize="words"
              aria-label="Your name"
            />
          </label>
          <Agree agreed={terms.agreed} onChange={terms.setAgreed} />
          <button className="btn btn--primary btn--wide" disabled={clean.length < 2 || !terms.agreed}>
            Join when it starts
          </button>
        </form>
      )}

      {g && ics && (
        <div className="waitcard__cal">
          <span>Add to calendar:</span>
          <a href={g} target="_blank" rel="noreferrer">Google</a>
          <a href={ics} download={`${session.subject.replace(/[^\w -]+/g, '').trim() || thing}.ics`} onClick={(e) => { if (isApp) { e.preventDefault(); void openIcs(session, `${session.subject.replace(/[^\w -]+/g, '').trim() || thing}.ics`); } }}>Outlook / Apple</a>
        </div>
      )}
      <button className="link" onClick={onWrong}>
        Wrong code?
      </button>
    </div>
  );
}
