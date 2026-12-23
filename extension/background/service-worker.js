// Plainhand's background worker. Nothing here starts by itself: every action is a click in
// the popup. It reads the form in the open tab, asks the app which saved job it belongs to,
// and then either sends the form's questions to the app or fills in what was approved.
//
// A fill goes only to the one document the matched form was read from, with every way of
// sending the form held for as long as it runs (interlock.js). It never submits.
import { ask, api, cancelPairing, connection, disconnect, hex, startPairing, waitForApproval } from './connection.js';
import { FILL_HOLD_MS, fillDeadline, holdSubmit, inMainWorld, newHoldId, releaseFillInterlock } from './interlock.js';
import { embedsForm, pageKey, unreadableForms } from './page-identity.js';

const FILES = ['/vendor/plainhand-vendor.js', '/content/fill.js'];
const SECURITY_CHECK = 'This page has a security check. Complete it yourself, then click Fill this form again.';
const SUBMIT_BLOCKED = 'Something on this page tried to send the application while Plainhand was filling it. Plainhand blocked it and stopped, so nothing was sent. Check the form, finish it yourself, and submit it yourself when you are ready.';
const BUSY = 'Plainhand is already filling this page. Wait a moment for it to finish.';
const LOST = 'Plainhand lost track of the application form. Reload the page and try again.';
const AROUND = {
  unchecked: 'Plainhand could not check the page around this form for a security check, so nothing was entered. Reload the page and click Fill this form again.',
  unbound: 'Plainhand lost track of the page around this form, so nothing was entered. Reload the page and click Fill this form again.',
  changed: 'The page around this form changed since Plainhand read it, so nothing was entered. Click Fill this form again.',
  moved: 'The page around this form moved to a different role, so Plainhand stopped. Check the form, then click Fill this form again.',
  lost: 'Plainhand could not confirm the page around this form stayed on the same role, so it stopped. Check the form, then click Fill this form again.',
};
const MIDWAY = new Set(['hold-expiring', 'page-changed', 'around-changed']);
const fields = n => `${n} ${n === 1 ? 'field' : 'fields'}`;
const activeFills = new Set();

const inject = tabId => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: FILES });
// One result per frame that has the page helper, with the document each came from.
async function callPage(tabId, method, ...args) {
  const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: (method, args) => globalThis.__plainhand ? globalThis.__plainhand[method](...args) : null, args: [method, args] });
  return (results || []).filter(r => r?.result).map(({ result, frameId, documentId }) => ({ ...result, frameId, documentId }));
}
// Exactly the document something was read from. Answers and files never go to every frame,
// where another site's frame could read them.
function targetOf(tabId, frame) {
  if (typeof frame?.documentId === 'string' && frame.documentId) return { tabId, documentIds: [frame.documentId] };
  if (Number.isInteger(frame?.frameId) && frame.frameId >= 0) return { tabId, frameIds: [frame.frameId] };
  throw new Error(LOST);
}
const TYPES = new Set(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'checkbox', 'file', 'select-one', 'combobox', 'radio']);
const forApp = list => list.filter(f => TYPES.has(f.type)).map(({ id, label, type, required, options, maxLength, sectionContext }) => ({ key: id, label, type, required, options, maxLength, ...(sectionContext && { sectionContext }) }));
async function base64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// The application form in this tab and the saved job it belongs to. An embedded form is
// matched by its own address, and the page around it must agree: the same job, or no saved
// job at all on a page that really embeds this form.
async function findForm(tab) {
  await inject(tab.id);
  const reads = await callPage(tab.id, 'read'), missing = [];
  for (const origin of unreadableForms(reads)) if (!await chrome.permissions.contains({ origins: [origin] })) missing.push(origin);
  if (missing.length) return { needsAccess: missing };
  const form = reads.filter(r => r.fields.length).sort((a, b) => b.fields.length - a.fields.length)[0];
  if (!form) throw new Error('No application form was found on this page.');
  const match = await ask('match', { url: form.url });
  if (!match.matched) throw new Error(match.text || 'This page is not one of your saved jobs.');
  const top = reads.find(r => r.frameId === 0) || reads.find(r => r.top), embedded = form.top === false || (Number.isInteger(form.frameId) && form.frameId !== 0);
  if (embedded) {
    const topUrl = top?.url || tab.url;
    if (!topUrl) throw new Error('Plainhand could not read the page around this form. Open the job’s own application page and try again.');
    if (topUrl !== form.url) {
      const outer = await ask('match', { url: topUrl });
      if (outer.matched && outer.jobId !== match.jobId) throw new Error('This page and the form inside it belong to different saved jobs. Open the job’s own application page and try again.');
      if (!outer.matched && ['conflict', 'ambiguous'].includes(outer.reason)) throw new Error('The page around this form names a different posting from your saved job. Open the job’s own application page and try again.');
      if (!outer.matched && !embedsForm(topUrl, form.url)) throw new Error('Plainhand could not confirm that this page embeds your saved job’s application form. Open the job’s own application page and try again.');
    }
  }
  return { form, match, top, embedded };
}

