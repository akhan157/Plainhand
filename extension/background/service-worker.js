// Plainhand extension background (Manifest V3 service worker).
//
// Owns the Plainhand connection (a pairing key for Plainhand on this computer, or an
// OAuth access token for a self-hosted Plainhand website), the script injection into
// the active tab, and the multi-frame fill orchestration the popup starts. Nothing here
// ever fills or submits a form on its own: every action starts from a popup click, and a
// fill goes only to the one frame and document the matched form was read from.
import { freshToken } from './oauth.js';
import { NOT_RUNNING, startLocalPairing, waitForLocalApproval } from './local.js';

const VENDOR = '/vendor/plainhand-vendor.js';
const CONTENT = '/content/fill.js';

// ── storage ─────────────────────────────────────────────────────────────────
const get = async keys => (await chrome.storage.local.get(keys)) || {};
const set = entries => chrome.storage.local.set(entries);

async function api(path, options = {}) {
  const { site, connection } = await get(['site', 'connection']);
  if (!site) throw new Error('Connect Plainhand first: open the popup and click Connect to local Plainhand.');
  const token = await freshToken();
  if (!token) throw new Error('Connect Plainhand first: open the popup and click Connect to local Plainhand.');
  const local = connection === 'local';
  let response;
  try { response = await fetch(site + path, { ...options, headers: { Authorization: `Bearer ${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } }); }
  catch (error) { throw local ? new Error(NOT_RUNNING) : error; }
  if (response.status === 401) {
    // Local Plainhand says why (an expired connection reads differently from a revoked one).
    const detail = local ? await response.json().catch(() => ({})) : {};
    await set({ token: null, refreshToken: null, ...(local ? { connection: null } : {}) });
    throw new Error(local ? (detail.expired && detail.error) || 'Plainhand on this computer no longer knows this browser. Click Connect to local Plainhand again.' : 'Plainhand needs you to sign in again.');
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || `Plainhand said ${response.status}.`);
  }
  return response;
}

// ── scripting ───────────────────────────────────────────────────────────────
async function ensureInjected(tabId) {
  // chrome.scripting.executeScript is idempotent per frame for a given file,
  // and fill.js itself guards against a second copy.
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [VENDOR, CONTENT] });
}


// One result per frame (allFrames), frames without the content script dropped. Callers
// always get an array, so a single-frame page and a page with an embedded form read alike.
// Each object result carries the frame and document it came from, so a later step can go
// back to exactly that document and nowhere else.
export async function callPlainhand(tabId, method, ...args) {
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (method, args) => globalThis.__plainhand ? globalThis.__plainhand[method](...args) : null,
    args: [method, args],
  });
  return (injections || []).filter(injection => injection?.result).map(injection => {
    const { result, frameId, documentId } = injection;
    return result && typeof result === 'object' && !Array.isArray(result) ? { ...result, frameId, documentId } : result;
  });
}

// The one document the matched form was read from. Approved answers and the resume and
// cover letter bytes go there only: never to every frame on the tab, where another
// site's embedded frame could read them.
export function fillTarget(tabId, frame) {
  if (typeof frame?.documentId === 'string' && frame.documentId) return { tabId, documentIds: [frame.documentId] };
  if (Number.isInteger(frame?.frameId) && frame.frameId >= 0) return { tabId, frameIds: [frame.frameId] };
  throw new Error('Plainhand lost track of the application form. Reload the page and click Fill this page again.');
}

// The hosted plan API keys fields by `key` and accepts only these types; the content
// script reads them with `id`, so the id is sent as the key and answers come back by id.
const PLAN_TYPES = new Set(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'checkbox', 'file', 'select-one', 'combobox', 'radio']);
export const planFields = fields => fields.filter(field => PLAN_TYPES.has(field.type))
  .map(({ id, label, type, required, options, maxLength, sectionContext }) => ({
    key: id, label, type, required, options, maxLength, ...(sectionContext && { sectionContext }),
  }));

// Host permissions for a frame the form lives in, requested on first use.
// Host permissions for a frame the form lives in. chrome.permissions.request needs a user
// gesture, which a service worker never has, so the popup asks: this returns the origins
// still missing and the popup shows an "Allow access" button that requests them.
export async function missingFrameAccess(frames) {
  const origins = new Set();
  for (const url of frames) { try { origins.add(new URL(url).origin + '/*'); } catch {} }
  const missing = [];
  for (const origin of origins) {
    const granted = await chrome.permissions.contains({ origins: [origin] });
    if (!granted) missing.push(origin);
  }
  return missing;
}

// The approved resume and cover letter travel to the page as base64.
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// ── popup actions ───────────────────────────────────────────────────────────
const actions = {
  async 'read-page'(tab) {
    await ensureInjected(tab.id);
    const frames = await callPlainhand(tab.id, 'read');
    return frames;
  },

  // "Save this job": the posting's company, title, link and description.
  async 'save-job'(tab) {
    await ensureInjected(tab.id);
    const [found] = await callPlainhand(tab.id, 'posting');
    if (!found || !found.company || !found.title) throw new Error('This page does not look like a job posting.');
    const { frameId, documentId, ...posting } = found;
    const response = await api('/api/extension/save-job', { method: 'POST', body: JSON.stringify(posting) });
    const saved = await response.json();
    return saved;
  },

  // "Fill this page": read the form, match the role, plan answers, fill.
  async 'fill-page'(tab) {
    await ensureInjected(tab.id);
    const reads = await callPlainhand(tab.id, 'read');
    const withFields = reads.filter(r => r.fields.length);
    if (!withFields.length) throw new Error('No application form was found on this page.');
    const needsAccess = await missingFrameAccess(withFields.flatMap(r => r.frames || []));
    if (needsAccess.length) return { needsAccess };
    const main = withFields.sort((a, b) => b.fields.length - a.fields.length)[0];
    const matchResponse = await api('/api/extension/match', { method: 'POST', body: JSON.stringify({ url: main.url }) });
    const { match, text } = await matchResponse.json();
    if (!match) throw new Error(text || 'This page is not one of your saved roles.');
    // The form is matched by its own frame's full address (query ids such as ?token=
    // or ?gh_jid= included). When it sits in an iframe and the page around it names a
    // different saved role, the two disagree about which application this is: stop.
    const top = reads.find(r => r.top);
    if (!main.top && top?.url && top.url !== main.url) {
      const outer = await (await api('/api/extension/match', { method: 'POST', body: JSON.stringify({ url: top.url }) })).json();
      if (outer.match && outer.match.jobId !== match.jobId) throw new Error('This page and the form inside it belong to different saved roles, so nothing was entered. Open the role\'s own application page and try again.');
    }
    if (match.packet !== 'approved') throw new Error(match.text || 'Approve the application in Plainhand first, then fill here.');
    const planResponse = await api('/api/extension/plan', { method: 'POST', body: JSON.stringify({ jobId: match.jobId, fields: planFields(main.fields) }) });
    const plan = await planResponse.json();
    const files = {};
    if (plan.files.resume) {
      const resume = await (await api(`/api/extension/file?jobId=${encodeURIComponent(match.jobId)}&kind=resume`, { headers: {} })).blob();
      files.resume = { name: 'resume.pdf', base64: await blobToBase64(resume) };
    }
    if (plan.files.cover) {
      const cover = await (await api(`/api/extension/file?jobId=${encodeURIComponent(match.jobId)}&kind=cover`)).blob();
      files.cover = { name: 'cover-letter.pdf', base64: await blobToBase64(cover) };
    }
    // Fill only the frame the plan was made for, and only if it is still the same page.
    const target = fillTarget(tab.id, main);
    let expectedOrigin = null;
    try { expectedOrigin = new URL(main.url).origin; } catch { throw new Error('Plainhand lost track of the application form. Reload the page and click Fill this page again.'); }
    const fields = main.fields.filter(f => plan.answers[f.id] !== undefined);
    const results = [];
    if (fields.length) {
      const fill = await chrome.scripting.executeScript({
        target,
        func: (fields, answers, identity, files, expected) => globalThis.__plainhand ? globalThis.__plainhand.fill({ fields, answers, identity, files, ...expected }) : null,
        args: [fields, plan.answers, plan.identity, files, { expectedUrl: main.url, expectedOrigin }],
      });
      for (const frame of fill || []) if (frame?.result) results.push(frame.result);
    }
    const stopped = results.find(r => r.error);
    if (stopped) throw new Error(stopped.error);
    const filled = results.flatMap(r => r.filled), skipped = results.flatMap(r => r.skipped), failed = results.flatMap(r => r.failed);
    return { match, plan, filled, skipped, failed, left: plan.left || [] };
  },

  // "I submitted this": records Applied on the matched role. Candidate only.
  async 'mark-submitted'(tab) {
    await ensureInjected(tab.id);
    const reads = await callPlainhand(tab.id, 'read');
    const urls = [tab.url, ...reads.map(r => r.url)];
    for (const url of urls) {
      const matchResponse = await api('/api/extension/match', { method: 'POST', body: JSON.stringify({ url }) });
      const { match } = await matchResponse.json();
      if (match) {
        const response = await api('/api/extension/submitted', { method: 'POST', body: JSON.stringify({ jobId: match.jobId }) });
        return await response.json();
      }
    }
    throw new Error('No saved Plainhand role matches this page.');
  },
};

// Only this extension's own pages (the popup and its options view) start an action. A
// content script runs inside the job page, so a message from one (its sender.url is the
// page's address) is never trusted to fill, save or record a submission.
const fromPopup = sender => sender?.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL('/'));

// Connecting needs no job page. The popup closes when the approval tab opens, so the
// worker keeps waiting for the Connect click on its own.
const accountActions = {
  async 'connect-local'(input) {
    await set({ pairError: null });
    await startLocalPairing(input.address);
    waitForLocalApproval();
    return { waiting: true };
  },
  async 'local-claim'() { return { state: await waitForLocalApproval() }; },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!fromPopup(sender)) { sendResponse({ ok: false, error: 'Open the Plainhand popup and click again.' }); return false; }
  const run = async () => {
    if (Object.hasOwn(accountActions, message?.type)) return accountActions[message.type](message.input || {});
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const action = Object.hasOwn(actions, message?.type) ? actions[message.type] : null;
    if (!tab || !action) throw new Error('Open the job page you want to use, then click again.');
    return action(tab, message.input || {});
  };
  run().then(result => sendResponse({ ok: true, result })).catch(error => sendResponse({ ok: false, error: String(error?.message || error) }));
  return true; // async response
});

chrome.runtime.onInstalled.addListener(() => { chrome.action.setBadgeBackgroundColor({ color: '#2563eb' }); });
chrome.runtime.onStartup?.addListener(() => {});

