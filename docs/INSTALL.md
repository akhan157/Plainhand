# Installing Plainhand

Plainhand runs on your computer (see the [Plainhand website](https://akhan157.github.io/Plainhand/) for an interactive overview). You need one paid AI plan (ChatGPT Plus or
Pro, Claude Pro or Max) or a Google account with Antigravity. The installer
brings everything else, and Plainhand sets up the AI from its own Connections
screen.

## One command

This downloads, sets up and starts Plainhand, then opens it. If your computer
has no Node.js 22 or newer, the installer downloads the official build into
`~/.plainhand/node` (checksum-verified, no admin rights) and uses it only for
Plainhand.

macOS: open **Terminal** (Cmd+Space, type Terminal, Return), paste the line and
press Return. Linux: your terminal app.

```sh
curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh
```

Windows: open **PowerShell** (Windows key, type PowerShell, Enter), paste the
line and press Enter.

```powershell
irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex
```

The first run installs dependencies and Chromium, creates a `plainhand`
command, adds it to your shell's startup file (so a new Terminal window finds
it), makes a shortcut, and starts Plainhand in the background. The output is
a few plain lines; add `--verbose` (`sh -s -- --verbose` after the pipe) to see
everything. It ends with one sentence: "Next time, open Plainhand by …".

## Opening Plainhand again

Plainhand is a program on your computer, so it has to be running to use it.

- **Mac:** press Cmd+Space, type **Plainhand**, press Return. Or open Terminal
  and type `plainhand`.
- **Windows:** press the Windows key, type **Plainhand**, press Enter. Or open
  Command Prompt and type `plainhand`.
- **Linux:** search for **Plainhand** in your app menu, or type `plainhand` in a
  terminal.

The installed `plainhand` command keeps Plainhand running in the background, so
closing the Terminal window does not stop it. `plainhand stop` stops it;
`plainhand --foreground` keeps it in the window (closing the window then stops
it). If your computer was off or asleep, or you restarted it, open Plainhand
again as above: the page in your browser reconnects by itself. Your work is
saved as you go.

Your workspace is kept in
`~/.plainhand/workspace` (`%USERPROFILE%\.plainhand\workspace` on Windows); the
downloaded code stays separate. Use `plainhand --port 3211` if 3210 is busy,
`plainhand --data-root /path/to/workspace` for another folder, or
`plainhand --check` to see what is installed without starting.

The installer gets the latest release. Run it again to upgrade; your workspace
is kept. To install the development version instead, set
`PLAINHAND_VERSION=main`, or set a release tag such as `PLAINHAND_VERSION=v1.1.2`
to install that version:

```sh
curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | PLAINHAND_VERSION=main sh
```

```powershell
$env:PLAINHAND_VERSION = "main"; irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex
```

The manual steps below are for a development checkout. The same installer can
be pointed elsewhere with `PLAINHAND_HOME=/path` and
`PLAINHAND_BIN_DIR=/path/bin`.

Plan on about 15 minutes for the full first-time setup.

Packaged desktop installers (`.dmg` for macOS, `.exe` for Windows) are not
released yet; the one-line command above is the supported install. There is no
shared Plainhand website. If you want one, you can run your own on free Vercel
and Supabase accounts ([SELF-HOSTING.md](SELF-HOSTING.md)). It has fewer
features than the local app: it uses the manual apply kit instead of filling
forms. The Chrome/Edge extension (install from the [Chrome Web Store](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab), or load
unpacked from `extension/` for development) works with the local app in one
click (**Connect to local Plainhand**, then **Connect**) and also supports a
self-hosted website.

**Missing “Connect to local Plainhand”?** Older store versions only connect to a website. Open your approved job in Plainhand and choose **Apply → Autofill to final review** to use the built-in browser.

## 1. Install Node.js 22 or newer (development checkout only)

The one-command installer above does this for you.

