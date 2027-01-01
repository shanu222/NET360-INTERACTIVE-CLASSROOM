# Deploying Meeto360

Three services, set up in this order:

| Piece | Host | What it does |
| --- | --- | --- |
| Database | **Cloudflare D1** | Sessions, attendance, raised hands (classes survive server restarts) |
| File storage | **Cloudflare R2** | Saved boards of any size (optional — without it boards are kept in D1 rows, up to ~1.9 MB each) |
| Realtime server | **Railway** | Socket.IO board sync, sign-in checks, LiveKit tokens |
| Web app | **Vercel** | The screens: home, join, student, teacher, classroom board |

Sign-in uses **Firebase Authentication** (Google). Class audio uses **LiveKit** (Cloud or self-hosted).

---

## 1. Cloudflare D1 (database)

1. Cloudflare dashboard → **Storage & Databases → D1 SQL Database → Create**. Name it `net360-classroom`.
2. Open the database and copy its **Database ID**.
3. Copy your **Account ID** (shown on the account home page, right-hand side, and in the dashboard URL).
4. **My Profile → API Tokens → Create Token → Create Custom Token**:
   - Permissions: **Account · D1 · Edit**
   - Account Resources: your account
   - Create, then copy the token (it is shown once).

### R2 (saved boards)

1. **R2 Object Storage → Create bucket** → `net360classroom` (location: Asia-Pacific). Keep public access **off** — only the server reads it.
2. R2 → **Manage API Tokens → Create API token** → **Object Read & Write**, **Apply to specific buckets only** → `net360classroom`.
3. Copy the **Access Key ID** and **Secret Access Key** (S3 credentials) — the server uses those, not the token value.

You don't need to create tables — the server creates them on first start from `apps/server/db/schema.sql`. To do it by hand instead:
`npx wrangler d1 execute net360-classroom --remote --file apps/server/db/schema.sql`

## 2. Railway (realtime server)

1. Railway → **New Project → Deploy from GitHub repo** → `NET360-INTERACTIVE-CLASSROOM`. Leave Root Directory empty.
2. **Variables → Raw Editor** — paste and fill in:

   ```env
   RAILWAY_DOCKERFILE_PATH=apps/server/Dockerfile
   NODE_ENV=production
   CLOUDFLARE_ACCOUNT_ID=
   CLOUDFLARE_D1_DATABASE_ID=
   CLOUDFLARE_API_TOKEN=
   R2_BUCKET=net360classroom
   R2_ACCESS_KEY_ID=
   R2_SECRET_ACCESS_KEY=
   SNAPSHOT_EVERY_SECONDS=3
   FIREBASE_PROJECT_ID=
   ALLOWED_ORIGINS=
   ```

   Anyone who signs in (Google or email) can host. To limit hosting to certain accounts,
   add `HOST_EMAILS=a@x.com,b@y.com`. (The older name `TEACHER_EMAILS` does the same —
   delete it if you want everyone to be able to host.)

   Railway sets `PORT` itself — don't add it. `ALLOWED_ORIGINS` is filled in after step 3.
3. **Settings** — Railway's config-as-code is deprecated and new services ignore `railway.json`, so set these by hand:

   | Setting | Value |
   | --- | --- |
   | Source → Wait for CI | On |
   | Build → Watch Paths | leave **empty** (Railway then deploys every push; watch paths caused updates to be skipped) |
   | Deploy → Healthcheck Path | `/api/health` |
   | Deploy → Serverless | **Off** (a sleeping server drops live classes) |
   | Scale → Region | **Southeast Asia (Singapore)** — closest to Pakistan |
   | Scale → Replicas | **1** (never more: a second copy would split each class) |
   | Scale → Replica Limits | ~1 vCPU / 1 GB is plenty for many classes of 40 |

4. **Settings → Networking → Generate Domain**. If asked for a port, use the one in the deploy log (`NET360 Classroom server on :XXXX`, usually 8080).
5. Open `https://<your-app>.up.railway.app/api/health` → expect `"db":true`, `"r2":true`, `"auth":"firebase"`. The deploy log should say `R2 bucket "net360classroom" reachable`.

If the build log shows Railpack instead of Docker, set **Deploy → Custom Start Command** to `npm start` — that works too.

## 3. Vercel (web app)

1. Vercel → **Add New → Project** → import the same repository. Leave Root Directory as the repository root; `vercel.json` sets the build.
2. **Environment Variables**:

   | Variable | Value |
   | --- | --- |
   | `VITE_API_URL` | `https://<your-app>.up.railway.app` (no trailing slash) |
   | `VITE_FIREBASE_API_KEY` | Firebase → Project settings → Your apps → Web app |
   | `VITE_FIREBASE_AUTH_DOMAIN` | same place |
   | `VITE_FIREBASE_PROJECT_ID` | same place |
   | `VITE_FIREBASE_APP_ID` | same place |

