// Project browser test for isolated GitHub-hosted macOS runners only.
// Request Apple's simulator explicitly. Never fall back to a connected phone.
import { Builder, By, until } from 'selenium-webdriver';
import safari from 'selenium-webdriver/safari.js';
import { writeFile } from 'node:fs/promises';
import { openSafariSession, simulatorId } from './session.mjs';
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
  await journey({
    go: url => driver.get(url),
    reload: () => driver.navigate().refresh(),
    button: async name => {
      const by = By.xpath(`//button[normalize-space(.)="${name}" or @aria-label="${name}"]`);
      await (await locate(by)).click();
    },
    fill: async (selector, text) => (await visible(selector)).sendKeys(text),
    value: async selector => (await visible(selector)).getAttribute('value'),
    visible,
    hidden: selector => driver.wait(async () => !(await driver.findElements(By.css(selector))).length, 15000),
    evaluate: fn => driver.executeScript(fn),
  }, mobile, evidence.checks);
  evidence.result = 'passed';
} finally {
  console.log(evidence);
  await writeFile('safari-' + target + '.json', JSON.stringify(evidence, null, 2));
  try { await driver?.quit(); } finally { await service.kill(); }
}
