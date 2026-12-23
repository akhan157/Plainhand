// The popup: which job this is, and the few things that make sense for it right now. It
// only asks the background worker; it never touches the page itself.
const app = document.getElementById('app');
const send = async type => {
  const { ok, result, error } = await chrome.runtime.sendMessage({ type });
  if (!ok) throw new Error(error);
  return result;
};
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// Text always goes in as text: titles and labels come from web pages.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c || c === 0));
  return node;
}
const say = (kind, ...content) => { app.querySelector('.say')?.remove(); app.append(el('div', { className: `say ${kind}`, role: kind === 'bad' ? 'alert' : 'status' }, ...content)); };
const show = (...content) => app.replaceChildren(...content.filter(Boolean));
function button(label, run, kind = '') {
  const node = el('button', { type: 'button', className: kind, textContent: label });
  node.onclick = async () => {
    const all = [...app.querySelectorAll('button')];
    all.forEach(b => { b.disabled = true; });
    app.querySelector('.say')?.remove();
    try { await run(); } catch (error) { say('bad', error.message); } finally { all.forEach(b => { b.disabled = false; }); }
  };
  return node;
}

function connectView({ code, problem }) {
  if (code) {
    show(el('h1', { textContent: 'Allow this browser' }), el('p', { textContent: 'Plainhand is asking whether to connect. Check that it shows this number, then allow it there.' }), el('p', { className: 'code', textContent: `${code.slice(0, 3)} ${code.slice(3)}` }), button('Cancel', async () => { await send('cancel'); await open(); }));
    send('waiting').catch(() => {});
    return;
  }
  show(el('h1', { textContent: 'Plainhand' }), el('p', { textContent: 'Fills job applications with what you approved in the Plainhand app. You always press Submit yourself.' }), button('Connect', async () => { await send('connect'); await open(); }, 'primary'), el('p', { className: 'muted', textContent: 'Plainhand needs to be open on this computer.' }));
  if (problem) say('bad', problem);
}
function connectionView() {
  show(el('h1', { textContent: 'Connection' }), el('p', { textContent: 'This browser is connected to Plainhand on this computer.' }), button('Disconnect', async () => { await send('disconnect'); location.hash = ''; await open(); }), button('Back', async () => { location.hash = ''; await open(); }));
}

// The form sits in a frame from an application site. Chrome only lets a click in the
// popup ask for that site.
function askAccess(origins, again) {
  say('note', el('p', { textContent: `The form is on ${origins.map(o => new URL(o.replace('*', '')).hostname).join(' and ')}. Plainhand needs your permission to read it.` }), button('Allow', async () => { if (await chrome.permissions.request({ origins })) await again(); else say('bad', 'Not allowed, so nothing was read or filled.'); }, 'primary'));
}
async function capture() {
  const out = await send('capture-form');
  if (out.needsAccess) return askAccess(out.needsAccess, capture);
  await open();
  say('good', el('p', { textContent: out.text }), el('p', { textContent: 'Answer and approve them in Plainhand, then come back and fill the form.' }));
}
async function fill() {
  const out = await send('fill-form');
  if (out.needsAccess) return askAccess(out.needsAccess, fill);
  const left = out.left.slice(0, 6);
  say('good', el('p', {}, el('strong', { textContent: `Filled ${plural(out.filled, 'field')}.` }), out.kept ? ` Kept ${plural(out.kept, 'answer')} you had already typed.` : ''),
    left.length ? el('p', { textContent: 'Left for you, outlined on the page:' }) : null,
    left.length ? el('ul', {}, ...left.map(l => el('li', { textContent: l.label })), out.left.length > left.length ? el('li', { textContent: `and ${out.left.length - left.length} more` }) : null) : null,
    el('p', { textContent: 'Read everything through, then submit it yourself.' }));
}
const save = async () => { const out = await send('save-job'); say('good', el('p', {}, el('strong', { textContent: `${out.company}, ${out.title}` })), el('p', { textContent: out.message })); };
function submitted() {
  say('note', el('p', { textContent: 'Did the employer’s site confirm it received your application?' }), button('Yes, it is submitted', async () => { const out = await send('submitted'); await open(); say('good', out.already ? 'You had already marked this one as submitted.' : `Marked as submitted: ${out.company}, ${out.title}.`); }, 'primary'));
}

async function open() {
  chrome.action.setBadgeText({ text: '' });
  const state = await send('connection');
  if (!state.connected) return connectView(state);
  if (location.hash === '#connection') return connectionView();
  let job = { matched: false }, problem = null;
  try { job = await send('status'); } catch (error) { problem = error.message; }
  // The key may have been refused just now.
  if (problem && !(await send('connection')).connected) { connectView({}); return say('bad', problem); }
  const link = el('button', { type: 'button', className: 'link', textContent: 'Connection' });
  link.onclick = () => { location.hash = '#connection'; connectionView(); };
  const approved = job.packet === 'approved', done = job.packet === 'submitted';
  const fillButton = primary => button('Fill this form', fill, primary ? 'primary' : ''), captureButton = primary => button(job.captured ? 'Capture this form again' : 'Capture this form', capture, primary ? 'primary' : '');
  show(el('header', {}, el('h1', { textContent: job.matched ? job.title : 'Plainhand' }), link), job.matched ? el('p', { className: 'muted', textContent: job.company }) : null,
    job.matched ? el('p', { className: `state ${approved || done ? 'ok' : 'todo'}`, textContent: job.text }) : null,
    job.drafted ? el('p', { className: 'state todo', textContent: `${plural(job.drafted, 'drafted answer')} still ${job.drafted === 1 ? 'needs' : 'need'} your reading in Plainhand.` }) : null,
    ...(done ? [] : job.matched ? (approved ? [fillButton(true), button('I submitted this', submitted), captureButton()] : [captureButton(true), button('I submitted this', submitted)]) : [button('Save this job', save, 'primary'), captureButton(), fillButton()]),
    job.matched && !approved && !done ? el('p', { className: 'muted', textContent: 'Capturing sends the form’s questions to Plainhand, so you can approve the answers before anything is filled.' }) : null);
  if (problem) say('bad', problem);
}

// The app said yes while the popup was open.
chrome.storage.onChanged.addListener((changes, area) => { if ((area === 'local' && 'token' in changes) || (area === 'session' && ('pending' in changes || 'problem' in changes))) open().catch(() => {}); });
open().catch(error => { show(el('h1', { textContent: 'Plainhand' })); say('bad', error.message); });
