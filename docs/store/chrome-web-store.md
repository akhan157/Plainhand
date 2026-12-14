# Store listing: Plainhand extension

The extension works with **Plainhand on the person's own computer** (the default, nothing
to host) and with a **Plainhand website they host themselves**
([SELF-HOSTING.md](../SELF-HOSTING.md)). The same package goes to the Chrome Web Store
and to Microsoft Edge Add-ons.

For testing before publication, follow the [browser preview guide](browser-previews.md).

## When to update the extension

The app and extension have independent versions. Keep the store build installed
for ordinary app updates. New profile, AI, tracker and app UI behavior belongs
in Plainhand. Preserve the requests and responses older extensions use. Add
optional fields with safe defaults when the app needs to send more information.

Chrome requires a package update for changes to the popup, permissions, browser
scripts or bundled form helper. Keep all executable extension code in the
package. Never fetch replacement scripts from the app. A description or
screenshot change can be submitted in the dashboard without a new ZIP.
Google may review listing edits.

Before an app release, run the compatibility check from a full Git checkout.

```sh
PLAINHAND_TEST_STORE_BASELINE=1 node --test tests/test-extension-packaged-portals.mjs
```

This pairs the current app separately with the candidate ZIP and the reviewed
source pinned in `tests/extension-baseline.json`. It exercises the toolbar action
on five practice forms with no extra host permissions. The release workflow
compares Google's public download with that pin without executing downloaded
code. If Google serves a different build, verify the new source commit and
version before updating the pin. Retain compatibility during store review.
A package difference means the new extension features need their own upload.
It does not imply that users must upgrade to keep using the app.

## Build the upload

The **Extension preview** workflow and weekly release review produce a
`chrome-store-review-<commit>` artifact with the Chromium package, listing
copy, icon, screenshot, promotional image and checksums. Check the version
against the store first. Never upload a preview ZIP. A listing-only edit
does not require another package. Publication remains a separate decision.

1. For a new browser build, increase `extension/manifest.json` above the
   published extension version. Leave the app's `VERSION` alone.
2. Run the checks:
   ```bash
   npm run test:extension      # real Chromium: load, fill, pairing with local Plainhand, E2E
   node --test tests/test-local-extension.mjs
   ```
3. `npm run package:extension` → `dist/plainhand-extension-<version>.zip` (manifest at
   the root, no source-only files).
4. `npm run store:extension-assets` → `dist/store/screenshot-1.png` (1280×800) and
   `dist/store/promo-small.png` (440×280). Icon: `extension/icons/icon-128.png`.

`dist/` is gitignored; the zip and images are build output, never committed.

## Submit (Chrome Web Store)

1. Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)
   and choose **New item** (or the existing item → **Package** → **Upload new package**).
2. Upload `dist/plainhand-extension-<version>.zip`.
3. Fill in **Store listing**, **Privacy practices** and **Distribution** from the
   sections below. Upload the screenshot, the small promo tile and the 128px icon.
4. **Submit for review.** Ask for nothing more than this listing describes: reviewers
   compare the permissions with the justifications below.
5. For Edge, upload the same zip at the
   [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/) with the same text.

## Store listing tab

- **Name:** Plainhand
- **Summary (≤132):** Save jobs to Plainhand, fill application pages with your approved answers, and record what you submitted. It never submits for you.
- **Category:** Productivity → Tools (Chrome) / Productivity (Edge)
- **Language:** English
- **Homepage:** https://github.com/akhan157/Plainhand
- **Support:** https://github.com/akhan157/Plainhand/blob/main/SUPPORT.md

**Description:**

