// Connecting Claude and handing it one step, as a first-time user sees it. Claude is a real MCP
// client (startFakeClaude) talking to the real hosted MCP handler; no Postgres or Claude account.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { startHostedFixture, startFakeClaude } from './helpers/hosted-onboarding.mjs';
import { candidate } from '../plainhand/test-fixtures.mjs';
import { handoffPrompt, claudeNewChatUrl } from '../plainhand/web/ui/connect-data.mjs';
import { makeDocx } from './helpers/novice-resumes.mjs';

let app, claude;
test.beforeAll(async () => { app = await startHostedFixture(); });
test.afterAll(async () => { await app.close(); });
test.beforeEach(async ({ context }) => {
  for (const workspace of app.workspaces.values()) workspace.storage.files.clear();
  app.grants.value = null;
  app.clock.offset = 0;
  for (const id of [...app.scans.rows.keys()]) app.scans.rows.delete(id);
  await context.setExtraHTTPHeaders({ Cookie: '__Host-plainhand_session=alice' });
  // Anything that tries to reach Claude itself is answered locally.
  await context.route('https://claude.ai/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Claude (fixture)</title>' }));
  claude = await startFakeClaude(app.workspaces.get('alice'), { baseUrl: app.base, scans: app.scans });
});
test.afterEach(async () => { await claude.close(); });
const alice = () => app.workspaces.get('alice');
const nav = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name, exact: true });
const cleanAxe = async (page, scope) => {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']);
  const { violations } = await (scope ? builder.include(scope) : builder).analyze();
  expect(violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, detail: n.failureSummary })) }))).toEqual([]);
};
const saveProfile = async () => alice().saveProfile(candidate, (await alice().load()).revision);
// Open Claude from the handoff dialog and return the tab it opens.
async function openInClaude(page) {
  const popup = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Open in Claude', exact: true }).click();
  return popup;
}

test('Connect Claude: three numbered steps, the link in a large copy box, Claude’s own button names', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(app.base + '/#connections');
  await expect(page.getByRole('heading', { name: 'Connect Claude', exact: true })).toBeVisible();
  const steps = page.locator('.connect-steps > li');
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0).getByRole('heading')).toContainText('Copy this link');
  await expect(steps.nth(1).getByRole('heading')).toContainText('Add it in Claude');
  await expect(steps.nth(2).getByRole('heading')).toContainText('Connect and sign in');
  // The words on Claude's screens, so nobody has to guess which button is meant.
  for (const word of ['Customize', 'Connectors', 'Add custom connector', 'Plainhand', 'Add', 'Connect', 'Allow']) await expect(page.locator('.connect-steps')).toContainText(word);
  expect((await page.locator('.connect-steps').innerText()).replace(app.base + '/mcp', '')).not.toMatch(/MCP|OAuth|server|endpoint|connector URL/i); // plain words only
  await expect(page.locator('.link-box-text')).toHaveText(app.base + '/mcp');
  await page.getByRole('button', { name: 'Copy link' }).focus(); await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(app.base + '/mcp');
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Claude', exact: true })).toHaveAttribute('href', 'https://claude.ai');
  // Choosing the Claude steps is remembered as the candidate's AI; no plan question is asked.
  await expect.poll(async () => JSON.parse(await alice().read('data/plainhand/onboarding.json', 'null'))?.provider).toBe('claude');
  await expect(page.getByLabel('Your plan')).toHaveCount(0);
  await cleanAxe(page);
});

