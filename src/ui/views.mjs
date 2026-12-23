import { html, useState } from './vendor/preact-htm.mjs';

export function JobsView({ data, onOpenStudio, api, notify, reload }) {
  const [company, setCompany] = useState('');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [overrideMap, setOverrideMap] = useState({});
  const [busyId, setBusyId] = useState(null);

  async function addJob(e) {
    e.preventDefault();
    try {
      await api('/api/jobs', { method: 'POST', body: { company, title, url, description } });
      setCompany(''); setTitle(''); setUrl(''); setDescription('');
      notify('Job saved.');
      await reload();
    } catch (err) { notify(err.message, true); }
  }

  async function act(jobId, endpoint, body, msg) {
    setBusyId(jobId);
    try {
      await api(endpoint, { method: 'POST', body: { jobId, ...body } });
      if (msg) notify(msg);
      await reload();
    } catch (err) { notify(err.message, true); }
    finally { setBusyId(null); }
  }

  const jobs = data.state.jobs || [];

  return html`<div>
    <div class="header-row"><h1>Jobs & Fit Requirements</h1></div>

    <form class="card stack" onSubmit=${addJob}>
      <h3 style="margin:0">Add a Job Posting</h3>
      <div class="grid-3">
        <div><label>Company</label><input value=${company} onInput=${e => setCompany(e.target.value)} placeholder="Acme Aerospace" required /></div>
        <div><label>Role Title</label><input value=${title} onInput=${e => setTitle(e.target.value)} placeholder="Mechanical Engineer" required /></div>
        <div><label>Application URL</label><input value=${url} onInput=${e => setUrl(e.target.value)} placeholder="https://boards.greenhouse.io/..." /></div>
      </div>
      <div><label>Job Description</label><textarea value=${description} onInput=${e => setDescription(e.target.value)} placeholder="Paste the full job description…" /></div>
      <div><button class="btn primary" type="submit">Save Job</button></div>
    </form>

    ${jobs.map(job => {
      const ev = job.evaluation;
      const pol = job.selectionPolicy || {};
      return html`<div class="card stack">
        <div class="row" style="justify-content:space-between">
          <div>
            <strong style="font-size:16px">${job.company} — ${job.title}</strong>
            <div class="muted">${job.location || 'Location not listed'} · Status: <strong>${job.status}</strong>${job.newEvidenceAvailable ? ' · New matching facts available' : ''}</div>
          </div>
          <div class="row">
            ${ev ? html`<span class=${'badge ' + (ev.recommendation === 'Apply' ? 'apply' : ev.hardBlockers?.length ? 'blocker' : 'warn')}>${ev.score}/5 · ${ev.recommendation}</span>` : null}
            <button class="btn small" disabled=${busyId === job.id} onClick=${() => act(job.id, '/api/jobs/evaluate', {}, 'Evaluated requirements.')}>${ev ? 'Re-evaluate' : 'Evaluate Fit'}</button>
            <button class="btn primary small" disabled=${busyId === job.id || !pol.allowed} onClick=${async () => {
              if (!job.document) await act(job.id, '/api/jobs/prepare', {}, 'Prepared tailored packet.');
              onOpenStudio(job.id);
            }}>${job.document ? 'Open in Studio' : 'Prepare in Studio'}</button>
            ${!job.submittedAt ? html`<button class="btn small" onClick=${() => act(job.id, '/api/jobs/submit', {}, 'Recorded submission snapshot.')}>Mark Submitted</button>`
              : html`<button class="btn small" onClick=${() => act(job.id, '/api/jobs/unsubmit', {}, 'Reverted submission cleanly.')}>Undo Submitted</button>`}
          </div>
        </div>

        ${ev?.hardBlockers?.length ? html`<div style="padding:8px 10px;border-radius:7px;background:var(--danger-soft);color:var(--danger);font-size:13px">
          <strong>Hard Blocker(s):</strong> ${ev.hardBlockers.join(' · ')}
        </div>` : null}

        ${pol.needsOverride ? html`<div class="row">
          <input style="max-width:420px" placeholder="Override reason to proceed anyway…" value=${overrideMap[job.id] || ''} onInput=${e => setOverrideMap({ ...overrideMap, [job.id]: e.target.value })} />
          <button class="btn small" onClick=${() => act(job.id, '/api/jobs/override', { reason: overrideMap[job.id] || '' }, 'Saved override reason.')}>Save Override</button>
        </div>` : null}

        ${ev?.requirements?.length ? html`<div class="stack" style="gap:4px">
          ${ev.requirements.map(r => html`<div class="row" style="font-size:12px">
            <span class=${'badge ' + (r.status === 'met' ? 'pass' : r.status === 'partial' ? 'warn' : 'danger')}>${r.status}</span>
            <span class="badge info">${r.priority}</span>
            <span>${r.text}</span>
          </div>`)}
        </div>` : null}

        ${job.capturedFormFields?.length ? html`<div class="row">
          <span class="muted">Captured ${job.capturedFormFields.length} real form field(s) from extension.</span>
          <button class="btn small" onClick=${() => act(job.id, '/api/jobs/draft-form-answers', {}, 'Drafted form answers for review.')}>Draft Form Answers</button>
        </div>` : null}

        ${job.submittedAt ? html`<div class="row">
          <span class="muted">Outcome:</span>
          ${['responded', 'interview', 'offer', 'rejected'].map(o => html`<button class="btn small" onClick=${() => act(job.id, '/api/jobs/outcome', { outcome: o }, `Updated outcome to ${o}.`)}>${o}</button>`)}
        </div>` : null}
      </div>`;
    })}
  </div>`;
}