- **macOS:** download the LTS installer from [nodejs.org](https://nodejs.org),
  or `brew install node`.
- **Windows:** download the LTS installer from [nodejs.org](https://nodejs.org)
  and accept the defaults. Use **PowerShell** or **Windows Terminal** for the
  commands below.
- **Linux:** use your distribution's Node.js 22 package or
  [nodejs.org](https://nodejs.org) (NodeSource or `nvm` both work).

Check with `node --version` (it should print v22 or higher).

## 2. Get Plainhand

With git: `git clone https://github.com/akhan157/plainhand.git`. Without git: download the
ZIP from the repository page and unzip it. Then open a terminal in that folder:

```bash
cd plainhand
```

## 3. Run setup

```bash
npm run setup
```

Setup checks Node.js, installs dependencies and the Chromium browser Plainhand
uses for PDFs and form filling, and tells you about anything optional:

- **Resume import** works out of the box: Plainhand reads PDFs (including
  two-column ones) and Word `.docx` files with its built-in readers. Poppler
  (`pdftotext`) is optional and used first for single-column PDFs when it is
  installed and works (`brew install poppler` on macOS,
  `sudo apt install poppler-utils` on Debian/Ubuntu); if it is missing or fails,
  the built-in reader takes over. A scanned PDF or a photo (`.png`, `.jpg`) is
  read by your connected Claude after you say yes; with another AI, open it in
  Google Docs and download a PDF. Password-protected PDFs need an unlocked copy.
- **Linux:** Chromium may need system libraries: `npx playwright install-deps chromium`.

`npm run setup -- --check` reports without installing anything.

## 4. Start Plainhand

```bash
npm start
```

Open **http://127.0.0.1:3210**. (Typing `localhost` sends you there.) Leave the
terminal open while you use Plainhand. Stop it with Ctrl+C.

## 5. Connect an AI account

On **Connections**, choose Claude or ChatGPT and follow the three steps:
**Set up**, **Sign in**, **Check it works**. Plainhand downloads the connector
into its own folder and opens the provider's browser sign-in, so you do not
need a terminal command or a global install. Your plan's limits and billing
apply. For Google Antigravity, open its official app from the link Plainhand
shows, sign in there, then check the connection.

Plainhand never reads your credentials; the provider signs in on its own.

## Updating

When a newer release is available, press **Update & restart** in the banner at
the top of Plainhand (or in **Settings → Local app updates**). Plainhand
installs the release, keeps your saved work, restarts itself, and reloads the
page automatically.

From a terminal, you can also run:

```bash
plainhand update
```

In a checkout the same command is `npm run update`. It installs the release's
dependencies, brings your workspace data to the release's format, and asks you
to restart Plainhand. Your data lives in `data/`, `config/profile.yml`, `cv.md`
and `output/`, and is never copied or replaced; the pre-update state is backed
up under `data/plainhand/backups/`.

Copies older than the release that introduced the command update once with the
installer line above, or in a checkout with
`git fetch --tags && git checkout vX.Y.Z && npm ci`.

Full steps, including rollback: [UPDATING.md](UPDATING.md).

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `node: command not found` or version below 22 (manual checkout) | Install Node.js 22+ (step 1), then open a new terminal. The one-line installer doesn't need this. |
| "Chromium not installed" | `npx playwright install chromium` |
| You typed `localhost` | It sends you to the `127.0.0.1` address by itself |
| Port 3210 in use | The installed `plainhand` command opens the copy that is already running, or picks the next free address by itself. For a checkout: `npm start -- --port 3220` |
| "Claude is not set up on this computer yet" | Open Connections and press **Set up Claude**. Updating Plainhand keeps what it downloaded |
| Something else went wrong | Press **Get help** in the top bar, then **Copy a problem report** and paste it into a [new problem report](https://github.com/akhan157/Plainhand/issues/new?template=bug_report.yml). It has no resume text, names, emails or phone numbers |
| The application browser doesn't appear (Linux) | Plainhand needs a graphical desktop session |
| A site asks you to sign in or solve a check | Use **Handle sign-in or verification** in the Apply tab, complete it, then **Resume inspection** |
