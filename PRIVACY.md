# Privacy Policy

_Last updated: 9 December 2026_

This policy covers **Plainhand**, the job-application app you run on your own computer,
and the **Plainhand browser extension** for Chrome and Microsoft Edge. Plainhand is
open-source software ([github.com/akhan157/Plainhand](https://github.com/akhan157/Plainhand)).
Plainhand has no shared website, no user accounts with us, and no servers that receive
your data.

## The short version

- Your data stays on your computer, or on a Plainhand website you host yourself on
  your own accounts.
- The extension reads a page only when you click one of its buttons. What it reads goes
  only to your own Plainhand (on your computer, or your own website). When you click
  **Fill this page**, it also types your approved answers and attaches your approved
  files into the employer's form in that tab, as you would by hand.
- We don't sell your data or share it with anyone, and we have no analytics, tracking,
  advertising or telemetry.
- Plainhand never submits an application for you, and never bypasses CAPTCHAs.

## Plainhand on your computer

Plainhand stores your profile, resumes, cover letters, saved jobs, application
tracker and settings as files in the Plainhand folder on your computer. It listens
only on your computer's own address (`127.0.0.1`), so other devices on your network
can't reach it.

When you ask Plainhand to write or check something, it sends the text that task needs
to the AI provider **you** connected (for example ChatGPT, Claude or Gemini), under
that provider's own terms and privacy policy. You can see and limit what is shared in
**Settings → What your AI sees**. Plainhand sends nothing to its authors.

When you ask it to check whether a posting is still open, or to open an application
page, Plainhand visits that page from your computer, as your browser would.

## The browser extension

The extension helps you with the application page in front of you:

- **Save this job** reads the posting you're looking at (company, job title, page
  address and description) and saves it to your Plainhand.
- **Fill this page** reads the form's questions (their labels, types and choices) and
  the page address, asks your Plainhand for the answers you approved, then fills them
  in and attaches the resume and cover letter files you approved. It fills only the
  form it matched to your saved job, in the tab you're on, and nothing in any other
  frame or site on that page. It leaves sensitive questions (such as work
  authorization, pay, demographics and legal consent) for you. It stops if the page
  shows a CAPTCHA or other security check, so you can complete it yourself. It never
  presses Submit.
- **I submitted this** tells your Plainhand that you applied, so your tracker shows
  **Applied**.

**What it sends, and where.** The extension reads a page only when you click one of
these buttons.

- **Save this job** and **I submitted this** send what they read only to the Plainhand
  you connected the extension to, where it is stored:
  - **Plainhand on your computer** (`http://127.0.0.1`): the data stays on your
    computer.
  - **A Plainhand website you host yourself** (see
    [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)): the data goes to your own server,
    on accounts you control.
- **Fill this page** gets your approved answers and files from your Plainhand, then
  puts them into the employer's application form in the tab you're on. It types your
  approved text and picks your approved choices the way a person would (through the
  page's normal input and click events), and attaches your approved resume and cover
  letter PDFs to the form's file upload fields. That form belongs to the employer (or
  its hiring system, such as Greenhouse or Lever), so whatever is in it is handled
  under their privacy policy, exactly as if you had typed it. The extension does this
  only when you click **Fill this page**, and it never submits the application. While
  it fills, it temporarily holds two of the browser's built-in ways of sending a form:
  the shared `HTMLFormElement.prototype.submit` and `requestSubmit` methods, and any
  `submit` event that reaches the extension's capture-phase listener on the page's
  `window`. If the page tries to send the form that way, the extension blocks it and
  stops. Only one fill runs on a page at a time, and only the fill that set the hold
  can end it. The hold ends when filling ends, or two minutes after it was set at
  the latest, even if the page keeps the browser busy past that time. The
  extension stops filling a few seconds before that time limit, so it never enters
  anything once the hold is off. Then only **you** send the application, with the
  employer's Submit button. Some things are outside what the extension can catch: a
  capture listener the page put on `window` before the fill started runs before the
  extension's own; a page script that saved its own copy of the built-in `submit()`
  before the fill started can still call that copy; a page script can tamper with the
  hold itself; and a page can send data with its own background requests (for example
  `fetch` or `XMLHttpRequest`) without going through the form. A content script can't
  intercept those without much broader access to your browser's network traffic,
  which the extension doesn't ask for.

The extension doesn't read your browsing history or watch the pages you visit, and it
doesn't run on any page until you click a button. It doesn't send data to us, and it
doesn't send anything to anyone except your own Plainhand and, when you click **Fill
this page**, the form you're filling in.

**What it stores in your browser.** In the extension's own storage: the address of
your Plainhand, and the key that connects the extension to it (a pairing key for
Plainhand on your computer, which stops working after 90 days, or a sign-in token for
your own website). To remove them,
click **Disconnect** or **Sign out of the extension**, or remove the extension. You can
also disconnect a browser from Plainhand itself in **Settings → Browser extension**.

**Permissions and why it needs them.**

| Permission | Why |
|---|---|
| `activeTab` | Read the tab you're on, only after you click a button in the extension. |
| `scripting` | Put the form-filling helper into that tab (and an application form embedded in it) when you click **Fill this page** or **Save this job**. |
| `storage` | Remember your Plainhand's address and the connection key, in your browser. |
| `identity` | Sign in to a Plainhand website you host yourself (OAuth). It doesn't read your Google or Microsoft account. |
| Host access to `127.0.0.1` | Talk to Plainhand running on your own computer. If you type `localhost`, the extension uses `127.0.0.1` instead. |
| Optional access to application sites (Greenhouse, Lever, Workday and others) | Asked for only when an application form is embedded from one of those sites, and only after you click **Allow**. |

All of the extension's code ships inside it. It doesn't download or run code from
anywhere else.

## A Plainhand website you host yourself

If you deploy your own Plainhand website, it runs on your own Vercel and Supabase
accounts, and you control that data. The providers' own policies apply to the data they
store for you. We have no access to it.

## What we never do

- Sell, rent or share your data.
- Use your data for advertising, or to decide creditworthiness or lending.
- Collect analytics, crash reports or usage tracking.
- Submit applications for you, or bypass CAPTCHAs.

## Children

Plainhand is for people looking for work and isn't directed at children under 13.

## Changes

If this policy changes, we update this page and its date. The history of every change
is public in the repository.

## Contact

Questions about privacy: open an issue at
[github.com/akhan157/Plainhand/issues](https://github.com/akhan157/Plainhand/issues), or
see [SUPPORT.md](SUPPORT.md). To report a security problem privately, follow
[SECURITY.md](SECURITY.md).
