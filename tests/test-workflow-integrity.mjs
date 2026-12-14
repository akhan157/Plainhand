// Workflow and data integrity across several roles: edits after approval, work that was
// already running when the candidate confirmed a submission, roles that share a company
// and title, and a workspace moved to another computer. Each test drives the real
// registry and task queue with the synthetic fixture agent; nothing leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest } from '../plainhand/store.mjs';
import { exportWorkspace, importWorkspace } from '../plainhand/workspace-import.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const verifier = async () => ({ state: 'active', legitimacy: 'synthetic-test', description: 'Mechanical Engineer designing and testing lightweight chassis components. '.repeat(8), checkedAt: new Date().toISOString() });
// A new file per packet version, like the real renderer, so a replaced packet is visible.
const renderer = async (workspace, state, job, packet) => {
  const pdf = `output/test-${job.id}-${digest(packet).slice(0, 8)}.pdf`;
  await workspace.write(pdf, 'test-pdf');
  return { pdf, pdfHash: digest(Buffer.from('test-pdf')), artifacts: [pdf] };
};

async function boot(t, agent = fixtureAgent) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-integrity-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false, workflowOptions: { agent, verifier, renderer } });
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
  const settle = async () => {
    for (let i = 0; i < 1500; i++) {
      await app.workflow.queue;
      const state = await app.workspace.load();
      if (!state.tasks.some(task => ['queued', 'running'].includes(task.status))) return state;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('tasks did not settle');
  };
  const state = await app.workspace.load();
  await app.workspace.saveProfile({ ...state.profile, ...candidate }, state.revision);
  await app.workspace.mutate(latest => { latest.provider = 'codex'; });
  const add = async (company, title, url) => (await ui('jobs.add', { company, title, url })).result.id;
  const evaluate = async id => { await ui('tasks.evaluate', { jobId: id }); return settle(); };
  const approved = async (company, title, url) => {
    const id = await add(company, title, url);
    await evaluate(id);
    await ui('jobs.select', { jobId: id, selected: true });
    await ui('tasks.prepare', { jobId: id });
    const settled = await settle();
    const task = settled.tasks.find(item => item.kind === 'prepare' && item.jobId === id);
    assert.equal(task.status, 'complete', task.message);
    await ui('packet.approve', { jobId: id });
    return id;
  };
  const job = async id => (await app.workspace.load()).jobs.find(item => item.id === id);
  const tracker = async () => readFile(path.join(root, 'data/applications.md'), 'utf8');
  return { root, app, ui, settle, add, evaluate, approved, job, tracker };
}
const rows = text => text.split('\n').filter(line => /^\|\s*\d+\s*\|/.test(line));

test('a role whose title has brackets keeps exactly one tracker row however often it is synced', async t => {
  const { ui, approved, tracker, job } = await boot(t);
  const id = await approved('Beta Motors', 'Design Engineer [Remote]', 'https://job-boards.greenhouse.io/beta/jobs/3003');
  await ui('jobs.setStatus', { jobId: id, status: 'Discarded' });
  await ui('jobs.setStatus', { jobId: id, status: 'Apply' });
  const lines = rows(await tracker()).filter(line => line.includes('Beta Motors'));
  assert.equal(lines.length, 1, `one row per role, got:\n${lines.join('\n')}`);
  assert.match(lines[0], /\| Apply \|/);
  assert.equal((await job(id)).status, 'Apply');
});

test('a status edited by hand in the tracker reaches a role whose title has brackets', async t => {
  const { app, root, approved, job } = await boot(t);
  const id = await approved('Beta Motors', 'Design Engineer [Remote]', 'https://job-boards.greenhouse.io/beta/jobs/3004');
  const file = path.join(root, 'data/applications.md');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, (await readFile(file, 'utf8')).replace('| Apply |', '| Interview |'));
  assert.equal((await job(id)).status, 'Interview');
  await app.workspace.mutate(() => {});
  assert.equal((await job(id)).status, 'Interview');
});

test('two postings with the same company and title never take each other’s tracker status', async t => {
  const { ui, add, evaluate, job } = await boot(t);
  const older = await add('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/1001');
  const newer = await add('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/2002');
  await evaluate(newer);
  await ui('jobs.setStatus', { jobId: newer, status: 'Rejected' });
  assert.equal((await job(newer)).status, 'Rejected');
  const untouched = await job(older);
  assert.equal(untouched.evaluation, undefined, 'the older posting was never evaluated');
  assert.notEqual(untouched.status, 'Rejected', 'a role nobody evaluated or rejected is not marked Rejected');
});

