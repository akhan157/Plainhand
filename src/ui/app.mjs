import { html, render, useEffect, useState } from './vendor/preact-htm.mjs';
import { StudioView } from './studio.mjs';
import { JobsView, ProfileView, DiscoveryView, InsightsView, SettingsView } from './views.mjs';

async function api(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const NAV = [
  ['jobs', 'Jobs'],
  ['studio', 'Document Studio'],
  ['profile', 'Profile & Facts'],
  ['discovery', 'Discovery'],
  ['insights', 'Insights'],
  ['settings', 'AI & Extension'],
];

function App() {
  const [view, setView] = useState(() => (location.hash.replace(/^#/, '').split('?')[0] || 'jobs'));
  const [selectedJobId, setSelectedJobId] = useState(null);
  const [data, setData] = useState(null);
  const [toast, setToast] = useState(null);

  function notify(text, error = false) {
    setToast({ text, error });
    setTimeout(() => setToast(prev => (prev?.text === text ? null : prev)), 4000);
  }

  async function reload() {
    const res = await api('/api/state');
    setData(res);
  }

  useEffect(() => {
    reload().catch(e => notify(e.message, true));
    const onHash = () => setView(location.hash.replace(/^#/, '').split('?')[0] || 'jobs');
    window.addEventListener('hashchange', onHash);
    const es = new EventSource('/api/events');
    es.onmessage = () => { reload().catch(() => {}); };
    return () => { window.removeEventListener('hashchange', onHash); es.close(); };
  }, []);

  if (!data) return html`<div style="padding:40px">Opening Plainhand Studio…</div>`;

  function openStudio(jobId) {
    setSelectedJobId(jobId);
    location.hash = '#studio';
    setView('studio');
  }

  return html`<div class="shell">
    ${toast ? html`<div class=${'toast ' + (toast.error ? 'error' : '')}>${toast.text}</div>` : null}
    <nav class="sidebar">
      <div class="brand">
        <span class="brand-mark">P</span>
        <div>Plainhand<small>Studio v2 · Local</small></div>
      </div>
      ${NAV.map(([id, label]) => html`<button class=${'nav-btn ' + (view === id ? 'active' : '')} onClick=${() => { location.hash = '#' + id; setView(id); }}>
        <span>${label}</span>
        ${id === 'jobs' ? html`<span class="muted">${data.state.jobs.length}</span>` : null}
      </button>`)}
      <div class="sidebar-footer">
        <div>Local-only workspace</div>
        <div>You review & submit every application.</div>
      </div>
    </nav>
    <main class="main">
      ${view === 'studio' ? html`<${StudioView} data=${data} selectedJobId=${selectedJobId} onSelectJob=${setSelectedJobId} api=${api} notify=${notify} reload=${reload} />` : null}
      ${view === 'jobs' ? html`<${JobsView} data=${data} onOpenStudio=${openStudio} api=${api} notify=${notify} reload=${reload} />` : null}
      ${view === 'profile' ? html`<${ProfileView} data=${data} api=${api} notify=${notify} reload=${reload} />` : null}
      ${view === 'discovery' ? html`<${DiscoveryView} data=${data} api=${api} notify=${notify} reload=${reload} />` : null}
      ${view === 'insights' ? html`<${InsightsView} data=${data} />` : null}
      ${view === 'settings' ? html`<${SettingsView} data=${data} api=${api} notify=${notify} reload=${reload} />` : null}
    </main>
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
