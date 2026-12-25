// Everything the app can do, as named actions. The desktop window and the extension reach
// the same functions; neither has a rule the other lacks.
import { digest } from './text.mjs';
import { emptyState, findJob, id, notFound, UserError, validState } from './workspace.mjs';
import * as facts from './evidence/facts.mjs';
import { parseResume } from './evidence/resume-parse.mjs';
import { assessDocument } from './evidence/provenance.mjs';
import { changed, explainChanges } from './evidence/deps.mjs';
import { cleanFormat, DEFAULT_FORMAT, deriveFormat, TEMPLATES } from './documents/format.mjs';
import { applyEdit, findNode, isKind, makeLetter, masterResume } from './documents/model.mjs';
import { documentBody, documentCss, documentHtml, documentText, pageSize, renderHash } from './documents/template.mjs';
import { fitToOnePage, measurePdf, pageLabel, tightened } from './documents/pages.mjs';
import { assertCanPursue, candidateData, answersData, EVALUATE, evaluateLocally, evaluationChanges, hardBlockers, jobData, mapRequirementEvidence, overrideBlocker, readEvaluation } from './jobs/evaluate.mjs';
import { rankFacts } from './jobs/select.mjs';
import { carryLetter, carryOver, draftApplication } from './jobs/draft.mjs';
import { ACTIONS, checkEvidence, suggest } from './jobs/copilot.mjs';
import { approvalIssues, approve, approvedPacket, fileName, filesCurrent, packetStatus, renderPacket } from './jobs/packet.mjs';
import { insights, recordSubmission, reverseSubmission, setStatus } from './jobs/tracking.mjs';
import * as forms from './apply/answers.mjs';
import { manualKit } from './apply/manual-kit.mjs';
import { inspectPosting, integrityRecord, providerDescription } from './discovery/posting-integrity.mjs';
import { lookupPosting } from './discovery/posting-lookup.mjs';
import { compareLooks, discover, listingState } from './discovery/discover.mjs';
import { rankDiscovered, STARTER_PACKS } from './discovery/starter-boards.mjs';
import { findSaved, postingIdentity } from './discovery/identity.mjs';
import { sourceUrl } from './discovery/careers-page.mjs';
import { jobUrl } from './net/public-web.mjs';
import { isV1, readV1 } from './import-v1.mjs';
import { DIRECT, cleanKey, validModel } from './ai/direct.mjs';
import { CONNECTORS } from './ai/connectors.mjs';

const line = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const HISTORY = 60, COALESCE_MS = 4000, MAX_UPLOAD = 15 * 1024 * 1024;

