// The application packet: two PDFs and the answers, and the one gate they all pass
// through. The app, the extension and the Manual Kit call the same functions, so nothing
// can leave Plainhand by a side door.
import { digest } from '../text.mjs';
import { UserError } from '../workspace.mjs';
import { assessDocument } from '../evidence/provenance.mjs';
import { answersHash, unreviewed } from '../apply/answers.mjs';
import { documentHtml, documentText, renderHash, shownNodes } from '../documents/template.mjs';
import { measurePdf } from '../documents/pages.mjs';
import { checkResumeText } from '../documents/ats.mjs';
import { recordTexts } from '../evidence/provenance.mjs';
import { openBlockers } from './evaluate.mjs';

export const SUBMITTED = ['applied', 'responded', 'interview', 'offer', 'rejected'];
const refuse = (message, code) => { throw new UserError(message, { status: 409, code }); };
const slug = value => String(value || '').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 40);
export const fileName = (state, job, kind) => `${[slug(state.profile.name) || 'Resume', slug(job.company), kind === 'letter' ? 'Cover-Letter' : 'Resume'].filter(Boolean).join('-')}.pdf`;

// What the pages would look like right now, contact details included.
export const packetRender = (state, job) => ({ resume: job.resume ? renderHash(job.resume, state.profile) : null, letter: job.letter ? renderHash(job.letter, state.profile) : null });
export function filesCurrent(state, job) {
  const now = packetRender(state, job), f = job.files;
  return Boolean(f?.pdfHash && now.resume && f.resume.render === now.resume && (f.letter?.render || null) === now.letter && Boolean(f.coverPdfHash) === Boolean(now.letter));
}
// Renders both documents and returns new file records with both hashes. Writes only
// content-named files, so a packet that is still in use is never overwritten.
export async function renderPacket(state, job, { render, storage }) {
  if (!job.resume) throw new UserError('Write the application first.');
  const one = async (doc, kind) => {
    // A document that would look the same keeps its file and its hash: editing the letter
    // must not change the resume.
    const same = job.files?.[kind], now = renderHash(doc, state.profile), kept = same?.render === now ? await storage.read(same.path) : null;
    if (kept && digest(kept) === same.hash) return { ...same, text: (await measurePdf(kept)).text };
    const bytes = Buffer.from(await render(documentHtml(doc, state.profile))), hash = digest(bytes), path = `documents/${job.id}/${kind}-${hash.slice(0, 20)}.pdf`;
    const { pages, overflow, text } = await measurePdf(bytes);
    await storage.write(path, bytes);
    return { path, hash, render: renderHash(doc, state.profile), pages, overflow, text };
  };
  const resume = await one(job.resume, 'resume'), letter = job.letter ? await one(job.letter, 'letter') : null;
  const { text, ...resumeFile } = resume;
  const ats = checkResumeText(text, { profile: state.profile, lines: shownNodes(job.resume).map(n => n.text), posting: job.description, record: recordTexts(state).join('\n') });
  return { resume: resumeFile, letter: letter && { path: letter.path, hash: letter.hash, render: letter.render, pages: letter.pages, overflow: letter.overflow }, pdfHash: resume.hash, coverPdfHash: letter?.hash || null, ats, at: new Date().toISOString() };
}

// What an approval covers. A new phone number, a changed answer, a different PDF or a
// different letter each make a different identity.
export function packetIdentity(state, job) {
  const now = packetRender(state, job);
  return digest({ resume: now.resume, letter: now.letter, pdfHash: job.files?.pdfHash || null, coverPdfHash: job.files?.coverPdfHash || null, answers: answersHash(job) });
}
// Everything that stands between this packet and approval, in the order to fix it.
export function approvalIssues(state, job) {
  const out = [];
  if (!job.resume) return [{ code: 'none', text: 'No application has been written for this job yet.' }];
  for (const b of openBlockers(state, job)) out.push({ code: 'blocked', id: b.id, text: b.text });
  for (const [kind, doc] of [['resume', job.resume], ['letter', job.letter]]) for (const nodeId of assessDocument(state, job, doc).open) out.push({ code: 'check', kind, id: nodeId, text: 'A line needs your check.' });
  for (const a of unreviewed(job)) out.push({ code: 'answer', id: a.id, text: `Read the drafted answer to “${a.question.slice(0, 80)}”.` });
  if (!state.profile.name || !state.profile.email) out.push({ code: 'contact', text: 'Add your name and email address first.' });
  for (const check of job.files?.ats?.checks || []) if (check.status === 'fail' && filesCurrent(state, job) && check.id !== 'order') out.push({ code: 'ats', text: check.detail });
  return out;
}
export function approve(state, job) {
  const issues = approvalIssues(state, job);
  if (issues.length) throw new UserError(issues[0].text, { status: 409, code: 'not-ready', issues });
  if (!filesCurrent(state, job)) refuse('The PDFs are out of date. Save the application, then approve it.', 'stale');
  job.approval = { identity: packetIdentity(state, job), pdfHash: job.files.pdfHash, coverPdfHash: job.files.coverPdfHash, at: new Date().toISOString() };
}
export function packetStatus(state, job) {
  if (job.submittedAt) return { packet: 'submitted', text: 'You marked this application as submitted.' };
  if (!job.resume) return { packet: 'none', text: 'Nothing is written for this job yet. Write it and approve it in Plainhand first.' };
  const issues = approvalIssues(state, job);
  if (job.approval && !issues.length && filesCurrent(state, job) && job.approval.identity === packetIdentity(state, job)) return { packet: 'approved', text: 'Approved and ready to fill.' };
  if (job.approval) return { packet: 'stale', text: 'Something changed since you approved this. Read it again and approve it in Plainhand.' };
  return { packet: 'needs-approval', text: 'Read and approve this application in Plainhand first.' };
}
// The gate. Re-reads both PDFs from disk and checks both hashes, whichever one was asked for.
export async function approvedPacket(state, job, storage) {
  const status = packetStatus(state, job);
  if (status.packet !== 'approved') refuse(status.text, status.packet);
  const load = async (record, expected, name) => {
    const bytes = await storage.read(record.path);
    if (!bytes || digest(bytes) !== expected) refuse(`The ${name} file is not the one you approved. Save the application again, then approve it.`, 'tampered');
    return bytes;
  };
  const resume = await load(job.files.resume, job.approval.pdfHash, 'resume');
  const letter = job.approval.coverPdfHash ? await load(job.files.letter, job.approval.coverPdfHash, 'cover letter') : null;
  return { resume, letter, pdfHash: job.approval.pdfHash, coverPdfHash: job.approval.coverPdfHash };
}
export const packetText = (state, job) => ({ resume: job.resume ? documentText(job.resume, state.profile) : '', letter: job.letter ? documentText(job.letter, state.profile) : '' });
