# Plainhand Apple QA and free testing options

Reviewed 13 December 2026. Start with the public repository's standard
GitHub runners. Keep a physical-device test separate. No purchase,
membership application or cloud upload is required for the first stage.

## What the pipeline measures

The [Apple browser workflow](../../.github/workflows/apple-qa.yml) runs on
relevant pull requests, on demand and from the weekly and tagged release
workflow. Its three jobs exercise the [same fictional user](../../qa/apple/journey.mjs).
They open the first-job dialog, verify the typed name survives a refresh,
check the workspace width and, on mobile, open and dismiss the three-step
Home Screen guide. Each test has its own loopback app and temporary workspace.
The iOS result records `nameEntry`. If SafariDriver sends every key but
inserts nothing in both the app and a plain input, the test reports keyboard
entry as unverified and uses Safari's editing command for draft recovery.
Both paths require a trusted input event, the exact name and a successful
reload. Partial edits or an app-only failure stop the check.

A separate required XCUITest opens a fresh loopback workspace in Mobile
Safari on the same simulator. Before loading Plainhand, XCTest taps an
explicitly labeled link on an isolated page with no application scripts.
The server records completion of that response separately. XCTest accepts
the link or button accessibility role across Safari tabs. If Safari
still shows the link after eight seconds it can tap that link once more.
The link opens the bare app URL. Only requests for that URL count toward
the reload check. On the disposable server only, a passive observer in
the early theme script reports readiness, trusted contact, release,
cancellation and click events to loopback. It reports only event categories and whether the
target was the primary setup button. It never reads field values.
XCTest allows one more tap on the unchanged first-job button only when
the dialog is absent and the current page reported readiness without a
contact. A delivered gesture or missing observation prevents the retry.
XCTest uses native `typeText`, checks the exact
name, reloads the same tab with the draft open, reopens the dialog and
checks the name again. When Safari hides its Reload button, XCTest sends
Command-R. Both paths require the original field to disappear and Home
to return before reopening the dialog. The
runner requires two document requests, a matching simulator ID and zero
jobs. XCTest launches Safari before SafariDriver starts. After a successful
preflight, both journeys run independently and both must pass.
The mobile journey checks Workspace both after navigation and after
reloading the route. The fresh document gets a new touch calibration.
For the Home Screen guide only, if a touch produces no events and the
target remains unobstructed at the same coordinates, SafariDriver tries
Element Click. If the calibration surface itself receives no contact,
the guide uses WebDriver Enter on its focused controls and reports guide
touch as unverified. Cancelled and partial touches still fail. All paths
require a trusted click on the intended button,
three visible guide steps and successful dismissal.
XCTest independently requires native taps to open and dismiss the guide
on the same simulator. WebDriver Enter cannot satisfy this touch check.
A browser edit cannot satisfy the native keyboard check.

No AI, cloud tenant, employer form or personal profile is needed.

