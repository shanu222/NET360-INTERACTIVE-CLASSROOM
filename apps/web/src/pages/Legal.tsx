import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FREE_CLASS } from '@net360/protocol';
import { useAuth } from '../lib/auth.tsx';
import { SignIn } from '../components/SignIn.tsx';

const MAIL = 'shahnawaz@sustainablesolution360.com';
const COMPANY = 'Resilience Technologies Labs (SMC-Private) Limited';

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="legal">
      <Link to="/" className="brand legal__brand">
        <span className="brand__mark" />
        <span>
          Meeto<em>360</em>
        </span>
      </Link>
      <h1>{title}</h1>
      {children}
      <p className="legal__foot">
        <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link> · <Link to="/delete-account">Delete account</Link>
      </p>
    </main>
  );
}
const Mail = () => <a href={`mailto:${MAIL}`}>{MAIL}</a>;

export function Privacy() {
  return (
    <Page title="Privacy policy">
      <p>Last updated: 1 January 2027. Meeto360 is run by {COMPANY}, Islamabad, Pakistan. This policy covers meeto360.com and the Meeto360 Android app.</p>
      <h2>What we collect</h2>
      <ul>
        <li><b>Hosts</b> sign in with Google. We receive your name, email address and account ID.</li>
        <li><b>Participants</b> need no account. We receive the name you type when you join.</li>
        <li><b>During a meeting or class</b> we handle what you put into it: voice, shared screens, the whiteboard, slides, private messages, raised hands and who is present.</li>
        <li><b>Plans.</b> Google Play takes the payment. We receive which plan your account has and when it ends. We never see your card details.</li>
        <li><b>Microphone and camera.</b> The microphone is used only while you have it switched on. The camera is used only to scan a QR code; its pictures stay on your device.</li>
      </ul>
      <h2>What we keep, and for how long</h2>
      <ul>
        <li>Voice and shared screens are sent live and are not recorded by us.</li>
        <li>The whiteboard and messages are saved while the meeting is running, so a short interruption doesn’t lose them. They are erased within minutes after it ends, or after it has been left idle.</li>
        <li>If someone makes a report, we keep it for 90 days to look into it: who made it, who or what it is about, the reason, and the message if one was reported.</li>
        <li>Your plan is kept while you have an account.</li>
        <li>A one-way code made from your email address is kept to show that your free class was used. It can’t be turned back into the address.</li>
      </ul>
      <h2>Who helps us run it</h2>
      <p>These companies process data for us, only to provide the service: Google (sign-in and Google Play payments), RevenueCat (plan records), Railway and Vercel (hosting), Cloudflare (storage), and DigitalOcean and LiveKit (live voice and screen sharing). Some of them are outside your country. We don’t sell data and we show no ads.</p>
      <h2>Children</h2>
      <p>Teachers may use Meeto360 with their students. Hosts need to be 18 or older. Students join with only a name, and a school or parent should agree to their taking part.</p>
      <h2>Your choices</h2>
      <p>
        You can <Link to="/delete-account">delete your account</Link> at any time. To see or correct your data, or to ask a question, write to <Mail />.
      </p>
      <h2>Security</h2>
      <p>Connections are encrypted in transit. If this policy changes, the new version will be on this page.</p>
    </Page>
  );
}

export function Terms() {
  return (
    <Page title="Terms of use">
      <p>Last updated: 1 January 2027. By using Meeto360 you agree to these terms with {COMPANY}.</p>
      <h2>Using Meeto360</h2>
      <ul>
        <li>Hosts must be 18 or older and are responsible for their meetings and classes and for whom they invite.</li>
        <li>Don’t use Meeto360 for anything unlawful, to harass anyone, to share content you have no right to share, or to disrupt the service.</li>
        <li>These are never allowed in what you say, write, show or share: harassment, bullying, threats, hate, sexual content, anything that harms or exploits children, encouragement of violence or self-harm, scams, spam, and other people’s private information.</li>
        <li>Get people’s agreement before you record a meeting by your own means.</li>
      </ul>
      <h2>Reporting and blocking</h2>
      <ul>
        <li>Anyone in a meeting can report a person, a message or what is being shown, from inside the meeting. You can also write to <Mail />.</li>
        <li>Hosts can remove and block anyone in their meeting. Participants can block the host’s private messages.</li>
        <li>We look into reports and may warn people, end meetings or close accounts. We report child abuse material to the authorities.</li>
      </ul>
      <h2>Free class and plans</h2>
      <ul>
        <li>Each host gets one free meeting or class, for up to {FREE_CLASS.people} people and {FREE_CLASS.minutes} minutes. Joining is always free.</li>
        <li>Plans are monthly subscriptions bought in the Android app through Google Play. They renew until you cancel in Google Play, and work until the end of the period you paid for.</li>
        <li>Prices are shown before you pay. Refunds follow Google Play’s rules; you can also write to us.</li>
      </ul>
      <h2>Your content</h2>
      <p>What you write and share stays yours. We use it only to run the meeting, as our <Link to="/privacy">privacy policy</Link> explains. Save your notes before you leave: they are erased after the meeting ends.</p>
      <h2>The service</h2>
      <p>We work to keep Meeto360 running but can’t promise it will never be interrupted. We may close accounts that break these terms. As far as the law allows, our liability is limited to what you paid in the last 12 months. The laws of Pakistan apply.</p>
      <p>Questions: <Mail /></p>
    </Page>
  );
}

/** Account deletion: reachable from the app and, as Google Play asks, from the web. */
export function DeleteAccount() {
  const { ready, user, deleteAccount } = useAuth();
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState('');
  const go = () => {
    setBusy(true);
    setErr('');
    deleteAccount()
      .then(() => setDone(true))
      .catch((e) => setErr((e as Error).message))
      .finally(() => setBusy(false));
  };
  return (
    <Page title="Delete your Meeto360 account">
      {done ? (
        <p><b>Your account has been deleted.</b></p>
      ) : (
        <>
          <p>This removes your sign-in, your meetings and classes (any that are running end for everyone) and our record of your plan. It can’t be undone.</p>
          <p>We keep a one-way code showing that your free class was used. It can’t be turned back into your email address. Any report made by or about you is kept until it is 90 days old.</p>
          <p><b>Deleting your account doesn’t cancel a subscription.</b> Cancel it first in Google Play → Payments &amp; subscriptions → Subscriptions.</p>
          {ready && !user && <div className="legal__box"><SignIn prompt="Sign in to the account you want to delete." /></div>}
          {user && (
            <div className="legal__box">
              <p>Signed in as <b>{user.email ?? user.name}</b></p>
              <label className="legal__sure">
                <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand this can’t be undone
              </label>
              <button className="btn btn--danger" disabled={!sure || busy} onClick={go}>
                {busy ? 'Deleting…' : 'Delete my account'}
              </button>
              {err && <p className="form-error">{err}</p>}
            </div>
          )}
          <p>Can’t sign in? Write to <Mail /> from the address of the account.</p>
        </>
      )}
    </Page>
  );
}
