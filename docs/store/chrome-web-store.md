# Store listing: Plainhand extension

The extension works with **Plainhand on the person's own computer** (the default, nothing
to host) and with a **Plainhand website they host themselves**
([SELF-HOSTING.md](../SELF-HOSTING.md)). The same package goes to the Chrome Web Store
and to Microsoft Edge Add-ons.

## Build the upload

1. Make sure `extension/manifest.json` `version` equals `VERSION`. `npm run
   package:extension` refuses a mismatch, and `npm run release:check` checks it too.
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

> Plainhand helps you apply for jobs without retyping the same information on every site. It works with Plainhand running on your own computer, so there's nothing to host and no account to create.
>
> • Connect in one click: click Connect to local Plainhand, then Connect on the page Plainhand opens.
> • Save this job: one click saves the company, role and posting link to Plainhand.
> • Fill this page: Plainhand enters the answers you approved and attaches your approved resume and cover letter files.
> • You stay in charge: sensitive questions, such as work authorization, salary, demographics and legal consent, are left for you. Plainhand never presses Submit; you check the form and submit it yourself.
> • I submitted this: after you apply, one click marks the application as Applied in your tracker.
>
> Your data stays on your computer, or on a Plainhand website you host yourself. No analytics and no tracking.
>
> Requires the free Plainhand app: https://github.com/akhan157/Plainhand

## Privacy practices tab

- **Single purpose:** Help the user apply for jobs with their own Plainhand: save job postings to it, fill application forms with answers the user approved in it, and record submitted applications.
- **activeTab:** Reads the current tab only after the user clicks Save this job, Fill this page or I submitted this in the popup.
- **scripting:** Injects the form-filling helper into the current tab (and an application form embedded in it) when the user clicks one of those buttons. Nothing runs on a page otherwise; there are no content scripts declared in the manifest.
- **storage:** Keeps the address of the user's Plainhand and the key that connects to it (a local pairing key, or a sign-in token for their self-hosted website).
- **identity:** Signs the user in to a Plainhand website they host themselves with OAuth (`chrome.identity.launchWebAuthFlow`). No Google account data is read.
- **Host permissions (`http://127.0.0.1/*`, `http://localhost/*`):** Talks to the Plainhand app running on the user's own computer. No other site is a fixed host permission.
- **Optional host permissions (application sites):** Requested at the moment of use, after the user clicks Allow, only when the form is embedded from an application system's domain that activeTab can't reach.
- **Remote code:** No. All code ships in the package; the content security policy is `script-src 'self'`.
- **Data collected:** Website content (job posting text, form field labels and choices, page address) and authentication information (the connection key). Collected only when the user clicks a button, and sent only to the user's own Plainhand: on their computer, or their own self-hosted website.
- **Certify:** not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used for creditworthiness or lending.
- **Privacy policy URL:** https://github.com/akhan157/Plainhand/blob/main/PRIVACY.md

## Distribution tab

- **Visibility:** Public
- **Regions:** All regions
- **Pricing:** Free

## Reviewer notes (paste into "Notes for reviewer")

> To test: install the free Plainhand app (https://github.com/akhan157/Plainhand#quick-start) and start it, open the extension and click "Connect to local Plainhand", then click Connect on the page that opens. Approve one application in Plainhand, open its application page, and click "Fill this page". The extension never submits a form. The permissions for 127.0.0.1/localhost are how it talks to the app on the user's own computer.

## After approval

- **Local Plainhand** needs nothing: the published extension connects with one click.
- **Self-hosted websites:** add the published extension ID (and Edge's, which differs) to
  the Vercel environment variable `PLAINHAND_EXTENSION_IDS` (comma separated) and
  redeploy, so the published extension can sign in to that website.
