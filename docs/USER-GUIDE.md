# Using Plainhand

A walkthrough from first start to a submitted application. Install first from
the [Plainhand website](https://akhan157.github.io/Plainhand/) or [INSTALL.md](INSTALL.md). The one-line installer brings its own Node.js.

This guide describes the local app, which has every feature. There is no shared
Plainhand website. If you run your own ([SELF-HOSTING.md](SELF-HOSTING.md)), your
AI connects through a custom MCP connector in your own chat, you apply with the
manual apply kit, and you should use **Workspace → Export workspace** regularly,
because a free Supabase project has no backups.

## The idea

Plainhand learns who you are from what you tell it and what you've written,
then does the repetitive parts of applying: tailoring documents, filling
forms, tracking follow-ups. It never claims more than you can back up, never
answers personal or legal questions for you, and never submits. You stay the
reviewer and the one who clicks submit.

You can do almost everything two ways: on the screens, or by telling the
assistant on **Home** ("save this job", "make the cover letter shorter",
"what's due this week?"). When the assistant wants to change something it
shows the change and waits for you to confirm.

## 1. Connect your AI account

**Connections** shows each AI account with three steps: **set up**, **sign in**,
**check it works**. You only need one. Plainhand downloads the connector and
opens the provider’s browser sign-in for you; there is no terminal step. Finish
its steps and press **Check and use**. Plainhand uses your plan through that
connector; it shows calls and token use under **AI usage**.

## 2. Build your profile

**Profile & brain** walks you through five steps in order. The next one opens
on its own and finished ones fold away:

1. **Your basics and resume:** name, contact details, location, target roles,
   and your resume (upload a PDF, a Word `.docx` file or a photo of it, or paste
   the text; a scan or photo is read by Claude after you say yes, and Plainhand
   tells you which contact fields it filled and which you still need to type).
   Work authorization and
   compensation are optional and only ever used where you say.
2. **Your resume format** (optional): see section 3. You can skip it and come
   back later.
3. **Tell your story:** describe projects, jobs and results in your own words.
   Plainhand asks one question at a time and saves what you say exactly as you
   said it. Three or more statements complete the step.
4. **Check how Plainhand sees you:** Plainhand sums up your strengths and voice.
   Approve it only if it's right; otherwise keep talking and rebuild it.
5. **Approve your master resume:** see section 4.

After you start talking, **Keep improving** shows profile strength and where
you draw the line.

## 3. Set your resume format

Under **Your resume format**, choose **Read format from my resume PDF** and
pick a PDF of your current resume. Plainhand reads its page size, margins,
fonts and sizes, heading style and names, section order, where dates go and
your bullet style, and shows a preview. Adjust anything that's off and press
**Save format**. Every resume and cover letter is rendered in it from then on.
Only the format is kept, not your resume's text. Use a text PDF exported from
Word or Google Docs, not a scan. If Plainhand can't find a section (your work
history, say) it tells you which one and why, so check the section names before
you save.

## 4. Approve your master resume

**Your master resume** holds everything you have done: every role, result,
credential and skill your sources support, in wording you approve. It has no
length limit because it is never sent as it is. Each application picks the
lines that fit that job and puts the most relevant first. A base cover letter
(with {company} and {role} slots) comes with it.

