# Changelog

## 2.0.0

Release notes: [docs/releases/v2.0.0.md](docs/releases/v2.0.0.md).

- Plainhand is now only a desktop app and a browser extension. Remote view, self-hosting, the phone app, the command-line tools, Playwright and the shell installers are gone.
- Edit your resume and cover letter on the real page in the new Studio, with a live page count, undo and fitting.
- Every line shows whether it is verified, reworded, edited by you, or needs a check.
- Each requirement is matched to your record, and an unmet hard requirement stops the application until you decide.
- Connect an AI by signing in with ChatGPT or with an API key kept in your keychain. No terminal.
- Send an employer's questions to Plainhand before you approve, so answers and documents are approved together.
- Version 2 uses a new workspace and needs version 2 of the extension. Import your version 1 export to move over.

## 1.4.5 (2026-12-15)

Release notes: [v1.4.5](https://github.com/akhan157/Plainhand/releases/tag/v1.4.5).

- Plainhand preserves more degrees and certificates when it builds your master résumé, including single-line qualifications and titles such as M.Sc. and B.Tech.
- Evidence checks now recognize quotations that wrap across lines in a PDF. The words still have to match the source.
- Plainhand recognizes more questions about employment gaps and gives clearer instructions for using the app on a phone.
- The Indeed guide makes the final click yours. Mark a job as applied only after you submit it.

## 1.4.4 (2026-12-14)

Release notes: [v1.4.4](https://github.com/akhan157/Plainhand/releases/tag/v1.4.4).

- Browser Back closes open dialogs. Keyboard users can skip to the current page’s content and move through the mobile menu without losing focus.
- Plainhand keeps submitted documents intact when a revision finishes after submission. It checks for missing or changed files before approval and export.
- Tracker updates handle punctuation in job titles and keep a status change from carrying over to another posting with the same title.
- Autofill skips hidden text fields and inactive questions. Review your answers and submit the application yourself.

## 1.4.3 (2026-12-12)

Release notes: [v1.4.3](https://github.com/akhan157/Plainhand/releases/tag/v1.4.3).

- Keep first-job drafts, show errors in the form and open the missing profile fields directly.
- Save a low-fit reason and choose the job together. Return to the same job after editing a profile and refresh an outdated fit check before preparing documents.
- Improve small-screen navigation, startup recovery and offline update guidance.
- Check the first visit, recovery and reinstall on each release, including a clean install from the public download.

## 1.4.2 (2026-12-11)

Release notes: [v1.4.2](https://github.com/akhan157/Plainhand/releases/tag/v1.4.2).

### Smarter extension form-filling & custom-question bridge

- **Normalized & fuzzy question matching, dropdowns, and Workday/Education sections.** Extracted `plainhand/form-matching.mjs`: strips trailing `*`, `(required)`/`(optional)`, and punctuation; matches lightly rephrased open-ended questions safely; maps `select-one`/`combobox` fields only to declared options; and fills repeated **Work Experience** and **Education** section blocks by index from approved structured resume rows while keeping candidate contact info, salary, and references strictly blocked.
- **Unanswered custom-question loop & verified Chrome Web Store ID.** Added `POST /api/extension/questions`, a popup **Send unanswered questions to Plainhand** button, and an in-app **Draft answers for these questions** button in the role packet panel. Set the published Chrome Web Store ID (`kafecnhjgmknlkcjebangjmbldhokpab`) as verified by default on the local pairing page.

### Faster onboarding, optional direct API keys, and workspace scaling

- **3-minute "Try one job now" fast-track onboarding.** New local users can upload/paste a resume and paste one real job URL from Home's setup card to save both and jump straight into evaluation without blocking on full master-resume calibration first.
- **Optional direct HTTPS API key providers.** Added zero-dependency `anthropic-api`, `openai-api`, and `gemini-api` providers (`plainhand/direct-api.mjs`) activated when `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY` is set—headers-only, with token metering and no CLI subprocess required.
- **Faster workspace loading & CI/monitoring polish.** Eliminated O(N) per-job checkpoint disk reads on `Workspace.load()` (1 directory listing + parallel reads + O(N) tracker sync), added live Chrome Web Store & website links and Google Chromium sign-in help in-app, published the upgraded landing page to GitHub Pages, path-scoped Postgres `cloud` CI, and added automatic GitHub Issue creation/recovery on 2+ consecutive nightly `Real-sites check` failures.

## 1.4.1 (2026-12-10)

Release notes: [v1.4.1](https://github.com/akhan157/Plainhand/releases/tag/v1.4.1).

### Hardening for one-click Update & Restart and installers

- **Process-tree quiescence and fail-closed update locks.** Added atomic install and workspace locking (`lib/update-lock.mjs`) with boot-id and process start-time PID-reuse protection, server write-freeze and drain handshake (`/api/internal/freeze-drain`), durable boot-scoped locks around `npm ci` and installer runs, shared process-tree stopping (`lib/process-tree.mjs`) loaded before checkout switches, single-read protected lock release, fail-closed `EIO` lock and `ESRCH`-only POSIX liveness handling, aligned in-app timeout/grace budgets, and a single shared deadline across Windows `taskkill` and snapshot checks.
- **Safer installers and rollback.** Hardened `install.sh` and `install.ps1` with atomic `.prev` swaps, serialized lock recovery, real ESM entry startup checks (`PLAINHAND_CHECK_ENTRY`), Windows `renameWithRetry`, and PowerShell 5.1 `taskkill.exe /T /F` fallback. Rollback always restores code before workspace state and undoes interrupted rollbacks cleanly.

### Chrome & Edge extension safety and posting-match hardening

- **Never-submit interlock and frame-bound fills.** Added MAIN-world + isolated-world submission interlocks with synchronous elapsed-time expiry, ancestor submit/reset/link rejection across shadow DOM and slots, mid-fill and open-shadow-root CAPTCHA detection, per-tab fill serialization, live `#/` route checks, and fail-closed embedded-frame `documentId` binding.
- **Exact posting-URL matching and revocation.** Hardened posting matching across ATS query parameters, opaque case-sensitive IDs, and SPA `#/` hash routes so a different role's packet is never filled by mistake; restricted fixed host access to `127.0.0.1` only; added 90-day bearer token expiry and allowed disconnecting/revoking paired browsers even while an update freeze is active.

### Resume parser and QA harness improvements

- **International and multi-role resume parsing.** Improved `plainhand/master-completeness.mjs` for sequential same-year roles, partner/international firm formats, CJK/international layouts, and French/Spanish section headers and dates.
- **Stricter 4-layer QA gates.** Hardened `qa/` to fail on invalid `--layers` flags, reject `--layers 1 --vision` mismatches, flag unreadable vision output, detect unexpected network calls while reading postings, and separate Layer 2 reachability from extraction.

## 1.4.0 (2026-12-09)

Release notes: [v1.4.0](https://github.com/akhan157/Plainhand/releases/tag/v1.4.0).

### One-click in-app Update & Restart

- **Update inside Plainhand.** The top release notice and **Settings → Local app updates**
  now offer **Update & restart**, streaming live progress steps while Plainhand backs up
  your workspace, installs the new release, restarts on the same port and reloads your
  browser tab automatically. No terminal command needed from 1.4.0 onward.
- **Safe handoff and guards.** Refuses to update while an AI task, assistant turn, AI
  sign-in or application browser window is active; keeps the current server running on
  any error; runs installer scripts from a temporary copy outside `APP_ROOT` to avoid
  Windows file locks; tested end-to-end with a real child-process restart (`tests/test-local-update.mjs`
  and `tests/test-local-update-ui.mjs`).

### The extension works with Plainhand on your computer

- **Connect to local Plainhand.** The Chrome/Edge extension now connects to the local
  app with one click: click **Connect to local Plainhand**, then **Connect** on the page
  Plainhand opens. Nothing to host and no address to type. A self-hosted website still
  works under **Or connect your self-hosted website**.
- **Only the extension can use it.** Each browser gets its own pairing key (only its
  hash is stored, in `data/plainhand/extension-pairing.json`), tied to that extension.
  Web pages are refused, and CORS is never opened to them. **Settings → Browser
  extension** lists connected browsers and disconnects them.
- **Ready for the Chrome Web Store.** The manifest version follows `VERSION`, host access
  is limited to `127.0.0.1` and `localhost`, and [PRIVACY.md](PRIVACY.md) is the store's
  privacy policy. [docs/store/chrome-web-store.md](docs/store/chrome-web-store.md) has the
  submission steps.
- **Tested in real Chromium.** `tests/test-extension-local-e2e.mjs` loads the Manifest V3
  extension, pairs it with a live local Plainhand, and checks Save this job, Fill this page
  (approved answers and resume in, sensitive fields left, Submit never pressed) and
  I submitted this.

### 4-layer autonomous QA, live canaries and bug fixes

- **4-layer QA harness (`qa/`, [docs/QA-SYSTEM.md](https://github.com/akhan157/Plainhand/blob/v1.4.5/docs/QA-SYSTEM.md)).** Messy-input
  corpus and extension security invariants (Layer 1), nightly read-only live board/careers/ATS
  canaries (Layer 2), three multi-persona A-to-Z E2E journeys in deterministic and live-AI
  modes (Layer 3), and a 51-screen desktop/mobile/popup UX & visual critic gating P0/P1
  findings (Layer 4). Wired into CI (`qa-gates` in `test.yml` and nightly `real-sites-check.yml`).
- **Role-line parsing fixes caught by the QA harness.** Fixed `plainhand/master-completeness.mjs`
  for `"Title, Org"` headings with dates on the next line (restoring employment-gap detection)
  and for parenthesized locations on role lines such as `Design Intern, Example Motors (Pune)`
  (preventing unclosed-parenthesis duplicate entries that triggered false fact-check rejections).
- **Settings and `.docx` copy polish.** Removed stale "hosted Plainhand" references from
  **Settings → Use on your phone** and clarified the fallback message when the Word reader
  module is unavailable.

## 1.3.0 (2026-12-09)

Release notes: [v1.3.0](https://github.com/akhan157/Plainhand/releases/tag/v1.3.0).

### Plainhand is local-first; the website is self-hosted

- **The local app is Plainhand.** The one-line installer is the one way to start: every
  feature, $0, and your files stay on your computer.
- **The shared website is gone.** `plainhand-cloud.vercel.app` was shut down on
  9 December 2026. Nobody's data moved anywhere. If you used it, the local app's
  **Workspace → Import** takes the file from **Workspace → Export**.
- **Deploy your own website if you want one.** [docs/SELF-HOSTING.md](https://github.com/akhan157/Plainhand/blob/v1.4.5/docs/SELF-HOSTING.md)
  walks through running Plainhand on your own free Vercel and Supabase accounts: the
  settings, the database, Google and email sign-in, connecting Claude or ChatGPT,
  backups, and the extension. To check your applications from your phone, you don't
  need it: **Workspace → Remote view (Vercel)** publishes a password-protected,
  read-only copy to your own Vercel account.
- **The Chrome/Edge extension asks for your website's address.** It no longer assumes a
  built-in address. Type yours once in the popup (for example `my-plainhand.vercel.app`)
  and sign in. It accepts `https://` addresses, and plain `http://` only on your own
  computer (`localhost`) for testing.
- **The backup workflow has no schedule here.** This repository hosts no website, so
  nothing runs (or skips) every night. Self-hosters add the schedule in their fork once
  backups are set up; the workflow file shows the lines.

### Fixes found by putting the novice-readiness changes together

- **Adding a role no longer loses what you typed or swallows your Save click.** Two
  quick changes (fast typing, autofill, a paste) could wipe the first field, and with
  Company or Role empty, pressing Save started reading the link and greyed the button
  under your click, so nothing was saved. Dialogs also no longer move the cursor out of
  a field you already clicked. This was the intermittent "Evaluate fit" test failure;
  the same fault showed up once on Windows in the clean-machine check.
- **The website reads company and role from a Greenhouse, Lever or Ashby link,** as
  the Add a job dialog says.
- **Word resumes work on the website, and a scan or photo (up to 10 pages) can be read by
  your own Claude there too.** Nothing is sent until you press "Read it with Claude".
  Claude reads every page, one at a time, and cannot save until it has. The file is
  deleted when the text comes back, when you cancel or start another file, or after an
  hour if Claude never reads it (then deleted by the daily clean-up, normally within
  25 hours of upload, whether or not you come back; later only if that job runs late). It is never in Plainhand's backups, and the page says how long the
  website's database host keeps its own backups. Another tab, a newer file or a late
  reply from Claude can never put the wrong text in your resume box. The text goes into
  the resume box for you to check, and is saved only when you save. This needs the site
  owner to apply the new database table and state the host's backup retention.
- **"Connected" on the website means Claude, recently, with access.** Another chat app
  is never shown as Claude, an old contact says when Claude was last heard from, and
  access you removed says so. Workspace now has the **Connected apps** list that the
  sign-in page mentions, with Disconnect.
- **"Looks like it was sent" needs real evidence.** A job page whose address merely
  contains a word like "success" is no longer offered as a confirmation; an address
  alone counts only after Plainhand saw your own Submit go out.
- **Hosted backups fail rather than save a partial copy.** If a database read rule
  hides any rows from the backup login, the backup stops, uploads nothing and leaves
  the last good backup as the latest. The rows counted are the rows in the file.
- **A new graduate's resume format note** no longer warns that drafts may lose a work
  history section they don't have.
- The clean-machine check follows the installed command into the background, checks the
  busy-port move to the next port, opening an already-running copy, and day two (a new
  Terminal or Command Prompt finds `plainhand`; the shortcut exists). A new hosted
  journey check runs the production site on Postgres with the real connector sign-in.

### Clean-machine install and first-run check

- **A new check installs Plainhand the way the README says on a clean Mac and a
  clean Windows computer, then walks the first run.** It hides Node.js, runs
  the one-line installer for the pull request's own commit, starts the app
  through the installed `plainhand` command, and drives the browser as a
  newcomer would: connect Claude, import a PDF resume and read its format,
  answer an interview question, add a job, evaluate it, prepare and approve a
  packet, then open the application form and fill it without sending it. It
  also checks the update check, a second install keeping your workspace, and a
  busy port 3210. Screenshots and the server log are kept as downloads. It runs
  on pull requests that touch the installer, the launcher or the app's pages,
  and weekly.
- **The installers can install a specific commit or branch.** Set
  `PLAINHAND_VERSION` to a full commit or `refs/heads/<branch>` to try
  unreleased code. `latest`, `main` and release tags work as before.

### After you take over the browser

Found by auditing what Plainhand does after you submit an application yourself,
on sandbox portals. Plainhand still never submits anything: the guard stays on
until you press "Take over the browser", and nothing new can click, type or send
once you have the browser.

- **"I haven't submitted yet. Undo".** Pressed "I submitted this application" by
  mistake? The Apply tab now has an undo that clears the submitted record,
  returns the role to where it was and records the change in the status history.
  The ten-minute Undo and the status menu (setting a role back to Apply) do the
  same, so a role can no longer be "Apply" and locked as submitted at once.
  Only you can do this; an agent cannot reopen an application you sent.
- **Your own Submit click is no longer swallowed in silence.** If you press
  Submit before "Take over the browser", the employer page shows a notice and the
  Apply tab explains that Plainhand is holding the form and what to press.
  "Resume inspection" after taking over now only looks at the page; it no longer
  puts the guard back. Putting it back is its own button, "Let Plainhand hold the
  form again".
- **Plainhand notices what happened after you submit.** While you have the
  browser it watches the application page (read only) and says "Looks like it
  was sent. Mark as submitted?" when it sees a confirmation (the page address,
  wording such as "Thank you for applying", a Lever application ID, or an Ashby
  page that swaps in place). It says "The form wasn't sent. It shows an error: ..."
  when the employer's site rejects a submit, and "still sending" while a slow
  confirmation loads. It never records a submission; you confirm it.
- **Resume inspection on a confirmation page no longer says to start again.** It
  says the application was probably already sent and not to apply twice.
- **A closed window is said to be closed.** Resume inspection and "Take over"
  report it instead of opening a fresh, empty form that could lead to a second
  application.
- **The application window closes when you confirm,** instead of staying open,
  signed in and unguarded.
- **Forms embedded in an employer page** (a Greenhouse iframe) now follow the
  handoff when they move to their next step. Before the handoff every frame
  stays guarded.
- **Plainer wording and no stale blocks.** The "Inspect the form again. Your
  packet or browser session changed." message is replaced with what happened and
  what to press. After you confirm, the Apply tab no longer shows "Before you
  submit", "For you to answer" or the browser checkpoint. The submitted date says
  whether it is when Plainhand saw the confirmation or the day you confirmed it.
- `WORKFLOW.md` no longer promises a `data/follow-ups.md` entry at submit. The
  app does not write one: follow-ups come from the Applied status and the
  application's next action.

### Plain failures and day two for people with nobody to ask

Fixes from an unassisted-novice audit of the local app (findings F1–F5, F11, F12,
F14–F21). Every failure now says what happened in plain words and what to do next.

- **Reopening Plainhand (F1).** The installer adds the `plainhand` command to
  your Terminal's startup file (macOS zsh/bash, Linux, and the Windows user
  settings), checks that a new window finds it, makes a shortcut (an app in
  `~/Applications` on a Mac, an app-menu entry on Linux, a Start menu entry on
  Windows), and ends with one sentence: "Next time, open Plainhand by …". The
  installed command now keeps Plainhand running in the background, so closing
  Terminal no longer stops it; `plainhand stop` stops it and `plainhand
  --foreground` keeps the old behavior. The browser's "Connection lost" message
  says exactly how to start Plainhand again for your computer.
- **AI failures read like English (F2, F4).** The Claude program's real error
  text is mapped to plain messages with a next step: offline, not signed in,
  free plan (Pro or Max needed), usage limit (with the reset time from Claude's
  own text, for example "It resets at 7:50pm"), busy or overloaded (no longer
  called a billing problem), too slow, and anything else. "Exit code 1" and
  "Check its CLI in your terminal" are gone.
- **A failed task shows up where you started it (F3).** A failed or stopped AI
  task now shows its reason next to your message on Profile, on the role panel
  and on the summary step, with **Try again** and **Dismiss**.
- **Updating keeps Claude (F5).** Re-running the installer no longer deletes
  the downloaded Claude program: it now lives with your files, and the
  installer moves an older copy across. Connections, Home and the menu all
  agree on whether your AI is usable: no more "In use" beside "Set up Claude".
- **Sign-in (F11, F12).** A wrong pasted code now shows "That code didn't work"
  within a minute instead of waiting ten. The setup guide is a real link. The
  code box says when to use it. Pressing **Check and use** during a sign-in says
  "Finish signing in first."
- **Restarts and stopped tasks (F14–F16).** A tab left open while Plainhand
  restarts shows one message and reloads itself when Plainhand is back, instead
  of "session expired". A task cut off by closing Plainhand says "Stopped when
  Plainhand closed. Try again." (not "Task canceled") and no longer promises to
  continue from saved work, because a retry starts over.
- **Offline setup (F17).** "Set up Claude" with no internet fails in seconds and
  the message stays under the button, with a **Try again** button.
- **Address and port (F18).** Starting Plainhand when it is already running opens
  that copy. If another program has the address, Plainhand picks the next free
  one. Typing `localhost` redirects to the right address, and a wrong page shows
  a page, not raw text.
- **Get help (F19).** A **Get help** button in the top bar and menu opens plain
  fixes for the usual problems, a link to the GitHub issues page, and **Copy a
  problem report** (versions, the connected AI, the last 20 task outcomes and
  recent messages; no resume text, names, emails, phone numbers, job details,
  links or passwords).
- **Quieter install, plainer words (F20, F21).** The installers print a few lines
  (add `--verbose` for everything), with no npm update notice, progress bars or
  the word PATH. Screens drop CLI, connector, agent, MCP, PATH, port and
  workspace words where a person has to read them; "Workspace" is now
  "Settings" in the local menu.
- **Test fix.** `tests/test-cloud-oauth.mjs` "Allow form is protected against
  cross-site posts" failed about 1 run in 64 when the random token began with
  the same letter the test used to forge a bad one.

### Resume import and resume content, for people with nobody to ask

- **Scanned and photographed resumes no longer dead-end.** A PDF with no text,
  or a `.png` / `.jpg` picture of a resume, now offers **Read it with Claude**.
  Plainhand says what it will do (send the file to your own Claude, about a
  minute, a little of your plan), Claude copies the words out, and you check
  and fix the text before anything is saved. Nothing is read until you say yes.
  If Claude isn't your connected AI, the message says how to get a PDF from
  Google Docs instead.
- **Word files import.** `.docx` can be picked and is read on your computer.
  `.doc`, `.pages`, `.rtf`, `.odt` and `.heic` get a plain "save it as PDF or
  Word first" message that says how.
- **The import message says what really happened.** It lists which contact
  fields were filled and which you still need to type, and never says
  "contact details filled in" when the name, phone or location are still empty.
- **Non-US CVs and two-column PDFs are read properly.** International phone
  numbers (`+91 98765 43210`), addresses such as "Bengaluru, Karnataka, India",
  and a name under "Curriculum Vitae" are found. A two-column or sidebar PDF is
  read one column at a time, so Experience stays together and a right-aligned
  date sits on its job's line.
- **Personal details stay out of your master resume.** Date of birth, marital
  status, nationality, a photo box and a declaration are left out of the
  imported text, and the message names each one.
- **The resume format reader keeps every section.** It reads section names from
  every page (a long CV no longer stops at page one) and from both columns.
  If it can't find your work history, it says so and what to do, instead of
  "Read your format". A failed read clears the previous file's values.
- **A broken `pdftotext` no longer stops you.** On Windows, a Git for Windows
  `pdftotext` can exit with code 99. Plainhand now falls back to its built-in
  PDF reader whenever `pdftotext` fails, not only when it is missing.
- **Your own preferences aren't "missing from your sources".** "I can travel up
  to 25%" or "I like smaller companies" is no longer counted as a result the
  master resume must repeat.
- **Titles and dates survive.** When a CV lists two titles above one block of
  bullets, the master resume and every packet keep both titles and both date
  ranges. Role dates printed on the line above the title no longer get dropped
  from long CVs.
- **A new graduate's degree is never left out.** The completeness check knows
  more degree forms (`B.B.A.`, `B.Tech`, `MEng`...), no longer lists a section
  title such as "Activities and part-time work" as a missing line, restores a
  missing degree with its school and date, and blocks approval while it is
  missing. Dropped publications, patents and awards lines come back word for
  word.
- **The Apply screen speaks plainly.** Fields show their readable names ("Text-
  message consent", not `smsConsent`), and a question about where you would
  work is "About where you work", not "Personal or legal". Plainhand still
  never answers it for you.
- **Career gaps get asked about, kindly.** When your resume shows a gap of six
  months or more, the first interview turn asks about the newest one: what was
  noticed, that gaps are common, and that skipping is fine.

### Connecting Claude to the hosted website in three steps

- **One "Connect Claude" page.** Connections on the website is now three
  numbered steps: copy Plainhand's link from a large box, add it in Claude
  (Customize, Connectors, +, Add custom connector), then Connect and sign in.
  The steps use the words on Claude's own screens. There's no plan question and
  no provider menu; ChatGPT setup is still there, folded under "Using ChatGPT
  instead?".
- **It says "Connected" by itself.** The page changes the moment Claude first
  contacts Plainhand, with no refresh and no test message to send. It also shows
  when Claude has actually used Plainhand.
- **One "Open in Claude" button per AI step.** Evaluate, prepare, revise, master
  resume and profile summary now open Claude in a new tab with a short message
  already typed ("Use Plainhand to draft my master resume."), and copy it in case
  the box opens empty. Plainhand does the work through its tools, so nothing long
  is pasted.
- **The result shows up on its own.** The window waits, shows "Claude is working
  on it", then "Done" with a button to the result. Nothing is copied back.
- **Plain messages for each snag.** Free plan (one custom connector), Team or
  Enterprise owner approval (with a message to send them), phone limits, a
  connector that's added but switched off in the chat, "can't find Plainhand",
  and signing in again. They open by themselves after a wait with no word from
  Claude.
- **Claude gets clearer instructions.** The connection's instructions now map
  plain requests to the right task, tell Claude to find the role itself, to keep
  going without asking about tools or IDs, and to finish with what's ready, that
  nothing was sent, and where to approve it. Approvals and submissions still stay
  with you.

### Hosted backups you can switch on, and a restore that's proven

- **Backup and restore are tested end to end.** A new CI job starts Postgres 17
  and a local S3 store, loads fictional users, runs the real encrypted backup and
  a restore into a fresh database, and checks every table and every user's
  workspace is identical. It also checks that a backup is unreadable without the
  key, that a changed, cut-short or half-uploaded file is refused with a plain
  message and leaves the database empty, and that a failed backup never updates
  the "last good backup" record. This replaces the old one-table smoke test.
- **Two real bugs fixed along the way.** The backup and restore scripts did not
  reliably connect with a database URL (the old test only used a plain database
  name), and an interrupted backup could upload a cut-short file that looked
  normal. Each backup
  now writes a completion record (checksum, size, counts) and `latest.json`;
  restore refuses anything without a matching record.
- **Cloudflare R2, MinIO or any S3-compatible store.** Set
  `PLAINHAND_BACKUP_S3_ENDPOINT` and an access key instead of an AWS role. AWS
  role login still works, and the owner approval gate is unchanged.
- **Restore one person without touching anyone else.**
  `scripts/cloud/restore-user.mjs` shows what would change, then (with
  confirmation) puts back one candidate's workspace files in one transaction.
- **Read-only backup login.** `scripts/cloud/backup-role.sql` creates a login that
  can read only the `plainhand` schema; the backup refuses to run rather than save
  empty tables if the login can't see every table.
- **Backup health check.** `scripts/cloud/backup-status.sh` reports when the last
  good backup finished and fails if it is older than 30 hours.
- **The beta note has an off switch that is only ever manual.** Setting
  `PLAINHAND_BACKUPS_CONFIRMED=yes` on the server hides "The Plainhand website is
  in beta". Nothing else hides it; it stays while backups are off.
- **Owner runbook.** `docs/HOSTED-BACKUPS.md` lists every step, with the exact
  GitHub variable and secret names, what Supabase's own backups cover by plan, and
  the restore drill. Backups are still **off** in production until the owner
  does those steps.

### Saying what Plainhand does today

- **The website says it's a beta.** Home and Workspace on the hosted website
  now note that automatic cloud backups aren't turned on yet, and ask you to
  export your workspace every so often to keep your own copy.
- **Install wording is accurate.** The website no longer says no installer is
  released. It points to the one-line local install, which brings its own
  Node.js, and says packaged desktop installers (`.dmg`, `.exe`) aren't
  released yet.
- **The extension isn't presented as published.** The Apply tab on the website
  says the apply kit is how you apply there today, and that the Chrome/Edge
  extension is a developer preview you load unpacked, not yet in the Chrome Web
  Store.
- **Docs match v1.2.3.** The README puts the local install first and describes
  the website as a beta. Workday wording separates finding roles (works) from
  applying past sign-in (best effort, not yet checked on a live Workday site).
  LinkedIn and Indeed wording matches the user guide. The Android app is marked
  as build-from-source only, since no APK has been published. The verification
  matrix and the internal gap analysis are updated through 8 December 2026.

### Security hardening

- **Build tools use tar 8.** The npm `tar` package that Capacitor, electron-builder
  and node-gyp extract with is pinned to 8.1.5 through `overrides` in the root,
  `mobile/` and `desktop/` packages, and electron-builder's `minimatch` to 11.0.11.
  This clears 55 of the 56 open Dependabot alerts. All were in development
  tooling; nothing Plainhand runs or ships used the affected versions.
- **The extension takes orders only from its own popup.** The background worker
  refuses messages that don't come from an extension page, so a script running
  in a job page can't start a fill, a save or a "submitted" record.
- **Saving a job no longer renders the posting's HTML.** The extension reads a
  posting's description from an inert document, so images in it don't load and
  inline handlers don't run on the employer's page.
- **More private addresses are refused.** Board and careers-page reading also
  refuses 192.0.0.0/24, 198.18.0.0/15, the local-use NAT64 prefix, and
  well-known NAT64 addresses (`64:ff9b::/96`) that carry a private IPv4 address.
- **CI is tighter.** Third-party actions are pinned to commit SHAs. The
  installer check runs with a read-only token. The SBOM job gets write access
  only for itself and reads the release tag from an environment variable instead
  of putting it in the shell command. Android keystores are git-ignored.

## 1.2.3 (2026-12-07)

### Workday boards and clearing searched roles

- **Workday career sites can be followed.** Add a link like
  `https://fireflyspace.wd115.myworkdayjobs.com/en-US/Firefly` (with or without
  the `/en-US/` part, or a link to one of its jobs) and **Check sources** reads
  up to 100 open roles. Role keywords are searched on Workday itself, so they
  reach past the newest 100. Each role links to its posting. A role open in
  several places reads "Briggs TX and 1 other location" instead of "2 Locations".
- When a Workday board is busy, Plainhand waits and tries again a few times. It
  keeps the roles it already read and never tries to get past a browser check.
- **Clear searched roles** on Jobs → Your roles removes roles you haven't
  started. By default it clears roles found by checking sources or campaigns.
  You can also clear every untouched role, evaluated roles you didn't choose, or
  only the roles from one source. The dialog shows how many roles go and how many
  stay. Roles you chose, prepared a packet for, applied to, are tracking, or added
  notes or answers to are never cleared. A backup file is saved, the next check
  doesn't add the cleared roles back, and **Undo** works for 10 minutes. It works
  the same in the hosted app, and the cleared list moves with a workspace export
  or a move between this computer and the hosted app.
- An untouched role has a trash button on its row to remove just that one.

## 1.2.2 (2026-12-07)

### Company board links

- EU Lever boards (`jobs.eu.lever.co/<company>`) can be checked now. Before,
  every check failed with "Unsupported discovery endpoint."
- SmartRecruiters roles link to the posting
  (`jobs.smartrecruiters.com/<company>/<id>`). Before, every link pointed to a
  page that returned "not found".
- Workable roles open the posting and application page (`/<company>/j/<id>/`).
  Before, they opened a plain-text copy of the posting.
- "Follow a company board" accepts more of the links people copy: one job's
  page or apply page, `boards.eu.greenhouse.io`, Greenhouse embed and API links,
  `<company>.workable.com`, SmartRecruiters one-click links, and links that
  start with `http://` or have no `https://`. Plainhand saves the board itself,
  so the same board isn't added twice.
- A link to a board that doesn't exist now says "No public board was found at
  that link" instead of "Retry later", and Ashby boards aren't retried for it.
- If a board API redirects, Plainhand follows the redirect only when it goes to
  another supported board API on a public address. It checks every step.

### Follow a company's own careers page

- **Any company's careers page can be a job source.** Under Jobs, "Add a company
  board" now takes a company's own careers page, such as `company.com/careers`,
  as well as a Greenhouse, Lever, Ashby, Workable, SmartRecruiters or Recruitee
  board. Before, anything else was refused.
- When you check sources, Plainhand reads the page. If the page shows or links a
  supported board (Vercel, Linear, Notion and Figma do), it reads
  that board, so you get the full list. Otherwise it takes the postings listed on
  the page and leaves out menu, footer, filter and social links.
- On your computer, a page that builds its job list with scripts (Cloudflare,
  Tailscale) is opened once in Plainhand's guarded browser, read and closed.
  Nothing is clicked, typed or sent. The hosted app reads only the page itself and
  says so when that isn't enough.
- A page behind a bot check or a sign-in gets a plain explanation, and Plainhand
  never tries to get past either. LinkedIn, Indeed, Glassdoor and other job boards
  are still refused, with a note to use the company's own page.
- Only public HTTPS addresses are read. Every redirect is checked first, Plainhand
  connects only to the address it checked (so a name can't switch to a private
  address in between), and a slow or very large page is cut off instead of holding
  up the check.

### Profile & brain: say what's wrong, see your story, fill gaps where they show

- **Step 4 lets you correct Plainhand directly.** Under the summary, either choose
  "This reflects me" or write what's wrong ("I supported the audit, I didn't lead
  it") and choose "Rebuild with my changes". Your note is saved, listed under "Your
  notes to Plainhand", and applied every time the summary is rebuilt. You can remove
  a note.
- **Your current story, live.** Step 3 has a "Your current story" card with your step 1
  story and every story you've saved, not only the newest 12. Edit, delete or add one
  right there; the list updates straight away. Step 4 has the same view, folded under
  the summary.
- **Answer gaps where Plainhand names them.** Profile strength now has inputs beside
  each gap: fill a missing essential, add a story with a number, paste a job link (or
  pick a saved job) to evaluate when you have fewer than three evaluated roles, and,
  once you have three, describe real experience for the requirements your roles found
  no evidence for. Step 4's "Still to learn" has an answer box for each item, saved to
  your story before the summary is rebuilt.
- **A roomier chat box.** The message box has an Expand button (and can be dragged
  taller), and the profile interview has "Expand conversation" so a long chat isn't
  squeezed into a small window.

### Keeping a draft the fact check flagged

- When the factual review flags your master resume or an application packet, the draft
  and every flagged issue are kept and shown, instead of only an error. You can still
  add the real facts and try again.
- If you checked each flagged line yourself and it's true, tick the confirmation and
  choose "Override fact check & keep this draft". Plainhand records when you did it,
  what was flagged and your note, and the master resume or packet shows a "You overrode
  the automated fact check" note for as long as you use it. You still approve it
  yourself; the same flags no longer block that approval. A later draft that passes
  replaces the override.
- Nothing else changes: Plainhand still writes only from your sources, never hides a
  flag, never submits an application and never answers work authorization, sponsorship
  or demographic questions for you.

## 1.2.1 (2026-12-07)

### Small fixes from the 1.2.1 audit

- The master resume card no longer lists why you left a job ("I was laid off in
  June 2025 when Brightline cut about 30% of CS") as a missing result.
- A career break that is still going ("after June 2025", "since March 2024",
  "Dec 2025 onward") is dated "<start> to Present" instead of left out.
- The calendar file uses an interview's stated length (from the email, the
  agent, or the new "Length in minutes" field) and keeps one hour otherwise.
- `plainhand --version` and `-v` print the installed version and exit 0.
- Between jobs, a "Current company" field says so in the final check instead of
  "Plainhand has nothing in your profile for this."

### Fixes from the live Opus run (master resume, Apply tab)

- When the factual review's only finding is that one of Plainhand's own notes is
  wrong ("A suggestion is wrong: it says the certification heading uses September
  2025…"), the notes are dropped and the master resume or packet finishes. Before,
  naming the certification the note was about made it read as a resume fact, and
  the master failed after two full rounds. A finding about a resume, letter or
  answer line still redrafts.
- **Autofill tidies the Apply tab too.** After "Autofill to final review", the
  "ready to fill" review list collapses like it does after "Fill these reviewed
  answers", so the checkpoint is what you read.
- The cover-letter overlap note reads "one sentence restates", not "restate".
- **A packet's review gets its own redraft.** When a quick fix before review
  (a missing source reference, a dropped credential or experience line) used the
  one retry, a review that still found an unsupported sentence stopped the packet.
  It now gets one redraft, so 2 of 4 live Opus prepares that stopped would have
  finished.
- **Setting your work beside the posting's words is a note, not a stop.** "Presents
  her book as the posting's high-volume book" is a wording concern about sourced
  facts, like the other posting pairings. An invented fact still stops the packet.
### Lever fills and resume parsing from the first real-portal run (from #42)

- **Lever keeps the resume.** Lever reads a chosen resume to prefill its form;
  Plainhand blocks that read (nothing is sent) and no longer reports the resume
  as failed. A file control that renames itself after a file is chosen is the
  same question, so the fill goes on.
- **Lever's Current location is picked from its list.** Lever clears a typed
  location unless it is chosen from its suggestions; Plainhand now types the
  place and picks the suggestion that names it.
- **The job description is the description.** On Greenhouse pages that carry the
  application form under the posting, the saved description no longer includes
  the form's questions and EEO widgets.
- **Resume reading.** Project, Research, Volunteer and Leadership Experience stay
  their own sections; returning-internship dates separated by a semicolon read
  as one role; a role line whose dates sit at the right is not split off; a
  single-spaced PDF header keeps its first section heading.
- **Evaluation credit.** An Education or Certification row that is only a heading
  counts as present on the tailored resume.

### Tailored resumes keep the experience a posting asks for

- When a tailored resume drops a master role or line whose subject the posting
  asks for, Plainhand asks the writer to keep it, and if it is still missing the
  Packet tab names it as a note. Your own revisions are never overridden.

### Greenhouse links that redirect to the employer's site (re-audit 3)

- **One link can be prefilled and form-filled.** A Greenhouse board link such as
  `job-boards.greenhouse.io/stripe/jobs/…` that the employer redirects to its own
  careers page is no longer refused with "The application left the supported
  hiring portal." When the page carries the same `gh_jid` and embeds that
  posting's Greenhouse form, the session continues on the employer's site. A
  redirect to an unrelated site, another posting, or a page without the form
  still stops, now at once and naming the site.
- **Autofill says why it stopped.** A form that cannot be opened shows its reason
  on the Apply tab instead of a toast that fades, and Autofill stops starting new
  steps after 150 seconds (`PLAINHAND_AUTOFILL_BUDGET_MS`) with a message.
- **Employer links are prefilled too.** Company and role come from the ATS public
  API for an employer link with `gh_jid`, a Lever posting id or an `ashby_jid`.
- **The same posting under two links is one job.** Adding the employer link of a
  posting you saved from the board link (or the reverse) says which saved job it
  is. Two postings with different ids and the same title stay two jobs.
- **Edited titles verify.** A title like "Customer Success Manager (Chicago,
  company link)" or "Senior Customer Success Manager" is accepted; another role
  is still refused.
- **School and country now land.** A school answer loses its graduation year and
  degree and is found whether the list spells the campus "Wisconsin-Milwaukee" or
  "Wisconsin - Milwaukee", or the answer is "UWM". "United States" matches a list
  that says "US" (also USA, UK, UAE, The Netherlands and others), in lists you
  type into and in plain selects.
- **The Apply tab explains the fill.** After filling, the "ready to fill" review
  collapses and the checkpoint lists each planned answer that did not go in, with
  the reason in plain words, so "14 ready · 9 for you" becoming "12 filled · 11
  for you" is explained.

### Lines with no employer, packet notes and the interview (new-user audit 3)

- **No line prints under the wrong employer.** An Experience line the sources do
  not tie to a job used to print right after the last employer's bullets, in
  the master preview and in the resume PDF, so a reader credited it to that job.
  Such lines now print last, in their own "Selected highlights" group. The data
  is unchanged.
- **Lines the conversation places are placed.** When your answer names the
  employer, the question you answered was about it, or every date you gave falls
  inside one role, the line goes under that role with its citation. The factual
  review is told which lines were placed this way.
- **Career break.** It is a dated Experience entry in date order. With no dates
  it is left out of the document, and the notes say so. A "career break for
  family care and certification" line is no longer carried back in as a
  certification.
- **Master check, no false alarm.** A result you told in the interview is found
  in the master when the master states its numbers under the same employer, even
  when the wording differs. A number the master lacks is still flagged.
- **Packet notes match the packet.** Notes are read against the final packet. A
  "left out" or position claim the packet contradicts is dropped, as are reviewer
  self-corrections ("that advice is mistaken"), one of two notes about the same
  sentence, notes about a sentence no longer in the packet, and "your sources
  don't give your email or phone" when your profile has them. The prompts say the
  same.
- **The interview does not repeat a topic.** Repeats are matched by topic
  (period and subject), not by words, and the whole question is read, not only
  its last sentence. A repeated question gets one repair, then is dropped.
- **Below 4/5, the reason has an obvious home.** "Choose this role" puts the
  cursor in "Why pursue this role despite the fit score?" and the header has a
  button to it.
- **One setup count.** Home lists the same five profile steps as Profile and the
  side card ("Your profile: 5 of 5"); connecting an AI and adding a role are
  counted apart.

### Form filling and setup friction (new-user audit 2)

- **Greenhouse fills more.** School comes from the resume's education entry
  (only when it names one school), and "Country where you currently reside" is
  United States when the location is a US city and state. Where you may work,
  were born or are a citizen of stays yours.
- **Counts that agree.** Before filling, the review says "N ready to fill · M
  for you" instead of "0 filled" beside a Fill button. A second fill no longer
  stops with "The form changed" after an upload only relabelled the file
  control; a question that really appears still stops it.
- **Plain words on Ashby.** Radio buttons Plainhand cannot tell apart say
  "Choose one of these yourself; Plainhand can't tell the options apart."
  Long questions are cut at a word boundary with the full text on hover.
- **The interviewer stops repeating itself.** The interview keeps the questions
  you already answered, including ones outside the usual areas such as a period
  after your last job, and asks for a new question when it repeats one. Story
  depth counts only replies that describe an experience, not "No, nothing else".
- **One profile count.** The side card, Home and Profile read the same five
  steps. Saving or skipping the resume format opens the next step.
- **Add a job from a link.** Company and role are filled from Greenhouse, Lever
  and Ashby postings, and are optional when the link is enough.
- **Role sheet closes when you change page**, so Tab starts on the new page.
- **Connections in plain words**, with a "Next: build your profile" prompt once
  an AI is connected.

### Master resume parsing

- **A normal resume layout no longer blocks the master resume.** Role headings
  are read with the date range kept whole, so `Customer Success Manager | Mar
  2022 - Jun 2025` under `Brightline Payroll, Chicago, IL` gives the right
  employer, title and dates. Also read: `Org, Title, Month YYYY – Month YYYY`,
  three lines (`Org` / `Title` / dates), `Org — Title — dates`, `Title at Org
  (dates)`, two titles under one employer, Present or Current, en and em
  dashes, and "to". A line that cannot be read with confidence is skipped
  instead of becoming a heading the factual review rejects.
- **Credentials and degrees are no longer guessed from a word.** A chat
  sentence is a credential only when it names one ("Salesforce Certified
  Associate"), not when it says "certification" in passing. Lines under
  CERTIFICATIONS are certifications, "Associate" is a degree only in degree
  context, and a resume certification now reaches the master.
- **Fewer false alarms on the Profile completeness card.** The redacted contact
  line, honest-gap sentences ("I can't say…", "I've never managed…") and
  results written differently ("GRR 88→94" for "88% to 94%", FY23 for FY2023,
  or one line split into two bullets) are no longer listed as missing. A result
  with a number the master does not state is still reported.
- **The failed-master banner clears** once a newer master has been written.
- **An all-caps name imports in title case** ("DANA WHITFIELD" becomes "Dana
  Whitfield"; "McDonald", "O'Neil" and hyphenated names keep their capitals).
  A name typed in mixed case is left as typed.

### Easier first setup

- **No Node.js needed beforehand.** When a computer has no Node.js 22 or
  newer, `install.sh` and `install.ps1` download the official build into
  `~/.plainhand/node`, check it against pinned checksums, and the `plainhand`
  launcher uses it. CI installs on Linux and Windows machines with no Node.
- **Connections asks one question first.** "Which AI do you have?" shows only
  that AI's steps instead of four provider cards. **None of these yet**
  explains what to get and what each one needs. Codex is offered as another
  way to connect ChatGPT, not as a second ChatGPT card. An AI already signed in
  on the computer is suggested.
- **Claude sign-in finishes even when Claude shows a code.** The code can be
  pasted into Plainhand, a stuck sign-in can be canceled, and a failed one
  says so on the card.
- Plain wording: "This AI is not signed in" instead of a reference to a
  terminal command, and "Your AI" instead of "Bring your own agent".

### Other fixes

- **PDFs read without Poppler.** Resume import, the ATS text check and format
  derivation use `pdftotext` when it is installed and fall back to the built-in
  pdfjs reader when it is not, so Mac and Windows users no longer need to install
  anything. The "install Poppler" hint appears only if the built-in reader cannot run.

### Application packets that stop less and say more

- **Fewer false factual-review failures.** A number the posting states about the
  job ("at least 50% of each month in the office") and a ratio such as "1:many"
  are no longer read as results the candidate claims. Two titles at one employer
  written above one block of bullets are one valid place for those bullets. Only
  an unsupported candidate fact stops a packet; a wording concern about a sourced
  sentence (a single client that reads as several, a letter line that pairs the
  candidate's work with a posting duty) becomes a note on the Packet tab. When a
  packet still stops, the message and the Packet tab name the sentence and the
  two ways forward: add the fact under "Your answers or corrections", or prepare
  again.
- **Answers for one role stay with that role.** Saving "Your answers or
  corrections" on a role no longer changes the profile fingerprint, so other roles
  keep their evaluations, packets and approvals, and the text no longer reaches
  other roles' prompts or notes. The role itself needs a new packet, not a new
  evaluation. Text saved before this release stays in the shared interview.
- **Packet notes match the packet.** A note that says something was added is
  checked against the final resume and letter; "Left out" notes name the whole
  item; reviewer and drafting chatter ("fixed from the last review", "scope
  check") is not shown.
- **"Use suggested wording" works.** It rewrites that sentence in the packet,
  rebuilds the documents, clears the approval so the new text is read again,
  records the choice and says so. A rewrite that states a number the sources do
  not give is refused.
- **The career-break line is placed the same way every time**: a dated entry
  under Experience, or left off the resume with a note when it has no dates.
- **Email proposals keep the time.** An interview invitation that says
  "2:00pm CT" is saved with 14:00 and its time zone, so the calendar entry is
  timed. Emails the rules already read confidently no longer queue a provider task.

## 1.2.0 (2026-12-04)

Release notes: [v1.2.0](https://github.com/akhan157/Plainhand/releases/tag/v1.2.0).

### Updates you hear about, on every surface

- **The local app announces a new release.** On start it checks the release
  feed and shows the update command (`npm run update` for a git checkout,
  `plainhand update` for an installed copy). **Later** hides that version for
  the tab session. **Workspace → Local app updates** checks by hand.
- **Agent sessions check Plainhand releases.** `OPERATING_GUIDE.md` runs
  `node lib/plainhand-update.mjs check --json` at session start, so Claude Code,
  Codex, Gemini and OpenCode offer the update once and run it only on a yes. The
  upstream career-ops check still runs and stays quiet on this fork.
- **Hosted web app and PWA.** **Workspace → Web app updates** checks for a new
  deployment; each open tab reloads only when you choose **Reload**.
- **Desktop.** **Help → Check for updates** now confirms when you are current.

### Android app (not published in this release)

- A Capacitor Android shell around the hosted app with in-app form filling:
  Plainhand fills the approved answers and resume in the app's browser, leaves
  sensitive questions, and never taps Submit. Android Share opens **Add a
  job**. A signed APK release workflow and an in-app update check that opens the
  GitHub release are included; no APK is published yet.

### Mobile welcome

- Signed-out phones get a one-screen welcome with sign-in visible at once and a
  link to the full product tour; signed-in users go straight to their
  workspace.

### Form filling on live employer sites

- Greenhouse locale and location lookups, Greenhouse presigned S3 and Ashby
  resume uploads, Lever custom questions, Ashby question titles and dropdowns,
  radio-group extraction, and exact readback plus confirmed attachments before
  a form is marked ready.
- Ethnicity, right to work, visa, work permit, country of birth and nationality
  are sensitive; reference, referral and emergency-contact sections never get
  the candidate's identity.

### Privacy, grounding and reliability

- Private profile fields and excluded fields are enforced in every outbound
  payload; MCP writes cannot record an unconfirmed submission.
- Resume headings bind to one source record; posting words and relative dates
  cannot be grafted into work history; humanized rewrites keep units, currency
  and negation.
- Provider deadlines, stream decoding and 429/401 classification are hardened.
### Mobile browser polish & installable PWA (iPhone & Android)

- **Installable Progressive Web App (PWA) for iPhone and Android.** Added web
  app manifests (`plainhand/web/manifest.webmanifest` and
  `dashboard-web/manifest.webmanifest`), raster `192×192` / `512×512` `any` and
  `maskable` icons, opaque `180×180` `apple-touch-icon.png`, Home Screen
  shortcuts (`Home`, `Add a job`, `Applications`, `Profile`), and Android Web
  Share Target support (share a job link from Chrome, LinkedIn, or Indeed to
  pre-fill **Add a job**). Native iPhone (`.ipa`) packaging is intentionally
  deferred for later.
- **Privacy-first service worker and offline screen.** Added `/sw.js` and
  `/offline.html` for both the main app and the optional Vercel remote
  dashboard. Only public static UI shell assets are cached; `/api/*`,
  `/auth/*`, `/oauth/*`, `/account/*`, `/signin`, `/mcp`, `/dashboard-data.json`,
  `/reports/*`, `/output/*`, and authenticated HTML are never cached.
- **Mobile navigation and touch ergonomics.** Added a thumb-reachable bottom
  tab bar (`Home`, `Jobs`, `Apps`, `Profile`, `More`) with live due/selected
  and running-task badges on phones (`≤ 719px`), safe-area insets
  (`viewport-fit=cover` + `env(safe-area-inset-*)`), `100dvh` sheets/dialogs,
  44px+ mobile touch targets, 16px mobile inputs to prevent iOS Safari
  auto-zoom, a **Use on your phone (iPhone & Android)** card in Workspace (with
  one-tap Android install and a 3-step iPhone Safari guide), and upgraded
  mobile `/signin` and public pages.
- **Accessibility and mobile layout fixes.** Improved dark-mode primary button
  contrast (`#277847` on `#ffffff`, 5.44:1 WCAG 2.1 AA) and fixed horizontal
  overflow on the hosted Workspace `Upload a workspace export` file input on
  phone viewports. See [docs/MOBILE.md](https://github.com/akhan157/Plainhand/blob/v1.4.5/docs/MOBILE.md).

### Fewer false review blocks, and earlier work gets its employer

- **Job titles are not degrees.** "Senior Research Associate" or "Scrum Master" no
  longer reads as an associate's or master's degree, so a role's dates no longer
  produce a false "your sources disagree about your degree" question. "Associate in
  Arts", "Master in Public Health" and dotted forms such as "M.S." still count.
- **Credential notes match the credential's name.** A tailored resume keeps a
  credential when it shows the written-out name, or one of its acronyms in a
  credentials entry. A split CFA line no longer gets a false "Left out" note,
  "Google Sheets" in Skills no longer passes for the Google Data Analytics
  Certificate, and "AWS" as a skill no longer passes for an AWS certification.
  When a needed credential is missing, notes claiming it was kept are dropped.
- **The interview asks where earlier results happened.** Stated results that no
  known role can hold keep the roles area open, so the candidate is asked for the
  employer, title and dates instead of the master inventing a section for them.
- **The master keeps every stated role and credential.** On its last drafting
  pass, a role heading or a stated credential the draft left out is added from the
  candidate's exact words before the factual review, and recorded as a repair.
- **Conventional section order.** Contact and summary come first, then
  Experience, then the rest, unless the candidate's saved format sets an order.
  Lines filed under an "Accomplishments" section move under the only role.
- **Register phrases.** The voice target lists the phrases the candidate's own
  samples use in their register, with one combined rate capped at one phrase
  per sentence.

### The interview keeps its order, and applications spend fewer calls

- **The interview asks the first open area.** The engine reads the last question
  in an interview reply and checks it against the first uncovered profile area
  (`plainhand/profile-coverage.mjs`). A later-area or off-area question gets one
  repair naming the area to ask; a miss the repair does not fix is accepted and
  recorded on the turn instead of looping. A writing-sample request waits until
  every area is covered and is asked at most once per conversation.
- **A stated credential is never silently dropped from the master.** When the
  master draft leaves out a role, credential, degree or numbered result the
  candidate's own sources state, those items join the candidate's resume lines in
  the existing one-retry channel (`missingFromResume`), so the redraft adds them.
- **Fewer calls per application.** A review issue that clearly targets a
  suggestion or note drops the note instead of a full draft+humanize+review
  cycle; any issue naming a resume, letter or answer fact still redrafts. Each
  job records `callLog: [{purpose, attempt}]` and the packet carries it, so a
  live run shows which purpose caused a second attempt.

### The candidate's writing samples set the register

- **Formal samples stay formal.** The candidate's writing samples are measured
  deterministically (`plainhand/voice-target.mjs`) into a sentence-length,
  contraction and register target, passed to the drafting and humanizer calls
  as `INPUT.voiceTarget`. Plainness rules still remove AI tells and stock
  phrases, but they no longer force short sentences or an informal register on a
  candidate who writes formally. A humanized rewrite that moves the cover letter
  farther from the samples keeps the draft's letter and records the drift in the
  humanizer report.

### Updates keep the candidate's setup

- **One command to update.** `plainhand update` finds the newest release,
  installs its dependencies, migrates the workspace and asks for a restart.
  Installed copies go through the same installer, so the workspace folder is
  never copied or replaced. `plainhand rollback` restores the pre-update state
  from `data/plainhand/backups/` and switches the code back; `plainhand status`
  shows versions and pending migrations, and `plainhand --check` prints the
  workspace state version. See [docs/UPDATING.md](https://github.com/akhan157/Plainhand/blob/v1.4.5/docs/UPDATING.md).
- **The workspace state is versioned and migrates itself.** `state.version` is
  now read by an ordered migration chain (`plainhand/migrations.mjs`) with an
  `up` and a `down` per step. It runs at start, copies the exact previous state
  file to a dated backup first, writes atomically, journals what ran, and
  refuses a corrupt or newer-than-the-code state instead of rewriting it.
- **Updating from 1.1.2 keeps every approval that is still valid.** A master
  resume approved under the previous release stays approved: its approval
  covers the wording, and only the list of profile fields shared with the AI
  changed. A packet approved under 1.1.2 is marked "Review again" with the
  reason, and the old approval is kept as evidence, because 1.1.2 sent the
  candidate's email and phone to the provider and current releases do not.
- **Reusable answers saved before provenance existed keep working.** Entries
  without `sourceKind`/`verifiedAt` get both when the bank is read — derived
  from the evidence they already hold and the review date they were saved with.
  `data/answer-bank.yml` is not rewritten.
- **A release workflow and gate.** `docs/internal/RELEASE.md` is the release
  procedure, and `scripts/release-check.mjs` refuses a dirty tree, a
  VERSION/tag mismatch or missing release notes, then runs the fast suite, the
  browser UI gate, the controlled evaluation and the simulation benchmark.
- **Proven end to end.** `scripts/update-proof.mjs` clones a populated 1.1.2
  install, updates it to the next release with the documented commands, checks
  every record and setting through the API and on disk, checks the provider
  credential directories were untouched, runs the one-command update, and rolls
  back across the migration byte for byte. The result is
  `docs/internal/lanes/u15-updates/RESULT.md`.

### Packet quality (cover letter, education headings, duplicates)

- **The cover letter tells the story behind the resume.** With an approved
  master resume, its base letter is a voice and tone reference only. Each letter
  is written fresh around the posting's top two or three requirements, with the
  situation, how and why it mattered from the candidate's own sources. A
  deterministic check flags letter sentences that repeat a long run of a resume
  line; the one existing retry names them, and a remaining overlap is recorded in
  suggestions, never treated as a factual error.
- **Education and credential headings can stand alone.** An Education,
  Certifications or Licenses entry whose heading carries the school or issuer,
  the credential and the dates has empty text and renders without a bullet. The
  evidence gate and heading check still apply; Experience still requires a line.
- **One accomplishment appears once.** A resume line whose normalized text
  repeats or sits inside an earlier line under the same heading is dropped before
  humanize, review and calibration.
- **The letter invents no motivation, and suggestions stay true.** The cover
  letter connects to the role only from motivation the candidate stated in their
  target roles, stories, constraints, role answers or candidate line. With no
  stated motivation, it connects the posting's own stated work to the
  candidate's evidenced work and never claims a feeling, want, interest or
  reason; what it says about the employer comes from the posting text. A
  suggestion that says an item was included when neither the resume nor the
  letter contains it becomes a "Left out:" note before the independent review.
  The base cover letter follows the same motivation rule for the candidate's
  target roles, and `scripts/voice-contrast.mjs` now gives its synthetic
  evaluated job the report that prepare updates.
### Quota efficiency

- **Less provider overhead per call.** Codex CLI and Claude Code now run with
  their own coding-agent prompt, tool definitions, skill catalog and environment
  context removed, and with Plainhand's one-paragraph output contract as the
  system text. The candidate prompt is unchanged. On a 16k-character prompt the
  Codex request fell from 61,035 to 18,190 bytes and the Claude request from
  23,543 to 18,231; the per-call estimate is 10.7k–17.3k fewer input tokens.
  Re-evaluating an unchanged job reuses the stored, validated evaluation instead
  of calling the model again. `scripts/cost-breakdown.mjs` reports calls by
  purpose for evidence runs. An opt-in setting (`settings.foldHumanize`, default
  off) applies the humanizer rules inside the drafting call and skips the
  separate rewrite, saving one call per master and application; the independent
  factual review is never folded.

### Tracking workflow (board, people, deadlines, exports)

- **A board for the whole search.** Applications has a Table / Board switch.
  The board has one column per canonical tracker status, a count on each, and
  the number of roles per stage in the card heading. Drag a card to another
  stage to change it, or use the stage menu on the card. Dropping into Applied
  only opens the same confirmation dialog as the table; nothing is recorded as
  submitted until you say you submitted it. The board uses the statuses in
  `templates/states.yml`, so the tracker contract is unchanged. Rows that exist
  only in an existing `applications.md` appear in a read-only section under the
  columns, filtered by the same search box; they never become cards.
- **People in one place.** A People card lists every contact recorded on any
  application, grouped by company, with their role and email, newest first, each
  linked to its role. Contacts are still added and removed on the application's
  Record tab; this is a read-only roll-up, so there is one owner for the data.
- **Deadlines in your own calendar.** **Deadlines to calendar** downloads a
  standard `.ics` file (RFC 5545) with each application's next action as an
  all-day event and each scheduled interview round. An interview with an
  optional time is a one-hour timed event, written in UTC from your profile time
  zone; without a time it stays all-day. Completed rounds and closed
  applications are left out. Import it into Google Calendar, Apple Calendar or
  anything else; re-import after changes.
- **Your table in a spreadsheet.** **Export CSV** downloads the same table the
  page shows, UTF-8 with a byte-order mark for Excel, including rows that came
  from an existing career-ops `applications.md`. Both downloads use the session
  token in a request header, and are hidden in the sample workspace. Hosted
  accounts get the same downloads from their own signed-in workspace.
  Implementation: `plainhand/exports.mjs`, two read-only routes, and the
  Applications page; tests are `tests/test-exports.mjs` plus the browser
  workflow check.
- **A submission keeps its packet.** Confirming a submission freezes the exact
  packet hashes that were sent. Follow-up queue items cite that version, so a
  later packet revision cannot rewrite what the follow-up refers to.
- **Tracker rows move with a workspace.** A workspace export now includes
  `data/applications.md`, and import restores it before syncing app jobs, so
  rows that exist only in the tracker are not lost on a new computer.

### Hosted Plainhand (cloud server, connector, extension)

- **Apply by hand anywhere.** A job from any site can be evaluated and
  prepared. Where Plainhand can't fill the form (a LinkedIn or Indeed posting
  without the employer's link, a form it can't open or fill, or the hosted
  website),
  the Apply tab shows a kit: the application link, your approved PDFs and each
  answer with a copy button. You apply and confirm; tracking carries on.
- **Master resume.** The standard resume becomes a master resume: every role,
  result, credential and skill your sources support, with no length limit.
  Each application picks the lines that fit the job and leads with the most
  relevant. Plainhand checks the master against your own resume, lists any
  lines it missed, and redrafts once to add them. An older standard resume is
  marked out of date until you write the master once. Approval covers the
  headline, each line and the role headings each application receives; the
  profile shows those headings, and editing an approved one asks for approval
  again. A master with no headings keeps an approval it already had.
- **Claims checked where they sit.** Every number in a packet is checked
  against your evidence in the clause where it appears. A posting's own figures
  can be restated about the employer or the role; a number about your work
  still needs your evidence, even when the sentence also mentions the employer.
  Postings are read through the same sanitized copy the agent sees, so text
  addressed to AI tools cannot excuse a claim.
- **End-to-end evaluation harness.** `npm run benchmark:eval` runs fictional
  candidates through profile building, resume preparation, portal filling and a
  candidate-confirmed submission to an owned loopback sandbox, then scores fact
  coverage, fabricated claims, field accuracy, sensitive-field leaks, correct
  stops and submission acceptance against ground truth. `--provider` opts into a
  real CLI; the controlled run is 28/30 on 10 November 2026 (two expected
  lower-bound profile controls). See
  [the harness](https://github.com/akhan157/Plainhand/blob/v1.4.5/docs/internal/EVALUATION-HARNESS.md).
- **Skill gaps and a learning plan.** Insights shows which gaps keep coming up
  across your evaluated roles, ranked towards roles you chose or applied to.
  Pick up to ten and build a plan: what to learn in the postings' words, one
  small project, a time estimate, search terms (no links), and adjacent
  experience quoted from your own sources. The plan never changes your profile
  or says you have the skill; you add finished work as a story yourself.
- **Status proposals from an email.** Paste an email on Applications, or have
  your own agent send it with `plainhand_inbox_add`. Plainhand matches it to
  one tracked application by rule and never guesses. It proposes a status
  change, an interview round or a next action, each quoting the email; an
  offer is proposed as Offer at most. Nothing changes until you press Apply,
  which only you can do. Email text is cleaned like a posting before any
  provider sees it, and links are shown but never followed.
- **Interview prep.** For a scheduled round, Plainhand builds a prep pack from
  the cleaned posting, the packet the interviewer read and your own stories:
  the claims to be ready to back up, likely questions with sample answers
  (humanized, each citing exact source quotes), honest bridges for evaluation
  gaps, questions to ask, and things to look up yourself. No links and no
  invented company facts. Practice an answer to see which claims your sources
  don't support. Out-of-date packs are flagged, and the briefing nudges when a
  round is within three days.
- **Resume PDF check.** After the tailored resume is rendered, Plainhand
  extracts the PDF's text layer (Poppler `pdftotext`) and checks it the way an
  applicant tracking system reads it: contact details as literal text, no
  garbled glyphs, sane reading order. Posting keywords (from the cleaned
  posting) are sorted into covered, supported-but-missing and gaps; a keyword
  you can't support is never suggested. Shown on the Packet tab; contact or
  garbling problems join the pre-submit list. Without `pdftotext` it records
  an install hint and never blocks preparing.
- **Posting check before the AI reads a job.** A deterministic gate
  (`plainhand/posting-integrity.mjs`) strips invisible characters (zero-width,
  text-direction controls, Unicode tag characters, decoding any message hidden
  in them), withholds sentences addressed to AI tools from every provider call,
  and has the browser verifier leave out text hidden on the live page
  (transparent, tiny, same colour as the background, off-screen) along with
  the links inside it. The verdict opens report section G and shows in the job
  panel. The saved posting is never rewritten.
- **The hosted cloud server.** One stateless Node handler for Vercel
  (`plainhand/cloud/app.mjs`): Supabase sign-in (Google and email links),
  30-day httpOnly session cookies, per-candidate Postgres workspaces behind the
  session, per-user/IP/sign-in rate limits, a Get-help endpoint, the daily
  cron, and full account deletion.
- **The OAuth 2.1 server for connectors and the extension** with S256 PKCE,
  one-hour access tokens, rotating refresh tokens with reuse detection, client
  id metadata documents plus dynamic registration, and RFC 9207 `iss`.
- **The deferred-agent step protocol.** ChatGPT or Claude does the model work
  through the connector: each model call becomes a validated step, replayed
  statelessly with digest matching, cached posting checks, three tries for a
  rejected answer, and a two-hour expiry.
- **Sign in with ChatGPT as a built-in local provider** — OpenAI's open-source
  token path, nothing to install: local OAuth callback listener, ID-token
  verification against OpenAI's JWKS, encrypted tokens, revoke on sign-out,
  and the Responses API agent behind it.
- **The browser extension (Manifest V3).** Save this job, Fill this page
  (approved packet only, sensitive fields always yours, every click screened by
  the shared submit guard, never submits), and I submitted this. Optional host
  permissions requested on first use for the known application hosts. On a job
  board the extension matches a page by its posting id, never by a shared list
  or search address; a page with no id, conflicting ids, or two saved roles
  matching it returns no match instead of filling the wrong application.
- **CI** gains a `cloud` job running the Postgres-backed suites
  (`test:cloud`) and the real-Chromium extension suite (`test:extension`).

## 1.1.2 (2026-11-06)

- **Embedded application forms open reliably.** On careers.airbnb.com the
  Greenhouse form shows its Submit button before its fields. Plainhand took
  that for a review step and opened the application with no fields. It now
  waits for the form to load.
- **README.** Status badges for tests and the Windows/macOS installers, and a
  Job sites section that says what Plainhand does on each kind of site.
- **Verification.** The matrix records the 1.1.1 and 1.1.2 checks: live Claude
  and ChatGPT runs, Windows and macOS installers, Postgres storage and
  read-only checks on live employer postings.

## 1.1.1 (2026-11-05)

- **Lever forms no longer stall on a captcha that isn't there.** Lever loads
  hidden hCaptcha frames on every application page. Plainhand counted them as
  a verification, so autofill stopped on every Lever job. Only a captcha you
  can actually see now counts.
- **Cleaner field names on Lever.** The resume field's name no longer picks up
  Lever's hidden "Analyzing resume..." and "Couldn't auto-read resume." text.
- **Workday hands off at sign-in.** After clicking Apply, Plainhand now waits
  for Workday's next page to load. It tells you to sign in or create an
  account instead of stopping with "No supported navigation remains."
- **Installers are checked on Windows and macOS.** A new workflow runs the
  one-line installers on real Windows and macOS machines, then starts the app
  and loads the page.

## 1.1.0 (2026-11-04)

- **One-command install.** The shell installer (`curl ... install.sh | sh`) and
  the Windows PowerShell installer (`irm ... install.ps1 | iex`) download the
  app, install dependencies and Chromium, create a `plainhand` launcher, and
  start it. The workspace defaults to `~/.plainhand/workspace`;
  `--data-root`, `--port` and `--check` are available.

- **Repository layout cleanup.** Core modules moved to `lib/`, tests to
  `tests/`, benchmarks to `benchmarks/`, dashboard Node tools to
  `dashboard/node/`, and Windows launchers to `scripts/windows/`. The root
  listing dropped from 193 files to 30; imports, npm scripts, CI, docs and the
  agent mode files point at the new paths.
- **Remote view through your own Vercel account.** Workspace → Remote view
  connects the Vercel CLI, publishes a password-protected read-only dashboard,
  verifies the deployed gate (including projects with Vercel Authentication,
  through `vercel curl`), and can republish while Plainhand runs. The
  interactive app and submissions stay local; the snapshot contains the
  tracker, reports and `output/` files. Verified against a real Vercel project
  on 4 November 2026.
- **AI setup without the terminal.** Connections can download the Claude or
  ChatGPT connector into Plainhand's own folder and open the provider's browser
  sign-in from the app. Existing global or local CLIs are reused. Google
  Antigravity still uses its official app. Setup no longer tells people to run
  npm install or a CLI command.
- **Cross-platform dashboard publishing.** `npm run dashboard:publish` and
  `dashboard:watch` now use the same Node publisher on Linux, macOS and
  Windows; the PowerShell-only script was removed. `npx vercel` is used when
  the CLI is not installed.
- **Benchmark status.** `npm run benchmark:status` lists each benchmark, its
  local evidence and whether it needs a live provider. The invariant benchmark
  fixture now gives its unrelated role the evaluation the selection action
  requires.
- Fixed the Insights band table overflowing its card by 4 px at 1440 px.
- Fixed the static dashboard build without the optional `fonts/` folder and
  with a separate `--data-root` workspace.
- Restored the missing fictional sample CV used by `npm run demo:sample`.

## Plainhand 1.0.0 (2026-10-27)

First release of Plainhand, the browser app built on career-ops.

- **Your profile by conversation:** stories saved in your words, writing
  samples for voice, a reviewed summary of you, profile strength.
- **Standard application:** one resume and cover letter you approve, tailored
  per role, revised by request ("make it shorter").
- **Accuracy at your line:** every claim traced to evidence and fact-checked;
  graded undersold / balanced / stretched / unsupported; learns your line from
  your choices, starting at the market norm; titles, employers, dates and
  degrees always exact; generic phrasing flagged.
- **Applying:** forms filled on employer sites (checked live on Greenhouse,
  Lever and Ashby), resume and cover letter uploaded, a pre-submit list of
  what's filled and what needs you; LinkedIn and Indeed roles applied through
  the employer's link; review and apply queues; you always submit.
- **After applying:** application record, grounded follow-ups, outcome
  insights, discovery campaigns.
- **Conversation-first assistant** on your own Claude, ChatGPT or Antigravity
  account, with confirmations for every change, and a local MCP server.
- **Your format, no AI writing:** resumes and cover letters rendered in the
  layout read from your own resume PDF; every draft goes through a humanizer
  pass (blader/humanizer) that keeps facts and numbers.
- **Guided setup:** numbered steps on Home, Profile and Connections, and a
  light and dark theme.
- **Opt-in autonomy:** prepare strong matches on its own within a daily limit.

The history below is career-ops, the upstream project Plainhand builds on.

## [1.9.0](https://github.com/santifer/career-ops/compare/career-ops-v1.8.0...career-ops-v1.9.0) (2026-06-09)


### Features

* add npx career-ops scaffolder for one-command install ([#856](https://github.com/santifer/career-ops/issues/856)) ([ce4fa58](https://github.com/santifer/career-ops/commit/ce4fa5825c74c50506e5cdb5018d79840e2e2fe5)), closes [#855](https://github.com/santifer/career-ops/issues/855)
* add structured machine summaries to evaluations ([#444](https://github.com/santifer/career-ops/issues/444)) ([19a1820](https://github.com/santifer/career-ops/commit/19a1820f99e05db68508a2b769379384636a9e83))
* add Ukrainian language and market support ([#323](https://github.com/santifer/career-ops/issues/323)) ([06d70d3](https://github.com/santifer/career-ops/commit/06d70d30b26754228e7560e6477f94e8d5360874))
* **batch:** add --model flag to batch-runner.sh ([#504](https://github.com/santifer/career-ops/issues/504)) ([44def35](https://github.com/santifer/career-ops/commit/44def35c23c43e91d9633951d90f4ff50773c931))
* **dashboard:** /-key live search across pipeline rows ([#526](https://github.com/santifer/career-ops/issues/526)) ([433f34f](https://github.com/santifer/career-ops/commit/433f34f20aec61c68fda5dd9274a06919d0d7fc2))
* **i18n:** add Turkish (TR) language modes ([#341](https://github.com/santifer/career-ops/issues/341)) ([e87eb57](https://github.com/santifer/career-ops/commit/e87eb576df3aa394a7e28acd9f04a805ca0ca696))
* **interview-prep:** split prep by interviewer audience ([#489](https://github.com/santifer/career-ops/issues/489)) ([d86b86c](https://github.com/santifer/career-ops/commit/d86b86c93ada6cd8d74213357a1566f17dccd280))
* make PDF auto-generation configurable via auto_pdf_score_threshold ([#715](https://github.com/santifer/career-ops/issues/715)) ([fdbf4e1](https://github.com/santifer/career-ops/commit/fdbf4e13ef6143294b22cc42fb3e03294905880c))
* **scan:** add --verify flag to drop expired postings before pipeline append ([#487](https://github.com/santifer/career-ops/issues/487)) ([82f0c2e](https://github.com/santifer/career-ops/commit/82f0c2ef9ee2155cf70300c2f64e15eeaf40a69e))
* **scan:** add local-parser provider and agent skip rules ([#595](https://github.com/santifer/career-ops/issues/595)) ([b3ef0ae](https://github.com/santifer/career-ops/commit/b3ef0ae3d7ca9ebffc1d8a524408c5dfa42e3446))
* **scan:** add optional always_allow tier to location_filter ([#652](https://github.com/santifer/career-ops/issues/652)) ([d152da3](https://github.com/santifer/career-ops/commit/d152da36e7625c229d15f6f2ef92ab43d4398cc8)), closes [#650](https://github.com/santifer/career-ops/issues/650)
* **scan:** add Workable, SmartRecruiters, Recruitee ATS parsers ([#653](https://github.com/santifer/career-ops/issues/653)) ([ea7b2a6](https://github.com/santifer/career-ops/commit/ea7b2a673eab73e258f33f64fcb0844df0b36d9d)), closes [#651](https://github.com/santifer/career-ops/issues/651)


### Bug Fixes

* **batch:** wait and retry batch workers on rate limits ([#816](https://github.com/santifer/career-ops/issues/816)) ([f498ccf](https://github.com/santifer/career-ops/commit/f498ccf5e1027032de8402715e1483d780a7ad84)), closes [#505](https://github.com/santifer/career-ops/issues/505)
* **dashboard:** width-aware Markdown rendering with table wrapping in viewer ([#513](https://github.com/santifer/career-ops/issues/513)) ([dc3a247](https://github.com/santifer/career-ops/commit/dc3a247733d9fb7eb7159836bed743a587231192))
* **gemini:** auto-merge Gemini evals into the tracker instead of a manual-edit reminder ([#820](https://github.com/santifer/career-ops/issues/820)) ([6efac1a](https://github.com/santifer/career-ops/commit/6efac1a27b64e546a9a3ef31b25478cce571a365))
* make tracker report links relative to the tracker file ([#760](https://github.com/santifer/career-ops/issues/760)) ([#761](https://github.com/santifer/career-ops/issues/761)) ([c0d42cd](https://github.com/santifer/career-ops/commit/c0d42cda026d902dfc226364e018a8fd5c8d94b3))
* **pdf:** don't spell out ambiguous ¥ currency symbol ([4c415a9](https://github.com/santifer/career-ops/commit/4c415a9128c2ecaf2150e6e484324bc53a524dc6))
* **pdf:** normalize arrows, middots, and currency symbols for ATS extraction ([#731](https://github.com/santifer/career-ops/issues/731)) ([f164eba](https://github.com/santifer/career-ops/commit/f164ebadbb1430af8bdc541e1af70af52d05c81e)), closes [#730](https://github.com/santifer/career-ops/issues/730)
* register the career-ops skill in Claude Code via user_invocable key ([#801](https://github.com/santifer/career-ops/issues/801)) ([3ddb00c](https://github.com/santifer/career-ops/commit/3ddb00ce14cd7dd7af42410e4f3f3a1311ef787d)), closes [#763](https://github.com/santifer/career-ops/issues/763)
* **release:** sync VERSION file to 1.8.0 ([541917f](https://github.com/santifer/career-ops/commit/541917f627f3f328e5411a54685f5e8706761499))
* **scaffolder:** don't pre-create user config so agent onboarding triggers ([#858](https://github.com/santifer/career-ops/issues/858)) ([cd827be](https://github.com/santifer/career-ops/commit/cd827bed557b96ab2dba7a0496c73827ba51277a)), closes [#855](https://github.com/santifer/career-ops/issues/855)
* **scan:** bootstrap providers/ on update + harden greenhouse detect() ([#696](https://github.com/santifer/career-ops/issues/696)) ([4b12081](https://github.com/santifer/career-ops/commit/4b120817fc1a07d4664ff764bf2a1c51e443b524))
* **scan:** raise Ashby provider timeout + add backoff retry ([#755](https://github.com/santifer/career-ops/issues/755)) ([1aa6c63](https://github.com/santifer/career-ops/commit/1aa6c63a34b448414826d0c7a7cfa161583c256f))
* **scan:** surface websearch-handoff companies in the run summary ([#814](https://github.com/santifer/career-ops/issues/814)) ([137c7b3](https://github.com/santifer/career-ops/commit/137c7b3f3149f2aac9a2c7c1e9120c90d073d79b)), closes [#747](https://github.com/santifer/career-ops/issues/747)
* scope npm package as @santifer/career-ops ([#857](https://github.com/santifer/career-ops/issues/857)) ([87ef561](https://github.com/santifer/career-ops/commit/87ef561b63ca7221ed0476326a96c41421f01103))
* **update-system:** add tracker-links.mjs to SYSTEM_PATHS ([8287cf4](https://github.com/santifer/career-ops/commit/8287cf4eaa00ae40bb236020e9d2892c0d539f76))
* **update-system:** apply() safety violation reverts cleanly and releases lock ([#484](https://github.com/santifer/career-ops/issues/484)) ([980153c](https://github.com/santifer/career-ops/commit/980153c315ec3fbbe6f9195c77d2f865b5a2e1a0))
* **update-system:** bootstrap liveness-browser.mjs for v1.7→v1.8 upgrades ([#725](https://github.com/santifer/career-ops/issues/725)) ([1ea95f2](https://github.com/santifer/career-ops/commit/1ea95f293e742945fb4ba9befee4db8c50df6d2f)), closes [#704](https://github.com/santifer/career-ops/issues/704)
* **update-system:** rollback() removes paths absent from backup branch ([#483](https://github.com/santifer/career-ops/issues/483)) ([f94a3be](https://github.com/santifer/career-ops/commit/f94a3be25890d83ee2664175bbe1bebf1f3eb033))
* **update:** distribute missing modes, locales and CLI configs via update-system ([#868](https://github.com/santifer/career-ops/issues/868)) ([03b2c94](https://github.com/santifer/career-ops/commit/03b2c948cf5340f1c31a7711e8858fe0d30b86fd))
* **update:** timestamp backup branches and roll back to the newest ([#813](https://github.com/santifer/career-ops/issues/813)) ([1717f9c](https://github.com/santifer/career-ops/commit/1717f9c3167cee942c99ca290cdf58398e466863)), closes [#733](https://github.com/santifer/career-ops/issues/733)

## [1.8.0](https://github.com/santifer/career-ops/compare/career-ops-v1.7.1...career-ops-v1.8.0) (2026-05-15)


### Features

* **scan:** optional location_filter in portals.yml + persist location to scan-history ([#570](https://github.com/santifer/career-ops/issues/570)) ([d692647](https://github.com/santifer/career-ops/commit/d692647c253a0bf92a4f9f3b8043afe2c8161853))


### Bug Fixes

* **batch:** workers read modes/_profile.md and config/profile.yml ([#537](https://github.com/santifer/career-ops/issues/537)) ([150e223](https://github.com/santifer/career-ops/commit/150e223ba679246a378e7815da95b6b6d1c5e6ad)), closes [#534](https://github.com/santifer/career-ops/issues/534)
* **deps:** update dotenv to v17 ([#499](https://github.com/santifer/career-ops/issues/499)) ([ce1330e](https://github.com/santifer/career-ops/commit/ce1330efc45e9da462e81ccce3d5f27db9f8a623))
* **gemini-eval:** include profile.yml and _profile.md in evaluation ([#618](https://github.com/santifer/career-ops/issues/618)) ([73dc603](https://github.com/santifer/career-ops/commit/73dc6038d2e723997426d73d3a0c5040c48dd033)), closes [#617](https://github.com/santifer/career-ops/issues/617)
* **gemini-eval:** redact API key from error logs, harden summary parsing ([#582](https://github.com/santifer/career-ops/issues/582)) ([fdca4de](https://github.com/santifer/career-ops/commit/fdca4ded87e1dbde0571fe740da061da491f46c7))
* **gemini-eval:** switch default model to non-deprecated endpoint, surface 429 guidance ([#615](https://github.com/santifer/career-ops/issues/615)) ([dd3e036](https://github.com/santifer/career-ops/commit/dd3e0366d26719af7be234786a16512f46ac9e85)), closes [#614](https://github.com/santifer/career-ops/issues/614)
* **manifest:** align plugin.json skills field with Claude Code plugin schema ([#612](https://github.com/santifer/career-ops/issues/612)) ([a77d3f6](https://github.com/santifer/career-ops/commit/a77d3f6aa3f5c278665c95c5a12048e4df66d337))
* **merge-tracker:** preserve short specialty acronyms, require non-baseline overlap ([#634](https://github.com/santifer/career-ops/issues/634)) ([5ed3b3d](https://github.com/santifer/career-ops/commit/5ed3b3d7ea693547153ef734ab5f6016414c3301)), closes [#633](https://github.com/santifer/career-ops/issues/633)
* **modes:** make /career-ops deep respect user language, not JD language ([#568](https://github.com/santifer/career-ops/issues/568)) ([e5f0508](https://github.com/santifer/career-ops/commit/e5f0508b94299a0e6b46918ecca2f483de0a58c6))
* **portals:** update Weights & Biases entry to CoreWeave acquisition ([#493](https://github.com/santifer/career-ops/issues/493)) ([1411cdc](https://github.com/santifer/career-ops/commit/1411cdc461de05a6772c854188053bcaeeb4ee32))
* **release:** sync VERSION file to 1.7.1 ([2ebfcab](https://github.com/santifer/career-ops/commit/2ebfcabdb4cf7973e279e56f8eae001a8dadc5ed))
* **scan:** validate Greenhouse URL hostname against allowlist to prevent SSRF ([#602](https://github.com/santifer/career-ops/issues/602)) ([988f7bb](https://github.com/santifer/career-ops/commit/988f7bb2a642f91d6cce1e2fc94f08658b72e099))
* **templates:** align CV certification rows on a 3-column grid ([#638](https://github.com/santifer/career-ops/issues/638)) ([082cd11](https://github.com/santifer/career-ops/commit/082cd11c32b917fe3aeef709ff4f386371af3e64))
* **update-system:** allow writing-samples/README.md as system-owned file ([#562](https://github.com/santifer/career-ops/issues/562)) ([207fd07](https://github.com/santifer/career-ops/commit/207fd076da3b2a30f0384fdb19312078ebdcf71f))
* **update-system:** bootstrap .agents/ for v1.6→v1.7 migration ([#654](https://github.com/santifer/career-ops/issues/654)) ([4714504](https://github.com/santifer/career-ops/commit/47145048716d3716a2f1cb0b46377a88e5df73c0))
* **update-system:** defensive VERSION parsing for release-please marker ([#547](https://github.com/santifer/career-ops/issues/547)) ([bf84886](https://github.com/santifer/career-ops/commit/bf848860cb2c7976f6e77e1b5d7b60ed5e9d0d14))

## [1.7.1](https://github.com/santifer/career-ops/compare/career-ops-v1.7.0...career-ops-v1.7.1) (2026-05-12)


### Bug Fixes

* **release:** sync VERSION file to 1.7.0 ([8e554cc](https://github.com/santifer/career-ops/commit/8e554cc4437c3a58e813378abb9b35e2e08a007e))
* **update-system:** include .agents/ in SYSTEM_PATHS ([#600](https://github.com/santifer/career-ops/issues/600)) ([3a71469](https://github.com/santifer/career-ops/commit/3a714695c63ca01a6581b4307885be2055319784))

## [1.7.0](https://github.com/santifer/career-ops/compare/career-ops-v1.6.0...career-ops-v1.7.0) (2026-05-06)


### Features

* adapt contacto mode by contact type (recruiter/HM/peer/interviewer) ([9fd5a90](https://github.com/santifer/career-ops/commit/9fd5a90896f20020f48455cd079b64fed491b89f))
* add --min-score flag to batch runner ([#249](https://github.com/santifer/career-ops/issues/249)) ([cb0c7f7](https://github.com/santifer/career-ops/commit/cb0c7f7d7d3b9f3f1c3dc75ccac0a08d2737c01e))
* add {{PHONE}} placeholder to CV template ([#287](https://github.com/santifer/career-ops/issues/287)) ([e71595f](https://github.com/santifer/career-ops/commit/e71595f8ba134971ecf1cc3c3420d9caf21eed43))
* add Block G — posting legitimacy assessment ([3a636ac](https://github.com/santifer/career-ops/commit/3a636ac586659bb798ef46a0a9798478a1e28b0a))
* add Claude Code plugin manifests (path-stable) ([62b767d](https://github.com/santifer/career-ops/commit/62b767dcc56e4c875ed70bf4fe799c254ecf8eea))
* add follow-up cadence tracker mode ([4308c37](https://github.com/santifer/career-ops/commit/4308c375033c6df430308235f4324658a8353b81))
* add Gemini CLI native integration and evaluator script  ([#349](https://github.com/santifer/career-ops/issues/349)) ([0853486](https://github.com/santifer/career-ops/commit/0853486d2c01a35adafea2cc6b6d8c429b843588))
* add Gemini CLI native integration and evaluator script (closes [#344](https://github.com/santifer/career-ops/issues/344)) ([0853486](https://github.com/santifer/career-ops/commit/0853486d2c01a35adafea2cc6b6d8c429b843588))
* add GitHub Actions CI + auto-labeler + welcome bot + /run skill ([2ddf22a](https://github.com/santifer/career-ops/commit/2ddf22a6a2731b38bcaed5786c4855c4ab9fe722))
* add LaTeX/Overleaf CV export mode with pdflatex compilation ([#362](https://github.com/santifer/career-ops/issues/362)) ([b824953](https://github.com/santifer/career-ops/commit/b824953d0e3b7f8c6105dfcce7e17257c95ce6cd))
* add LaTeX/Overleaf CV export mode with pdflatex compilation (closes [#47](https://github.com/santifer/career-ops/issues/47)) ([b824953](https://github.com/santifer/career-ops/commit/b824953d0e3b7f8c6105dfcce7e17257c95ce6cd))
* add Nix flake devshell with Playwright support ([c579fcd](https://github.com/santifer/career-ops/commit/c579fcddebf793f00cfad8534fd74085c09017fb))
* add OpenCode slash commands for career-ops ([#67](https://github.com/santifer/career-ops/issues/67)) ([93caaed](https://github.com/santifer/career-ops/commit/93caaed49cbc9f3214f9beb66fb2281c3f2370e6))
* add scan.mjs — zero-token portal scanner ([8c19b2b](https://github.com/santifer/career-ops/commit/8c19b2b59f7087689e004f3d48e912f291911373))
* add writing-samples folder for AI-detection-evading voice calibration ([9ae201d](https://github.com/santifer/career-ops/commit/9ae201d0682a17e7006ed7902b42db8234212e97))
* **cv:** add cv.output_format to route between html and latex generation ([b82bb5f](https://github.com/santifer/career-ops/commit/b82bb5fb7c86ab3074a54eaf0f3186f81d41f417))
* **dashboard:** add Catppuccin Latte light theme with auto-detection ([ff686c8](https://github.com/santifer/career-ops/commit/ff686c8af97a7bf93565fe8eeac677f998cc9ece))
* **dashboard:** add manual refresh shortcut ([#246](https://github.com/santifer/career-ops/issues/246)) ([4b5093a](https://github.com/santifer/career-ops/commit/4b5093a8ef1733c449ec0821f722f996625fcb84))
* **dashboard:** add progress analytics screen ([623c837](https://github.com/santifer/career-ops/commit/623c837bf3155fd5b7413554240071d40585dd7e))
* **dashboard:** add rejected and discarded pipeline tabs ([7d05967](https://github.com/santifer/career-ops/commit/7d05967389fb6185f0d6e566a4ba583ee3824e1e))
* **dashboard:** add vim motions to pipeline screen ([#262](https://github.com/santifer/career-ops/issues/262)) ([d149e54](https://github.com/santifer/career-ops/commit/d149e541402db0c88161a71c73899cd1836a1b2d))
* **dashboard:** aligned tables and markdown syntax rendering in viewer ([dbd1d3f](https://github.com/santifer/career-ops/commit/dbd1d3f7177358d0384d6e661d1b0dfc1f60bd4e))
* **dashboard:** show tracker IDs in pipeline list ([8d289c6](https://github.com/santifer/career-ops/commit/8d289c64e31f81cf447f75105b500d1feca21058))
* expand portals.example.yml with 8 dev-tools companies + 23 search queries ([#140](https://github.com/santifer/career-ops/issues/140)) ([b7f555d](https://github.com/santifer/career-ops/commit/b7f555d7b9a7b23c875fa0d35584df534961dabe))
* **i18n:** add Japanese README + language modes for Japan market ([20a2c81](https://github.com/santifer/career-ops/commit/20a2c817486968ca42a534aa86838c797d599c10))
* **latex:** add tectonic engine auto-detect with pdflatex fallback ([4b71b2c](https://github.com/santifer/career-ops/commit/4b71b2cbf4fd49d3882cdd8767e31727337fab34))
* multi-CLI support via open agent skill standard ([#572](https://github.com/santifer/career-ops/issues/572)) ([7605a5e](https://github.com/santifer/career-ops/commit/7605a5ed68d0fd559374afec1cd8798c487e3ead))
* **portals:** add Canada/Vancouver and automation companies to example template ([590ba6e](https://github.com/santifer/career-ops/commit/590ba6e1b4b9d2d9d03893b7f5fdae920d4f9a0b))


### Bug Fixes

* 10 bug fixes — resource leaks, command injection, Unicode, navigation ([cb01a2c](https://github.com/santifer/career-ops/commit/cb01a2c2e3b7fc334b1c4594749ea40b0da8fc62))
* add data/ fallback to UpdateApplicationStatus ([#55](https://github.com/santifer/career-ops/issues/55)) ([3512b8e](https://github.com/santifer/career-ops/commit/3512b8ef4eb8ca967bc967664f8798af42b58a52))
* add stopword filtering and overlap ratio to roleMatch ([#248](https://github.com/santifer/career-ops/issues/248)) ([4da772d](https://github.com/santifer/career-ops/commit/4da772d3a4996bc9ecbe2d384d1e9d2ed75b9819))
* align portals.example.yml indentation for new companies ([26a6751](https://github.com/santifer/career-ops/commit/26a675173e64dac09fd1524ff9a7c7061520e057))
* **ci:** correct first-interaction@v3 input names ([c5196a8](https://github.com/santifer/career-ops/commit/c5196a8dd8ff05da51c72ea151f67e481f12c329))
* **ci:** gracefully handle missing dependency graph in dependency-review ([#343](https://github.com/santifer/career-ops/issues/343)) ([7c5fecb](https://github.com/santifer/career-ops/commit/7c5fecb00d60521f77b33724eb345a28257d8832))
* **ci:** gracefully handle missing dependency graph in dependency-review workflow ([#352](https://github.com/santifer/career-ops/issues/352)) ([7c5fecb](https://github.com/santifer/career-ops/commit/7c5fecb00d60521f77b33724eb345a28257d8832))
* **ci:** use pull_request_target for labeler on fork PRs ([#260](https://github.com/santifer/career-ops/issues/260)) ([2ecf572](https://github.com/santifer/career-ops/commit/2ecf57206c2eb6e35e2a843d6b8365f7a04c53d6))
* correct _shared.md → _profile.md reference in CUSTOMIZATION.md (closes [#137](https://github.com/santifer/career-ops/issues/137)) ([a91e264](https://github.com/santifer/career-ops/commit/a91e264b6ea047a76d8c033aa564fe01b8f9c1d9))
* correct dashboard launch path in docs ([#80](https://github.com/santifer/career-ops/issues/80)) ([2b969ee](https://github.com/santifer/career-ops/commit/2b969eea5f6bbc8f29b9e42bedb59312379e9f02))
* **dashboard:** show dates in pipeline list ([#298](https://github.com/santifer/career-ops/issues/298)) ([e5e2a6c](https://github.com/santifer/career-ops/commit/e5e2a6cffe9a5b9f3cec862df25410d02ecc9aa4))
* ensure data/ and output/ dirs exist before writing in scripts ([#261](https://github.com/santifer/career-ops/issues/261)) ([4b834f6](https://github.com/santifer/career-ops/commit/4b834f6f7f8f1b647a6bf76e43b017dcbe9cd52f))
* filter expired WebSearch links before they reach the pipeline ([#57](https://github.com/santifer/career-ops/issues/57)) ([ce1c5a3](https://github.com/santifer/career-ops/commit/ce1c5a3c7eea6ebce2c90aebba59d6e26b790d3f))
* improve default PDF readability ([#85](https://github.com/santifer/career-ops/issues/85)) ([10034ec](https://github.com/santifer/career-ops/commit/10034ec3304c1c79ff9c9678c7826ab77c0bcbf7))
* liveness checks ignore nav/footer Apply text, expired signals win ([3a3cb95](https://github.com/santifer/career-ops/commit/3a3cb95bdf09235509df72e30b3077623f571ea1))
* **liveness:** detect closed postings with applications-closed banner variants ([7f8217e](https://github.com/santifer/career-ops/commit/7f8217e057b327980a797a682c4f01d3318edbbe))
* **merge-tracker:** filter seniority and location stopwords + require overlap ratio in roleFuzzyMatch ([7821113](https://github.com/santifer/career-ops/commit/7821113261eeb32f99639ff076651ab2e7757209))
* **pt:** restore diacritical marks in PT-BR modes ([#358](https://github.com/santifer/career-ops/issues/358)) ([3a4c596](https://github.com/santifer/career-ops/commit/3a4c596cb0a522f562ba38b35c210facaf38a503))
* **pt:** restore diacritical marks in PT-BR modes ([#359](https://github.com/santifer/career-ops/issues/359)) ([3a4c596](https://github.com/santifer/career-ops/commit/3a4c596cb0a522f562ba38b35c210facaf38a503))
* **release:** sync VERSION and package.json via release-please-config ([6a3dc22](https://github.com/santifer/career-ops/commit/6a3dc224337a1942bf2ebf18b9b275d94fc06e7a))
* remove wellfound, lever and remotefront from portals.example.yml ([#286](https://github.com/santifer/career-ops/issues/286)) ([ecd013c](https://github.com/santifer/career-ops/commit/ecd013cc6f59e3a1a8ef77d34e7abc15e8075ed3))
* replace grep -P with POSIX-compatible grep in batch-runner.sh ([637b39e](https://github.com/santifer/career-ops/commit/637b39e383d1174c8287f42e9534e9e3cdfabb19))
* test-all.mjs scans only git-tracked files, avoids false positives ([47c9f98](https://github.com/santifer/career-ops/commit/47c9f984d8ddc70974f15c99b081667b73f1bb9a))
* **update-system:** cross-check GitHub Releases API when VERSION file is stale ([b0ee6eb](https://github.com/santifer/career-ops/commit/b0ee6ebfcec7920ea7590ada61f3c39324d22ebc))
* **update-system:** expand SYSTEM_PATHS to cover all language modes and current scripts ([34fe3fb](https://github.com/santifer/career-ops/commit/34fe3fbd5782f7f57faf8ef4a245fbee6275a040))
* use candidate name from profile.yml in PDF filename ([7bcbc08](https://github.com/santifer/career-ops/commit/7bcbc08ca6184362398690234e49df0ac157567f))
* use execFileSync to prevent shell injection in test-all.mjs ([c99d5a6](https://github.com/santifer/career-ops/commit/c99d5a6526f923b56c3790b79b0349f402fa00e2))
* use fileURLToPath for cross platform compatible paths in tracker scripts ([#32](https://github.com/santifer/career-ops/issues/32)) ([#58](https://github.com/santifer/career-ops/issues/58)) ([ab77510](https://github.com/santifer/career-ops/commit/ab775102f4586ae4663a593b519927531be27122))
* use hi@santifer.io in English README ([5518d3d](https://github.com/santifer/career-ops/commit/5518d3dd07716137b97bb4d8c7b5264b94e2b9e9))


### Performance Improvements

* compress hero banner from 5.7MB to 671KB ([dac4259](https://github.com/santifer/career-ops/commit/dac425913620fe0a66916dda7ba8d8fc4c427d51))

## [1.6.0](https://github.com/santifer/career-ops/compare/v1.5.0...v1.6.0) (2026-04-26)


### Features

* add Gemini CLI native integration and evaluator script  ([#349](https://github.com/santifer/career-ops/issues/349)) ([0853486](https://github.com/santifer/career-ops/commit/0853486d2c01a35adafea2cc6b6d8c429b843588))
* add Gemini CLI native integration and evaluator script (closes [#344](https://github.com/santifer/career-ops/issues/344)) ([0853486](https://github.com/santifer/career-ops/commit/0853486d2c01a35adafea2cc6b6d8c429b843588))
* add LaTeX/Overleaf CV export mode with pdflatex compilation ([#362](https://github.com/santifer/career-ops/issues/362)) ([b824953](https://github.com/santifer/career-ops/commit/b824953d0e3b7f8c6105dfcce7e17257c95ce6cd))
* add LaTeX/Overleaf CV export mode with pdflatex compilation (closes [#47](https://github.com/santifer/career-ops/issues/47)) ([b824953](https://github.com/santifer/career-ops/commit/b824953d0e3b7f8c6105dfcce7e17257c95ce6cd))
* **cv:** add cv.output_format to route between html and latex generation ([b82bb5f](https://github.com/santifer/career-ops/commit/b82bb5fb7c86ab3074a54eaf0f3186f81d41f417))
* **dashboard:** add rejected and discarded pipeline tabs ([7d05967](https://github.com/santifer/career-ops/commit/7d05967389fb6185f0d6e566a4ba583ee3824e1e))
* **dashboard:** show tracker IDs in pipeline list ([8d289c6](https://github.com/santifer/career-ops/commit/8d289c64e31f81cf447f75105b500d1feca21058))
* **latex:** add tectonic engine auto-detect with pdflatex fallback ([4b71b2c](https://github.com/santifer/career-ops/commit/4b71b2cbf4fd49d3882cdd8767e31727337fab34))
* **portals:** add Canada/Vancouver and automation companies to example template ([590ba6e](https://github.com/santifer/career-ops/commit/590ba6e1b4b9d2d9d03893b7f5fdae920d4f9a0b))


### Bug Fixes

* **ci:** correct first-interaction@v3 input names ([c5196a8](https://github.com/santifer/career-ops/commit/c5196a8dd8ff05da51c72ea151f67e481f12c329))
* **ci:** gracefully handle missing dependency graph in dependency-review ([#343](https://github.com/santifer/career-ops/issues/343)) ([7c5fecb](https://github.com/santifer/career-ops/commit/7c5fecb00d60521f77b33724eb345a28257d8832))
* **ci:** gracefully handle missing dependency graph in dependency-review workflow ([#352](https://github.com/santifer/career-ops/issues/352)) ([7c5fecb](https://github.com/santifer/career-ops/commit/7c5fecb00d60521f77b33724eb345a28257d8832))
* **liveness:** detect closed postings with applications-closed banner variants ([7f8217e](https://github.com/santifer/career-ops/commit/7f8217e057b327980a797a682c4f01d3318edbbe))
* **merge-tracker:** filter seniority and location stopwords + require overlap ratio in roleFuzzyMatch ([7821113](https://github.com/santifer/career-ops/commit/7821113261eeb32f99639ff076651ab2e7757209))
* **pt:** restore diacritical marks in PT-BR modes ([#358](https://github.com/santifer/career-ops/issues/358)) ([3a4c596](https://github.com/santifer/career-ops/commit/3a4c596cb0a522f562ba38b35c210facaf38a503))
* **pt:** restore diacritical marks in PT-BR modes ([#359](https://github.com/santifer/career-ops/issues/359)) ([3a4c596](https://github.com/santifer/career-ops/commit/3a4c596cb0a522f562ba38b35c210facaf38a503))
* **update-system:** cross-check GitHub Releases API when VERSION file is stale ([b0ee6eb](https://github.com/santifer/career-ops/commit/b0ee6ebfcec7920ea7590ada61f3c39324d22ebc))
* **update-system:** expand SYSTEM_PATHS to cover all language modes and current scripts ([34fe3fb](https://github.com/santifer/career-ops/commit/34fe3fbd5782f7f57faf8ef4a245fbee6275a040))

## [1.5.0](https://github.com/santifer/career-ops/compare/v1.4.0...v1.5.0) (2026-04-14)


### Features

* add --min-score flag to batch runner ([#249](https://github.com/santifer/career-ops/issues/249)) ([cb0c7f7](https://github.com/santifer/career-ops/commit/cb0c7f7d7d3b9f3f1c3dc75ccac0a08d2737c01e))
* add {{PHONE}} placeholder to CV template ([#287](https://github.com/santifer/career-ops/issues/287)) ([e71595f](https://github.com/santifer/career-ops/commit/e71595f8ba134971ecf1cc3c3420d9caf21eed43))
* **dashboard:** add manual refresh shortcut ([#246](https://github.com/santifer/career-ops/issues/246)) ([4b5093a](https://github.com/santifer/career-ops/commit/4b5093a8ef1733c449ec0821f722f996625fcb84))


### Bug Fixes

* add stopword filtering and overlap ratio to roleMatch ([#248](https://github.com/santifer/career-ops/issues/248)) ([4da772d](https://github.com/santifer/career-ops/commit/4da772d3a4996bc9ecbe2d384d1e9d2ed75b9819))
* **dashboard:** show dates in pipeline list ([#298](https://github.com/santifer/career-ops/issues/298)) ([e5e2a6c](https://github.com/santifer/career-ops/commit/e5e2a6cffe9a5b9f3cec862df25410d02ecc9aa4))
* ensure data/ and output/ dirs exist before writing in scripts ([#261](https://github.com/santifer/career-ops/issues/261)) ([4b834f6](https://github.com/santifer/career-ops/commit/4b834f6f7f8f1b647a6bf76e43b017dcbe9cd52f))
* remove wellfound, lever and remotefront from portals.example.yml ([#286](https://github.com/santifer/career-ops/issues/286)) ([ecd013c](https://github.com/santifer/career-ops/commit/ecd013cc6f59e3a1a8ef77d34e7abc15e8075ed3))

## [1.4.0](https://github.com/santifer/career-ops/compare/v1.3.0...v1.4.0) (2026-04-13)


### Features

* add GitHub Actions CI + auto-labeler + welcome bot + /run skill ([2ddf22a](https://github.com/santifer/career-ops/commit/2ddf22a6a2731b38bcaed5786c4855c4ab9fe722))
* **dashboard:** add Catppuccin Latte light theme with auto-detection ([ff686c8](https://github.com/santifer/career-ops/commit/ff686c8af97a7bf93565fe8eeac677f998cc9ece))
* **dashboard:** add progress analytics screen ([623c837](https://github.com/santifer/career-ops/commit/623c837bf3155fd5b7413554240071d40585dd7e))
* **dashboard:** add vim motions to pipeline screen ([#262](https://github.com/santifer/career-ops/issues/262)) ([d149e54](https://github.com/santifer/career-ops/commit/d149e541402db0c88161a71c73899cd1836a1b2d))
* **dashboard:** aligned tables and markdown syntax rendering in viewer ([dbd1d3f](https://github.com/santifer/career-ops/commit/dbd1d3f7177358d0384d6e661d1b0dfc1f60bd4e))


### Bug Fixes

* **ci:** use pull_request_target for labeler on fork PRs ([#260](https://github.com/santifer/career-ops/issues/260)) ([2ecf572](https://github.com/santifer/career-ops/commit/2ecf57206c2eb6e35e2a843d6b8365f7a04c53d6))
* correct _shared.md → _profile.md reference in CUSTOMIZATION.md (closes [#137](https://github.com/santifer/career-ops/issues/137)) ([a91e264](https://github.com/santifer/career-ops/commit/a91e264b6ea047a76d8c033aa564fe01b8f9c1d9))
* replace grep -P with POSIX-compatible grep in batch-runner.sh ([637b39e](https://github.com/santifer/career-ops/commit/637b39e383d1174c8287f42e9534e9e3cdfabb19))
* test-all.mjs scans only git-tracked files, avoids false positives ([47c9f98](https://github.com/santifer/career-ops/commit/47c9f984d8ddc70974f15c99b081667b73f1bb9a))
* use execFileSync to prevent shell injection in test-all.mjs ([c99d5a6](https://github.com/santifer/career-ops/commit/c99d5a6526f923b56c3790b79b0349f402fa00e2))
