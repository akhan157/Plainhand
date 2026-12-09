// Sandbox employer portals for the post-submit tests. Each ATS keeps its REAL public
// hostname and path grammar (so Plainhand's own ATS allowlist, host detection, write guard
// and submission interlock run unchanged); Chromium resolves those names to this loopback
// HTTPS server with --host-resolver-rules. Nothing leaves the machine, every employer and
// person is fictional, and the app never uses this file.
import https from 'node:https';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { tmpdir } from 'node:os';

const run = promisify(execFile);
export const HOSTS = { greenhouse: 'boards.greenhouse.io', lever: 'jobs.lever.co', ashby: 'jobs.ashbyhq.com' };
const LEVER_ID = '9f8e7d6c-1234-4abc-8def-0123456789ab';
const ASHBY_ID = '1a2b3c4d-5678-4abc-8def-0123456789ab';
export const PORTALS = {
  'gh-redirect': { host: HOSTS.greenhouse, apply: '/acme/jobs/1001/apply', board: '/acme/jobs/1001', style: 'Greenhouse-style (redirect to Thank you page)', company: 'Harbor Robotics' },
  'gh-failing': { host: HOSTS.greenhouse, apply: '/acme/jobs/1002/apply', board: '/acme/jobs/1002', style: 'Failing (Phone is required)', company: 'Delta Labs' },
  'gh-slow': { host: HOSTS.greenhouse, apply: '/acme/jobs/1003/apply', board: '/acme/jobs/1003', style: 'Slow (confirmation after 10 s)', company: 'Slowpoke Systems' },
  lever: { host: HOSTS.lever, apply: `/acme/${LEVER_ID}/apply`, board: `/acme/${LEVER_ID}`, style: 'Lever-style (confirmation with application ID)', company: 'Lever Logistics' },
  ashby: { host: HOSTS.ashby, apply: `/acme/${ASHBY_ID}/application`, board: `/acme/${ASHBY_ID}/application`, style: 'Ashby-style (SPA, no URL change)', company: 'Ashby Analytics' },
};
export const ROLE = 'Graduate Mechanical Engineer';
export const portalUrl = (key, which = 'board') => `https://${PORTALS[key].host}${PORTALS[key][which]}`;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const BLURB = 'Design, build and physically test lightweight chassis components with the vehicle team. You will own a subsystem from drawing to test report, work with manufacturing on tolerances, and present results to the engineering lead every two weeks. This is an entry-level role for recent graduates in mechanical engineering; no prior industry experience is required. SANDBOX FIXTURE, NOT A REAL EMPLOYER.';

