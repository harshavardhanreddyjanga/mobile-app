# Medvel Management (mobile)

Expo / React Native app for Android and iOS that gives hospital leadership a read-only view of hospital figures. This version implements **§4.1 Login and security** of the *Medvel Management App Requirements* (v0.1) except MA-AUTH-07, plus a basic home screen.

The app talks to a hospital system through a **backend adapter**. Medvel is the first adapter. Screens depend only on the backend contract in `src/backend/types.ts`, so supporting another product means adding an adapter, not changing screens (see [Other backends](#other-backends)).

Only API features that exist are used; gaps are listed under [Requirement status](#requirement-status-41).

## Setup

Requires Node 20+.

```bash
npm install
cp .env.example .env     # then set EXPO_PUBLIC_API_URL
npx expo start
```

| Variable | Meaning |
|---|---|
| `EXPO_PUBLIC_API_URL` | API base address, no trailing slash. Production: `https://<site>/api`. Local API on a phone: `http://<computer's LAN IP>:4000`. Android emulator: `http://10.0.2.2:4000`. |
| `EXPO_PUBLIC_BACKEND` | Adapter to use. Default `medvel`. |
| `EXPO_PUBLIC_APP_ACCESS_ROLES` | Optional comma-separated roles allowed into the app. Medvel default: `MANAGEMENT_LEVEL_1,MANAGEMENT_LEVEL_2,SUPER_ADMIN`. |
| `EXPO_PUBLIC_HIDDEN_METRICS` | Optional figures hidden per role, `ROLE:key,key;ROLE:key` (keys: `billed`, `collected`, `outstanding` — `dues` also means outstanding — and the other figure names). Medvel default: `MANAGEMENT_LEVEL_2:billed,collected,outstanding`, so department-level management sees no revenue, collections or dues. This is an app-side rule: the API still returns those figures to Level 2. |

These values are built into the app, so never put secrets in them. Restart `expo start` after a change.

**HTTPS:** Android and iOS release builds refuse plain `http://`. `app.config.js` therefore:
* fails a `production` EAS build whose API address is `http://`;
* for other builds pointed at an `http://` test server (e.g. the API on a computer in the same Wi-Fi), deliberately allows cleartext for that build (`plugins/withAndroidCleartextForTestServer.js`, iOS ATS exception);
* a release build that still ends up with an `http://` address shows *Secure server address needed* instead of failing with "can't reach server".

### Medvel API prerequisites

The app needs the Medvel API with the mobile-auth changes **deployed and migrated**:

1. Apply the `20261210160000_mobile_refresh_sessions` and `20261210170000_mobile_auth_controls` migrations and regenerate Prisma Client (`docs/management-auth-api-status.md` in the API repo). Without this, mobile sign-in, refresh and logout fail with HTTP 500.
2. For the hardening below (branch `mobile-app-auth-hardening` in the API repo), also apply `20261212090000_mobile_auth_hardening`. **Deploy the migration and the API code together**: the new code reads the new columns.
3. Set `MOBILE_TOTP_ENCRYPTION_KEY` in the API environment.
4. Give each user a management role (`MANAGEMENT_LEVEL_1`, or `MANAGEMENT_LEVEL_2` with a department) in User Master.

The app still works against an API without the hardening branch: it then checks roles itself, and treats the missing screenshot setting as "allowed".

## Running on a device

* **Expo Go:** `npx expo start`, scan the QR code. Face ID on iOS falls back to the PIN, and Android recents-thumbnail protection also needs a build.
* **Development build** (full behaviour): `npx expo run:android` / `npx expo run:ios`. After installing it, start Metro with `npx expo start --dev-client`.
* **Test APK for phones** (`eas.json` profile `preview`): `npx eas-cli@latest build --profile preview --platform android`. **Store build:** `--profile production` (needs an `https://` API address).

`ios/` and `android/` are generated. Native behaviour is configured in `app.json` and `plugins/`.

### Lock-screen alerts (push)

Alerts always appear in the app's Notifications screen. To also get them on the phone's lock screen (Android only):

1. In the Firebase console, add an Android app with package `com.medvel.management` and download `google-services.json`.
2. Put it in the project root (it is git-ignored), or for EAS builds upload it as a file environment variable named `GOOGLE_SERVICES_JSON`. `app.config.js` picks up either.
3. Make a development build or an APK (above). **Expo Go cannot receive these alerts.**
4. On the API, set `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_EMAIL` and `FCM_SERVICE_ACCOUNT_PRIVATE_KEY` from a service account of the same Firebase project, and `MANAGEMENT_ALERT_JOB_SECRET`. The API checks for alerts every 5 minutes.

After sign-in the app asks for notification permission and registers the phone. Settings → **Lock-screen alerts** shows whether this is on, and offers *Open settings* (permission refused) or *Try again* (registration failed). A signed-out phone gets no alerts. iPhone: not yet (Apple push would need APNs on the API).

Figures on open screens refresh every 15 minutes while the app is in front, and on returning to the app after 15 minutes.

## How it behaves

### App lock (MA-AUTH-03) is separate from the account session

* **First launch:** create a six-digit app PIN (easy PINs such as `123456` are refused).
* **Every cold start, and every return after 5+ minutes in the background:** unlock with fingerprint or face (Android Class 2 face unlock included, no extra confirm tap), or the PIN. Brief switches, the notification shade or a call do not lock.
* Unlocking only opens the app on this phone. It **never restores a session by itself**: after every cold start the server is asked to confirm the session (a refresh), and a revoked or expired session is signed out whatever the PIN says.
* Wrong PINs: 30-second wait from the 5th, doubling; the 10th signs out (server revoke) and deletes the PIN.
* Forgot PIN: signs out on the server, deletes the PIN, starts again.

### Sign-in (MA-AUTH-01, MA-AUTH-04)

1. Hospital code, username or email, and password. The app sends a stable, random **installation ID**, device name, platform and app version, so the API starts a mobile session.
2. **New phone:** the API asks for a six-digit code from the user's authenticator app. Once verified, the phone is trusted and later sign-ins need no code, until the phone is signed out remotely.
3. **No authenticator yet:** the app walks the user through setup: it shows the key (and opens the authenticator app via its `otpauth://` link), checks a code with the API, then finishes signing in. The key is shown once, kept in memory only, and never stored or logged.
4. **No management access:** the API refuses a mobile sign-in for other roles (`403 MOBILE_ACCESS_DENIED`) before any code or session, and ends a session at its next refresh if the role was changed later. The app shows a clear message. Against an older API the app also checks the role itself and revokes the session it was given. The API checks the role on every request, and a refused request shows a permission message instead of figures.

The sign-in screen follows the web app's look (slate and teal, white card, heartbeat logo) and keeps the focused field and its button above the keyboard on both platforms.

### Tokens (MA-AUTH-02)

* Access token: 15 minutes, **memory only**. Refresh token: single-use, rotating, 30-day rolling expiry, **secure storage only** (Keychain / Keystore, this device only, not backed up).
* The access token is refreshed shortly before it expires, or once after the API rejects it, and the request is retried. Only one refresh runs at a time (refresh tokens are single-use); the rotated token is saved before it is used.
* A refresh the API rejects (revoked, expired, reused) ends the session at once: tokens, profile and saved figures are deleted and the user sees why.
* **Lost reply:** if a refresh fails without an answer (connection dropped, timeout, server error), the app retries at once with the same token (after 0.5 s and 1.5 s). The API accepts the previous token for 60 s after a rotation and rotates again, so the phone stays signed in.
* **Rate limit (429):** the session is kept; saved figures stay visible and the app tries again later.
* Sign-out calls `POST /auth/logout` with the refresh token, then clears the phone. If the server cannot be reached the phone is still cleared, and the user is told the phone may stay listed until signed out elsewhere.

### Signed-in devices (MA-AUTH-05)

* Home → phone icon lists the phones signed in to the account (name, platform, app version, signed in, last active), marking **This phone**. Each can be signed out; signing out this phone clears it immediately.
* A **super admin** also gets *Manage another user's devices*: pick a user, see and sign out their phones, or **Reset authenticator** when the user lost the phone holding their authenticator app (this signs out all their phones; they set up a new authenticator with their password at the next sign-in). The API enforces who may do this.
* A phone signed out remotely is rejected on its next request, or on its next launch, and then deletes its credentials and saved figures (*"cached figures are deleted on the next launch"*).

### Saved figures (NFR-05)

* The last loaded home figures are saved **encrypted** (AES-256-GCM; random key in secure storage; the file holds only ciphertext), bound to the user and hospital, and expire after **7 days**.
* They are shown at once on open, then refreshed. Offline, they stay visible with an **Offline · showing figures from HH:MM** banner and a Retry.
* Deleted on sign-out, remote sign-out, PIN wipe, a refused (403) request, reinstall, or expiry. Deleting the key also makes any copy of the file unreadable.

### Privacy (MA-AUTH-06)

* **App switcher:** a neutral cover is drawn whenever the app is not active; iOS also uses the native blur; Android 13+ builds opt out of recents thumbnails (`plugins/withAndroidRecentsPrivacy.js`, `setRecentsScreenshotEnabled(false)`), which hides figures **without** blocking screenshots.
* **Screenshots** follow the hospital's setting, `GET /tenant-settings/management-app` → `{ blockScreenshots }` (default off). When on, the app blocks them (`FLAG_SECURE` on Android, blank captures on iOS). The last known setting is kept in secure storage per account, so it also applies to saved figures shown offline; it is deleted on sign-out. An admin changes it with `PATCH /tenant-settings/management-app` (`ADMIN` or `SUPER_ADMIN`); there is no screen for it in the web app yet.

### Server refuses the app version

The Medvel API checks the version on every mobile request (the app sends `X-App-Version`). If it answers 426, the app shows *App version not supported* with the server's message and no figures. There is no update flow or version check: MA-AUTH-07 is out of scope for this version.

## Requirement status (§4.1)

| ID | Status | Medvel API routes used |
|---|---|---|
| MA-AUTH-01 Management-only access | ✅ The API refuses non-management roles at mobile sign-in and refresh; the app also checks (configurable) and shows 403s as permission messages. Every screen follows the branches the API allows (branch picker). | `POST /auth/login`, `POST /auth/refresh`, `GET /management/branches`, `GET /management/insights/*` |
| MA-AUTH-02 Short access + rotating refresh token | ✅ Including recovery from a lost refresh reply (60 s reuse grace). | `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout` |
| MA-AUTH-03 Biometrics, 6-digit PIN, 5-minute lock | ✅ | device only |
| MA-AUTH-04 One-time code on a new device | ✅ Authenticator app (TOTP), including setup. ⚠️ The API has no SMS delivery. | `POST /auth/login` (`totpCode`), `POST /auth/totp/setup`, `POST /auth/totp/verify` |
| MA-AUTH-05 Device list, remote sign-out, cache deletion | ✅ User and super admin, plus super-admin authenticator reset for lost phones. | `GET/DELETE /auth/devices[/:id]`, `GET/DELETE /auth/users/:id/devices[/:sid]`, `DELETE /auth/users/:id/totp`, `GET /users` |
| MA-AUTH-06 App-switcher privacy, per-hospital screenshots | ✅ App switcher; per-hospital screenshot setting, also offline. ⚠️ No web screen to change the setting yet (API only). | `GET /tenant-settings/management-app` |
| MA-AUTH-07 Forced update | Out of scope for this version. | — |

### Known API constraints

* **Rate limits** (hardening branch): failed password or code attempts are limited per account (10 per 15 minutes; successful sign-ins do not count), with a ceiling of 200 per IP; session upkeep (refresh, logout, devices) has its own bucket of 600 per IP. Staff behind one hospital network no longer share 15 attempts. The limits are kept in memory per server instance, as before.
* **Authenticator setup** uses a normal (web) sign-in for the setup calls, as the API documents; that 12-hour token stays in memory and is dropped, but it cannot be revoked by the API.
* **Lost refresh reply:** recovered only if the phone retries within the API's 60-second grace window. A phone that loses the reply and is then closed for longer signs in again.

## Other backends

`src/backend/types.ts` defines what the app needs: sign-in (with optional one-time code), refresh, sign-out, authenticator setup, access rules, devices, a hospital security policy, and a home snapshot of metrics. To support another hospital system:

1. Add `src/backend/<name>/adapter.ts` implementing `Backend` (map its API and errors onto the contract; see `src/backend/medvel/` and its pure `mappers.ts`).
2. Register it in `src/backend/index.ts` (display name and any headers every request needs).
3. Set `EXPO_PUBLIC_BACKEND=<name>`. Unsupported features are switched off with `capabilities`.

## Tests

```bash
npm run test:all     # typecheck + lint + unit tests + app-flow tests
npm test             # unit: HTTP client, Medvel adapter requests and mapping, token rotation,
                     #       cache policy, screenshot policy, Android plugin, PIN and lock rules
npm run test:flows   # whole-app flows (Jest + Expo Router), native modules and the API faked
MEDVEL_API_URL=http://localhost:4000 npm run test:api   # against a running Medvel API
```

`test:api` runs a signed-in section with a **test** account in `MEDVEL_TEST_TENANT`, `MEDVEL_TEST_LOGIN`, `MEDVEL_TEST_PASSWORD`, and `MEDVEL_TEST_TOTP_SECRET` (that account's authenticator key) to pass the new-device code.

The flow tests cover: new-device code (wrong then right), trusted phone without a code, authenticator setup, non-management account refused and revoked, 403 shown without figures, refresh-token rotation on relaunch, access-token expiry during use, remote sign-out during use and while closed (figures deleted), device list and remote sign-out, super-admin sign-out of another user's phone, sign-out, offline with saved figures and reconnect, offline with nothing saved, 7-day expiry, unsupported version, screenshots left allowed, privacy cover, and all app-lock behaviour (PIN rules, biometrics including face, 5-minute lock, forgot PIN, 10-PIN wipe, reinstall wipe).

## Project layout

```
src/app/                   routes: _layout (lock → session gate), login, index (home), devices, manage-users
src/backend/types.ts       backend contract used by the whole app
src/backend/medvel/        Medvel adapter: requests, DTOs, pure mappers
src/session/               SessionProvider, token manager (rotation), runtime singletons
src/security/              PIN store, biometrics + lock timer, secure storage, screenshot policy
src/cache/                 encrypted saved figures
src/device/                installation ID, device name, app version
src/lib/                   pure logic: PIN, lock, cache policy, formatting, UTF-8
plugins/                   Expo config plugin: Android recents privacy
tests/                     node:test unit + live-API tests
__tests__/                 Jest app-flow tests
```
