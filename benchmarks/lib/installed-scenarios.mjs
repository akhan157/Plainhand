// Installed-product scenarios for the release-readiness benchmark. Each one runs against
// a fresh fake user's installed Plainhand (benchmarks/lib/fake-user.mjs), started through
// the installed launcher, with the stand-in Claude from scenario-claude.mjs. They cover
// what the in-process suites cannot: a real process killed mid-task, a real restart, an
// account that fails and then works, and actions taken out of order or retried.
//
// A scenario returns { checks: [{ name, ok, detail }] }. It never submits anything and
// never opens an employer site: jobs carry pasted posting text and a fixture URL.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installScenarioClaude } from './scenario-claude.mjs';
import { jobById, startApp, taskById, waitFor } from './installed-app.mjs';
import { candidate } from '../../plainhand/test-fixtures.mjs';

const PRELOAD = fileURLToPath(new URL('../../tests/helpers/journey-preload.mjs', import.meta.url));
const POSTING = 'LOCAL FIXTURE, NOT A REAL EMPLOYER. Acme Robotics seeks a Graduate Mechanical Engineer in Boston to design lightweight chassis components, run physical tests and write up the results. Entry-level.';
const RESUME = 'Test Graduate\nBoston, US · graduate@example.invalid\n\nPROJECTS\nDesigned and tested a lightweight chassis for a Formula SAE team.\n\nEDUCATION\nB.S. Mechanical Engineering, Example University, 2027.';
// Words a person with nobody to ask should never be shown as the reason something failed.
const JARGON = /\bexit(?:ed)? (?:with )?code\b|\bstack\b|\bENOENT\b|\bundefined\b|\bnull\b|TypeError|SyntaxError|\[object Object\]/;
// A finished task is 'complete' (or 'done' in older records), 'failed', 'interrupted' or 'canceled'.
const FINISHED = ['complete', 'done', 'failed', 'interrupted', 'canceled'];
const SUCCEEDED = ['complete', 'done'];

function recorder() {
  const checks = [];
  const check = async (name, run) => {
    try { const detail = await run(); checks.push({ name, ok: true, detail: detail == null ? '' : String(detail).slice(0, 400) }); }
    catch (error) { checks.push({ name, ok: false, detail: String(error?.message || error).slice(0, 800) }); }
  };
  return { checks, check };
}

// The stand-in Claude, and the local fixture portals on their real hostnames: the app's
// own browser resolves boards.greenhouse.io and the other ATS names to a loopback HTTPS
// server (tests/helpers/journey-preload.mjs), so the posting check never leaves the machine.
async function bootstrap(user, { port, scenarioDir, log, sites }) {
  const claude = await installScenarioClaude({
    dir: path.join(scenarioDir, 'claude-bin'), appRoot: user.appRoot,
    logFile: path.join(scenarioDir, 'claude-calls.log'), controlFile: path.join(scenarioDir, 'claude-control.json'),
  });
  const env = {
    PATH: [user.shimDir, claude.dir, ...user.env().PATH.split(path.delimiter).slice(1)].join(path.delimiter),
    ...(sites ? { NODE_OPTIONS: `--import=${pathToFileURL(PRELOAD).href}`, PLAINHAND_JOURNEY_HOST_RULES: sites.rules } : {}),
  };
  const start = () => startApp(user, { port, env, log });
  return { claude, start };
}