async function approvedFile(jobId, kind, expected) {
  const response = await api(`file?jobId=${encodeURIComponent(jobId)}&kind=${kind}`), bytes = new Uint8Array(await response.arrayBuffer());
  if (!expected || await hex(bytes) !== expected) throw new Error('The file changed since this form was planned, so nothing was entered. Click Fill this form again.');
  return { name: /filename="([^"]+)"/.exec(response.headers.get('content-disposition') || '')?.[1] || `${kind}.pdf`, base64: await base64(bytes) };
}

async function fillForm(tab) {
  const found = await findForm(tab);
  if (found.needsAccess) return found;
  const { form, match, top, embedded } = found;
  if (match.packet !== 'approved') throw new Error(match.text);
  const plan = await ask('plan', { jobId: match.jobId, url: form.url, fields: forApp(form.fields) }), files = {};
  if (plan.files.resume) files.resume = await approvedFile(match.jobId, 'resume', plan.pdfHash);
  if (plan.files.cover) files.cover = await approvedFile(match.jobId, 'cover', plan.coverPdfHash);

  const target = targetOf(tab.id, form), planned = form.fields.filter(f => plan.answers[f.id] !== undefined), results = [];
  let blocked = 0;
  if (planned.length) {
    // Where Chrome names documents, a page around the form that has no name cannot be held to.
    if (embedded && form.documentId && !top?.documentId) throw new Error(AROUND.unbound);
    const around = embedded ? (top ? targetOf(tab.id, top) : { tabId: tab.id, frameIds: [0] }) : null, aroundKey = embedded ? pageKey(top?.url || tab.url) : null;
    const lookAround = async () => {
      const [outer] = await chrome.scripting.executeScript({ target: around, func: () => globalThis.__plainhand?.check ? globalThis.__plainhand.check() : null }).catch(() => []) || [];
      return typeof outer?.result?.challenge === 'boolean' ? outer.result : null;
    };
    const mustBeQuiet = async () => {
      const seen = await lookAround();
      if (!seen) throw new Error(AROUND.unchecked);
      if (seen.challenge) throw new Error(SECURITY_CHECK);
      if (!aroundKey || pageKey(seen.url) !== aroundKey) throw new Error(AROUND.changed);
    };
    if (embedded) await mustBeQuiet();
    // Every way of sending the form is held in both documents or in neither. Each hold is
    // named for this fill, so only this fill's release ends it.
    const held = embedded ? [target, around] : [target], holdId = newHoldId(), holding = await holdSubmit(held, holdId, FILL_HOLD_MS);
    if (holding?.busy) throw new Error(BUSY);
    if (!holding) throw new Error('Plainhand could not hold this page’s Submit button while filling, so nothing was entered. Reload the page and click Fill this form again.');
    try {
      if (embedded) await mustBeQuiet();
      // Writing stops before the earliest hold could run out.
      const expected = { expectedUrl: form.url, expectedOrigin: new URL(form.url).origin, interlockDeadline: fillDeadline(holding.installedAt, FILL_HOLD_MS), holdExpiresAt: holding.installedAt + FILL_HOLD_MS };
      const fill = await chrome.scripting.executeScript({ target, func: (fields, answers, identity, files, expected) => globalThis.__plainhand ? globalThis.__plainhand.fill({ fields, answers, identity, files, ...expected }) : null, args: [planned, plan.answers, plan.identity, files, expected] });
      for (const frame of fill || []) if (frame?.result) results.push(frame.result);
      if (!results.length) throw new Error(LOST);
      if (embedded && !results.some(r => r.error)) {
        const seen = await lookAround();
        if (!seen) results.push({ error: AROUND.lost, reason: 'around-changed' });
        else if (pageKey(seen.url) !== aroundKey) results.push({ error: AROUND.moved, reason: 'around-changed' });
        else if (seen.challenge) results.push({ error: SECURITY_CHECK, reason: 'security-check' });
      }
    } finally {
      for (const where of held) for (const result of await inMainWorld(where, releaseFillInterlock, [holdId]) || []) blocked += Number(result?.blocked) || 0;
    }
  }
  const all = key => results.flatMap(r => r[key] || []), filled = all('filled'), skipped = all('skipped'), failed = all('failed'), stopped = results.find(r => r.error);
  const upTo = filled.length ? `Entered ${fields(filled.length)}, then stopped: ` : '';
  if (blocked > 0 || stopped?.reason === 'submit-blocked') throw new Error(upTo + SUBMIT_BLOCKED);
  if (stopped?.reason === 'security-check' && filled.length) throw new Error(`Entered ${fields(filled.length)}, then stopped at a security check. Complete it, then click Fill this form again.`);
  if (stopped) throw new Error((MIDWAY.has(stopped.reason) ? upTo : '') + stopped.error);
  // What is left is outlined on the page. The candidate's own earlier answers are not "left".
  const done = new Set(filled.map(f => f.id)), left = [...plan.left.map(l => ({ id: l.key, label: l.label, required: l.required, yours: l.reason === 'yours' })), ...[...failed, ...skipped.filter(s => !['kept-yours'].includes(s.reason))].map(f => ({ id: f.id, label: f.label }))].filter((l, i, list) => !done.has(l.id) && list.findIndex(x => x.id === l.id) === i && !form.fields.find(f => f.id === l.id)?.filled);
  if (left.length) await chrome.scripting.executeScript({ target, func: ids => globalThis.__plainhand?.mark(ids), args: [left.map(l => l.id)] }).catch(() => {});
  return { company: match.company, title: match.title, filled: filled.length, kept: skipped.filter(s => s.reason === 'kept-yours').length, left };
}

