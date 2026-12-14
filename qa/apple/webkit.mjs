// Fast, local WebKit coverage. The device descriptors simulate mobile browsers.
import assert from 'node:assert/strict';
import { webkit, devices } from 'playwright';
import { centerButton, buttonTarget } from './mobile-button.mjs';
import { journey } from './journey.mjs';

const browser = await webkit.launch();
try {
  for (const device of ['iPhone SE', 'iPad (gen 7)', 'Desktop Safari']) {
    if (!devices[device]) throw new Error('Missing Playwright device ' + device);
    const page = await browser.newPage(devices[device]);
    page.setDefaultTimeout(12000);
    // Exercise the real pressed CSS in isolation so the journey below
    // still uses a single touch for each product action.
    await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><button class="button primary">Try one job now</button>');
    await page.addStyleTag({ path: 'plainhand/web/css/app.css' });
    const target = page.locator('button');
    await target.hover();
    const before = await target.boundingBox();
    await page.mouse.down();
    const pressed = await target.boundingBox();
    await page.mouse.up();
    if (devices[device].isMobile) assert.deepEqual(pressed, before, device + ' button moved during press');
    else assert.equal(pressed.y - before.y, 1, 'Desktop press feedback changed');
    const checks = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await journey({
      go: url => page.goto(url),
      reload: () => page.reload(),
      button: async name => {
        const button = page.getByRole('button', { name, exact: true });
        if (!devices[device].isMobile) return button.click();
        await button.evaluate(centerButton);
        await button.tap({ trial: true });
        const point = await button.evaluate(buttonTarget);
        if (!point.ready) throw new Error(name + ' obscured by ' + point.hit);
        await button.tap();
      },
      fill: (selector, text) => page.locator(selector).fill(text),
      value: selector => page.locator(selector).inputValue(),
      visible: selector => page.locator(selector).waitFor(),
      hidden: selector => page.locator(selector).waitFor({ state: 'hidden' }),
      evaluate: fn => page.evaluate(fn),
    }, devices[device].isMobile, checks);
    if (errors.length) throw new Error(errors.join('\n'));
    console.log('WebKit emulation', device, checks);
    await page.close();
  }
} finally {
  await browser.close();
}
