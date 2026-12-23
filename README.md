# Plainhand

**Your job applications, in your own words.** Plainhand is a desktop app that reads your
resume once, compares it with a job, and helps you write a resume and cover letter you can
stand behind. A browser extension fills in the employer's form. You press Submit.

Everything stays on your computer. It works with the AI account you already have.

## How it works

1. **Add your resume.** Plainhand turns it into a master resume: one record per line, each
   tied to the words it came from.
2. **Add a job.** Paste a link or the text. Plainhand lists what the employer asks for next to
   the line of your record that meets it, and says plainly when something is missing.
3. **Edit in the Studio.** You see the real page, not a form. Click any line and type. A mark
   beside each line says whether it is **Verified** (your own words), **Reworded**, **Edited by
   you**, or **Needs check**. *Fit to 1 page* does what it says, and tells you when it cannot.
4. **Approve.** The approval covers the exact PDFs, answers and contact details on screen. If
   anything changes, it is withdrawn.
5. **Apply.** In Chrome or Edge the extension fills the form and attaches both files. In any
   other browser, the Manual Kit has every file and answer ready to copy.

## Connect an AI

Settings has three ways, none of which needs a terminal:

- **Sign in with ChatGPT.**
- **An API key** from Anthropic, OpenAI or Google. It is encrypted with your system keychain.
- **A Claude or Codex subscription.** Plainhand downloads and runs the official program for you.

You can also use the Studio, page fitting, tracking and form filling with no AI connected.

## What Plainhand never does

- Press Submit, or get past a CAPTCHA. It stops and waits for you.
- Claim something your record does not support without marking it.
- Answer questions about pay, work authorization, demographics or legal matters for you.
- Open or automate LinkedIn, Indeed and other job boards. Paste those postings in.
- Send anything to us. There is no Plainhand server, account or analytics.

## Install

Download the app for your computer from
[Releases](https://github.com/akhan157/Plainhand/releases/latest), then add the
[browser extension](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab)
for Chrome or Edge. Version 2 of the app needs version 2 of the extension.

Coming from version 1? Your old workspace is left alone. Export it there, then import the file
in version 2. See [the release notes](docs/releases/v2.0.0.md#upgrading).

## Run it from source

Needs Node.js 22.17 or newer.

```sh
npm ci && npm --prefix desktop ci
npm run app        # the desktop app
npm run test:all   # engine, extension and desktop tests
npm run smoke      # the real app, hidden, on a throwaway workspace
```

[Architecture](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Privacy](PRIVACY.md) ·
[Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## Credits and license

Plainhand grew out of [career-ops](https://github.com/santifer/career-ops) by Santiago Fernández
de Valderrama (MIT); see [TRADEMARK.md](TRADEMARK.md). The job-board readers in `providers/` and
the form helpers in `core/apply/upstream/` come from that project. MIT, see [LICENSE](LICENSE).