// ── what the popup can ask for ──────────────────────────────────────────────
const actions = {
  // Which saved job this is, before anything is clicked. The page itself is not read.
  async status(tab) { return tab.url && /^https?:/.test(tab.url) ? ask('match', { url: tab.url }) : { matched: false }; },
  async 'save-job'(tab) {
    await inject(tab.id);
    const found = (await callPage(tab.id, 'posting')).find(p => p.frameId === 0);
    if (!found?.company || !found.title) throw new Error('This page does not look like a job posting.');
    const { company, title, url, description } = found;
    return ask('save-job', { company, title, url, description });
  },
  // The employer's questions, sent to the app so they can be answered and approved with
  // everything else. What is typed in the form stays on the page.
  async 'capture-form'(tab) {
    const found = await findForm(tab);
    if (found.needsAccess) return found;
    return { company: found.match.company, title: found.match.title, ...await ask('capture', { jobId: found.match.jobId, url: found.form.url, fields: forApp(found.form.fields) }) };
  },
  async 'fill-form'(tab) {
    // Claimed before the first wait, so two clicks together cannot both start.
    if (activeFills.has(tab.id)) throw new Error(BUSY);
    activeFills.add(tab.id);
    try { return await fillForm(tab); } finally { activeFills.delete(tab.id); }
  },
  async submitted(tab) {
    await inject(tab.id);
    for (const url of new Set([tab.url, ...(await callPage(tab.id, 'read')).map(r => r.url)].filter(Boolean))) {
      const match = await ask('match', { url });
      if (match.matched) return { company: match.company, title: match.title, ...await ask('submitted', { jobId: match.jobId }) };
    }
    throw new Error('This page is not one of your saved jobs. Mark it as submitted in Plainhand instead.');
  },
};
const account = {
  connection,
  async connect() { const out = await startPairing(); settle(); return out; },
  async waiting() { settle(); return connection(); },
  async cancel() { await cancelPairing(); return connection(); },
  async disconnect() { await disconnect(); return connection(); },
};
// The candidate is in the app when it says yes; the badge tells them the browser heard.
const settle = () => waitForApproval().then(state => { if (state === 'connected') { chrome.action.setBadgeBackgroundColor({ color: '#2f7d4f' }); chrome.action.setBadgeText({ text: '✓' }); } });

// Only this extension's own pages. A message from a script in a job page is never acted on.
const fromPopup = sender => sender?.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL('/'));
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!fromPopup(sender)) { reply({ ok: false, error: 'Open the Plainhand popup and click again.' }); return false; }
  (async () => {
    if (Object.hasOwn(account, message?.type)) return account[message.type]();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !Object.hasOwn(actions, message?.type)) throw new Error('Open the job page you want to use, then click again.');
    return actions[message.type](tab);
  })().then(result => reply({ ok: true, result }), error => reply({ ok: false, error: String(error?.message || error) }));
  return true;
});
