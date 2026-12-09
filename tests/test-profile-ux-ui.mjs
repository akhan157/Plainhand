// Browser check of the Profile & brain UX and the fact-check override, end to end:
//   - Step 4: "Is this you?" with a direct feedback box that rebuilds the summary, the
//     "Still to learn" answers, and the current story beside it;
//   - Step 3: the live "Your current story" card (every story, inline edit and add);
//   - Profile strength: inline inputs beside each gap (foundation, story depth, role
//     coverage by link or saved job, then evidence for uncovered requirements);
//   - the chat composer and the interview transcript expand and collapse;
//   - a master resume and a packet the factual review flags keep their draft and issues,
//     and only the explicit override keeps them, with a visible badge;
//   - no horizontal overflow or clipped controls at 1440, 1280 and 390 px, and a sane
//     Tab order through the composer.
//
//   node tests/test-profile-ux-ui.mjs
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { attachBrowserCoverage } from './helpers/browser-coverage.mjs';
import { createPlainhand } from '../plainhand-server.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'plainhand-profile-ux-'));
const shots = process.env.PLAINHAND_UI_OUTPUT || await mkdtemp(path.join(tmpdir(), 'plainhand-profile-ux-evidence-'));
await mkdir(shots, { recursive: true });
console.log(`Browser evidence: ${shots}`);

const FLAG = 'The chassis line claims a 20% weight saving no source states.';
let failReview = false;
const interviews = [];
const app = await createPlainhand({ root, providers: fixtureProviders, features: [], startFeatures: false, workflowOptions: {
  agent: (provider, instruction, data) => {
    if (instruction.includes('Interview a')) interviews.push(data);
    if (failReview && instruction.includes('Review this')) return { passed: false, issues: [FLAG] };
    return fixtureAgent(provider, instruction, data);
  },
  verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: 'Graduate engineering design and testing role. '.repeat(15), checkedAt: new Date().toISOString(), reason: 'Synthetic test browser snapshot.' }),
} });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;

// A profile with no voice sample (a missing essential), 14 stories without numbers (so
// story depth is not yet strong) and one saved job that was never evaluated.
const STORIES = Array.from({ length: 14 }, (_, i) => `Chassis project, part ${['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen'][i]}: I ran the load tests and wrote up what we learned.`);
{
  const state = await app.workspace.load();
  await app.workspace.saveProfile({ ...state.profile, ...candidate, voice: '' }, state.revision);
  await app.workspace.mutate(latest => {
    latest.provider = 'codex';
    for (const text of STORIES) latest.conversation.push({ id: randomUUID(), role: 'user', text, at: new Date().toISOString() });
    latest.jobs.push({ id: randomUUID(), company: 'Saved Co', title: 'Test Engineer', url: 'https://jobs.lever.co/saved/1', description: '', location: '', createdAt: new Date().toISOString(), stage: 'inbox', selected: false });
  });
  await app.registry.run('tasks.interview', {}, { actor: 'ui' });
  await app.workflow.queue;
}

const errors = [];
let browser;
const settle = () => app.workflow.queue;
const toast = (page, text) => page.getByRole('status').filter({ hasText: text }).first().waitFor();
const shot = async (page, name) => { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(shots, name), fullPage: true }); };
// A step can open by itself when the state refresh moves "current" to it (approving the
// summary opens the master resume), so a click made just before that refresh would
// close it again. Click only while it is closed and wait until it stays open.
const openStep = async (page, name) => {
  const head = page.getByRole('button', { name });
  const expanded = async () => await head.getAttribute('aria-expanded') === 'true';
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!await expanded()) await head.click();
    await page.waitForTimeout(250);
    if (await expanded()) { await page.waitForTimeout(250); if (await expanded()) return; }
  }
  throw new Error(`The profile step ${name} did not stay open.`);
};
// Same rule as the U12 review: a box is clipped only if an ancestor does not own the scroll.
const overflow = page => page.evaluate(() => {
  const width = window.innerWidth;
  const clipped = element => {
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (['hidden', 'auto', 'scroll', 'clip'].includes(style.overflowX) && parent.clientWidth > 0) return true;
      if (style.position === 'fixed') return false;
    }
    return false;
  };
  const offenders = [];
  for (const element of document.querySelectorAll('main *, body > .app > *')) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    if (rect.right <= width + 1 && rect.left >= -1) continue;
    if (clipped(element)) continue;
    if (getComputedStyle(element).position === 'absolute' && rect.top + window.scrollY < 0) continue;
    offenders.push(`${element.tagName.toLowerCase()}.${String(element.className || '').split(/\s+/).slice(0, 2).join('.')} right=${Math.round(rect.right)}`);
  }
  return { page: document.documentElement.scrollWidth - width, offenders: offenders.slice(0, 6) };
});
const assertLayout = async (page, where) => {
  const layout = await overflow(page);
  assert.ok(layout.page <= 1, `${where}: the page scrolls ${layout.page}px sideways`);
  assert.deepEqual(layout.offenders, [], `${where}: elements past the viewport`);
};
// A control is not clipped: fully inside the viewport width and at least 24 px tall.
const assertControl = async (locator, where) => {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  const width = await locator.page().evaluate(() => window.innerWidth);
  assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1 && box.height >= 24, `${where}: control clipped ${JSON.stringify(box)} in ${width}px`);
};

