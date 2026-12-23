import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { installFillInterlock, releaseFillInterlock } from '../../extension/background/interlock.js';

const URL_ = 'https://employer.example/apply', b64 = text => Buffer.from(text).toString('base64'), fixture = name => readFile(new URL(`pages/${name}.html`, import.meta.url), 'utf8');
const FORM = `<form id="app">
  <label for="name">Full name</label><input id="name"><label for="email">Email address</label><input id="email" type="email">
  <label for="why">Why do you want to work here?</label><textarea id="why"></textarea><label for="salary">Desired salary</label><input id="salary">
  <label for="state">State</label><select id="state"><option value="">Select a state</option><option value="MA">Massachusetts</option><option value="CA">California</option></select>
  <fieldset><legend>Work authorization</legend><label><input type="radio" name="auth" value="yes"> Yes, I am authorized</label><label><input type="radio" name="auth" value="no"> No</label></fieldset>
  <label for="resume-file">Resume/CV</label><input type="file" id="resume-file">
  <label for="combo">Education level</label><div class="select__container"><input id="combo" role="combobox" aria-controls="list" aria-expanded="false"><ul id="list" role="listbox" style="display:none"><li role="option">Bachelor's degree</li><li role="option">Master's degree</li></ul></div>
  <button type="submit" id="send">Submit application</button><button type="button">Next</button></form><iframe src="https://employer.example/frame"></iframe>
  <script>window.sent = 0; document.getElementById('combo').addEventListener('click', () => { document.getElementById('list').style.display = 'block'; }); app.addEventListener('submit', e => { e.preventDefault(); window.sent++; });</script>`;
const html = body => `<!doctype html><html><body>${body}</body></html>`, find = (read, text) => { const f = read.fields.find(f => f.label.toLowerCase().includes(text.toLowerCase())); assert.ok(f, `"${text}" in ${read.fields.map(f => f.label).join(' | ')}`); return f; };
const answers = (read, map) => Object.fromEntries(Object.entries(map).map(([label, value]) => [find(read, label).id, value])), fill = (p, read, map, extra = {}) => p.helper('fill', { fields: read.fields, answers: answers(read, map), identity: [], files: {}, ...extra });
const labels = list => list.map(x => x.label).sort();

