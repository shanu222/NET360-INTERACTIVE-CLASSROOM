import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * The Android app is this same web app inside Capacitor. What a browser does by
 * itself but an app can't (Google's pop-up, downloads, sharing) goes through here.
 */
export const isApp = Capacitor.isNativePlatform();

interface GoogleSignIn {
  signIn(o: { clientId: string }): Promise<{ idToken: string }>;
  signOut(): Promise<void>;
}
/** Our own small plugin (android/…/GoogleSignInPlugin.java): Android's account picker. */
const Google = registerPlugin<GoogleSignIn>('GoogleSignIn');

/** Pick a Google account on the phone; returns Google's ID token for Firebase. */
export async function googleIdToken(): Promise<string> {
  const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? '';
  return (await Google.signIn({ clientId })).idToken;
}
export const forgetGoogle = () => Google.signOut().catch(() => undefined);

/** Android's share sheet with some text. */
export async function shareText(title: string, text: string) {
  const { Share } = await import('@capacitor/share');
  await Share.share({ title, text, dialogTitle: title });
}

/** Save or send a file from the app. False if the person closed the sheet. */
export async function shareFile(blob: Blob, name: string): Promise<boolean> {
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
  const data = await new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });
  const { uri } = await Filesystem.writeFile({ path: name.replace(/[\\/:*?"<>|]+/g, ' '), data, directory: Directory.Cache });
  try {
    await Share.share({ title: name, files: [uri] });
    return true;
  } catch (e) {
    if (/cancel/i.test(String((e as Error)?.message))) return false;
    throw e;
  }
}

/** Open links to meeto360.com (an invite) inside the app. */
export async function onAppLink(go: (path: string) => void) {
  if (!isApp) return;
  const { App } = await import('@capacitor/app');
  const open = (url?: string) => {
    if (!url) return;
    const u = new URL(url);
    if (/(^|\.)meeto360\.com$/.test(u.hostname)) go(u.pathname + u.search);
  };
  await App.addListener('appUrlOpen', (e) => open(e.url));
  open((await App.getLaunchUrl())?.url);
}
