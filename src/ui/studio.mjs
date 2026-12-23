import { html, useState } from './vendor/preact-htm.mjs';

const PROVENANCE_LABEL = {
  verified: ['Verified', 'verified'],
  edited: ['Edited by you', 'edited'],
  'ai-copilot': ['AI copilot', 'info'],
  'needs-check': ['Needs check', 'needs-check'],
};

/**
 * In-App Live-Page Resume & Cover Letter Studio:
 * - Google Docs / Word-like direct inline editing on the exact Letter/A4 page canvas
 * - Instant zero-AI structural controls (reorder sections/roles/bullets, toggle master facts)
 * - Live Page 1 of 1 / Overflow meter + one-click Fit to 1 page
 * - Targeted AI copilot per bullet/paragraph (Tighten, Tailor, Humanize)
 * - Honest provenance badges (Verified / Edited by you / Needs check)
 * - Instant PDF rebuild + dual-hash approval
 */
export function StudioView({ data, selectedJobId, onSelectJob, api, notify, reload }) {
  const [docTab, setDocTab] = useState('resume'); // 'resume' | 'cover'
  const [busy, setBusy] = useState(false);

  const jobs = data.state.jobs || [];
  const job = jobs.find(j => j.id === selectedJobId) || jobs.find(j => j.document) || jobs[0];

  if (!job) {
    return html`<div class="card"><h2>Document Studio</h2><p class="muted">Add a job in the Jobs tab and prepare it to open the live-page editor.</p></div>`;
  }

  const doc = job.document;
  const profile = data.state.profile || {};
  const est = job.pageEstimate || { estimatedPages: 1, targetPages: 1, fits: true, overflowLines: 0, usedPercent: 0 };

  async function runOp(payload, msg = null) {
    setBusy(true);
    try {
      await api('/api/studio/edit', { method: 'POST', body: { jobId: job.id, ...payload } });
      if (msg) notify(msg);
      await reload();
    } catch (e) { notify(e.message, true); }
    finally { setBusy(false); }
  }

  async function runCopilot(targetType, targetId, action) {
    setBusy(true);
    try {
      const res = await api('/api/studio/copilot', { method: 'POST', body: { jobId: job.id, targetType, targetId, action } });
      notify(res.note || `Applied ${action}.`);
      await reload();
    } catch (e) { notify(e.message, true); }
    finally { setBusy(false); }
  }

  async function runPrepare() {
    setBusy(true);
    try {
      await api('/api/jobs/prepare', { method: 'POST', body: { jobId: job.id } });
      notify('Drafted tailored resume & cover letter.');
      await reload();
    } catch (e) { notify(e.message, true); }
    finally { setBusy(false); }
  }

  async function runApprove() {
    setBusy(true);
    try {
      await api('/api/jobs/approve', { method: 'POST', body: { jobId: job.id } });
      notify('PDFs rebuilt, dual-hash verified, and approved for extension autofill.');
      await reload();
    } catch (e) { notify(e.message, true); }
    finally { setBusy(false); }
  }

  const usedFactIds = new Set(
    (doc?.resume?.sections || []).flatMap(s =>
      (s.items || []).filter(i => i.included !== false).flatMap(i =>
        (i.bullets || []).filter(b => b.included !== false && b.factId).map(b => b.factId)
      )
    )
  );

  return html`<div>
    <div class="header-row">
      <div class="row">
        <h1>Document Studio</h1>
        <select style="width:auto;min-width:240px" value=${job.id} onChange=${e => onSelectJob(e.target.value)}>
          ${jobs.map(j => html`<option value=${j.id}>${j.company} — ${j.title}</option>`)}
        </select>
      </div>
      <div class="row">
        ${doc ? html`<span class=${'page-meter ' + (est.fits ? 'fits' : 'overflow')}>
          ${est.fits ? `Page ${est.estimatedPages} of ${est.targetPages} (${est.usedPercent}%)` : `Overflow: ${est.estimatedPages} pages (+${est.overflowLines} lines)`}
        </span>` : null}
        ${doc && !est.fits ? html`<button class="btn primary small" disabled=${busy} onClick=${() => runOp({ op: 'fit-to-page', targetPages: est.targetPages }, 'Adjusted layout to fit target page count.')}>Fit to ${est.targetPages} page</button>` : null}
        <button class="btn small" disabled=${busy} onClick=${runPrepare}>${doc ? 'Re-tailor with AI' : 'Prepare Draft'}</button>
        ${doc ? html`<button class="btn primary" disabled=${busy} onClick=${runApprove}>${job.approvalValid ? 'Approved ✓' : 'Rebuild PDF & Approve'}</button>` : null}
      </div>
    </div>

    ${job.contactStale ? html`<div class="card" style="border-color:#f59e0b;background:var(--warn-soft)">
      <strong>Contact details changed:</strong> Your profile email, phone, or name changed after the last PDF render. Click <strong>Rebuild PDF & Approve</strong> so the PDF matches your live profile.
    </div>` : null}

    ${!doc ? html`<div class="card">
      <p>No document drafted yet for <strong>${job.company} — ${job.title}</strong>.</p>
      <button class="btn primary" disabled=${busy} onClick=${runPrepare}>Generate Tailored Draft</button>
    </div>` : html`
      <div class="studio-toolbar">
        <div class="row">
          <button class=${'btn small ' + (docTab === 'resume' ? 'primary' : '')} onClick=${() => setDocTab('resume')}>Resume</button>
          <button class=${'btn small ' + (docTab === 'cover' ? 'primary' : '')} onClick=${() => setDocTab('cover')}>Cover Letter</button>
          <button class="btn small" disabled=${busy || !(doc.history?.undo?.length)} onClick=${() => runOp({ op: 'undo' })}>Undo</button>
          <button class="btn small" disabled=${busy || !(doc.history?.redo?.length)} onClick=${() => runOp({ op: 'redo' })}>Redo</button>
        </div>
        <div class="row">
          <a class="btn small" style="text-decoration:none" href=${`/api/studio/download-pdf?jobId=${encodeURIComponent(job.id)}&kind=resume`} target="_blank">Download Resume PDF</a>
          <a class="btn small" style="text-decoration:none" href=${`/api/studio/download-pdf?jobId=${encodeURIComponent(job.id)}&kind=cover`} target="_blank">Download Letter PDF</a>
        </div>
      </div>

      <div class="studio-layout">
        <!-- Left Rail: Master Facts Toggle Drawer -->
        <aside class="card stack">
          <h3 style="margin:0;font-size:14px">Master Facts Library</h3>
          <p class="muted" style="margin:0">Toggle any fact onto or off this resume instantly — no AI wait.</p>
          ${(data.state.facts || []).map(f => {
            const on = usedFactIds.has(f.id);
            return html`<div class=${'fact-drawer-item ' + (on ? 'active' : '')}>
              <div class="row" style="justify-content:space-between;margin-bottom:4px">
                <strong>${f.section}${f.heading?.org ? ` · ${f.heading.org}` : ''}</strong>
                <button class="btn small" disabled=${busy} onClick=${() => runOp({ op: 'toggle-master-fact', factId: f.id, included: !on })}>${on ? 'Remove' : 'Add'}</button>
              </div>
              <div>${f.text}</div>
            </div>`;
          })}
        </aside>

        <!-- Center Stage: Live Exact-Page Editable Document Canvas -->
        <div class="paper-stage">
          <div class=${'paper-sheet ' + (doc.format.font.family === 'serif' ? 'serif' : '')} style=${`font-size:${doc.format.font.size}pt;line-height:${doc.format.font.lineHeight}`}>
            <div class="paper-name" style=${`font-size:${doc.format.nameSize}pt`}>${profile.name || 'Your Name'}</div>
            <div class="paper-contact">${[profile.email, profile.phone, profile.location, profile.links].filter(Boolean).join(' · ') || 'Add contact info in Profile'}</div>

            ${docTab === 'resume' ? html`
              <div style="margin-bottom:10px">
                <div class="bullet-editable" contentEditable="true" suppressContentEditableWarning onBlur=${e => {
                  const next = e.currentTarget.textContent.trim();
                  if (next !== doc.resume.summary) runOp({ op: 'edit-summary', text: next });
                }}>${doc.resume.summary || 'Click to add a tailored summary…'}</div>
              </div>

              ${(doc.resume.sections || []).map((sec, sIdx) => html`<div class="paper-section">
                <div class="paper-section-head">
                  <span class="paper-section-title">${sec.name}</span>
                  <div class="row">
                    <button class="btn small" disabled=${busy || sIdx === 0} onClick=${() => runOp({ op: 'reorder-sections', fromIndex: sIdx, toIndex: sIdx - 1 })}>↑</button>
                    <button class="btn small" disabled=${busy || sIdx === doc.resume.sections.length - 1} onClick=${() => runOp({ op: 'reorder-sections', fromIndex: sIdx, toIndex: sIdx + 1 })}>↓</button>
                  </div>
                </div>
                ${(sec.items || []).map((item, iIdx) => html`<div class="paper-item" style=${item.included === false ? 'opacity:0.45' : ''}>
                  ${item.heading ? html`<div class="paper-item-head">
                    <div>
                      <span class="paper-org">${item.heading.org || item.heading.title}</span>
                      ${item.heading.org && item.heading.title ? html` — <span class="paper-role">${item.heading.title}</span>` : null}
                    </div>
                    <div class="row">
                      <span class="muted">${item.heading.dates || item.heading.location}</span>
                      <button class="btn small" disabled=${busy} onClick=${() => runOp({ op: 'toggle-item', itemId: item.id, included: item.included === false })}>${item.included === false ? 'Show' : 'Hide'}</button>
                      <button class="btn small" disabled=${busy || iIdx === 0} onClick=${() => runOp({ op: 'reorder-items', sectionId: sec.id, fromIndex: iIdx, toIndex: iIdx - 1 })}>↑</button>
                      <button class="btn small" disabled=${busy || iIdx === sec.items.length - 1} onClick=${() => runOp({ op: 'reorder-items', sectionId: sec.id, fromIndex: iIdx, toIndex: iIdx + 1 })}>↓</button>
                    </div>
                  </div>` : null}
                  ${(item.bullets || []).map((b, bIdx) => {
                    const [pLabel, pCls] = PROVENANCE_LABEL[b.provenance] || ['Verified', 'verified'];
                    return html`<div class="bullet-row" style=${b.included === false ? 'opacity:0.4' : ''}>
                      <span>${doc.format.bullet === 'none' ? '' : doc.format.bullet}</span>
                      <div class="bullet-editable" contentEditable="true" suppressContentEditableWarning onBlur=${e => {
                        const next = e.currentTarget.textContent.trim();
                        if (next && next !== b.text) runOp({ op: 'edit-bullet', bulletId: b.id, text: next });
                      }}>${b.text}</div>
                      <span class=${'badge ' + pCls} title=${b.calibration?.reason || ''}>${pLabel}</span>
                      <div class="bullet-actions">
                        <button class="btn small" title="Tighten with AI" disabled=${busy} onClick=${() => runCopilot('bullet', b.id, 'tighten')}>Tighten</button>
                        <button class="btn small" title="Tailor to JD" disabled=${busy} onClick=${() => runCopilot('bullet', b.id, 'tailor')}>Tailor</button>
                        <button class="btn small" disabled=${busy || bIdx === 0} onClick=${() => runOp({ op: 'reorder-bullets', itemId: item.id, fromIndex: bIdx, toIndex: bIdx - 1 })}>↑</button>
                        <button class="btn small" disabled=${busy} onClick=${() => runOp({ op: 'remove-bullet', bulletId: b.id })}>×</button>
                      </div>
                    </div>`;
                  })}
                  <button class="btn small" style="margin-top:4px" disabled=${busy} onClick=${() => runOp({ op: 'add-bullet', itemId: item.id, text: 'Describe a concrete result…' })}>+ Bullet</button>
                </div>`)}
              </div>`)}
            ` : html`
              <div class="stack" style="margin-top:12px">
                <div class="bullet-editable" contentEditable="true" suppressContentEditableWarning onBlur=${e => runOp({ op: 'update-cover-frame', greeting: e.currentTarget.textContent.trim() })}>${doc.coverLetter.greeting}</div>
                ${(doc.coverLetter.paragraphs || []).map(p => {
                  const [pLabel, pCls] = PROVENANCE_LABEL[p.provenance] || ['Verified', 'verified'];
                  return html`<div class="bullet-row">
                    <div class="bullet-editable" contentEditable="true" suppressContentEditableWarning onBlur=${e => {
                      const next = e.currentTarget.textContent.trim();
                      if (next && next !== p.text) runOp({ op: 'edit-paragraph', paraId: p.id, text: next });
                    }}>${p.text}</div>
                    <span class=${'badge ' + pCls} title=${p.calibration?.reason || ''}>${pLabel}</span>
                    <div class="bullet-actions">
                      <button class="btn small" disabled=${busy} onClick=${() => runCopilot('paragraph', p.id, 'humanize')}>Humanize</button>
                      <button class="btn small" disabled=${busy} onClick=${() => runCopilot('paragraph', p.id, 'tighten')}>Tighten</button>
                    </div>
                  </div>`;
                })}
                <div style="margin-top:10px">
                  <div>${doc.coverLetter.closing}</div>
                  <strong>${doc.coverLetter.signature || profile.name}</strong>
                </div>
              </div>
            `}
          </div>
        </div>

        <!-- Right Rail: Layout Controls, ATS Check & Truth Summary -->
        <aside class="stack">
          <div class="card stack">
            <h3 style="margin:0;font-size:14px">Page & Typography</h3>
            <div>
              <label>Target Pages</label>
              <select value=${doc.format.targetPages} onChange=${e => runOp({ op: 'update-format', patch: { targetPages: Number(e.target.value) } })}>
                <option value="1">1 Page (Standard)</option>
                <option value="2">2 Pages (10+ yrs)</option>
              </select>
            </div>
            <div>
              <label>Font Style</label>
              <select value=${doc.format.font.family} onChange=${e => runOp({ op: 'update-format', patch: { font: { family: e.target.value } } })}>
                <option value="sans">Sans-serif (Inter)</option>
                <option value="serif">Serif (Georgia)</option>
              </select>
            </div>
            <div>
              <label>Font Size: ${doc.format.font.size}pt</label>
              <input type="range" min="8.5" max="11.5" step="0.5" value=${doc.format.font.size} onChange=${e => runOp({ op: 'update-format', patch: { font: { size: Number(e.target.value) } } })} />
            </div>
            <div>
              <label>Line Height: ${doc.format.font.lineHeight}</label>
              <input type="range" min="1.12" max="1.45" step="0.02" value=${doc.format.font.lineHeight} onChange=${e => runOp({ op: 'update-format', patch: { font: { lineHeight: Number(e.target.value) } } })} />
            </div>
            <div>
              <label>Top/Bottom Margin: ${doc.format.margins.top}in</label>
              <input type="range" min="0.35" max="0.9" step="0.05" value=${doc.format.margins.top} onChange=${e => runOp({ op: 'update-format', patch: { margins: { top: Number(e.target.value), bottom: Number(e.target.value) } } })} />
            </div>
            <button class="btn small" disabled=${busy} onClick=${() => runOp({ op: 'fit-to-page', targetPages: doc.format.targetPages }, 'Optimized layout for page budget.')}>Auto-Fit to ${doc.format.targetPages} Page</button>
          </div>

          <div class="card stack">
            <h3 style="margin:0;font-size:14px">ATS & Integrity Checks</h3>
            ${(job.ats?.checks || []).map(c => html`<div class="row" style="justify-content:space-between">
              <span>${c.label}</span>
              <span class=${'badge ' + (c.status === 'pass' ? 'pass' : c.status === 'warn' ? 'warn' : 'danger')}>${c.status}</span>
            </div>`)}
            ${job.approval ? html`<div class="muted">
              <div>Resume SHA-256: <code>${job.approval.pdfHash.slice(0, 12)}…</code></div>
              <div>Letter SHA-256: <code>${job.approval.coverPdfHash.slice(0, 12)}…</code></div>
            </div>` : html`<div class="muted">Not yet approved for extension upload.</div>`}
          </div>
        </aside>
      </div>
    `}
  </div>`;
}