try {
  browser = attachBrowserCoverage(await chromium.launch({ headless: true }), 'profile-ux-ui');
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`${base}/#profile`);
  await page.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();

  // ── Step 4: agree, or say what to change ──────────────────────────────────
  const understanding = page.locator('section[aria-labelledby="understanding-title"]');
  await understanding.getByRole('heading', { name: 'Is this you?' }).waitFor();
  await understanding.getByRole('button', { name: 'This reflects me' }).waitFor();
  await understanding.getByText('Your current story · 15 entries').click();
  assert.equal(await understanding.locator('.story-entries > li').count(), 15, 'the step 1 story and all 14 saved stories, not the newest 12');
  const feedback = understanding.getByRole('textbox', { name: 'What’s wrong, or what should change?' });
  assert.equal(await understanding.getByRole('button', { name: 'Rebuild with my changes' }).isDisabled(), true);
  await feedback.fill('I supported the testing; I did not lead it. Mention that I wrote the test reports.');
  await understanding.getByRole('button', { name: 'Rebuild with my changes' }).click();
  await toast(page, 'Plainhand is rebuilding how it sees you');
  await settle();
  assert.deepEqual(interviews.at(-1).candidateFeedback.map(note => note.text), ['I supported the testing; I did not lead it. Mention that I wrote the test reports.']);
  assert.equal(interviews.at(-1).rebuildFromFeedback, true);
  await understanding.getByRole('heading', { name: 'Your notes to Plainhand' }).waitFor();
  await understanding.getByText('“I supported the testing; I did not lead it.', { exact: false }).waitFor();
  await assertLayout(page, 'step 4 at 1440');
  await shot(page, '01-step4-feedback.png');

  // ── Step 3: the composer, the transcript and the live current story ───────
  await openStep(page, /Tell your story/);
  const composer = page.getByRole('textbox', { name: 'Your message' });
  await composer.waitFor();
  assert.equal(await composer.getAttribute('rows'), '2');
  const expand = page.getByRole('button', { name: 'Expand the message box' });
  assert.equal(await expand.getAttribute('aria-expanded'), 'false');
  await expand.click();
  const collapse = page.getByRole('button', { name: 'Collapse the message box' });
  assert.equal(await collapse.getAttribute('aria-expanded'), 'true');
  assert.equal(await composer.getAttribute('rows'), '10');
  assert.ok((await composer.boundingBox()).height >= 200, 'the expanded editor is roomy');
  assert.equal(await composer.evaluate(el => getComputedStyle(el).resize), 'vertical', 'the editor can also be dragged taller');
  await collapse.click();
  assert.equal(await composer.getAttribute('rows'), '2');
  // Tab order: the message box, then Expand, then Send.
  await composer.fill('A draft message');
  await composer.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Expand the message box');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Send');
  await composer.fill('');
  const transcript = page.locator('[aria-label="Profile interview"]');
  assert.notEqual(await transcript.evaluate(el => getComputedStyle(el).maxHeight), 'none');
  await page.getByRole('button', { name: 'Expand conversation' }).click();
  assert.equal(await transcript.evaluate(el => getComputedStyle(el).maxHeight), 'none', 'the transcript is no longer cramped');
  assert.equal(await page.getByRole('button', { name: 'Collapse conversation' }).getAttribute('aria-expanded'), 'true');
  await page.getByRole('button', { name: 'Collapse conversation' }).click();

  const storyCard = page.locator('section[aria-labelledby="current-story-title"]');
  await storyCard.getByRole('heading', { name: 'Your current story' }).waitFor();
  assert.equal(await storyCard.locator('.story-entries > li').count(), 15);
  await storyCard.getByRole('button', { name: /^Edit story: Chassis project, part one/ }).click();
  await storyCard.getByRole('textbox', { name: 'Your story, in your own words' }).fill('Chassis project, part one: I ran 40 load tests and wrote the summary report.');
  await storyCard.getByRole('button', { name: 'Save story' }).click();
  await toast(page, 'Story updated.');
  await storyCard.getByText('I ran 40 load tests and wrote the summary report.', { exact: false }).waitFor();
  // The transcript shows the newest messages; the older edited one is one click away.
  await page.getByRole('button', { name: /^Show \d+ earlier messages?$/ }).click();
  await page.locator('[aria-label="Profile interview"]').getByText('I ran 40 load tests and wrote the summary report.', { exact: false }).waitFor();
  await storyCard.getByRole('textbox', { name: 'Add to your story' }).fill('I also built the fixture that held the chassis during the tests.');
  await storyCard.getByRole('button', { name: 'Save to my story' }).click();
  await toast(page, 'Saved to your story in your words.');
  await storyCard.getByText('16 entries').waitFor();
  assert.equal(await storyCard.locator('.story-entries > li').count(), 16, 'the card updates as soon as a story is added');
  await assertLayout(page, 'step 3 at 1440');
  await shot(page, '02-step3-story.png');

  // ── Profile strength: inline inputs beside each gap ───────────────────────
  const strength = page.locator('section[aria-labelledby="strength-title"]');
  await strength.getByText(/5 of 6 essentials · missing a sample of how you write/).waitFor();
  await strength.getByRole('textbox', { name: 'How you sound' }).fill('Plain and direct. I write short sentences and lead with what I did.');
  await strength.getByRole('button', { name: 'Save to my profile' }).click();
  await toast(page, 'Saved to your profile.');
  await strength.getByText('6 of 6 essentials').waitFor();
  await strength.getByRole('textbox', { name: 'Add a story or a result with a number' }).fill('The new fixture cut setup time from 30 minutes to 10 minutes per test.');
  await strength.getByRole('button', { name: 'Save to my story' }).click();
  await toast(page, 'Saved to your story in your words.');
  await strength.getByText(/0 of 3 evaluated roles needed/).waitFor();
  await strength.getByRole('textbox', { name: 'Job posting link' }).fill('https://jobs.lever.co/test/100');
  await strength.getByRole('textbox', { name: 'Company (optional)' }).fill('Test Company');
  await strength.getByRole('textbox', { name: 'Role (optional)' }).fill('Graduate Engineer');
  await strength.getByRole('button', { name: 'Add and evaluate' }).click();
  await toast(page, 'Started.');
  await settle();
  await strength.getByText(/1 of 3 evaluated roles needed/).waitFor();
  await strength.getByRole('combobox', { name: 'Or evaluate a job you saved' }).selectOption({ label: 'Saved Co — Test Engineer' });
  await strength.getByRole('button', { name: 'Evaluate this role' }).click();
  await toast(page, 'Started.');
  await settle();
  await strength.getByText(/2 of 3 evaluated roles needed/).waitFor();
  await strength.getByRole('textbox', { name: 'Job posting link' }).fill('https://jobs.lever.co/test/101');
  await strength.getByRole('textbox', { name: 'Company (optional)' }).fill('Third Company');
  await strength.getByRole('textbox', { name: 'Role (optional)' }).fill('Design Engineer');
  await strength.getByRole('button', { name: 'Add and evaluate' }).click();
  await settle();
  await strength.getByText(/backed by evidence across 3 roles/).waitFor();
  const uncovered = strength.getByRole('textbox', { name: 'No industry role documented. (3 roles)' });
  await uncovered.fill('I spent a summer at a supplier plant running incoming-inspection tests on brackets.');
  await strength.getByRole('group', { name: 'Back the uncovered requirements with your experience' }).getByRole('button', { name: 'Save to my story' }).click();
  await toast(page, 'Saved to your story.');
  const stories = (await app.workspace.load()).conversation.filter(m => m.role === 'user').map(m => m.text);
  assert.ok(stories.includes('I spent a summer at a supplier plant running incoming-inspection tests on brackets.'), 'the evidence is saved as the candidate’s own story');
  await assertLayout(page, 'profile strength at 1440');
  await shot(page, '03-strength-inline.png');

  // ── Step 4 again: answer what is still to learn, rebuild, approve ─────────
  await openStep(page, /Check how Plainhand sees you/);
  await page.getByRole('button', { name: 'Build understanding' }).click();
  await toast(page, 'Started.');
  await settle();
  await understanding.getByRole('textbox', { name: 'Testing outcomes need more detail.' }).fill('The load tests found a weak weld; the fix passed every later test.');
  await understanding.getByRole('button', { name: 'Save answers and rebuild' }).click();
  await toast(page, 'Your answer is saved to your story.');
  await settle();
  assert.ok((await app.workspace.load()).conversation.some(m => m.text === 'The load tests found a weak weld; the fix passed every later test.'));
  await understanding.getByRole('button', { name: 'This reflects me' }).click();
  await toast(page, 'Understanding reviewed.');

  // ── Master resume: flagged draft kept, explicit override, badge, approve ──
  failReview = true;
  await openStep(page, /Approve your master resume/);
  await page.getByRole('button', { name: 'Write my master resume' }).click();
  await toast(page, 'Started.');
  await settle();
  const master = page.locator('section[aria-labelledby="standard-title"]');
  await master.getByText('The fact check flagged your new draft').waitFor();
  await master.getByText(FLAG).first().waitFor();
  await master.locator('article[aria-label="Flagged master resume draft"]').waitFor();
  const keepMaster = master.getByRole('button', { name: 'Override fact check & keep this draft' });
  assert.equal(await keepMaster.isDisabled(), true, 'the override needs the explicit confirmation');
  await assertLayout(page, 'flagged master at 1440');
  await shot(page, '04-master-flagged.png');
  await master.getByRole('checkbox', { name: /I verified every flagged line myself/ }).check();
  await master.getByRole('textbox', { name: 'Note for your records (optional)' }).fill('The weight saving is in the team’s final report.');
  await keepMaster.click();
  await toast(page, 'Override recorded.');
  await master.getByText('You overrode the automated fact check').waitFor();
  await master.getByText('Fact check overridden').waitFor();
  await master.getByText('The weight saving is in the team’s final report.', { exact: false }).waitFor();
  await master.getByRole('button', { name: 'Approve my master resume' }).click();
  await toast(page, 'Master resume approved');
  // Every step is done now, so the list collapses; the badge stays on the master resume.
  await openStep(page, /Approve your master resume/);
  await master.getByText('You overrode the automated fact check').waitFor();
  await shot(page, '05-master-overridden.png');

  // ── Packet: flagged draft kept, explicit override, badge, approve ─────────
  const jobId = (await app.workspace.load()).jobs.find(job => job.company === 'Test Company').id;
  // The stories added since its evaluation changed the profile, so it is evaluated again first.
  await app.registry.run('tasks.evaluate', { jobId }, { actor: 'ui' });
  await settle();
  await page.goto(`${base}/?job=${jobId}&tab=fit#jobs`);
  const panel = page.locator('aside.context');
  await panel.getByRole('button', { name: 'Choose this role' }).click();
  await panel.getByRole('button', { name: 'Prepare application', exact: true }).click();
  await toast(page, 'Started.');
  await settle();
  await panel.getByRole('tab', { name: 'Packet', exact: true }).click();
  await panel.getByText('Plainhand could not finish this packet', { exact: false }).waitFor();
  await panel.getByText(FLAG).first().waitFor();
  await panel.locator('article[aria-label="Flagged resume"]').waitFor();
  await assertLayout(page, 'flagged packet at 1440');
  await shot(page, '06-packet-flagged.png');
  const keepPacket = panel.getByRole('button', { name: 'Override fact check & keep this draft' });
  assert.equal(await keepPacket.isDisabled(), true);
  await panel.getByRole('checkbox', { name: /I verified every flagged line myself/ }).check();
  await keepPacket.click();
  await toast(page, 'Override recorded.');
  await panel.getByText('You overrode the automated fact check').waitFor();
  await panel.getByRole('heading', { name: 'Resume preview', exact: true }).waitFor();
  await panel.locator('#review-confirm').check();
  await panel.getByRole('button', { name: 'Approve this packet' }).click();
  await panel.getByText('You approved this exact packet.', { exact: true }).waitFor();
  await panel.getByText('You overrode the automated fact check').waitFor();
  assert.equal((await app.workspace.load()).jobs.find(job => job.id === jobId).submittedAt, undefined, 'nothing is submitted');
  await shot(page, '07-packet-overridden.png');
  await context.close();

  // A second flagged packet, for the narrow layouts.
  const secondId = (await app.workspace.load()).jobs.find(job => job.company === 'Third Company').id;
  await app.registry.run('tasks.evaluate', { jobId: secondId }, { actor: 'ui' });
  await settle();
  await app.registry.run('jobs.select', { jobId: secondId, selected: true }, { actor: 'ui' });
  await app.registry.run('tasks.prepare', { jobId: secondId }, { actor: 'ui' });
  await settle();
  assert.ok((await app.workspace.load()).jobs.find(job => job.id === secondId).factCheck, 'the second draft is flagged too');

  // ── Layout and keyboard at 1280 and 390 ───────────────────────────────────
  for (const viewport of [{ width: 1280, height: 900, id: 'desktop-1280' }, { width: 390, height: 844, id: 'mobile-390', isMobile: true, hasTouch: true }]) {
    const narrow = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, isMobile: !!viewport.isMobile, hasTouch: !!viewport.hasTouch });
    const p = await narrow.newPage();
    p.on('pageerror', e => errors.push(`${viewport.id}: ${e.message}`));
    await p.goto(`${base}/#profile`);
    await p.getByRole('heading', { name: 'Profile & brain', exact: true }).waitFor();
    await openStep(p, /Tell your story/);
    const box = p.getByRole('textbox', { name: 'Your message' });
    await box.waitFor();
    const toggle = p.getByRole('button', { name: 'Expand the message box' });
    await assertControl(toggle, `${viewport.id} expand`);
    await toggle.click();
    await assertControl(p.getByRole('button', { name: 'Collapse the message box' }), `${viewport.id} collapse`);
    await assertControl(p.getByRole('button', { name: 'Send', exact: true }), `${viewport.id} send`);
    await box.fill('Checking the layout');
    await box.focus();
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Collapse the message box', `${viewport.id}: Tab goes from the message to the toggle`);
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement?.textContent.trim()), 'Send', `${viewport.id}: then to Send`);
    await box.fill('');
    await assertControl(p.getByRole('button', { name: 'Expand conversation' }), `${viewport.id} transcript toggle`);
    await assertControl(p.locator('section[aria-labelledby="current-story-title"]').getByRole('button', { name: 'Save to my story' }), `${viewport.id} add story`);
    await assertLayout(p, `${viewport.id} step 3`);
    await openStep(p, /Check how Plainhand sees you/);
    const u = p.locator('section[aria-labelledby="understanding-title"]');
    const rebuild = u.getByRole('button', { name: 'Rebuild with my changes' });
    if (await rebuild.count()) await assertControl(rebuild, `${viewport.id} rebuild`);
    await assertControl(p.locator('section[aria-labelledby="strength-title"]').getByRole('button', { name: 'Save to my story' }).first(), `${viewport.id} strength input`);
    await assertLayout(p, `${viewport.id} step 4 and strength`);
    await openStep(p, /Approve your master resume/);
    await p.getByText('You overrode the automated fact check').first().waitFor();
    await assertLayout(p, `${viewport.id} master badge`);
    await p.screenshot({ path: path.join(shots, `08-${viewport.id}-profile.png`), fullPage: true });
    await p.goto(`${base}/?job=${secondId}&tab=packet#jobs`);
    const ctx = p.locator('aside.context');
    await ctx.getByText('Plainhand could not finish this packet', { exact: false }).waitFor();
    // The whole label row is the checkbox's target.
    await assertControl(ctx.locator('label.checkbox').filter({ hasText: 'I verified every flagged line myself' }), `${viewport.id} override confirmation`);
    await assertControl(ctx.getByRole('button', { name: 'Override fact check & keep this draft' }), `${viewport.id} override button`);
    await assertLayout(p, `${viewport.id} flagged packet`);
    await p.screenshot({ path: path.join(shots, `09-${viewport.id}-flagged-packet.png`), fullPage: true });
    await narrow.close();
  }
  assert.deepEqual(errors, [], 'no page or console errors');
  console.log('Profile UX browser check passed.');
} finally {
  await browser?.close();
  await app.close();
  await rm(root, { recursive: true, force: true });
}