// deps: { workspace, storage, render(html)->bytes, gateway, chatgpt, connectors, secrets, pairing, openUrl, discoverOptions, readText, now }
export function createService(deps) {
  const { workspace, storage, render, gateway, chatgpt, connectors, secrets, pairing, openUrl = () => {}, openExtensionFolder = null, getPort = null } = deps;
  const tasks = new Map(), measured = new Map();
  const now = () => new Date().toISOString();
  const S = () => workspace.state;

  // ---- Background work -------------------------------------------------------------
  // One AI task per job at a time; each can be stopped, and says what it is doing.
  function startTask(kind, jobId, label, work) {
    for (const t of tasks.values()) if (t.state === 'running' && t.jobId === jobId && jobId) throw new UserError('Plainhand is already working on this job.', { status: 409, code: 'busy' });
    const stop = new AbortController(), task = { id: id('task'), kind, jobId, label, stage: label, state: 'running', error: null, result: null, startedAt: Date.now() };
    tasks.set(task.id, task); task.stop = () => stop.abort();
    task.done = (async () => {
      try { task.result = await work({ signal: stop.signal, stage: text => { task.stage = text; } }) ?? null; task.state = 'done'; }
      catch (error) { task.state = stop.signal.aborted ? 'stopped' : 'failed'; task.error = stop.signal.aborted ? 'Stopped. Nothing was changed.' : error instanceof UserError ? error.message : 'Something went wrong. Your work is saved. Try again.'; task.code = error.code; if (!(error instanceof UserError)) deps.log?.(error); }
      finally { task.endedAt = Date.now(); for (const [key, t] of tasks) if (t.state !== 'running' && Date.now() - t.endedAt > 600000) tasks.delete(key); }
    })();
    return task;
  }
  const publicTask = t => ({ id: t.id, kind: t.kind, jobId: t.jobId, label: t.label, stage: t.stage, state: t.state, error: t.error, code: t.code, result: t.result, startedAt: t.startedAt });
  const askWith = signal => (task, instruction, data) => gateway.ask(task, instruction, data, { signal });

  // ---- Documents -------------------------------------------------------------------
  const docOf = (job, kind) => { if (!isKind(kind)) throw notFound('document'); return job[kind] || (() => { throw new UserError('Write the application first.', { code: 'none' }); })(); };
  const historyFile = jobId => `history/${jobId}.json`;
  const readHistory = async jobId => { try { return JSON.parse((await storage.read(historyFile(jobId))) || 'null') || {}; } catch { return {}; } };
  const blank = { undo: [], redo: [] };
  // Every change to a document goes through here, so every change can be undone.
  async function changeDocument(jobId, kind, base, key, change) {
    let result;
    await workspace.update(async s => {
      const job = findJob(s, jobId), doc = docOf(job, kind);
      if (job.submittedAt) throw new UserError('This application was submitted, so its documents are locked. Undo the submission to edit it.', { status: 409, code: 'locked' });
      if (base !== undefined && base !== null && base !== (job.rev?.[kind] || 0)) throw new UserError('This document changed in another window. It has been reloaded.', { status: 409, code: 'stale' });
      const before = structuredClone(doc);
      result = await change(s, job, doc);
      const rev = (job.rev?.[kind] || 0) + 1;
      const history = await readHistory(jobId), h = history[kind] || structuredClone(blank), last = h.undo.at(-1);
      // Typing in one line is one undo step, not one per pause.
      if (!(key && last?.key === key && Date.now() - last.at < COALESCE_MS && !h.redo.length)) h.undo.push({ key, at: Date.now(), doc: before }); else last.at = Date.now();
      h.undo = h.undo.slice(-HISTORY); h.redo = [];
      history[kind] = h;
      await storage.write(historyFile(jobId), JSON.stringify(history));
      job.rev = { ...job.rev, [kind]: rev }; job.updatedAt = now();
    });
    return result;
  }
  async function step(jobId, kind, from, to) {
    await workspace.update(async s => {
      const job = findJob(s, jobId), doc = docOf(job, kind), history = await readHistory(jobId), h = history[kind] || structuredClone(blank), entry = h[from].pop();
      if (job.submittedAt) throw new UserError('This application was submitted, so its documents are locked.', { status: 409, code: 'locked' });
      if (!entry) return;
      h[to].push({ key: null, at: 0, doc: structuredClone(doc) });
      job[kind] = entry.doc; job.rev = { ...job.rev, [kind]: (job.rev?.[kind] || 0) + 1 }; job.updatedAt = now();
      history[kind] = h; await storage.write(historyFile(jobId), JSON.stringify(history));
    });
  }
  async function studio(jobId, kind) {
    const s = S(), job = findJob(s, jobId), doc = job[kind], history = await readHistory(jobId), h = history[kind] || blank;
    const base = { jobId, kind, job: jobRow(s, job), issues: approvalIssues(s, job), files: filesInfo(s, job), answers: job.answers || [], form: job.form ? { at: job.form.at, url: job.form.url, fields: job.form.fields.length } : null, requirements: job.evaluation?.requirements || [], report: job.report || null, changes: job.draftDeps ? explainChanges(changed(s, job, job.draftDeps)) : [] };
    if (!doc) return { ...base, doc: null };
    const assessment = assessDocument(s, job, doc);
    return {
      ...base, rev: job.rev?.[kind] || 0, doc, css: documentCss(doc.format), body: documentBody(doc, s.profile, { edit: true }), plainText: documentText(doc, s.profile), page: pageSize(doc.format), assessment,
      canUndo: h.undo.length > 0, canRedo: h.redo.length > 0, measure: measured.get(renderHash(doc, s.profile)) || null, master: kind === 'resume' ? masterToggles(s, job, doc) : null,
    };
  }
  function masterToggles(s, job, doc) {
    const on = new Set(), rank = rankFacts(s, job), shownRole = new Set();
    for (const section of doc.sections) if (!section.hidden) { for (const n of section.lines) if (!n.hidden) n.factIds.forEach(f => on.add(f)); for (const e of section.entries) if (!e.hidden) { shownRole.add(e.roleId); for (const n of e.bullets) if (!n.hidden) n.factIds.forEach(f => on.add(f)); } }
    const usable = s.facts.filter(f => f.kind !== 'story' && f.include && !facts.isPrivate(s, f));
    return { roles: s.roles.filter(r => !facts.isPrivateRole(s, r)).map(r => ({ id: r.id, kind: r.kind, title: r.title, org: r.org, dates: r.dates, on: shownRole.has(r.id) })), facts: usable.map(f => ({ id: f.id, roleId: f.roleId, kind: f.kind, group: f.group, text: f.text, on: on.has(f.id), score: rank.get(f.id)?.score || 0, reasons: rank.get(f.id)?.reasons || [] })) };
  }
  async function measure(doc, profile = S().profile) {
    const key = renderHash(doc, profile);
    if (!measured.has(key)) {
      const { pages, overflow, lines } = await measurePdf(await render(documentHtml(doc, profile)));
      measured.set(key, { pages, overflow, lines, label: pageLabel({ pages, overflow }) });
      if (measured.size > 200) measured.delete(measured.keys().next().value);
    }
    return measured.get(key);
  }
  const filesInfo = (s, job) => job.files ? { current: filesCurrent(s, job), at: job.files.at, pdfHash: job.files.pdfHash, coverPdfHash: job.files.coverPdfHash, resumePages: job.files.resume.pages, letterPages: job.files.letter?.pages || null, ats: job.files.ats } : null;
  async function savePacket(jobId, then = () => {}) {
    await workspace.update(async s => {
      const job = findJob(s, jobId);
      if (job.submittedAt) throw new UserError('This application was already submitted.', { status: 409, code: 'locked' });
      if (!filesCurrent(s, job)) job.files = await renderPacket(s, job, { render, storage });
      then(s, job);
    });
  }
  // A new phone number or email makes every PDF that shows the old one stale at once.
  // They are rendered again here; approvals are not carried over, because the candidate
  // approved a different page.
  async function refreshFiles() {
    const stale = S().jobs.filter(j => j.files && !j.submittedAt && !filesCurrent(S(), j)).map(j => j.id);
    for (const jobId of stale) await savePacket(jobId).catch(error => deps.log?.(error));
    return stale.length;
  }

  // ---- Jobs ------------------------------------------------------------------------
  function jobRow(s, job) {
    const status = packetStatus(s, job), blockers = hardBlockers(s, job);
    return {
      id: job.id, company: job.company, title: job.title, location: job.location, url: job.url, applyUrl: job.applyUrl, source: job.source || null, status: job.status, savedAt: job.savedAt, submittedAt: job.submittedAt || null, updatedAt: job.updatedAt || job.savedAt,
      score: job.evaluation?.score ?? null, summary: job.evaluation?.summary || '', evaluated: Boolean(job.evaluation), evaluationChanges: evaluationChanges(s, job), blockers, packet: status, listing: job.listing || null, hasDescription: job.description.length > 80, integrity: job.integrity?.verdict || null, openAnswers: forms.openQuestions(job).length,
      met: (job.evaluation?.requirements || []).filter(r => r.status === 'met').length, asked: (job.evaluation?.requirements || []).length,
    };
  }
  function insertJob(s, input) {
    const url = input.url ? jobUrl(input.url) : '', company = line(input.company, 160), title = line(input.title, 200);
    if (!company || !title) throw new UserError('Add the company and the job title.');
    const raw = String(input.description || '').slice(0, 45000).trim(), identity = postingIdentity({ ...input, url, company, title });
    const saved = findSaved(s.jobs, { ...input, url, company, title });
    if (saved) { if (!(saved.aliases ||= []).includes(identity.postingId) && saved.postingId !== identity.postingId) saved.aliases.push(identity.postingId); return { job: saved, already: true }; }
    const job = { id: id('job'), company, title, location: line(input.location, 200), url, applyUrl: input.applyUrl ? jobUrl(input.applyUrl) : '', ...identity, aliases: [], source: line(input.source, 60) || null, original: raw, description: providerDescription(raw), integrity: integrityRecord(raw), status: 'saved', history: [{ at: now(), status: 'saved' }], savedAt: now(), evaluation: null, overrides: {}, roleAnswers: [], form: null, answers: [], resume: null, letter: null, rev: {}, files: null, approval: null, notes: '' };
    s.jobs.unshift(job);
    return { job, already: false };
  }
  async function evaluateJob(jobId, { signal, stage }) {
    const s = S(), job = findJob(s, jobId);
    if (job.description.length < 80) throw new UserError('Paste the job description first, so there is something to compare with.');
    if (!s.facts.length) throw new UserError('Add your resume first, so there is something to compare with.');
    stage?.('Comparing the job with your record');
    const raw = await gateway.ask('evaluate', EVALUATE, { job: jobData(job), ...candidateData(s), answers: answersData(job) }, { signal });
    await workspace.update(live => { const target = findJob(live, jobId); target.evaluation = readEvaluation(live, target, raw); target.updatedAt = now(); });
  }
  async function draftJob(jobId, { signal, stage, auto = false }) {
    const start = S(), job = findJob(start, jobId);
    if (job.submittedAt) throw new UserError('This application was already submitted.', { status: 409, code: 'locked' });
    if (!start.facts.length) throw new UserError('Add your resume first.');
    if (!job.evaluation || evaluationChanges(start, job).length) await evaluateJob(jobId, { signal, stage });
    assertCanPursue(S(), findJob(S(), jobId), { auto });
    const s = structuredClone(S()), input = findJob(s, jobId), baseRev = { ...input.rev };
    const measureEasy = async doc => { const m = await measure(doc, s.profile); if (m.pages <= 1) return m; for (const t of [0.2, 0.35, 0.5]) { const format = tightened(doc.format, t); if ((await measure({ ...doc, format }, s.profile)).pages <= 1) return { ...m, easyFormat: format }; } return m; };
    const result = await draftApplication(s, input, { ask: askWith(signal), signal, onStage: stage, measure: measureEasy });
    if (signal.aborted) throw new UserError('Stopped. Nothing was changed.', { code: 'stopped' });
    await workspace.update(async live => {
      const target = findJob(live, jobId), history = await readHistory(jobId);
      // Edits made while the draft was being written are kept over the draft.
      if (target.resume && (target.rev?.resume || 0) !== (baseRev.resume || 0)) carryOver(target.resume, result.resume);
      if (target.letter && (target.rev?.letter || 0) !== (baseRev.letter || 0)) carryLetter(target.letter, result.letter);
      for (const kind of ['resume', 'letter']) {
        if (target[kind]) { const h = history[kind] || structuredClone(blank); h.undo.push({ key: null, at: 0, doc: target[kind] }); h.undo = h.undo.slice(-HISTORY); h.redo = []; history[kind] = h; }
        target[kind] = result[kind]; target.rev = { ...target.rev, [kind]: (target.rev?.[kind] || 0) + 1 };
      }
      await storage.write(historyFile(jobId), JSON.stringify(history));
      target.report = { ...result.report, at: now() }; target.draftDeps = result.deps; target.suggestions = []; target.updatedAt = now();
      target.files = await renderPacket(live, target, { render, storage });
    });
  }
  async function prepareBest({ signal, stage, limit = 5 }) {
    const outcome = { prepared: [], skipped: [] };
    for (const row of S().jobs.filter(j => j.status === 'saved' && !j.resume && !j.submittedAt && j.description.length >= 80)) {
      if (signal.aborted || outcome.prepared.length >= limit) break;
      const job = findJob(S(), row.id), label = `${job.title}, ${job.company}`;
      try {
        if (!job.evaluation || evaluationChanges(S(), job).length) await evaluateJob(job.id, { signal, stage: () => stage(`Checking ${label}`) });
        assertCanPursue(S(), findJob(S(), job.id), { auto: true });
        stage(`Writing ${label}`);
        await draftJob(job.id, { signal, auto: true, stage: text => stage(`${label}: ${text.toLowerCase()}`) });
        outcome.prepared.push({ id: job.id, label });
      } catch (error) {
        if (!(error instanceof UserError) || ['key', 'credit', 'rate', 'network', 'no-ai', 'signin', 'limit', 'stopped'].includes(error.code)) throw error;
        outcome.skipped.push({ id: job.id, label, why: error.message });
      }
    }
    return outcome;
  }

  // ---- Import ----------------------------------------------------------------------
  const readText = deps.readText;
  async function importResume({ name, data, text }) {
    let body = String(text || ''), format = null;
    if (data) {
      const bytes = Buffer.from(String(data), 'base64');
      if (!bytes.length || bytes.length > MAX_UPLOAD) throw new UserError('Choose a file under 15 MB.');
      body = await readText(name, bytes);
      if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') format = await deriveFormat(bytes).catch(() => null);
    }
    if (body.replace(/\s/g, '').length < 60) throw new UserError('There is not enough text in that file to read. If it is a scan or a photo, paste the text instead.');
    const parsed = parseResume(body);
    return workspace.update(s => {
      const source = facts.addSource(s, { name: name || 'Pasted resume', text: body }), added = facts.mergeParsed(s, source, parsed);
      for (const key of ['name', 'email', 'phone', 'location']) if (!s.profile[key] && parsed.contact[key]) s.profile[key] = parsed.contact[key];
      for (const link of parsed.contact.links) if (!s.profile.links.some(l => l.url === link)) s.profile.links.push({ url: link });
      if (format && !s.settings.resumeFormat) s.settings.resumeFormat = format;
      return { ...added, formatRead: Boolean(format) };
    });
  }
  // An exported workspace brings back work, never permission: approvals, connected
  // browsers and files are left behind.
  function forImport(raw) {
    const state = validState(raw);
    state.extension = { pending: [], clients: [] };
    state.settings.ai = { ...emptyState().settings.ai, models: state.settings.ai.models || {} };
    for (const job of state.jobs) { job.approval = null; job.files = null; if (job.resume) job.resume.format = cleanFormat(job.resume.format); if (job.letter) job.letter.format = cleanFormat(job.letter.format); }
    return state;
  }

  async function importV1(raw) {
    const old = readV1(raw), out = { from: 1, jobs: 0, facts: 0, answers: 0 };
    await workspace.update(s => {
      for (const key of ['name', 'email', 'phone', 'location', 'targetTitles', 'voice']) s.profile[key] ||= old.profile[key];
      for (const word of old.keep.words) if (!s.privacy.neverSend.includes(word)) s.privacy.neverSend.push(word);
      if (old.story) try { facts.addFact(s, { kind: 'story', text: old.story, sourceId: null, private: old.keep.story }); out.facts++; } catch { /* already there */ }
      for (const url of old.profile.links) if (!s.profile.links.some(l => l.url === url)) s.profile.links.push({ url });
      for (const a of old.answers) { forms.saveToBank(s, a.question, a.answer); out.answers++; }
      for (const j of old.jobs) {
        let added; try { added = insertJob(s, j.input); } catch { continue; }
        if (added.already) continue;
        const job = added.job; out.jobs++; job.savedAt = j.savedAt || job.savedAt; job.notes = j.notes;
        if (!j.sentAt) { job.status = j.status === 'archived' ? 'archived' : 'saved'; continue; }
        // Counted from the date version 1 recorded. There is no packet to freeze.
        s.submissions.push({ id: id('sub'), jobId: job.id, at: j.sentAt, via: 'Plainhand 1', score: null, source: job.source, company: job.company, title: job.title, pdfHash: null, coverPdfHash: null, reversedAt: null, outcomes: [] });
        job.beforeSubmit = 'saved'; job.submittedAt = j.sentAt; setStatus(s, job, 'applied', j.sentAt);
        for (const step of j.outcomes) setStatus(s, job, step.status, step.at);
        if (j.status === 'archived') setStatus(s, job, 'archived', j.outcomes.at(-1)?.at || j.sentAt);
      }
    });
    if (old.resume.replace(/\s/g, '').length >= 60) {
      out.facts += (await importResume({ name: 'Plainhand 1 resume', text: old.resume })).facts;
      if (old.keep.resume) await workspace.update(s => { for (const source of s.sources) if (source.name === 'Plainhand 1 resume') source.private = true; });
    }
    return out;
  }

  const record = s => ({ sources: s.sources.map(({ text, ...rest }) => ({ ...rest, length: text.length })), roles: s.roles, facts: s.facts.map(f => ({ ...f, standing: facts.factStanding(s, f), private: Boolean(f.private), hiddenBy: !f.private && facts.isPrivate(s, f) })) });
  async function connections() {
    const on = await gateway.connected(), ai = S().settings.ai;
    return {
      provider: ai.provider, effort: ai.effort, models: ai.models, keychain: await secrets.persistent(),
      chatgpt: chatgpt ? await chatgpt.status() : { status: 'unavailable' },
      keys: Object.values(DIRECT).map(p => ({ id: p.id, name: p.name, company: p.company, keyHint: p.keyHint, keyPage: p.keyPage, note: p.note, connected: on[p.id] })),
      advanced: S().settings.advancedConnections, connectors: S().settings.advancedConnections && connectors ? await Promise.all(Object.keys(CONNECTORS).map(c => connectors.status(c))) : [],
    };
  }

  const actions = {
    // ---- Reading
    async home() { const s = S(); return { revision: s.revision, notice: workspace.notice, profile: s.profile, privacy: s.privacy, settings: s.settings, jobs: s.jobs.map(j => jobRow(s, j)), record: { roles: s.roles.length, facts: s.facts.length }, ai: s.settings.ai.provider, tasks: [...tasks.values()].filter(t => t.state === 'running').map(publicTask), pairing: pairing?.list().requests.length || 0 }; },
    async record() { return record(S()); },
    async job({ jobId }) { const s = S(), job = findJob(s, jobId); return { ...jobRow(s, job), description: job.description, integrity: job.integrity, withheld: inspectPosting(job.original || '').findings?.length || 0, evaluation: job.evaluation, roleAnswers: job.roleAnswers, history: job.history, notes: job.notes, answers: job.answers, form: job.form, submissions: s.submissions.filter(x => x.jobId === job.id), hasDraft: Boolean(job.resume) }; },
    async insights() { return insights(S()); },
    async connections() { return connections(); },
    // What an open window polls: has anything changed, and is anything waiting?
    async pulse() { return { revision: S().revision, tasks: [...tasks.values()].filter(t => t.state === 'running').map(publicTask), pairing: pairing?.list().requests.length || 0 }; },
    async tasks() { return [...tasks.values()].map(publicTask); },
    async task({ taskId }) { const t = tasks.get(taskId); if (!t) throw notFound('task'); return publicTask(t); },
    async 'task.stop'({ taskId }) { tasks.get(taskId)?.stop(); },

    // ---- Profile and record
    async 'profile.save'(input) {
      await workspace.update(s => {
        const p = s.profile;
        for (const key of ['name', 'email', 'phone', 'location', 'targetTitles', 'targetPlaces']) if (input[key] !== undefined) p[key] = line(input[key], 300);
        if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) throw new UserError('Check the email address.');
        if (input.links) p.links = input.links.map(l => ({ url: line(l.url ?? l, 300) })).filter(l => l.url).slice(0, 8);
        if (input.voice !== undefined) p.voice = String(input.voice).slice(0, 12000).trim();
        if (input.needsSponsorship !== undefined) p.needsSponsorship = [true, false].includes(input.needsSponsorship) ? input.needsSponsorship : null;
        if (input.minimumSalary !== undefined) p.minimumSalary = Number(String(input.minimumSalary ?? '').replace(/[^\d]/g, '')) || null;
        if (input.dealbreakers) p.dealbreakers = input.dealbreakers.map(d => line(d, 80)).filter(Boolean).slice(0, 30);
        if (input.neverSend) s.privacy.neverSend = input.neverSend.map(d => line(d, 200)).filter(d => d.length > 1).slice(0, 50);
      });
      return { refreshed: await refreshFiles() };
    },
    async 'settings.save'(input) {
      await workspace.update(s => {
        const x = s.settings;
        if (input.autoPrepare !== undefined) x.autoPrepare = Boolean(input.autoPrepare);
        if (input.advancedConnections !== undefined) x.advancedConnections = Boolean(input.advancedConnections);
        if (input.minimumFit !== undefined) x.minimumFit = Math.max(0, Math.min(100, Number(input.minimumFit) || 0));
        if (input.silenceDays !== undefined) x.silenceDays = Math.max(7, Math.min(90, Number(input.silenceDays) || 21));
        if (input.resumeFormat) x.resumeFormat = cleanFormat(input.resumeFormat);
        if (input.defaultTemplate && TEMPLATES[input.defaultTemplate]) {
          const base = cleanFormat(x.resumeFormat || DEFAULT_FORMAT);
          const patch = TEMPLATES[input.defaultTemplate].patch;
          x.resumeFormat = cleanFormat({ ...base, ...patch, font: { ...base.font, ...patch.font }, name: { ...base.name, ...patch.name }, contact: { ...base.contact, ...patch.contact }, headings: { ...base.headings, ...patch.headings }, entry: { ...base.entry, ...patch.entry }, source: 'edited' });
        }
        if (['low', 'medium', 'high'].includes(input.effort)) x.ai.effort = input.effort;
      });
    },
    async 'resume.import'(input) { return importResume(input); },
    async 'fact.add'(input) { return workspace.update(s => facts.addFact(s, { ...input, id: undefined, sourceId: null, private: Boolean(input.private) })); },
    async 'fact.edit'({ factId, ...patch }) { return workspace.update(s => facts.editFact(s, factId, patch)); },
    async 'fact.remove'({ factId }) { await workspace.update(s => { facts.removeFact(s, factId); }); },
    async 'fact.move'({ factId, before }) { await workspace.update(s => { const to = before ? s.facts.findIndex(f => f.id === before) : s.facts.length, from = s.facts.findIndex(f => f.id === factId); facts.moveItem(s.facts, factId, to > from ? to - 1 : to); }); },
    async 'role.add'(input) { return workspace.update(s => facts.addRole(s, { ...input, id: undefined, sourceId: null })); },
    async 'role.edit'({ roleId, ...patch }) { return workspace.update(s => facts.editRole(s, roleId, patch)); },
    async 'role.remove'({ roleId }) { await workspace.update(s => { facts.removeRole(s, roleId); }); },
    async 'role.move'({ roleId, to }) { await workspace.update(s => facts.moveItem(s.roles, roleId, to)); },
    async 'source.edit'({ sourceId, private: hide }) { await workspace.update(s => { const x = s.sources.find(y => y.id === sourceId); if (!x) throw notFound('file'); x.private = Boolean(hide); }); },
    async 'answers.bank'() { return S().answers; },
    async 'answers.forget'({ answerId }) { await workspace.update(s => { s.answers = s.answers.filter(a => a.id !== answerId); }); },

    // ---- Finding and saving jobs
    async 'jobs.lookup'({ url }) { const link = jobUrl(url); const found = await lookupPosting(link, deps.lookupOptions || {}).catch(() => null); return found ? { ...found, url: link } : { url: link }; },
    async 'jobs.add'(input) {
      const out = await workspace.update(s => { const { job, already } = insertJob(s, input); return { jobId: job.id, already }; });
      const s = S(), job = findJob(s, out.jobId);
      if (!out.already && s.settings.autoPrepare && s.settings.ai.provider && job.description.length >= 80 && s.facts.length) startTask('prepare', job.id, 'Checking this job', ctx => draftJob(job.id, { ...ctx, auto: true }));
      return out;
    },
    async 'jobs.edit'({ jobId, ...patch }) {
      await workspace.update(s => {
        const job = findJob(s, jobId);
        for (const [key, max] of [['company', 160], ['title', 200], ['location', 200]]) if (patch[key] !== undefined) job[key] = line(patch[key], max) || job[key];
        for (const key of ['url', 'applyUrl']) if (patch[key] !== undefined) job[key] = patch[key] ? jobUrl(patch[key]) : '';
        if (patch.description !== undefined) { const raw = String(patch.description).slice(0, 45000).trim(); Object.assign(job, { original: raw, description: providerDescription(raw), integrity: integrityRecord(raw) }); }
        if (patch.notes !== undefined) job.notes = String(patch.notes).slice(0, 5000);
      });
    },
    async 'jobs.remove'({ jobId }) { await workspace.update(s => { const job = findJob(s, jobId); if (job.submittedAt) { setStatus(s, job, 'archived'); return; } s.jobs = s.jobs.filter(j => j !== job); }); },
    async 'jobs.status'({ jobId, status }) { await workspace.update(s => setStatus(s, findJob(s, jobId), status)); },
    async 'jobs.evaluate'({ jobId }) { findJob(S(), jobId); return publicTask(startTask('evaluate', jobId, 'Comparing the job with your record', ctx => evaluateJob(jobId, ctx))); },
    async 'jobs.evaluate-local'({ jobId }) {
      return workspace.update(s => {
        const job = findJob(s, jobId);
        job.evaluation = evaluateLocally(s, job);
        job.updatedAt = now();
        return job.evaluation;
      });
    },
    async 'jobs.requirement-map'({ jobId, requirementId, factIds, importance, blocker, status }) {
      return workspace.update(s => {
        const job = findJob(s, jobId);
        const req = mapRequirementEvidence(s, job, requirementId, { factIds, importance, blocker, status });
        job.updatedAt = now();
        return { requirement: req, score: job.evaluation.score };
      });
    },
    async 'jobs.answer'({ jobId, requirementId, question, answer }) {
      await workspace.update(s => {
        const job = findJob(s, jobId), text = String(answer || '').trim().slice(0, 3000), req = job.evaluation?.requirements.find(r => r.id === requirementId), ask = line(question || req?.question, 300);
        if (!ask) throw notFound('question');
        const same = job.roleAnswers.find(a => a.question === ask);
        if (same) same.answer = text; else job.roleAnswers.push({ id: id('ra'), question: ask, answer: text });
      });
    },
    async 'jobs.override'({ jobId, blockerId, reason }) { await workspace.update(s => overrideBlocker(s, findJob(s, jobId), blockerId, reason)); },
    async 'jobs.restore-blocker'({ jobId, blockerId }) { await workspace.update(s => { delete findJob(s, jobId).overrides[blockerId]; }); },
    async 'jobs.draft'({ jobId }) { assertCanPursue(S(), findJob(S(), jobId)); return publicTask(startTask('draft', jobId, 'Writing your application', ctx => draftJob(jobId, ctx))); },
    // No AI needed: the master resume, selected and trimmed for this job, ready to edit.
    async 'jobs.start-blank'({ jobId }) {
      await workspace.update(async s => {
        const job = findJob(s, jobId);
        if (!s.facts.length) throw new UserError('Add your resume first.');
        assertCanPursue(s, job);
        if (job.resume) return;
        job.resume = masterResume(s, s.settings.resumeFormat || DEFAULT_FORMAT); job.letter = makeLetter({ format: s.settings.resumeFormat || DEFAULT_FORMAT }); job.rev = { resume: 1, letter: 1 }; job.updatedAt = now();
      });
    },
    async 'jobs.prepare-best'() { if ([...tasks.values()].some(t => t.kind === 'prepare-best' && t.state === 'running')) throw new UserError('Plainhand is already preparing applications.', { code: 'busy' }); return publicTask(startTask('prepare-best', null, 'Preparing your best matches', prepareBest)); },

    async companies() { return S().companies.map(({ looks, results, ...c }) => ({ ...c, lastLook: looks?.at(-1) ? { at: looks.at(-1).at, read: looks.at(-1).postingIds.length, complete: looks.at(-1).complete } : null, results: results || null })); },
    async 'companies.starters'() {
      const urls = new Set(S().companies.map(c => c.url.toLowerCase()));
      return STARTER_PACKS.map(pack => ({
        ...pack,
        companies: pack.companies.map(c => ({ ...c, followed: urls.has(c.url.toLowerCase()) })),
      }));
    },
    async 'companies.add'({ name, url }) {
      const label = line(name, 120); if (!label) throw new UserError('Add the company name.');
      const { url: link } = await sourceUrl(label, url);
      return workspace.update(s => { if (s.companies.some(c => c.url === link)) throw new UserError('You already follow this company.'); const c = { id: id('co'), name: label, url: link, looks: [], results: null, addedAt: now() }; s.companies.push(c); return { id: c.id }; });
    },
    async 'companies.add-many'({ companies: list }) {
      if (!Array.isArray(list) || !list.length) throw new UserError('Choose at least one company to follow.');
      const resolved = [];
      for (const item of list.slice(0, 25)) {
        const label = line(item?.name, 120);
        if (!label || !item?.url) continue;
        try { const { url: link } = await sourceUrl(label, item.url); resolved.push({ name: label, url: link }); } catch { /* skip invalid entry */ }
      }
      if (!resolved.length) throw new UserError('No valid company URLs were provided.');
      return workspace.update(s => {
        const ids = []; let skipped = 0;
        for (const item of resolved) {
          if (s.companies.some(c => c.url === item.url)) { skipped++; continue; }
          const c = { id: id('co'), name: item.name, url: item.url, looks: [], results: null, addedAt: now() };
          s.companies.push(c); ids.push(c.id);
        }
        return { added: ids.length, skipped, ids };
      });
    },
    async 'companies.remove'({ companyId }) { await workspace.update(s => { s.companies = s.companies.filter(c => c.id !== companyId); }); await storage.remove(`discovery/${companyId}.json`); },
    async 'companies.look'({ companyId, titles, places }) {
      const s = S(), company = s.companies.find(c => c.id === companyId); if (!company) throw notFound('company');
      const found = await discover(company, { titles: titles ?? s.profile.targetTitles, locations: places ?? s.profile.targetPlaces, ...deps.discoverOptions });
      await storage.write(`discovery/${companyId}.json`, JSON.stringify(Object.fromEntries(found.jobs.filter(j => j.description).map(j => [j.postingId, String(j.description).slice(0, 45000)]))));
      return workspace.update(live => {
        const c = live.companies.find(x => x.id === companyId); if (!c) throw notFound('company');
        const previous = c.looks.at(-1), look = { at: now(), complete: found.complete, postingIds: found.postingIds }, change = compareLooks(previous, look);
        c.looks = [...c.looks.slice(-1), look];
        for (const job of live.jobs) { const state = listingState(job, previous, look); if (state !== 'unknown') job.listing = { state, at: look.at }; }
        const ranked = rankDiscovered(found.jobs, live);
        c.results = { at: look.at, read: found.read, matched: found.matched, complete: found.complete, limits: found.limits, comparable: change.comparable, gone: change.gone.length, jobs: ranked.map(j => ({ postingId: j.postingId, requisitionId: j.requisitionId, title: j.title, location: j.location || '', url: j.url, postedAt: j.postedAt || null, locationUnknown: j.locationUnknown, isNew: change.comparable && change.added.includes(j.postingId), relevance: j.relevance, saved: findSaved(live.jobs, { ...j, company: c.name })?.id || null })) };
        return c.results;
      });
    },
    async 'companies.save-job'({ companyId, postingId }) {
      const c = S().companies.find(x => x.id === companyId), found = c?.results?.jobs.find(j => j.postingId === postingId); if (!found) throw notFound('posting');
      let description = JSON.parse(await storage.read(`discovery/${companyId}.json`) || '{}')[postingId];
      if (!description) description = (await lookupPosting(found.url, deps.lookupOptions || {}).catch(() => null))?.description || '';
      const out = await actions['jobs.add']({ ...found, description, company: c.name, source: 'Followed company' });
      await workspace.update(s => { const j = s.companies.find(x => x.id === companyId)?.results?.jobs.find(x => x.postingId === postingId); if (j) j.saved = out.jobId; });
      return out;
    },

    // ---- Studio
    async studio({ jobId, kind = 'resume' }) { return studio(jobId, kind); },
    async 'studio.edit'({ jobId, kind, base, op }) {
      if (!op || typeof op !== 'object' || op.type === 'suggestion') throw new UserError('Plainhand does not know that edit.');
      const key = op.type === 'text' ? `text:${op.id || op.field}` : op.type === 'format' ? 'format' : null;
      const result = await changeDocument(jobId, kind, base, key, (s, job, doc) => applyEdit(s, doc, op, { now: now() }));
      return { result, ...await studio(jobId, kind) };
    },
    async 'studio.undo'({ jobId, kind }) { await step(jobId, kind, 'undo', 'redo'); return studio(jobId, kind); },
    async 'studio.redo'({ jobId, kind }) { await step(jobId, kind, 'redo', 'undo'); return studio(jobId, kind); },
    async 'studio.measure'({ jobId, kind }) { return measure(docOf(findJob(S(), jobId), kind)); },
    async 'studio.fit'({ jobId, kind, base }) {
      const doc = docOf(findJob(S(), jobId), kind), fitted = await fitToOnePage(doc, S().profile, render);
      if (fitted.changed) await changeDocument(jobId, kind, base, null, (s, job, live) => { live.format = fitted.format; });
      await measure(findJob(S(), jobId)[kind]);
      return { fits: fitted.fits, changed: fitted.changed, overflow: fitted.overflow, ...await studio(jobId, kind) };
    },
    async 'studio.evidence'({ jobId, kind, nodeId }) { const s = S(), job = findJob(s, jobId), found = findNode(docOf(job, kind), nodeId); if (!found) throw notFound('line'); return checkEvidence(s, job, found.node, kind === 'letter'); },
    async 'studio.suggest'({ jobId, kind, nodeId, action }) {
      if (!Object.hasOwn(ACTIONS, action)) throw new UserError('Plainhand does not know that action.');
      const s = structuredClone(S()), job = findJob(s, jobId), found = findNode(docOf(job, kind), nodeId); if (!found) throw notFound('line');
      return publicTask(startTask('suggest', null, ACTIONS[action].label, async ({ signal }) => {
        const suggestion = await suggest(s, job, found.node, action, { ask: askWith(signal), letter: kind === 'letter' });
        if (!suggestion.unchanged) await workspace.update(live => { const j = findJob(live, jobId); j.suggestions = [...(j.suggestions || []).filter(x => x.nodeId !== nodeId), { ...suggestion, kind }].slice(-20); });
        return suggestion;
      }));
    },
    // The suggestion's words come from what was stored, so AI text is always labelled as such.
    async 'studio.accept'({ jobId, kind, suggestionId, text, base }) {
      await changeDocument(jobId, kind, base, null, (s, job, doc) => {
        const suggestion = (job.suggestions || []).find(x => x.id === suggestionId && x.kind === kind); if (!suggestion) throw notFound('suggestion');
        const out = applyEdit(s, doc, { type: 'suggestion', text }, { suggestion }); job.suggestions = job.suggestions.filter(x => x !== suggestion); return out;
      });
      return studio(jobId, kind);
    },
    async 'studio.keep'({ jobId, kind, nodeId }) {
      const out = await workspace.update(s => {
        const job = findJob(s, jobId), found = findNode(docOf(job, kind), nodeId); if (!found) throw notFound('line');
        const fact = facts.addFact(s, { kind: found.section?.type === 'skill' ? 'skill' : found.section?.type === 'summary' ? 'summary' : 'bullet', roleId: found.entry?.roleId || null, text: found.node.text });
        found.node.factIds = [fact.id]; return { factId: fact.id };
      });
      return { ...out, ...await studio(jobId, kind) };
    },
    async 'studio.use-style'({ jobId, kind }) { const doc = docOf(findJob(S(), jobId), kind); await workspace.update(s => { s.settings.resumeFormat = cleanFormat({ ...doc.format, sections: doc.sections ? doc.sections.map(x => x.title) : doc.format.sections }); }); },
    async 'studio.save'({ jobId, kind = 'resume' }) { await savePacket(jobId); return studio(jobId, kind); },
    async 'studio.approve'({ jobId, kind = 'resume' }) { await savePacket(jobId, approve); return studio(jobId, kind); },
    async 'studio.unapprove'({ jobId, kind = 'resume' }) { await workspace.update(s => { findJob(s, jobId).approval = null; }); return studio(jobId, kind); },

    // ---- The employer's form
    async 'form.add'({ jobId, question }) { await workspace.update(s => { forms.addQuestion(findJob(s, jobId), question); }); },
    async 'form.answer'({ jobId, answerId, answer, remember }) { await workspace.update(s => { forms.setAnswer(findJob(s, jobId), answerId, answer, { remember }, s); }); },
    async 'form.review'({ jobId, answerId }) { await workspace.update(s => { const a = findJob(s, jobId).answers.find(x => x.id === answerId); if (!a?.answer) throw notFound('answer'); a.reviewed = true; }); },
    async 'form.remove'({ jobId, answerId }) { await workspace.update(s => { const job = findJob(s, jobId); job.answers = job.answers.filter(a => a.id !== answerId); }); },
    async 'form.draft'({ jobId, ids }) {
      findJob(S(), jobId);
      return publicTask(startTask('answers', jobId, 'Drafting answers', async ({ signal }) => {
        const s = structuredClone(S()), drafts = await forms.draftAnswers(s, findJob(s, jobId), { ask: askWith(signal), ids });
        await workspace.update(live => { forms.applyDrafts(findJob(live, jobId), drafts); });
        return { drafted: drafts.filter(d => d.answer).length, missing: drafts.filter(d => !d.answer).length };
      }));
    },

    // ---- Applying
    async 'apply.kit'({ jobId }) { const s = S(), job = findJob(s, jobId), packet = await approvedPacket(s, job, storage); return manualKit(s, job, packet).view; },
    async 'apply.submitted'({ jobId, via }) {
      await workspace.update(async s => {
        const job = findJob(s, jobId), status = packetStatus(s, job);
        // What was approved is what gets frozen. Applied some other way: recorded, without files.
        const packet = status.packet === 'approved' ? await approvedPacket(s, job, storage) : null;
        await recordSubmission(s, job, { storage, packet, via: via || 'you' });
      });
    },
    async 'apply.reverse'({ jobId }) { await workspace.update(s => reverseSubmission(s, findJob(s, jobId))); },

    // ---- Connections
    async 'ai.use'({ provider }) { const on = await gateway.connected(); if (!on[provider] && !connectors?.has(provider)) throw new UserError('Connect it first.'); await gateway.test(provider); await workspace.update(s => { s.settings.ai.provider = provider; }); return connections(); },
    async 'ai.key'({ provider, key }) {
      if (!DIRECT[provider]) throw notFound('connection');
      const clean = cleanKey(key), list = await gateway.listModels(provider, clean), model = DIRECT[provider].choose(list);
      if (!model) throw new UserError('This key works, but the account has no model Plainhand can use.');
      const { saved } = await gateway.saveKey(provider, clean);
      await workspace.update(s => { s.settings.ai.models[provider] = model; });
      try { await gateway.test(provider); } catch (error) { await gateway.removeKey(provider); throw error; }
      await workspace.update(s => { s.settings.ai.provider = provider; });
      return { saved, ...await connections() };
    },
    async 'ai.models'({ provider }) { return (await gateway.listModels(provider)).slice(0, 60); },
    async 'ai.model'({ provider, model }) { if (model && !validModel(model)) throw new UserError('That is not a model name.'); await workspace.update(s => { if (model) s.settings.ai.models[provider] = model; else delete s.settings.ai.models[provider]; }); },
    async 'ai.remove'({ provider }) {
      if (provider === 'chatgpt') await chatgpt.signOut(); else if (DIRECT[provider]) await gateway.removeKey(provider); else if (connectors?.has(provider)) await connectors.remove(provider);
      await workspace.update(s => { if (s.settings.ai.provider === provider) s.settings.ai.provider = null; });
      return connections();
    },
    async 'chatgpt.start'() { const { url, message } = await chatgpt.start(); openUrl(url); return { message }; },
    async 'chatgpt.finish'() { const status = await chatgpt.status(); if (status.status === 'signed-in' && S().settings.ai.provider !== 'chatgpt') { await gateway.test('chatgpt'); await workspace.update(s => { s.settings.ai.provider = 'chatgpt'; }); } return connections(); },
    async 'connector.install'({ provider }) { if (!connectors?.has(provider)) throw notFound('connection'); return publicTask(startTask('connector', provider, 'Downloading', () => connectors.install(provider).then(() => null))); },
    async 'connector.sign-in'({ provider }) { if (!connectors?.has(provider)) throw notFound('connection'); return connectors.signIn(provider); },

    // ---- Browsers
    async browsers() { return { ...pairing.list(), port: getPort?.() || null, hasExtensionFolder: Boolean(openExtensionFolder) }; },
    async 'browsers.open-folder'() {
      if (!openExtensionFolder) throw new UserError('The unpacked extension folder is not bundled in this build. Use the Chrome Web Store link instead.');
      await openExtensionFolder();
    },
    async 'browsers.decide'({ requestId, allow }) { pairing.decide(requestId, allow === true); return pairing.list(); },
    async 'browsers.revoke'({ clientId }) { await pairing.revoke(clientId); return pairing.list(); },

    // ---- Export and import
    async export() { const s = structuredClone(S()); s.extension = { pending: [], clients: [] }; s.exportedAt = now(); return { name: `Plainhand-${now().slice(0, 10)}.json`, data: s }; },
    async import({ data, replace }) {
      if (isV1(data)) return importV1(data);
      const incoming = forImport(data);
      await workspace.update(s => { if ((s.jobs.length || s.facts.length) && replace !== true) throw new UserError('This replaces everything in Plainhand now.', { status: 409, code: 'confirm' }); const keep = { extension: s.extension, ai: s.settings.ai }; Object.assign(s, incoming, { revision: s.revision }); s.extension = keep.extension; s.settings.ai = keep.ai; });
      return { from: 2, jobs: incoming.jobs.length, facts: incoming.facts.length };
    },
    async 'open-link'({ url }) { openUrl(jobUrl(url)); },
  };

  return {
    actions, tasks, measure, insertJob, savePacket, refreshFiles,
    async run(name, input) {
      if (!Object.hasOwn(actions, name)) throw new UserError('Plainhand does not know that action.', { status: 404 });
      return actions[name](input && typeof input === 'object' ? input : {});
    },
    async file(jobId, kind) {
      const s = S(), job = findJob(s, jobId), packet = await approvedPacket(s, job, storage);
      const bytes = kind === 'letter' ? packet.letter : packet.resume; if (!bytes) throw notFound('cover letter');
      return { bytes, name: fileName(s, job, kind), type: 'application/pdf' };
    },
    async kitFile(jobId) { const s = S(), job = findJob(s, jobId), kit = manualKit(s, job, await approvedPacket(s, job, storage)); return { bytes: Buffer.from(kit.html), name: kit.name, type: 'text/html; charset=utf-8' }; },
    // A preview is the draft as it stands, marked as such by the caller. It is never an upload.
    async preview(jobId, kind) { const s = S(), job = findJob(s, jobId); return { bytes: Buffer.from(await render(documentHtml(docOf(job, kind), s.profile))), name: fileName(s, job, kind), type: 'application/pdf' }; },
    async settled() { await Promise.all([...tasks.values()].map(t => t.done)); await workspace.settled(); },
    close() { for (const t of tasks.values()) t.stop(); chatgpt?.close(); connectors?.close(); },
    digest,
  };
}
