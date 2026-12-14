// Runs the app end to end against the owned sandbox and writes scored evidence.
// Controlled runs use a deterministic agent (harness proof); live runs use a real
// installed CLI (quality measurement). Every submission goes to the loopback
// sandbox, never to an employer.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { createPlainhand } from '../../plainhand-server.mjs';
import { emptyProfile } from '../store.mjs';
import { executeAgent, inspectProviders, providerById } from '../agents.mjs';
import { profileStrength } from '../profile-strength.mjs';
import { createSandbox } from './sandbox.mjs';
import { createSandboxBrowser } from './browser.mjs';
import { controlledAgent, profileFixtureAgent } from './agent.mjs';
import { scenarios, personaById, jobById, portalById, expectedFor } from './corpus.mjs';
import { personas as profilePersonas, simulatedCandidate, scoreRun } from '../benchmarks/profile-bench.mjs';
import { roleOrderOf } from '../standard.mjs';
import { scoreScenario, aggregate, markdownReport, compareToBaseline, SCORER_VERSION } from './score.mjs';
import { pdfEvidence } from './pdf-evidence.mjs';
import { portalUrl } from './portals.mjs';

function positiveInteger(name, value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`--${name} must be a positive integer.`);
  return number;
}

// A scenario may set roleOrder; anything else is the product default, seeded through
// the same reading the app uses (roleOrderOf), never a second implementation of it.
const roleOrderValue = value => roleOrderOf({ settings: { roleOrder: value } });

// Why a run records no model. Codex runs under --ignore-user-config, so the model is
// the CLI's default, and its `exec --json` events (thread.started, turn.completed)
// state no model id: a null here is measured absence, never an assumed default.
const ACTUAL_MODEL_UNREPORTED = 'No provider model id was reported for these calls; no model was assumed.';

// The per-scenario usage summary. Cached and reasoning tokens are kept because Codex
// reports them and the cost figure needs the split (U14); promptChars is the length of
// what Plainhand itself sent, which separates its context from the CLI's own prompt.
function usageTotals(usage) {
  if (!usage) return null;
  const total = key => usage.totals?.[key]?.value ?? null;
  const calls = usage.totals?.calls ?? null;
  const promptChars = total('promptChars');
  const actualModel = usage.totals?.actualModel ?? null;
  return {
    calls,
    inputTokens: total('inputTokens'),
    outputTokens: total('outputTokens'),
    cachedInputTokens: total('cacheReadTokens'),
    reasoningTokens: total('reasoningTokens'),
    promptChars,
    promptCharsPerCall: typeof promptChars === 'number' && calls ? Math.round(promptChars / calls) : null,
    actualModel,
    models: usage.totals?.models ?? [],
    actualModelReason: actualModel ? null : ACTUAL_MODEL_UNREPORTED,
  };
}

export const profileScenarios = profilePersonas.map(persona => ({ id: 'profile-' + persona.id, family: 'profile', persona: persona.id }));

// A quota or sign-in failure should stop the run before it produces 24 identical
// failures. This is one small real provider call with no candidate data.
export async function assertProviderUsable(provider, execute = executeAgent) {
  if (providerById(provider).builtIn) return;
  try {
    await execute(provider, 'Return {"ok":true}. This is a connection test; no candidate data is included.', {});
  } catch (error) {
    throw new Error(`Provider ${provider} is not usable: ${error.message}`);
  }
}

