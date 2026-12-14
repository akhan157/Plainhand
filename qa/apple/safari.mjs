// Project browser test for isolated GitHub-hosted macOS runners only.
// Request Apple's simulator explicitly. Never fall back to a connected phone.
import { Builder, By, until } from 'selenium-webdriver';
import safari from 'selenium-webdriver/safari.js';
import { writeFile } from 'node:fs/promises';
import { boundCommands, openSafariSession, simulatorId } from './session.mjs';
import { centerButton, buttonTarget } from './mobile-button.mjs';
import { activateGuide, calibrateTouch, canUseElementClick, tapAt, typeFocused } from './touch.mjs';
import { journey } from './journey.mjs';

const target = process.argv[2];
if (!['macos', 'ios'].includes(target) || process.platform !== 'darwin' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Error('Expected a hosted macOS runner and ios or macos.');
const mobile = target === 'ios';
const evidence = { target, commit: process.env.GITHUB_SHA, checks: [], result: 'unverified' };
const service = new safari.ServiceBuilder('/usr/bin/safaridriver').build();
let driver;
try {
  const options = new safari.Options();
  if (mobile) {
    if (!process.env.IOS_QA_DEVICE) throw new Error('Missing simulator name from the iOS preflight');
    evidence.requestedDevice = process.env.IOS_QA_DEVICE;
    options.set('safari:deviceUDID', simulatorId(process.env.IOS_QA_UDID));
    options.set('platformName', 'iOS');
    options.set('safari:useSimulator', true);
    options.set('safari:deviceType', 'iPhone');
  }
  const server = await service.start();
  driver = await openSafariSession(mobile, () => new Builder()
    .disableEnvironmentOverrides().usingServer(server).forBrowser('safari')
    .setSafariOptions(options).build(), evidence);
  boundCommands(driver.getExecutor(), command => {
    evidence.result = 'failed';
    evidence.stalledCommand = command;
    console.error('SafariDriver command stalled', command, evidence.checks, evidence.lastButton);
    return service.kill();
  });
  const caps = await driver.getCapabilities();
  evidence.platform = caps.get('platformName');
  evidence.browser = caps.get('browserName');
  evidence.version = caps.get('browserVersion');
  if (!/^safari$/i.test(evidence.browser) || !(mobile ? /^ios$/i : /^mac/i).test(evidence.platform)) {
    throw new Error('Unexpected SafariDriver platform');
  }
  evidence.result = 'failed';
  const locate = async by => driver.wait(until.elementIsVisible(await driver.wait(until.elementLocated(by), 15000)), 15000);
  const visible = selector => locate(By.css(selector));
  const hasDraft = () => driver.executeScript(() =>
    !!JSON.parse(sessionStorage.getItem('plainhand:session'))?.drafts?.['fast-track']?.name
  );
  const offsets = new Map();
  await journey({
    go: url => driver.get(url),
    reload: async screen => {
      console.log('Reloading', screen);
      if (screen === 'draft') evidence.draftBeforeReload = await hasDraft();
      await driver.navigate().refresh();
      if (screen === 'draft') evidence.draftAfterReload = await hasDraft();
      else offsets.clear();
    },
    button: async name => {
      console.log('Activating', name);
      const by = By.xpath(`//button[normalize-space(.)="${name}" or @aria-label="${name}"]`);
      const button = await locate(by);
      if (mobile) {
        evidence.lastButton = name;
        if (!(await driver.executeScript(buttonTarget, button)).ready) {
          await driver.executeScript(centerButton, button);
        }
        // A redundant probe on Workspace lost its touchstart after three
        // successful taps. Reuse calibration only for identical viewport geometry.
        // Every target still has to receive its own native click.
        const geometry = await driver.executeScript(() => {
          const v = window.visualViewport;
          return JSON.stringify([innerWidth, innerHeight, v?.width, v?.height,
            v?.offsetLeft, v?.offsetTop, v?.scale, devicePixelRatio]);
        });
        if (name === 'Done' && evidence.guideInput === 'webdriver-enter-after-no-contact') {
          evidence.touchOffset = null;
        } else {
          if (!offsets.has(geometry)) offsets.set(geometry, await calibrateTouch(driver, name));
          evidence.touchOffset = offsets.get(geometry);
        }
        let previous;
        await driver.wait(async () => {
          const point = await driver.executeScript(buttonTarget, button);
          evidence.buttonCenter = point;
          const stable = previous?.ready && point.ready && previous.x === point.x && previous.y === point.y;
          previous = point;
          return stable;
        }, 15000, 'Waiting for an unobstructed, stable button center');
        await driver.executeScript(element => {
          window.qaTap = [];
          for (const type of ['touchstart', 'pointerdown', 'mousedown', 'click']) {
            document.addEventListener(type, event => {
              window.qaTap.push({ type, x: event.clientX, y: event.clientY, tag: event.target.tagName, trusted: event.isTrusted, onButton: element.contains(event.target) });
            }, { once: true, capture: true });
          }
        }, button);
        const waitForClick = () => driver.wait(() => driver.executeScript(() =>
          window.qaTap.some(event => event.type === 'click' && event.trusted && event.onButton)
        ), 15000, 'Waiting for the native click on ' + name);
        if (evidence.touchOffset === null) {
          evidence.guideInput = 'webdriver-enter-after-no-contact';
          console.warn('::warning::No calibration contact. Checking the guide with WebDriver Enter. Guide touch unverified.');
          await activateGuide(driver, button, name);
          await waitForClick();
          return;
        }
        await tapAt(driver, evidence.buttonCenter, evidence.touchOffset);
        try {
          await waitForClick();
        } catch (error) {
          const current = await driver.executeScript(buttonTarget, button);
          const events = await driver.executeScript(() => window.qaTap);
          if (!canUseElementClick(name, error, events, current, evidence.buttonCenter)) throw error;
          evidence.guideInput = 'webdriver-element-click-after-no-contact';
          await button.click();
          await waitForClick();
        }
        return;
      }
      await button.click();
    },
    fill: async (selector, text) => {
      const input = await visible(selector);
      if (mobile) {
        // Programmatic autofocus alone may leave the iOS keyboard inactive.
        if (!(await driver.executeScript(buttonTarget, input)).ready) {
          await driver.executeScript(centerButton, input);
        }
        await tapAt(driver, await driver.executeScript(buttonTarget, input), evidence.touchOffset);
        await driver.wait(() => driver.executeScript(el => document.activeElement === el, input),
          15000, 'Waiting for input focus after native touch');
        await typeFocused(driver, input, text, evidence);
        if (evidence.controlAlsoDroppedKeys) {
          console.warn('::warning::SafariDriver dropped keystrokes in both fields. Keyboard entry unverified. Testing draft recovery with browser editing.');
        }
        return;
      }
      await input.sendKeys(text);
      await driver.wait(() => driver.executeScript((el, expected) => el.value === expected, input, text),
        15000, 'Waiting for Safari to enter the full name before reload');
    },
    value: async selector => driver.executeScript(el => el.value, await visible(selector)),
    visible,
    hidden: selector => driver.wait(async () => !(await driver.findElements(By.css(selector))).length, 15000),
    evaluate: fn => driver.executeScript(fn),
  }, mobile, evidence.checks);
  evidence.result = 'passed';
} catch (error) {
  if (mobile && driver && evidence.lastButton && !evidence.stalledCommand) {
    evidence.tap = await driver.executeScript(() => ({
      events: window.qaTap, dialog: !!document.querySelector('[role="dialog"]'),
      nameField: !!document.querySelector('#ft-name'),
      input: window.qaInput, focused: document.activeElement?.id === 'ft-name',
      length: document.querySelector('#ft-name')?.value.length,
    })).catch(() => null);
    console.log('Mobile tap diagnostics', JSON.stringify(evidence.tap));
  }
  throw error;
} finally {
  console.log(evidence);
  await writeFile('safari-' + target + '.json', JSON.stringify(evidence, null, 2));
  try { if (!evidence.stalledCommand) await driver?.quit(); } finally { await service.kill(); }
}
