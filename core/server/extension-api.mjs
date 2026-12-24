// What a connected browser may ask for. Everything here is for the page in front of the
// candidate; nothing here fills or submits a form.
//
//   GET  health    is this Plainhand, and does it know this browser
//   POST match      { url }              which saved role this page is
//   POST capture    { jobId, url, fields } the form's questions, before approval. Returns counts only.
//   POST plan       { jobId, url, fields } answers for this form, from the approved packet
//   GET  file       ?jobId=&kind=        one approved PDF; both hashes are checked every time
//   POST save-job   { company, title, url, description, location }
//   POST submitted  { jobId }            the candidate says they submitted it
import { findJob, UserError } from '../workspace.mjs';
import { captureForm, openQuestions, planForForm, unreviewed } from '../apply/answers.mjs';
import { matchJobResult } from '../apply/posting-match.mjs';
import { assertCanPursue } from '../jobs/evaluate.mjs';
import { approvedPacket, packetStatus } from '../jobs/packet.mjs';
import { isBoardUrl } from '../net/public-web.mjs';
import { extensionCaller } from './pairing.mjs';

export const PREFIX = '/api/extension/';
const LIMIT = { capture: 512 * 1024, questions: 512 * 1024, plan: 512 * 1024, 'save-job': 256 * 1024 }, SMALL = 16 * 1024;
const MATCH = {
  unmatched: 'This page is not one of your saved jobs.',
  ambiguous: 'This page matches more than one of your saved jobs, so Plainhand will not guess. Open the application page of the one you want.',
  conflict: 'This page is a different posting from the one you saved on this site, so Plainhand will not fill it.',
};

export function createExtensionApi({ workspace, storage, service, pairing, version, readJson, send, onChange = () => {} }) {
  const jobOnPage = (state, input) => {
    const job = findJob(state, String(input.jobId || ''));
    // The page has to be that job, whatever the caller says it is.
    if (input.url !== undefined && matchJobResult(state.jobs, String(input.url)).job?.id !== job.id) throw new UserError(MATCH.conflict, { status: 409, code: 'wrong-page' });
    return job;
  };
  const routes = {
    async match({ url }) {
      const s = workspace.state, { job, reason } = matchJobResult(s.jobs, String(url || ''));
      if (!job) return { matched: false, reason, text: MATCH[reason] };
      const status = packetStatus(s, job);
      return { matched: true, jobId: job.id, company: job.company, title: job.title, approved: status.packet === 'approved', ...status, captured: Boolean(job.form), open: openQuestions(job).length, drafted: unreviewed(job).length };
    },
    async capture(input) {
      const out = await workspace.update(s => {
        const job = jobOnPage(s, input);
        if (job.submittedAt) throw new UserError('You already submitted this application.', { status: 409 });
        return { jobId: job.id, ...captureForm(s, job, input) };
      });
      onChange();
      return { ...out, text: out.open ? `Sent ${out.questions} questions to Plainhand. ${out.open} still ${out.open === 1 ? 'needs' : 'need'} an answer there.` : `Sent ${out.questions} questions to Plainhand. All of them have an answer to read.` };
    },
    // Backward-compatible alias for Chrome Web Store 1.4.3 extension (`POST /api/extension/questions`).
    async questions(input) {
      const fields = Array.isArray(input.fields) ? input.fields
        : (Array.isArray(input.questions) ? input.questions : []).map((q, i) => (
          typeof q === 'string'
            ? { key: `q-${i}`, label: q, type: 'textarea', required: false }
            : { key: String(q?.key || q?.id || `q-${i}`), label: String(q?.label || q?.question || ''), type: String(q?.type || 'textarea'), required: Boolean(q?.required), options: q?.options }
        ));
      return routes.capture({ ...input, fields });
    },
    async plan(input) {
      const s = workspace.state, job = jobOnPage(s, input);
      const packet = await approvedPacket(s, job, storage);
      assertCanPursue(s, job);
      const plan = planForForm(s, job, input.fields, { hasCover: Boolean(packet.letter) }), used = Object.values(plan.answers);
      return { jobId: job.id, company: job.company, title: job.title, ...plan, files: { resume: used.includes('__resume__'), cover: used.includes('__cover_letter__') }, pdfHash: packet.pdfHash, coverPdfHash: packet.coverPdfHash, note: 'Check every answer, fill in what is left, then submit it yourself.' };
    },
    async 'save-job'(input) {
      const out = await service.run('jobs.add', { company: input.company, title: input.title, url: input.url, description: input.description, location: input.location, source: 'Browser extension' });
      onChange();
      const job = findJob(workspace.state, out.jobId);
      return { saved: !out.already, jobId: job.id, company: job.company, title: job.title, message: out.already ? 'This job is already in Plainhand.' : isBoardUrl(job.url) ? 'Saved. Add the employer’s own application link in Plainhand before you apply.' : 'Saved to Plainhand.' };
    },
    async submitted(input) {
      const job = findJob(workspace.state, String(input.jobId || ''));
      if (!job.submittedAt) { await service.run('apply.submitted', { jobId: job.id, via: 'extension' }); onChange(); }
      return { status: 'applied', already: Boolean(job.submittedAt) };
    },
  };

  return async function handle(req, res, url) {
    const origin = extensionCaller(req.headers);
    if (origin === false) return send(res, 403, { error: 'Only the Plainhand browser extension can use this.' });
    if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type'); res.setHeader('Access-Control-Max-Age', '600'); }
    if (req.method === 'OPTIONS') { res.statusCode = origin ? 204 : 403; return res.end(); }
    const route = url.pathname.slice(PREFIX.length), get = route === 'health' || route === 'file';
    if (req.method !== (get ? 'GET' : 'POST')) return send(res, 405, { error: 'That is not how this address works.' });
    if (route === 'health') { const { client, expired } = pairing.check(req.headers, origin); return send(res, 200, { ok: true, app: 'plainhand', api: 2, version, connected: Boolean(client), ...(expired ? { expired: true } : {}) }); }
    if (route === 'pair/start') return send(res, 201, pairing.start({ origin, ...await readJson(req, SMALL) }));
    if (route === 'pair/claim') { const issued = await pairing.claim({ origin, ...await readJson(req, SMALL) }); return issued ? send(res, 200, { status: 'connected', ...issued, version }) : send(res, 202, { status: 'waiting' }); }
    const allowed = () => { const { client, error, expired } = pairing.check(req.headers, origin); if (!client) throw new UserError(error, { status: 401, code: expired ? 'expired' : 'unknown' }); return client; };
    const client = allowed();
    if (route === 'disconnect') { await pairing.revoke(client.id); return send(res, 200, { ok: true }); }
    if (route === 'file') {
      const file = await service.file(url.searchParams.get('jobId') || '', url.searchParams.get('kind') === 'cover' ? 'letter' : 'resume');
      allowed();
      res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${file.name}"`, 'Access-Control-Expose-Headers': 'Content-Disposition' });
      return res.end(file.bytes);
    }
    if (!Object.hasOwn(routes, route)) return send(res, 404, { error: 'Not found.' });
    const input = await readJson(req, LIMIT[route] || SMALL);
    // Revoked while the request was still arriving: refused.
    allowed();
    return send(res, 200, await routes[route](input));
  };
}
