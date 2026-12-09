# Plainhand on Mobile (iPhone & Android)

Plainhand runs on your computer. There is no shared Plainhand website, so there are two ways to use it from a phone:

- **The remote view (Option C, below), for everyone.** The local app publishes a password-protected, read-only copy of your applications, reports and PDFs to your own free Vercel account, and it installs to your Home Screen.
- **Your own Plainhand website (Options A and B), if you self-host.** Run your own copy on free Vercel and Supabase accounts ([SELF-HOSTING.md](SELF-HOSTING.md)). The full website then works in mobile browsers and installs as an app (PWA). A free Supabase project has no backups, so export your workspace regularly (**Workspace → Export**).

The **Android app** (`mobile/`), which fills application forms inside the app, is **deferred**: no APK is published in GitHub Releases or the Play Store, so it is build-from-source only, and you point it at your own website before building it ([SELF-HOSTING.md](SELF-HOSTING.md#the-android-app)). A native iOS app (`.ipa` / App Store build) is also deferred.

## 1. Mobile options

### Option A: Mobile browser (iPhone Safari, Android Chrome / Edge / Firefox), self-hosted
Open your own Plainhand website (for example `https://my-plainhand.vercel.app`) in your phone's browser. Plainhand adapts automatically for phones:
- **Thumb-reachable bottom navigation** (`Home`, `Jobs`, `Apps`, `Profile`, `More`) with due follow-up and active task badges.
- **Full-screen role sheets** for evaluating fit, reviewing resume/cover-letter packets, checking claims, logging interviews, and setting next actions.
- **Mobile-first ergonomics**: 44px+ touch targets, 16px form controls (preventing iOS Safari auto-zoom), safe-area inset support for iPhone notch / Dynamic Island / home indicator, and light/dark theme sync.

### Option B: Installable Web App (PWA) for iPhone & Android, self-hosted
Installing your Plainhand website as a PWA puts it on your Home Screen and launches it in standalone full-screen mode without browser chrome.

- **iPhone & iPad (Safari):**
  1. Open your Plainhand website in **Safari**.
  2. Tap the **Share** button in Safari's toolbar.
  3. Tap **Add to Home Screen**, then tap **Add**.
- **Android (Chrome, Edge, Brave, Samsung Internet):**
  1. Open your Plainhand website in your browser.
  2. Tap **Install app** in the browser menu — or open **Workspace → Use on your phone** and tap **Install Plainhand app**.
  3. **Android Share Target:** Once installed on Android, you can tap **Share → Plainhand** from Chrome, LinkedIn, Indeed, or messaging apps to open Plainhand's **Add a job** dialog pre-filled with the job URL and title (no automation or scraping of job boards).
  4. **App shortcuts:** Long-press the Plainhand Home Screen icon to jump straight to **Home briefing**, **Add a job**, **Applications**, or **Profile & brain**.

**Moving your local setup to your website:** In your local Plainhand app, export your workspace (**Workspace → Export**, `.json` up to 3 MiB), then sign in to your own Plainhand website and import it via **Workspace → Import**. Your profile, resume, jobs, writing samples, answer bank, corrections, and core user-layer documents transfer over; credentials, browser cookies, and approvals intentionally reset so you review and reconnect safely.

### Option D: The Plainhand Android app (deferred, build from source)
> **Not published yet.** No APK is attached to any GitHub Release, so there is nothing to download. Developers can build and sideload a debug build from `mobile/` (see below). The rest of this section describes how the app works once built.

The Android app is your self-hosted Plainhand account plus an **in-app application browser**:

1. Open a role with an approved packet and go to **Apply → Open & fill the application**.
2. The employer's form opens inside Plainhand. When it shows, tap **Fill** at the top. Plainhand enters your approved answers and attaches your approved resume (and cover letter, if the form asks for one), with the same page helper as the browser extension.
3. The bar shows how many fields were filled and how many are left for you. Back in the Apply tab you'll find every filled answer and a **Left for you** list, with required and legal questions marked.
4. Check the page, answer the rest, and **tap the employer's Submit button yourself**. Plainhand never clicks Submit. Then tap **I submitted this application**.

Details:
- **Share → Save to Plainhand** from LinkedIn, Indeed, Chrome or a message opens **Add a job** with the link filled in.
- If the employer puts its form inside the posting page (a Greenhouse, Lever, Ashby or Workday frame), Fill opens the form on its own first; tap Fill again.
- The employer's page runs in a separate browser view with no access to Plainhand, your files or the app's plugins. It loads over https only.
- Build and test it: `npm ci --prefix mobile && npm --prefix mobile run build:debug`, then `node mobile/tests/e2e-emulator.mjs` with an emulator running (JDK 21 and the Android SDK are needed). CI runs the same check on Android 15 (`.github/workflows/android-check.yml`).

**Installing a published release (once an APK is published; none is yet):**
1. On your Android phone, open the [latest release](https://github.com/akhan157/Plainhand/releases/latest) and download `Plainhand-<version>.apk` if the release lists one.
2. Open the file. Android asks you to allow your browser to install apps the first time; allow it, then tap **Install**.
3. Open Plainhand and sign in with the same account you use on the website. Android opens your browser for Google sign-in, then the verified link returns to Plainhand. An email sign-in link can also return to the app. If Android opens the callback in the browser, enable **Settings → Apps → Plainhand → Open by default → Open supported links** and try again.

To check the download is genuine, compare its checksum with `Plainhand-<version>.apk.sha256` from the same release, and its signing certificate with this SHA-256 fingerprint (`apksigner verify --print-certs Plainhand-<version>.apk`):

```
22:12:D5:5A:59:09:A3:73:0D:31:92:26:29:1B:5E:C2:5F:52:4E:2B:29:05:C8:75:E0:1F:D5:66:6D:A4:5A:7F
```

In the Android app, open **Workspace → Android app updates → Check for updates**. If a newer stable release includes an APK, open its GitHub release, download the APK, and confirm the update in Android's installer. An update signed with the release key can install over the previous release and keep the app's data. A debug APK uses a development key and must be uninstalled before moving to the release build.

**Publishing a release (maintainers):** after the version tag's GitHub Release exists, run **Actions → Android release assets** with the tag. It runs the emulator check, builds and signs the APK, checks the certificate and version, and with *publish* ticked uploads the APK and checksum to that release. The signing key is in the repository secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`); keep an offline backup of the keystore, because losing it means users must uninstall to move to a newly signed app.

### Option C: Read-only Remote Dashboard PWA (for everyone using the local app)
If you keep Plainhand strictly local on your computer (`127.0.0.1:3210`) and turn on **Workspace → Open from anywhere**, the published password-protected Vercel dashboard is also an installable PWA on iPhone and Android for checking applications, reports, and PDFs on the go.

## 2. What works on your phone vs. on a computer

| Task | Phone (browser & PWA) | Computer (desktop browser / local app) |
| --- | --- | --- |
| Check today's briefing & overdue follow-ups | Yes | Yes |
| Save job links (or Android Share → Plainhand) | Yes | Yes |
| Review evaluations, claim calibration & packets | Yes | Yes |
| Approve packets & copy tailored answers / cover letters | Yes | Yes |
| Log interviews, contacts, next actions & confirm submissions | Yes | Yes |
| Chat with connected Claude / ChatGPT (using your mobile AI app) | Yes (once connected) | Yes |
| Initial AI connector setup (ChatGPT / Claude custom MCP) | Needs computer once | Yes |
| Automatic browser form filling | No. (The deferred Android app does this in its in-app browser when built from source.) | Local app: yes. Self-hosted website: manual apply kit; the Chrome/Edge extension is a developer preview loaded unpacked |

## 3. Privacy & offline behavior

Plainhand's service worker (`/sw.js`) follows a strict privacy-first boundary:
- **Cached:** Only public, non-personal static interface assets (`/css/*`, `/fonts/*`, `/icons/*`, `/ui/*`, `/vendor/*`, `/manifest.webmanifest`, `/offline.html`).
- **Never cached:** `/api/*`, `/auth/*`, `/oauth/*`, `/account/*`, `/signin`, `/mcp`, `/dashboard-data.json`, `/reports/*`, `/output/*`, and authenticated HTML documents containing session/CSRF tokens.
- **Offline fallback:** If you open the PWA while offline, Plainhand displays a branded offline screen (`/offline.html`) and keeps all saved workspace data untouched.

## 4. Deferred: Native iOS app (`.ipa`)

A native iPhone / iPad `.ipa` build (App Store / TestFlight distribution) is **deferred for later** on purpose:
- **Why deferred:** The mobile web app + Safari PWA already delivers full-screen Home Screen launch, safe-area layout, dark/light themes, session persistence, and instant updates on both iPhone and Android without Apple Developer Program signing overhead, Xcode build pipelines, or App Store review delays.
- **When to revisit `.ipa` later:**
  - If iOS users specifically need an **iOS Share Extension** (to share job links from the iOS LinkedIn/Indeed apps directly into Plainhand, which iOS Safari PWAs do not support natively).
  - If **native push reminders** for follow-ups/interviews, **Face ID / Touch ID app lock**, or **App Store discoverability** become top priorities.
- **Planned architecture when resumed:** A thin native wrapper (Capacitor or SwiftUI WebView shell + iOS Share Extension) talking to the same self-hosted Plainhand API and OAuth endpoints — keeping the single web UI as the source of truth rather than duplicating business logic.
