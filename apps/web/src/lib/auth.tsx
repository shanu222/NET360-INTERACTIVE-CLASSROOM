import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { FirebaseApp } from 'firebase/app';
import type { Auth, User as FbUser } from 'firebase/auth';
import { apiPath } from './env.ts';
import { forgetGoogle, googleIdToken, isApp } from './native.ts';
import { api } from './api.ts';

/**
 * Sign-in for Meeto360.
 *  - Production: Firebase Auth (Google sign-in), the server verifies the ID token.
 *  - Local development without Firebase: a name is enough (the server runs in dev mode).
 * The mode comes from the server's /api/config so client and server always agree.
 */

export interface Identity {
  uid: string;
  name: string;
  email?: string;
}

interface AuthCtx {
  ready: boolean;
  mode: 'firebase' | 'dev';
  media: boolean;
  user: Identity | null;
  /** Headers for REST calls. */
  headers: () => Promise<Record<string, string>>;
  /** Credentials for the socket handshake. */
  socketAuth: () => Promise<{ idToken?: string; dev?: { uid: string; name: string } }>;
  signInWithGoogle: () => Promise<void>;
  /** Email accounts: sign in, create one (with a display name), or reset the password. */
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (name: string, email: string, password: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  /** Error from a redirect sign-in that came back to the page. */
  authError: string | null;
  signInDev: (name: string) => void;
  signOut: () => Promise<void>;
  /** Delete my account and what Meeto360 keeps about me (asks Google who I am again first). */
  deleteAccount: () => Promise<void>;
  /** RevenueCat's public key for the Android app (null = plans can't be bought yet). */
  storeKey: string | null;
  /** The app's Google Play page ('' until it is public). */
  appUrl: string;
}

const Ctx = createContext<AuthCtx | null>(null);

const fbConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

// Dev identity: the uid lives per browser tab, so a teacher tab and a student tab
// on the same laptop act as different people; the name is remembered.
const DEV_UID = 'n360.dev.uid';
const DEV_NAME = 'n360.dev.name';
/** Plain-language messages for the Firebase errors people actually hit. */
export function authMessage(e: unknown, how: 'google' | 'email' = 'google'): string {
  const code = (e as { code?: string })?.code ?? '';
  const host = location.hostname;
  switch (code) {
    case 'auth/unauthorized-domain':
      return `This site (${host}) isn't allowed to sign in yet. In Firebase → Authentication → Settings → Authorized domains, add ${host}.`;
    case 'auth/operation-not-allowed':
      return how === 'email'
        ? 'Email sign-in is turned off. In Firebase → Authentication → Sign-in method, enable Email/Password.'
        : 'Google sign-in is turned off. In Firebase → Authentication → Sign-in method, enable Google.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Sign in instead.';
    case 'auth/invalid-email':
      return 'That email address doesn’t look right.';
    case 'auth/missing-password':
      return 'Enter your password.';
    case 'auth/weak-password':
      return 'Choose a password of at least 8 characters.';
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Wrong email or password.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in was closed before it finished. Try again.';
    case 'auth/network-request-failed':
      return 'No connection. Check the internet and try again.';
    case 'auth/invalid-api-key':
    case 'auth/api-key-not-valid.-please-pass-a-valid-api-key.':
      return 'The Firebase API key is wrong. Check VITE_FIREBASE_API_KEY on Vercel and redeploy.';
    case 'auth/user-disabled':
      return 'This account has been turned off.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    default:
      return "We couldn't sign you in. Please try again.";
  }
}

function readDev(): Identity | null {
  const uid = sessionStorage.getItem(DEV_UID);
  const name = localStorage.getItem(DEV_NAME);
  return uid && name ? { uid, name } : null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<'firebase' | 'dev'>('dev');
  const [media, setMedia] = useState(false);
  const [user, setUser] = useState<Identity | null>(null);
  const [fb, setFb] = useState<{ app: FirebaseApp; auth: Auth; mod: typeof import('firebase/auth') } | null>(null);
  const [fbUser, setFbUser] = useState<FbUser | null>(null);
  const [storeKey, setStoreKey] = useState<string | null>(null);
  const [appUrl, setAppUrl] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    let unsub = () => {};
    (async () => {
      let cfg: { authMode: 'firebase' | 'dev'; media: boolean; billing?: { androidKey: string | null; appUrl?: string } } = { authMode: 'dev', media: false };
      try {
        cfg = await (await fetch(apiPath('/api/config'))).json();
      } catch {
        /* server unreachable — UI shows errors later */
      }
      setMode(cfg.authMode);
      setMedia(cfg.media);
      setStoreKey(cfg.billing?.androidKey ?? null);
      setAppUrl(cfg.billing?.appUrl ?? '');
      if (cfg.authMode === 'firebase') {
        if (!fbConfig.apiKey) {
          console.error('Server expects Firebase sign-in, but VITE_FIREBASE_* is not set for the web app.');
          setReady(true);
          return;
        }
        const { initializeApp } = await import('firebase/app');
        // Load the whole auth module now, so the sign-in button can open the
        // Google popup synchronously on click (browsers block late popups).
        const mod = await import('firebase/auth');
        const app = initializeApp(fbConfig);
        // The app has no pop-ups or redirects: Google sign-in is Android's own (see native.ts).
        const auth = isApp ? mod.initializeAuth(app, { persistence: [mod.indexedDBLocalPersistence, mod.browserLocalPersistence] }) : mod.getAuth(app);
        setFb({ app, auth, mod });
        // Finish a redirect sign-in (fallback path) and surface its errors.
        if (!isApp) mod.getRedirectResult(auth).catch((e) => setAuthError(authMessage(e)));
        unsub = mod.onAuthStateChanged(auth, (u) => {
          setFbUser(u);
          setUser(u ? { uid: u.uid, name: u.displayName || u.email?.split('@')[0] || 'Host', email: u.email ?? undefined } : null);
          setReady(true);
        });
      } else {
        setUser(readDev());
        setReady(true);
      }
    })();
    return () => unsub();
  }, []);

  /**
   * Must be called directly from a click handler, with nothing awaited before it:
   * the popup opens synchronously. If the browser still blocks popups (some mobile
   * browsers and in-app browsers do), fall back to a full-page redirect.
   */
  const signInWithGoogle = useCallback((): Promise<void> => {
    if (!fb) return Promise.reject(new Error('Sign-in is still loading — try again in a moment.'));
    if (isApp) {
      return googleIdToken()
        .then((t) => fb.mod.signInWithCredential(fb.auth, fb.mod.GoogleAuthProvider.credential(t)))
        .then(() => undefined)
        .catch((e: { code?: string; message?: string }) => {
          throw new Error(e?.code?.startsWith('auth/') ? authMessage(e) : e?.message || authMessage(e));
        });
    }
    const provider = new fb.mod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return fb.mod
      .signInWithPopup(fb.auth, provider)
      .then(() => undefined)
      .catch((e: { code?: string }) => {
        if (e?.code === 'auth/popup-blocked' || e?.code === 'auth/operation-not-supported-in-environment') {
          return fb.mod.signInWithRedirect(fb.auth, provider);
        }
        throw new Error(authMessage(e));
      });
  }, [fb]);

  const signInWithEmail = useCallback(
    async (email: string, password: string) => {
      if (!fb) throw new Error('Sign-in is still loading — try again in a moment.');
      try {
        await fb.mod.signInWithEmailAndPassword(fb.auth, email.trim(), password);
      } catch (e) {
        throw new Error(authMessage(e, 'email'));
      }
    },
    [fb],
  );

  const signUpWithEmail = useCallback(
    async (name: string, email: string, password: string) => {
      if (!fb) throw new Error('Sign-in is still loading — try again in a moment.');
      if (password.length < 8) throw new Error('Choose a password of at least 8 characters.');
      try {
        const cred = await fb.mod.createUserWithEmailAndPassword(fb.auth, email.trim(), password);
        await fb.mod.updateProfile(cred.user, { displayName: name.trim() });
        // A fresh token carries the name, so the server greets the host by it.
        await cred.user.getIdToken(true);
        setUser({ uid: cred.user.uid, name: name.trim(), email: cred.user.email ?? undefined });
        fb.mod.sendEmailVerification(cred.user).catch(() => undefined);
      } catch (e) {
        throw new Error(authMessage(e, 'email'));
      }
    },
    [fb],
  );

  const resetPassword = useCallback(
    async (email: string) => {
      if (!fb) throw new Error('Sign-in is still loading — try again in a moment.');
      try {
        await fb.mod.sendPasswordResetEmail(fb.auth, email.trim());
      } catch (e) {
        throw new Error(authMessage(e, 'email'));
      }
    },
    [fb],
  );

  const signInDev = useCallback((name: string) => {
    let uid = sessionStorage.getItem(DEV_UID);
    if (!uid) {
      uid = Math.random().toString(36).slice(2, 12);
      sessionStorage.setItem(DEV_UID, uid);
    }
    localStorage.setItem(DEV_NAME, name.trim());
    setUser({ uid, name: name.trim() });
  }, []);

  const signOut = useCallback(async () => {
    if (fb) await fb.mod.signOut(fb.auth);
    if (isApp) await forgetGoogle(); // so the next sign-in can choose another account
    sessionStorage.removeItem(DEV_UID);
    setUser(null);
  }, [fb]);

  const socketAuth = useCallback(async () => {
    if (mode === 'firebase') return { idToken: fbUser ? await fbUser.getIdToken() : undefined };
    return user ? { dev: { uid: user.uid, name: user.name } } : {};
  }, [mode, fbUser, user]);

  const headers = useCallback(async (): Promise<Record<string, string>> => {
    const a = await socketAuth();
    if (a.idToken) return { Authorization: `Bearer ${a.idToken}` };
    if (a.dev) return { 'X-Dev-User': encodeURIComponent(JSON.stringify(a.dev)) };
    return {};
  }, [socketAuth]);

  const deleteAccount = useCallback(async () => {
    if (!fb || !fbUser) throw new Error('Sign in first.');
    // Firebase deletes an account only right after a sign-in.
    try {
      if (isApp) await fb.mod.reauthenticateWithCredential(fbUser, fb.mod.GoogleAuthProvider.credential(await googleIdToken()));
      else await fb.mod.reauthenticateWithPopup(fbUser, new fb.mod.GoogleAuthProvider());
    } catch (e) {
      if ((e as { code?: string })?.code === 'auth/user-mismatch') throw new Error('Choose the same Google account you are signed in with.');
      throw new Error((e as { code?: string })?.code?.startsWith('auth/') ? authMessage(e) : (e as Error).message);
    }
    await api.deleteAccount({ Authorization: `Bearer ${await fbUser.getIdToken()}` });
    await fb.mod.deleteUser(fbUser);
  }, [fb, fbUser]);

  const value = useMemo(
    () => ({ ready, mode, media, user, headers, socketAuth, signInWithGoogle, signInWithEmail, signUpWithEmail, resetPassword, authError, signInDev, signOut, deleteAccount, storeKey, appUrl }),
    [ready, mode, media, user, headers, socketAuth, signInWithGoogle, signInWithEmail, signUpWithEmail, resetPassword, authError, signInDev, signOut, deleteAccount, storeKey, appUrl],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
