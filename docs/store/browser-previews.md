# Plainhand browser previews

## For everyday use

Install the [Chrome Web Store extension](https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab)
in Chrome or Edge. Keep automatic updates enabled. You can update the app
without reinstalling the extension or enabling developer mode.

In Firefox or Safari, open your approved role in local Plainhand and choose
**Apply → Autofill to final review**. This opens Plainhand’s own browser.
To stay in your usual browser, use the manual application kit. You review
and submit the application yourself.

## For volunteer testers

Use a separate browser profile and fictional data. Only use builds from a
trusted Plainhand checkout or an identified project workflow run. A preview
has access to the workspace you approve. It does not update automatically.

1. Start a disposable local workspace with `node scripts/extension-review-demo.mjs`
   in a checkout with dependencies installed. Download the **Extension
   preview** artifact for the commit you want and extract the outer archive.
   It contains two ZIPs and SHA256SUMS. On Linux, run `sha256sum -c SHA256SUMS`
   in the extracted folder to check for file damage.
2. **Chrome or Edge** — extract the Chromium ZIP into a dedicated folder.
   Open `chrome://extensions` or `edge://extensions`, enable developer mode,
   click **Load unpacked**, and select the folder containing manifest.json.
   For another build, replace the contents of that folder and click **Reload**.
3. **Desktop Firefox** — leave the Firefox ZIP intact. Go to
   `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**
   and select the ZIP. The setup tab opens. Firefox removes the temporary
   add-on on restart. Local pairing, refusal on the wrong page and disconnection passed
   on Firefox 161 for Linux. Form filling and hosted sign-in are experimental.
4. Check the name **Plainhand Preview**. Click **Connect to local Plainhand**
   and approve only the request you just initiated. Developer builds show as
   unverified. Check approved answers, attachments and untouched sensitive
   fields on practice pages. Never submit a test application.
5. Choose **This computer → Disconnect** before removing the preview.
   If the browser has already removed it, revoke it under **Settings →
   Browser extension** in Plainhand. Report the commit, browser version,
   steps and expected result without including personal information.

## For maintainers

Run `npm run preview:extension` to create both archives under `dist/preview/`.
The manual **Extension preview** GitHub Actions workflow checks a clean
Firefox install and tests the published, candidate and preview Chromium
builds before making a commit-labeled artifact available for 14 days.
It has no publishing step. To reproduce from a full checkout with Firefox
and Playwright Chromium installed, run

```sh
node scripts/verify-firefox-preview.mjs
PLAINHAND_TEST_STORE_BASELINE=1 PLAINHAND_TEST_CHROMIUM_PREVIEW=1 node --test tests/test-extension-packaged-portals.mjs
```

Keep app changes compatible with the published extension. Batch routine
browser changes after successful preview trials. Expedite a privacy or
incorrect-fill fix, and disable an affected action safely if necessary.
Build the [store package](chrome-web-store.md) separately. Never promote
a preview ZIP directly. Keep the old app endpoints working through review
and rollout. Check the public download before changing the compatibility pin.

For a persistent Firefox beta, use a Mozilla-signed unlisted build with a
separate add-on ID. Before a public Firefox Add-ons release, verify toolbar
access, saving, filling, attachments, sensitive fields, hosted sign-in,
revocation and upgrades on supported Firefox versions.

Safari needs a Safari Web Extension packaged with an Apple app. Validate
local pairing origins, permissions, sign-in and form handling on Apple hardware
before offering TestFlight or App Store builds. Neither ZIP installs in Safari.
