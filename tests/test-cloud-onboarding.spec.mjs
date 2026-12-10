import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { startBrowserCoverage, flushBrowserCoverage } from './helpers/browser-coverage.mjs';
import { startHostedFixture, textPdf } from './helpers/hosted-onboarding.mjs';
import { createPlainhand } from '../plainhand-server.mjs';
import { fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
let app;
test.beforeAll(async () => { app = await startHostedFixture(); });
test.afterAll(async () => { await app.close(); });
// Chromium V8 coverage when PLAINHAND_BROWSER_COVERAGE is set; otherwise these do nothing.
test.beforeEach(async ({ context }) => { await startBrowserCoverage(context, 'cloud-onboarding'); });
test.afterEach(async ({ context }) => { await flushBrowserCoverage(context); });
test.beforeEach(async ({ context }) => { for (const workspace of app.workspaces.values()) workspace.storage.files.clear(); await context.setExtraHTTPHeaders({ Cookie: '__Host-plainhand_session=alice' }); });
const nav = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name, exact: true });
const cleanAxe = async page => {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, detail: n.failureSummary })) }))).toEqual([]);
};
test('first run: PDF preview, explicit save, targets, AI plan, actionable route; keyboard and axe', async ({ page }) => {
  let events = 0; page.on('request', r => { if (r.url().includes('/api/events')) events++; });
  await page.goto(app.base);
  await page.getByRole('heading', { name: 'Get started', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Continue setup' }).focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '1. Review your resume' })).toBeFocused();
  await page.getByLabel('Full name', { exact: true }).fill('Candidate Example');
  const importResponse = page.waitForResponse(r => r.url().endsWith('/api/resume/import'));
  await page.getByLabel('Upload a PDF').setInputFiles({ name: 'resume.pdf', mimeType: 'application/pdf', buffer: textPdf() });
  const imported = await importResponse; expect(imported.status(), await imported.text()).toBe(200);
  await expect(page.getByLabel('Resume text')).toHaveValue(/Candidate supplied resume/);
  expect((await app.workspaces.get('alice').load()).profile.resume).toBe('');
  await cleanAxe(page);
  await page.getByRole('button', { name: 'Save resume', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '2. Choose your target roles' })).toBeFocused();
  await page.getByLabel('Target roles', { exact: true }).fill('Mechanical engineer, Manufacturing engineer');
  await page.getByRole('button', { name: 'Save target roles' }).click();
  await expect(page.getByRole('heading', { name: '3. Connect Claude' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
  await expect(page.getByText('Waiting for Claude…')).toBeVisible();
  await cleanAxe(page);
  await nav(page, 'Home').click();
  await expect(page.getByText('2 of 3 steps complete', { exact: true })).toBeVisible();
  await page.waitForTimeout(5200); expect(events).toBe(0);
  expect((await app.workspaces.get('alice').load()).profile.roles).toContain('Mechanical engineer');
});
test('importing a resume fills an empty name from its header and keeps a typed one', async ({ page }) => {
  const resume = Buffer.from('Riley Example\nSpringfield, IL | (555) 010-0123 | riley.example@example.com\n\nEXPERIENCE\nAnalyst, Test Co  2022 - 2024\n');
  await page.goto(app.base);
  await page.getByRole('button', { name: 'Continue setup' }).click();
  const name = page.getByLabel('Full name', { exact: true });
  await expect(name).toHaveValue('');
  await page.getByLabel('Upload a PDF').setInputFiles({ name: 'resume.txt', mimeType: 'text/plain', buffer: resume });
  await expect(page.getByLabel('Resume text')).toHaveValue(/EXPERIENCE/);
  await expect(name).toHaveValue('Riley Example');
  // A name the candidate changed is never overwritten by a later import.
  await name.fill('Riley E. Example');
  const second = page.waitForResponse(r => r.url().endsWith('/api/resume/import'));
  await page.getByLabel('Upload a PDF').setInputFiles({ name: 'resume.txt', mimeType: 'text/plain', buffer: resume });
  await second;
  await expect(page.getByLabel('Upload a PDF')).toBeEnabled();
  await expect(name).toHaveValue('Riley E. Example');
  expect((await app.workspaces.get('alice').load()).profile.name).toBe('');
});
test('cloud hides local features and offers copyable requests; export/delete/help stay accessible', async ({ page }) => {
  await page.goto(app.base);
  await expect(nav(page, 'Get started')).toBeVisible();
  for (const name of ['Campaigns', 'Insights', 'AI usage']) await expect(nav(page, name)).toHaveCount(0);
  await nav(page, 'Connections').click();
  await expect(page.getByRole('heading', { name: 'Connect Claude', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
  await expect(page.getByText('Checking your installed agents…')).toHaveCount(0);
  await nav(page, 'Workspace').click();
  await expect(page.getByRole('button', { name: 'Export workspace' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Delete my account' })).toBeVisible();
  await expect(page.getByText('Local CAPTCHA handling', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Open from anywhere' })).toHaveCount(0);
  await nav(page, 'Jobs').click();
  await page.getByRole('button', { name: 'Add a job', exact: true }).click();
  await page.getByLabel('Company', { exact: true }).fill('Test Company');
  await page.getByLabel('Role', { exact: true }).fill('Engineer');
  await page.getByLabel('Job posting URL', { exact: true }).fill('https://example.com/jobs/1');
  await page.getByRole('button', { name: 'Save role', exact: true }).click();
  await page.getByRole('button', { name: 'Evaluate fit', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Connect Claude first' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Claude' })).toBeVisible();
  await expect(page.getByText(/@Plainhand/)).toHaveCount(0);
  expect((await app.workspaces.get('alice').load()).tasks.length).toBe(0);
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close panel' }).click();
  await nav(page, 'Get help').click();
  await page.getByLabel('What were you trying to do?').fill('I need help connecting my AI.');
  await page.getByRole('button', { name: 'Send help request' }).click();
  await expect(page.getByText(/Help request saved/)).toBeVisible();
  const files = await app.workspaces.get('alice').list('data/plainhand/help');
  const help = JSON.parse(await app.workspaces.get('alice').read('data/plainhand/help/' + files[0]));
  expect(Object.keys(help).sort()).toEqual(['at', 'email', 'errorIds', 'id', 'message', 'screen', 'status']);
});
test('the beta backup note shows until the owner confirms backups, then hides on Home and Workspace', async ({ page }) => {
  const note = page.locator('.hosted-beta');
  await page.goto(app.base);
  await expect(note).toContainText("Automatic cloud backups aren't turned on yet");
  await nav(page, 'Workspace').click();
  await expect(note).toBeVisible();
  app.env.PLAINHAND_BACKUPS_CONFIRMED = 'yes';
  try {
    await page.goto(app.base);
    await expect(nav(page, 'Get started')).toBeVisible();
    await expect(note).toHaveCount(0);
    await nav(page, 'Workspace').click();
    await expect(page.getByRole('button', { name: 'Export workspace' })).toBeVisible();
    await expect(note).toHaveCount(0);
  } finally { delete app.env.PLAINHAND_BACKUPS_CONFIRMED; }
});
test('phone guidance and work/school admin fallback remain honest', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(app.base + '/#connections');
  await expect(page.getByText(/Do the three steps on a computer/)).toBeVisible();
  await page.getByText('Using Claude through work or school?', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copy message', exact: true })).toBeVisible();
  await page.getByText('Using ChatGPT instead?', { exact: true }).click();
  await page.getByLabel('Your plan', { exact: true }).selectOption('Work or school');
  await page.getByRole('button', { name: 'Continue with this plan' }).click();
  await page.getByText('I cannot find this option', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copy message for admin' })).toBeVisible();
  await cleanAxe(page);
});
test('local app keeps EventSource, local navigation and CLI connections', async ({ page }) => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-onboarding-local-'));
  const local = await createPlainhand({ root, providers: fixtureProviders });
  await new Promise(resolve => local.server.listen(0, '127.0.0.1', resolve));
  try {
    let events = 0; page.on('request', r => { if (r.url().includes('/api/events')) events++; });
    await page.goto(`http://127.0.0.1:${local.server.address().port}`);
    await expect(nav(page, 'Campaigns')).toBeVisible(); await expect(nav(page, 'Insights')).toBeVisible();
    await nav(page, 'Connections').click();
    await expect(page.getByRole('button', { name: 'Check and use', exact: true })).toBeVisible();
    expect(events).toBeGreaterThan(0); await expect(page.getByText('On this computer', { exact: true })).toBeVisible();
    await page.route('**/api/update/check', async route => {
      expect(route.request().method()).toBe('GET');
      await route.fulfill({ json: { kind: 'checkout', version: '1.1.2', latest: 'v1.2.0', updateAvailable: true } });
    });
    await nav(page, 'Settings').click();
    await page.getByRole('button', { name: 'Check local release' }).click();
    await expect(page.getByText('Plainhand 1.2.0 is available.')).toBeVisible();
    await expect(page.getByText('npm run update', { exact: true })).toBeVisible();

  } finally { await page.close(); await local.close(); await rm(root, { recursive: true, force: true }); }
});
test('public privacy, terms, support and sign-in links work without a session and pass axe', async ({page,context}) => {
  await context.setExtraHTTPHeaders({});
  for (const [route,title] of [['/privacy','Privacy'],['/terms','Terms'],['/support','Support'],['/signin','Sign in to Plainhand']]) {
    const response=await page.goto(app.base+route);expect(response.status()).toBe(200);
    await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();await cleanAxe(page);
    for(const name of ['Home','Privacy','Terms','Support'])await expect(page.getByRole('link',{name,exact:true})).toBeVisible();
  }
});
test('signed-out landing page renders cleanly without errors and passes axe', async ({ page, context }) => {
  await context.setExtraHTTPHeaders({});
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('response', res => { if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`); });
  const response = await page.goto(app.base + '/');
  expect(response.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: /Your job applications/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Install on your computer' }).first()).toHaveAttribute('href', '#install');
  await page.getByRole('tab', { name: 'Cover letter', exact: true }).click();
  await expect(page.getByText('Dear Northstar Robotics hiring team,')).toBeVisible();
  await cleanAxe(page);
  expect(errors).toEqual([]);
});

test('the public Android App Links statement names the release signing certificate', async ({ request }) => {
  const response = await request.get(app.base + '/.well-known/assetlinks.json');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/json');
  expect(await response.json()).toEqual([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'org.plainhand.app',
      sha256_cert_fingerprints: ['22:12:D5:5A:59:09:A3:73:0D:31:92:26:29:1B:5E:C2:5F:52:4E:2B:29:05:C8:75:E0:1F:D5:66:6D:A4:5A:7F'],
    },
  }]);
});

test('the Android update card checks for a release and opens it only when asked', async ({ page }) => {
  await page.addInitScript(() => {
    window.updateActions = [];
    window.Capacitor = {
      getPlatform: () => 'android',
      isPluginAvailable: name => name === 'AndroidUpdates',
      Plugins: {
        AndroidUpdates: {
          check: async () => {
            window.updateActions.push('check');
            return { status: 'available', installedVersion: '1.1.2', version: '1.2.0' };
          },
          openRelease: async () => window.updateActions.push('open'),
        },
      },
    };
  });
  await page.goto(app.base + '/#workspace');
  await page.getByRole('button', { name: 'Check for updates' }).click();
  await expect(page.getByText('Android version 1.2.0 is available.')).toBeVisible();
  expect(await page.evaluate(() => window.updateActions)).toEqual(['check']);
  await page.getByRole('button', { name: 'Open GitHub release' }).click();
  expect(await page.evaluate(() => window.updateActions)).toEqual(['check', 'open']);
});

test('local startup announces an available release and Later only dismisses that version', async ({ page }) => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-local-release-'));
  const local = await createPlainhand({ root, providers: fixtureProviders, releaseNotices: true });
  await new Promise(resolve => local.server.listen(0, '127.0.0.1', resolve));
  try {
    let release = { kind: 'checkout', version: '1.1.2', latest: 'v1.1.2', updateAvailable: false };
    await page.route('**/api/update/check', route => {
      expect(route.request().method()).toBe('GET');
      return route.fulfill({ json: release });
    });
    const load = async () => {
      const checked = page.waitForResponse(response => response.url().endsWith('/api/update/check'));
      await page.goto(`http://127.0.0.1:${local.server.address().port}/#workspace`);
      await checked;
    };
    const notice = page.getByLabel('Local release update');
    await load();
    await expect(page.getByRole('heading', { name: 'Local app updates' })).toBeVisible();
    await expect(notice).toHaveCount(0);

    release = { ...release, latest: 'v1.2.0', updateAvailable: true };
    await page.reload();
    await expect(notice).toContainText('Plainhand 1.2.0 is available.');
    await expect(notice.getByRole('button', { name: 'Update & restart' })).toBeVisible();
    await notice.getByRole('button', { name: 'Later' }).click();
    await expect(notice).toHaveCount(0);
    const checked = page.waitForResponse(response => response.url().endsWith('/api/update/check'));
    await page.reload();
    await checked;
    await expect(notice).toHaveCount(0);
    await page.getByRole('button', { name: 'Check local release' }).click();
    await expect(page.getByText('Plainhand 1.2.0 is available.', { exact: true })).toBeVisible();
    await expect(page.getByText('npm run update', { exact: true })).toBeVisible();

    release = { ...release, kind: 'installer', latest: 'v1.2.1' };
    await page.reload();
    await expect(notice).toContainText('Plainhand 1.2.1 is available.');
    await expect(notice.getByRole('button', { name: 'Update & restart' })).toBeVisible();
    await page.getByRole('button', { name: 'Check local release' }).click();
    await expect(page.getByText('plainhand update', { exact: true })).toBeVisible();
  } finally {
    await page.close();
    await local.close();
    await rm(root, { recursive: true, force: true });
  }
});
// The intermittent "Evaluate fit" timeout: Add a job merged each keystroke into a stale copy
// of the form, so a quick second field wiped the first; the empty field then made leaving
// the link start a lookup that disabled Save under the person's click.
test('Add a job keeps every field typed quickly, and Save pressed straight from the link saves once the posting is read', async ({ page }) => {
  await page.route('**/api/jobs/lookup', async route => { await new Promise(resolve => setTimeout(resolve, 800)); await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ found: true, company: 'Looked Up Co', title: 'Looked Up Role', location: 'Boston, MA' }) }); });
  await page.goto(app.base + '/#jobs');
  await page.getByRole('button', { name: 'Add a job', exact: true }).click();
  // Two fields changed in the same moment (autofill, a paste, fast typing): both stay.
  await page.evaluate(() => {
    const field = label => [...document.querySelectorAll('label')].find(l => l.textContent.trim() === label).control;
    for (const [label, value] of [['Company', 'Quick Co'], ['Role', 'Quick Engineer']]) { const input = field(label); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await expect(page.getByLabel('Company', { exact: true })).toHaveValue('Quick Co');
  await expect(page.getByLabel('Role', { exact: true })).toHaveValue('Quick Engineer');
  await page.getByLabel('Company', { exact: true }).fill('');
  await page.getByLabel('Role', { exact: true }).fill('');
  // Only the link, then Save at once: the press that leaves the link field is not swallowed.
  await page.getByLabel('Job posting URL', { exact: true }).fill('https://boards.greenhouse.io/acme/jobs/1234');
  await page.getByRole('button', { name: 'Save role', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Evaluate fit', exact: true })).toBeVisible({ timeout: 10000 });
  const saved = (await app.workspaces.get('alice').load()).jobs;
  expect(saved.map(job => [job.company, job.title])).toEqual([['Looked Up Co', 'Looked Up Role']]);
});
test('the hosted site reads company and role from a posting link too', async () => {
  const response = await app.request('/api/jobs/lookup', { data: { url: 'https://example.com/jobs/1' } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ found: false, company: '', title: '', location: '' });
});
// Second half of the same flake: the dialog focused its first field a moment after it
// appeared, taking focus from a field the person had already clicked, so "Test Company"
// was typed into the link box.
test('a dialog never moves focus away from a field the person already chose', async ({ page }) => {
  await page.goto(app.base + '/#jobs');
  await page.getByRole('button', { name: 'Add a job', exact: true }).waitFor();
  const kept = await page.evaluate(() => new Promise(resolve => {
    // Focus Company the instant it exists, before the dialog's own effects run.
    const observer = new MutationObserver(() => { const company = document.getElementById('job-company'); if (company) { observer.disconnect(); company.focus(); setTimeout(() => resolve(document.activeElement?.id), 300); } });
    observer.observe(document.body, { childList: true, subtree: true });
    [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Add a job').click();
  }));
  expect(kept).toBe('job-company');
  await page.keyboard.type('Typed Co');
  await expect(page.getByLabel('Company', { exact: true })).toHaveValue('Typed Co');
  await expect(page.getByLabel('Job posting URL', { exact: true })).toHaveValue('');
});