3. **Deploy**, then copy the address (e.g. `https://net360-classroom.vercel.app`).
4. Back in Railway, set `ALLOWED_ORIGINS` to that address. Add any custom domain too, comma-separated:
   `https://net360-classroom.vercel.app,https://classroom.net360.pk`
   (`*.vercel.app` would also allow preview deployments, but also every other Vercel site — prefer exact addresses.)

`VITE_*` values are baked in at build time: after changing them, **redeploy** on Vercel.

## 4. Firebase (sign-in)

1. Firebase console → **Authentication → Sign-in method** → enable **Google** and **Email/Password**.
2. **Authentication → Settings → Authorized domains** → add your Vercel domain (and custom domain).

## 5. Check it

1. Open the Vercel address → **Start a class** → sign in with Google.
2. In the teacher console tap **Board** → that opens the classroom display; put it on the TV and press **Full screen**.
3. Scan the QR with a phone. Write on the board; it should appear on the phone instantly.
4. Optional: redeploy the Railway service mid-class. Screens show "Reconnecting…" for a few seconds and come back with the board intact.

## Custom domain (optional)

- Vercel → Project → **Settings → Domains** → add e.g. `classroom.net360.pk`.
- Railway → Service → **Settings → Networking → Custom Domain** → e.g. `api.classroom.net360.pk`; then update `VITE_API_URL` (and redeploy Vercel) and `ALLOWED_ORIGINS`.
- Add the new web domain to Firebase authorized domains.

## Class audio — LiveKit

The teacher speaks to the whole class; students speak only when the teacher lets them
(one by one, or everyone), and the teacher can mute anyone or everyone. LiveKit enforces
these permissions, so a student's app can't get around a mute. Students can also silence
the class on their own device.

Add to Railway → Variables, then redeploy:

| Variable | Value |
|---|---|
| `LIVEKIT_URL` | `wss://<your-project>.livekit.cloud` |
| `LIVEKIT_API_KEY` | from LiveKit Cloud → Settings → Keys |
| `LIVEKIT_API_SECRET` | from the same key |

- **LiveKit Cloud** (recommended): create a free project at cloud.livekit.io, then
  Settings → Keys → create a key. Copy the project URL and the key + secret.
