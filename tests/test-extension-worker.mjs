// E2E swarm #15: the popup's "Save this job", "Fill this page" and "I submitted this"
// actions, run through the real service worker against the real extension API. The
// browser is stubbed: chrome.scripting returns one result per frame, as Chrome does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedWorkspace, callApi, WHY_QUESTION } from './extension-fixture.mjs';

const PAGE = 'https://job-boards.greenhouse.io/acme/jobs/4012345';
const READ = {
  url: PAGE, title: 'Apply', top: true, frames: [],
  // Field shape exactly as extension/content/fill.js read() returns it.
  fields: [
    { id: 'co0', label: 'First Name', type: 'text', required: true, options: [], filled: false },
    { id: 'co1', label: 'Email', type: 'email', required: true, options: [], filled: false },
    { id: 'co2', label: WHY_QUESTION, type: 'textarea', required: false, options: [], filled: false },
    { id: 'co3', label: 'Password', type: 'password', required: false, options: [], filled: false },
  ],
};

async function worker({ read = READ, reads = null, granted = true } = {}) {
  const deps = await approvedWorkspace();
  const storage = { token: 'test-token', site: 'https://plainhand.test' };
  let listener = null;
  const calls = [];
  globalThis.chrome = {
    storage: { local: { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, storage[k]])), set: async entries => Object.assign(storage, entries) } },
    runtime: { id: 'plainhand-extension', getURL: path => 'chrome-extension://plainhand-extension' + path, onMessage: { addListener: fn => { listener = fn; } }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
    action: { setBadgeBackgroundColor() {} },
    tabs: { query: async () => [{ id: 7, url: PAGE }] },
    permissions: { contains: async () => granted, request: async () => granted },
    scripting: {
      async executeScript({ files: injected, func, args }) {
        if (injected) return [{ result: undefined }, { result: undefined }];
        const [method, rest] = args;
        calls.push(method);
        // Two frames: the page, and an iframe without the content script.
        if (method === 'posting') return [{ frameId: 0, result: { company: 'Acme Robotics', title: 'Mechanical Engineer', url: PAGE, description: 'Build robots.' } }, { frameId: 3, result: null }];
        if (method === 'read') return reads || [{ frameId: 0, result: read }, { frameId: 3, result: null }];
        // fill: (fields, answers, identity, files)
        const [fields, answers, , files] = args;
        calls.push({ fill: fields.map(f => f.id), files });
        return [{ frameId: 0, result: { url: PAGE, filled: fields.filter(f => answers[f.id]).map(f => ({ id: f.id, label: f.label })), skipped: [], failed: [] } }];
      },
    },
  };
  globalThis.fetch = async (url, options = {}) => {
    const { pathname, search } = new URL(url);
    if (pathname === '/api/extension/plan') calls.push({ plan: JSON.parse(options.body) });
    const result = await callApi(deps, options.method || 'GET', pathname + search, options.body, { authorization: options.headers?.Authorization });
    return new Response(result.raw, { status: result.status, headers: { 'content-type': result.headers['content-type'] || 'application/json' } });
  };
  await import(`../extension/background/service-worker.js?run=${Math.random()}`);
  const send = (type, sender = { id: 'plainhand-extension', url: 'chrome-extension://plainhand-extension/popup/popup.html' }) => new Promise(resolve => listener({ type }, sender, resolve));
  return { send, calls, deps };
}

test('Only the popup can start an action: content scripts and other extensions are refused', async () => {
  const { send, calls } = await worker();
  for (const sender of [{ id: 'plainhand-extension', url: PAGE, tab: { id: 7 } }, { id: 'someone-else', url: 'chrome-extension://someone-else/popup.html' }, {}]) {
    const response = await send('save-job', sender);
    assert.equal(response.ok, false);
  }
  assert.deepEqual(calls, []);
});

test('Save this job saves the posting instead of throwing on the frame list', async () => {
  const { send } = await worker();
  const response = await send('save-job');
  assert.doesNotMatch(String(response.error || ''), /filter is not a function/);
  assert.equal(response.ok, true, response.error);
});

