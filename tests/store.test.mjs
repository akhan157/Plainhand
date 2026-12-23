import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { FileStorage, MemoryStorage, normalizePath } from '../core/storage.mjs';
import { emptyState, STATE_FILE, Workspace } from '../core/workspace.mjs';
import { testApp } from './helpers/fixtures.mjs';

class Watched extends MemoryStorage { reads = []; async read(p) { this.reads.push(p); return super.read(p); } }

test('One authoritative store: loading never reads cv.md, profile.yml or a tracker table', async () => {
  const storage = new Watched({ 'cv.md': '# Someone Else', 'config/profile.yml': 'name: Someone Else', 'data/applications.md': '| 1 |' });
  const workspace = await new Workspace(storage).open();
  await workspace.update(s => { s.profile.name = 'Riley Example'; });
  const again = await new Workspace(storage).open();
  assert.equal(again.state.profile.name, 'Riley Example');
  assert.deepEqual([...new Set(storage.reads)], [STATE_FILE]);
  assert.equal((await storage.read('cv.md')).toString(), '# Someone Else');
});
test('A change that fails leaves the workspace exactly as it was', async () => {
  const workspace = await new Workspace(new MemoryStorage()).open();
  await workspace.update(s => { s.profile.name = 'A'; });
  await assert.rejects(workspace.update(s => { s.profile.name = 'B'; throw new Error('no'); }));
  assert.equal(workspace.state.profile.name, 'A');
  assert.equal(workspace.state.revision, 1);
});
test('Changes run one at a time, so none is lost', async () => {
  const workspace = await new Workspace(new MemoryStorage()).open();
  await Promise.all(Array.from({ length: 30 }, () => workspace.update(s => { s.settings.count = (s.settings.count || 0) + 1; })));
  assert.equal(workspace.state.settings.count, 30);
});
test('A damaged file opens the save before it and keeps the damaged bytes', async () => {
  const storage = new MemoryStorage(), workspace = await new Workspace(storage).open();
  await workspace.update(s => { s.profile.name = 'First'; });
  await workspace.update(s => { s.profile.name = 'Second'; });
  await storage.write(STATE_FILE, '{"version":2,');
  const again = await new Workspace(storage).open();
  assert.equal(again.state.profile.name, 'First');
  assert.match(again.notice, /could not be read/);
  assert.ok([...storage.files.keys()].some(k => k.startsWith('workspace.damaged-')));
  await again.update(s => { s.profile.name = 'Third'; });
  assert.equal((await new Workspace(storage).open()).state.profile.name, 'Third');
});
test('A workspace from a newer version is refused, not overwritten', async () => {
  const bytes = JSON.stringify({ ...emptyState(), version: 9 }), storage = new MemoryStorage({ [STATE_FILE]: bytes });
  await assert.rejects(new Workspace(storage).open(), /newer version/);
  assert.equal((await storage.read(STATE_FILE)).toString(), bytes);
});
test('Files on disk are private to the user and paths cannot leave the workspace', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ph-store-'));
  try {
    const storage = new FileStorage(root);
    await storage.write('documents/a.pdf', 'x');
    assert.equal((await stat(path.join(root, 'documents/a.pdf'))).mode & 0o777, 0o600);
    await assert.rejects(storage.write('../escape.txt', 'x'));
    assert.throws(() => normalizePath('/etc/passwd'));
    await writeFile(path.join(root, 'plain.txt'), 'kept'); assert.equal(await readFile(path.join(root, 'plain.txt'), 'utf8'), 'kept');
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('Export and import round-trip the work and never carry permission', async () => {
  const t = await testApp();
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  await t.run('studio.approve', { jobId: t.jobId });
  const { data } = await t.run('export');
  const other = await testApp({ resume: false });
  await other.run('import', { data: JSON.parse(JSON.stringify(data)) });
  const job = other.state().jobs[0];
  assert.equal(job.resume.sections.length, t.state().jobs[0].resume.sections.length);
  assert.equal(job.approval, null);
  assert.equal(job.files, null);
  await assert.rejects(other.run('import', { data }), /replaces everything/);
  await assert.rejects(other.run('import', { data: { hello: 1 }, replace: true }), /not a Plainhand/);
});

// Written by version 1's own server and actions (see "exportedAt"), for a made-up candidate.
const V1 = () => JSON.parse(readFileSync(new URL('./helpers/plainhand-1-export.json', import.meta.url), 'utf8'));
test('A real Plainhand 1 export is added to the workspace, without its approvals', async () => {
  const t = await testApp({ job: false }), out = await t.run('import', { data: V1() }), s = t.state(), job = company => s.jobs.find(j => j.company === company), sent = company => s.submissions.filter(x => x.company === company);
  assert.deepEqual([out.jobs, out.facts, out.answers], [6, 3, 1]);
  assert.equal(s.profile.email, 'riley@example.com'); assert.ok(t.fact(/Trained 6/), 'nothing is replaced'); assert.ok(t.fact(/Calibrated 40 instruments/)); assert.ok(s.profile.links.some(l => /github\.com\/riley-example/.test(l.url)));
  assert.deepEqual(['Acme', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'].map(c => job(c).status), ['rejected', 'applied', 'saved', 'saved', 'saved', 'archived']);
  assert.deepEqual(sent('Acme')[0].outcomes.map(o => o.status), ['interview', 'rejected'], 'an interview that ended in a rejection was still an interview');
  assert.equal(sent('Acme')[0].at, V1().jobs.find(j => j.company === 'Acme').submittedAt);
  assert.equal(sent('Beta').length, 1); assert.equal(sent('Gamma').length, 0, 'taken back in version 1'); assert.ok(s.jobs.every(j => !j.approval));
  assert.match(job('Acme').notes, /Dana Lee/); assert.match(job('Acme').notes, /Phone screen, 2026-12-01/); assert.match(job('Beta').notes, /Send the thank-you note, 2026-12-30/);
  assert.match(s.profile.voice, /The bench was down again/); assert.equal((await t.run('import', { data: V1() })).jobs, 0, 'importing twice adds nothing');
});
test('What was kept from the AI in version 1 is still kept from it', async () => {
  const data = V1(); data.contextPrefs.excludedFields.push('story'); data.contextPrefs.excludedSources.push('cv');
  const t = await testApp({ job: false, resume: false }); await t.run('import', { data }); assert.ok(t.state().privacy.neverSend.includes('Waco, TX'));
  await t.run('fact.add', { kind: 'story', text: 'I trained new hires on the calibration bench.' });
  await t.wait(await t.run('jobs.evaluate', { jobId: t.state().jobs.find(j => j.company === 'Delta').id }));
  assert.ok(t.ai.calls.length); for (const { user } of t.ai.calls) assert.ok(!/Waco|gave up on|Calibrated 40|Dana Lee|thank-you/i.test(user), user);
});
