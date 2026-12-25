import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.mjs';
import { call, finished, useLive } from '../api.mjs';
import { ago, Button, confirm, Field, notify, plural, SavedInput, Switch } from '../ui.mjs';
const STORE = 'https://chromewebstore.google.com/detail/kafecnhjgmknlkcjebangjmbldhokpab';

const SECTIONS = [['ai', 'AI connection'], ['preferences', 'Job preferences'], ['privacy', 'Privacy'], ['browsers', 'Browser extension'], ['data', 'Your data']];
export function Settings({ home, rest: [section = 'ai'] }) {
  const Section = { ai: Connections, preferences: Preferences, privacy: Privacy, browsers: Browsers, data: Data }[section] || Connections;
  return html`<div class="page"><h1>Settings</h1><div class="settings"><nav aria-label="Settings">${SECTIONS.map(([key, label]) => html`<a href=${`#/settings/${key}`} aria-current=${section === key ? 'page' : undefined}>${label}</a>`)}</nav><div class="stack"><${Section} home=${home} /></div></div></div>`;
}
const useIt = (provider, home) => home.ai === provider ? html`<span class="inuse">In use</span>` : html`<${Button} kind="tiny" onClick=${() => call('ai.use', { provider })}>Use this</${Button}>`;
function Connections({ home }) {
  const { data: c, reload } = useLive('connections', {}), waiting = c?.chatgpt.status === 'waiting';
  useEffect(() => { if (!waiting) return; const t = setInterval(() => call('chatgpt.finish').then(reload, e => { notify(e.message, { error: true }); reload(); }), 1500); return () => clearInterval(t); }, [waiting]);
  if (!c) return null;
  const signedIn = c.chatgpt.status === 'signed-in';
  return html`${!c.keychain && html`<div class="notice"><p>This computer has no keychain Plainhand can use, so sign-ins and keys are kept only until you close the app. Nothing is written to disk unprotected.</p></div>`}
    <section class="panel"><header><div><h2>ChatGPT</h2><p class="muted">Use the ChatGPT plan you already have. You sign in on OpenAI’s own page.</p></div>${signedIn && useIt('chatgpt', home)}</header>
      ${signedIn ? html`<div class="row"><span>${c.chatgpt.email ? `Signed in as ${c.chatgpt.email}` : 'Signed in'}</span><${Button} kind="tiny quiet" onClick=${async () => { await call('ai.remove', { provider: 'chatgpt' }); await reload(); }}>Sign out</${Button}></div>` : html`<div class="row"><${Button} kind="primary" onClick=${async () => { await call('chatgpt.start'); await reload(); }}>${waiting ? 'Open the sign-in page again' : 'Sign in with ChatGPT'}</${Button}>${waiting && html`<span role="status" class="muted">Finish signing in in your browser.</span>`}</div>${c.chatgpt.status === 'failed' && html`<p class="bad-text">${c.chatgpt.message}</p>`}`}</section>
    ${c.keys.map(k => html`<${KeyCard} key=${k.id} info=${k} model=${c.models[k.id]} home=${home} keychain=${c.keychain} reload=${reload} />`)}
    <section class="panel"><h2>Quality</h2><${Field} label="How hard the AI thinks" hint="Higher takes longer and costs more. Medium suits most applications."><select onChange=${e => call('settings.save', { effort: e.target.value })}>${[['low', 'Quick'], ['medium', 'Medium'], ['high', 'Thorough']].map(([v, l]) => html`<option value=${v} selected=${c.effort === v}>${l}</option>`)}</select></${Field}></section>
    <section class="panel"><${Switch} on=${c.advanced} label="Use a Claude, Codex, or Antigravity subscription instead" onChange=${async on => { await call('settings.save', { advancedConnections: on }); await reload(); }} />${c.advanced && html`<p class="muted">Plainhand manages Claude and Codex for you, and detects Antigravity automatically on your computer. You never need a terminal.</p>${c.connectors.map(x => html`<${Connector} key=${x.id} info=${x} home=${home} reload=${reload} />`)}`}</section>`;
}
function KeyCard({ info, model, home, reload, keychain }) {
  const [key, set] = useState(''), [models, setModels] = useState(null);
  const save = async () => { const out = await call('ai.key', { provider: info.id, key }); set(''); await reload(); notify(out.saved ? `${info.name} works. The key is in your system keychain.` : `${info.name} works. The key is kept until you close Plainhand.`); };
  return html`<section class="panel"><header><div><h2>${info.name}</h2><p class="muted">Pay ${info.company} for what you use, with your own API key.</p></div>${info.connected && useIt(info.id, home)}</header>
    ${info.connected ? html`<div class="row"><label class="row">Model <select style="width:auto" onFocus=${() => models || call('ai.models', { provider: info.id }).then(setModels, e => notify(e.message, { error: true }))} onChange=${e => call('ai.model', { provider: info.id, model: e.target.value }).then(reload)}>${(models || [{ id: model, name: model }]).map(m => html`<option value=${m.id} selected=${m.id === model}>${m.name || m.id}</option>`)}</select></label><${Button} kind="tiny quiet" onClick=${async () => { await call('ai.remove', { provider: info.id }); await reload(); }}>Remove key</${Button}></div>`
      : html`<form class="keyform" onSubmit=${e => e.preventDefault()}><${Field} label="API key" hint=${html`<button type="button" class="link" onClick=${() => call('open-link', { url: info.keyPage })}>Get a key from ${info.company}</button>. ${keychain ? 'Stored in your system keychain, never in a file you could share by accident.' : ''}`}><input type="password" autocomplete="off" spellcheck="false" placeholder=${info.keyHint} value=${key} onInput=${e => set(e.target.value)} /></${Field}><${Button} disabled=${key.trim().length < 10} onClick=${save}>Test and save</${Button}></form>`}
    ${info.note && html`<p class="muted small">${info.note}</p>`}</section>`;
}
function Connector({ info, home, reload }) {
  const name = info.name, install = async () => { const t = await call('connector.install', { provider: info.id }); const poll = setInterval(reload, 700); try { await finished(t); } finally { clearInterval(poll); await reload(); } };
  useEffect(() => { if (info.state !== 'signing-in') return; const t = setInterval(reload, 2000); return () => clearInterval(t); }, [info.state]);
  if (info.systemOnly) {
    return html`<div class="connector"><strong>${name}</strong><div class="row">${info.state === 'ready'
      ? html`${useIt(info.id, home)}<${Button} kind="tiny quiet" onClick=${async () => { await call('connector.sign-in', { provider: info.id }); await reload(); notify(`Finish signing in to ${name} in your browser.`); }}>Sign in</${Button}>${home.ai === info.id && html`<${Button} kind="tiny quiet" onClick=${async () => { await call('ai.remove', { provider: info.id }); await reload(); }}>Disconnect</${Button}>`}`
      : html`<${Button} kind="tiny" onClick=${() => call('open-link', { url: info.docs })}>Install guide</${Button}><${Button} kind="tiny quiet" onClick=${reload}>Check again</${Button}>`}</div></div>`;
  }
  return html`<div class="connector"><strong>${name}</strong><div class="row">${info.state === 'ready' ? html`${useIt(info.id, home)}<${Button} kind="tiny quiet" onClick=${async () => { await call('ai.remove', { provider: info.id }); await reload(); }}>Remove</${Button}>` : info.state === 'installing' ? html`<span role="status">Downloading, ${Math.round((info.progress || 0) * 100)}%</span>` : info.state === 'absent' ? html`<${Button} kind="tiny" onClick=${install}>Set up</${Button}>` : html`<${Button} kind="tiny" onClick=${async () => { await call('connector.sign-in', { provider: info.id }); await reload(); }}>${info.state === 'signing-in' ? 'Open sign-in again' : 'Sign in'}</${Button}>${info.state === 'signing-in' && html`<span class="muted">Finish signing in in your browser.</span>`}`}</div></div>`;
}
function Preferences({ home: { profile: p, settings: s } }) {
  const save = key => value => call('profile.save', { [key]: value });
  return html`<section class="panel"><h2>What rules a job out</h2><p class="muted">These stop Plainhand from writing an application until you say to go ahead.</p><div class="form">
      <${Field} label="Do you need visa sponsorship?"><select onChange=${e => save('needsSponsorship')({ yes: true, no: false }[e.target.value] ?? null)}>${[['', 'Not set', null], ['yes', 'Yes', true], ['no', 'No', false]].map(([v, l, is]) => html`<option value=${v} selected=${p.needsSponsorship === is}>${l}</option>`)}</select></${Field}>
      <${Field} label="Lowest yearly pay" hint="Checked against pay stated in the posting."><${SavedInput} inputmode="numeric" value=${p.minimumSalary ? String(p.minimumSalary) : ''} onSave=${save('minimumSalary')} /></${Field}>
      <${Field} wide label="Words that rule a job out" hint="One per line, such as: door to door"><${SavedInput} multiline rows="3" value=${p.dealbreakers.join('\n')} onSave=${v => save('dealbreakers')(v.split('\n'))} /></${Field}></div></section>
    <section class="panel"><h2>How you write</h2><${Field} label="Something you wrote yourself" hint="An email or a letter you like. Plainhand matches its tone and never quotes it."><${SavedInput} multiline rows="6" value=${p.voice} onSave=${save('voice')} /></${Field}></section>
    <section class="panel"><h2>Working ahead</h2><${Switch} on=${s.autoPrepare} label="Write an application when I save a job that fits" onChange=${autoPrepare => call('settings.save', { autoPrepare })} /><div class="form"><${Field} label="Only when fit is at least"><${SavedInput} type="number" min="0" max="100" value=${String(s.minimumFit)} onSave=${minimumFit => call('settings.save', { minimumFit })} /></${Field}><${Field} label="Days of silence that count as a no"><${SavedInput} type="number" min="7" max="90" value=${String(s.silenceDays)} onSave=${silenceDays => call('settings.save', { silenceDays })} /></${Field}></div><p class="muted small">Plainhand writes drafts for you to read. It never approves or sends one.</p></section>`;
}
function Privacy({ home }) {
  const { data: bank, reload } = useLive('answers.bank', {});
  return html`<section class="panel"><h2>Never send</h2><${Field} label="Words and names to keep on this computer" hint="One per line. They are removed from everything sent to your AI, whatever it is part of."><${SavedInput} multiline rows="4" value=${home.privacy.neverSend.join('\n')} onSave=${v => call('profile.save', { neverSend: v.split('\n') })} /></${Field}><p class="muted">Your email address and phone number are always removed. You can also mark any line, position or file private in your <a href="#/record">master resume</a>.</p></section>
    <section class="panel"><h2>Saved answers</h2>${bank?.length ? html`<ul class="found">${bank.map(a => html`<li key=${a.id}><div><strong>${a.question}</strong><span class="muted">${a.answer}</span></div><${Button} kind="tiny quiet" onClick=${async () => { await call('answers.forget', { answerId: a.id }); await reload(); }}>Forget</${Button}></li>`)}</ul>` : html`<p class="muted">Answers you choose to remember for other applications appear here.</p>`}</section>`;
}
function Browsers() {
  const { data, reload } = useLive('browsers', {});
  return html`<section class="panel"><header><h2>Chrome and Edge</h2>${data?.hasExtensionFolder && html`<${Button} kind="tiny" onClick=${() => call('browsers.open-folder')}>Show extension folder</${Button}>`}</header><ol class="steps"><li>Add the Plainhand extension to your browser. <a href=${STORE} target="_blank" rel="noreferrer">Open its page</a>${data?.hasExtensionFolder ? ' (or load unpacked from the extension folder)' : ''}</li><li>Click its icon and choose Connect.</li><li>Check that the number it shows matches the one that appears here, and allow it.</li></ol>${data?.port && html`<p class="muted small">Local desktop bridge listening on 127.0.0.1:${data.port}.</p>`}<p class="muted">Using Firefox or Safari? Every approved application has a Manual Kit you can use in any browser.</p></section>
    <section class="panel"><h2>Connected browsers</h2>${data?.clients.length ? html`<ul class="found">${data.clients.map(c => html`<li key=${c.id}><div><strong>${c.browser}</strong><span class="muted">${c.official ? '' : 'Not the published extension. '}Connected ${ago(c.at)}${c.usedAt ? `, last used ${ago(c.usedAt)}` : ''}</span></div><${Button} kind="tiny" onClick=${async () => { await call('browsers.revoke', { clientId: c.id }); await reload(); notify('Disconnected.'); }}>Disconnect</${Button}></li>`)}</ul>` : html`<p class="muted">None yet.</p>`}</section>`;
}
function Data({ home }) {
  const file = useRef();
  const save = async () => { const { name, data } = await call('export'), url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' })), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000); };
  const load = async f => {
    if (!f) return; let data; try { data = JSON.parse(await f.text()); } catch { throw new Error('That file is not a Plainhand export.'); }
    const old = data?.version < 3, some = home.jobs.length || home.record.facts;
    if (!old && some && !await confirm({ title: 'Replace everything here?', text: `This replaces ${plural(home.jobs.length, 'job')} and ${plural(home.record.facts, 'line')} of your record with what is in the file. Export first if you may want them back.`, action: 'Replace', danger: true })) return;
    const out = await call('import', { data, replace: !old }); notify(`Imported ${plural(out.jobs, 'job')} and ${plural(out.facts, 'line')}. Approvals are not carried over.`);
  };
  return html`<section class="panel"><h2>Export</h2><p>One file with your record, jobs and applications. It holds personal information, so keep it somewhere safe. Sign-ins, keys and connected browsers are not in it.</p><div class="row"><${Button} onClick=${save}>Export workspace</${Button}></div></section>
    <section class="panel"><h2>Import</h2><p>Bring back an export from this app, or add one from Plainhand 1. An older export is added to what you have; it does not replace it.</p><div class="row"><button class="button" onClick=${() => file.current.click()}>Choose a file</button><input ref=${file} class="sr" tabindex="-1" type="file" accept=".json" onChange=${e => { const f = e.target.files[0]; e.target.value = ''; load(f).catch(x => notify(x.message, { error: true })); }} /></div></section>
    <section class="panel"><h2>Where it is kept</h2><p>Everything stays in a folder on this computer. What you ask the AI to do is sent only to the provider you connected.</p></section>`;
}