> Plainhand helps you save job postings, fill application forms with information you approved, and track where you applied. You review the form and submit it yourself.
>
> Getting started
>
> Install the free Plainhand app on your computer and open it before using the extension. Choose “Connect to local Plainhand” in the extension, then “Connect” in the app. Local use requires no Plainhand account. You can also connect to a Plainhand website you host yourself.
>
> Get the app and setup instructions at https://github.com/akhan157/Plainhand
>
> How it works
>
> • Save this job adds the posting to your workspace.
> • Prepare and approve your application in Plainhand. AI features use your own supported AI account and its usage limits.
> • Fill this page enters matching approved answers and attaches approved documents where supported. Check each field. Some sites require manual entry or sign-in.
> • If you see unanswered questions, you can send eligible questions to Plainhand, review the drafts and approve them before filling again.
> • After you submit on the employer’s site, choose “I submitted this” to update your tracker.
>
> You decide what to send
>
> Plainhand leaves sensitive questions such as pay, work authorization and demographics for you. It never clicks Submit. A site may save information as you type or fill, so check the employer and the page before choosing “Fill this page”.
>
> Your workspace stays on your computer or on the website you host. You can disconnect the extension at any time.

## Privacy practices tab

- **Single purpose:** Help the user apply for jobs with their own Plainhand: save job postings to it, fill application forms with answers the user approved in it, and record submitted applications.
- **activeTab:** Reads the current tab only after the user clicks Save this job, Fill this page or I submitted this in the popup.
- **scripting:** Injects the form-filling helper into the current tab (and an application form embedded in it) when the user clicks one of those buttons. Approved answers and files are then sent only to the one frame and document whose form was matched to the saved job, never to every frame. For the length of that fill only, a small script in the page's own context holds `HTMLFormElement.prototype.submit` and `requestSubmit`, and holds `submit` events that reach its capture-phase listener on `window`, so a page script can't send the form those ways while it is being filled. Only one fill runs on a tab at a time, and each hold carries its own id, so only the fill that set it can end it. The hold is removed as soon as the fill ends, and removes itself two minutes after it was set if the fill never finishes (checked at every submit attempt too, so a busy page cannot stretch it); the fill stops a few seconds before that time limit, so no field is entered once the hold is off. It does not cover a capture listener the page registered on `window` before the fill started (that one runs first), a reference to the native `submit()` that a page script saved before the fill started, a page script that tampers with the hold, or a page's own background requests (`fetch` or `XMLHttpRequest`); a content script can't intercept those without network permissions the extension does not ask for. Nothing runs on a page otherwise; there are no content scripts declared in the manifest.
- **storage:** Keeps the address of the user's Plainhand and the key that connects to it (a local pairing key, or a sign-in token for their self-hosted website).
- **identity:** Signs the user in to a Plainhand website they host themselves with OAuth (`chrome.identity.launchWebAuthFlow`). No Google account data is read.
- **Host permission (`http://127.0.0.1/*`):** Talks to the Plainhand app running on the user's own computer. A typed `localhost` address is rewritten to `127.0.0.1`, so no second host is needed. No other site is a fixed host permission.
- **Optional host permissions (application sites):** Requested at the moment of use, after the user clicks Allow, only when the form is embedded from an application system's domain that activeTab can't reach.
- **Remote code:** No. All code ships in the package; the content security policy is `script-src 'self'`.
- **Data collected:** Website content (job posting text, form field labels and choices, page address) and authentication information (the connection key). Collected only when the user clicks a button, and sent only to the user's own Plainhand: on their computer, or their own self-hosted website. When the user clicks Fill this page, the extension also puts the user's own approved answers (personal information they wrote and approved) into the employer's application form in the active tab, typing approved text and picking approved choices through the page's normal input and click events, and attaches the user's approved resume and cover letter PDFs to the form's file upload fields. It never submits the application. While it fills, it temporarily holds `HTMLFormElement.prototype.submit`, `requestSubmit`, and `submit` events that reach its capture-phase listener on `window`: a page script that tries to send the form those ways during the fill is blocked and the fill stops. The hold ends when the fill ends (or two minutes after it was set at the latest), the fill stops before that limit so nothing is entered once the hold is off, and the user sends the application with the employer's Submit button. A capture listener the page put on `window` before the fill (which runs first), a native `submit()` reference a page script saved before the fill, a page script that tampers with the hold, and a page's own background requests (`fetch` or `XMLHttpRequest`) outside the form's submission are not intercepted; that would need broader network permissions, which the extension does not request.
- **Certify:** not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used for creditworthiness or lending.
- **Privacy policy URL:** https://github.com/akhan157/Plainhand/blob/main/PRIVACY.md

