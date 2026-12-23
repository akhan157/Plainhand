# Plainhand 2

Plainhand is a local Electron application for preparing job applications. You edit and approve a résumé, cover letter and form answers. You submit the application yourself.

## Get started

1. Open **Master résumé** and save your contact details. Add one exact source quote per entry. Use the same role, project and dates to group achievements.
2. Add an HTTPS posting in **Applications**, save one from the extension or search a Greenhouse, Lever or Ashby board in **Discover**. Open the original page to confirm the role is active. Search results can be incomplete.
3. Review requirements. **Map evidence** lets you replace keyword suggestions. Mark a hard blocker for any unresolved deal-breaker. **Auto-prepare 4+** produces local drafts for eligible, unprepared roles.
4. Open **Studio**. Click text to edit. Use the outline to move or exclude entries. Review both page layouts and every answer. Save regenerates both PDFs. Approval enables delivery.
5. Use the extension or **Download kit**. The kit includes both PDFs and a plain-text file of reviewed answers. Copy individual documents in Studio. This works with Firefox, Safari and unsupported employer sites.
6. After you submit on the employer’s page, choose **I submitted this**. Record interviews and outcomes in Applications. Undoing a submission removes it from Insights.

### Chrome and Edge

Under **Connections**, choose **Show extension folder**. Open `chrome://extensions` or `edge://extensions`, enable Developer mode and choose **Load unpacked**. Select that folder. Keep Desktop open. If the port shown in Connections differs from 3210, enter it under **Change local port** in the popup.

Click **Connect**, compare the code in the popup with the Desktop prompt, and approve only your own request. Revoke a browser in Connections. Capture questions before approval. Choose **Fill this page** only when you are ready to share data with the site. Check every value, complete security checks yourself and make the final click. A changed or unrecognized posting may require the Manual Kit.

### Optional AI

Use **Connections** to sign in with ChatGPT in your browser or enter an Anthropic, OpenAI or Gemini key and a model available to your account. An OS keychain is required for these connections. AI edits can use your plan allowance or incur API charges. The advanced subscription option downloads a pinned native Claude or Codex connector on demand. Some plans may require additional browser authorization.

**Tailor both with AI** drafts and revises selected content. It preserves user-authored lines. The writing assistant proposes changes to a single selection. Check all wording and claims. “Verified” means an exact normalized match to a linked source, which you supply. It does not independently establish the underlying fact.

## Development

Use Node.js 22.17+ and npm. The root installation runs a locked install in desktop. The first Electron launch may fetch its runtime. End users only need the installed application.

```sh
npm ci
npm start
npm test
npm run test:desktop
npm run test:extension
npm run smoke
npm run pack
node desktop/tests/packaged.mjs  # Linux
npm run build --prefix desktop
```

The smoke suite uses an isolated temporary profile and actual Electron windows. Linux requires a display, working Chromium sandbox and Poppler for PDF text assertions. Run `xvfb-run -a npm run smoke` on headless Linux. Packaging uses electron-builder without publishing. Release signing and distribution require the maintainer’s release environment.

Read the [operating guide](OPERATING_GUIDE.md), [privacy notes](PRIVACY.md) and [security policy](SECURITY.md). Plainhand is an MIT-licensed fork of [career-ops](https://github.com/santifer/career-ops). See [contributors](CONTRIBUTORS.md) and the [extension helper license](extension/vendor/LICENSE).
