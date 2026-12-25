import test from 'node:test';
import assert from 'node:assert/strict';
import { checkClaim, keepsFacts, numbersIn } from '../core/evidence/claims.mjs';
import { tells } from '../core/jobs/wording.mjs';
import { testApp } from './helpers/fixtures.mjs';

test('Measurement units are distinguished on figures and rounding keeps strict unsupported rating', () => {
  assert.deepEqual(numbersIn('Cut latency to 10 ms on a 20 mm sensor with $10MM budget.').map(n => [n.value, n.unit]), [
    [10, 'ms'],
    [20, 'mm'],
    [10000000, 'money'],
  ]);
  assert.equal(keepsFacts('Reduced response time to 10 ms.', 'Reduced response time to 10 kg.').ok, false);
  assert.equal(keepsFacts('Machined to 20 mm tolerance.', 'Machined to 20 km tolerance.').ok, false);
  assert.equal(keepsFacts('Cut latency to 10 ms.', 'Latency dropped to 10 ms.').ok, true);

  const near = checkClaim('Cut deploy time by 45%.', {
    linked: ['Cut deploy time by 40%.'],
    record: ['Cut deploy time by 40%.'],
  });
  assert.equal(near.rating, 'unsupported');
  assert.match(near.signals[0].detail, /40%/);
});

test('Wording checks catch chatbot sign-off phrases', () => {
  assert.ok(tells('I hope this helps with your hiring decision!').some(t => /chatbot/i.test(t)));
  assert.ok(tells('Feel free to reach out anytime.').some(t => /chatbot/i.test(t)));
  assert.deepEqual(tells('I rebuilt the routing schedule for 40 trucks.'), []);
});

test('Zero-AI local evaluation works offline, preserves short tech tokens, excludes private facts, and tracks dependencies', async () => {
  const t = await testApp({ job: false });
  await t.workspace.update(s => { s.settings.ai.provider = null; });
  await t.run('fact.add', { kind: 'skill', text: 'Built production C++ and Go services on AWS with SQL.' });
  await t.run('fact.add', { kind: 'bullet', text: 'Secret clearance and proprietary FPGA design.', private: true });
  const { jobId } = await t.run('jobs.add', {
    company: 'Fabrikam Robotics',
    title: 'Systems Engineer',
    location: 'Austin, TX',
    url: 'https://fabrikam.example/jobs/sys-eng',
    description: `• Must know SQL and AWS for telemetry pipelines.
• Hands-on C++ and Go development.
• Preferred: Tableau dashboards.
• Secret clearance and proprietary FPGA design.`,
  });

  const ev = await t.run('jobs.evaluate-local', { jobId });
  assert.equal(ev.mode, 'local');
  assert.equal(t.ai.calls.length, 0);
  const sqlReq = ev.requirements.find(r => /SQL/.test(r.text));
  const cppReq = ev.requirements.find(r => /C\+\+/.test(r.text));
  const privReq = ev.requirements.find(r => /FPGA/.test(r.text));
  assert.equal(sqlReq.status, 'met');
  assert.equal(cppReq.status, 'met');
  assert.equal(privReq.factIds.length, 0);
  assert.ok(ev.score > 0);

  // Adding an unrelated story must not invalidate the local evaluation.
  await t.run('fact.add', { kind: 'story', text: 'I volunteer at a community bike shop on Sundays.' });
  const view = await t.run('job', { jobId });
  assert.deepEqual(view.evaluationChanges, []);
  await t.close();
});

test('Manual requirement evidence mapping recalculates score, enforces manual hard blockers, and blocks private facts', async () => {
  const t = await testApp();
  const ev = await t.run('jobs.evaluate-local', { jobId: t.jobId });
  const req = ev.requirements.find(r => /Commercial Driver License/i.test(r.text)) || ev.requirements[0];
  const privateFact = await t.run('fact.add', { kind: 'bullet', text: 'Private note never to map.', private: true });
  const publicFact = t.fact(/SQL/);

  // Marking as unmet hard blocker stops starting a draft until overridden.
  await t.run('jobs.requirement-map', { jobId: t.jobId, requirementId: req.id, factIds: [privateFact.id], blocker: true, status: 'unmet' });
  const afterBlock = await t.run('job', { jobId: t.jobId });
  const updated = afterBlock.evaluation.requirements.find(r => r.id === req.id);
  assert.deepEqual(updated.factIds, []);
  assert.equal(updated.blocker, true);
  assert.equal(afterBlock.blockers.length, 1);
  await assert.rejects(() => t.run('jobs.start-blank', { jobId: t.jobId }), /Remove the job, or say why you want to go ahead anyway/);

  // Mapping valid public evidence clears the blocker and lifts the score.
  const beforeScore = afterBlock.score;
  const mapped = await t.run('jobs.requirement-map', { jobId: t.jobId, requirementId: req.id, factIds: [publicFact.id], status: 'met' });
  assert.deepEqual(mapped.requirement.factIds, [publicFact.id]);
  assert.ok(mapped.score >= beforeScore);
  await t.run('jobs.start-blank', { jobId: t.jobId });
  assert.ok((await t.run('job', { jobId: t.jobId })).hasDraft);
  await t.close();
});

test('Studio returns plainText, Manual Kit includes Copy all answers, Insights lists submission records, and browsers exposes port + folder', async () => {
  let openedFolder = 0;
  const t = await testApp({ openExtensionFolder: async () => { openedFolder++; } });
  const { port } = await t.server.listen([0]);
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));

  const studioView = await t.run('studio', { jobId: t.jobId, kind: 'resume' });
  assert.match(studioView.plainText, /Riley Example/);
  assert.match(studioView.plainText, /Fabrikam Logistics/);

  await t.run('form.add', { jobId: t.jobId, question: 'Why Northwind?' });
  await t.run('form.add', { jobId: t.jobId, question: 'When can you start?' });
  const answers = (await t.run('job', { jobId: t.jobId })).answers;
  await t.run('form.answer', { jobId: t.jobId, answerId: answers[0].id, answer: 'I like routing problems.' });
  await t.run('form.answer', { jobId: t.jobId, answerId: answers[1].id, answer: 'In two weeks.' });
  await t.run('studio.approve', { jobId: t.jobId });

  const kitFile = await t.service.kitFile(t.jobId);
  assert.match(kitFile.bytes.toString('utf8'), /Copy all answers/);

  await t.run('apply.submitted', { jobId: t.jobId });
  const ins = await t.run('insights');
  assert.equal(ins.records.length, 1);
  assert.equal(ins.records[0].company, 'Northwind Freight');
  assert.equal(ins.records[0].jobId, t.jobId);

  const browsers = await t.run('browsers');
  assert.equal(browsers.port, port);
  assert.equal(browsers.hasExtensionFolder, true);
  await t.run('browsers.open-folder');
  assert.equal(openedFolder, 1);
  await t.close();
});
