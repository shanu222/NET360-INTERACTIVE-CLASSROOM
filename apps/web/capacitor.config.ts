import type { CapacitorConfig } from '@capacitor/cli';

/** The Meeto360 Android app: this web app, packed inside the app itself. */
const config: CapacitorConfig = {
  appId: 'com.sustainablesolution360.meeto360',
  appName: 'Meeto360',
  webDir: 'dist',
  backgroundColor: '#14110E',
  // The pages are served from inside the app under this name, so the server's
  // list of allowed websites and the invite links are the same as on the web.
  server: { hostname: 'www.meeto360.com', androidScheme: 'https' },
};
export default config;
