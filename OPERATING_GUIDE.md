# Plainhand 2 operating guide

Read [DATA_CONTRACT.md](DATA_CONTRACT.md) first. Respect existing user files, including previous Plainhand and career-ops workspaces. Developers must use fictional fixtures and temporary profiles. Do not open the normal desktop profile for tests.

## Product boundaries

Desktop and the Chrome/Edge extension are the product. Use the Manual Kit for other browsers. The applicant decides what to say, checks all documents and answers, completes challenges and submits personally. Never press a control that might finalize an application. Never solve or avoid a CAPTCHA. Preserve the language and numbers of original evidence. Never invent experience.

Use Connections for account linking and updates. Installed releases check via electron-updater on request and install downloaded updates on exit. Source checkouts use the locked npm install. There is no checkout updater, command-line application flow, mirrored tracker or server-rendered workspace. Do not run earlier setup, doctor, updater or migration scripts.

## Workflow

First run starts empty. Save contact details and master facts in Desktop. Capture a job and verify the current title, description and application route on the original employer site. Treat every listing as unconfirmed until checked. A search miss is insufficient evidence of closure or reposting.

Classify requirements as must-have, preferred or hard blocker. A keyword fit below 4/5 warrants careful review. Keyword coverage alone cannot prove eligibility. Hard blockers prevent preparation and delivery. Automatic preparation skips scores below 4/5 and all existing drafts. Any new wording needs review, including AI answers and changes to a previously approved document.

Submission status is recorded only by explicit user action. Status starts at Saved, followed by Applied and optional Responded, Interview, Offer or Rejected. Undo appends a reversal and returns the current job to Saved. Keep the original submission snapshot intact.

## Maintenance

- Main-process operations run through desktop/src/core/service.mjs. The renderer receives a projection with no file bytes, bearer hashes or key material.
- The extension uses only the IPv4 loopback listener. Keep origin, consent, proof of possession, revocation, posting identity, both file checks and form interlocks together.
- UI and print share desktop/src/core/page.mjs. Exercise changes in Electron as well as Node.
- Run `npm ci`, `npm test`, `npm run smoke` and `npm run pack`. See [README.md](README.md) for platform requirements. Do not publish artifacts during verification.