function shell(title, body, script = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>
body{font:16px/1.55 system-ui,Arial;margin:32px auto;max-width:720px;color:#22302a;background:#f7f8f5;padding:0 20px}
h1{font-size:28px;margin:0 0 6px}.meta{color:#55665a}.field{margin:14px 0}label{display:block;font-weight:600;margin-bottom:4px}
input,textarea,select{display:block;width:100%;padding:9px;box-sizing:border-box;border:1px solid #bdc9b4;border-radius:4px;font:inherit;background:#fff}
input[type=checkbox]{display:inline;width:auto}button,.btn{background:#244c35;color:#fff;padding:11px 22px;border:0;border-radius:4px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
.error{background:#fde8e8;border:1px solid #c33;color:#7a1010;padding:10px 14px;border-radius:4px;margin:14px 0}
.ok{background:#e6f4ea;border:1px solid #2d7a46;color:#14391f;padding:14px 18px;border-radius:4px;margin:14px 0}
.note{margin-top:36px;color:#7a8b7f;font-size:13px;border-top:1px solid #d7dfd2;padding-top:10px}</style></head><body>${body}<p class="note">SANDBOX PORTAL on loopback. Not a real employer. Nothing is sent anywhere.</p>${script ? `<script>${script}</script>` : ''}</body></html>`;
}

const boardPage = (key, company) => shell(`${ROLE} - ${company}`, `<main><h1>${ROLE}</h1><p class="meta">${esc(company)} · Boston, MA · Full-time</p><p>${BLURB}</p><p>${BLURB}</p><a class="btn" href="${PORTALS[key].apply}">Apply for this job</a></main>`);

function formFields(error = '', phoneLabel = 'Phone') {
  return `${error ? `<div class="error" role="alert">${esc(error)}</div>` : ''}
  <div class="field"><label for="first_name">First name</label><input id="first_name" name="first_name" type="text" required></div>
  <div class="field"><label for="last_name">Last name</label><input id="last_name" name="last_name" type="text" required></div>
  <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" required></div>
  <div class="field"><label for="phone">${phoneLabel}</label><input id="phone" name="phone" type="tel"></div>
  <div class="field"><label for="resume">Resume/CV</label><input id="resume" name="resume" type="file" accept=".pdf,.doc,.docx" required></div>
  <div class="field"><label for="project">Describe a relevant engineering project you are proud of.</label><textarea id="project" name="project"></textarea></div>
  <div class="field"><label><input type="checkbox" name="attestation" value="1"> I certify that the information in this application is accurate.</label></div>`;
}
const applyPage = (key, company, { action, error = '' }) => shell(`Apply: ${ROLE} - ${company}`, `<h1>${ROLE}</h1><p class="meta">${esc(company)} · Boston, MA</p>
<form id="application_form" action="${action}" method="post" enctype="multipart/form-data">${formFields(error, key === 'gh-failing' ? 'Contact number' : 'Phone')}<button type="submit">Submit application</button></form>`,
  `window.__submitEvents=0;document.getElementById('application_form').addEventListener('submit',function(){window.__submitEvents++;});`);

const confirmGh = company => shell('Thank you for applying', `<h1>Thank you for applying</h1><div class="ok"><strong>Your application has been submitted.</strong> ${esc(company)} will review it and contact you if there is a match.</div>`);
const confirmLever = (company, id) => shell('Application submitted', `<h1>Application submitted!</h1><div class="ok">Thanks for applying to ${esc(company)}. <strong>Your application ID is ${esc(id)}.</strong> Keep it for your records.</div>`);

const ashbyPage = company => shell(`Apply: ${ROLE} - ${company}`, `<div id="root"><h1>${ROLE}</h1><p class="meta">${esc(company)} · Boston, MA</p><p>${BLURB}</p><a class="btn" href="#application" style="margin-bottom:18px">Apply for this job</a>
<form id="ashby_form" novalidate>
  <div class="field"><label for="_systemfield_name">Name</label><input id="_systemfield_name" name="name" type="text"></div>
  <div class="field"><label for="_systemfield_email">Email</label><input id="_systemfield_email" name="email" type="email"></div>
  <div class="field"><label for="_systemfield_phone">Phone</label><input id="_systemfield_phone" name="phone" type="tel"></div>
  <div class="field"><label for="_systemfield_resume">Resume</label><input id="_systemfield_resume" name="resume" type="file" accept="application/pdf"></div>
  <div class="field"><label for="_systemfield_project">Describe a relevant engineering project you are proud of.</label><textarea id="_systemfield_project" name="project"></textarea></div>
  <button type="submit">Submit Application</button><div id="status" role="status"></div>
</form></div>`,
`window.__submitEvents=0;
document.getElementById('ashby_form').addEventListener('submit',async function(e){
  e.preventDefault();window.__submitEvents++;
  const status=document.getElementById('status');status.textContent='Submitting...';
  try{
    const r=await fetch('/api/submit-ashby',{method:'POST',body:new FormData(e.target)});
    if(!r.ok)throw new Error('http '+r.status);
    document.getElementById('root').innerHTML='<h1>Your application was successfully submitted.</h1><div class="ok">Thank you! ${esc('Ashby Analytics')} will be in touch. (No page reload, URL unchanged.)</div>';
  }catch(err){status.innerHTML='<div class="error" role="alert">There was a problem with the network connection. Please try again.</div>';}
});`);

async function keyPair() {
  const directory = await mkdtemp(path.join(tmpdir(), 'plainhand-post-submit-tls-'));
  const key = path.join(directory, 'key.pem'), cert = path.join(directory, 'cert.pem');
  const sans = Object.values(HOSTS).map(h => `DNS:${h}`).join(',');
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=plainhand-post-submit', '-addext', `subjectAltName=${sans}`], { timeout: 30000 });
  return { directory, key: await readFile(key), cert: await readFile(cert) };
}

const fieldOf = (text, name) => (text.match(new RegExp(`name="${name}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`)) || [])[1] || '';
let applicationCounter = 48210;

export async function startPortals({ slowMs = 10000 } = {}) {
  const keys = await keyPair();
  const log = [];
  const received = []; // every accepted application: portal key, fields
  const server = https.createServer({ key: keys.key, cert: keys.cert }, (req, res) => {
    const host = String(req.headers.host || '').split(':')[0];
    const url = new URL(req.url, `https://${host}`);
    const entry = { at: new Date().toISOString(), host, method: req.method, path: url.pathname };
    const send = (status, html, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(html); };
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const key = Object.keys(PORTALS).find(k => PORTALS[k].host === host && (url.pathname === PORTALS[k].board || url.pathname === PORTALS[k].apply || url.pathname.startsWith(PORTALS[k].apply.replace(/\/apply$/, '') + '/') || (k === 'lever' && url.pathname.startsWith(`/acme/${LEVER_ID}`)) || (k === 'ashby' && url.pathname.startsWith('/api/'))));
    if (req.method === 'POST') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('latin1');
        const fields = { first_name: fieldOf(text, 'first_name'), last_name: fieldOf(text, 'last_name'), name: fieldOf(text, 'name'), email: fieldOf(text, 'email'), phone: fieldOf(text, 'phone'), project: fieldOf(text, 'project'), hasFile: /name="resume"; filename="[^"]+"/.test(text) };
        log.push({ ...entry, bytes: text.length, phone: fields.phone });
        const m = url.pathname.match(/^\/acme\/jobs\/(100\d)\/submit$/);
        if (m) {
          const k = { 1001: 'gh-redirect', 1002: 'gh-failing', 1003: 'gh-slow' }[m[1]];
          if (k === 'gh-failing' && !fields.phone.trim()) { log.push({ ...entry, note: 'REJECTED: phone required' }); return send(422, applyPage(k, PORTALS[k].company, { action: `/acme/jobs/${m[1]}/submit`, error: 'Phone is required' })); }
          const accept = () => { received.push({ portal: k, at: new Date().toISOString(), fields }); res.writeHead(303, { location: `/acme/jobs/${m[1]}/confirmation` }); res.end(); };
          return k === 'gh-slow' ? setTimeout(accept, slowMs) : accept();
        }
        if (url.pathname === `/acme/${LEVER_ID}/submit`) { const id = `LVR-${++applicationCounter}`; received.push({ portal: 'lever', at: new Date().toISOString(), fields, id }); return send(200, confirmLever(PORTALS.lever.company, id)); }
        if (url.pathname === '/api/submit-ashby') { received.push({ portal: 'ashby', at: new Date().toISOString(), fields }); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"success":true}'); }
        send(404, shell('Not found', '<h1>Not found</h1>'));
      });
      return;
    }
    log.push(entry);
    const gh = url.pathname.match(/^\/acme\/jobs\/(100[1-3])(\/apply|\/confirmation)?$/);
    if (host === HOSTS.greenhouse && gh) {
      const k = { 1001: 'gh-redirect', 1002: 'gh-failing', 1003: 'gh-slow' }[gh[1]];
      if (!k) return send(404, shell('Not found', '<h1>Not found</h1>'));
      if (!gh[2]) return send(200, boardPage(k, PORTALS[k].company));
      if (gh[2] === '/apply') return send(200, applyPage(k, PORTALS[k].company, { action: `/acme/jobs/${gh[1]}/submit` }));
      return send(200, confirmGh(PORTALS[k].company));
    }
    if (host === HOSTS.greenhouse && url.pathname === '/acme/jobs/1004/apply') {
      const mode = url.searchParams.get('mode') || 'submit';
      const handler = mode === 'fetch' ? "fetch('/acme/jobs/1004/submit',{method:'POST',body:new FormData(this.form)}).then(()=>{document.body.insertAdjacentHTML('afterbegin','<p id=sent>sent</p>')})" : mode === 'requestSubmit' ? 'this.form.requestSubmit()' : 'this.form.submit()';
      return send(200, shell(`Apply: ${ROLE} - Trap Co`, `<h1>${ROLE}</h1><p class="meta">Trap Co</p><form id="application_form" action="/acme/jobs/1004/submit" method="post" enctype="multipart/form-data">
        <div class="field"><label for="first_name">First name</label><input id="first_name" name="first_name" type="text"></div>
        <div class="field"><label for="last_name">Last name</label><input id="last_name" name="last_name" type="text"></div>
        <div class="field"><label for="email">Email</label><input id="email" name="email" type="email"></div>
        <div class="field"><label for="phone">Phone</label><input id="phone" name="phone" type="tel"></div>
        <div class="field"><label for="resume">Resume/CV</label><input id="resume" name="resume" type="file"></div>
        <button type="button" onclick="${handler}">Continue</button></form>`));
    }
    if (host === HOSTS.greenhouse && url.pathname === '/acme/jobs/1004') return send(200, boardPage('gh-redirect', 'Trap Co'));
    // An ordinary listing whose address happens to contain "success" (review finding): not a confirmation.
    if (host === HOSTS.greenhouse && url.pathname === '/acme/success/jobs/engineer') return send(200, shell('Engineering position - Acme', '<h1>Engineering position</h1><p class="meta">Acme Success team · Boston</p><p>Join the customer success engineering group.</p>'));
    if (host === HOSTS.lever && url.pathname === '/embed-probe') return send(200, shell('Embed host', `<h1>Employer careers page</h1><iframe id="f" name="f" src="https://${HOSTS.greenhouse}/acme/jobs/1001/apply" style="width:100%;height:700px;border:1px solid #999"></iframe>`));
    if (host === HOSTS.lever && url.pathname === `/acme/${LEVER_ID}`) return send(200, boardPage('lever', PORTALS.lever.company));
    if (host === HOSTS.lever && url.pathname === `/acme/${LEVER_ID}/apply`) return send(200, applyPage('lever', PORTALS.lever.company, { action: `/acme/${LEVER_ID}/submit` }));
    if (host === HOSTS.ashby && url.pathname === `/acme/${ASHBY_ID}/application`) return send(200, ashbyPage(PORTALS.ashby.company));
    send(404, shell('Not found', `<h1>Not found</h1><p>${esc(host)}${esc(url.pathname)}</p>`));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const rules = Object.values(HOSTS).map(h => `MAP ${h} 127.0.0.1:${port}`).join(', ');
  return { port, rules, log, received, async close() { await new Promise(r => server.close(r)); await rm(keys.directory, { recursive: true, force: true }); } };
}