Have Plainhand write it, then read it. If it missed lines from your resume, the
card lists them. Ask for changes in plain words ("add the audit automation
project", "keep the letter under 200 words") and press **Approve my master
resume**. If your profile changes later, it tells you to rewrite it.

## 5. Find and evaluate roles

On **Jobs**, add a role by its link. Company career pages and Greenhouse,
Lever, Ashby, Workday, Workable, SmartRecruiters and similar sites all work.
From **LinkedIn, Indeed or another job board**, paste the description too:
Plainhand doesn't open those sites. A job from any site can be evaluated and
prepared. When you apply, either give it the employer's own application link
(most postings have one) so Plainhand can fill that form, or apply on the board
yourself with the kit described in section 7.

**Evaluate** checks the posting is live and scores your fit (out of 5) with
the evidence for each match and the gaps. **Campaigns** can check company
boards on a schedule while Plainhand is open and surface new roles.

Under **Job sources**, follow a company's Greenhouse, Lever, Ashby, Workable,
SmartRecruiters, Recruitee or Workday board (for example
`https://company.wd5.myworkdayjobs.com/en-US/Careers`), or a company's own
careers page, and press **Check sources** to add its open roles. When the list gets long, **Clear searched
roles** on **Your roles** removes the ones you haven't started. Roles you chose,
prepared, applied to or are tracking always stay. A backup is saved, the next
check won't add the cleared roles back, and you can undo for 10 minutes. The
trash button on a row removes one untouched role.

## 6. Prepare and review an application

Choose a role and **Prepare application**. Plainhand picks and orders lines from
your master resume for the role, has a separate reviewer check every claim against your sources, and
renders PDFs. In the **Packet** tab:

- **How strongly this describes you** grades each claim: *undersold* (you can
  say more), *balanced*, *stretched* (stronger than your evidence) or
  *unsupported*. Choose **Use suggested wording** or **Keep mine**; your
  choices teach Plainhand where you draw the line (see **Where you draw the
  line** on your profile). Unsupported claims can never be kept. Stock
  phrases are flagged as generic.
- **Humanizer pass** shows how many parts were rewritten to remove AI
  writing patterns. Every draft goes through it before the fact check; a
  rewrite that would change a number keeps your original line.
- **Ask for a change** revises just what you asked.
- Approve the packet once you've read it. Any later change clears the
  approval.

**Applications → Work through your queue** steps through several packets in
a row.

## 7. Apply

In the **Apply** tab of an approved application:

1. **Open & inspect application** opens the employer's form in a separate
   browser on your screen.
2. **What Plainhand will fill** lists every field: filled (and from what),
   or left for you with the reason (personal or legal, not in your profile,
   a document, a choice).
3. **Autofill to final review** fills standard fields, uploads your approved
   resume and cover letter, and continues through form steps. It stops at
   sign-in pages and security checks (**Handle sign-in or verification**, then
   **Resume inspection**), at questions it can't answer, and always before the
   final submit. On Workday, sign in or create your account first; the steps
   after sign-in are read on a best-effort basis that hasn't been verified end to
   end on a live Workday site yet, so check each one.
4. **Before you submit** shows what's filled, what still needs you, and
   anything the page didn't keep. Answers you type can be saved for next time
   (you approve them under **Workspace**).
5. **Take over the browser**, check everything on the page, and submit it
   yourself. Until you take over, Plainhand holds the form shut, so a Submit
   click does nothing (the page shows a notice saying so). After you take over,
   Plainhand doesn't touch the form again unless you press **Let Plainhand hold
   the form again**. It only watches the page: if the employer's site shows a
   confirmation, Plainhand offers **Looks like it was sent. Mark as
   submitted?**, and if the site rejects the form it says "The form wasn't sent"
   with the error. Back in Plainhand, press **I submitted this application**.
   That closes the application window. Pressed it by mistake? **I haven't
   submitted yet. Undo** on the Apply tab puts the role back.

**Applying by hand.** When Plainhand can't fill a site (a LinkedIn or Indeed
posting without the employer's link, a form it can't open or fill, or a
self-hosted website), the Apply tab shows the kit instead: a link to the application, your
approved resume and cover letter PDFs, and every prepared answer with a copy
button. Press **Apply by hand instead** to see it any time. Apply on the site,
then press **I submitted this application** so tracking and follow-ups carry
on. The kit always works, including for LinkedIn and Indeed postings, which
Plainhand's browser never opens or automates.

**Missing “Connect to local Plainhand”?** Older store versions only connect to a website. Open your approved job in Plainhand and choose **Apply → Autofill to final review** to use the built-in browser.

**The browser extension.** The Chrome/Edge extension fills the application page
open in your own browser from the same approved answers and lets you save jobs
and log submissions in one click. Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab) (works
in Chrome and Microsoft Edge; developers can also load `extension/` unpacked
via `chrome://extensions` → **Developer mode** → **Load unpacked**). With
Plainhand running, click the extension, click **Connect to local Plainhand**,
then click **Connect** on the page Plainhand opens. That's all. **Settings →
Browser extension** shows connected browsers and disconnects them. If you
started Plainhand on another port, open **Change local port** first. If you
host your own website, use **Or connect your self-hosted website** instead. You
still make the final submit click.

## 8. After applying

The **Record** tab tracks contacts, interviews and the next action.
Plainhand drafts follow-ups from what you actually submitted; you send them and
mark them sent. **Insights** shows which kinds of roles lead to interviews once
there's enough data, and suggests changes for you to accept or reject.

## Settings worth knowing

- **Workspace → How much Plainhand does on its own:** by default it asks per
  application. You can let it prepare strong matches on its own (fit 4/5 or
  more, from your approved master resume, up to a daily limit). It still never
  submits.
- **Workspace → What your agent sees:** turn off any source or profile field
  you'd rather not send to the AI provider.
- **Workspace → Export workspace:** a backup you can import elsewhere. On a
  self-hosted website, export regularly: a free Supabase project has no backups.
- **Workspace → Remote view (Vercel):** optionally publish a read-only copy of
  your applications, reports and PDFs to your own Vercel account. It has its own
  password, can update while Plainhand runs, and does not expose the app or let
  anyone apply remotely. See [the browser app reference](PLAINHAND-BROWSER-APP.md#remote-view-optional-vercel).
- **Phone & PWA (iPhone & Android):** the remote view above installs to your
  Home Screen on iPhone and Android. A Plainhand website you host yourself
  works in mobile browsers and installs as a web app (PWA) too.
  Native iOS (`.ipa`) packaging is deferred, and the Android app is
  build-from-source only for now. See [MOBILE.md](MOBILE.md).

## Talking to it by voice

Any dictation app works. [Handy](https://handy.computer) is free, offline and
push-to-talk: hold the key, speak, and the text lands in the message box.

## Where your data is

| What | Where |
| --- | --- |
| Profile, conversation, applications, settings | `data/plainhand/workspace.json` |
| Identity and targets | `config/profile.yml` |
| Resume text | `cv.md` |
| Generated PDFs and packets | `output/` |
| Tracker | `data/applications.md` |
| Evaluation reports | `reports/` |

None of these are part of the Plainhand code, and updates don't change them.
If you enable the optional Vercel remote view, a read-only snapshot of the
tracker, reports and `output/` files is also stored in your Vercel project; the
saved URL and password are in `data/plainhand/remote.json`.