test('status flips to Connected by itself the first time Claude calls the connector', async ({ page }) => {
  await page.goto(app.base + '/#connections');
  await expect(page.getByText('Waiting for Claude…')).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toHaveCount(0);
  await page.evaluate(() => { window.__sameDocument = true; });
  const client = await claude.connect(); // Claude lists Plainhand's tools when the connector is added.
  await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 8000 });
  await expect(page.getByText(/^Claude has reached Plainhand\. It hasn’t done a step yet/)).toBeVisible();
  await expect(page.getByText('Waiting for Claude…')).toHaveCount(0);
  expect(await page.evaluate(() => window.__sameDocument === true)).toBe(true); // no reload, no refresh click
  const marker = JSON.parse(await alice().read('data/plainhand/connection-seen.json'));
  expect(marker.clientId).toBe('claude-fixture'); expect(marker.firstToolAt).toBeNull();
  // The first call that finishes is recorded as a step done.
  await claude.call(client, 'plainhand_workspace_digest');
  await expect(page.getByText('Claude has reached Plainhand and finished a step today.')).toBeVisible({ timeout: 12000 });
  await cleanAxe(page);
  await nav(page, 'Home').click();
  await expect(page.locator('.check-list li', { hasText: 'Claude connected' })).toContainText('✓');
});

test('another app connecting first is not shown as Claude, and the step dialog still asks to connect Claude', async ({ page }) => {
  const other = await startFakeClaude(alice(), { baseUrl: app.base, clientId: 'some-other-chat', kind: 'other' });
  try {
    const client = await other.connect();
    await other.call(client, 'plainhand_workspace_digest');
    await page.goto(app.base + '/#connections');
    await expect(page.getByText('Another app is connected to Plainhand, but Claude isn’t yet.')).toBeVisible();
    await expect(page.getByText('Waiting for Claude…')).toBeVisible();
    await expect(page.getByText('Connected', { exact: true })).toHaveCount(0);
    await nav(page, 'Home').click();
    await expect(page.locator('.check-list li', { hasText: 'Claude connected' })).toContainText('○');
  } finally { await other.close(); }
});

test('coming back: an old contact is a warning, removed access says to reconnect, neither is green', async ({ page }) => {
  const old = new Date(Date.now() - 20 * 86400000).toISOString();
  await alice().write('data/plainhand/connection-seen.json', JSON.stringify({ firstSeenAt: old, lastSeenAt: old, firstToolAt: old, lastToolAt: old, clientId: 'claude-fixture', clients: { claude: { firstSeenAt: old, lastSeenAt: old, firstToolAt: old, lastToolAt: old, lastOkAt: old, clientId: 'claude-fixture' } } }));
  app.grants.value = [{ kind: 'claude' }];
  await page.goto(app.base + '/#connections');
  await expect(page.getByText('Not heard from Claude lately')).toBeVisible();
  await expect(page.getByText(/Claude last reached Plainhand 20 days ago/)).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toHaveCount(0);
  // The person removed Plainhand's access: no live grant for Claude any more.
  app.grants.value = [];
  await page.reload();
  await expect(page.getByText('Claude isn’t connected any more')).toBeVisible();
  await expect(page.locator('.connect-steps')).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toHaveCount(0);
  await cleanAxe(page);
});

test('after connecting, each step shows one Open in Claude button with a short prefilled prompt', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await claude.connect();
  await page.goto(app.base + '/#jobs');
  await page.getByRole('button', { name: 'Add a job', exact: true }).click();
  await page.getByLabel('Company', { exact: true }).fill('Test Company');
  await page.getByLabel('Role', { exact: true }).fill('Engineer');
  await page.getByLabel('Job posting URL', { exact: true }).fill('https://example.com/jobs/1');
  await page.getByRole('button', { name: 'Save role', exact: true }).click();
  await page.getByRole('button', { name: 'Evaluate fit', exact: true }).click();
  const prompt = 'Use Plainhand to evaluate my fit for Engineer at Test Company.';
  await expect(page.getByRole('dialog', { name: 'Open in Claude' })).toBeVisible();
  await expect(page.locator('.handoff-prompt')).toHaveText(prompt);
  await expect(page.getByRole('link', { name: 'Open in Claude', exact: true })).toHaveAttribute('href', claudeNewChatUrl(prompt));
  expect(claudeNewChatUrl(prompt)).toBe('https://claude.ai/new?q=' + encodeURIComponent(prompt));
  // No ids, JSON, tool names or pasted job text in what the candidate sends.
  expect(prompt).not.toMatch(/ID|json|tool|https?:/i);
  const tab = await openInClaude(page);
  expect(tab.url()).toBe(claudeNewChatUrl(prompt));
  // The message is copied too, in case Claude opens with an empty box.
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(prompt);
  await expect(page.getByText('Waiting for Claude to start…')).toBeVisible();
  expect((await alice().load()).tasks.length).toBe(0); // the website starts nothing itself
  await cleanAxe(page, '[role=dialog]');
});

