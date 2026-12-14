<div align="center">

<img src="docs/images/logo.svg" width="72" height="72" alt="">

# Plainhand

**Your job applications, in your own words.**
A job-application assistant that runs on your computer with your own AI account. You review and submit every application.

[![Website](https://img.shields.io/badge/website-akhan157.github.io%2FPlainhand-183d32)](https://akhan157.github.io/Plainhand/)
[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-extension-2f8a52)](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab)
[![Release](https://img.shields.io/github/v/release/akhan157/plainhand?color=2f8a52)](https://github.com/akhan157/plainhand/releases/latest)
[![Tests](https://img.shields.io/github/actions/workflow/status/akhan157/plainhand/test.yml?branch=main&label=tests)](https://github.com/akhan157/plainhand/actions/workflows/test.yml)
[![Installers](https://img.shields.io/github/actions/workflow/status/akhan157/plainhand/installer-check.yml?branch=main&label=installers%20%28Windows%2C%20macOS%29)](https://github.com/akhan157/plainhand/actions/workflows/installer-check.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f8a52)](LICENSE)
![Runs locally](https://img.shields.io/badge/runs-locally-2f8a52)

[Website](https://akhan157.github.io/Plainhand/) · [Quick start](#quick-start) · [Chrome Web Store](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab) · [Install](docs/INSTALL.md) · [Updating](docs/UPDATING.md) · [User guide](docs/USER-GUIDE.md) · [Mobile & PWA](docs/MOBILE.md) · [Deploy your own](docs/SELF-HOSTING.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
  <img src="docs/images/home-light.png" alt="Plainhand's Home screen with the sample workspace: setup steps, today's briefing and the candidate brain" width="900">
</picture>

</div>

Plainhand is a job-application assistant that runs on your own computer and uses
your own AI subscription (Claude, ChatGPT or Gemini/Antigravity). You talk to
it about your experience; it builds a profile of you in your own words, writes
a master resume of everything you've done that you approve once, picks from
it for each role, fills application forms on employer sites, and lists anything it
couldn't answer. **You review and submit every application yourself.**

## Quick start

Plainhand is an app you install on your own computer. It has every feature,
costs nothing, and keeps your files on your computer. There is no shared
Plainhand website to sign up for — visit the [Plainhand website](https://akhan157.github.io/Plainhand/) for an interactive walkthrough and one-click copy install commands.

### Install

One command downloads the [latest stable release](https://github.com/akhan157/Plainhand/releases/latest), sets it up, starts Plainhand and opens
it in your browser. You don't need to install Node.js first: if your computer
doesn't have Node.js 22 or newer, the installer downloads a private copy for
Plainhand. The local app is the full-capability path: your AI account connects
directly, Plainhand fills forms in its own application browser (Playwright) or
right inside your everyday browser with the [Chrome & Edge extension](#chrome--edge-extension),
reads careers pages that build their job list with scripts, and runs campaigns
and Insights, with every file kept on your computer. When a new release ships,
click **Update & restart** inside Plainhand (or run `plainhand update` /
`plainhand rollback` in Terminal); your workspace is backed up and migrated
automatically. See [docs/UPDATING.md](docs/UPDATING.md).

On a Mac, open **Terminal** (press Cmd+Space, type Terminal, press Return), paste this line and press Return. On Linux, use your terminal app.

```sh
curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh
```

On Windows, open **PowerShell** (press the Windows key, type PowerShell, press Enter), paste this line and press Enter:

```powershell
irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex
```

The first run installs Chromium and opens Plainhand in your browser. The
installer ends with one sentence telling you how to open it next time. Your
files are kept in `~/.plainhand/workspace` (`%USERPROFILE%\.plainhand\workspace`
with PowerShell), separate from the downloaded code.

**Next time.** Open Plainhand from the shortcut the installer made: press
Cmd+Space and type Plainhand on a Mac, search for Plainhand in your app menu on
Linux, or press the Windows key and type Plainhand on Windows. Or open a new
Terminal window and type `plainhand`. Plainhand keeps running in the background,
so closing the Terminal window does not stop it; type `plainhand stop` to stop
it. If it is already running, opening it again just brings up your browser
tab. If something goes wrong, the **Get help** button in the top bar has fixes
and a "Copy a problem report" button.

The installer creates the `plainhand` command in `~/.local/bin` (Windows:
`%USERPROFILE%\.plainhand\bin`) and adds it to your shell's startup file (user
settings on Windows) so a new Terminal window finds it. Run
`plainhand --port 3211` to choose another address, `plainhand --foreground` to
keep it in the window instead, `plainhand --data-root /path/to/workspace` for
another folder, or `plainhand --check` to see what is installed without
starting. Add `--verbose` to the install command to see every step's output.
Step-by-step help is in [docs/INSTALL.md](docs/INSTALL.md).

The commands above install the stable app. See [downloads and release notes](https://github.com/akhan157/Plainhand/releases/latest)
for any additional installers available for your platform. Builds marked **Pre-release**
are for testing with a separate workspace. Plan on about 15 minutes for
your first-time profile setup, or click **Take a look around** on Home to try
the built-in sample workspace first.

### Chrome & Edge extension

Keep the store extension installed when updating Plainhand. Your browser updates it separately. Testers can follow the [browser preview guide](docs/store/browser-previews.md) for Chromium and Firefox. Preview files require manual updates.

**Using Firefox, Safari or an older extension?** You can use Plainhand without installing an add-on. Open your approved job in Plainhand and choose **Apply → Autofill to final review** to use the built-in browser.

Plainhand has a companion browser extension on the [Chrome Web Store](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab) (works in
Chrome and Microsoft Edge) that connects directly to Plainhand on your computer
with one click — nothing to host and no account to create.

1. Open the extension popup and click **Connect to local Plainhand**, then
   click **Connect** on the Plainhand page that opens.
2. **Save this job** — send any open job posting straight to your local
   Plainhand **Jobs** list while browsing.
3. **Fill this page** — enter your approved answers and attach your approved
   resume and cover letter PDFs right inside your normal browser tab. Sensitive
   fields (salary, work authorization, demographics, legal consent) are always
   left for you, CAPTCHAs pause for you, and **Submit is never pressed**.
4. **I submitted this** — after you check and submit the form yourself, one
   click marks it **Applied** in your tracker.

Fixed host access is limited to `127.0.0.1` only; connected browsers can be
reviewed or disconnected anytime under **Settings → Browser extension**. See
[PRIVACY.md](PRIVACY.md) and
[docs/store/chrome-web-store.md](docs/store/chrome-web-store.md) (unpacked
development installs also work from `extension/`).

### Self-hosting (optional)

Want Plainhand as a website you can sign in to from any browser or install on
your phone? Run your own copy on a free Vercel account and a free Supabase
project. It's for people comfortable with a terminal and environment variables:
see [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md). If you only want to check your
applications from your phone, you don't need that: **Workspace → Remote view
(Vercel)** in the local app publishes a password-protected, read-only copy to
your own free Vercel account.

To move between the local app and your own website, use **Workspace → Export**
in one and **Workspace → Import** in the other.

## What it does

- **A profile that sounds like you.** Built by conversation and from a few
  samples of your writing. Every claim it makes is traced to something you
  said or provided.
- **Not too modest, not overstated.** Each line is graded against your
  evidence: undersold, balanced, stretched or unsupported. It learns where you
  draw the line from your choices. Titles, employers, dates and degrees are
  always exact, and nothing you can't back up is used.
- **Your format, your voice, no AI writing.** Plainhand reads the layout of your
  own resume PDF (fonts, margins, headings, section order, dates, bullets) and
  renders every resume and cover letter in it. Your writing samples set the
  sentence-length, contraction, and formality target so formal writing stays
  formal, and every line goes through a humanizer pass
  ([blader/humanizer](https://github.com/blader/humanizer)) that removes AI
  writing patterns without changing a fact or number.
- **Less tedium.** One master resume, selected and ordered per role; "make it
  shorter" or "lead with the pump project" revises it; queues let you review
  and send several in a row.
- **Forms filled, gaps flagged.** On Greenhouse, Lever, Ashby, Recruitee,
  Workable, and employers' own careers sites the local app fills what it can
  from your approved packet and profile in its own application browser
  (Playwright) — or directly in your everyday Chrome/Edge tab via the
  [browser extension](#chrome--edge-extension) — uploads your resume and cover
  letter (including Greenhouse S3 and Ashby GraphQL uploads), and shows a
  pre-submit list of what's filled, what needs you and what to double-check.
- **One-click updates inside the app.** When a new release is out, click
  **Update & restart** from the top banner or **Settings → Local app updates**.
  Plainhand pauses writes cleanly, backs up your workspace, installs the new
  release, restarts on the same port and reloads your tab automatically — with
  automatic rollback if anything fails.
- **Check in from your phone.** Turn on **Workspace → Remote view (Vercel)**
  to read your applications, reports and PDFs on any phone, from a
  password-protected, read-only copy in your own Vercel account. It installs to
  your Home Screen like an app. If you [host your own Plainhand
  website](docs/SELF-HOSTING.md), the full website works on iPhone and Android
  too. Form filling stays on a computer. See [docs/MOBILE.md](docs/MOBILE.md).
- **Your data stays with you.** In a local install, everything stays in your
  workspace (`~/.plainhand` with the one-command install, or the checkout folder
  in a manual install) and you can optionally publish a password-protected
  read-only Vercel remote dashboard or export/import into a Plainhand website you
  host yourself. The AI
  provider sees only what a task needs, and you can exclude any source.

## A look around

| Jobs, scored for fit with the evidence | Applications, from packet to submitted |
| --- | --- |
| <img src="docs/images/jobs.png" alt="Jobs page with fit scores and stages"> | <img src="docs/images/applications.png" alt="Applications page"> |

Screenshots use the built-in sample workspace (**Take a look around** on Home). The candidate and roles are fictional.

## Job sites

| Where the application is | What Plainhand does |
| --- | --- |
| Greenhouse, Lever, Ashby, Recruitee, Workable | Reads the form, fills what your approved packet and profile cover (including Greenhouse locale/geocode/S3 and Ashby GraphQL resume uploads), uploads your resume and cover letter, and lists what's left for you. See [ATS compatibility](docs/ATS-COMPATIBILITY.md). |
| Workday | Finding roles works: follow a company's `*.myworkdayjobs.com` board and **Check sources** lists its open roles. Applying opens the form and stops at Workday's sign-in. After you sign in or create your account in the application browser, Plainhand reads each step on a best-effort basis; filling past sign-in has not yet been verified end to end on a live Workday site. |
| A company's own careers site | Works on the employer's own site, including Greenhouse forms embedded in it. If the application moves to a site Plainhand doesn't support, it says so and you finish by hand. |
| LinkedIn, Indeed and other job boards | Never opened or automated by Plainhand's browser, because their terms prohibit automation. Save the posting (paste its description) and give Plainhand the employer's own application link. The manual apply kit always works. |

If a site shows a captcha or asks for a code, Plainhand pauses until you deal
with it. Form reading, board adapters, extension safety invariants, and full
multi-persona journeys are verified continuously by the 4-layer QA harness and
nightly read-only live canaries ([QA system](docs/QA-SYSTEM.md) ·
[Verification](docs/VERIFICATION-MATRIX.md)); nothing is ever submitted.

## What you need

- A Mac, Windows or Linux computer with a desktop (the application browser
  opens on screen).
- Nothing else to install first. The one-line installer uses your Node.js 22+
  if you have it and otherwise downloads its own copy. Node.js 22 or newer is
  needed only for a manual `git clone` checkout.
- A paid AI plan: ChatGPT Plus or Pro, Claude Pro or Max, or a Google account
  with Antigravity installed. Free ChatGPT and Claude accounts are not enough.
  You don't install or configure an AI tool yourself: **Connections** in
  Plainhand asks which one you have, sets it up and opens its sign-in in your
  browser. If you have none yet, it explains which to get. Your plan's usage
  limits apply.

## Manual install (development checkout)

For working on Plainhand itself, or if you prefer a local clone. This path
needs Node.js 22 or newer installed first.

```bash
git clone https://github.com/akhan157/plainhand.git
cd plainhand
npm run setup     # checks your computer and installs what's needed
npm start
```

Open **http://127.0.0.1:3210** (use that exact address). Your data stays in the
checkout. Step-by-step help for each operating system is in
[docs/INSTALL.md](docs/INSTALL.md).

## First hour

1. **Connections:** pick your AI account, follow its three steps and press **Check and use**.
2. **Profile & brain:** paste your resume, then talk to Plainhand about a
   project or job you're proud of. Add two or three things you've written.
   Review "How your agent sees you" and approve it if it's right.
3. **Your master resume:** have Plainhand write it, read it, ask for
   changes, and approve it.
4. **Jobs:** paste a job link (company career pages, Greenhouse, Lever,
   Ashby, Workday… or a LinkedIn/Indeed posting plus the employer's
   application link). Evaluate it, choose it, prepare the application.
5. **Apply:** review the packet, approve it, open the application, let
   Plainhand fill it, check the pre-submit list, and submit it yourself on
   the employer's site. Then tell Plainhand you submitted.

The full walkthrough is in [docs/USER-GUIDE.md](docs/USER-GUIDE.md). Prefer to
look first? **Take a look around** on the home screen opens a sample workspace.

## What Plainhand never does

- Submit an application, press a final submit button, or mark something
  applied without your confirmation.
- Claim anything your sources don't support, or change an official title,
  employer, date, degree or seniority.
- Answer work authorization, compensation, demographic or legal questions for
  you.
- Open LinkedIn, Indeed or other job boards in its browser (their terms
  prohibit automation). Save the posting and give it the employer's link.
- Send your data anywhere by default. Only the AI provider sees a task's
  context; the optional Vercel remote view uploads a password-protected
  read-only snapshot, and only when you turn it on.

## Help and docs

- [Plainhand website](https://akhan157.github.io/Plainhand/) · [Install guide](docs/INSTALL.md) · [Updating & rollback](docs/UPDATING.md) · [User guide](docs/USER-GUIDE.md)
- [Chrome Web Store extension](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab) ([store guide](docs/store/chrome-web-store.md)) · [Privacy policy](PRIVACY.md) · [Security](SECURITY.md)
- [Mobile & PWA (iPhone & Android)](docs/MOBILE.md) · [Deploy your own website (optional)](docs/SELF-HOSTING.md)
- [Browser app reference](docs/PLAINHAND-BROWSER-APP.md) (features, limits, data files, optional remote view)
- [ATS compatibility](docs/ATS-COMPATIBILITY.md) · [Use Plainhand from your own agent (MCP)](docs/MCP.md)
- [4-layer QA system](docs/QA-SYSTEM.md) · [What Plainhand measures](docs/METRICS-INVENTORY.md) · [Verification](docs/VERIFICATION-MATRIX.md)
- [Changelog](CHANGELOG.md)

## Credits and license

Plainhand builds on [career-ops](https://github.com/santifer/career-ops) by
Santiago Fernández de Valderrama (MIT). The career-ops name and brand belong
to its maintainer (see [TRADEMARK.md](TRADEMARK.md)); its original README is
kept in [docs/career-ops](docs/career-ops/README.md). The career-ops
command-line tools still ship in this repository for advanced use. Plainhand is
MIT-licensed ([LICENSE](LICENSE)).