test('narrowing or widening what the AI sees clears packet approvals, and the kit refuses a stale packet', async t => {
  const { app, ui, approved, job, evaluate, settle } = await boot(t);
  const a = await approved('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/1001');
  const b = await approved('Beta Motors', 'Design Engineer', 'https://job-boards.greenhouse.io/beta/jobs/3003');
  assert.ok((await job(a)).approvedHash && (await job(b)).approvedHash);
  const excluded = await ui('context.exclude', { fields: ['compensation'] });
  assert.equal((await job(a)).approvedHash, null, 'the action says it clears approvals');
  assert.equal((await job(b)).approvedHash, null);
  const digestView = (await ui('workspace.digest', {})).result;
  assert.ok(digestView.attention.some(item => item.kind === 'review-packet' && item.jobId === a));
  await assert.rejects(ui('jobs.manualKit', { jobId: a }), /approve|regenerated/i);
  await assert.rejects(ui('packet.approve', { jobId: a }), /regenerated/i, 'the packet was built from the wider context');
  // Undoing the exclusion restores the context, but approval is the candidate's to give again.
  await app.registry.undo(excluded.undoToken);
  assert.equal((await job(a)).approvedHash, null);
  await ui('packet.approve', { jobId: a });
  // Sharing a field that was not excluded, or withholding one that is never sent, changes
  // nothing the provider sees, so the approval stands.
  await ui('context.include', { fields: ['compensation'] });
  await ui('context.exclude', { fields: ['phone'] });
  assert.ok((await job(a)).approvedHash);
  // A packet approved while a field was excluded is stale once it is shared again.
  await ui('context.exclude', { fields: ['constraints'] });
  await evaluate(a);
  await ui('tasks.prepare', { jobId: a });
  await settle();
  await ui('packet.approve', { jobId: a });
  await ui('context.include', { fields: ['constraints'] });
  assert.equal((await job(a)).approvedHash, null, 'widening the context clears the approval too');
});

test('the manual kit refuses a packet whose profile changed on disk after approval', async t => {
  const { root, ui, approved } = await boot(t);
  const id = await approved('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/1001');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(root, 'cv.md'), candidate.resume + '\nAdded later: led a robotics outreach club.\n');
  await assert.rejects(ui('jobs.manualKit', { jobId: id }), /regenerated/);
});

test('role answers on one role clear only that role’s approval', async t => {
  const { ui, approved, job } = await boot(t);
  const a = await approved('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/1001');
  const b = await approved('Beta Motors', 'Design Engineer', 'https://job-boards.greenhouse.io/beta/jobs/3003');
  const before = (await job(b)).approvedHash;
  await ui('jobs.setContext', { jobId: a, roleAnswers: 'I can relocate to Boston in June.' });
  assert.equal((await job(a)).approvedHash, null);
  assert.equal((await job(a)).stage, 'needs-refresh');
  assert.equal((await job(b)).approvedHash, before, 'the other role keeps its approval');
  await assert.rejects(ui('packet.approve', { jobId: a }), /regenerated/);
  await ui('packet.approve', { jobId: b });
});

test('a revision already running when the candidate confirms the submission changes nothing that was sent', async t => {
  let gate = null, entered = null;
  const agent = async (id, instruction, data, options) => {
    if (gate && instruction.includes('Prepare a')) { const wait = gate; gate = null; entered(); await wait; }
    return fixtureAgent(id, instruction, data, options);
  };
  const { ui, approved, job, settle } = await boot(t, agent);
  const id = await approved('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/1001');
  let release; gate = new Promise(resolve => { release = resolve; });
  const inside = new Promise(resolve => { entered = resolve; });
  await ui('tasks.revise', { jobId: id, request: 'Make the cover letter shorter please' });
  await inside;
  await ui('jobs.confirmSubmitted', { jobId: id });
  const sent = await job(id);
  release();
  const state = await settle();
  const after = state.jobs.find(item => item.id === id);
  const task = state.tasks.find(item => item.kind === 'revise');
  assert.equal(task.status, 'failed', 'the revision is refused, not silently committed');
  assert.match(task.message, /submitted/);
  assert.equal(after.stage, 'submitted');
  assert.equal(after.status, 'Applied');
  assert.equal(digest(after.packet), sent.submittedPacket.packetHash, 'the packet that was sent is still the packet on the role');
  assert.equal(after.pdf, sent.pdf);
});

test('a submitted application keeps its fit check and posting text as the record', async t => {
  const { ui, approved, job, settle } = await boot(t);
  const id = await approved('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/1001');
  await ui('jobs.confirmSubmitted', { jobId: id });
  const sent = await job(id);
  await ui('tasks.evaluate', { jobId: id }).catch(() => {});
  const state = await settle();
  const after = state.jobs.find(item => item.id === id);
  assert.equal(after.stage, 'submitted');
  assert.equal(after.packetJobHash, sent.packetJobHash, 'the sent packet does not turn stale');
  await assert.rejects(ui('jobs.setContext', { jobId: id, description: 'A different posting text. '.repeat(10) }), /submitted/);
  assert.ok((await job(id)).evaluation, 'the evaluation is kept');
  // The record still moves forward.
  await ui('jobs.setStatus', { jobId: id, status: 'Interview' });
  assert.equal((await job(id)).status, 'Interview');
});

test('a packet imported from another computer cannot be approved until its documents exist here', async t => {
  const source = await boot(t), target = await boot(t);
  const id = await source.approved('Acme Robotics', 'Graduate Mechanical Engineer', 'https://job-boards.greenhouse.io/acme/jobs/1001');
  const data = JSON.parse(JSON.stringify(await exportWorkspace(source.app.workspace)));
  const summary = await importWorkspace({ workspace: target.app.workspace, data });
  assert.equal(summary.approvalsReset, 1);
  const imported = await target.job(id);
  assert.equal(imported.stage, 'needs-refresh');
  assert.equal(await target.app.workspace.readBinary(imported.pdf), null, 'documents do not travel in an export');
  await assert.rejects(target.ui('packet.approve', { jobId: id }), /missing/);
  // Preparing again on this computer makes it approvable.
  await target.ui('tasks.prepare', { jobId: id });
  await target.settle();
  await target.ui('packet.approve', { jobId: id });
  assert.ok((await target.job(id)).approvedHash);
  assert.equal(rows(await target.tracker()).length, 1);
});