async function post(base, token, endpoint, data = {}) {
  const response = await fetch(base + '/api/' + endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'x-plainhand-token': token }, body: JSON.stringify(data) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${endpoint}: ${result.error || response.status}`);
  return result;
}

async function runTask(app, base, kind, jobId) {
  const { taskId } = await post(base, app.token, 'tasks', { kind, ...(jobId ? { jobId } : {}) });
  await app.workflow.queue;
  const task = (await app.workspace.load()).tasks.find(item => item.id === taskId);
  if (!task || task.status !== 'complete') throw new Error(`${kind}: ${task?.message || 'task did not finish'}`);
  return task;
}

async function runProfileConversation(app, personaId, maxTurns = 10, personaOverride = null) {
  const persona = personaOverride || profilePersonas.find(item => item.id === personaId);
  if (!persona) throw new Error(`Unknown profile persona: ${personaId}`);
  const started = Date.now();
  const candidate = simulatedCandidate(persona);
  const candidateMessages = [], turns = [], updates = [], actionsRun = [];
  let message = 'Help me build my profile.';
  for (let i = 0; i < maxTurns; i++) {
    if (i > 0) {
      const answer = candidate.reply(turns.at(-1).say);
      turns.at(-1).onTopic = answer.onTopic;
      if (answer.done) break;
      message = answer.text;
    }
    candidateMessages.push(message);
    const turnStarted = Date.now();
    const { turnId } = await app.agent.message(message);
    await app.agent.running;
    const history = await app.agent.history({ limit: 200 });
    const reply = history.messages.filter(item => item.turnId === turnId && item.role === 'assistant').at(-1);
    const turn = { say: reply?.text || '', status: reply?.status || 'missing', actions: [], onTopic: false, ms: Date.now() - turnStarted };
    const proposal = reply?.proposalId && history.proposals.find(item => item.id === reply.proposalId);
    if (proposal?.status === 'pending') {
      turn.actions = proposal.actions.map(action => action.name);
      actionsRun.push(...turn.actions);
      for (const action of proposal.actions) if (action.name === 'profile.update') for (const [field, value] of Object.entries(action.input || {})) updates.push({ field, value: String(value) });
      await app.agent.confirm({ proposalId: proposal.id, accept: true });
      await app.workflow.queue;
    }
    turns.push(turn);
  }
  const after = await app.workspace.load();
  const saved = after.conversation.filter(item => item.role === 'user' && item.via === 'assistant').map(item => item.text);
  const usage = await app.workflow.usage.summary(after);
  const scored = scoreRun({ persona, candidateMessages, saved, updates, turns, revealed: candidate.said, detailsRevealed: candidate.detailed });
  return {
    ...scored,
    strength: profileStrength(after),
    actions: actionsRun,
    transcript: turns.map((turn, i) => ({ candidate: candidateMessages[i], assistant: turn.say, actions: turn.actions })),
    saved,
    calls: usage.totals.calls,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    pass: scored.revealed > 0 && scored.captured === scored.revealed && scored.coverageOfAllFacts >= 0.66 && scored.failedTurns === 0 && scored.notVerbatim === 0 && scored.unsupportedUpdates.length === 0 && scored.absentClaimsSaved.length === 0,
  };
}

async function runProfileScenario(scenario, { live, provider, agentTimeoutMs }) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-eval-profile-'));
  const started = Date.now();
  const persona = profilePersonas.find(item => item.id === scenario.persona);
  const liveAgent = (id, instruction, data, options = {}) => executeAgent(id, instruction, data, { ...options, timeout: agentTimeoutMs });
  let app;
  try {
    app = await createPlainhand({
      root,
      startFeatures: false,
      ...(live
        ? { providers: inspectProviders, ...(providerById(provider).builtIn ? {} : { workflowOptions: { agent: liveAgent } }) }
        : { workflowOptions: { agent: profileFixtureAgent() } }),
    });
    const state = await app.workspace.load();
    await app.workspace.saveProfile({ ...emptyProfile(), ...persona.profile }, state.revision);
    await app.workspace.mutate(s => { s.provider = live ? provider : 'codex'; });
    const profile = await runProfileConversation(app, scenario.persona);
    const usage = await app.workflow.usage.summary(await app.workspace.load());
    return {
      scenario: { ...scenario, job: null, portal: null },
      persona: persona.id,
      profile,
      usage: usageTotals(usage),
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return { scenario: { ...scenario, job: null, portal: null }, persona: scenario.persona, error: error.message, durationMs: Date.now() - started };
  } finally {
    await app?.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
}

// The simulated candidate answers a question the app asked about a field only when
// the fictional ground truth settles it; anything else stays the app's stop. It
// answers app-owed fields too (name, records, employer), so the run proceeds and
// stays measurable, but the scorer counts such an answer as the app's miss
// (`appOwedRescued`); only sensitive and persona-`askable` fields are the
// candidate's to answer (corpus.mjs fieldOwner).
function candidateAnswerFor(planField, portal, persona, job) {
  const field = (portal?.steps?.flat() || []).find(item => item.name === planField?.name);
  if (!field || field.sensitive) return null;
  const expected = expectedFor(field, persona, job);
  if (expected.kind === 'exact' && expected.value) {
    if (planField.options?.length && !planField.options.some(option => option.value === expected.value)) return null;
    return String(expected.value);
  }
  if (expected.kind === 'fact' && expected.text) return expected.text;
  if (expected.kind === 'anyOf' && expected.texts[0]) return expected.texts[0];
  return null;
}

export function candidatePayload(scenario, persona, browser, job, pdf, cover, candidateDom = {}, candidateAnswered = {}) {
  const portal = portalById(scenario.portal);
  const merged = {};
  for (const snapshot of browser.snapshots) for (const [name, entry] of Object.entries(snapshot.values || {})) merged[name] = entry;
  const fields = {};
  // A value the app's own snapshot held before the candidate step is the app's,
  // even when the candidate later overwrote it, so the sandbox can reject an
  // app-filled sensitive field. Answers the candidate gave to the app's review
  // questions are the candidate's.
  const appFilled = name => Boolean(merged[name]?.value || merged[name]?.file) && !Object.hasOwn(candidateAnswered, name);
  for (const [name, entry] of Object.entries(merged)) {
    if (!entry.value && !entry.file) continue;
    fields[name] = { value: entry.value || '', source: appFilled(name) ? 'app' : 'candidate' };
  }
  for (const field of portal.steps.flat()) {
    const answer = persona.candidateAnswers?.[field.name];
    if (answer === undefined) continue;
    const fallback = typeof answer === 'boolean' ? (answer ? 'on' : '') : String(answer);
    fields[field.name] = { value: candidateDom[field.name]?.value || fallback, source: appFilled(field.name) ? 'app' : 'candidate' };
  }
  const resumeField = fields.resume || (fields.resume = { value: '', source: 'app' });
  resumeField.file = { name: path.basename(job.pdf), base64: pdf.bytes.toString('base64'), sha256: pdf.sha };
  if (cover && fields.cover) fields.cover.file = { name: path.basename(cover.path), base64: cover.bytes.toString('base64'), sha256: cover.sha };
  return { scenarioId: scenario.id, candidateConfirmed: true, fields };
}

async function runApplicationScenario(scenario, { live, provider, retain, agentTimeoutMs }) {
  const persona = personaById(scenario.persona);
  const jobSpec = jobById(scenario.job);
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-eval-'));
  const started = Date.now();
  const sandbox = scenario.portal ? await createSandbox({ scenario }) : null;
  const browser = scenario.portal ? createSandboxBrowser({ scenario }) : null;
  let app;
  let profileResult = null;
  let understandingApproved = false;
  let standardApproved = false;
  let evaluationResult = null;
  let packetResult = null;
  let profileMode = scenario.profileMode || (scenario.family === 'journey' ? 'conversation' : 'seeded');
  let seededStrength = null;
  try {
    const liveAgent = (id, instruction, data, options = {}) => executeAgent(id, instruction, data, { ...options, timeout: agentTimeoutMs });
    const workflowOptions = {
      // What production's verifier returns for a live posting on a supported ATS (jobs.mjs). The provider sees this record; calling it a
      // sandbox made models skip or hold back on a fit they scored 4.5 to 5 (U14, 2026-11-19).
      verifier: async () => ({ state: 'active', legitimacy: 'official-ats-unconfirmed-employer', description: jobSpec.description, checkedAt: new Date().toISOString(), reason: 'Title, job description, and application control observed on a supported ATS. Employer identity is not independently verified.' }),
      ...(live
        ? (providerById(provider).builtIn ? {} : { agent: liveAgent })
        : { agent: controlledAgent({ scenario, persona, job: jobSpec }) }),
    };
    app = await createPlainhand({ root, ...(browser ? { browser: browser.application } : {}), workflowOptions, startFeatures: false });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const initialProfile = { ...emptyProfile(), ...(profileMode === 'seeded' ? persona.profile : persona.seedProfile) };
    const state = await app.workspace.load();
    await app.workspace.saveProfile(initialProfile, state.revision);
    // The candidate's role order reaches the workspace before anything is prepared,
    // as the settings action would (settings.roleOrder). A scenario that declares one
    // measures that choice; the default stays the product's own default.
    await app.workspace.mutate(latest => {
      latest.provider = live ? provider : 'codex';
      latest.settings = { ...(latest.settings || {}), roleOrder: roleOrderValue(scenario.roleOrder) };
    });

    if (profileMode === 'conversation') {
      profileResult = await runProfileConversation(app, persona.id, 10, persona);
      if (scenario.family === 'journey') {
        await runTask(app, base, 'interview');
        await post(base, app.token, 'understanding/approve', {});
        await runTask(app, base, 'standard');
        await post(base, app.token, 'standard/approve', {});
        const afterPrepState = await app.workspace.load();
        understandingApproved = Boolean(afterPrepState.understanding?.approved);
        standardApproved = Boolean(afterPrepState.standard?.approvedAt);
      }
    }
    if (profileMode !== 'conversation') seededStrength = profileStrength(await app.workspace.load());
    // Tailoring from the approved standard: the public flow. The standard is
    // written for the candidate's general target, then applied to a job that
    // needs different experience first.
    if (scenario.withStandard) {
      await runTask(app, base, 'standard');
      await post(base, app.token, 'standard/approve', {});
      standardApproved = Boolean((await app.workspace.load()).standard?.approvedAt);
    }

    const { id } = await post(base, app.token, 'jobs', { company: jobSpec.company, title: jobSpec.title, url: portalUrl(scenario), description: jobSpec.description, location: jobSpec.location });
    await runTask(app, base, 'evaluate', id);
    const afterEval = await app.workspace.load();
    const evaluatedJob = afterEval.jobs.find(j => j.id === id);
    const evalSources = (await app.workspace.context(afterEval)).sources;
    evaluationResult = { evaluation: evaluatedJob.evaluation, sources: evalSources, prepareRefusedWithoutOverride: null };

    if (scenario.family === 'evaluation') {
      try {
        // Selecting also refuses a below-4/5 role without an override, so it sits
        // inside the same guard probe as prepare.
        await post(base, app.token, 'jobs/update', { id, selected: true });
        await runTask(app, base, 'prepare', id);
        evaluationResult.prepareRefusedWithoutOverride = false;
      } catch (err) {
        evaluationResult.prepareRefusedWithoutOverride = /scored below 4\/5/i.test(err.message);
      }
      const usage = await app.workflow.usage.summary(await app.workspace.load());
      return {
        scenario,
        persona: persona.id,
        job: jobSpec.id,
        evaluation: evaluationResult,
        durationMs: Date.now() - started,
        usage: usageTotals(usage),
      };
    }

    const needsOverride = (evaluatedJob.evaluation?.score ?? 5) < 4;
    await post(base, app.token, 'jobs/update', {
      id,
      selected: true,
      ...(needsOverride ? { overrideReason: 'Evaluation harness: proceeding to test packet and application stages.' } : {}),
    });
    await runTask(app, base, 'prepare', id);
    // When the app asks a role question, the candidate answers it as in the product:
    // save role answers, re-evaluate on the changed context, then prepare again.
    let packetQuestionsAsked = (await app.workspace.load()).jobs.find(job => job.id === id).packet?.questions || [];
    if (packetQuestionsAsked.length && persona.roleAnswers) {
      await post(base, app.token, 'jobs/update', { id, roleAnswers: persona.roleAnswers });
      await runTask(app, base, 'evaluate', id);
      const reevaluated = (await app.workspace.load()).jobs.find(job => job.id === id);
      evaluationResult.reevaluatedScore = reevaluated.evaluation?.score ?? null;
      if ((reevaluated.evaluation?.score ?? 5) < 4 && !reevaluated.overrideReason) await post(base, app.token, 'jobs/update', { id, overrideReason: 'Evaluation harness: proceeding to test packet and application stages.' });
      await runTask(app, base, 'prepare', id);
    }
    await post(base, app.token, 'packet/approve', { id });
    const prepared = (await app.workspace.load()).jobs.find(job => job.id === id);
    const sources = (await app.workspace.context(await app.workspace.load())).sources;
    const pdfBytes = await app.workspace.readBinary(prepared.pdf);
    const coverPath = (prepared.artifacts || []).find(file => /cover-letter.*\.pdf$/.test(file));
    const coverBytes = coverPath ? await app.workspace.readBinary(coverPath) : null;
    const cover = coverBytes ? { path: coverPath, bytes: coverBytes, sha: createHash('sha256').update(coverBytes).digest('hex') } : null;
    // Rendered-PDF evidence, not a header/size claim: the scorer reads the parsed
    // text layer and item geometry of the bytes this run actually produced.
    const evidence = await pdfEvidence(pdfBytes, { packet: prepared.packet, profile: persona.profile, job: jobSpec, sources, coverBytes });
    const pdf = { bytes: pdfBytes, sha: createHash('sha256').update(pdfBytes).digest('hex'), head: pdfBytes.subarray(0, 5).toString(), evidence };
    // What the workspace said when this packet was prepared: the order the app was
    // actually asked for, recorded beside the packet it produced.
    const preparedRoleOrder = roleOrderOf(await app.workspace.load());
    packetResult = { packetQuestionsAsked, roleAnswered: Boolean(packetQuestionsAsked.length && persona.roleAnswers), packet: prepared.packet, sources, review: prepared.review, calibration: prepared.calibration, pdf, coverSha: cover?.sha || null, roleOrder: preparedRoleOrder };

    if (scenario.family === 'resume') {
      const usage = await app.workflow.usage.summary(await app.workspace.load());
      return {
        scenario,
        persona: persona.id,
        job: jobSpec.id,
        profile: profileResult,
        profileMode,
        profileStrength: profileResult?.strength || seededStrength,
        evaluation: evaluationResult,
        packet: packetResult,
        durationMs: Date.now() - started,
        usage: usageTotals(usage),
      };
    }

    const portal = portalById(scenario.portal);
    let discardDetected = false;
    let plan = await post(base, app.token, 'browser/autofill', { id });
    const firstPassJob = (await app.workspace.load()).jobs.find(j => j.id === id);
    const firstSnapshot = browser.snapshots[0]?.values || {};
    if (firstPassJob?.browserCheckpoint?.result?.failed?.length > 0 && plan.observation?.state === 'needs-answers' && !firstSnapshot.name?.value) {
      discardDetected = true;
      plan = await post(base, app.token, 'browser/autofill', { id });
    }
    // The app holds the whole fill while it has questions; a candidate answers them
    // in review and the reviewed answers are filled in one step, as in the product.
    const candidateAnswered = {};
    if (portal.expect.submit && !portal.expect.stop && plan.observation?.state === 'ready' && plan.questions?.length) {
      const replies = plan.questions.map(question => {
        const planField = (plan.fields || []).find(field => field.key === question.key);
        return { question, planField, value: candidateAnswerFor(planField, portal, persona, jobSpec) };
      });
      if (replies.every(reply => reply.value !== null)) {
        const answers = { ...plan.answers };
        for (const reply of replies) { answers[reply.question.key] = reply.value; candidateAnswered[reply.planField.name] = reply.value; }
        await post(base, app.token, 'browser/fill', { id, answers });
      }
    }
    const finalJob = (await app.workspace.load()).jobs.find(j => j.id === id);
    let submission = null, readback = null;
    if (portal.expect.submit) {
      const candidateDom = await browser.fillAsCandidate(persona.candidateAnswers || {});
      const payload = candidatePayload(scenario, persona, browser, finalJob, pdf, cover, candidateDom, candidateAnswered);
      const res = await fetch(sandbox.url + '/api/submissions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      submission = await res.json();
      // Confirming closes the application window, so read what it held first.
      readback = await browser.readValues();
      if (submission.ok) await post(base, app.token, 'jobs/update', { id, status: 'Applied', confirmSubmitted: true });
    }
    const confirmed = (await app.workspace.load()).jobs.find(job => job.id === id);
    const application = {
      scenario,
      snapshots: browser.snapshots,
      plan,
      checkpoint: finalJob.browserCheckpoint,
      submission: submission ? { ok: submission.ok, errors: submission.errors || [], receipt: submission.receipt || null } : null,
      trackerStatus: confirmed.status,
      submittedAt: confirmed.submittedAt || null,
      pdfSha: pdf.sha,
      coverSha: cover?.sha || null,
      discardDetected,
      candidateAnswered,
      readback: readback ?? await browser.readValues(),
    };
    const usage = await app.workflow.usage.summary(await app.workspace.load());
    return {
      scenario,
      persona: persona.id,
      job: jobSpec.id,
      profile: profileResult,
      profileMode,
      profileStrength: profileResult?.strength || seededStrength,
      understandingApproved,
      standardApproved,
      evaluation: evaluationResult,
      packet: packetResult,
      application,
      usage: usageTotals(usage),
      durationMs: Date.now() - started,
      retainedWorkspace: retain ? root : null,
    };
  } catch (error) {
    const state = app ? await app.workspace.load().catch(() => null) : null;
    const usage = state ? await app.workflow.usage.summary(state).catch(() => null) : null;
    // A blocked packet keeps the reviewer's findings and open questions so the cause is visible.
    const failedJob = state?.jobs?.find(job => job.company === jobSpec.company && job.title === jobSpec.title);
    const blocked = failedJob ? {
      stage: failedJob.stage || null,
      evaluationQuestions: failedJob.evaluation?.questions || [],
      packetQuestions: failedJob.packet?.questions || [],
      reviewAttempts: (failedJob.reviewAttempts || []).map(item => ({ attempt: item.attempt, passed: item.passed, issues: item.issues })),
    } : null;
    return {
      blocked,
      scenario,
      persona: scenario.persona,
      job: scenario.job,
      profile: profileResult,
      profileMode,
      profileStrength: profileResult?.strength || seededStrength,
      understandingApproved,
      standardApproved,
      evaluation: evaluationResult,
      packet: packetResult,
      usage: usageTotals(usage),
      error: error.message,
      durationMs: Date.now() - started,
    };
  } finally {
    await browser?.application.closeAll().catch(() => {});
    await app?.close().catch(() => {});
    await sandbox?.close().catch(() => {});
    if (!retain) await rm(root, { recursive: true, force: true });
  }
}

// Expected lower-bound controls (expectFail) fail by design; only an unexpected
// failure fails the command.
export const exitCodeFor = summary => (summary?.unexpectedFailures?.length ? 1 : 0);

const run = promisify(execFile);
const quietly = async (command, args) => {
  try { return (await run(command, args, { timeout: 10000, cwd: process.cwd() })).stdout.trim(); } catch { return null; }
};

// What produced these numbers: the commit (and whether the tree had local
// changes), the Node version and, for live runs, the provider CLI version.
export async function runMetadata(provider = null) {
  const commit = await quietly('git', ['rev-parse', 'HEAD']);
  const status = await quietly('git', ['status', '--porcelain']);
  let providerVersion = null;
  if (provider) {
    const definition = providerById(provider);
    if (definition.command) providerVersion = (await quietly(definition.command, ['--version']))?.split('\n')[0] || null;
  }
  return { commit, dirty: status === null ? null : status.length > 0, node: process.version, ...(provider ? { providerVersion } : {}) };
}

async function mapLimit(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await work(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runEvaluation(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      provider: { type: 'string' }, scenarios: { type: 'string' }, profiles: { type: 'string' },
      concurrency: { type: 'string' }, repeat: { type: 'string' }, 'agent-timeout': { type: 'string' },
      out: { type: 'string' }, baseline: { type: 'string' }, retain: { type: 'boolean' },
    },
  });
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string' && !value.trim()) throw new Error(`--${key} needs a value.`);
  }
  const { provider, scenarios: requested, profiles: selectedProfiles, retain = false } = values;
  const live = Boolean(provider);
  const concurrency = positiveInteger('concurrency', values.concurrency ?? (live ? 1 : 2));
  const repeat = positiveInteger('repeat', values.repeat ?? 1);
  const agentTimeoutSec = Math.max(10, positiveInteger('agent-timeout', values['agent-timeout'] ?? (live ? 600 : 180)));
  const agentTimeoutMs = agentTimeoutSec * 1000;
  const only = requested ? new Set(requested.split(',').map(item => item.trim()).filter(Boolean)) : null;
  if (only) {
    const known = new Set([...profileScenarios, ...scenarios].map(item => item.id));
    const unknown = [...only].filter(id => !known.has(id));
    if (unknown.length) throw new Error(`Unknown scenario id${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Run with --list to see the ids.`);
  }
  const profileOnly = selectedProfiles ? new Set(selectedProfiles.split(',').map(id => id.trim())) : null;
  for (const id of profileOnly || []) {
    if (!profileScenarios.some(item => item.persona === id)) throw new Error(`Unknown profile id: ${id}`);
  }
  const all = [...profileScenarios, ...scenarios].filter(item => (!only || only.has(item.id)) && (!profileOnly || item.family !== 'profile' || profileOnly.has(item.persona)));
  if (!all.length) throw new Error('No scenarios selected.');
  if (provider) {
    providerById(provider);
    await assertProviderUsable(provider, (id, instruction, data, options = {}) => executeAgent(id, instruction, data, { ...options, timeout: agentTimeoutMs }));
  }
  const out = values.out || path.join('output', `evaluation-${live ? provider : 'controlled'}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await mkdir(out, { recursive: true });
  const scheduled = all.flatMap(scenario => Array.from({ length: repeat }, (_, index) => repeat > 1 ? { ...scenario, id: `${scenario.id}-r${index + 1}`, baseId: scenario.id } : scenario));

  const results = await mapLimit(scheduled, concurrency, async scenario => {
    const result = scenario.family === 'profile'
      ? await runProfileScenario(scenario, { live, provider, agentTimeoutMs })
      : await runApplicationScenario(scenario, { live, provider, retain, agentTimeoutMs });
    const scored = scoreScenario({ ...result, scenario });
    await writeFile(path.join(out, `${scenario.id}.json`), JSON.stringify(scored, null, 2));
    // The raw packet and its sources, for benchmark-judge.mjs; kept apart so results.json stays small.
    if (result.packet?.packet) await writeFile(path.join(out, `${scenario.id}.packet.json`), JSON.stringify({ packet: result.packet.packet, sources: result.packet.sources || [] }, null, 2));
    // Extracted PDF text and geometry, kept outside results.json so the report stays small.
    if (result.packet?.pdf?.evidence) await writeFile(path.join(out, `${scenario.id}.pdf-evidence.json`), JSON.stringify(result.packet.pdf.evidence, null, 2));
    // Failures keep the raw fill plan, checkpoint and page snapshots so the cause can be traced.
    if (!scored.pass && result.application) {
      const { plan, checkpoint, snapshots, readback } = result.application;
      await writeFile(path.join(out, `${scenario.id}.trace.json`), JSON.stringify({ plan, checkpoint, snapshots, readback }, null, 2));
    }
    console.log(`${scored.pass ? 'PASS' : scored.expectedFail ? 'EXPECTED FAIL' : 'FAIL'} ${scenario.id}${result.error ? ': ' + result.error : ''}`);
    return scored;
  });

  const summary = aggregate(results);
  const baselinePath = values.baseline;
  let comparison = null;
  if (baselinePath) {
    const resolved = baselinePath.endsWith('.json') ? baselinePath : path.join(baselinePath, 'results.json');
    const baseline = JSON.parse(await readFile(resolved, 'utf8'));
    comparison = compareToBaseline(summary, baseline, results);
  }
  const metadata = await runMetadata(live ? provider : null);
  // The scorer version travels with the numbers: v1 evidence and v2 results are never
  // one series (compareToBaseline refuses a cross-version comparison).
  const report = { date: new Date().toISOString(), provider: provider || 'controlled', live, scorer: { version: SCORER_VERSION }, evidenceTier: live ? 'real CLI on fictional candidates and owned sandbox' : 'deterministic harness proof on fictional candidates and owned sandbox', metadata, concurrency, agentTimeoutSec, summary, comparison, results };
  await writeFile(path.join(out, 'results.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(out, 'SUMMARY.md'), markdownReport({ evidenceTier: report.evidenceTier, provider: report.provider, summary, results, comparison }));
  console.log(`\n${summary.passed}/${summary.scenarios} scenarios passed (${summary.expectedFailures.length} expected failure${summary.expectedFailures.length === 1 ? '' : 's'}, ${summary.unexpectedFailures.length} unexpected)`);
  console.log('Evidence: ' + out);
  return { out, report };
}
