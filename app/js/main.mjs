import { html, render, useEffect, useState } from '../vendor/preact-htm.mjs';
import { refresh, useHome } from './api.mjs';
import { Confirm, Icon, Messages, Problem } from './ui.mjs';
import { Jobs } from './pages/jobs.mjs';
import { Job } from './pages/job.mjs';
import { Apply } from './pages/apply.mjs';
import { Discover } from './pages/discover.mjs';
import { Record } from './pages/record.mjs';
import { Insights } from './pages/insights.mjs';
import { Settings } from './pages/settings.mjs';
import { Welcome } from './pages/welcome.mjs';
import { Studio } from './studio/studio.mjs';
import { PairingRequest } from './pages/pairing.mjs';

const NAV = [['jobs', 'Jobs', 'jobs', Jobs], ['discover', 'Discover', 'search', Discover], ['record', 'Master resume', 'record', Record], ['insights', 'Insights', 'chart', Insights], ['settings', 'Settings', 'gear', Settings]];
const PAGES = { ...Object.fromEntries(NAV.map(([key, , , page]) => [key, page])), job: Job, apply: Apply, welcome: Welcome };
const route = () => { const [page = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent); return { page: page || 'jobs', rest }; };
const NAMES = { chatgpt: 'ChatGPT', anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', 'claude-cli': 'your Claude subscription', 'codex-cli': 'your Codex subscription' };

function App() {
  const [at, setAt] = useState(route), [error, setError] = useState(null), home = useHome();
  const load = () => refresh().then(() => setError(null), setError);
  useEffect(() => { load(); const move = () => { setAt(route()); document.querySelector('.main')?.scrollTo(0, 0); }; addEventListener('hashchange', move); return () => removeEventListener('hashchange', move); }, []);
  useEffect(() => { document.title = `${NAV.find(n => n[0] === at.page)?.[1] || 'Plainhand'}${NAV.some(n => n[0] === at.page) ? ', Plainhand' : ''}`; }, [at.page]);
  if (!home) return error ? html`<main class="page"><${Problem} error=${error} retry=${load} /></main>` : null;
  const extras = html`<${PairingRequest} waiting=${home.pairing} /><${Confirm} /><${Messages} />`;
  if (at.page === 'studio') return html`<${Studio} key=${at.rest[0]} jobId=${at.rest[0]} kind=${at.rest[1] || 'resume'} />${extras}`;
  const fresh = !home.record.facts && !home.jobs.length, page = fresh && at.page === 'jobs' ? 'welcome' : PAGES[at.page] ? at.page : 'jobs', Page = PAGES[page], current = page === 'job' || page === 'apply' || page === 'welcome' ? 'jobs' : page;
  return html`<div class="shell">
    <nav class="nav" aria-label="Main"><a class="brand" href="#/jobs">Plainhand</a>
      ${NAV.map(([key, label, icon]) => html`<a class="item" href=${`#/${key}`} aria-current=${current === key ? 'page' : undefined}><${Icon} name=${icon} />${label}</a>`)}
      <div class="foot">${home.tasks.map(t => html`<span role="status">${t.stage}</span>`)}<span>${home.ai ? `Writing with ${NAMES[home.ai]}.` : html`No AI connected. <a href="#/settings">Connect one</a>`}</span></div>
    </nav>
    <main class="main" key=${`${page}/${at.rest[0] || ''}`}>${home.notice && html`<div class="page" style="padding-bottom:0"><div class="notice bad"><p>${home.notice}</p></div></div>`}<${Page} home=${home} rest=${at.rest} /></main>
  </div>${extras}`;
}
render(html`<${App} />`, document.getElementById('app'));