test('Fill this page plans with the fields the API understands and fills them', async () => {
  const grouped = ['Education', 'Employment', 'Reference'].map((label, index) => ({
    id: `group${index}`, label: 'Email', type: 'email', required: false, options: [], filled: false,
    sectionContext: { label, index: 0, count: 1 },
  }));
  const { send, calls } = await worker({ read: { ...READ, fields: [...READ.fields, ...grouped] } });
  const response = await send('fill-page');
  assert.equal(response.ok, true, response.error);
  const { fields } = calls.find(call => call.plan).plan;
  assert.equal(fields.some(field => field.key === 'co3'), false);
  const ids = response.result.filled.map(f => f.id);
  assert.ok(ids.includes('co0') && ids.includes('co1'), `filled ${ids}`);
  for (const field of grouped) {
    assert.deepEqual(fields.find(item => item.key === field.id).sectionContext, field.sectionContext);
    assert.equal(ids.includes(field.id), false, field.sectionContext.label);
  }
});

test('I submitted this records the matched role', async () => {
  const { send } = await worker();
  const response = await send('mark-submitted');
  assert.equal(response.ok, true, response.error);
});

// E2E swarm #16: an unpacked build that the hosted site does not trust used to fail with a
// bare "did not finish. Try again." and nothing to act on.
test('a sign-in the site refuses for this extension copy says why and names the ID', async () => {
  const { signInError } = await import('../extension/background/oauth.js');
  const message = signInError('invalid_target', 'https://my-plainhand.example.test', 'nkfiambfkmaojimmkppjefphbihkmllc');
  assert.match(message, /does not accept this copy of the extension/);
  assert.match(message, /nkfiambfkmaojimmkppjefphbihkmllc/);
  assert.match(message, /PLAINHAND_EXTENSION_IDS/);
  assert.equal(signInError('access_denied', 'x'), 'You cancelled the sign-in.');
  assert.match(signInError('server_error', 'x'), /did not finish/);
});

// Behind the #15 crash, the E2E re-run found three more: the save confirmation printed
// "undefined", files never reached the page (blobToBase64 was missing), and the frame
// permission was requested from the worker, where Chrome refuses it without a gesture.
test('Save this job confirms with the company and title', async () => {
  const { send } = await worker();
  const response = await send('save-job');
  assert.equal(response.result.company, 'Acme Robotics');
  assert.equal(response.result.title, 'Mechanical Engineer');
});

test('Fill this page attaches the approved resume as base64', async () => {
  const read = { ...READ, fields: [...READ.fields, { id: 'co4', label: 'Resume/CV', type: 'file', required: true, options: [], filled: false }] };
  const { send, calls } = await worker({ read });
  const response = await send('fill-page');
  assert.equal(response.ok, true, response.error);
  const fill = calls.find(c => Array.isArray(c?.fill) && c.fill.includes('co4'));
  assert.ok(fill, 'the resume field was sent to the page');
  assert.ok(fill.files.resume?.base64 && Buffer.from(fill.files.resume.base64, 'base64').toString().startsWith('%PDF'), 'the resume bytes arrive intact');
});

test('a form in a frame without access asks the popup to request it, and fills nothing yet', async () => {
  const read = { ...READ, frames: ['https://boards.greenhouse.io/embed/job_app?token=1'] };
  const { send, calls } = await worker({ read, granted: false });
  const response = await send('fill-page');
  assert.equal(response.ok, true, response.error);
  assert.deepEqual(response.result.needsAccess, ['https://boards.greenhouse.io/*']);
  assert.equal(calls.some(c => Array.isArray(c?.fill)), false, 'nothing is filled before access is granted');
});

test('a form in an iframe is matched by its own address, and a page naming another role stops the fill', async () => {
  const EMBED = 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345';
  const frame = { ...READ, url: EMBED, top: false };
  // The page around the form is another saved role (the Lever draft): refuse.
  const conflicting = await worker({ reads: [
    { frameId: 0, result: { url: 'https://jobs.lever.co/beta/8f1e2d3c-1111-2222-3333-444455556666/apply', title: 'Beta', top: true, frames: [EMBED], fields: [] } },
    { frameId: 4, result: frame },
  ] });
  const refused = await conflicting.send('fill-page');
  assert.equal(refused.ok, false);
  assert.match(refused.error, /different saved roles/);
  assert.equal(conflicting.calls.some(c => Array.isArray(c?.fill)), false, 'nothing is filled');
  // An employer page that embeds the same Greenhouse posting fills the frame.
  const agreeing = await worker({ reads: [
    { frameId: 0, result: { url: 'https://careers.acme.example/openings?gh_jid=4012345', title: 'Acme', top: true, frames: [EMBED], fields: [] } },
    { frameId: 4, result: frame },
  ] });
  const ok = await agreeing.send('fill-page');
  assert.equal(ok.ok, true, ok.error);
  assert.ok(agreeing.calls.some(c => Array.isArray(c?.fill)));
});
