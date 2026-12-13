import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';
import { createPlainhand } from '../plainhand-server.mjs';
import { Workspace } from '../plainhand/store.mjs';
import { AnswerBank } from '../plainhand/answer-bank.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';
import { fixtureApplicationBrowser } from '../plainhand/test-browser-fixture.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'plainhand-ui-'));
const shots = process.env.PLAINHAND_UI_OUTPUT || await mkdtemp(path.join(tmpdir(), 'plainhand-ui-evidence-'));
await mkdir(shots, { recursive: true });
console.log(`Browser evidence: ${shots}`);
const ats = fixtureApplicationBrowser({ gated: true });
const app = await createPlainhand({ root, providers: fixtureProviders, browser: ats.application, workflowOptions: {
  agent: (provider, instruction, data, options) => {
    options?.onUsage?.({ inputTokens: 120, outputTokens: 35, cacheReadTokens: 80, cacheWriteTokens: 0, reportedUsd: 0.001, models: ['synthetic-test-model'] });
    const result = fixtureAgent(provider, instruction, data);
    // One sourced role heading, as the master task returns it: the candidate must see it before approving.
    if (instruction.includes("Write the candidate's master resume") && result.resume?.length > 1) {
      result.resume = result.resume.map((entry, i) => i === 1 ? { ...entry, heading: { org: 'Example University', title: 'B.S. Mechanical Engineering', location: '', dates: '2027' } } : entry);
    }
    return result;
  },
  verifier: async job => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'Graduate engineering design and testing role. '.repeat(15), checkedAt: new Date().toISOString(), reason: 'Synthetic test browser snapshot.' }),
  scanner: async () => [{ title: 'Graduate Engineer', company: 'Test Company', location: 'Boston', url: 'https://jobs.lever.co/test/123' }],
} });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
// One held reusable answer, so the settings list shows the review state the candidate
// must resolve and the re-approve control that clears it.
await new AnswerBank(new Workspace(root)).add({ question: 'Describe a hands-on project', answer: 'I designed and tested a lightweight chassis.', evidence: [{ sourceId: 'cv', quote: 'Designed and tested a lightweight chassis' }], status: 'needs-review', verifiedAt: null, needsReview: true });
let browser;
const errors = [];
const navLink = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name, exact: true });
const localISO = date => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};
const today = new Date();
const dueDate = localISO(today);
const interviewDate = localISO(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2));
const panel = page => page.locator('aside.context');
// Full-page captures start from the top so the sticky header sits where a reader sees it.
const shot = async (page, name) => { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(shots, name), fullPage: true }); };
try {
  browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'plainhand-ui');
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: 'light' });
  page.on('pageerror', e => errors.push(e.message));
  const eventStreams = [];
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/events') eventStreams.push(request.url()); });
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(base);
  await page.getByRole('heading', { name: 'Your next chapter starts here.' }).waitFor();
  await shot(page, '01-overview-empty.png');
  for (let i = 0; i < 50 && !eventStreams.length; i++) await page.waitForTimeout(100);
  assert.ok(eventStreams.length >= 1, 'The page listens to the live event stream instead of polling.');
  assert.equal(await page.getByRole('textbox', { name: 'Message Plainhand' }).count(), 0, 'No assistant composer without a connected account.');
  await page.getByRole('button', { name: 'Switch to dark mode', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.reload();
  await page.getByRole('button', { name: 'Switch to light mode', exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark', 'Explicit dark choice survives reload.');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light', 'Explicit choice overrides system preference.');
  await navLink(page, 'Settings').click();
  await page.getByRole('heading', { name: 'Reusable answers', exact: true }).waitFor();
  await shot(page, '12-answer-needs-review.png');
  assert.equal(await page.getByText('Needs review', { exact: true }).count(), 1, 'a held answer says it needs review');
  await page.getByRole('button', { name: 'Re-approve answer: Describe a hands-on project' }).click();
  await page.getByRole('status').filter({ hasText: 'Reusable answer approved again.' }).waitFor();
  await page.getByText('Needs review', { exact: true }).waitFor({ state: 'detached' });
  assert.equal(await page.getByLabel('Color theme', { exact: true }).count(), 1);
  await page.getByLabel('Color theme', { exact: true }).selectOption('system');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.getByLabel('Color theme', { exact: true }).selectOption('dark');
  await navLink(page, 'Home').click();
  await page.getByRole('heading', { name: 'Your next chapter starts here.' }).waitFor();
  await shot(page, '10-dark-overview-empty.png');
  // Home counts the profile steps from the same list as the Profile page and the side card.
  await page.getByText('Your profile: 0 of 5 done.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Take a look around' }).click();
  await page.getByRole('heading', { name: 'Welcome back, Alex.' }).waitFor();
  await page.getByRole('heading', { name: 'Today’s briefing' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Message Plainhand' }).count(), 0, 'The sample workspace has no live assistant.');
  await page.getByText('Send references to the recruiter', { exact: true }).first().waitFor();
  await shot(page, '11-dark-overview-demo.png');
  await page.evaluate(() => window.plainhandTheme.set('light'));
  await shot(page, '02-overview-demo.png');
  await page.evaluate(() => window.plainhandTheme.set('dark'));
  await page.getByRole('button', { name: 'Financial Analyst, Rotational Program', exact: true }).click();
  await page.getByRole('tab', { name: 'Packet', exact: true }).click();
  await page.getByRole('heading', { name: 'Resume preview', exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Resume PDF' }).count(), 0, 'The sample workspace offers no real documents.');
  await shot(page, '03-packet-demo.png');
  await page.getByRole('button', { name: 'Close panel' }).click();
  await page.getByRole('button', { name: 'Back to my own work' }).click();
  await navLink(page, 'Profile & brain').click();
  await page.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();
  for (const [name, value] of Object.entries(candidate)) await page.locator(`#profile-form [name="${name}"]`).fill(value);
  await page.getByRole('button', { name: 'Save my profile' }).click();
  await page.getByRole('status').filter({ hasText: 'Profile saved.' }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: /Your basics and resume/ }).click();
  assert.equal(await page.locator('[name=name]').inputValue(), candidate.name);
  await navLink(page, 'Connections').click();
  await page.getByRole('button', { name: 'Check and use' }).waitFor();
  await page.getByRole('button', { name: 'Check and use' }).click();
  await page.getByRole('status').filter({ hasText: 'works. Plainhand will use it' }).waitFor();
  await navLink(page, 'Home').click();
  await page.getByRole('textbox', { name: 'Message Plainhand' }).waitFor();
  await navLink(page, 'Profile & brain').click();
  const storyStep = page.getByRole('button', { name: /^\d Tell your story/ });
  if (await storyStep.getAttribute('aria-expanded') !== 'true') await storyStep.click();
  await page.getByRole('textbox', { name: 'Your message' }).waitFor();
  assert.equal(await page.locator('[aria-label="Profile interview"] .message.streaming').count(), 0, 'No "Plainhand is replying" bubble while nothing is running.');
  await page.getByRole('textbox', { name: 'Your message' }).fill('I personally designed the chassis and ran the physical tests.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await app.workflow.queue;
  await page.getByRole('button', { name: 'This reflects me' }).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'This reflects me' }).click();
  await page.getByRole('status').filter({ hasText: 'Understanding reviewed.' }).waitFor();
  const strength = page.locator('section[aria-labelledby="strength-title"]');
  await strength.getByText('Current summary approved · 1 of 1 built so far was approved').waitFor();
  assert.ok(await strength.getByText(/in your words/).count(), 'Profile strength counts the candidate’s own statements.');
  await shot(page, '04-profile.png');
  // The master resume shows every heading the drafter receives, before the candidate approves it.
  const masterStep = page.getByRole('button', { name: /Approve your master resume/ });
  // E2E finding 7: when a profile edit clears the approval, the count is history, not a current approval.
  await app.workspace.mutate(state => { state.understanding.approved = false; });
  await page.reload();
  await navLink(page, 'Profile & brain').click();
  await strength.getByText('Current summary waiting for your review · 1 of 1 built so far was approved').waitFor();
  await app.workspace.mutate(state => { state.understanding.approved = true; });
  // E2E finding 1: a failed master-resume task is shown on its card, not only in Activity.
  await app.workspace.mutate(state => { state.tasks.unshift({ id: 'failed-master', kind: 'standard', jobId: null, input: {}, status: 'failed', message: 'The master resume contains a claim without an exact source reference.', createdAt: new Date().toISOString() }); });
  await page.reload();
  await navLink(page, 'Profile & brain').click();
  if (await masterStep.getAttribute('aria-expanded') !== 'true') await masterStep.click();
  const masterFailed = page.getByText('Your master resume did not finish');
  await masterFailed.waitFor();
  assert.ok(await page.getByText(/claim without an exact source reference/).count(), 'The failure message is on the master card.');
  await page.getByRole('button', { name: 'Write my master resume' }).click();
  await page.getByRole('button', { name: 'Approve my master resume' }).waitFor({ timeout: 30000 });
  assert.equal(await masterFailed.count(), 0, 'A later successful run clears the failure notice.');
  const master = page.locator('article[aria-label="Master resume"]');
  await master.locator('.doc-role', { hasText: 'Example University' }).waitFor();
  assert.match(await master.locator('.doc-role').first().innerText(), /Example University[\s\S]*B\.S\. Mechanical Engineering[\s\S]*2027/, 'the heading used by tailoring is visible before approval');
  await page.evaluate(() => window.plainhandTheme.set('light'));
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await shot(page, '04b-master-heading-light.png');
  await page.evaluate(() => window.plainhandTheme.set('dark'));
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await shot(page, '04c-master-heading-dark.png');
  await page.evaluate(() => window.plainhandTheme.set('light'));
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.getByRole('button', { name: 'Approve my master resume' }).click();
  await page.getByRole('status').filter({ hasText: 'Master resume approved' }).waitFor();
  await page.getByRole('button', { name: 'Approve my master resume' }).waitFor({ state: 'detached' });
  await navLink(page, 'Jobs').click();
  await page.getByRole('button', { name: 'Add a company board', exact: true }).click();
  await page.getByRole('textbox', { name: 'Company name', exact: true }).fill('Test Company');
  // Pasted without the scheme, as people do: the app adds https:// instead of a browser bubble.
  await page.getByRole('textbox', { name: 'Careers page or board URL' }).fill('jobs.lever.co/test');
  await page.evaluate(() => window.plainhandTheme.set('light'));
  assert.equal(await page.getByRole('textbox', { name: 'Company name', exact: true }).inputValue(), 'Test Company', 'Theme changes preserve unsaved source details.');
  await page.evaluate(() => window.plainhandTheme.set('dark'));
  await page.getByRole('button', { name: 'Add source', exact: true }).click();
  await page.getByRole('button', { name: 'Check sources', exact: true }).click();
  await page.getByRole('button', { name: 'Graduate Engineer', exact: true }).waitFor({ timeout: 10000 });
  // The check's result stays on Jobs, not only in Activity.
  await page.locator('.task-card').filter({ hasText: '1 new role added from 1 of 1 source.' }).waitFor();
  assert.equal(await page.locator('.source-chip a').first().getAttribute('href'), 'https://jobs.lever.co/test', 'a pasted board link without https:// is saved with it');
  await page.getByRole('button', { name: 'Graduate Engineer', exact: true }).click();
  await panel(page).getByRole('heading', { name: 'Graduate Engineer', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Evaluate fit' }).click();
  await page.getByRole('button', { name: 'Choose this role' }).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Choose this role' }).click();
  await page.getByRole('button', { name: 'Prepare application', exact: true }).click();
  await page.getByRole('tab', { name: 'Packet', exact: true }).click();
  await page.getByRole('heading', { name: 'Resume preview', exact: true }).waitFor({ timeout: 20000 });
  const downloaded = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Resume PDF', exact: true }).click();
  const download = await downloaded;
  assert.ok(download.suggestedFilename().startsWith('cv-test-graduate-test-company-graduate-engineer-'));
  const downloadedPdf = await readFile(await download.path());
  assert.equal(downloadedPdf.subarray(0, 5).toString(), '%PDF-');
  await page.locator('#review-confirm').check();
  await page.getByRole('button', { name: 'Approve this packet' }).click();
  await page.getByText('You approved this exact packet.', { exact: true }).waitFor();
  await shot(page, '05-real-reviewed-packet.png');
  await page.getByRole('tab', { name: 'Record', exact: true }).click();
  await page.getByRole('heading', { name: 'Timeline', exact: true }).waitFor();
  await page.getByText('Packet approved for browser assistance', { exact: false }).waitFor();
  await shot(page, '05b-timeline.png');
  await page.getByRole('tab', { name: 'Packet', exact: true }).click();
  await page.getByRole('button', { name: 'Continue to the application form' }).click();
  await page.getByRole('button', { name: 'Open & inspect application', exact: true }).click();
  await page.getByRole('button', { name: 'Autofill to final review', exact: true }).click();
  await page.getByText('1 form step processed in this run.', { exact: true }).waitFor();
  // Autofill already filled this step, so the reviewed answers start collapsed under the
  // checkpoint (live Stripe run, 2026-12-07); they stay one click away for another pass.
  await page.getByRole('heading', { name: 'Review the form answers', exact: true }).waitFor({ state: 'hidden' });
  await page.getByText('The answers you reviewed before filling', { exact: false }).click();
  await page.getByRole('heading', { name: 'Review the form answers', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Full name', exact: true }).inputValue(), candidate.name);
  assert.match(await page.getByRole('textbox', { name: 'Describe an engineering project.', exact: true }).inputValue(), /lightweight chassis/);
  assert.equal(await page.getByRole('combobox', { name: 'Will you need sponsorship?', exact: true }).inputValue(), '');
  await page.getByRole('button', { name: 'Fill these reviewed answers', exact: true }).click();
  await page.getByRole('heading', { name: 'Last browser checkpoint', exact: true }).waitFor();
  await page.getByText('Resume: file selected; verify attachment in the browser', { exact: true }).waitFor();
  // One count on the page (audit 2026-12: "9 filled · 0 for you" beside "3 fields filled · 6 left for you").
  const checkText = await panel(page).locator('section[aria-labelledby="ap-check"] .cal-head > span:last-child').innerText();
  const checkpointText = await panel(page).locator('section[aria-labelledby="ap-checkpoint"] p.muted-text').first().innerText();
  const checkCounts = checkText.match(/^(\d+) filled · (\d+) for you/), checkpointCounts = checkpointText.match(/^(\d+) filled · (\d+) left for you/);
  assert.ok(checkCounts && checkpointCounts, JSON.stringify([checkText, checkpointText]));
  assert.deepEqual(checkpointCounts.slice(1, 3), checkCounts.slice(1, 3), 'the checkpoint and the pre-submit check agree');
  // After the fill the "ready to fill" plan is not left on screen (audit 2026-12-06, F). Asserted
  // after the checkpoint reads above, which race the fill's own refresh by design.
  await page.getByRole('heading', { name: 'Review the form answers', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('heading', { name: 'What Plainhand will fill', exact: true }).count(), 0, 'the pre-fill preview is replaced by the checkpoint');
  await page.getByRole('button', { name: 'Autofill to final review', exact: true }).click();
  await page.getByText('1 form step processed in this run.', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
  await page.getByRole('button', { name: 'Resume inspection', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
  await page.getByRole('textbox', { name: 'Full name', exact: true }).waitFor();
  assert.equal(await ats.page.locator('[name=name]').inputValue(), candidate.name);
  assert.equal(await ats.page.locator('[name=email]').inputValue(), candidate.email);
  assert.match(await ats.page.locator('[name=project]').inputValue(), /lightweight chassis/);
  assert.equal(await ats.page.locator('[name=sponsorship]').inputValue(), '');
  assert.equal(await ats.page.locator('[name=attestation]').isChecked(), false);
  const uploaded = await ats.page.locator('[name=resume]').evaluate(el => el.files[0]?.name);
  assert.equal(uploaded, download.suggestedFilename());
  assert.equal(await ats.page.evaluate(() => window.submissionCount), 0, 'Automation never submitted the fixture form.');
  await ats.page.screenshot({ path: path.join(shots, '12-filled-employer-fixture.png'), fullPage: true });
  await shot(page, '13-reviewed-form-dark.png');
  // The manual kit is always one click away: approved documents and answers to copy.
  await page.getByRole('button', { name: 'Apply by hand instead', exact: true }).click();
  await page.getByRole('heading', { name: 'Apply by hand', exact: true }).waitFor();
  await panel(page).locator('section[aria-labelledby="ap-manual"]').getByRole('link', { name: 'Resume PDF', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Copy cover letter', exact: true }).waitFor();
  await panel(page).locator('section[aria-labelledby="ap-manual"]').getByRole('button', { name: 'Save kit files', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Application kit saved to output/manual-kit/' }).waitFor();
  await page.getByRole('heading', { name: 'Apply by hand', exact: true }).scrollIntoViewIfNeeded();
  await shot(page, '13b-manual-kit.png');
  await page.getByRole('button', { name: 'Take over the browser', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'The browser is yours.' }).waitFor();
  assert.equal(await ats.page.evaluate(() => window.submissionCount), 0);
  await page.getByRole('button', { name: 'I submitted this application' }).click();
  await page.getByRole('button', { name: 'Yes, I submitted it' }).click();
  await page.getByRole('status').filter({ hasText: 'Application recorded.' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Submission confirmed' }).isDisabled(), true, 'Applied is recorded only once, after confirmation.');
  // Once submitted, browser assistance is replaced by a notice: no button can start a duplicate.
  await panel(page).getByText('Browser assistance is off for it', { exact: false }).waitFor();
  for (const name of ['Open & inspect application', 'Inspect form again', 'Autofill to final review', 'Resume inspection', 'Take over the browser', 'Handle sign-in or verification']) assert.equal(await panel(page).getByRole('button', { name, exact: true }).count(), 0, `${name} is gone after submission`);
  // After confirming, the pre-submit blocks are gone and the way back is one plain button.
  for (const heading of ['Before you submit', 'Last browser checkpoint', 'For you to answer']) assert.equal(await panel(page).getByText(heading, { exact: true }).count(), 0, `${heading} is hidden once submitted`);
  await panel(page).getByRole('button', { name: 'I haven’t submitted yet. Undo', exact: true }).waitFor();
  await shot(page, '13c-apply-after-submission.png');
  await panel(page).getByRole('tab', { name: 'Fit', exact: true }).click();
  await panel(page).getByText('Fit check saved with your application', { exact: true }).waitFor();
  for (const name of ['Evaluate again', 'Prepare application', 'Save context']) {
    assert.equal(await panel(page).getByRole('button', { name, exact: true }).count(), 0);
  }
  await panel(page).getByRole('tab', { name: 'Apply', exact: true }).click();
  // Undo it, then confirm again so the rest of the walk-through is unchanged.
  await panel(page).getByRole('button', { name: 'I haven’t submitted yet. Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, I haven’t submitted yet' }).click();
  await page.getByRole('status').filter({ hasText: 'Back to Apply.' }).waitFor();
  await panel(page).getByRole('button', { name: 'Open & inspect application', exact: false }).first().waitFor();
  assert.equal((await app.workspace.load()).jobs.find(j => j.title === 'Graduate Engineer').submittedAt, undefined, 'undo clears the submitted record');
  await page.getByRole('button', { name: 'I submitted this application' }).click();
  await page.getByRole('button', { name: 'Yes, I submitted it' }).click();
  await page.getByRole('status').filter({ hasText: 'Application recorded.' }).waitFor();
  await panel(page).getByText('Browser assistance is off for it', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Close panel' }).click();
  await navLink(page, 'Applications').click();
  await page.getByRole('heading', { name: 'Applications', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Follow-ups', exact: true }).waitFor();
  await page.getByText('Applied · last change', { exact: false }).waitFor();
  await shot(page, '06-tracker.png');
  await shot(page, '06b-followups.png');
  await page.getByText('no next action set', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Open record' }).first().click();
  await page.getByRole('heading', { name: 'Next action', exact: true }).waitFor();
  await page.getByRole('textbox', { name: 'What happens next?', exact: true }).fill('Send a thank-you note to the recruiter');
  // E2E finding 5: a reload keeps the open role, its tab and the half-typed next action.
  await page.waitForTimeout(400);
  await page.reload();
  await panel(page).getByRole('tab', { name: 'Record', exact: true, selected: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'What happens next?', exact: true }).inputValue(), 'Send a thank-you note to the recruiter', 'the unsent draft survives a reload');
  await page.getByLabel('Due date', { exact: true }).fill(dueDate);
  await page.getByRole('button', { name: 'Save next action', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Next action saved.' }).waitFor();
  await page.getByRole('button', { name: 'Add interview round', exact: true }).click();
  await page.getByRole('textbox', { name: 'Stage', exact: true }).fill('Recruiter screen');
  await page.getByLabel('Date', { exact: true }).fill(interviewDate);
  await page.getByLabel('Time (optional)', { exact: true }).fill('09:15');
  await page.getByRole('textbox', { name: 'Interviewer', exact: true }).fill('Dana Lee');
  await page.getByRole('button', { name: 'Save interview round', exact: true }).click();
  await panel(page).locator('.record-list strong', { hasText: 'Recruiter screen' }).locator(`time[datetime="${interviewDate}"]`).waitFor();
  assert.match(await panel(page).locator('.record-list strong', { hasText: 'Recruiter screen' }).innerText(), /09:15/, 'the saved interview time is visible');
  await page.getByRole('button', { name: 'Add contact', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Dana Lee');
  await page.getByRole('textbox', { name: 'Their role', exact: true }).fill('Technical recruiter');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('dana@example.invalid');
  await page.getByRole('button', { name: 'Save contact', exact: true }).click();
  await page.getByText('Dana Lee · Technical recruiter', { exact: true }).waitFor();
  await page.getByText('Contact added: Dana Lee, Technical recruiter', { exact: false }).waitFor();
  await page.getByRole('combobox', { name: 'Status for Recruiter screen interview', exact: true }).selectOption('completed');
  await page.getByRole('status').filter({ hasText: 'Interview round updated.' }).waitFor();
  await panel(page).locator('.record-icon.done').waitFor();
  await shot(page, '06c-application-record.png');
  assert.match(await readFile(path.join(root, 'data/applications.md'), 'utf8'), new RegExp(`next: Send a thank-you note to the recruiter by ${dueDate}`));
  assert.equal((await app.workspace.load()).jobs.find(j => j.title === 'Graduate Engineer').status, 'Applied', 'Recording an interview does not change the status.');
  // A row that only exists in applications.md: no matching app job, and the app
  // must never turn it into one, offer a stage, or write it back.
  const trackerPath = path.join(root, 'data/applications.md');
  const legacyLine = '| 42 | 2026-10-01 | Arcwell Energy | Manufacturing Engineer | 3.8/5 | Evaluated | — | — | legacy row |';
  await writeFile(trackerPath, (await readFile(trackerPath, 'utf8')).trimEnd() + '\n' + legacyLine + '\n');
  await page.getByRole('button', { name: 'Close panel' }).click();
  const followUp = page.locator('.followups li', { hasText: 'Send a thank-you note to the recruiter' });
  await followUp.locator(`time[datetime="${dueDate}"]`).waitFor();
  assert.match(await followUp.innerText(), /Send a thank-you note to the recruiter · due/);
  const people = page.locator('.people li', { hasText: 'Dana Lee' });
  assert.equal(await people.count(), 1, 'Every recorded contact appears once on the People card.');
  assert.match(await people.innerText(), /Technical recruiter/);
  assert.match(await people.innerText(), /Test Company/);
  const peopleGroup = page.locator('.people-group').filter({ has: page.getByRole('heading', { name: /Test Company/ }) });
  assert.equal(await peopleGroup.count(), 1, 'contacts roll up under their company');
  assert.match(await peopleGroup.locator('.people-company .board-count').innerText(), /^1$/);
  const csvDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  const csvFile = await csvDownload;
  assert.equal(csvFile.suggestedFilename(), 'plainhand-applications.csv');
  const csvText = await readFile(await csvFile.path(), 'utf8');
  assert.ok(csvText.startsWith('\uFEFF'), 'The CSV keeps its byte-order mark for Excel.');
  assert.match(csvText, /Company,Role,Status,Fit,Next action,Due,Updated,Posting URL,Report/);
  assert.match(csvText, /Test Company,Graduate Engineer,Applied,4\.\d,Send a thank-you note to the recruiter/);
  assert.match(csvText, /Arcwell Energy,Manufacturing Engineer/, 'a tracker-only row is exported');
  const icsDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Deadlines to calendar', exact: true }).click();
  const icsFile = await icsDownload;
  assert.equal(icsFile.suggestedFilename(), 'plainhand-calendar.ics');
  const icsText = await readFile(await icsFile.path(), 'utf8');
  assert.match(icsText, /^BEGIN:VCALENDAR\r\n/);
  assert.match(icsText, new RegExp(`DTSTART;VALUE=DATE:${dueDate.replace(/-/g, '')}`));
  assert.match(icsText, /SUMMARY:Send a thank-you note to the recruiter/);
  assert.doesNotMatch(icsText, /Recruiter screen/, 'a completed interview round is not a deadline');
  // The tracker row was written after this page loaded its state, so re-read it
  // before checking the views. The download above already read the file fresh.
  await page.reload();
  await page.getByRole('heading', { name: 'Applications', exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Board', exact: true }).click();
  const column = name => page.locator('.board-column').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const appliedColumn = column('Applied');
  await appliedColumn.locator('.board-card', { hasText: 'Graduate Engineer' }).waitFor();
  assert.equal(await column('Interview').locator('.board-card').count(), 0);
  // At 1440 px the stage columns wrap onto more rows: nothing scrolls sideways, on the
  // page or inside the board. (A narrow screen scrolls inside the board; checked below.)
  const boardFit = await page.evaluate(() => { const board = document.querySelector('.board'); return { page: document.documentElement.scrollWidth > innerWidth, board: board.scrollWidth > board.clientWidth + 1, columns: board.children.length }; });
  assert.deepEqual(boardFit, { page: false, board: false, columns: 9 }, 'the board has no horizontal scroll at 1440 px');
  await shot(page, '06d-board.png');
  const trackerCard = page.locator('section.card').filter({ has: page.locator('#tracker-title') });
  const trackerSubtitle = trackerCard.locator('.card-title p');
  const legacySection = page.locator('section.board-legacy');
  await legacySection.waitFor();
  assert.match(await trackerSubtitle.innerText(), /1 from your existing tracker/);
  assert.match(await legacySection.innerText(), /Arcwell Energy/);
  assert.match(await legacySection.innerText(), /Manufacturing Engineer/);
  assert.match(await legacySection.innerText(), /Existing tracker/);
  assert.equal(await legacySection.locator('select, button, a, [draggable="true"]').count(), 0, 'tracker-only rows are read-only in the board');
  assert.deepEqual(await page.locator('.board-column-head h3').allTextContents(), ['Evaluated', 'Apply', 'Applied', 'Responded', 'Interview', 'Offer', 'Rejected', 'Discarded', 'Skip'], 'the board keeps the canonical states only');
  const columnCounts = (await page.locator('.board-column .board-count').allInnerTexts()).reduce((sum, value) => sum + Number(value), 0);
  assert.equal(columnCounts, 1, 'a tracker-only row never joins a stage column');
  await page.evaluate(() => window.plainhandTheme.set('light'));
  await shot(page, '06d-board-legacy-light.png');
  await page.evaluate(() => window.plainhandTheme.set('dark'));
  const search = page.locator('#app-search');
  await search.fill('arcwell');
  await legacySection.waitFor();
  assert.equal(await page.locator('.board-card').count(), 0, 'search filters the app jobs');
  assert.match(await trackerSubtitle.innerText(), /0 evaluated roles/);
  assert.match(await trackerSubtitle.innerText(), /1 from your existing tracker/);
  await page.getByRole('tab', { name: 'Table', exact: true }).click();
  assert.equal(await page.locator('table.tracker tbody tr').count(), 1, 'the table applies the same search rule to tracker-only rows');
  assert.match(await page.locator('table.tracker tbody tr').innerText(), /Arcwell Energy/);
  await search.fill('');
  assert.equal(await page.locator('table.tracker tbody tr').count(), 2);
  await search.fill('zzzz-no-such-role');
  // E2E swarm #18: a search that misses says so; it is not the empty-workspace state.
  await page.getByText('No applications match “zzzz-no-such-role”.').waitFor();
  assert.equal(await page.getByText('Your search is taking shape.').count(), 0, 'a missed search is not shown as an empty tracker');
  assert.equal(await page.locator('table.tracker tbody tr').count(), 0);
  assert.equal((await trackerSubtitle.innerText()).trim(), '0 evaluated roles', 'the count matches what is on screen');
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  assert.equal(await search.inputValue(), '', 'Clear search empties the box');
  assert.equal(await page.locator('table.tracker tbody tr').count(), 2, 'and every application is back');
  await page.getByRole('tab', { name: 'Board', exact: true }).click();
  await legacySection.waitFor();
  // Chromium's pointer-driven drag does not carry the dragstart data transfer
  // reliably, so dispatch the same events the pointer produces, with a real
  // DataTransfer, and let the app's own handlers do the work.
  const dragTo = async (card, target) => {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await card.dispatchEvent('dragstart', { dataTransfer });
    await target.dispatchEvent('dragover', { dataTransfer });
    await target.dispatchEvent('drop', { dataTransfer });
    await card.dispatchEvent('dragend', { dataTransfer });
  };
  await dragTo(appliedColumn.locator('.board-card', { hasText: 'Graduate Engineer' }), column('Interview'));
  await page.getByRole('status').filter({ hasText: 'Moved to Interview.' }).waitFor();
  await column('Interview').locator('.board-card', { hasText: 'Graduate Engineer' }).waitFor();
  assert.equal((await app.workspace.load()).jobs.find(j => j.title === 'Graduate Engineer').status, 'Interview', 'Dragging a card writes the stage.');
  await dragTo(column('Interview').locator('.board-card', { hasText: 'Graduate Engineer' }), appliedColumn);
  await page.getByRole('dialog', { name: 'Confirm your submission' }).waitFor();
  await page.getByRole('button', { name: 'Not yet' }).click();
  await page.getByRole('dialog', { name: 'Confirm your submission' }).waitFor({ state: 'detached' });
  assert.equal((await app.workspace.load()).jobs.find(j => j.title === 'Graduate Engineer').status, 'Interview', 'Dropping into Applied only asks; it changes nothing until you confirm.');
  // The same card's stage menu is the keyboard path into Applied.
  const stageSelect = page.getByRole('combobox', { name: 'Status for Test Company Graduate Engineer', exact: true });
  await stageSelect.selectOption('Apply');
  await page.getByRole('status').filter({ hasText: 'Tracker updated.' }).waitFor();
  assert.equal((await app.workspace.load()).jobs.find(j => j.title === 'Graduate Engineer').status, 'Apply', 'the stage menu writes a non-Applied stage');
  // The toast shows before refresh() re-renders the board, which moves the card to the
  // Apply column as a new element. Focusing earlier lands on the old select, and the
  // key press is lost when it is removed.
  await column('Apply').locator('.board-card', { hasText: 'Graduate Engineer' }).getByRole('combobox', { name: 'Status for Test Company Graduate Engineer', exact: true }).waitFor();
  await stageSelect.focus();
  await page.keyboard.press('ArrowDown'); // Apply -> Applied
  await page.getByRole('dialog', { name: 'Confirm your submission' }).waitFor();
  assert.equal((await app.workspace.load()).jobs.find(j => j.title === 'Graduate Engineer').status, 'Apply', 'the keyboard path into Applied changes nothing until confirmation');
  await page.getByRole('button', { name: 'Not yet' }).click();
  await page.getByRole('dialog', { name: 'Confirm your submission' }).waitFor({ state: 'detached' });
  assert.equal((await app.workspace.load()).jobs.find(j => j.title === 'Graduate Engineer').status, 'Apply', 'declining the keyboard confirmation keeps the recorded stage');
  await page.getByRole('tab', { name: 'Table', exact: true }).click();
  await navLink(page, 'AI usage').click();
  await page.getByRole('heading', { name: 'Recorded usage', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'By application', exact: true }).waitFor();
  assert.ok((await page.locator('.content').innerText()).includes('synthetic-test-model'));
  assert.ok((await page.locator('.content').innerText()).includes('not a charge'));
  await shot(page, '15-ai-usage.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await navLink(page, 'Home').click();
  await page.getByRole('heading', { name: 'Welcome back, Test.' }).waitFor();
  await shot(page, '07-mobile.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Mobile layout must not overflow horizontally.');
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await navLink(page, 'Profile & brain').click();
  await page.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();
  await shot(page, '08-mobile-profile.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const mobileMasterStep = page.getByRole('button', { name: /Approve your master resume/ });
  if (await mobileMasterStep.getAttribute('aria-expanded') !== 'true') await mobileMasterStep.click();
  const mobileMaster = page.locator('article[aria-label="Master resume"]');
  await mobileMaster.locator('.doc-role', { hasText: 'Example University' }).waitFor();
  await mobileMaster.scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'the approved master headings fit the phone viewport');
  await shot(page, '08b-master-heading-mobile.png');
  await page.goto(base + '#applications');
  await page.getByRole('heading', { name: 'Applications', exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Board', exact: true }).click();
  const mobileLegacy = page.locator('section.board-legacy');
  await mobileLegacy.waitFor();
  assert.match(await mobileLegacy.innerText(), /Arcwell Energy/);
  assert.ok((await mobileLegacy.boundingBox()).width <= 390, 'the read-only tracker section fits the phone viewport');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'the stage columns scroll inside the board on mobile');
  await shot(page, '06e-board-legacy-mobile.png');
  await page.getByRole('tab', { name: 'Table', exact: true }).click();
  await page.goto(base + '#applications');
  await page.getByRole('button', { name: 'Graduate Engineer', exact: true }).click();
  await page.getByRole('dialog', { name: 'Graduate Engineer at Test Company' }).getByRole('tab', { name: 'Record', exact: true }).click();
  await page.screenshot({ path: path.join(shots, '09-mobile-panel-record.png'), fullPage: false });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'The mobile context sheet must not overflow.');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Graduate Engineer at Test Company' }).waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1440, height: 1050 });
  const audited = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => window.plainhandTheme.set(theme), theme);
    for (const view of ['home', 'profile', 'jobs', 'applications', 'activity', 'usage', 'connections', 'workspace']) {
      await page.goto(base + '#' + view);
      await page.locator('.page-heading h1').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${theme}/${view} must fit desktop.`);
      if (theme === 'dark') {
        const contrast = await page.locator('.page-heading p').evaluate(element => {
          const channels = color => color.match(/[\d.]+/g).slice(0, 3).map(Number);
          const luminance = color => channels(color).map(c => { const v = c / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
          let background = element;
          while (background.parentElement && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)') background = background.parentElement;
          const a = luminance(getComputedStyle(element).color), b = luminance(getComputedStyle(background).backgroundColor);
          return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        });
        assert.ok(contrast >= 4.5, `${view} secondary text contrast ${contrast.toFixed(2)} must pass AA.`);
      }
      await shot(page, `20-${theme}-${view}.png`);
      audited.push(`${theme}/${view}`);
    }
  }
  const second = await page.context().newPage();
  await second.goto(base);
  await second.locator('.page-heading h1').waitFor();
  await page.evaluate(() => window.plainhandTheme.set('dark'));
  await second.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await second.close();
  const privateContext = await browser.newContext({ colorScheme: 'dark' });
  await privateContext.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage disabled for test'); } }); });
  const privatePage = await privateContext.newPage();
  await privatePage.goto(base);
  await privatePage.getByRole('button', { name: 'Switch to light mode', exact: true }).waitFor();
  await privatePage.getByRole('button', { name: 'Switch to light mode', exact: true }).click();
  assert.equal(await privatePage.locator('html').getAttribute('data-theme'), 'light', 'Theme remains usable when browser storage is blocked.');
  await privateContext.close();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  // Facts that disagree: two factual file sources put different team sizes on the same
  // programme. The card shows both exact quotes and the candidate resolves it; the
  // conflict must disappear from the live state, not stay as a dismissed husk.
  await app.workspace.write('modes/_profile.md', '# Candidate narrative\n\nI coordinated 3 contractors on the chassis programme.\n');
  await app.workspace.write('interview-prep/story-bank.md', 'STAR: I led a team of 5 engineers on the chassis programme.\n');
  await page.goto(base + '#profile');
  await page.getByRole('heading', { name: 'Facts that disagree', exact: true }).waitFor();
  const conflictCard = page.locator('section[aria-labelledby="conflicts-title"]');
  assert.equal(await conflictCard.locator('blockquote.conflict-quote').count(), 2, 'the card lists both quotes');
  assert.match(await conflictCard.innerText(), /3 contractors/);
  assert.match(await conflictCard.innerText(), /5 engineers/);
  assert.equal(await conflictCard.getByRole('button', { name: 'Edit a source', exact: true }).count(), 1);
  await conflictCard.getByRole('button', { name: /Record that .*5 engineers.* is right/ }).click();
  await page.getByRole('status').filter({ hasText: 'Recorded which source is right.' }).waitFor();
  await page.getByRole('heading', { name: 'Facts that disagree', exact: true }).waitFor({ state: 'detached' });
  assert.equal((await app.workspace.load()).conflictReview.decisions.length, 1);
  await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();
  await shot(page, '14-mobile-profile-light.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, [], 'No browser or CSP errors');
  await writeFile(path.join(shots, 'workflow-proof.json'), JSON.stringify({ checkedAt: new Date().toISOString(), theme: 'light/dark/system, preference persistence, OS change, cross-tab sync, blocked storage, unsaved form preservation, dark secondary text AA contrast', audited, workflow: ['profile persisted', 'candidate interview reviewed', 'source discovery', 'evaluation', 'role selected', 'real PDF downloaded', 'packet approved', 'form inspected', 'evidence-backed answer generated', 'real resume uploaded', 'sensitive answers left blank', 'browser handed to candidate', 'candidate confirmation simulated', 'conflict card shown with both quotes and resolved', 'tracker persisted'], automatedSubmissions: 0, model: 'explicit synthetic fixture', employer: 'explicit local browser fixture', browserErrors: errors }, null, 2));
  console.log('Plainhand full browser workflow passed: themes, persistence, interview, discovery, evaluation, real PDFs/downloads, approval, real browser form filling/upload, handoff, confirmed tracking, and mobile layouts.');
  console.log(`Screenshots: ${shots}`);
} catch (error) {
  const failedPage = browser?.contexts()[0]?.pages()[0];
  if (failedPage) {
    await failedPage.screenshot({ path: path.join(shots, 'failure.png'), fullPage: true }).catch(() => {});
    await writeFile(path.join(shots, 'failure.txt'), await failedPage.locator('body').innerText().catch(() => 'Page unavailable'));
  }
  throw error;
} finally { await browser?.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