- **Self-hosted** (cheapest for regular classes, no minute limits): one small Ubuntu
  server + a subdomain. Run `deploy/livekit/setup.sh` on it; it prints the three values
  for Railway. Step-by-step: [deploy/livekit/README.md](deploy/livekit/README.md).
  (Railway can't host LiveKit itself: it needs its own UDP ports.)

Check: `/api/health` shows `"audio": true`. Until these are set, the audio buttons stay hidden.

### Backup audio

Set `LIVEKIT_BACKUP_URL`, `LIVEKIT_BACKUP_API_KEY` and `LIVEKIT_BACKUP_API_SECRET` on Railway
(LiveKit Cloud project `meeto360`). The server checks both audio servers every 20 seconds and moves
live meetings to the one that answers. `/api/health` lists both under `audioServers`.

## Plans and the Android app

Plans are sold only in the Android app (Google Play, through RevenueCat). The website never takes a
payment; the same Google account unlocks both.

1. Google Play: subscriptions `meeto360_starter`, `meeto360_pro` and `meeto360_campus`, each with a monthly base plan.
2. RevenueCat: entitlements `starter`, `pro` and `campus`, and a current offering holding the three products.
   Webhook: `https://<railway address>/api/billing/revenuecat`, with the `REVENUECAT_WEBHOOK_AUTH` text as its Authorization header.
3. Railway: `REVENUECAT_SECRET_KEY`, `REVENUECAT_ANDROID_KEY`, `REVENUECAT_WEBHOOK_AUTH`, `ANDROID_APP_URL`.
4. Only when a test purchase has worked: `BILLING_ENFORCE=1`.

Build: put the `VITE_*` values in the environment, then `npm run build`, `npx cap sync android` in `apps/web`,
and `./gradlew bundleRelease assembleRelease` in `apps/web/android`. Signing needs `android/keystore.properties`,
which is never committed. Google sign-in works only for signing keys whose SHA-1 is in the Firebase project,
including the one Google Play signs with.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "Cannot reach the classroom server" | `VITE_API_URL` is wrong or missing — fix it on Vercel and redeploy |
| Works in Postman but not the browser (CORS) | Add the exact web address to `ALLOWED_ORIGINS` on Railway — scheme included, no trailing slash |
| Google sign-in popup closes with an error | Add the domain to Firebase **Authorized domains** |
| "Please sign in to join" after Google sign-in | `FIREBASE_PROJECT_ID` on Railway doesn't match `VITE_FIREBASE_PROJECT_ID` on Vercel |
| `/api/health` shows `"db":false` | One of the three `CLOUDFLARE_*` variables is missing on Railway |
| `/api/health` shows `"r2":false` | `R2_BUCKET`, `R2_ACCESS_KEY_ID` or `R2_SECRET_ACCESS_KEY` is missing |
| Log: `[r2] check failed … HTTP 403` | Wrong R2 keys, or the R2 token isn't allowed on this bucket (boards are kept in D1 meanwhile) |
| Log: `[db] D1: Authentication error` | The API token lacks **Account · D1 · Edit** or belongs to another account |
| Students on phones can't use the in-app scanner | Needs HTTPS — fine on Vercel. Phone camera apps can always scan the QR |

## Test locally before deploying

```bash
npm ci
npm run build && npm start            # one process, http://localhost:4000
npm run loadtest                      # 40 students in sync (server must be running)
npm run test:restart                  # class survives a mid-lesson restart (uses a local D1 stand-in)
```

To try the split setup locally: run the server with `ALLOWED_ORIGINS=http://localhost:4173 npm start`, build the web app with `VITE_API_URL=http://localhost:4000 npm run build`, then `cd apps/web && npx vite preview --port 4173`.

## Custom domain — meeto360.com

| Address | Points to | Where |
|---|---|---|
| `meeto360.com`, `www.meeto360.com` | the web app (Vercel) | Namecheap → Advanced DNS |
| `api.meeto360.com` | the realtime server (Railway) | Namecheap → Advanced DNS |
| `audio.meeto360.com` | your LiveKit server (VPS) | Namecheap → Advanced DNS |

1. **Vercel** → project → Settings → Domains → add `meeto360.com` (and let it add
   `www.meeto360.com` → redirect to `meeto360.com`). Copy the DNS records Vercel shows.
2. **Railway** → service → Settings → Networking → Custom Domain → `api.meeto360.com`.
   Copy the CNAME (and the `_railway-verify` TXT record if shown).
3. **Namecheap** → Domain List → meeto360.com → Advanced DNS: delete the two parking
   records, then add the records from steps 1–2 (and an A record `audio` → your VPS IP).
4. **Vercel env:** `VITE_API_URL=https://api.meeto360.com`,
   `VITE_FIREBASE_AUTH_DOMAIN=meeto360.com` → redeploy.
5. **Railway env:** `ALLOWED_ORIGINS=https://meeto360.com,https://www.meeto360.com,https://net360-interactive-classroom.vercel.app`
6. **Firebase** → Authentication → Settings → Authorized domains: add `meeto360.com`, `www.meeto360.com`.
7. **Google Cloud** → APIs & Services → Credentials → the Web OAuth client: add
   `https://meeto360.com` to Authorized JavaScript origins and
   `https://meeto360.com/__/auth/handler` to Authorized redirect URIs.

## Scheduled meetings

Hosts can **Start now** or **Schedule for later** (date, time and duration, up to 90 days ahead).

- The invite link and code work from the moment it's scheduled until its end time. Hosts can add it to Google Calendar or Outlook/Apple Calendar.
- Anyone who opens the link early sees **"Not started yet"**, with the start time in their own time zone and a countdown. After entering their name they join automatically when the host starts.
- The host starts it from **Your meetings and classes** (on the Create tab), on time or early. They can change the time or cancel it there too. A cancelled link says so.
- When the end time passes and nobody is in it, the meeting closes and the link says it has expired. A meeting that's still running is never cut off by its end time.
- Scheduled meetings are kept in D1 (table `session_schedule`), so they survive server updates. Without D1, they last only until the server restarts.

## Privacy: what Meeto360 keeps

Shared content is temporary and belongs to the meeting:

| What | Where | How long |
|---|---|---|
| Slides, PDFs, pictures | Server memory only (never disk, D1 or R2) | Erased 2 minutes after the host ends the meeting |
| Shared screens, voice | Streamed live through LiveKit; never recorded | Not stored |
| Whiteboard, private messages | D1 / R2, only so a live meeting survives a server update | Erased when the meeting ends (or after 12 hours idle) |
| Attendance, raised hands | Not recorded | — |
| Reports (who, about whom, reason, the reported message) | D1 (`reports`); read at `/api/admin/reports` with the RTL admin key, whose SHA-256 is `ADMIN_API_KEY_SHA256` on Railway | 90 days |
| A scheduled meeting's name, time and code | D1, so it survives server updates | Erased when it ends, is cancelled or expires |

Each screen fetches any remaining slides when the meeting ends, so participants can still save their notes as a PDF on their own device. The server clears leftovers from earlier versions on start and every hour (old slide images and boards in R2, attendance rows in D1).
