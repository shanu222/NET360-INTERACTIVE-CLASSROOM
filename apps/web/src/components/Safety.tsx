import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Socket } from 'socket.io-client';
import { REPORT_REASONS, type ChatMessage, type ClientToServer, type ServerToClient } from '@net360/protocol';

const MAIL = 'shahnawaz@sustainablesolution360.com';

/** Change this when the terms change in a way people must agree to again. */
const TERMS = '2027-01-01';

/** Whether this device's user has agreed to the terms of use. */
export function useTerms() {
  const [agreed, set] = useState(() => {
    try {
      return localStorage.getItem('n360.terms') === TERMS;
    } catch {
      return false;
    }
  });
  const setAgreed = (on: boolean) => {
    set(on);
    try {
      if (on) localStorage.setItem('n360.terms', TERMS);
      else localStorage.removeItem('n360.terms');
    } catch {
      /* private mode: asked again next time */
    }
  };
  return { agreed, setAgreed };
}

/** Shown before joining or hosting; the button beside it waits for the tick. */
export function Agree({ agreed, onChange }: { agreed: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="agree">
      <input type="checkbox" checked={agreed} onChange={(e) => onChange(e.target.checked)} />
      <span>
        I agree to the <Link to="/terms">Terms of use</Link> and have read the <Link to="/privacy">Privacy policy</Link>.
      </span>
    </label>
  );
}

/** Report a person, a message, or what is being shown. */
export function ReportDialog({
  socket,
  choices,
  message,
  after,
  onClose,
}: {
  socket: Socket<ServerToClient, ClientToServer> | null;
  /** Who or what can be reported; the first is chosen to begin with. */
  choices: { value: string; label: string }[];
  message?: ChatMessage;
  /** What else they can do, shown once the report is sent. */
  after: string;
  onClose: () => void;
}) {
  const [about, setAbout] = useState(choices[0]?.value ?? '');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [state, setState] = useState<'edit' | 'busy' | 'sent'>('edit');
  const [err, setErr] = useState('');
  const send = () => {
    const failed = (m: string) => {
      setErr(m);
      setState('edit');
    };
    if (!socket?.connected) return failed('You’re offline. Please try again when you’re back in the meeting.');
    setErr('');
    setState('busy');
    socket.timeout(12_000).emit('report', { about, messageId: message?.id, reason, note: note.trim() || undefined }, (e: Error | null, r?: { ok: true } | { error: string }) => {
      if (e || !r) failed('Your report couldn’t be sent just now. Please try again.');
      else if ('error' in r) failed(r.error);
      else setState('sent');
    });
  };
  return (
    <div className="veil veil--sheet" onClick={onClose}>
      <div className="veil__card report" role="dialog" aria-modal="true" aria-labelledby="report-title" onClick={(e) => e.stopPropagation()}>
        {state === 'sent' ? (
          <>
            <h2 id="report-title">Report sent</h2>
            <p>Thank you. The Meeto360 team will look into it. {after}</p>
            <button className="btn btn--primary btn--wide" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <h2 id="report-title">{message ? 'Report this message' : 'Report'}</h2>
            {message ? (
              <blockquote className="report__msg">
                {message.text}
                <small>{message.fromName}</small>
              </blockquote>
            ) : (
              <label className="field">
                <span>Who or what is it about?</span>
                <select value={about} onChange={(e) => setAbout(e.target.value)}>
                  {choices.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>What’s wrong?</span>
              <select value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="" disabled>
                  Choose a reason
                </option>
                {REPORT_REASONS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Tell us more (optional)</span>
              <textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <p className="report__note">Only the Meeto360 team sees this, not the person you report. If someone is in danger, contact your local emergency services. You can also write to {MAIL}.</p>
            {err && <p className="form-error">{err}</p>}
            <button className="btn btn--primary btn--wide" disabled={!reason || state === 'busy'}>
              {state === 'busy' ? 'Sending…' : 'Send report'}
            </button>
            <button type="button" className="btn btn--ghost btn--wide" onClick={onClose}>
              Cancel
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

/** A participant can block the host's private messages in one meeting, on this device. */
export function useBlockHost(sessionId: string | undefined) {
  const key = `n360.block.${sessionId}`;
  const [blocked, set] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const setBlocked = (on: boolean) => {
    set(on);
    try {
      if (on) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch {
      /* private mode: lasts until the page is closed */
    }
  };
  return [blocked, setBlocked] as const;
}