## Distribution tab

- **Visibility:** Public
- **Regions:** All regions
- **Pricing:** Free

## Reviewer test (no AI account, no employer account)

Plainhand ships a review demo: local Plainhand with a fictional candidate and one
fictional role whose application is already approved, so nothing needs ChatGPT,
Claude or any paid account. Its "application page" is httpbin.org's public test form,
which belongs to no employer and only echoes what it receives.

Steps (about five minutes, Node.js 22.17 or newer):

1. ```bash
   git clone https://github.com/akhan157/Plainhand.git && cd Plainhand
   npm install
   node scripts/extension-review-demo.mjs
   ```
   It prints `Plainhand review demo is running at http://127.0.0.1:3210`. (If port 3210
   is busy, add `--port 3211` and type that address in the extension's
   **Local address** box.) It uses a throwaway temp folder and deletes it on Ctrl+C.
2. **Connect.** Click the Plainhand toolbar button → **Connect to local Plainhand**. A
   Plainhand tab opens showing the extension's ID; until the store assigns the
   published ID it reads "Unverified / developer extension". Click **Connect**.
3. **Fill this page.** Open https://httpbin.org/forms/post, click the toolbar button →
   **Fill this page**. Expected: "Customer name" says `Riley Example`, "E-mail address"
   says `riley@example.invalid`, and "Delivery instructions" holds the sample answer.
   The **Submit order** button is not pressed, and the popup says "Check every answer,
   then press Submit yourself."
4. **Sensitive-field skip.** On the same page, open DevTools → Console and paste:
   ```js
   document.querySelector('form').insertAdjacentHTML('afterbegin', '<p><label>Desired salary: <input name="salary"></label></p><p><label>Gender: <select name="gender"><option value="">Select…</option><option>Female</option><option>Male</option></select></label></p>')
   ```
   Don't reload. Click **Fill this page** again. Expected: "Desired salary" and
   "Gender" stay empty: pay and demographics are always the candidate's to answer.
5. **Save this job.** Open any public job posting (or https://example.com) and click
   **Save this job**. Expected: "Saved: …". Open http://127.0.0.1:3210 to see it on the
   Jobs page.
6. **I submitted this.** Back on https://httpbin.org/forms/post, click **I submitted
   this**. Expected: "Recorded as Applied". Plainhand never submitted the form; this
   only updates the candidate's own tracker.
7. **Disconnect.** Click **This computer** → **Disconnect**. Plainhand forgets the
   browser on both sides.

The extension never presses Submit and stops at CAPTCHAs ("This page has a security
check. Complete it yourself, then click Fill this page again."). Every step above is
also covered by automated tests in real Chromium (`npm run test:extension`).

## Reviewer notes (paste into "Notes for reviewer")

> To test without any AI or employer account: clone https://github.com/akhan157/Plainhand, run `npm install`, then `node scripts/extension-review-demo.mjs` (starts Plainhand on 127.0.0.1:3210 with fictional sample data). In the extension click "Connect to local Plainhand", then Connect on the page that opens. Open https://httpbin.org/forms/post (a public test form) and click "Fill this page": the approved sample answers are entered and Submit is never pressed. Full steps, including sensitive-field skip, Save this job and I submitted this: https://github.com/akhan157/Plainhand/blob/main/docs/store/chrome-web-store.md#reviewer-test-no-ai-account-no-employer-account. The 127.0.0.1 host permission is how the extension talks to the Plainhand app on the user's own computer.

## After approval

- **Local Plainhand** recognizes the published Chrome ID by default.
  Use `PLAINHAND_KNOWN_EXTENSION_IDS` only to override the trusted list.
- **Self-hosted websites:** add the published extension ID (and Edge's, which differs) to
  the Vercel environment variable `PLAINHAND_EXTENSION_IDS` (comma separated) and
  redeploy, so the published extension can sign in to that website.
