# Store listing: Plainhand extension

Upload `dist/plainhand-extension-<version>.zip` (`npm run package:extension`).
Images: `npm run store:extension-assets` → `dist/store/screenshot-1.png` (1280×800),
`dist/store/promo-small.png` (440×280). Icon: `extension/icons/icon-128.png`.
The same zip is accepted by Microsoft Edge Add-ons.

There is no shared Plainhand website: the extension signs in to the Plainhand website
each person hosts themselves ([SELF-HOSTING.md](../SELF-HOSTING.md)), whose address they
type in the popup. A store listing needs a public privacy policy page; publish one before
submitting and put its address below.

## Store listing tab

- **Name:** Plainhand
- **Summary (≤132):** Save jobs to Plainhand, fill application pages with your approved answers, and record what you submitted. It never submits for you.
- **Category:** Productivity → Tools (Chrome) / Productivity (Edge)
- **Language:** English
- **Homepage:** https://github.com/akhan157/Plainhand
- **Support:** https://github.com/akhan157/Plainhand/blob/main/SUPPORT.md

**Description:**

> Plainhand helps you apply for jobs without retyping the same information on every site.
>
> • Save this job: one click stores the company, role and posting link in your Plainhand account.
> • Fill this page: Plainhand enters the answers you approved in Plainhand and attaches your approved resume and cover letter files.
> • You stay in charge: sensitive questions, such as work authorization, salary, demographics and legal consent, are left for you. Plainhand never presses Submit; you review the form and submit it yourself.
> • I submitted this: after you apply, one click records the application in your tracker.
>
> A free Plainhand account is required.

## Privacy practices tab

- **Single purpose:** Fill job application forms with answers the user approved in their Plainhand account, save job postings to that account, and record submitted applications.
- **activeTab:** Reads the current page only after the user clicks Save this job or Fill this page in the popup.
- **scripting:** Injects the form-filling script into the current tab (and its embedded application frame) when the user clicks Fill this page.
- **storage:** Keeps the user's Plainhand sign-in and the address of their own Plainhand website in extension storage.
- **identity:** Signs the user in to their Plainhand account with OAuth (`chrome.identity.launchWebAuthFlow`); no Google account data is read.
- **Optional host permissions (application sites):** Requested at the moment of use, only when the form is embedded from an application system's domain that activeTab cannot reach.
- **Remote code:** No. All code ships in the package.
- **Data collected:** Website content (job posting text, form field labels and choices, page address) and authentication information (Plainhand sign-in token), only on the user's click, sent only to the user's own Plainhand website.
- **Certify:** not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used for creditworthiness or lending.
- **Privacy policy URL:** to be published before submission (see the note at the top)

## After approval

Self-hosters add the published extension ID (and Edge's, which differs) to their own
Vercel environment variable `PLAINHAND_EXTENSION_IDS` (comma separated) and redeploy, so
the published extension can sign in to their website.