export function ProfileView({ data, api, notify, reload }) {
  const p = data.state.profile || {};
  const [form, setForm] = useState({ ...p });
  const [resumeText, setResumeText] = useState('');
  const [factText, setFactText] = useState('');
  const [factSection, setFactSection] = useState('Experience');

  async function saveProfile(e) {
    e.preventDefault();
    try {
      await api('/api/profile', { method: 'POST', body: { profile: form } });
      notify('Profile saved. Contact updates refresh PDFs without re-evaluating jobs.');
      await reload();
    } catch (err) { notify(err.message, true); }
  }

  async function importResume(e) {
    e.preventDefault();
    try {
      const res = await api('/api/sources/import', { method: 'POST', body: { label: 'Master Resume', kind: 'resume', text: resumeText } });
      setResumeText('');
      notify(`Extracted ${res.addedFacts.length} structured facts.`);
      await reload();
    } catch (err) { notify(err.message, true); }
  }

  async function addFact(e) {
    e.preventDefault();
    try {
      await api('/api/facts', { method: 'POST', body: { section: factSection, text: factText } });
      setFactText('');
      notify('Fact added (existing unrelated packets stay valid).');
      await reload();
    } catch (err) { notify(err.message, true); }
  }

  return html`<div class="stack">
    <div class="header-row"><h1>Profile & Structured Career Facts</h1></div>
    <form class="card stack" onSubmit=${saveProfile}>
      <h3 style="margin:0">Contact & Preferences</h3>
      <div class="grid-3">
        <div><label>Full Name</label><input value=${form.name || ''} onInput=${e => setForm({ ...form, name: e.target.value })} /></div>
        <div><label>Email (never sent to AI)</label><input value=${form.email || ''} onInput=${e => setForm({ ...form, email: e.target.value })} /></div>
        <div><label>Phone (never sent to AI)</label><input value=${form.phone || ''} onInput=${e => setForm({ ...form, phone: e.target.value })} /></div>
        <div><label>Location</label><input value=${form.location || ''} onInput=${e => setForm({ ...form, location: e.target.value })} /></div>
        <div><label>Links (GitHub / LinkedIn)</label><input value=${form.links || ''} onInput=${e => setForm({ ...form, links: e.target.value })} /></div>
        <div><label>Years of Experience</label><input type="number" value=${form.yearsExperience || 0} onInput=${e => setForm({ ...form, yearsExperience: Number(e.target.value) })} /></div>
      </div>
      <div><button class="btn primary" type="submit">Save Profile</button></div>
    </form>

    <div class="grid-2">
      <form class="card stack" onSubmit=${importResume}>
        <h3 style="margin:0">Import Resume Text into Structured Facts</h3>
        <textarea value=${resumeText} onInput=${e => setResumeText(e.target.value)} placeholder="Paste your resume text here to parse into stable-ID verifiable facts…" />
        <button class="btn primary" type="submit">Parse & Import Facts</button>
      </form>
      <form class="card stack" onSubmit=${addFact}>
        <h3 style="margin:0">Add a Single Fact / Story</h3>
        <select value=${factSection} onChange=${e => setFactSection(e.target.value)}>
          <option>Experience</option><option>Projects</option><option>Education</option><option>Skills</option><option>Certifications</option>
        </select>
        <textarea value=${factText} onInput=${e => setFactText(e.target.value)} placeholder="Concrete accomplishment with real numbers…" />
        <button class="btn" type="submit">Add Fact</button>
      </form>
    </div>

    <div class="card stack">
      <h3 style="margin:0">Sources & Privacy Exclusions (${(data.state.sources || []).length})</h3>
      ${(data.state.sources || []).map(s => html`<div class="row" style="justify-content:space-between">
        <div><strong>${s.label}</strong> <span class="muted">(${s.kind})</span></div>
        <button class="btn small" onClick=${async () => {
          await api('/api/sources/exclude', { method: 'POST', body: { sourceId: s.id, excluded: !s.excluded } });
          notify(s.excluded ? 'Source included in AI context.' : 'Source excluded by privacy firewall.');
          await reload();
        }}>${s.excluded ? 'Excluded from AI (Restore)' : 'Exclude from AI'}</button>
      </div>`)}
    </div>
  </div>`;
}

