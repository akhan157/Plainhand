// After the fast track a person has a fit check made with only a name and resume. Adding
// target roles and location (which preparing needs) changes the profile, so preparing then
// refuses the old fit check. The page must know that before the person presses Prepare:
// /api/state marks such a role fitStale, and a fresh evaluation clears it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPlainhand } from '../plainhand-server.mjs';
import { digest } from '../plainhand/store.mjs';
import { candidate, fixtureAgent, fixtureProviders } from '../plainhand/test-fixtures.mjs';

const verifier = async () => ({ state: 'active', legitimacy: 'synthetic-test', description: 'Mechanical Engineer designing and testing lightweight chassis components. '.repeat(8), checkedAt: new Date().toISOString() });
const renderer = async (workspace, state, job) => {
  const pdf = `output/test-${job.id}.pdf`;
  await workspace.write(pdf, 'test-pdf');
  return { pdf, pdfHash: digest(Buffer.from('test-pdf')), artifacts: [pdf] };
};

async function settle(app) {
  for (let i = 0; i < 1500; i++) {
    await app.workflow.queue;
    const state = await app.workspace.load();
    if (!state.tasks.some(task => ['queued', 'running'].includes(task.status))) return state;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('tasks did not settle');
}

test('a fit check made before roles and location were added is marked out of date until evaluated again', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-fit-stale-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false, workflowOptions: { agent: fixtureAgent, verifier, renderer } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ui = (name, input) => app.registry.run(name, input, { actor: 'ui' });
  const job = async id => {
    const response = await fetch(`${base}/api/state`, { headers: { 'X-Plainhand-Token': app.token } });
    const body = await response.json();
    return (body.state || body).jobs.find(j => j.id === id);
  };
  try {
    // The fast track: name and resume only, then an evaluation.
    let state = await app.workspace.load();
    await app.workspace.saveProfile({ ...state.profile, name: candidate.name, resume: candidate.resume }, state.revision);
    await app.workspace.mutate(latest => { latest.provider = 'codex'; });
    const { result: { id } } = await ui('jobs.add', { company: 'Acme Robotics', title: 'Graduate Mechanical Engineer', url: 'https://jobs.lever.co/acme/fit-stale' });
    await ui('tasks.evaluate', { jobId: id });
    await settle(app);
    await ui('jobs.select', { jobId: id, selected: true });
    assert.equal((await job(id)).fitStale, false, 'a fresh fit check is not out of date');

    // "Complete profile": roles and location added. The old fit check is now out of date,
    // and preparing would refuse it.
    state = await app.workspace.load();
    await app.workspace.saveProfile({ ...state.profile, roles: candidate.roles, location: candidate.location }, state.revision);
    assert.equal((await job(id)).fitStale, true, 'the page is told the fit check is out of date');
    await ui('tasks.prepare', { jobId: id });
    state = await settle(app);
    // Tasks are listed newest first.
    assert.match(state.tasks.find(t => t.kind === 'prepare').message, /Evaluate this job again first/);

    // Evaluate again: no longer out of date, and preparing works.
    await ui('tasks.evaluate', { jobId: id });
    await settle(app);
    assert.equal((await job(id)).fitStale, false, 'a new fit check clears it');
    await ui('tasks.prepare', { jobId: id });
    state = await settle(app);
    const prepared = state.tasks.find(t => t.kind === 'prepare');
    assert.ok(['complete', 'done'].includes(prepared.status), `${prepared.status}: ${prepared.message}`);
    assert.equal((await job(id)).fitStale, false, 'a role with a packet is judged by the packet, not the fit check');
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