export const cases = {
  'Chromium loads the extension without a complaint, and its worker answers the popup': async ({ load }) => {
    const { manifest, warnings, text, running } = await load();
    assert.deepEqual(warnings, []); assert.equal(manifest.version, '2.0.0'); assert.match(text, /You always press Submit yourself/); assert.match(running.join(), /background\/service-worker\.js$/);
  },
  async 'reads questions and options, and no other page text'({ open }) {
    const p = await open(URL_, html(FORM), { extra: { 'https://employer.example/frame': 'frame words' } }), read = await p.helper('read');
    assert.deepEqual(read.fields.map(f => f.type), ['text', 'email', 'textarea', 'text', 'select-one', 'radio', 'file', 'combobox']); assert.ok(find(read, 'Work authorization').options.join().includes('Yes, I am authorized')); assert.deepEqual(read.frames, ['https://employer.example/frame']); assert.ok(!JSON.stringify(read).includes('frame words')); assert.ok(!read.fields.some(f => /Submit|Next|Select a state/.test(f.label)));
  },
  async 'tells repeated sections apart'({ open }) {
    const p = await open(URL_, html('<form><label>Your name<input></label><fieldset><legend>Education</legend><label>School<input></label></fieldset><div role="group"><h3>Education</h3><label>University<input></label></div></form>')), read = await p.helper('read');
    assert.equal(find(read, 'Your name').sectionContext, null); assert.deepEqual(find(read, 'School').sectionContext, { label: 'Education', index: 0, count: 2 }); assert.deepEqual(find(read, 'University').sectionContext, { label: 'Education', index: 1, count: 2 });
  },
  async 'fills every kind of field, leaves pay and authorization alone, and never submits'({ open }) {
    const p = await open(URL_, html(FORM)), read = await p.helper('read'), out = await fill(p, read, { 'Full name': 'Riley Example', 'Email address': 'riley@example.com', 'Why do you want': 'Routes.', 'Desired salary': '1', State: 'Massachusetts', 'Work authorization': 'Yes, I am authorized', 'Resume/CV': '__resume__', 'Education level': "Bachelor's degree" }, { files: { resume: { name: 'riley.pdf', base64: b64('%PDF-1.4') } } });
    assert.deepEqual(labels(out.filled), ['Education level', 'Email address', 'Full name', 'Resume/CV', 'State', 'Why do you want to work here?'], JSON.stringify(out)); assert.deepEqual(out.skipped.map(s => [s.label, s.reason]), [['Desired salary', 'sensitive'], ['Work authorization', 'sensitive']]);
    assert.deepEqual(await p.page("const v = id => document.getElementById(id).value; return [v('name'), v('email'), v('why'), v('salary'), v('state'), document.querySelector('[name=auth]:checked'), document.getElementById('resume-file').files[0].name, window.sent];"), ['Riley Example', 'riley@example.com', 'Routes.', '', 'MA', null, 'riley.pdf', 0]);
  },
  async 'keeps what the candidate already typed, and refuses a submit button dressed as an option'({ open }) {
    const p = await open(URL_, html(`${FORM}<form id="trap"><label for="t">Shift</label><button id="t" role="combobox">Choose</button></form>`)); await p.page("document.getElementById('name').value = 'R. Example'; window.sentTrap = 0; document.getElementById('trap').addEventListener('submit', e => { e.preventDefault(); window.sentTrap++; });");
    const read = await p.helper('read'), out = await fill(p, read, { 'Full name': 'Riley Example', Shift: 'Night' }); assert.deepEqual(out.skipped.filter(s => s.reason === 'kept-yours').map(s => s.label), ['Full name']); assert.deepEqual(await p.page("return [document.getElementById('name').value, window.sent, window.sentTrap]"), ['R. Example', 0, 0]);
  },
  async 'stops for a CAPTCHA without touching anything, and carries on once it is solved'({ open }) {
    const p = await open(URL_, html(`${FORM}<div class="h-captcha" style="width:300px;height:80px"><textarea name="h-captcha-response" hidden></textarea></div>`)), read = await p.helper('read'); let out = await fill(p, read, { 'Full name': 'Riley Example' });
    assert.equal(out.reason, 'security-check'); assert.deepEqual(out.filled, []); assert.equal(await p.page("return document.getElementById('name').value"), ''); assert.equal((await p.helper('check')).challenge, true);
    await p.page("document.querySelector('[name=h-captcha-response]').value = 'solved-by-a-person'"); out = await fill(p, read, { 'Full name': 'Riley Example' }); assert.deepEqual(labels(out.filled), ['Full name']);
  },
  async 'a CAPTCHA that appears halfway stops the fill there'({ open }) {
    const p = await open(URL_, html(FORM)); await p.page("document.getElementById('name').addEventListener('input', () => { const d = document.createElement('div'); d.className = 'cf-turnstile'; d.style.cssText = 'width:300px;height:65px'; document.body.prepend(d); });");
    const out = await fill(p, await p.helper('read'), { 'Full name': 'Riley Example', 'Email address': 'riley@example.com', 'Why do you want': 'Routes.' }); assert.equal(out.reason, 'security-check'); assert.deepEqual(labels(out.filled), ['Full name']); assert.equal(await p.page("return document.getElementById('email').value + document.getElementById('why').value"), '');
  },
  async 'a page that sends the form by itself is held, and its Submit works again afterwards'({ open }) {
    const p = await open(URL_, html(`${FORM}<script>window.native = 0; HTMLFormElement.prototype.submit = function () { window.native++; }; document.getElementById('state').addEventListener('change', () => document.getElementById('app').submit());</script>`)), read = await p.helper('read');
    assert.equal(await p.wc.executeJavaScript(`(${installFillInterlock})(60000, 'this-fill')`), true); assert.equal((await p.wc.executeJavaScript(`(${installFillInterlock})(60000, 'another')`)).reason, 'busy'); assert.equal((await p.wc.executeJavaScript(`(${releaseFillInterlock})('another')`)).released, false);
    const out = await fill(p, read, { State: 'Massachusetts', 'Education level': "Bachelor's degree" }); assert.equal(out.reason, 'submit-blocked'); assert.equal(await p.page('return window.native'), 0);
    assert.equal((await p.wc.executeJavaScript(`(${releaseFillInterlock})('this-fill')`)).blocked, 1); await p.page("document.getElementById('app').submit()"); assert.equal(await p.page('return window.native'), 1);
  },
  async 'enters nothing once the page has moved to another role'({ open }) { const p = await open(`${URL_}#/jobs/1`, html(FORM)), read = await p.helper('read'); await p.page("location.hash = '#/jobs/2'"); const out = await fill(p, read, { 'Full name': 'Riley Example' }, { expectedUrl: read.url }); assert.equal(out.reason, 'page-changed'); assert.equal(await p.page("return document.getElementById('name').value"), ''); },
  async 'outlines what is left until the candidate gets there'({ open }) {
    const p = await open(URL_, html(FORM)), read = await p.helper('read'), ids = [find(read, 'Desired salary').id, find(read, 'Work authorization').id, 'gone']; assert.equal(await p.helper('mark', ids), 2); const outline = id => p.page(`return document.querySelector(${JSON.stringify(id)}).style.outlineStyle`);
    assert.equal(await outline('#salary'), 'solid'); assert.equal(await outline('fieldset'), 'solid'); await p.page("document.getElementById('salary').dispatchEvent(new FocusEvent('focusin', { bubbles: true }))"); assert.equal(await outline('#salary'), ''); assert.equal(await outline('fieldset'), 'solid');
  },
  async 'reads a posting from its own data, not the page around it'({ open }) {
    const p = await open('https://employer.example/jobs/9', html(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Buyer', description: '<p>Buy toys.</p>', hiringOrganization: { name: 'Tailspin Toys' } })}</script><nav>Menu words</nav><main><h1>Other</h1></main>`)); assert.deepEqual(await p.helper('posting'), { company: 'Tailspin Toys', title: 'Buyer', url: 'https://employer.example/jobs/9', description: 'Buy toys.' });
  },
  async 'fills a real Greenhouse form whose fields renumber themselves'({ open }) {
    const p = await open('https://job-boards.greenhouse.io/embed/job_app?for=synthetic&token=1', await fixture('greenhouse-embed-form-2026-12')), read = await p.helper('read'), out = await fill(p, read, { 'First Name': 'Riley', 'Last Name': 'Example', 'current or previous employer': 'Fabrikam Logistics', 'Resume/CV': '__resume__' }, { files: { resume: { name: 'riley.pdf', base64: b64('%PDF-1.4') } } });
    assert.equal(out.filled.length, 4, JSON.stringify(out)); assert.deepEqual(await p.page("return [document.getElementById('first_name').value, document.getElementById('question_7004').value, document.getElementById('resume').files[0].name, window.submits || 0]"), ['Riley', 'Fabrikam Logistics', 'riley.pdf', 0]);
  },
  async 'fills a real Ashby form'({ open }) { const p = await open('https://jobs.ashbyhq.com/synthetic/1/application', await fixture('ashby-application-2026-12')), read = await p.helper('read'), out = await fill(p, read, { Legal: 'Riley Example', Email: 'riley@example.com' }, { identity: [find(read, 'Legal').id] }); assert.equal(out.filled.length, 2, JSON.stringify(out)); assert.equal(await p.page("return document.getElementById('_systemfield_name').value"), 'Riley Example'); },
  // The popup itself, with the worker's answers scripted.
  async 'the popup shows the number to match, then only what fits this job, and never treats page text as markup'({ open, root }) {
    const file = name => readFile(`${root}/extension/popup/${name}`, 'utf8'), at = 'https://popup.example/popup.html', [page, js, css] = await Promise.all(['popup.html', 'popup.js', 'popup.css'].map(file));
    const show = async replies => { const stub = `<script>window.asked = []; window.chrome = { action: { setBadgeText() {} }, storage: { onChanged: { addListener() {} } }, permissions: { request: async o => { asked.push(o); return true; } }, runtime: { sendMessage: async ({ type }) => { asked.push(type); const r = (${JSON.stringify(replies)})[type]; return r?.error ? { ok: false, error: r.error } : { ok: true, result: r }; } } };</script>`; return open(at, page.replace('<link rel="stylesheet" href="popup.css">', `<style>${css}</style>${stub}`).replace('<script src="popup.js" type="module"></script>', () => `<script type="module">${js}</script>`), { inject: false }); };
    const until = async (p, rx) => { for (let i = 0; i < 60; i++) { const text = await p.page('return document.body.innerText'); if (rx.test(text)) return text; await new Promise(r => setTimeout(r, 25)); } throw new Error(`${rx} never appeared in: ${await p.page('return document.body.innerText')}`); }, press = (p, label) => p.page(`[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)}).click()`), buttons = p => p.page("return [...document.querySelectorAll('button')].map(b => b.textContent)");
    const pairing = await show({ connection: { connected: false, code: '042917' }, waiting: {} }); await until(pairing, /042 917/); assert.deepEqual(await buttons(pairing), ['Cancel']);
    const job = { matched: true, title: '<img src=x onerror=alert(1)>', company: 'Synthetic' }, draft = await show({ connection: { connected: true }, status: { ...job, packet: 'needs-approval', text: 'Read and approve it.', drafted: 2 }, 'capture-form': { text: 'Sent 4 questions to Plainhand.' } });
    await until(draft, /2 drafted answers still need your reading/); assert.deepEqual(await buttons(draft), ['Connection', 'Capture this form', 'I submitted this']); assert.equal(await draft.page("return document.querySelectorAll('img').length"), 0); await press(draft, 'Capture this form'); await until(draft, /Sent 4 questions/);
    const ready = await show({ connection: { connected: true }, status: { ...job, title: 'Analyst', packet: 'approved', text: 'Approved and ready to fill.', captured: true }, 'fill-form': { filled: 5, kept: 1, left: [{ label: 'Desired salary' }] }, submitted: { company: 'Synthetic', title: 'Analyst' } });
    await until(ready, /Analyst/); assert.deepEqual(await buttons(ready), ['Connection', 'Fill this form', 'I submitted this', 'Capture this form again']); await press(ready, 'Fill this form'); assert.match(await until(ready, /Filled 5 fields/), /Kept 1 answer you had already typed[\s\S]*Desired salary[\s\S]*submit it yourself/);
    await press(ready, 'I submitted this'); await until(ready, /confirm it received/); assert.ok(!(await ready.page('return asked')).includes('submitted')); await press(ready, 'Yes, it is submitted'); await until(ready, /Marked as submitted/);
    const frame = await show({ connection: { connected: true }, status: { matched: false }, 'fill-form': { needsAccess: ['https://boards.greenhouse.io/*'] } }); await until(frame, /Save this job/); await press(frame, 'Fill this form'); await until(frame, /boards\.greenhouse\.io/); await press(frame, 'Allow'); for (let i = 0; i < 40 && !(await frame.page("return asked.some(a => a.origins)")); i++) await new Promise(r => setTimeout(r, 25)); assert.ok(await frame.page("return asked.some(a => a.origins?.[0] === 'https://boards.greenhouse.io/*')"));
    if (process.env.PLAINHAND_SHOTS) { const { writeFile } = await import('node:fs/promises'); for (const [name, p] of Object.entries({ pairing, draft, ready, frame })) { await p.wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 328, height: 380, deviceScaleFactor: 2, mobile: false }); const { data } = await p.wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }); await writeFile(`${process.env.PLAINHAND_SHOTS}/popup-${name}.png`, Buffer.from(data, 'base64')); } }
  },
  // Everything together: connect, capture, answer, approve and fill, with the form in a frame.
  async 'the whole journey on an employer page that embeds its Greenhouse form'({ open, scripts }) {
    const { approvedApp } = await import('../helpers/fixtures.mjs'), { appFetch, connect, loadExtension } = await import('./browser.mjs');
    const TOP = 'https://careers.synthetic.example/apply?gh_jid=4012345', FORM_URL = 'https://job-boards.greenhouse.io/embed/job_app?for=synthetic&token=4012345', p = await open(TOP, (await fixture('greenhouse-embed-host-2026-12')).replace('1200', '0').replace('token=1', 'token=4012345'), { inject: false, extra: { [FORM_URL]: await fixture('greenhouse-embed-form-2026-12') } });
    const frames = () => p.wc.mainFrame.framesInSubtree; for (let i = 0; i < 100 && !(frames()[1] && await frames()[1].executeJavaScript('Boolean(document.querySelector("#first_name"))').catch(() => false)); i++) await new Promise(r => setTimeout(r, 30));
    const app = await approvedApp(), { port } = await app.server.listen([0]), idOf = f => `${f.processId}:${f.routingId}`; appFetch(app, { port });
    try {
      await app.workspace.update(s => { Object.assign(s.jobs[0], { company: 'Synthetic', url: 'https://job-boards.greenhouse.io/synthetic/jobs/4012345' }); });
      const executeScript = async ({ target, files, func, args = [] }) => Promise.all(frames().filter((f, i) => target.documentIds ? target.documentIds.includes(idOf(f)) : target.frameIds ? target.frameIds.includes(i) : true).map(async f => ({ frameId: frames().indexOf(f), documentId: idOf(f), result: files ? await f.executeJavaScript(`${scripts.join(';\n')};0`) : await f.executeJavaScript(`(${func})(...${JSON.stringify(args)})`) })));
      const extension = await loadExtension({ tab: { id: 1, url: TOP }, executeScript }); await connect(extension, app);
      const captured = await extension.send('capture-form'); assert.equal(captured.ok, true, captured.error); assert.ok(captured.result.open > 0);
      const early = await extension.send('fill-form'); assert.equal(early.ok, false); assert.match(early.error, /changed since you approved/);
      const question = app.job().answers.find(a => /current or previous employer/.test(a.question)); await app.run('form.answer', { jobId: app.jobId, answerId: question.id, answer: 'Fabrikam Logistics' }); await app.run('studio.approve', { jobId: app.jobId });
      const out = await extension.send('fill-form'); assert.equal(out.ok, true, out.error); assert.ok(out.result.filled >= 5, JSON.stringify(out.result)); assert.ok(out.result.left.some(l => /sponsor/.test(l.label)));
      const seen = await frames()[1].executeJavaScript("[...['first_name', 'last_name', 'email', 'question_7004'].map(id => document.getElementById(id).value), document.getElementById('resume').files[0]?.name, window.submits || 0]"); assert.deepEqual(seen.slice(0, 4), ['Riley', 'Example', 'riley@example.com', 'Fabrikam Logistics']); assert.match(seen[4], /\.pdf$/); assert.equal(seen[5], 0);
      assert.equal(await p.page("return document.getElementById('newsletter-email').value"), ''); assert.equal(app.job().submittedAt || null, null);
    } finally { await app.close(); }
  },
};
