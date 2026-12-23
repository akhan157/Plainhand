// A made-up candidate, a made-up job and a scripted AI. Nothing here is a real person.
import { createApp } from '../../core/app.mjs';
import { MemoryStorage } from '../../core/storage.mjs';
import { plainPdf } from './plain-pdf.mjs';

export const RESUME = `Riley Example
Austin, TX | riley@example.com | (512) 555-0142 | linkedin.com/in/riley-example

SUMMARY
Operations analyst who turns messy data into decisions.

EXPERIENCE
Senior Operations Analyst    Jan 2021 – Present
Fabrikam Logistics, Austin, TX
• Cut late deliveries by 18% by rebuilding the routing model in Python.
• Helped move 14 reports from spreadsheets to Tableau.
• Trained 6 new analysts on SQL.
Data Analyst    2018 – 2020
Contoso Health, Dallas, TX
• Wrote 30 SQL reports used by nurse managers.
• Tracked supply orders for 4 clinics.

PROJECTS
Bus Finder    2022
• Built a web app that shows live bus times for 200 stops.

EDUCATION
Example State University    2018
B.S. Statistics

SKILLS
Tools: Python, SQL, Tableau, Excel

CERTIFICATIONS
Google Data Analytics Certificate, 2020
`;
export const JOB = {
  company: 'Northwind Freight', title: 'Operations Analyst', location: 'Austin, TX', url: 'https://northwind.example/careers/ops-analyst',
  description: `Northwind Freight moves produce across Texas. We are hiring an Operations Analyst to help our dispatch team plan routes.
You must have 3 years of experience with SQL. Experience with Python is required.
Tableau is a plus. You must hold a Commercial Driver License to move trucks in the yard.
We run 40 trucks from two yards and we care about getting drivers home on time.`,
};
export const evaluationReply = (record, { license = 'unknown' } = {}) => {
  const find = rx => record.filter(f => rx.test(f.text)).map(f => f.id);
  return { summary: 'You have the SQL and Python this job needs. The licence is the open question.', requirements: [
    { text: '3 years of SQL', quote: 'You must have 3 years of experience with SQL.', importance: 'must', kind: 'experience', blocker: false, status: 'met', factIds: find(/SQL/), why: 'You wrote 30 SQL reports.' },
    { text: 'Python', quote: 'Experience with Python is required', importance: 'must', kind: 'skill', status: 'met', factIds: find(/Python/), why: 'You rebuilt a routing model in Python.' },
    { text: 'Tableau', quote: 'Tableau is a plus', importance: 'preferred', kind: 'skill', status: 'partial', factIds: find(/Tableau/), why: 'You helped move reports to Tableau.', question: 'Which dashboards did you build yourself?' },
    { text: 'Commercial Driver License', quote: 'You must hold a Commercial Driver License', importance: 'must', kind: 'credential', blocker: true, status: license, factIds: [], why: 'Your record does not mention one.', question: 'Do you hold a Commercial Driver License?' },
    { text: 'Fluent Spanish', quote: 'Fluent Spanish required', importance: 'must', kind: 'skill', blocker: true, status: 'unmet', factIds: [] },
  ] };
};
const LETTER = ['Northwind plans routes for 40 trucks and wants drivers home on time. That is the kind of problem I like working on.', 'At Fabrikam the routing model had stopped matching what drivers saw on the road. I rebuilt it in Python, and late deliveries fell by 18%.', 'I would like to talk about how your two yards plan the day now.'];
// Answers each task the way a well-behaved model would. Tests override single tasks.
export function scriptedAI(overrides = {}) {
  const calls = [];
  const provider = async ({ user, system, signal }) => {
    if (signal?.aborted) throw new Error('aborted');
    const data = JSON.parse(user.slice(user.indexOf('INPUT:\n') + 7).split('\n\nReply with the JSON object only')[0]);
    const kind = /Return \{"lines"/.test(user) ? 'draft' : /"requirements": \[\{"text"/.test(user) ? 'evaluate' : /Some cover letter paragraphs/.test(user) ? 'repair' : /reads like a specific person wrote it\. Return/.test(user) ? 'humanize' : /careful hiring manager/.test(user) ? 'review' : /employer's application questions/.test(user) ? 'answers' : /one line from the candidate/.test(user) ? 'edit' : 'check';
    calls.push({ kind, data, user, system });
    const id = rx => data.record?.filter(f => rx.test(f.text)).map(f => f.id) || [];
    const usual = {
      evaluate: () => evaluationReply(data.record),
      draft: () => ({ lines: data.lines.map(l => ({ id: l.id, text: /routing model/.test(l.text) ? 'Rebuilt the routing model in Python and cut late deliveries by 18%.' : l.text })), summary: { text: 'Operations analyst who works in SQL and Python and turns messy data into decisions.', factIds: id(/messy data|30 SQL|routing model/) }, letter: { greeting: 'Dear Hiring Team,', paragraphs: LETTER.map((text, i) => ({ text, factIds: i === 1 ? id(/routing model/) : [] })) } }),
      repair: () => ({ paragraphs: [] }), humanize: () => ({ items: data.items.map(({ id, text }) => ({ id, text })) }), review: () => ({ notes: [] }),
      answers: () => ({ answers: data.questions.map(q => ({ id: q.id, text: `I rebuilt a routing model in Python, so I know this work.`, factIds: id(/routing model/), missing: '' })) }),
      edit: () => ({ text: data.line.text.replace(/ by rebuilding the routing model in Python/, ' with a new Python routing model'), note: 'Shorter' }), check: () => ({ ok: true }),
    };
    const value = overrides[kind] ? await overrides[kind](data, usual[kind], calls) : usual[kind]();
    return { text: typeof value === 'string' ? value : JSON.stringify(value), usage: { input: 10, output: 5 }, model: 'scripted' };
  };
  provider.calls = calls;
  return provider;
}
export const testCrypt = { available: async () => true, encrypt: async text => Buffer.from(`sealed:${text}`).toString('base64'), decrypt: async text => Buffer.from(text, 'base64').toString().slice(7) };

export async function testApp({ ai = scriptedAI(), storage = new MemoryStorage(), render = plainPdf, resume = true, job = true, ...rest } = {}) {
  const renders = { count: 0 };
  const chatgpt = { complete: ai, status: async () => ({ status: 'signed-in' }), signOut: async () => {}, close() {}, start: async () => ({ url: 'https://auth.openai.com/x', message: '' }) };
  const app = await createApp({ storage, crypt: testCrypt, appRoot: new URL('../../app/', import.meta.url).pathname, version: '2.0.0-test', chatgpt, lookupOptions: { fetch: async () => { throw new Error('no network in tests'); } }, render: async html => { renders.count++; return render(html); }, log: error => { throw error; }, ...rest });
  await app.workspace.update(s => { s.settings.ai.provider = 'chatgpt'; });
  const run = (name, input) => app.service.run(name, input);
  const wait = async task => { const t = app.service.tasks.get(task.id); await t.done; if (t.state !== 'done') throw Object.assign(new Error(t.error), { code: t.code }); return t.result; };
  if (resume) await run('resume.import', { name: 'riley.txt', text: RESUME });
  const jobId = resume && job ? (await run('jobs.add', JOB)).jobId : null;
  return { ...app, run, wait, ai, renders, storage, jobId, state: () => app.workspace.state, job: () => app.workspace.state.jobs.find(j => j.id === jobId), fact: rx => app.workspace.state.facts.find(f => rx.test(f.text)) };
}
// A job taken all the way to approved.
export async function approvedApp(options) {
  const t = await testApp(options);
  await t.wait(await t.run('jobs.draft', { jobId: t.jobId }));
  await t.run('studio.approve', { jobId: t.jobId });
  return t;
}

export const FIELDS = [
  { key: 'f1', label: 'First name*', type: 'text', required: true }, { key: 'f2', label: 'Last name', type: 'text' }, { key: 'f3', label: 'Email', type: 'email', required: true }, { key: 'f4', label: 'Phone', type: 'tel' },
  { key: 'f5', label: 'Resume/CV', type: 'file', required: true }, { key: 'f6', label: 'Cover letter', type: 'file' },
  { key: 'f7', label: 'Tell us about a process you improved', type: 'textarea', required: true, maxLength: 600 }, { key: 'f8', label: 'Will you now or in the future require sponsorship?', type: 'radio', options: ['Yes', 'No'], required: true },
  { key: 'f9', label: 'Gender', type: 'select-one', options: ['Woman', 'Man', 'Decline'] }, { key: 'f10', label: 'How did you hear about us?', type: 'select-one', options: ['LinkedIn', 'Friend'] },
];
