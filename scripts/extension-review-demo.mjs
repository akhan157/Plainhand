#!/usr/bin/env node
// A store reviewer's (or anyone's) zero-AI test of the Plainhand extension.
//
//   node scripts/extension-review-demo.mjs [--port 3210]
//
// Starts local Plainhand on 127.0.0.1 with a throwaway sample workspace in a temp
// folder: a fictional candidate and one fictional role whose application is already
// approved, so "Fill this page" has answers without any AI account. The role's
// application page is httpbin.org's public test form (https://httpbin.org/forms/post),
// which belongs to no employer and only echoes what it is sent. Nothing here touches
// your own Plainhand workspace, and Plainhand never presses the form's submit button.
// Stop it with Ctrl+C; the temp folder is removed.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, now } from '../plainhand/store.mjs';
import { packetIdentity } from '../plainhand/workflow.mjs';

export const REVIEW_FORM = 'https://httpbin.org/forms/post';
export const REVIEW_PROFILE = {
  name: 'Riley Example', email: 'riley@example.invalid', phone: '+1 617 555 0100', location: 'Boston, MA', timezone: 'America/New_York',
  roles: 'Delivery Coordinator', compensation: '$50,000', eligibility: 'US citizen', graduation: '2027',
  links: '', resume: 'Riley Example. Fictional candidate for testing the Plainhand extension.', story: 'Fictional sample.', voice: 'Plain.', constraints: '',
};
// The approved answers, keyed by the test form's own question labels.
export const REVIEW_ANSWERS = [
  { question: 'Customer name:', answer: 'Riley Example' },
  { question: 'Delivery instructions:', answer: 'Plainhand review test: this text came from an approved sample answer.' },
];

// One approved fictional role in this workspace. No AI is called.
export async function seedReviewDemo(workspace) {
  const job = {
    id: 'review-demo', company: 'Plainhand Review Demo', title: 'Delivery Coordinator (fictional)', url: REVIEW_FORM,
    description: 'A fictional role for testing the Plainhand browser extension. Its application page is a public test form.',
    createdAt: now(), stage: 'approved', selected: true,
    evaluation: { score: 4.5, recommendation: 'apply' }, verification: { state: 'active' },
    packet: { answers: REVIEW_ANSWERS.map(item => ({ ...item, evidence: [] })), questions: [], coverLetter: 'Fictional sample.' },
    review: { passed: true, issues: [] },
    pdf: 'output/cv-review-demo.pdf', artifacts: ['output/cv-review-demo.pdf', 'output/cover-letter-review-demo.pdf'],
  };
  await workspace.write(job.pdf, Buffer.from('%PDF-1.4 fictional sample resume\n%%EOF\n'));
  await workspace.write(job.artifacts[1], Buffer.from('%PDF-1.4 fictional sample cover letter\n%%EOF\n'));
  await workspace.mutate(async state => {
    state.profile = { ...state.profile, ...REVIEW_PROFILE };
    const context = await workspace.context(state);
    job.contextHash = context.hash;
    job.packetJobHash = digest([job.url, job.company, job.title, job.description]);
    job.pdfHash = digest(await workspace.readBinary(job.pdf));
    job.approvedHash = packetIdentity(job);
    state.jobs = [job];
  });
  return job;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const portIndex = process.argv.indexOf('--port');
  const port = portIndex >= 0 ? Number(process.argv[portIndex + 1]) : 3210;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Choose a port between 1 and 65535.');
  const [{ createPlainhand }, { fixtureProviders }] = await Promise.all([import('../plainhand-server.mjs'), import('../plainhand/test-fixtures.mjs')]);
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-review-demo-'));
  const app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  await seedReviewDemo(app.workspace);
  app.server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use (Plainhand may already be running). Try --port ${port + 1}.` : error.message);
    process.exit(1);
  });
  await new Promise(resolve => app.server.listen(port, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${app.server.address().port}`;
  console.log(`\n  Plainhand review demo is running at ${address} (sample data only, no AI).`);
  console.log(`  1. In the extension, click Connect to local Plainhand${port === 3210 ? '' : ` (set the address to ${address} first)`}.`);
  console.log(`  2. Open ${REVIEW_FORM} and click Fill this page.`);
  console.log('  Press Ctrl+C to stop. The sample workspace is deleted when you stop.\n');
  const stop = async () => { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true }); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