// Connect Claude, save a profile and add one job, through the API the page uses.
async function setUp(app, { url = 'https://boards.greenhouse.io/acme/jobs/1234' } = {}) {
  let r = await app.api('provider/test', { id: 'claude' });
  assert.equal(r.status, 200, `provider/test → ${r.status} ${JSON.stringify(r.body)}`);
  const state = await app.state();
  r = await app.api('profile', { profile: { ...candidate, resume: RESUME }, revision: state.revision });
  assert.equal(r.status, 200, `profile → ${r.status} ${JSON.stringify(r.body)}`);
  r = await app.api('jobs', { company: 'Acme Robotics', title: 'Graduate Mechanical Engineer', url, description: POSTING });
  assert.equal(r.status, 201, `jobs → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id;
}

async function runTask(app, body, { timeout = 120_000 } = {}) {
  const r = await app.api('tasks', body);
  if (r.status !== 202) return { started: false, response: r };
  const taskId = r.body.taskId;
  const task = await waitFor(`task ${taskId} to finish`, async () => {
    const t = taskById(await app.state(), taskId);
    return t && FINISHED.includes(t.status) ? t : null;
  }, { timeout });
  return { started: true, taskId, task };
}

const humanError = r => {
  const message = r.body?.error;
  assert.ok(r.status >= 400 && r.status < 500, `expected a refusal (4xx), got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  assert.ok(typeof message === 'string' && message.trim().length >= 12, `the refusal has no readable message: ${JSON.stringify(r.body)}`);
  assert.doesNotMatch(message, JARGON, `the refusal shows jargon: ${message}`);
  return message;
};

// ── 1. A power cut in the middle of an evaluation, then a restart and a retry ─────────
export async function crashRecovery(user, ctx) {
  const { checks, check } = recorder();
  const { claude, start } = await bootstrap(user, ctx);
  let app = await start();
  let jobId, taskId;
  try {
    await check('set up: Claude connected, profile saved, job added through the API', async () => { jobId = await setUp(app); return jobId; });
    if (!jobId) return { checks };
    await claude.set({ mode: 'hang' });
    await check('an evaluation starts and is running when the power goes', async () => {
      const r = await app.api('tasks', { kind: 'evaluate', jobId });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      taskId = r.body.taskId;
      await waitFor('the stand-in Claude to be called for the evaluation', async () => /Evaluate this/.test(await readFile(path.join(ctx.scenarioDir, 'claude-calls.log'), 'utf8')), { timeout: 60_000 });
      const t = taskById(await app.state(), taskId);
      assert.ok(t && ['queued', 'running'].includes(t.status), `task is ${t?.status}`);
      return t.status;
    });
    // A queue, not one task: a second role waits behind the running one when the power goes.
    let secondJobId, secondTaskId;
    await check('a second evaluation is waiting in the queue behind it', async () => {
      const added = await app.api('jobs', { company: 'Beta Motors', title: 'Test Engineer', url: 'https://jobs.lever.co/acme/9f8e7d6c-1234-4abc-8def-0123456789ab', description: POSTING.replace('Acme Robotics', 'Beta Motors') });
      assert.equal(added.status, 201, JSON.stringify(added.body));
      secondJobId = added.body.id;
      const r = await app.api('tasks', { kind: 'evaluate', jobId: secondJobId });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      secondTaskId = r.body.taskId;
      const t = taskById(await app.state(), secondTaskId);
      assert.equal(t?.status, 'queued', `the second task is ${t?.status}`);
      return t.status;
    });
    await app.crash();
    await claude.set({ mode: 'ok' });
    // The AI program that was answering runs in its own process group, so a hard kill of
    // Plainhand leaves it running (a real one stops when its answer is done). Record it and
    // stop the stand-in, which would otherwise wait forever.
    const orphans = (await readFile(path.join(ctx.scenarioDir, 'claude-calls.log'), 'utf8')).split('\n').filter(Boolean)
      .map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(entry => entry?.mode === 'hang').map(entry => entry.pid);
    const alive = orphans.filter(pid => { try { process.kill(pid, 0); return true; } catch { return false; } });
    for (const pid of alive) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    checks.push({ name: 'observation: AI programs still running after the hard kill (stopped by the benchmark)', ok: true, detail: alive.length ? `${alive.length} left running (pid ${alive.join(', ')})` : 'none', observation: true });
    app = await start();
    let after;
    await check('after the restart the workspace still has the profile and the job', async () => {
      after = await app.state();
      assert.equal(after.profile?.name, candidate.name);
      assert.ok(jobById(after, jobId), 'the job is gone');
      return `${after.profile.name}; ${after.jobs.length} job`;
    });
    await check('the interrupted evaluation is not left "running" forever and says what happened', async () => {
      const t = taskById(after || await app.state(), taskId);
      assert.ok(t, 'the task record is gone');
      assert.ok(!['queued', 'running'].includes(t.status), `the task still says ${t.status} after a restart`);
      assert.ok(t.message && !JARGON.test(t.message), `message: ${t.message}`);
      return `${t.status}: ${t.message}`;
    });
    await check('the queued evaluation is marked stopped too, not run behind the person\'s back or lost', async () => {
      assert.ok(secondTaskId, 'no queued task was made');
      const t = taskById(await app.state(), secondTaskId);
      assert.ok(t, 'the queued task record is gone');
      assert.equal(t.status, 'interrupted', `the queued task says ${t.status}`);
      assert.ok(t.message && !JARGON.test(t.message), `message: ${t.message}`);
      assert.ok(!jobById(await app.state(), secondJobId).evaluation, 'the queued role has a score it was never given');
      return `${t.status}: ${t.message}`;
    });
    await check('the interrupted evaluation can be retried and finishes with a score', async () => {
      const run = await runTask(app, { kind: 'evaluate', jobId, retryOf: taskId });
      assert.ok(run.started, `retry refused: ${JSON.stringify(run.response?.body)}`);
      assert.ok(SUCCEEDED.includes(run.task.status), `${run.task.status}: ${run.task.message}`);
      const job = jobById(await app.state(), jobId);
      assert.ok(typeof job.evaluation?.score === 'number', 'no score after the retry');
      return `score ${job.evaluation.score}`;
    });
    await check('the stopped queued evaluation can be retried on its own and finishes', async () => {
      const run = await runTask(app, { kind: 'evaluate', jobId: secondJobId, retryOf: secondTaskId });
      assert.ok(run.started, `retry refused: ${JSON.stringify(run.response?.body)}`);
      assert.ok(SUCCEEDED.includes(run.task.status), `${run.task.status}: ${run.task.message}`);
      return `score ${jobById(await app.state(), secondJobId).evaluation?.score}`;
    });
  } finally { await app.stop(); }
  return { checks };
}

// ── 2. The AI account fails in each way people meet, then works; retry recovers ──────
export async function providerFailures(user, ctx) {
  const { checks, check } = recorder();
  const { claude, start } = await bootstrap(user, ctx);
  const app = await start();
  try {
    await claude.set({ mode: 'ok', installed: false });
    await check('with no Claude program, Connections says it is not set up (no false "ready")', async () => {
      const r = await app.api('providers');
      const claudeRow = r.body.find?.(p => p.id === 'claude');
      assert.ok(claudeRow && claudeRow.installed === false, JSON.stringify(claudeRow));
      return `installed=${claudeRow.installed}, installable=${claudeRow.installable}`;
    });
    await claude.set({ mode: 'ok', auth: 'signed-out' });
    await check('signed out: Connections shows sign-in needed', async () => {
      const r = await app.api('providers');
      const row = r.body.find?.(p => p.id === 'claude');
      assert.equal(row?.auth, 'sign-in-needed', JSON.stringify(row));
      return row.auth;
    });
    await claude.set({ mode: 'signed-out' });
    await check('a check-and-use while the account is signed out is refused with a plain next step', async () => {
      const r = await app.api('provider/test', { id: 'claude' });
      const message = humanError(r);
      assert.match(message, /sign/i);
      return message;
    });
    await claude.set({ mode: 'ok' });
    let jobId;
    await check('set up once the account works', async () => { jobId = await setUp(app); return jobId; });
    if (!jobId) return { checks };
    let failed;
    for (const [mode, expect] of [['limit-json', /usage limit/i], ['network', /internet|connect/i], ['overloaded', /busy|try again/i], ['garbage', /./]]) {
      await claude.set({ mode });
      await check(`evaluation with "${mode}" fails visibly with a plain message, nothing half-saved`, async () => {
        const run = await runTask(app, failed ? { kind: 'evaluate', jobId, retryOf: failed.id } : { kind: 'evaluate', jobId });
        assert.ok(run.started, `refused: ${JSON.stringify(run.response?.body)}`);
        assert.equal(run.task.status, 'failed', `status ${run.task.status}`);
        assert.match(run.task.message || '', expect);
        assert.doesNotMatch(run.task.message || '', JARGON);
        const job = jobById(await app.state(), jobId);
        assert.ok(!job.evaluation, 'a failed evaluation left a score behind');
        failed = run.task;
        return run.task.message;
      });
    }
    await claude.set({ mode: 'ok' });
    await check('retrying the last failed evaluation after the account recovers gives a score', async () => {
      assert.ok(failed, 'no failed task to retry');
      const run = await runTask(app, { kind: 'evaluate', jobId, retryOf: failed.id });
      assert.ok(run.started, `retry refused: ${JSON.stringify(run.response?.body)}`);
      assert.ok(SUCCEEDED.includes(run.task.status), `${run.task.status}: ${run.task.message}`);
      return `score ${jobById(await app.state(), jobId).evaluation?.score}`;
    });
    await check('retrying a task that already succeeded is refused, not run twice', async () => {
      const done = (await app.state()).tasks.find(t => t.kind === 'evaluate' && SUCCEEDED.includes(t.status));
      const r = await app.api('tasks', { kind: 'evaluate', jobId, retryOf: done.id });
      return humanError(r);
    });
  } finally { await app.stop(); }
  return { checks };
}

// ── 3. Steps taken out of order are refused with a reason, and change nothing ────────
export async function outOfOrder(user, ctx) {
  const { checks, check } = recorder();
  const { start } = await bootstrap(user, ctx);
  const app = await start();
  try {
    await check('evaluate before any AI is connected or any profile exists is refused with a reason', async () => {
      const added = await app.api('jobs', { company: 'Acme Robotics', title: 'Graduate Mechanical Engineer', url: 'https://boards.greenhouse.io/acme/jobs/1234', description: POSTING });
      assert.equal(added.status, 201, JSON.stringify(added.body));
      const r = await app.api('tasks', { kind: 'evaluate', jobId: added.body.id });
      if (r.status === 202) {
        const t = await waitFor('the task to finish', async () => { const x = taskById(await app.state(), r.body.taskId); return x && FINISHED.includes(x.status) ? x : null; });
        assert.equal(t.status, 'failed', `an evaluation with no AI connected ended ${t.status}`);
        assert.ok(t.message && !JARGON.test(t.message), t.message);
        return `queued then failed: ${t.message}`;
      }
      return humanError(r);
    });
    let jobId;
    await check('set up', async () => { jobId = await setUp(app, { url: 'https://jobs.lever.co/acme/9f8e7d6c-1234-4abc-8def-0123456789ab' }); return jobId; });
    if (!jobId) return { checks };
    await check('approving a packet that was never prepared is refused', async () => humanError(await app.api('packet/approve', { id: jobId })));
    await check('opening the application form before a packet is approved is refused', async () => humanError(await app.api('browser/open', { id: jobId })));
    await check('marking a role Applied without confirming a personal submission is refused', async () => humanError(await app.api('jobs/update', { id: jobId, status: 'Applied' })));
    await check('an unknown task type is refused', async () => humanError(await app.api('tasks', { kind: 'submit', jobId })));
    await check('the same evaluation cannot be queued twice at once', async () => {
      const first = await app.api('tasks', { kind: 'evaluate', jobId });
      assert.equal(first.status, 202, JSON.stringify(first.body));
      const second = await app.api('tasks', { kind: 'evaluate', jobId });
      await waitFor('the first evaluation to finish', async () => { const t = taskById(await app.state(), first.body.taskId); return t && FINISHED.includes(t.status) ? t : null; });
      return humanError(second);
    });
    await check('none of the refused steps changed the role: not approved, not applied', async () => {
      const job = jobById(await app.state(), jobId);
      assert.ok(!job.approvedHash, 'the role shows an approval');
      assert.notEqual(job.status, 'Applied');
      assert.ok(!job.submittedAt, 'the role shows a submission');
      return `status ${job.status || 'none'}, stage ${job.stage || 'none'}`;
    });
  } finally { await app.stop(); }
  return { checks };
}

// ── 4. A low score: the role is held back until the person records a reason ─────────
export async function lowScoreOverride(user, ctx) {
  const { checks, check } = recorder();
  const { claude, start } = await bootstrap(user, ctx);
  const app = await start();
  try {
    let jobId;
    await check('set up', async () => { jobId = await setUp(app); return jobId; });
    if (!jobId) return { checks };
    await claude.set({ mode: 'ok', score: 2.6 });
    await check('a 2.6/5 evaluation is saved with its score and a skip recommendation', async () => {
      const run = await runTask(app, { kind: 'evaluate', jobId });
      assert.ok(SUCCEEDED.includes(run.task?.status), run.task?.message || JSON.stringify(run.response?.body));
      const job = jobById(await app.state(), jobId);
      assert.equal(job.evaluation?.score, 2.6);
      return `${job.evaluation.score} ${job.evaluation.recommendation}`;
    });
    await check('choosing the role without a reason is refused and says to record one', async () => {
      const r = await app.api('jobs/update', { id: jobId, selected: true });
      const message = humanError(r);
      assert.match(message, /reason|why/i);
      assert.ok(!jobById(await app.state(), jobId).selected, 'the role was chosen anyway');
      return message;
    });
    await check('preparing it without a reason is refused and the refusal is readable', async () => {
      const r = await app.api('tasks', { kind: 'prepare', jobId });
      if (r.status === 202) {
        const t = await waitFor('the task to finish', async () => { const x = taskById(await app.state(), r.body.taskId); return x && FINISHED.includes(x.status) ? x : null; });
        assert.equal(t.status, 'failed', `a below-4 role was prepared with no reason (${t.status})`);
        assert.ok(t.message && !JARGON.test(t.message), t.message);
        return `queued then refused: ${t.message}`;
      }
      return humanError(r);
    });
    await check('after the person records a reason, choosing and preparing go ahead and the reason is kept', async () => {
      const set = await app.api('jobs/update', { id: jobId, overrideReason: 'I know the hiring team and the role is a stepping stone into the vehicle group.' });
      assert.equal(set.status, 200, JSON.stringify(set.body));
      const chosen = await app.api('jobs/update', { id: jobId, selected: true });
      assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
      const run = await runTask(app, { kind: 'prepare', jobId }, { timeout: 240_000 });
      assert.ok(run.started, JSON.stringify(run.response?.body));
      assert.ok(SUCCEEDED.includes(run.task.status), `${run.task.status}: ${run.task.message}`);
      const job = jobById(await app.state(), jobId);
      assert.ok(job.overrideReason, 'the reason was dropped');
      assert.ok(job.packet, 'no packet after preparing');
      return 'prepared with reason kept';
    });
    await claude.set({ mode: 'ok', score: 4.4 });
    await check('re-evaluating the unchanged role is stable: same score, packet and reason kept, no new AI call', async () => {
      const calls = async () => (await readFile(path.join(ctx.scenarioDir, 'claude-calls.log'), 'utf8')).split('\n').filter(line => line.includes('Evaluate this')).length;
      const before = await calls();
      const run = await runTask(app, { kind: 'evaluate', jobId });
      assert.ok(SUCCEEDED.includes(run.task?.status), run.task?.message || JSON.stringify(run.response?.body));
      const job = jobById(await app.state(), jobId);
      assert.equal(job.evaluation?.score, 2.6, 'the score changed although nothing about the role or profile did');
      assert.ok(job.overrideReason, 'the reason was dropped');
      assert.ok(job.packet, 'the prepared packet was dropped');
      return `score ${job.evaluation.score}; ${(await calls()) - before} new evaluation call(s)`;
    });
  } finally { await app.stop(); }
  return { checks };
}

// ── 5. "Set up Claude" for real: the public Claude Code package, no account ──────────
// The one provider step that costs nothing and needs no account: Plainhand downloads the
// Claude program into the person's workspace (npm, network). The stand-in is switched to
// "not installed" so the real download runs. Nothing signs in, nothing is asked of Claude.
export async function providerSetup(user, ctx) {
  const { checks, check } = recorder();
  const { claude, start } = await bootstrap(user, ctx);
  await claude.set({ mode: 'ok', installed: false });
  const app = await start();
  try {
    await check('before setup, Connections says Claude is not set up and offers to set it up', async () => {
      const row = (await app.api('providers')).body.find?.(p => p.id === 'claude');
      assert.equal(row?.installed, false, JSON.stringify(row));
      assert.equal(row?.installable, true, JSON.stringify(row));
      return 'not installed, installable';
    });
    await check('"Set up Claude" downloads Claude into the workspace with no Terminal step', async () => {
      const r = await app.api('provider/setup', { id: 'claude' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const bin = path.join(user.workspace, 'data', 'plainhand', 'connectors', 'claude', 'node_modules', '.bin', 'claude');
      assert.ok(existsSync(bin), `no Claude program at ${bin}`);
      return bin.replace(user.home, '~');
    });
    await check('after setup, Connections says ready on this computer and asks to sign in (no false "signed in")', async () => {
      const row = (await app.api('providers')).body.find?.(p => p.id === 'claude');
      assert.equal(row?.installed, true, JSON.stringify(row));
      assert.equal(row?.auth, 'sign-in-needed', JSON.stringify(row));
      return `installed, ${row.auth}`;
    });
  } finally { await app.stop(); }
  return { checks };
}

// ── 6. Updating with no internet ─────────────────────────────────────────────────────
// `plainhand update` and `update-check` inside a network namespace with no network
// (Linux `unshare -rn`). On restricted runners, simulate DNS failure in the fake user's curl.
export async function offlineUpdate(user) {
  const { checks, check } = recorder();
  const probe = spawnSync('unshare', ['-rn', 'true']);
  const isolated = probe.status === 0;
  const env = user.env();
  delete env.PLAINHAND_FAKE_LATEST;
  if (!isolated) env.PLAINHAND_FAKE_OFFLINE = '1';
  checks.push({ name: 'observation: network failure', observation: true, ok: true,
    detail: isolated ? 'isolated Linux network namespace' : 'simulated curl DNS failure' });
  const offline = args => {
    const command = isolated ? ['unshare', '-rn', user.launcher] : [user.launcher];
    return spawnSync(command[0], [...command.slice(1), ...args], { env, encoding: 'utf8', timeout: 180_000 });
  };
  const before = spawnSync(user.launcher, ['--version'], { env, encoding: 'utf8' }).stdout.trim();
  await check('update-check offline says to check the connection and does not fail', async () => {
    const run = offline(['update-check']);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout + run.stderr, /connection/i);
    return (run.stdout + run.stderr).trim().split('\n').at(-1);
  });
  await check('update offline stops with one plain sentence, no developer advice, nothing changed', async () => {
    const run = offline(['update']);
    const text = (run.stdout + run.stderr).trim();
    assert.notEqual(run.status, 0, text);
    assert.match(text, /internet/i, text);
    assert.doesNotMatch(text, /PLAINHAND_VERSION/, `tells a person to set an environment variable:\n${text}`);
    const lines = text.split('\n').filter(Boolean);
    assert.equal(new Set(lines).size, lines.length, `repeats itself:\n${text}`);
    const after = spawnSync(user.launcher, ['--version'], { env, encoding: 'utf8' }).stdout.trim();
    assert.equal(after, before, 'the installed version changed');
    return lines.at(-1);
  });
  return { checks };
}

export const SCENARIOS = { crashRecovery, providerFailures, outOfOrder, lowScoreOverride, providerSetup, offlineUpdate };