export function DiscoveryView({ data, api, notify, reload }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [titleFilter, setTitleFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [lastScan, setLastScan] = useState(null);

  async function addBoard(e) {
    e.preventDefault();
    try {
      await api('/api/discovery/boards', { method: 'POST', body: { name, url } });
      setName(''); setUrl('');
      notify('Board saved.');
      await reload();
    } catch (err) { notify(err.message, true); }
  }

  async function scan(boardId) {
    try {
      const res = await api('/api/discovery/scan', { method: 'POST', body: { boardId, titleFilter, locationFilter } });
      setLastScan(res);
      notify(`Found ${res.scan.matchedCount} matching roles (${res.addedCount} new).`);
      await reload();
    } catch (err) { notify(err.message, true); }
  }

  return html`<div class="stack">
    <div class="header-row"><h1>Job Discovery</h1></div>
    <form class="card stack" onSubmit=${addBoard}>
      <h3 style="margin:0">Follow Company Board</h3>
      <div class="grid-2">
        <div><label>Company Name</label><input value=${name} onInput=${e => setName(e.target.value)} placeholder="Anduril" required /></div>
        <div><label>Board URL (Greenhouse, Lever, Ashby, Workday…)</label><input value=${url} onInput=${e => setUrl(e.target.value)} placeholder="https://boards.greenhouse.io/..." required /></div>
      </div>
      <div><button class="btn primary" type="submit">Add Board</button></div>
    </form>

    <div class="card stack">
      <div class="grid-2">
        <div><label>Title Keywords (exact word boundaries)</label><input value=${titleFilter} onInput=${e => setTitleFilter(e.target.value)} placeholder="mechanical, intern" /></div>
        <div><label>Locations (comma-separated OR)</label><input value=${locationFilter} onInput=${e => setLocationFilter(e.target.value)} placeholder="Boston, remote" /></div>
      </div>
      ${(data.state.boardSources || []).map(b => html`<div class="row" style="justify-content:space-between">
        <div><strong>${b.name}</strong> <span class="muted">${b.url}</span></div>
        <button class="btn small primary" onClick=${() => scan(b.id)}>Scan Now</button>
      </div>`)}
      ${lastScan ? html`<div class="muted">Retrieved ${lastScan.scan.totalRetrieved}, matched ${lastScan.scan.matchedCount}${lastScan.scan.truncated ? ' (display capped — lifecycle removals paused)' : ''}.</div>` : null}
    </div>
  </div>`;
}

export function InsightsView({ data }) {
  const ins = data.insights || {};
  return html`<div class="stack">
    <div class="header-row"><h1>Honest Outcome Insights</h1></div>
    <div class="grid-3">
      <div class="card"><div class="muted">Total Submitted</div><div class="stat-value">${ins.totalSubmitted || 0}</div><div class="muted">Excludes reverted submissions</div></div>
      <div class="card"><div class="muted">Silence-Adjusted Interview Rate</div><div class="stat-value">${ins.interviewRatePct || 0}%</div><div class="muted">Includes ${ins.silent || 0} silent past ${ins.silenceWindowDays || 21}d (observed-only: ${ins.observedOnlyInterviewRatePct || 0}%)</div></div>
      <div class="card"><div class="muted">Response Rate</div><div class="stat-value">${ins.responseRatePct || 0}%</div><div class="muted">${ins.responded || 0} responded · ${ins.waiting || 0} still waiting</div></div>
    </div>
    <div class="card stack">
      <h3 style="margin:0">By Fit Score Band</h3>
      ${(ins.byScoreBand || []).map(b => html`<div class="row" style="justify-content:space-between">
        <strong>${b.label}</strong>
        <span>${b.interviews} interviews / ${b.applied} applied (${b.interviewRatePct}%)</span>
      </div>`)}
    </div>
  </div>`;
}

export function SettingsView({ data, api, notify, reload }) {
  const [keys, setKeys] = useState({});

  async function saveKey(provider) {
    try {
      await api('/api/ai/api-key', { method: 'POST', body: { provider, apiKey: keys[provider] || '' } });
      setKeys({ ...keys, [provider]: '' });
      notify(`Saved key securely in ${data.keychainBackend}.`);
      await reload();
    } catch (err) { notify(err.message, true); }
  }

  async function startChatgpt() {
    try {
      const res = await api('/api/ai/chatgpt/start', { method: 'POST', body: {} });
      if (window.plainhandDesktop?.openExternal) window.plainhandDesktop.openExternal(res.authorizeUrl);
      else window.open(res.authorizeUrl, '_blank');
      notify('Complete ChatGPT sign-in in your browser.');
    } catch (err) { notify(err.message, true); }
  }

  return html`<div class="stack">
    <div class="header-row"><h1>Connections & Browser Extension</h1></div>

    <div class="card stack">
      <h3 style="margin:0">AI Connections (Zero-CLI First)</h3>
      <div class="muted">Secrets backend: <strong>${data.keychainBackend}</strong> · PDF Engine: <strong>${data.nativePdf ? 'Native Electron printToPDF' : 'Headless Fallback'}</strong></div>

      ${(data.providers || []).map(p => html`<div class="card" style="margin:0;background:var(--surface-2)">
        <div class="row" style="justify-content:space-between">
          <div>
            <strong>${p.name}</strong> ${p.active ? html`<span class="badge verified">Active</span>` : null}
            <div class="muted">${p.description} · ${p.detail}</div>
          </div>
          <div class="row">
            ${p.id === 'chatgpt' ? html`<button class="btn primary small" onClick=${startChatgpt}>Sign in with ChatGPT</button>` : null}
            ${p.configured && !p.active ? html`<button class="btn small" onClick=${async () => {
              await api('/api/ai/provider', { method: 'POST', body: { provider: p.id } });
              notify(`Switched active AI to ${p.name}.`);
              await reload();
            }}>Use</button>` : null}
          </div>
        </div>
        ${p.mode === 'api-key' ? html`<div class="row" style="margin-top:8px">
          <input type="password" style="max-width:360px" placeholder="Paste API key (stored in OS Keychain)…" value=${keys[p.id] || ''} onInput=${e => setKeys({ ...keys, [p.id]: e.target.value })} />
          <button class="btn small primary" onClick=${() => saveKey(p.id)}>Save Key</button>
        </div>` : null}
      </div>`)}
    </div>

    <div class="card stack">
      <h3 style="margin:0">Chrome / Edge Extension Pairing</h3>
      ${(data.extension?.pending || []).map(req => html`<div class="row" style="justify-content:space-between;background:var(--warn-soft);padding:10px;border-radius:7px">
        <span>Browser extension requesting local access (${req.origin || 'local'})</span>
        <div class="row">
          <button class="btn primary small" onClick=${async () => { await api('/api/extension-pairing/approve', { method: 'POST', body: { requestId: req.requestId } }); notify('Browser connected.'); await reload(); }}>Approve</button>
          <button class="btn small" onClick=${async () => { await api('/api/extension-pairing/deny', { method: 'POST', body: { requestId: req.requestId } }); await reload(); }}>Deny</button>
        </div>
      </div>`)}
      ${(data.extension?.clients || []).map(c => html`<div class="row" style="justify-content:space-between">
        <div><strong>${c.label}</strong> <span class="muted">${c.origin || ''}</span></div>
        <button class="btn danger small" onClick=${async () => { await api('/api/extension-pairing/revoke', { method: 'POST', body: { clientId: c.id } }); notify('Disconnected browser.'); await reload(); }}>Revoke</button>
      </div>`)}
      ${!(data.extension?.clients?.length) ? html`<div class="muted">No browsers connected yet. Open the Plainhand Chrome/Edge extension and click Connect.</div>` : null}
    </div>
  </div>`;
}