test('the result appears on the Plainhand page with no copying back', async ({ page }) => {
  await saveProfile();
  const client = await claude.connect();
  await page.goto(app.base + '/#profile');
  await page.getByRole('button', { name: 'Build my profile summary' }).click();
  await expect(page.locator('.handoff-prompt')).toHaveText('Use Plainhand to build my profile summary.');
  await openInClaude(page);
  await expect(page.getByText('Waiting for Claude to start…')).toBeVisible();
  // Claude does the work through Plainhand's tools; the candidate pastes nothing anywhere.
  const started = (await claude.call(client, 'start_task', { kind: 'interview' })).structuredContent;
  expect(started.status).toBe('step');
  await expect(page.getByText('Claude is working on it.')).toBeVisible({ timeout: 10000 });
  await expect(page.getByText(/Your AI chat is working/)).toBeVisible();
  const finished = (await claude.call(client, 'submit_step', { taskId: started.taskId, stepId: started.step.stepId, result: claude.answer(started.step) })).structuredContent;
  expect(finished.status).toBe('done');
  await expect(page.getByText('Done', { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Nothing was sent anywhere.')).toBeVisible();
  await cleanAxe(page);
  await page.getByRole('button', { name: 'Review it on your profile' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await alice().load()).understanding).toBeTruthy();
});

test('clear message when Claude is not connected yet, with a way forward', async ({ page }) => {
  await page.goto(app.base + '/#profile');
  await saveProfile(); await page.reload();
  await page.getByRole('button', { name: 'Build my profile summary' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect Claude first' });
  await expect(dialog).toContainText('Claude isn’t connected yet');
  await cleanAxe(page);
  await dialog.getByRole('button', { name: 'Connect Claude' }).click();
  await expect(page.getByRole('heading', { name: 'Connect Claude', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('after a wait with no word from Claude, the connect page opens the likely fixes', async ({ page }) => {
  await page.clock.install();
  await page.goto(app.base + '/#connections');
  const noButton = page.locator('details', { hasText: 'I can’t find “Add custom connector”' });
  await expect(noButton).not.toHaveAttribute('open', '');
  await page.clock.fastForward(46000);
  await expect(noButton).toHaveAttribute('open', '');
  // Free plan, Team or Enterprise admin, and phone limits are each named.
  await expect(noButton).toContainText('Free plan');
  await expect(noButton).toContainText('one custom connector');
  await expect(noButton).toContainText('Team or Enterprise');
  await expect(noButton).toContainText('Owner');
  await expect(noButton).toContainText('phone apps can’t add');
  await expect(page.locator('details', { hasText: 'Claude says it can’t connect to Plainhand' })).toHaveAttribute('open', '');
  // Every other case has its own entry, in plain words.
  await expect(page.locator('.connect-problems')).toContainText('turn Plainhand on');
  await expect(page.locator('.connect-problems')).toContainText('Plainhand needs me to sign in again');
  await expect(page.locator('.connect-problems')).toContainText('Customize → Connectors, click Plainhand, then Connect');
  await page.getByText('Using Claude through work or school?', { exact: true }).click();
  await expect(page.locator('.connect-problems .chat-request')).toContainText(app.base + '/mcp');
  await expect(page.locator('.connect-problems .chat-request')).toContainText('Organization settings');
  await cleanAxe(page);
});

test('connector added but not switched on in the chat: the dialog says exactly where to click', async ({ page }) => {
  await saveProfile();
  await claude.connect();
  await page.clock.install();
  await page.goto(app.base + '/#profile');
  await page.getByRole('button', { name: 'Build my profile summary' }).click();
  await openInClaude(page);
  await expect(page.getByText('Claude hasn’t contacted Plainhand yet')).toHaveCount(0);
  await page.clock.fastForward(61000);
  const help = page.locator('.handoff-status .notice');
  await expect(help).toContainText('Claude hasn’t contacted Plainhand yet');
  await expect(help).toContainText('Press Enter in Claude to send the message');
  await expect(help).toContainText('Click the + at the lower left of the message box, then Connectors, and turn Plainhand on');
  await expect(help).toContainText('can’t find Plainhand, or asks you to sign in again');
  await cleanAxe(page);
});

test('a task that stops shows what happened in plain words and keeps the way to try again', async ({ page }) => {
  await saveProfile();
  const client = await claude.connect();
  await page.goto(app.base + '/#profile');
  await page.getByRole('button', { name: 'Build my profile summary' }).click();
  await openInClaude(page);
  const started = (await claude.call(client, 'start_task', { kind: 'interview' })).structuredContent;
  await expect(page.getByText('Claude is working on it.')).toBeVisible({ timeout: 10000 });
  await alice().mutate(state => { Object.assign(state.tasks.find(t => t.id === started.taskId), { status: 'failed', message: 'The posting could not be read.' }); });
  const failed = page.getByText('That didn’t finish');
  await expect(failed).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.handoff-status')).toContainText('The posting could not be read.');
  await expect(page.locator('.handoff-status')).toContainText('saved work is kept');
  await expect(page.getByRole('link', { name: 'Open in Claude', exact: true })).toBeVisible();
});

test('prompt wording: short, plain, names the role, never carries pasted text or technical words', () => {
  const job = { id: 'abc', company: 'Acme', title: 'Engineer' };
  expect(handoffPrompt('standard')).toBe('Use Plainhand to draft my master resume.');
  expect(handoffPrompt('interview')).toBe('Use Plainhand to build my profile summary.');
  expect(handoffPrompt('discover')).toBe('Use Plainhand to find new roles from my job sources.');
  expect(handoffPrompt('evaluate', job, {}, [job])).toBe('Use Plainhand to evaluate my fit for Engineer at Acme.');
  expect(handoffPrompt('prepare', job, {}, [job])).toBe('Use Plainhand to prepare my application for Engineer at Acme.');
  expect(handoffPrompt('revise', job, { request: 'Make it  shorter' }, [job])).toBe('Use Plainhand to revise my application for Engineer at Acme: Make it shorter');
  expect(handoffPrompt('revise', null, { request: 'Shorter letter' })).toBe('Use Plainhand to revise my master resume: Shorter letter');
  // Two saved copies of one role are told apart by their ID, and only then.
  expect(handoffPrompt('evaluate', job, {}, [job, { ...job, id: 'def' }])).toContain('(Plainhand job ID abc)');
  expect(handoffPrompt('revise', job, { request: 'x'.repeat(5000) }, [job]).length).toBeLessThan(800);
});

test('a photo of a resume: asked first, read by the person\'s own Claude, shown to check, saved only by them', async ({ page }) => {
  const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
  // Not connected yet: no dead end, and nothing is sent.
  await page.goto(app.base + '/#profile');
  await page.locator('#resume-file').setInputFiles({ name: 'resume.png', mimeType: 'image/png', buffer: photo });
  await expect(page.getByText(/Claude isn’t connected yet\. Connect Claude/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Claude' })).toBeVisible();
  expect([...app.scans.rows.values()].filter(row => row.content)).toEqual([]);
  // Connected: the same file asks before anything leaves.
  const client = await claude.connect();
  await page.reload();
  await page.locator('#resume-file').setInputFiles({ name: 'resume.png', mimeType: 'image/png', buffer: photo });
  await expect(page.getByText('This is a picture of a resume')).toBeVisible();
  await expect(page.getByText(/sends the file to your own Claude chat/)).toBeVisible();
  // The consent states what really happens to the file, including the host's own backups.
  await expect(page.getByText(/keeps the file only until Claude has read it.*within an hour.*daily clean-up deletes it: normally within 25 hours of when you added it, or later if a clean-up runs late or fails.*never part of Plainhand’s own backups.*own backups for up to 7 days/)).toBeVisible();
  expect([...app.scans.rows.values()].filter(row => row.content)).toEqual([]);
  await page.getByRole('button', { name: 'Read it with Claude' }).click();
  const link = page.getByRole('link', { name: 'Open in Claude', exact: true });
  const code = await scanCodeOn(page);
  await expect(link).toHaveAttribute('href', claudeNewChatUrl(`Use Plainhand to read my scanned resume. Scan code: ${code}`));
  await expect(page.getByText('Waiting for Claude…')).toBeVisible();
  await cleanAxe(page);
  // Claude, through the connector: looks at the picture, sends back the words.
  // Without the code from the message, nothing is read.
  expect((await client.callTool({ name: 'read_scanned_resume', arguments: {} })).isError).toBe(true);
  const read = await claude.call(client, 'read_scanned_resume', { scanId: code });
  expect(read.content.some(part => part.type === 'image')).toBe(true);
  await claude.call(client, 'save_scanned_resume_text', { scanId: read.structuredContent.scanId, text: 'Lena Fischer\nlena.fischer@example.com\nEXPERIENCE\nDental Hygienist, Northside Family Dental' });
  await expect(page.locator('#profile-resume')).toHaveValue(/Dental Hygienist, Northside Family Dental/, { timeout: 12000 });
  await expect(page.getByText(/Claude copied this from your file/).first()).toBeVisible();
  expect([...app.scans.rows.values()].filter(row => row.content)).toEqual([]); // deleted once read
  expect((await alice().load()).profile.resume || '').not.toMatch(/Dental Hygienist/); // not saved until the person saves
});

test('a Word resume is read on the hosted site too', async ({ page }) => {
  await page.goto(app.base + '/#profile');
  await page.locator('#resume-file').setInputFiles({ name: 'resume.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: makeDocx(['Riley Example', ['Analyst, Example Labs', '2021 – Present'], 'Built reports for the finance team.']) });
  await expect(page.locator('#profile-resume')).toHaveValue(/Analyst, Example Labs/);
});

test('Workspace lists connected apps by what they are, and Disconnect really disconnects Claude', async ({ page }) => {
  const client = await claude.connect();
  await claude.call(client, 'plainhand_workspace_digest');
  app.grants.value = [
    { grantId: '11111111-1111-4111-8111-111111111111', kind: 'claude', clientName: 'Claude', createdAt: '2026-12-01T10:00:00Z', lastUsedAt: new Date().toISOString() },
    { grantId: '22222222-2222-4222-8222-222222222222', kind: 'other', clientName: 'Claude', createdAt: '2026-12-02T10:00:00Z', lastUsedAt: null },
  ];
  await page.goto(app.base + '/#workspace');
  const card = page.getByRole('region', { name: 'Connected apps' });
  await expect(card.getByText('Claude', { exact: true })).toBeVisible();
  // An app that names itself Claude but is not Claude is labelled for what it is.
  await expect(card.getByText('Another app (calls itself “Claude”)')).toBeVisible();
  await cleanAxe(page, '#connected-apps-title');
  await card.locator('li', { hasText: /^Claude/ }).getByRole('button', { name: 'Disconnect' }).click();
  await expect(card.getByText('Claude', { exact: true })).toHaveCount(0);
  await page.goto(app.base + '/#connections');
  await expect(page.getByText('Claude isn’t connected any more')).toBeVisible();
});

// What Claude receives: the scan code in the message the page opens Claude with.
async function scanCodeOn(page) {
  const href = await page.getByRole('link', { name: 'Open in Claude', exact: true }).getAttribute('href');
  const code = decodeURIComponent(new URL(href).searchParams.get('q')).match(/Scan code: ([0-9a-f-]{36})$/)?.[1];
  expect(code).toBeTruthy();
  return code;
}
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
async function startScan(page, name = 'resume.png') {
  await page.goto(app.base + '/#profile');
  await page.locator('#resume-file').setInputFiles({ name, mimeType: 'image/png', buffer: PHOTO });
  await page.getByRole('button', { name: 'Read it with Claude' }).click();
  await expect(page.getByText('Waiting for Claude…')).toBeVisible();
}

test('two tabs: the newer file wins, the older tab says so, and Claude’s late reply for the older file lands nowhere', async ({ page, context }) => {
  const client = await claude.connect();
  await startScan(page, 'first.png');
  const firstId = await scanCodeOn(page);
  // Claude, opened from the first tab, reads its page before the second tab starts.
  expect((await claude.call(client, 'read_scanned_resume', { scanId: firstId })).structuredContent.scanId).toBe(firstId);
  const second = await context.newPage();
  await startScan(second, 'second.png');
  const secondId = await scanCodeOn(second);
  // The first tab hears that it was set aside, without a reload.
  await expect(page.getByText(/You started reading another file \(maybe in another tab\), so this one was set aside and deleted\./)).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('button', { name: 'Read it with Claude again' })).toBeVisible();
  // The chat opened for the first file cannot read the second one, nor save for the first.
  const stale = await client.callTool({ name: 'read_scanned_resume', arguments: { scanId: firstId } });
  expect(stale.isError).toBe(true);
  expect(stale.content.some(part => part.type === 'image')).toBe(false);
  const late = await client.callTool({ name: 'save_scanned_resume_text', arguments: { scanId: firstId, text: 'TEXT FROM THE FIRST FILE' } });
  expect(late.isError).toBe(true);
  // Claude reads the current one: only the second tab gets its text.
  const current = await claude.call(client, 'read_scanned_resume', { scanId: secondId });
  expect(current.structuredContent.scanId).toBe(secondId);
  await claude.call(client, 'save_scanned_resume_text', { scanId: secondId, text: 'TEXT FROM THE SECOND FILE' });
  await expect(second.locator('#profile-resume')).toHaveValue(/TEXT FROM THE SECOND FILE/, { timeout: 12000 });
  await page.waitForTimeout(4000);
  await expect(page.locator('#profile-resume')).not.toHaveValue(/TEXT FROM/);
  await second.close();
});

test('cancel: if deleting fails the person is told and can press it again; then the file is gone', async ({ page }) => {
  await claude.connect();
  await startScan(page);
  const cancel = app.scans.cancel;
  app.scans.cancel = async () => { throw new Error('database unavailable'); };
  try {
    await page.getByRole('button', { name: 'Cancel and delete the file' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Plainhand could not delete the file just now. Press Cancel again in a moment.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel and delete the file' })).toBeEnabled();
    expect([...app.scans.rows.values()].filter(row => row.content).length).toBe(1);
  } finally { app.scans.cancel = cancel; }
  await page.getByRole('button', { name: 'Cancel and delete the file' }).click();
  await expect(page.getByText('This is a picture of a resume')).toHaveCount(0);
  expect([...app.scans.rows.values()].filter(row => row.content)).toEqual([]);
});

test('abandoned: an hour passes with nobody back; the file is deleted and the page says what happened', async ({ page }) => {
  const client = await claude.connect();
  await startScan(page);
  const code = await scanCodeOn(page);
  app.clock.offset = 61 * 60 * 1000;
  // Nobody touches anything: the daily job runs.
  await app.scans.sweep();
  expect([...app.scans.rows.values()].filter(row => row.content)).toEqual([]);
  await expect(page.getByText('Claude didn’t read this file within an hour, so Plainhand deleted it. Import it again to try once more.')).toBeVisible({ timeout: 10000 });
  const late = await client.callTool({ name: 'read_scanned_resume', arguments: { scanId: code } });
  expect(late.isError).toBe(true);
  expect(late.content.some(part => part.type === 'image')).toBe(false);
});
