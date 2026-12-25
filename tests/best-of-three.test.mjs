import test from 'node:test';
import assert from 'node:assert/strict';
import { checkClaim, keepsFacts, numbersIn } from '../core/evidence/claims.mjs';
import { tells } from '../core/jobs/wording.mjs';
import { renderInline, documentHtml, documentText } from '../core/documents/template.mjs';
import { TEMPLATES } from '../core/documents/format.mjs';
import { rankDiscovered } from '../core/discovery/starter-boards.mjs';
import { insights } from '../core/jobs/tracking.mjs';
import { antigravityArgs } from '../core/ai/connectors.mjs';
import { comparable, sameText } from '../core/text.mjs';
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

test('Inline bold/italic formatting renders safely to HTML, strips cleanly in plain text, and preserves Verified provenance', async () => {
  assert.equal(renderInline('Cut **late deliveries** by *18%* and <script>x</script>'), 'Cut <strong>late deliveries</strong> by <em>18%</em> and &lt;script&gt;x&lt;/script&gt;');
  assert.equal(sameText('Cut **late deliveries** by *18%*.', 'Cut late deliveries by 18%.'), true);
  assert.equal(comparable('Built **Python** & *SQL* pipeline'), comparable('Built Python & SQL pipeline'));

  const t = await testApp();
  await t.run('jobs.start-blank', { jobId: t.jobId });
  const before = await t.run('studio', { jobId: t.jobId, kind: 'resume' });
  const bullet = before.doc.sections.flatMap(s => s.entries).flatMap(e => e.bullets).find(b => /Cut late deliveries/.test(b.text));
  const styled = bullet.text.replace('18%', '**18%**').replace('Python', '*Python*');
  const after = await t.run('studio.edit', { jobId: t.jobId, kind: 'resume', base: before.rev, op: { type: 'text', id: bullet.id, text: styled } });
  assert.equal(after.assessment.items[bullet.id].badge, 'verified');
  assert.match(after.body, /<strong>18%<\/strong>/);
  assert.match(after.body, /<em>Python<\/em>/);
  assert.doesNotMatch(after.plainText, /\*\*18%\*\*/);
  assert.match(after.plainText, /18%/);
  assert.match(documentHtml(after.doc, t.state().profile), /<strong>18%<\/strong>/);
  assert.doesNotMatch(documentText(after.doc, t.state().profile), /\*Python\*/);
  await t.close();
});

test('ATS-safe resume templates switch cleanly and update default format via settings', async () => {
  const t = await testApp();
  await t.run('jobs.start-blank', { jobId: t.jobId });
  const s1 = await t.run('studio', { jobId: t.jobId, kind: 'resume' });
  assert.equal(s1.doc.format.template, 'classic');

  const s2 = await t.run('studio.edit', { jobId: t.jobId, kind: 'resume', base: s1.rev, op: { type: 'format', format: TEMPLATES.modern.patch } });
  assert.equal(s2.doc.format.template, 'modern');
  assert.match(s2.css, /border-left:2\.5pt solid/);

  const s3 = await t.run('studio.edit', { jobId: t.jobId, kind: 'resume', base: s2.rev, op: { type: 'format', format: TEMPLATES.executive.patch } });
  assert.equal(s3.doc.format.template, 'executive');
  assert.equal(s3.doc.format.name.align, 'center');
  assert.match(s3.css, /border-bottom:1\.25pt solid/);

  await t.run('settings.save', { defaultTemplate: 'modern' });
  assert.equal(t.state().settings.resumeFormat.template, 'modern');
  await t.close();
});

test('Discover starter packs bulk-follow without duplicates and local pre-ranking scores roles without leaking private facts', async () => {
  const t = await testApp();
  await t.run('fact.add', { kind: 'bullet', text: 'Designed classified QuarkDrive propulsion unit.', private: true });
  const packs = await t.run('companies.starters');
  assert.ok(packs.length >= 4);
  const firstPack = packs[0];
  const added = await t.run('companies.add-many', { companies: firstPack.companies.slice(0, 2) });
  assert.equal(added.added, 2);
  assert.equal(added.skipped, 0);
  const again = await t.run('companies.add-many', { companies: firstPack.companies.slice(0, 2) });
  assert.equal(again.added, 0);
  assert.equal(again.skipped, 2);

  const ranked = rankDiscovered([
    { title: 'Senior Operations Analyst', description: 'Needs Python, SQL, and Tableau dashboards.' },
    { title: 'QuarkDrive Specialist', description: 'Work on QuarkDrive propulsion.' },
  ], t.state());
  assert.ok(ranked[0].relevance.score > 0);
  assert.ok(ranked[0].relevance.terms.some(term => /python|sql|tableau|operations/i.test(term)));
  assert.equal(ranked[1].relevance.score, 0);
  assert.deepEqual(ranked[1].relevance.terms, []);
  await t.close();
});

test('Insights tracks template performance and surfaces actionable closed-loop suggestions backed by settled outcomes', async () => {
  const t = await testApp();
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  await t.workspace.update(s => {
    s.settings.minimumFit = 50;
    s.submissions = [
      { id: 's1', jobId: 'j1', at: old, via: 'you', score: 85, source: 'Followed company', template: 'modern', company: 'A', title: 'R1', reversedAt: null, outcomes: [{ at: old, status: 'interview' }] },
      { id: 's2', jobId: 'j2', at: old, via: 'you', score: 82, source: 'Followed company', template: 'modern', company: 'B', title: 'R2', reversedAt: null, outcomes: [{ at: old, status: 'interview' }] },
      { id: 's3', jobId: 'j3', at: old, via: 'you', score: 80, source: 'Followed company', template: 'modern', company: 'C', title: 'R3', reversedAt: null, outcomes: [] },
      { id: 's4', jobId: 'j4', at: old, via: 'you', score: 40, source: 'Added by hand', template: 'classic', company: 'D', title: 'R4', reversedAt: null, outcomes: [] },
      { id: 's5', jobId: 'j5', at: old, via: 'you', score: 35, source: 'Added by hand', template: 'classic', company: 'E', title: 'R5', reversedAt: null, outcomes: [] },
      { id: 's6', jobId: 'j6', at: old, via: 'you', score: 30, source: 'Added by hand', template: 'classic', company: 'F', title: 'R6', reversedAt: null, outcomes: [] },
    ];
  });
  const report = insights(t.state());
  assert.equal(report.byTemplate.find(r => r.name === 'Modern').interviews, 2);
  const fitSug = report.suggestions.find(s => s.id === 'raise-min-fit');
  const tplSug = report.suggestions.find(s => s.id === 'top-template');
  assert.ok(fitSug, 'expected raise-min-fit suggestion');
  assert.ok(tplSug, 'expected top-template suggestion');

  await t.run('settings.save', fitSug.apply);
  assert.equal(t.state().settings.minimumFit, 75);
  await t.run('settings.save', tplSug.apply);
  assert.equal(t.state().settings.resumeFormat.template, 'modern');
  assert.ok(antigravityArgs({ effort: 'high' }).includes('--disable-slash-commands'));
  assert.ok(antigravityArgs({ effort: 'high' }).includes('--effort'));
  await t.close();
});