| Environment | Evidence | Limits |
| --- | --- | --- |
| Linux Playwright WebKit | Compact iPhone, iPad and desktop layouts. Run `node qa/apple/webkit.mjs` after `npm ci` and `npx playwright install --with-deps webkit`. | [Playwright uses patched WebKit](https://playwright.dev/docs/browsers). Its [device descriptors](https://playwright.dev/docs/emulation) simulate input, dimensions and browser identity. |
| macOS Safari | Selenium sends browser requests to the runner's Apple SafariDriver. | Desktop Safari only. A runner configuration failure supplies no browser evidence. |
| iOS Simulator Safari | [Apple's simulator capability](https://webkit.org/blog/9395/webdriver-is-coming-to-safari-in-ios-13/) requests an iPhone. The test checks the reported platform and browser. | The macOS image must provide a usable simulator and permit automation. No actual Home Screen installation, real radios, iOS extension or physical device claim. |
| Actual iPhone and Android | J28 requires a separate human or device-lab trial across networks. | This remains LIMITED even when every simulator passes. |

[Standard GitHub-hosted runners for public repositories](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
are free under the current policy. Desktop Safari uses the
[macOS 15 image](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-arm64-Readme.md).
The iPhone job uses the [macOS 26 image](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md)
after SafariDriver timed out twice on Xcode 16.4 in [run 49172929832](https://github.com/akhan157/Plainhand/actions/runs/49172929832).
The [macOS 26 retry](https://github.com/akhan157/Plainhand/actions/runs/49174259945)
also timed out before any Plainhand checks ran. The workflow now runs a
Swift package test with parallel clones disabled. It checks the scheme's
available destinations up to four times, prefers iPhone 17 and otherwise
uses an available iPhone simulator. If two checks with the default Xcode
find no phone, it tries up to two other installed versions and keeps the
selected developer directory for XCTest and SafariDriver. If Xcode lists
destinations but none offers a phone, the hosted job requests the iOS
runtime once with `xcodebuild -downloadPlatform iOS` and repeats discovery.
A placeholder or a successful download alone cannot satisfy the check.
It verifies JavaScript execution in a WKWebView before SafariDriver requests
the exact simulator UUID reported by XCTest. The [first successful WebKit probe](https://github.com/akhan157/Plainhand/actions/runs/49174918700)
took 376 seconds, and both Safari connections timed out. In
[run 49201101443](https://github.com/akhan157/Plainhand/actions/runs/49201101443/job/151358636480)
the probe itself passed in 724 seconds, but the 14-minute step expired
before the runner confirmed the device ID. The 20-minute preflight now
includes startup, test execution, Xcode shutdown and ID validation.
The job allows
eight minutes to start connection attempts for that specific timeout. Only the Safari journey counts as browser evidence.
The workflow logs the OS, SDKs and driver version. A connection timeout
leaves the journey unverified and fails the job if the startup window expires. These are Apple
tools licensed for the Mac environment. The Linux machine does not need to
emulate Apple's OS. Recheck billing before switching to a private repository,
larger runners or substantial artifact storage.

The release report requires all three jobs, plus the existing product checks.
A failed, cancelled or missing Apple run blocks automated release approval.
Inspect the job log and the small Safari JSON records to distinguish missing
infrastructure from failed UI assertions. First validate on a PR. Never mark
an unavailable simulator as a pass. The existing Chromium PWA suite and Android
emulator continue independently.

## Open-source alternatives

| Option | Practical use and constraints |
| --- | --- |
| [Selenium](https://www.selenium.dev/documentation/webdriver/browsers/safari/) and [Apple WebDriver](https://developer.apple.com/documentation/webkit/testing-with-webdriver-in-safari) | First choice for the current web product. Browser automation alone cannot test SpringBoard, permission sheets or VoiceOver. |
| [Appium XCUITest](https://appium.github.io/appium-xcuitest-driver/latest/getting-started/system-requirements/) and [WebDriverAgent](https://github.com/appium/WebDriverAgent) | Suitable for native UI and browser transitions. Prefer an available Mac with Xcode. The [non-macOS guide](https://github.com/appium/appium-xcuitest-driver/blob/master/docs/guides/non-macos-hosts.md) allows limited Linux or Windows control of a real iOS 18+ device with preinstalled or externally managed WebDriverAgent. It cannot provide an iOS simulator on Linux. Check driver version and signing before a trial. |
| [Maestro](https://github.com/mobile-dev-inc/Maestro) and [Detox](https://github.com/wix/Detox) | Maestro supports simulator flows. Its current README excludes physical iOS. Detox fits instrumented React Native apps, while Plainhand currently ships a web app on iPhone. |
| [idb](https://github.com/facebook/idb), [libimobiledevice](https://libimobiledevice.org/), [go-ios](https://github.com/danielpaulus/go-ios), [pymobiledevice3](https://github.com/doronz88/pymobiledevice3), [iOS WebKit Debug Proxy](https://github.com/google/ios-webkit-debug-proxy) | Device management, debugging, device-lab integration and remote inspection. idb needs a Mac companion. The others can help Linux communicate with actual hardware. Test the exact OS version first. They do not provide modern Safari on Linux by themselves. |
| [touchHLE](https://github.com/touchHLE/touchHLE), [UTM](https://github.com/utmapp/UTM), [QEMU iPhone research](https://github.com/TrungNguyen1909/qemu-t8030/wiki) | touchHLE targets early iPhone software. Virtual machine hosts and experimental device emulation do not establish supported, repeatable modern iOS Safari coverage. No third-party OS images are needed for our chosen path. |
| [XCTest on Firebase](https://firebase.google.com/docs/test-lab/ios/get-started) and [snapshot testing](https://github.com/pointfreeco/swift-snapshot-testing) | Candidates for a future native app or browser extension host app. Native test bundles and device signing are separate from browser QA. |

## Hosted options before spending

Commercial terms can change. These are published offers, not approved accounts
or tested entitlements. Do not upload project artifacts or customer data to
a device service without authorization. Use a public fictional staging site
or a dedicated, restricted test deployment. A cloud phone cannot reach
the developer's loopback address.

1. **Physical hardware already available.** Borrow an authorized test device
   first. A manual Safari web test is free. [Apple Personal Team](https://developer.apple.com/support/compare-memberships/)
   also permits limited personal-device development from Xcode.
2. **Open-source programs.** [BrowserStack](https://www.browserstack.com/open-source)
   advertises Live, Automate and Percy, five users and five parallels for
   accepted projects. Request real iOS Safari access and confirm OSS eligibility.
   [TestMu AI, formerly LambdaTest](https://www.lambdatest.com/open-source)
   has an application process. Confirm which real devices and automations
   are included. Neither program was activated.
3. **Recurring free plans.** [Firebase Spark](https://firebase.google.com/docs/test-lab/usage-quotas-pricing)
   lists up to five physical and ten virtual test runs daily across targets.
   For iOS it expects an iOS test bundle, not a standalone URL. [Appetize](https://appetize.io/pricing)
   lists 30 minutes monthly for virtual devices. [Codemagic](https://codemagic.io/pricing/)
   advertises 500 free monthly build minutes for individuals. [Bitrise Hobby](https://bitrise.io/pricing)
   offers a free build environment. Confirm Mac availability and limits.
   A build minute does not buy physical-device evidence.
4. **Trials.** [AWS Device Farm](https://aws.amazon.com/device-farm/pricing/)
   currently advertises a limited-time 1,000 device minutes once, normally
   250, then USD 0.17 per device minute. Confirm account eligibility and
   avoid automatic overage. [Kobiton](https://www.kobiton.com/pricing/),
   [pCloudy](https://www.pcloudy.com/pricing/) and [HeadSpin](https://www.headspin.io/pricing)
   advertise trials. No recurring free real-iPhone entitlement was confirmed
   for those or [Sauce Labs](https://saucelabs.com/pricing).
5. **Paid fallback only with approval.** If physical device access is still
   missing, budget a one-off 30 device-minute AWS trial at standard rates
   (USD 5.10 before taxes if no credit applies), with a hard stop. Verify
   that Safari and the desired OS are available first. [Apple membership](https://developer.apple.com/programs/whats-included/)
   costs USD 99 per year in the US and is needed for [Safari extension distribution](https://developer.apple.com/safari/extensions/).
   [Xcode Cloud](https://developer.apple.com/xcode-cloud/) includes 25 monthly
   compute hours with membership. Neither is required for web QA.

## Physical acceptance checklist

Use the same commit as the release report and a disposable HTTPS workspace.
Record only OS and browser versions, build commit, pass/fail per step, and
redacted evidence. Never put account data or session details in a public PR.

1. On a real iPhone and Android phone, start signed out. Sign in with an
   authorized test account. Verify keyboard, rotation, zoom and screen reader
   navigation through setup. Use invented names and an owned practice form.
2. Install to the Home Screen and reopen from the icon. Verify whether a
   separate sign-in is needed. Save a correction and confirm it on another
   device. Check background, resume, force-close, reopen and offline guidance.
3. Switch from Wi-Fi to cellular and back. Verify reconnection, correct
   workspace identity and persistence without duplicate records.
4. Sign out. Reopen and use Back to check that private data stays hidden.
   Revoke the test session and remove the test installation. Keep J28 limited
   if either platform, network transition or sign-out result is missing.

Neither hosted simulation nor a cloud phone alone establishes carrier changes,
physical assistive technology, or unassisted novice success. Continue in-person
trials for those. The remaining live checks are tracked in the release matrix.
