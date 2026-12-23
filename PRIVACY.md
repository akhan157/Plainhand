# Privacy Policy

_Last updated: 23 December 2026_

This policy covers **Plainhand**, the desktop app, and the **Plainhand browser extension** for
Chrome and Microsoft Edge. Both are open source
([github.com/akhan157/Plainhand](https://github.com/akhan157/Plainhand)). There is no Plainhand
account and no Plainhand server, so we never receive your data.

## The short version

- Your record, documents and applications stay on your computer.
- When you ask for AI help, the text that task needs goes to the AI provider **you** connected.
- The extension reads a page only when you click one of its buttons, and sends what it reads only to
  the app on the same computer.
- No analytics, tracking, advertising or crash reports.
- Plainhand never submits an application for you, and never gets past a CAPTCHA.

## The app

Everything is kept in one folder on your computer ([what is in it](DATA_CONTRACT.md)). API keys and
sign-ins are encrypted with your system keychain. If your computer has none, they are kept in memory
until you close the app.

The app connects to the internet only for these things:

- **Your AI provider** (OpenAI, Anthropic or Google), when you ask Plainhand to compare, write or check
  something, or have turned on writing ahead for saved jobs. The request holds the job posting and the
  parts of your record the task needs. Plainhand does not add your name, and removes your email address,
  phone number, private lines and everything under **Settings → Privacy → Never send**. It checks the
  finished request and sends nothing if one of them is still there. The provider's own terms and
  privacy policy apply.
- **Job postings and careers pages** that you add or follow. The site sees your computer, as it does
  when you open the page in a browser.
- **GitHub**, to see whether there is a new version.
- **The npm registry**, only if you choose to use a Claude or Codex subscription, to download that
  provider's official program.

## The browser extension

Each of these happens only when you click its button:

- **Save this job** reads the posting (company, title, address and description) and sends it to the app.
- **Capture this form** reads the form's questions, their type and their choices, and sends them to the
  app so you can prepare and approve answers. It does not send what you have typed.
- **Fill this form** gets the answers and files you approved from the app and puts them into the form in
  that tab. It leaves sensitive questions, such as pay, work authorization, demographics and legal
  consent, for you, and it stops at a security check.
- **I submitted this** tells the app that you applied.

The form belongs to the employer or its hiring system. What is in it is handled under their policy, as
if you had typed it, and a page may save what is entered before you submit.

**It never submits.** While it fills, the extension holds the browser's built-in ways of sending a form
(`submit`, `requestSubmit` and submit events) and stops if the page uses one. The hold ends with the
fill, or after two minutes at the latest. It cannot catch everything: a script that was on the page
first can keep its own copy of those functions or tamper with the hold, and a page can send data in
the background without using the form. Catching that would need far broader access to your browsing,
which the extension does not ask for.

**What it stores.** The app's local address and the key for this browser. The key stops working after 90
days. Press **Disconnect** in the extension, or remove the browser in **Settings → Browser extension**,
to end it sooner.

**Permissions.**

| Permission | Why |
|---|---|
| `activeTab` | Read or fill the tab you are on, after you click a button. |
| `scripting` | Put the form helper into that tab. |
| `storage` | Remember the app's address and the key. |
| `http://127.0.0.1/*` | Talk to the app on the same computer. |
| Application sites such as Greenhouse, Lever and Workday (optional) | Asked for one site at a time, only when an employer's page embeds its form from there and you click **Allow**. |

All of the extension's code ships inside it.

## What we never do

- Receive, sell, rent or share your data.
- Use it for advertising, or to decide creditworthiness or lending.

## Children

Plainhand is for people looking for work and isn't directed at children under 13.

## Changes and contact

If this policy changes, we update this page and its date; the history is public in the repository. For
questions, [open an issue](https://github.com/akhan157/Plainhand/issues). To report a security problem
privately, follow [SECURITY.md](SECURITY.md).
