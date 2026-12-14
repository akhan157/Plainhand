import { CopyRequest } from './onboarding.mjs';
// The job context panel: fit and evaluation, the packet document, form
// assistance and the application record. Safety rules kept exactly:
// approval UI only for a fresh packet with no open questions; Applied only
// through the explicit confirmation dialog; browser actions only after approval.
import { html, useEffect, useState, store, update, api, refresh, toast, token, setJobTab, navigate, closePanel, openDialog, closeDialog, runningTask, queueTask, aiConnected, recordStuckStep, Icon, ago, Day, safeLink, useDraft, SUBMITTED, STATUSES, ACTIVE, queues, openJob } from './core.mjs';
import { ActionButton, Button, IconButton, LinkButton, Notice, Empty, Field, Tabs, Disclosure, Pill, Score, StagePill, Dialog, clipWords } from './components.mjs';
import { TaskCard, TaskFailureNotice } from './conversation.mjs';
import { FollowUps } from './followups.mjs';
import { InterviewPrep } from './interview-prep.mjs';
import { RequestBox } from './profile.mjs';
import { AppFill, nativeBrowser } from './native-fill.mjs';
import { contextSave } from './job-context.mjs';
import { displayResume } from './resume-layout.mjs';
import { FlaggedIssues, OverrideControl, OverrideBadge } from './fact-check.mjs';
import { readableFieldLabel } from './field-label.mjs';

const artifactHref = file => `/api/artifact?path=${encodeURIComponent(file)}&token=${encodeURIComponent(token)}`;
const artifactLabel = file => file.endsWith('.md') ? 'Answers' : file.includes('cover-letter') ? 'Cover letter PDF' : 'Resume PDF';

// The reason for pursuing a below-4/5 role is its own field. Scroll to it and put the
// cursor there; the id is the one Field gives it (form id, then field name).
export function focusReason(job) {
  const field = document.getElementById(`ctx-${job.id}-overrideReason`);
  if (!field) return false;
  field.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  field.focus?.({ preventScroll: true });
  return true;
}

export function JobPanel({ job, tab, headingRef }) {
  const task = store.state.tasks.find(t => t.jobId === job.id && ACTIVE.includes(t.status));
  const submitted = SUBMITTED.includes(job.status) || !!job.submittedAt;
  const steps = [
    ['Saved', true], ['Evaluated', !!job.evaluation], ['Selected', !!job.selected],
    ['Packet', !!job.packet && !job.stale], ['Approved', !!job.approvedHash && !job.stale], ['Submitted', submitted],
  ];
  const current = submitted ? -1 : steps.findIndex(s => !s[1]);
  const tabs = [['fit', 'Fit'], ['packet', 'Packet'], ['apply', 'Apply'], ['record', 'Record']];
  return html`<div class="job-panel">
    <header class="panel-head">
      <div class="panel-head-top"><span class="eyebrow">${job.company}</span><div class="panel-head-tools"><${StagePill} job=${job} /><${IconButton} icon="close" label="Close panel" onClick=${closePanel} /></div></div>
      <h2 class="panel-title" tabindex="-1" ref=${headingRef}>${job.title}</h2>
      <div class="panel-meta">${job.location ? html`<span><${Icon} name="pin" />${job.location}</span>` : null}<a href=${safeLink(job.url)} target="_blank" rel="noreferrer">Original posting<${Icon} name="external" /></a>${job.evaluation ? html`<${Score} value=${job.evaluation.score} />` : null}</div>
      <ol class="stepper" aria-label="Application progress">${steps.map(([label, done], i) => html`<li class=${done ? 'done' : i === current ? 'current' : ''} aria-current=${i === current ? 'step' : undefined}><span class="step-dot" aria-hidden="true">${done ? html`<${Icon} name="check" />` : null}</span><span class="step-label">${label}</span></li>`)}</ol>
      <p class="stepper-caption">${submitted ? 'Submitted · confirmed by you' : `Step ${current + 1} of ${steps.length} · next: ${steps[current][0]}`}</p>
      <${TaskFailureNotice} kinds=${['evaluate', 'prepare', 'revise']} jobId=${job.id} />
      ${task ? html`<${TaskCard} task=${task} compact onCancel=${async () => { await api('tasks/cancel', { id: task.id }); toast('Cancellation requested. Saved work is preserved.'); refresh(); }} />` : null}
      <${Tabs} label="Role sections" idPrefix="job-tab" value=${tab} onChange=${setJobTab} tabs=${tabs} />
    </header>
    <div class="panel-body" role="tabpanel" id="job-tab-panel" aria-labelledby=${'job-tab-' + tab}>
      ${tab === 'packet' ? html`<${PacketTab} job=${job} />` : tab === 'apply' ? html`<${ApplyTab} job=${job} />` : tab === 'record' ? html`<${RecordTab} job=${job} />` : html`<${FitTab} job=${job} />`}
    </div>
  </div>`;
}

function Evidence({ text, evidence = [] }) {
  return html`<div class="evidence"><p>${text}</p>${evidence.length ? html`<details><summary><${Icon} name="quote" />Supporting evidence · ${evidence.length} ${evidence.length === 1 ? 'source' : 'sources'}</summary>${evidence.map((e, i) => html`<blockquote key=${i}><cite>${e.sourceId}</cite>${e.quote}</blockquote>`)}</details>` : null}</div>`;
}

// Deterministic posting check (plainhand/posting-integrity.mjs): what was hidden in the posting
// or addressed to AI tools, and what Plainhand kept from the AI because of it.
function PostingCheck({ integrity }) {
  const warnings = (integrity.findings || []).filter(f => f.severity === 'warn');
  if (!warnings.length) return html`<p class="muted-text">Posting check: ${integrity.summary}</p>`;
  return html`<${Notice} tone="warn" title="Posting check: something is hidden or aimed at AI tools">
    <p>${integrity.summary} Read the original posting before you rely on it. Plainhand keeps these parts from the AI and follows no links from a posting.</p>
    ${warnings.map((f, i) => html`<details key=${i}><summary>${f.detail}</summary>${(f.excerpts || []).map((text, j) => html`<blockquote key=${j}>${text}</blockquote>`)}</details>`)}
  </${Notice}>`;
}

function Section({ title, children, actions, id }) {
  return html`<section class="panel-section" aria-labelledby=${id}><div class="section-head"><h3 id=${id}>${title}</h3>${actions || null}</div>${children}</section>`;
}

// ---------------------------------------------------------------------------
function needsPreferences() {
  const { profile, cloud } = store.state;
  return !cloud && (!profile.roles || !profile.location);
}

function ProfileNextStep({ job, saving = false }) {
  return html`<${Notice} tone="info">Before preparing documents, add your target roles and location. Then return to this role to continue.
    <${Button} class="small" disabled=${saving} onClick=${() => { update({ returnJobId: job?.id || null }); closePanel(); navigate('profile'); }}>Complete profile</${Button}>
  </${Notice}>`;
}

function isStaleEvaluation(job) {
  return Boolean(job?.fitStale) || Boolean(job?.evaluation && job.contextHash && store.state?.contextHash && job.contextHash !== store.state.contextHash);
}

function FitTab({ job }) {
  const submitted = !!job.submittedAt || SUBMITTED.includes(job.status);
  const evaluation = job.evaluation;
  const evaluating = runningTask('evaluate', job.id);
  const preparing = runningTask('prepare', job.id);
  const initial = { description: job.description || '', roleAnswers: job.roleAnswers || '', overrideReason: job.overrideReason || '' };
  const [draft, setDraft, clear, dirty] = useDraft('context:' + job.id, initial);
  const set = key => value => setDraft({ ...draft, [key]: value });
  const verification = job.verification;
  const lowFit = evaluation?.score < 4;
  const staleEval = isStaleEvaluation(job);
  const needsAi = !store.demo && !store.state?.cloud && !aiConnected(store.state);
  const [saving, setSaving] = useState(false);
  const [decisionError, setDecisionError] = useState('');
  async function select() {
    const choosing = !job.selected;
    const saveDecision = choosing && lowFit;
    const { changes, changesFit } = contextSave(job, draft);
    if (saveDecision && !draft.overrideReason.trim()) {
      recordStuckStep('fit', 'low_fit_reason_required');
      focusReason(job);
      setDecisionError('Enter a specific reason before choosing this role.');
      return;
    }
    if (saveDecision && changesFit) {
      recordStuckStep('fit', 'stale_posting_text');
      setDecisionError('The posting text changed. Save context and evaluate the updated posting before choosing this role.');
      focusReason(job);
      return;
    }
    setSaving(true);
    setDecisionError('');
    try {
      await api('jobs/update', { ...(saveDecision ? changes : { id: job.id }), selected: choosing });
      await refresh();
      if (saveDecision) clear();
      toast(!choosing ? 'Role removed from your selected applications.' : needsPreferences() ? 'Role selected. Complete your profile to prepare documents.' : 'Role selected. You can now prepare its application.');
      if (saveDecision) document.getElementById('fit-title')?.scrollIntoView({ block: 'center' });
    } catch (error) {
      if (saveDecision) setDecisionError(error.message);
      throw error;
    } finally { setSaving(false); }
  }
  async function saveContext(event) {
    event.preventDefault();
    const { changes, notice } = contextSave(job, draft);
    if (saving) return;
    if (lowFit && job.selected && !draft.overrideReason.trim()) {
      setDecisionError('Keep a reason for this selected role, or remove it from your selection first.');
      focusReason(job);
      return;
    }
    setSaving(true);
    setDecisionError('');
    try {
      await api('jobs/update', changes);
      await refresh();
      clear();
      toast(notice);
    } finally { setSaving(false); }
  }
  return html`
    ${verification ? html`<${Notice} tone=${verification.state === 'active' ? 'success' : 'warn'} title=${`Posting ${verification.state} · checked ${ago(verification.checkedAt)}`}>${verification.reason}</${Notice}>`
      : html`<${Notice} tone="info">This posting has not been verified. Evaluation checks the live page on supported sites before comparing it with your profile.</${Notice}>`}
    ${job.integrity ? html`<${PostingCheck} integrity=${job.integrity} />` : null}
    ${submitted ? html`<${Notice} tone="info" title="Fit check saved with your application">You marked this application as submitted. If that was a mistake, open Apply to undo it.</${Notice}>` : needsAi ? html`<${Notice} tone="info" title="Connect an AI account to evaluate or prepare this role">Your role is saved. Connect ChatGPT or Claude in Connections, then return here to continue.</${Notice}>` : null}
    <div class="action-row">
      ${submitted ? null : needsAi
        ? html`<${Button} class="primary" icon="link" onClick=${() => { recordStuckStep('fit', 'ai_not_connected'); closePanel(); navigate('connections'); }}>Connect an account</${Button}>`
        : html`<${ActionButton} class=${!evaluation || staleEval ? 'primary' : 'ghost'} icon="spark" disabled=${!!evaluating || saving} onClick=${() => queueTask('evaluate', job.id)}>${evaluation ? 'Evaluate again' : 'Evaluate fit'}</${ActionButton}>`}
      ${!submitted && evaluation ? html`<${ActionButton} class=${!job.selected && !lowFit && !staleEval ? 'primary' : ''} icon=${job.selected ? 'check' : 'plus'} aria-pressed=${job.selected ? 'true' : 'false'} disabled=${saving} onClick=${select}>${job.selected ? 'Selected for application' : 'Choose this role'}</${ActionButton}>` : null}
      ${!submitted && !needsAi && job.selected && evaluation && !needsPreferences() && !staleEval ? html`<${ActionButton} class="primary" icon="file" disabled=${!!preparing} onClick=${() => queueTask('prepare', job.id)}>Prepare application</${ActionButton}>` : null}
      ${job.reportPath && !store.demo ? html`<${LinkButton} class="ghost" icon="download" href=${artifactHref(job.reportPath)}>Full report</${LinkButton}>` : null}
    </div>
    ${evaluation ? html`
      ${submitted ? null : needsPreferences() ? html`<${ProfileNextStep} job=${job} saving=${saving} />` : staleEval ? html`<${Notice} tone="warn" title="Your profile changed since this fit check">Run Evaluate again to refresh this fit check with your updated profile before preparing the application.</${Notice}>` : null}
      <section class="fit-summary" aria-labelledby="fit-title">
        <div class="fit-score"><${Score} value=${evaluation.score} size="lg" /><${Pill} tone=${evaluation.recommendation === 'Apply' ? 'success' : evaluation.recommendation === 'Skip' ? 'neutral' : 'warn'}>${evaluation.recommendation}</${Pill}></div>
        <div><h3 id="fit-title">How this role fits</h3><p>${evaluation.summary}</p></div>
      </section>
      ${!submitted && lowFit ? html`<section class="decision-box" aria-labelledby="reason-title">
        <h3 id="reason-title">Below 4/5</h3>
        <p>We recommend stronger matches. If this role is still worth pursuing, record your reason here. Nothing is submitted.</p>
        <${Field} form=${'ctx-' + job.id} name="overrideReason" label="Why pursue this role despite the fit score?" full disabled=${saving} placeholder="What makes this opportunity different?" value=${draft.overrideReason} onInput=${value => { setDecisionError(''); set('overrideReason')(value); }} />
        ${decisionError ? html`<p role="alert">${decisionError}</p>` : null}
        ${draft.roleAnswers !== (job.roleAnswers || '') ? html`<p>Your edited answers for this role will also be saved.</p>` : null}
        <div class="action-row">
          ${!job.selected ? html`<${ActionButton} class="primary" icon="check" disabled=${saving} onClick=${select}>Save and choose role</${ActionButton}>` : null}
          ${draft.overrideReason !== (job.overrideReason || '') && draft.description === (job.description || '') ? html`<${ActionButton} disabled=${saving} onClick=${saveContext}>Save without changing selection</${ActionButton}>` : null}
        </div>
      </section>` : null}
      <${Section} title="Why it fits" id="fit-evidence">${evaluation.matches.map((m, i) => html`<${Evidence} key=${i} text=${m.text} evidence=${m.evidence} />`)}</${Section}>
      <${Section} title="Gaps & uncertainties" id="fit-gaps">${evaluation.gaps.length ? html`<ul class="plain-list">${evaluation.gaps.map((g, i) => html`<li key=${i}>${g}</li>`)}</ul>` : html`<p class="muted-text">No specific gaps recorded. The score is a recommendation, not a hiring prediction.</p>`}</${Section}>
      ${evaluation.questions.length ? html`<${Section} title="Questions for you" id="fit-questions"><ul class="plain-list">${evaluation.questions.map((q, i) => html`<li key=${i}>${q}</li>`)}</ul></${Section}>` : null}
    ` : html`<${Section} title="Let’s look beyond the job title." id="fit-intro"><p class="muted-text">Plainhand compares this role with your actual experience, projects and preferences. It shows supporting evidence and asks about meaningful gaps.</p></${Section}>`}
    <${Section} title="Job description & your context" id="fit-context">
      ${submitted ? html`<p>${job.description}</p>${job.roleAnswers ? html`<p>${job.roleAnswers}</p>` : null}` : html`<form class="form-grid" onSubmit=${e => saveContext(e).catch(error => toast(error.message, true))}>
        <${Field} form=${'ctx-' + job.id} name="description" disabled=${saving} label="Posting text" area large full placeholder="Paste the full job description if the live page cannot be read." value=${draft.description} onInput=${set('description')} />
        <${Field} form=${'ctx-' + job.id} name="roleAnswers" disabled=${saving} label="Your answers or corrections for this role" area full placeholder="Add only facts you want Plainhand to use." hint="Saved answers are evidence for this role only. Prepare the application again to use them." value=${draft.roleAnswers} onInput=${set('roleAnswers')} />
        <div class="form-footer full"><small>${dirty ? 'Unsaved changes · ' : ''}New posting text needs a fresh evaluation; new answers need a fresh packet.</small><button type="submit" disabled=${saving} class="button">Save context</button></div>
      </form>`}
    </${Section}>`;
}

// ---------------------------------------------------------------------------
// Claim calibration (plainhand/claim-calibration.mjs): each claim against its evidence.
// Informational: the candidate decides; nothing here blocks approval except what the
// factual review already blocks.
const BANDS = { balanced: ['success', 'Balanced'], undersold: ['info', 'Underselling you'], inflated: ['warn', 'Stronger than your evidence'], mixed: ['warn', 'Some undersold, some stretched'] };
// Resume PDF text check (plainhand/ats-check.mjs): how a tracking system reads the PDF.
function AtsCheck({ job }) {
  const ats = job.atsCheck;
  if (!ats) return null;
  if (ats.state === 'unavailable') return html`<p class="muted-text">Resume PDF check skipped. ${ats.hint || ''}</p>`;
  const fails = ats.checks.filter(c => c.status === 'fail');
  const { covered = [], suggested = [], gaps = [] } = ats.keywords || {};
  return html`<details class="cal-within" open=${fails.length > 0}><summary>Resume PDF check: ${fails.length ? `${fails.length} to look at` : 'reads cleanly'}${covered.length + suggested.length + gaps.length ? ` · ${covered.length} of ${covered.length + suggested.length + gaps.length} posting keywords covered` : ''}</summary>
    ${fails.length ? html`<ul class="plain-list">${fails.map(c => html`<li key=${c.id}><strong>${c.label}</strong> <span class="muted-text">${c.detail}</span></li>`)}</ul>` : null}
    ${suggested.length ? html`<p class="muted-text">In your sources but not on this resume: ${suggested.join(', ')}. Ask for a change if they fit this role.</p>` : null}
    ${gaps.length ? html`<p class="muted-text">Not in your sources, so not added: ${gaps.join(', ')}.</p>` : null}
  </details>`;
}

function Calibration({ job }) {
  const calibration = job.calibration;
  if (!calibration?.claims?.length) return null;
  const flagged = calibration.claims.filter(c => c.rating !== 'balanced');
  const over = flagged.filter(c => (c.rating === 'stretched' || c.rating === 'unsupported') && !c.withinLine);
  const under = flagged.filter(c => c.rating === 'undersold' && !c.withinLine);
  const within = flagged.filter(c => c.withinLine);
  const generic = [...new Set([...calibration.claims.flatMap(c => c.generic || []), ...(calibration.letterGeneric || [])])];
  const decide = (c, decision) => async () => {
    const saved = await api('calibration/decide', { id: job.id, claimId: c.id, decision });
    toast(decision === 'keep-mine' ? 'Kept your wording. Plainhand will remember the choice.'
      : saved?.applied ? 'Suggested wording is now in your packet and the documents were rebuilt. Read it again, then approve.'
        : 'Saved. Plainhand will use the suggested wording the next time it writes this packet.');
    refresh();
  };
  const choices = c => store.demo ? null : c.decision === 'use-suggestion'
    ? html`<p class="cal-choice"><${Icon} name="check" />You chose the suggested wording. It’s used the next time this packet is written.</p>`
    : c.rating === 'unsupported'
      ? html`<p class="cal-choice muted-text">Not in your sources, so it can’t be kept. Add evidence, or regenerate without it.</p>`
      : html`<div class="cal-actions">${c.suggestion ? html`<${ActionButton} class="small" onClick=${decide(c, 'use-suggestion')}>Use suggested wording</${ActionButton}>` : null}<${ActionButton} class="small ghost" onClick=${decide(c, 'keep-mine')}>Keep mine</${ActionButton}></div>`;
  const item = c => html`<li key=${c.id}><p class="cal-claim">“${c.text}”</p>${c.reason ? html`<p class="muted-text">${c.reason}</p>` : null}${c.suggestion ? html`<p class="cal-suggestion"><strong>Closer to your evidence:</strong> ${c.suggestion}</p>` : null}${choices(c)}</li>`;
  const [tone, label] = BANDS[calibration.band] || BANDS.balanced;
  return html`<${Section} title="How strongly this describes you" id="pk-calibration">
    ${job.humanizer ? html`<p class="from-standard"><${Icon} name="spark" />${job.humanizer.folded ? 'Humanizer rules applied while drafting' : html`Humanizer pass: ${job.humanizer.changed} ${job.humanizer.changed === 1 ? 'part' : 'parts'} rewritten to remove AI writing patterns`}${job.humanizer.tellsAfter.length ? ` · ${job.humanizer.tellsAfter.length} left to check` : ' · none left'}</p>` : null}
    <div class="cal-head"><${Pill} tone=${tone}>${label}</${Pill}><span>${calibration.counts.balanced} of ${calibration.total} claims match your evidence${calibration.counts.withinLine ? ` · ${calibration.counts.withinLine} within your line` : ''}${calibration.modelRated ? '' : ' · rule checks only'}</span></div>
    ${over.length ? html`<h4>Stronger than your evidence</h4><ul class="plain-list cal-list">${over.map(item)}</ul>` : null}
    ${under.length ? html`<h4>You can say more</h4><ul class="plain-list cal-list">${under.map(item)}</ul>` : null}
    ${generic.length ? html`<h4>Sounds generic</h4><p class="muted-text">Stock phrases hiring managers read as AI-written: ${generic.join(', ')}. Your own specifics land better.</p>` : null}
    ${within.length ? html`<details class="cal-within"><summary>${within.length} within your line</summary><ul class="plain-list cal-list">${within.map(c => html`<li key=${c.id}><p class="cal-claim">“${c.text}”</p><p class="muted-text">${c.decision === 'keep-mine' ? 'You kept this wording.' : 'Matches how you’ve chosen to word this before.'}</p></li>`)}</ul></details>` : null}
    ${over.length || under.length ? html`<p class="muted-text">Your call. Each choice teaches Plainhand where you draw the line, and the next draft follows it. Nothing without evidence is ever kept.</p>` : null}
  </${Section}>`;
}

// "2 of 5 to review · Next": shown while working through a queue.
function QueueNav({ job, kind }) {
  const list = queues(store.state)[kind];
  const at = list.indexOf(job.id);
  const next = list.find(id => id !== job.id);
  if (list.length < 2 && at >= 0 || !list.length) return null;
  const tab = kind === 'review' ? 'packet' : 'apply';
  return html`<div class="queue-nav"><span>${at >= 0 ? `${at + 1} of ${list.length} ${kind === 'review' ? 'to review' : 'to apply'}` : `${list.length} more ${kind === 'review' ? 'to review' : 'to apply'}`}</span>${next ? html`<${Button} class="small" iconEnd="arrow" onClick=${() => openJob(next, tab)}>Next</${Button}>` : null}</div>`;
}

// A prepare the factual review stopped: which sentence, why, and what to do about it.
// Only a claim the sources do not back stops a packet; wording concerns arrive as notes.
// The flagged draft is kept (job.factCheck) and shown under the issues, so the candidate
// can read it and, if they checked every flagged line, explicitly override the fact check.
function ReviewFailure({ job, preparing }) {
  const review = job.factCheck?.review || job.review;
  if (!review || review.overridden || (review.passed && !(review.issues || []).length)) return null;
  const problems = review.problems?.length ? review.problems : (review.issues || []).map(reason => ({ where: null, sentence: null, reason }));
  const flagged = job.factCheck?.packet ? job.factCheck : null;
  const current = flagged && flagged.contextHash === store.state.contextHash && !job.submittedAt;
  return html`<${Notice} tone="danger" title=${problems.length > 1 ? 'Plainhand could not finish this packet: some sentences are not backed by your sources' : 'Plainhand could not finish this packet: one sentence is not backed by your sources'}>
    <${FlaggedIssues} problems=${problems} />
    <p><strong>What you can do</strong></p>
    <ul class="plain-list">
      <li><strong>Edit:</strong> if it is true, add it under “Your answers or corrections” on the Fit tab. Your sources then back it.</li>
      <li><strong>Try again:</strong> if it is not true or you can do without it, prepare again. The next draft is written without it.</li>
      ${flagged ? html`<li><strong>Keep it:</strong> if you checked every flagged line yourself and it is true, read the draft below and override the fact check.</li>` : null}
    </ul>
    <div class="action-row"><${Button} class="small" iconEnd="arrow" onClick=${() => setJobTab('fit')}>Add it on the Fit tab</${Button}><${ActionButton} class="small" icon="file" disabled=${!!preparing || !job.selected || !job.evaluation} onClick=${() => queueTask('prepare', job.id)}>Prepare again</${ActionButton}></div>
  </${Notice}>
  ${flagged ? html`<section class="flagged-draft" aria-label="Flagged packet draft">
    <details class="trace" open=${!job.packet}><summary><${Icon} name="file" />Read the flagged draft</summary>
      <${PacketDocuments} packet=${flagged.packet} idPrefix=${'flagged-' + job.id} label="Flagged" />
    </details>
    ${store.demo ? null : current ? html`<${OverrideControl} idPrefix=${'packet-' + job.id} what="packet" disabled=${!!preparing} onOverride=${async note => { await api('packet/override', { id: job.id, confirm: true, note }); toast('Override recorded. The documents were built from this draft; read them, then approve if they’re right.'); refresh(); }} />`
      : html`<p class="muted-text">${job.submittedAt ? 'This application was already submitted.' : 'Your profile changed since this draft was written, so it can’t be kept. Prepare the application again.'}</p>`}
  </section>` : null}`;
}

// The resume, cover letter and answers of one packet, as the reader sees them.
function PacketDocuments({ packet, idPrefix, label = '' }) {
  return html`<div class="packet-documents" id=${idPrefix}>
    <article class="document" aria-label=${(label ? label + ' ' : '') + 'resume'}>
      <h4 class="doc-name">${store.state.profile.name}</h4><p class="doc-contact">${[store.state.profile.email, store.state.profile.location].filter(Boolean).join(' · ')}</p>
      ${displayResume(packet.resume).map((entry, i, shown) => { const prev = shown[i - 1], h = entry.heading, newHeading = h && (!prev || JSON.stringify(prev.heading || null) !== JSON.stringify(h) || prev.section !== entry.section);
        return html`${i === 0 || prev.section !== entry.section ? html`<h5>${entry.section}</h5>` : null}${newHeading ? html`<p class="doc-heading"><strong>${h.org || h.title}</strong>${h.org && h.title ? html`, <em>${h.title}</em>` : null}${h.dates ? html`<span>${h.dates}</span>` : null}</p>` : null}${entry.text ? html`<p key=${i} class=${h ? 'doc-bullet' : ''}>${entry.text}</p>` : null}`; })}
    </article>
    <article class="document letter" aria-label=${(label ? label + ' ' : '') + 'cover letter'}><p>${packet.coverLetter}</p></article>
    ${(packet.answers || []).map((a, i) => html`<div class="qa" key=${i}><h4>${a.question}</h4><p>${a.answer}</p></div>`)}
  </div>`;
}

function PacketTab({ job }) {
  const packet = job.packet;
  const preparing = runningTask('prepare', job.id);
  const identity = `${job.id}|${job.pdfHash || ''}|${job.stale}|${job.approvedHash || ''}`;
  const [reviewed, setReviewed] = useState(false);
  useEffect(() => setReviewed(false), [identity]);
  const staleEval = isStaleEvaluation(job);
  if (!packet && job.evaluation && needsPreferences()) return html`<${ProfileNextStep} job=${job} />`;
  if (!packet && job.selected && job.evaluation && staleEval) return html`<${Notice} tone="warn" title="Your profile changed since this fit check">Run Evaluate again to refresh this fit check with your updated profile before preparing the application.<div class="action-row"><${ActionButton} class="primary small" icon="spark" disabled=${!!runningTask('evaluate', job.id)} onClick=${() => queueTask('evaluate', job.id)}>Evaluate again</${ActionButton}></div></${Notice}>`;
  if (!packet) return html`
    <${ReviewFailure} job=${job} preparing=${preparing} />
    <${Empty} icon="file" title="An application grounded in your story.">Evaluate this role and choose it. Plainhand then writes a tailored resume, cover letter and answers, each traced to your evidence.</${Empty}>
    <div class="center-row"><${ActionButton} class="primary" icon="file" disabled=${!job.selected || !job.evaluation || !!preparing} onClick=${() => queueTask('prepare', job.id)}>Prepare application</${ActionButton}></div>`;
  const fresh = !job.stale && !packet.questions.length;
  return html`
    <${QueueNav} job=${job} kind="review" />
    <${ReviewFailure} job=${job} preparing=${preparing} />
    ${job.stale ? html`<${Notice} tone="danger" title="This packet is out of date">Your profile or the job context changed. Re-evaluate and prepare again before using it.</${Notice}>`
      : job.factCheckOverride?.factCheckOverridden ? html`<${OverrideBadge} override=${job.factCheckOverride} what="packet" />`
      : html`<${Notice} tone="success">Source references and a separate factual review passed. Read the actual wording and documents before approving.</${Notice}>`}
    ${packet.questions.length ? html`<${Notice} tone="warn" title="Plainhand needs a few answers before you approve"><ul class="plain-list">${packet.questions.map((q, i) => html`<li key=${i}>${q}</li>`)}</ul><${Button} class="small" iconEnd="arrow" onClick=${() => setJobTab('fit')}>Add answers in role context</${Button}></${Notice}>` : null}
    ${job.portalQuestions?.length && !store.demo && !job.submittedAt ? html`<${Notice} tone="info" title="Unanswered questions from the application form"><ul class="plain-list">${job.portalQuestions.map((q, i) => html`<li key=${i}>${q.label}${q.required ? ' (required)' : ''}</li>`)}</ul><${ActionButton} class="small" icon="sparkles" disabled=${!!preparing || !!runningTask('revise', job.id)} onClick=${() => queueTask('revise', job.id, { request: `Draft grounded answers for these application form questions using their exact question titles in answers: ${job.portalQuestions.map(q => `"${q.label}"`).join('; ')}` })}>Draft answers for these questions</${ActionButton}></${Notice}>` : null}
    ${packet.suggestions?.length ? html`<${Section} title="Optional ways to strengthen this application" id="pk-suggest"><ul class="plain-list">${packet.suggestions.map((s, i) => html`<li key=${i}>${s}</li>`)}</ul></${Section}>` : null}
    ${job.fromStandard ? html`<p class="from-standard"><${Icon} name="layers" />${job.fromStandard.total ? `Uses ${job.fromStandard.total - job.fromStandard.removed} of the ${job.fromStandard.total} lines in your master resume` : 'From your master resume'}${[[job.fromStandard.changed, 'reworded for this job'], [job.fromStandard.added, 'added from your other sources']].filter(([n]) => n).map(([n, w]) => ` · ${n} ${w}`).join('')}</p>` : null}
    ${job.autoSelectedAt ? html`<${Notice} tone="info" title="Prepared on its own">Plainhand prepared this strong match from your master resume. Nothing has been sent; review it like any other.</${Notice}>` : null}
    <${Calibration} job=${job} />
    <${AtsCheck} job=${job} />
    ${store.demo || job.submittedAt ? null : html`<${RequestBox} id=${'revise-' + job.id} label="Ask for a change" placeholder="Make it shorter; lead with the pump project" disabled=${!!preparing || !!runningTask('revise', job.id)} onSubmit=${text => queueTask('revise', job.id, { request: text })} />`}
    <div class="download-row">${store.demo ? html`<${Pill} tone="warn">Sample documents · demo only</${Pill}>` : (job.artifacts || []).map(file => html`<a key=${file} class="button small" href=${artifactHref(file)} download><${Icon} name="download" />${artifactLabel(file)}</a>`)}</div>
    <${Section} title="Resume preview" id="pk-resume">
      <article class="document" aria-label="Resume">
        <h4 class="doc-name">${store.state.profile.name}</h4><p class="doc-contact">${[store.state.profile.email, store.state.profile.location].filter(Boolean).join(' · ')}</p>
        ${displayResume(packet.resume).map((entry, i, shown) => { const prev = shown[i - 1], h = entry.heading, newHeading = h && (!prev || JSON.stringify(prev.heading || null) !== JSON.stringify(h) || prev.section !== entry.section);
          return html`${i === 0 || prev.section !== entry.section ? html`<h5>${entry.section}</h5>` : null}${newHeading ? html`<p class="doc-heading"><strong>${h.org || h.title}</strong>${h.org && h.title ? html`, <em>${h.title}</em>` : null}${h.dates ? html`<span>${h.dates}</span>` : null}</p>` : null}${entry.text ? html`<p key=${i} class=${h ? 'doc-bullet' : ''}>${entry.text}</p>` : null}`; })}
      </article>
      <details class="trace"><summary><${Icon} name="quote" />Trace resume entries to your evidence</summary>${packet.resume.map((e, i) => html`<${Evidence} key=${i} text=${e.text} evidence=${e.evidence} />`)}</details>
    </${Section}>
    <${Section} title="Cover letter" id="pk-letter"><article class="document letter" aria-label="Cover letter"><p>${packet.coverLetter}</p></article></${Section}>
    <${Section} title="Application answers" id="pk-answers">${packet.answers.length ? packet.answers.map((a, i) => html`<div class="qa" key=${i}><h4>${a.question}</h4><${Evidence} text=${a.answer} evidence=${a.evidence} /></div>`) : html`<p class="muted-text">No additional answers generated. Portal-specific questions may still need your input.</p>`}</${Section}>
    ${fresh ? html`<section class="approval" aria-labelledby="approval-title">${job.approvedHash ? html`
        <${Notice} tone="success" title="Approved"><p>You approved this exact packet.</p></${Notice}>
        <${Button} class="primary wide" iconEnd="arrow" onClick=${() => setJobTab('apply')}>Continue to the application form</${Button}>` : html`
        <h3 id="approval-title">Approve this packet</h3>
        <p class="muted-text">Approval binds to this exact resume, cover letter and answer set. Any later change to your profile, the role or the packet clears it.</p>
        <label class="checkbox"><input type="checkbox" id="review-confirm" checked=${reviewed} onChange=${e => setReviewed(e.currentTarget.checked)} /><span>I have reviewed the resume, cover letter and answers. They accurately represent me for this role.</span></label>
        <${ActionButton} class="primary wide" icon="check" disabled=${!reviewed} onClick=${async () => { await api('packet/approve', { id: job.id }); toast('This exact packet is approved.'); setReviewed(false); refresh(); }}>Approve this packet</${ActionButton}>`}
      </section>` : null}
    <div class="action-row end"><${ActionButton} class="ghost small" icon="refresh" disabled=${!!preparing} onClick=${() => queueTask('prepare', job.id)}>Regenerate packet</${ActionButton}></div>`;
}

// ---------------------------------------------------------------------------
const SHORT_TYPES = ['text', 'email', 'tel', 'url', 'number', 'search'];
const UPLOAD_STATES = { selected: 'file selected; verify attachment in the browser', 'server-accepted': 'attachment transfer accepted by server', failed: 'attachment transfer failed or was blocked', pending: 'attachment transfer still pending', unconfirmed: 'attachment transfer could not be confirmed' };
// Job boards Plainhand never opens itself (mirrors isBoardUrl in plainhand/jobs.mjs).
const BOARD_HOST = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|monster\.com|simplyhired\.com|joinhandshake\.com|wellfound\.com)$/i;
const isBoard = url => { try { return BOARD_HOST.test(new URL(url).hostname); } catch { return false; } };
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

function ApplyLink({ job }) {
  const [draft, setDraft, clear] = useDraft('apply-link:' + job.id, '');
  async function save(event) {
    event.preventDefault();
    try { const r = await api('jobs/apply-link', { id: job.id, applyUrl: (draft || '').trim() }); clear(); toast(r.verification === 'active' ? 'Saved. The employer’s page is live.' : 'Saved.'); refresh(); }
    catch (error) { toast(error.message, true); }
  }
  return html`<${Notice} tone="info" title=${job.applyUrl ? `Applying on ${hostOf(job.applyUrl)}` : `Apply on the employer’s site`}>
    ${job.applyUrl ? html`<p>Saved from ${hostOf(job.url)}; Plainhand fills the employer’s own form.</p>` : html`<p>Plainhand doesn’t open ${hostOf(job.url)} pages for you. Most postings link to the employer’s own application; paste that link here.</p>`}
    <form class="request-box" onSubmit=${save}><${Field} form=${'apply-' + job.id} name="applyUrl" label="Employer’s application link" value=${draft || ''} onInput=${setDraft} placeholder="https://careers.example.com/jobs/123/apply" /><${Button} type="submit" icon="check" disabled=${!(draft || '').trim()}>${job.applyUrl ? 'Change link' : 'Save link'}</${Button}></form>
  </${Notice}>`;
}

// Applying by hand (docs/internal/PRODUCT-DEFINITION.md, "What manual means"): for a
// site Plainhand can't drive, everything approved is here to download or copy, and
// the candidate confirms the submission themselves.
async function copyText(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied.`); }
  catch { toast('Copying is blocked in this browser. Select the text and copy it instead.', true); }
}
function ManualKit({ job, title }) {
  const packet = job.packet, link = job.applyUrl || job.url;
  const docs = (job.artifacts || []).filter(file => !file.endsWith('.md'));
  const [kit, setKit] = useState(null);
  const saveKit = async () => {
    try { const result = await api('jobs/manual-kit', { id: job.id }); setKit(result); toast(`Application kit saved to ${result.directory}.`); }
    catch (error) { toast(error.message, true); }
  };
  return html`<${Section} title=${title || `Apply on ${hostOf(link)} yourself`} id="ap-manual">
    <ol class="plain-list manual-steps">
      <li><strong>Open the application.</strong> ${link ? html`<${LinkButton} class="small" href=${safeLink(link)} external>Open ${hostOf(link)}</${LinkButton}>` : null}</li>
      <li><strong>Attach your approved documents.</strong> <span class="download-row">${store.demo ? html`<${Pill} tone="warn">Sample documents · demo only</${Pill}>` : docs.length ? docs.map(file => html`<a key=${file} class="button small" href=${artifactHref(file)} download><${Icon} name="download" />${artifactLabel(file)}</a>`) : html`<span class="muted-text">Regenerate the packet to make the PDFs.</span>`}</span></li>
      <li><strong>Paste your answers.</strong> Each one is the approved wording.</li>
      <li><strong>Keep a copy.</strong> <${Button} class="small" icon="download" disabled=${!packet || store.demo || store.state.cloud} onClick=${saveKit}>Save kit files</${Button}> <span class="muted-text">${kit ? kit.directory : 'The documents, answers and posting link in one folder.'}</span></li>
    </ol>
    ${packet?.coverLetter ? html`<div class="qa"><h4>Cover letter text</h4><p class="muted-text">For sites that ask you to paste it.</p><${Button} class="small" icon="copy" onClick=${() => copyText(packet.coverLetter, 'Cover letter')}>Copy cover letter</${Button}></div>` : null}
    ${(packet?.answers || []).map((a, i) => html`<div class="qa" key=${i}><h4>${a.question}</h4><p>${a.answer}</p><${Button} class="small" icon="copy" onClick=${() => copyText(a.answer, 'Answer')}>Copy answer</${Button}></div>`)}
    <p class="muted-text">Questions the packet doesn't cover, such as pay, work authorization or demographics, are yours to answer on the site.${store.state.cloud ? html` On the website, this kit is how you apply today. You can also install the <a href="https://chromewebstore.google.com/detail/plainhand/kafecnhjgmknlkcjebangjmbldhokpab" target="_blank" rel="noreferrer">Plainhand Chrome &amp; Edge extension</a> from the Chrome Web Store to fill forms in your browser.` : ''} You make the final submit click.</p>
  </${Section}>`;
}

// One count for the page, the same one the pre-submit check shows. The fill result's
// own lists count only this pass: fields already filled earlier sit in "skipped", which
// read as "6 left for you" beside "9 filled · 0 for you".
export function checkpointCounts(checkpoint) {
  const s = checkpoint?.check?.summary;
  if (s) return `${s.filled} filled · ${s.flagged} left for you${s.mismatched ? ` · ${s.mismatched} to check` : ''}`;
  const kept = new Set(checkpoint?.result?.kept || []);
  return `${checkpoint.result.filled.length} fields filled · ${checkpoint.result.skipped.length - kept.size} left for you`;
}

// Why a planned answer did not land, in the words the candidate needs to act on it.
const MISS_REASONS = {
  'no-match': 'The form’s list has no option that matches this answer. Choose it yourself in the application browser.',
  'not-kept': 'The form did not keep what Plainhand entered. Check it in the application browser.',
  choice: 'Plainhand could not tell which option to pick. Choose it yourself in the application browser.',
  checkbox: 'Checkboxes are always yours to tick.',
  'no-file': 'No document was chosen for this upload. Attach it yourself.',
  gone: 'This question disappeared from the form while it was being filled.',
};
// Answers that were planned and did not go in. A field the page already had filled is
// left alone on purpose, so it is not a miss.
export function fillMisses(checkpoint) {
  return (checkpoint?.result?.misses || []).filter(item => item.why !== 'kept' && item.label);
}
export function missText(why) { return MISS_REASONS[why] || MISS_REASONS['not-kept']; }

const CHECK_REASONS = { sensitive: 'Personal or legal', location: 'About where you work', 'no-information': 'Not in your profile', document: 'Document', choice: 'Your choice', 'between-jobs': 'Between jobs' };
function PresubmitCheck({ check, preview }) {
  if (!check?.items?.length) return null;
  const docs = check.documentChecks || [];
  const need = check.items.filter(i => i.status === 'flagged').sort((a, b) => Number(b.required) - Number(a.required));
  const mismatch = check.items.filter(i => i.status === 'mismatch');
  const filled = check.items.filter(i => i.status === 'filled');
  const s = check.summary;
  return html`<${Section} title=${preview ? 'What Plainhand will fill' : 'Before you submit'} id="ap-check">
    <div class="cal-head"><${Pill} tone=${check.ready ? 'success' : 'warn'}>${check.ready ? (preview ? 'Required fields covered' : 'Ready for your final review') : s.mismatched ? `${s.mismatched} to check` : `${s.requiredFlagged} required need you`}</${Pill}><span>${preview ? `${s.planned ?? 0} ready to fill` : `${s.filled} filled`} · ${s.flagged} for you${s.mismatched ? ` · ${s.mismatched} to check` : ''}</span></div>
    ${docs.length ? html`<h4>Check your resume file</h4><ul class="plain-list check-list-items">${docs.map(i => html`<li key=${i.key}><strong>${i.label}</strong><span class="muted-text">${i.text}</span></li>`)}</ul>` : null}
    ${mismatch.length ? html`<h4>Check these on the page</h4><ul class="plain-list check-list-items">${mismatch.map(i => html`<li key=${i.key}><strong>${i.label}</strong><span class="muted-text">${i.text}</span></li>`)}</ul>` : null}
    ${need.length ? html`<h4>For you to answer</h4><ul class="plain-list check-list-items">${need.map(i => html`<li key=${i.key}><strong title=${i.label}>${clipWords(readableFieldLabel(i.label))}</strong>${i.required ? html` <small class="req-tag">Required</small>` : null}<span class="muted-text">${CHECK_REASONS[i.reason] || ''}${i.text ? ` · ${i.text}` : ''}</span></li>`)}</ul>` : null}
    ${filled.length ? html`<details class="cal-within"><summary>${filled.length} filled by Plainhand</summary><ul class="plain-list check-list-items">${filled.map(i => html`<li key=${i.key}><strong title=${i.label}>${clipWords(readableFieldLabel(i.label))}</strong><span class="muted-text">from ${i.source}</span></li>`)}</ul></details>` : null}
    <p class="muted-text">${preview ? 'Nothing is entered until you fill the form. ' : ''}Answers you type here can be saved for next time; you approve them in Settings first.</p>
  </${Section}>`;
}

function ApplyTab({ job }) {
  const [plan, setPlan, clearPlan] = useDraft('plan:' + job.id, null);
  // One browser action at a time: the others wait until it finishes.
  const [running, setRunning] = useState(null);
  const [manual, setManual] = useState(false);
  // What the application window is doing (guarded, handed to the person, closed, a confirmation
  // page, an error after Submit). Read only; it never acts on the employer's page.
  const [live, setLive] = useState(null);
  const [looks, setLooks] = useState(0);
  const finished = SUBMITTED.includes(job.status) || !!job.submittedAt;
  useEffect(() => {
    if (finished || store.demo || store.state.cloud) return undefined;
    let stop = false;
    const look = async () => { try { const result = await api('apply/status', { id: job.id }); if (!stop) setLive(result); } catch {} };
    look();
    const timer = setInterval(look, 2500);
    return () => { stop = true; clearInterval(timer); };
  }, [job.id, finished, looks]);
  if (!job.approvedHash || job.stale) return html`<${Empty} icon="lock" title="A quick review before the next step.">Review and approve the exact application packet before opening form assistance.</${Empty}><div class="center-row"><${Button} class="primary" iconEnd="arrow" onClick=${() => setJobTab('packet')}>Review application packet</${Button}></div>`;
  const submitted = SUBMITTED.includes(job.status) || !!job.submittedAt;
  const finish = submitted
    ? html`<section class="finish"><${Button} icon="checkCircle" disabled=${true}>Submission confirmed</${Button}></section>`
    : html`<section class="finish" aria-labelledby="finish-title">
      <h3 id="finish-title">Finished submitting?</h3>
      <p class="muted-text">After you review and submit on the employer’s site, confirm it here. Filling a form or saving a draft does not count as an application.</p>
      <${Button} icon="checkCircle" onClick=${() => openDialog({ type: 'confirm-submit', id: job.id })}>I submitted this application</${Button}>
    </section>`;
  // Inside the Android app, the employer's form opens and fills in an in-app browser.
  if (store.state.cloud && nativeBrowser()) {
    const applyUrl = job.applyUrl || (isBoard(job.url) ? null : job.url);
    return html`${applyUrl ? null : html`<${ApplyLink} job=${job} />`}<${AppFill} job=${job} applyUrl=${applyUrl} submitted=${submitted} /><${ManualKit} job=${job} title="Or apply with your approved packet" />${finish}`;
  }
  if (store.state.cloud) return html`<${Notice}>The website can't open an application browser. Apply with the kit below, or ask Claude for help.</${Notice}><${ManualKit} job=${job} title="Apply with your approved packet" /><${CopyRequest} text=${'@Plainhand help me prepare to fill the application for ' + job.company + ' — ' + job.title + '. Job ID: ' + job.id} />${finish}`;
  // A job-board posting without the employer's own link: Plainhand doesn't open the
  // board, so the candidate applies there by hand (or adds the employer's link).
  if (isBoard(job.url) && !job.applyUrl) return html`<${QueueNav} job=${job} kind="apply" /><${ApplyLink} job=${job} /><${ManualKit} job=${job} />${finish}`;
  const checkpoint = job.browserCheckpoint;
  const observation = plan?.observation;
  const setAnswer = (key, value) => setPlan({ ...plan, answers: { ...plan.answers, [key]: value } });
  const n = plan?.steps?.length || 0;
  // When Plainhand can't open or fill the form, the manual kit takes over.
  // A failure also stays on screen as the form's status, not only as a toast that fades.
  const act = (name, fn) => async () => { setRunning(name); try { await fn(); } catch (error) { setManual(true); setPlan({ id: job.id, fields: [], answers: {}, observation: { state: 'unsupported', message: error.message || 'The application could not be opened.' } }); throw error; } finally { setRunning(null); setLooks(n => n + 1); } };
  const blocked = name => !!running && running !== name;
  // Once a fill has run, the "ready to fill" plan is history: the checkpoint below says
  // what happened. The reviewed answers stay one click away for another pass.
  // "Autofill to final review" fills in the same request, so its steps say a fill ran.
  const handedOver = live?.state === 'handed-off' && live.kind === 'submit';
  const sentLooksLike = live ? live.confirmation : observation?.state === 'submitted-detected' ? observation.evidence : null;
  const windowClosed = live?.state === 'closed';
  const sendErrors = handedOver && live.validation?.messages?.length ? live.validation.messages : null;
  const holdsClick = live?.state === 'open' && live.blockedSubmit;
  // These states have their own notice below, so the generic observation line is not repeated.
  const ownNotice = ['closed', 'handed-over', 'sending', 'submit-error', 'submitted-detected'].includes(observation?.state);
  const filledOnce = Boolean(plan?.filled) || (plan?.steps || []).some(step => step.filled?.length);
  const reviewForm = plan?.fields?.length ? html`<form class="answers-form" onSubmit=${async e => { e.preventDefault(); try { const r = await api('browser/fill', { id: job.id, answers: plan.answers }); setPlan({ ...plan, filled: true, filledAt: Date.now() });
          const missed = (r.misses || []).filter(item => item.why !== 'kept').length;
          toast(`${r.filled.length} fields filled.${missed ? ` ${missed} planned ${missed === 1 ? 'answer' : 'answers'} did not go in; the list is below.` : ''}${r.offered ? ` ${r.offered} of your answers can be saved for next time; approve them in Settings.` : ''} Review the rest in the application browser.`); refresh(); } catch (error) { toast(error.message, true); } }}>
      <h3>Review the form answers</h3>
      <p class="muted-text">Only the fields below are filled. Leave anything you’re unsure about blank. Checkboxes, demographic choices and legal attestations stay with you in the application browser.</p>
      ${plan.warning ? html`<${Notice} tone="warn">${plan.warning}</${Notice}>` : null}
      ${plan.questions?.length ? html`<${Notice} tone="warn" title="Plainhand needs your input">${plan.questions.map(q => q.question).join(' ')}</${Notice}>` : null}
      <div class="form-grid">${plan.fields.map(f => {
        const id = 'answer-' + f.key.replace(/[^\w-]/g, '_');
        const text = f.sectionContext ? `${f.sectionContext.label} ${f.sectionContext.index + 1}/${f.sectionContext.count} — ${f.label}` : f.label;
        const value = plan.answers[f.key] || '';
        if (f.candidateOnly) return html`<div class="field full" key=${f.key}><span>${text}${f.required ? html`<small class="req-tag">Required by portal</small>` : null}</span><p class="muted-text">${f.options?.length ? `${f.options.map(o => typeof o === 'string' ? o : o.label).filter(Boolean).slice(0, 8).join(' · ')}. ` : ''}You answer this in the application browser; Plainhand never does.</p></div>`;
        const choices = f.type === 'radio' || (f.type === 'combobox' && f.options?.length) ? f.options.map(o => typeof o === 'string' ? { value: o, label: o } : o).filter(o => o.value) : null;
        // Radios without distinct values (Ashby's are all "on") cannot be told apart by value: the candidate picks them in the browser.
        if (choices && new Set(choices.map(o => o.value)).size !== choices.length) return html`<div class="field full" key=${f.key}><span>${text}${f.required ? html`<small class="req-tag">Required by portal</small>` : null}</span><p class="muted-text">${choices.map(o => o.label).filter(Boolean).slice(0, 8).join(' · ')}. Choose one of these yourself; Plainhand can’t tell the options apart.</p></div>`;
        return html`<div class="field full" key=${f.key}><label for=${id}>${text}${f.required ? html`<small class="req-tag">Required by portal</small>` : null}</label>${f.type === 'file'
          ? html`<select id=${id} value=${value} onChange=${e => setAnswer(f.key, e.currentTarget.value)}><option value="">Do not upload</option><option value="__resume__">Upload this role’s approved resume PDF</option>${(job.artifacts || []).some(a => /cover-letter.*\.pdf$/.test(a)) ? html`<option value="__cover_letter__">Upload this role’s approved cover letter PDF</option>` : null}</select>`
          : f.type === 'select-one' ? html`<select id=${id} value=${value} onChange=${e => setAnswer(f.key, e.currentTarget.value)}><option value="">Leave for me to answer</option>${f.options.filter(o => o.value).map(o => html`<option value=${o.value}>${o.label}</option>`)}</select>`
          : choices ? html`<select id=${id} value=${value} onChange=${e => setAnswer(f.key, e.currentTarget.value)}><option value="">Leave for me to answer</option>${choices.map(o => html`<option value=${o.value}>${o.label || o.value}</option>`)}</select>`
          : SHORT_TYPES.includes(f.type) ? html`<input id=${id} type=${f.type === 'email' ? 'email' : 'text'} value=${value} placeholder="Leave blank to answer in the browser" onInput=${e => setAnswer(f.key, e.currentTarget.value)} />`
          : html`<textarea id=${id} value=${value} placeholder="Leave blank to answer in the browser" onInput=${e => setAnswer(f.key, e.currentTarget.value)}></textarea>`}</div>`;
      })}</div>
      <button type="submit" class="button primary wide"><${Icon} name="check" />Fill these reviewed answers</button>
    </form>` : null;
  const checkpointBlock = checkpoint ? html`<${Section} title="Last browser checkpoint" id="ap-checkpoint">
      <p class="muted-text">${checkpointCounts(checkpoint)}${checkpoint.navigation?.length ? ` · ${checkpoint.navigation.length} navigation steps` : ''} · ${ago(checkpoint.at)}</p>
      ${fillMisses(checkpoint).length ? html`<${Notice} tone="warn" title=${`${fillMisses(checkpoint).length} planned ${fillMisses(checkpoint).length === 1 ? 'answer' : 'answers'} did not go in`}><p>The earlier “ready to fill” count was a plan. These moved to “left for you” after the fill:</p><ul class="plain-list check-list-items">${fillMisses(checkpoint).map(item => html`<li key=${item.key}><strong title=${item.label}>${clipWords(readableFieldLabel(item.label))}</strong><span class="muted-text">${missText(item.why)}</span></li>`)}</ul></${Notice}>` : null}
      ${checkpoint.result.note ? html`<${Notice}>${checkpoint.result.note}</${Notice}>` : null}
      ${checkpoint.result.uploads?.length ? html`<ul class="plain-list uploads">${checkpoint.result.uploads.map((u, i) => html`<li key=${i}>${u.label}: ${UPLOAD_STATES[u.state] || 'check attachment in browser'}</li>`)}</ul>` : null}
      ${checkpoint.result.failed?.length ? html`<${Notice} tone="danger">Could not verify: ${checkpoint.result.failed.join(', ')}</${Notice}>` : null}
      ${checkpoint.result.validation?.length ? html`<${Notice} tone="danger">${checkpoint.result.validation.join(' ')}</${Notice}>` : null}
      ${submitted || handedOver ? null : html`<${ActionButton} class="primary" icon="external" onClick=${async () => { const r = await api('browser/handoff', { id: job.id }); clearPlan(); toast(r.message); setLooks(n => n + 1); refresh(); }}>Take over the browser</${ActionButton}>
      <p class="muted-text">Press this before you click Submit on the employer’s site. Until then Plainhand holds the form shut so nothing is sent by accident.</p>`}
    </${Section}>` : null;
  // The employer page looks like a confirmation: offer, never record.
  const sentPrompt = !submitted && sentLooksLike ? html`<${Notice} tone="success" title="Looks like it was sent. Mark as submitted?">
      <ul class="plain-list">${(sentLooksLike.lines || []).map((line, i) => html`<li key=${i}>${line}</li>`)}${sentLooksLike.applicationId ? html`<li>Application ID: <strong>${sentLooksLike.applicationId}</strong></li>` : null}</ul>
      <p class="muted-text">Plainhand only read the page. It never records a submission by itself.</p>
      <${Button} class="primary" icon="checkCircle" onClick=${() => openDialog({ type: 'confirm-submit', id: job.id })}>I submitted this application</${Button}>
    </${Notice}>` : null;
  const when = job.submittedAt ? html` on <${Day} iso=${job.submittedAt.slice(0, 10)} />${job.submittedAtBasis === 'detected' ? ' (when Plainhand saw the employer’s confirmation)' : job.submittedAtBasis === 'confirmed' ? ' (the day you confirmed it; the time it was sent is not known)' : ''}` : '';
  return html`
    <${QueueNav} job=${job} kind="apply" />
    ${isBoard(job.url) ? html`<${ApplyLink} job=${job} />` : null}
    ${submitted ? html`<${Notice} tone="success" title="Submitted">You confirmed this application was submitted${when}. Browser assistance is off for it, so a duplicate can't be started.${job.submissionEvidence?.applicationId ? html` Application ID: <strong>${job.submissionEvidence.applicationId}</strong>.` : null}</${Notice}>
      <div class="action-row"><${Button} icon="undo" onClick=${() => openDialog({ type: 'unsubmit', id: job.id })}>I haven’t submitted yet. Undo</${Button}></div>
      <p class="muted-text">Pressed “I submitted” by mistake? Undo it here and Plainhand will help with this application again.</p>` : html`<${Notice} tone="info">Plainhand fills standard fields and uploads your exact approved resume and cover letter, continuing through supported form steps. Unresolved questions and the final submit click always come back to you. Don’t click Submit on the employer’s site until you press “Take over the browser” below.</${Notice}>
    ${handedOver ? html`<${Notice} tone="success" title="You have the browser now">Plainhand is not holding the form, so your Submit click goes through. Submit on the employer’s site, then press “I submitted this application” below. Plainhand only watches the page; it never submits.</${Notice}>
      <div class="action-row">
        <${ActionButton} disabled=${blocked('resume')} onClick=${act('resume', async () => { setPlan(await api('browser/resume', { id: job.id })); refresh(); })}>Check the page again</${ActionButton}>
        <${ActionButton} disabled=${blocked('hold')} onClick=${act('hold', async () => { setPlan(await api('browser/hold', { id: job.id })); toast('Plainhand is holding the form again. Press “Take over the browser” before you submit.'); refresh(); })}>Let Plainhand hold the form again</${ActionButton}>
      </div>` : html`<div class="action-row">
      <${ActionButton} class="primary" disabled=${blocked('autofill')} onClick=${act('autofill', async () => { toast('Filling supported form steps from your approved packet…'); setPlan(await api('browser/autofill', { id: job.id })); refresh(); })}>Autofill to final review</${ActionButton}>
      <${ActionButton} icon="external" disabled=${blocked('open')} onClick=${act('open', async () => { toast('Opening a separate application browser on this computer…'); setPlan(await api('browser/open', { id: job.id })); refresh(); })}>${plan ? 'Inspect form again' : 'Open & inspect application'}</${ActionButton}>
      <${ActionButton} class="ghost" disabled=${blocked('resume')} onClick=${act('resume', async () => { setPlan(await api('browser/resume', { id: job.id })); refresh(); })}>Resume inspection</${ActionButton}>
    </div>`}`}
    ${holdsClick ? html`<${Notice} tone="warn" title="Plainhand is holding this form">You pressed Submit on the employer’s site, and nothing was sent. Plainhand holds the form so it can’t be sent by accident. Press “Take over the browser” in Plainhand, then submit there.</${Notice}>` : null}
    ${sendErrors ? html`<${Notice} tone="danger" title="The form wasn’t sent">It shows an error: ${sendErrors.join('; ')}. Fix it in the application window, then press Submit there again.</${Notice}>` : null}
    ${handedOver && live.submitting ? html`<${Notice} tone="info">The employer’s site is still answering. Wait for its confirmation page, and don’t press Submit again.</${Notice}>` : null}
    ${windowClosed && !submitted ? html`<${Notice} tone="warn" title="The application window was closed">${live.sent ? 'The form sent your answers before the window closed. If you submitted it, press “I submitted this application” below, and don’t apply again. If you didn’t, press “Open & inspect application” to start over.' : 'Plainhand didn’t see anything sent. If you didn’t submit, press “Open & inspect application” to start over. Your reviewed answers are saved.'}</${Notice}>` : null}
    ${sentPrompt}
    ${observation && !submitted && !ownNotice ? html`<div class="observation">
      <${Notice} tone=${['challenge', 'login', 'paused', 'needs-answers', 'unsupported'].includes(observation.state) ? 'warn' : 'neutral'}>${observation.message || 'Application inspected.'}</${Notice}>
      ${observation.solver ? html`<${Notice}>${observation.solver.message}</${Notice}>` : null}
      <div class="action-row">${observation.liveUrl ? html`<${LinkButton} href=${safeLink(observation.liveUrl)} external>View application browser</${LinkButton}>` : null}
      ${['challenge', 'login', 'paused'].includes(observation.state) ? html`<${ActionButton} onClick=${async () => { const r = await api('browser/attention', { id: job.id }); toast(r.message); setLooks(n => n + 1); }}>Handle sign-in or verification</${ActionButton}>` : null}</div>
    </div>` : observation && !submitted && ['closed', 'submit-error'].includes(observation.state) && !live ? html`<${Notice} tone="warn">${observation.message}</${Notice}>` : null}
    ${plan?.navigation?.length && !submitted ? html`<p class="muted-text">Plainhand took ${plan.navigation.length} navigation ${plan.navigation.length === 1 ? 'step' : 'steps'}.</p>` : null}
    ${n && !submitted ? html`<p class="progress-note"><${Icon} name="check" /><span>${n} form ${n === 1 ? 'step' : 'steps'} processed in this run.</span></p>` : null}
    ${reviewForm && !submitted ? (filledOnce
      ? html`<details class="cal-within" key=${'reviewed-' + (plan.filledAt || '') + '-' + (plan.steps?.length || 0) + '-' + (plan.steps?.at(-1)?.at || '')}><summary>The answers you reviewed before filling (open to change them and fill again)</summary>${reviewForm}</details>`
      : reviewForm) : null}
    ${submitted ? null
      : html`${checkpoint?.check ? html`<${PresubmitCheck} check=${checkpoint.check} />` : plan?.check ? html`<${PresubmitCheck} check=${plan.check} preview=${true} />` : null}${checkpointBlock}`}
    ${manual && !submitted ? html`<${ManualKit} job=${job} title="Apply by hand" />` : submitted ? null : html`<div class="action-row"><${Button} class="ghost small" icon="file" onClick=${() => setManual(true)}>Apply by hand instead</${Button}></div>`}
    ${finish}`;
}

// ---------------------------------------------------------------------------
export function StatusSelect({ job, id }) {
  const selectId = id || 'status-' + job.id;
  async function change(event) {
    const value = event.currentTarget.value;
    if (value === 'Applied') { event.currentTarget.value = job.status; openDialog({ type: 'confirm-submit', id: job.id }); return; }
    try { await api('jobs/update', { id: job.id, status: value }); toast(job.submittedAt && ['Apply', 'Evaluated'].includes(value) ? 'Tracker updated. The submitted record was cleared, so Plainhand can help with this application again.' : 'Tracker updated.'); refresh(); }
    catch (error) { event.currentTarget.value = job.status; toast(error.message, true); }
  }
  return html`<label class="visually-hidden" for=${selectId}>Status for ${job.company} ${job.title}</label><select class="compact-select" id=${selectId} value=${job.status} onChange=${change}>${STATUSES.map(s => html`<option value=${s}>${s}</option>`)}</select>`;
}

function timeline(job) {
  const entries = [];
  const add = (at, text, icon = 'check', day = false) => { if (at) entries.push({ at, text, icon, day }); };
  add(job.createdAt, 'Role saved', 'inbox');
  if (job.evaluation) add(job.evaluation.at || job.createdAt, `Evaluated ${job.evaluation.score}/5${job.evaluation.recommendation ? ' — ' + job.evaluation.recommendation : ''}`, 'spark');
  if (job.selected) add(job.selectedAt || job.createdAt, 'Chosen for application', 'flag');
  if (job.packet) add(job.packetAt || job.updatedAt || job.createdAt, 'Application packet prepared', 'file');
  if (job.review?.passed) add(job.reviewedAt || job.updatedAt || job.createdAt, 'Factual review passed', 'shield');
  if (job.factCheckOverride?.factCheckOverridden) add(job.factCheckOverride.at, 'You overrode the automated fact check', 'shield');
  if (job.approvedHash) add(job.approvedAt || job.updatedAt || job.createdAt, 'Packet approved for browser assistance', 'checkCircle');
  if (job.browserCheckpoint) add(job.browserCheckpoint.at || job.updatedAt || job.createdAt, 'Form progress saved', 'layers');
  for (const contact of job.record?.contacts || []) add(contact.addedAt, `Contact added: ${contact.name}${contact.role ? ', ' + contact.role : ''}`, 'user');
  for (const round of job.record?.interviews || []) add(round.date + 'T' + (round.time || '12:00') + ':00.000Z', `${round.stage} interview${round.time ? ' at ' + round.time : ''} (${round.status})`, 'calendar', true);
  for (const change of job.statusHistory || []) add(change.at, `${change.from || 'New'} → ${change.to}${change.reason === 'not-submitted' ? ' · you said it was not submitted' : ''}`, 'arrow');
  const KINDS = { 'thank-you': 'Thank-you note', 'check-in': 'Check-in', reply: 'Reply' };
  for (const note of job.followups || []) if (note.status === 'sent') add(note.sentAt, `${KINDS[note.kind] || 'Follow-up'} sent${note.channel ? ' by ' + note.channel : ''}`, 'send');
  return entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function RecordTab({ job }) {
  const record = job.record || {};
  const next = record.nextAction;
  const contacts = record.contacts || [], rounds = record.interviews || [];
  const [nextDraft, setNext, clearNext] = useDraft('next:' + job.id, { text: next?.text || '', due: next?.due || '' });
  const emptyRound = { stage: '', date: '', time: '', minutes: '', interviewer: '', status: 'scheduled', preparation: '', notes: '' };
  const [round, setRound, clearRound] = useDraft('round:' + job.id, emptyRound);
  const emptyContact = { name: '', role: '', type: 'recruiter', email: '', phone: '', linkedin: '', notes: '' };
  const [contact, setContact, clearContact] = useDraft('contact:' + job.id, emptyContact);
  const [roundOpen, setRoundOpen] = useDraft('round-open:' + job.id, false);
  const [contactOpen, setContactOpen] = useDraft('contact-open:' + job.id, false);
  const remove = (kind, entry, label) => html`<${IconButton} icon="trash" label=${'Remove ' + label} onClick=${async () => { try { await api('jobs/record/remove-' + kind, { id: job.id, entryId: entry.id }); toast(kind === 'contact' ? 'Contact removed.' : 'Interview round removed.'); refresh(); } catch (e) { toast(e.message, true); } }} />`;
  const fail = error => toast(error.message, true);
  const entries = timeline(job);
  return html`
    <p class="lead-text">What happened with this application, and what comes next. Recording an interview never changes the application status; set the status yourself.</p>
    ${job.evaluation ? html`<div class="status-row"><span>Tracker status</span><${StatusSelect} job=${job} id=${'record-status-' + job.id} /></div>` : null}
    <${Section} title="Next action" id="rec-next">
      ${next ? html`<div class="next-action"><${Icon} name="flag" /><div><strong>${next.text}</strong>${next.due ? html`<small>Due <${Day} iso=${next.due} /></small>` : html`<small>No due date</small>`}</div></div>` : html`<p class="muted-text">No next action recorded.</p>`}
      <form class="form-grid" onSubmit=${async e => { e.preventDefault(); try { await api('jobs/record/next-action', { id: job.id, text: nextDraft.text, due: nextDraft.due }); clearNext(); toast(nextDraft.text.trim() ? 'Next action saved.' : 'Next action cleared.'); refresh(); } catch (error) { fail(error); } }}>
        <${Field} form=${'next-' + job.id} name="nextText" label="What happens next?" placeholder="Send a thank-you note to the recruiter" value=${nextDraft.text} onInput=${v => setNext({ ...nextDraft, text: v })} />
        <${Field} form=${'next-' + job.id} name="nextDue" label="Due date" type="date" value=${nextDraft.due} onInput=${v => setNext({ ...nextDraft, due: v })} />
        <div class="form-footer full"><small>Shown in Follow-ups and the tracker notes. Save it empty to clear.</small><button type="submit" class="button small">Save next action</button></div>
      </form>
    </${Section}>
    <${FollowUps} job=${job} />
    <${Section} title="Interviews" id="rec-rounds">
      ${rounds.length ? html`<ul class="record-list">${rounds.map(r => html`<li key=${r.id}><span class=${'record-icon' + (r.status === 'completed' ? ' done' : '')}><${Icon} name=${r.status === 'completed' ? 'checkCircle' : 'calendar'} /></span>
        <div class="record-main"><strong>${r.stage}${r.time ? ' · ' + r.time : ''}${r.time && r.durationMinutes ? ' (' + r.durationMinutes + ' min)' : ''} · <${Day} iso=${r.date} weekday=${false} /></strong><p>${[r.interviewer && 'With ' + r.interviewer, r.preparation && 'Prep: ' + r.preparation, r.notes].filter(Boolean).join(' · ') || 'No notes yet.'}</p></div>
        <div class="record-tools"><label class="visually-hidden" for=${'round-' + r.id}>Status for ${r.stage} interview</label>
        <select class="compact-select" id=${'round-' + r.id} value=${r.status} onChange=${async e => { const el = e.currentTarget; try { await api('jobs/record/interview-status', { id: job.id, entryId: r.id, status: el.value }); toast('Interview round updated.'); refresh(); } catch (error) { el.value = r.status; fail(error); } }}>${['scheduled', 'completed', 'canceled'].map(v => html`<option value=${v}>${v[0].toUpperCase() + v.slice(1)}</option>`)}</select>
        ${remove('interview', r, r.stage + ' interview')}</div></li>`)}</ul>` : html`<p class="muted-text">No interview rounds recorded.</p>`}
      <${Disclosure} label="Add interview round" id=${'round-form-' + job.id} open=${roundOpen} onToggle=${() => setRoundOpen(!roundOpen)}>
        <form class="form-grid" onSubmit=${async e => { e.preventDefault(); try { await api('jobs/record/interview', { id: job.id, interview: { stage: round.stage, date: round.date, time: round.time, ...(round.time && Number(round.minutes) ? { durationMinutes: Number(round.minutes) } : {}), status: round.status, interviewer: round.interviewer, preparation: round.preparation, notes: round.notes } }); clearRound(); setRoundOpen(false); toast('Interview round added.'); refresh(); } catch (error) { fail(error); } }}>
          <${Field} form=${'round-' + job.id} name="stage" label="Stage" placeholder="Recruiter screen, technical, onsite…" required value=${round.stage} onInput=${v => setRound({ ...round, stage: v })} />
          <${Field} form=${'round-' + job.id} name="date" label="Date" type="date" required value=${round.date} onInput=${v => setRound({ ...round, date: v })} />
          <${Field} form=${'round-' + job.id} name="time" label="Time (optional)" type="time" value=${round.time} onInput=${v => setRound({ ...round, time: v })} />
          <${Field} form=${'round-' + job.id} name="minutes" label="Length in minutes (optional)" type="number" placeholder="60" value=${round.minutes || ''} onInput=${v => setRound({ ...round, minutes: v })} hint="Used for the calendar file. One hour when left empty." />
          <${Field} form=${'round-' + job.id} name="interviewer" label="Interviewer" placeholder="Optional" value=${round.interviewer} onInput=${v => setRound({ ...round, interviewer: v })} />
          <${Field} form=${'round-' + job.id} name="roundStatus" label="Status" value=${round.status} options=${[['scheduled', 'Scheduled'], ['completed', 'Completed'], ['canceled', 'Canceled']]} onInput=${v => setRound({ ...round, status: v })} />
          <${Field} form=${'round-' + job.id} name="preparation" label="Preparation" full placeholder="Topics, stories to use, or a prep link" value=${round.preparation} onInput=${v => setRound({ ...round, preparation: v })} />
          <${Field} form=${'round-' + job.id} name="roundNotes" label="Notes" area full placeholder="What was discussed, what to follow up on" value=${round.notes} onInput=${v => setRound({ ...round, notes: v })} />
          <div class="form-footer full"><small>Recording a round does not change the application status.</small><button type="submit" class="button primary small">Save interview round</button></div>
        </form>
      </${Disclosure}>
    </${Section}>
    <${InterviewPrep} job=${job} />
    <${Section} title="Contacts" id="rec-contacts">
      ${contacts.length ? html`<ul class="record-list">${contacts.map(c => html`<li key=${c.id}><span class="record-icon"><${Icon} name="user" /></span>
        <div class="record-main"><strong>${c.name}${c.role ? ' · ' + c.role : ''}</strong><p>${c.type}${c.email ? html` · <a href=${'mailto:' + c.email}>${c.email}</a>` : null}${c.phone ? ' · ' + c.phone : ''}${c.linkedin ? html` · <a href=${safeLink(c.linkedin)} target="_blank" rel="noreferrer">Profile</a>` : null}${c.notes ? ' · ' + c.notes : ''}</p></div>
        ${remove('contact', c, c.name)}</li>`)}</ul>` : html`<p class="muted-text">No contacts recorded.</p>`}
      <${Disclosure} label="Add contact" id=${'contact-form-' + job.id} open=${contactOpen} onToggle=${() => setContactOpen(!contactOpen)}>
        <form class="form-grid" onSubmit=${async e => { e.preventDefault(); try { await api('jobs/record/contact', { id: job.id, contact }); clearContact(); setContactOpen(false); toast('Contact added.'); refresh(); } catch (error) { fail(error); } }}>
          <${Field} form=${'contact-' + job.id} name="contactName" label="Name" placeholder="Who you spoke with" required value=${contact.name} onInput=${v => setContact({ ...contact, name: v })} />
          <${Field} form=${'contact-' + job.id} name="contactRole" label="Their role" placeholder="Technical recruiter" value=${contact.role} onInput=${v => setContact({ ...contact, role: v })} />
          <${Field} form=${'contact-' + job.id} name="contactType" label="Relationship" value=${contact.type} options=${['recruiter', 'hiring manager', 'interviewer', 'referral', 'other'].map(v => [v, v[0].toUpperCase() + v.slice(1)])} onInput=${v => setContact({ ...contact, type: v })} />
          <${Field} form=${'contact-' + job.id} name="contactEmail" label="Email" type="email" placeholder="Optional" value=${contact.email} onInput=${v => setContact({ ...contact, email: v })} />
          <${Field} form=${'contact-' + job.id} name="contactPhone" label="Phone" placeholder="Optional" value=${contact.phone} onInput=${v => setContact({ ...contact, phone: v })} />
          <${Field} form=${'contact-' + job.id} name="contactLinkedin" label="Profile link" type="url" placeholder="https://…" value=${contact.linkedin} onInput=${v => setContact({ ...contact, linkedin: v })} />
          <${Field} form=${'contact-' + job.id} name="contactNotes" label="Notes" full placeholder="How you met, what they said" value=${contact.notes} onInput=${v => setContact({ ...contact, notes: v })} />
          <div class="form-footer full"><small>Contacts stay on this computer and are never sent to your AI.</small><button type="submit" class="button primary small">Save contact</button></div>
        </form>
      </${Disclosure}>
    </${Section}>
    <${Section} title="Timeline" id="rec-timeline">
      ${entries.length ? html`<ol class="timeline">${entries.map((e, i) => html`<li key=${i}><span class="tl-dot"><${Icon} name=${e.icon} /></span><div><p>${e.text}</p><small>${e.day ? html`<${Day} iso=${e.at.slice(0, 10)} />` : ago(e.at)}</small></div></li>`)}</ol>` : html`<p class="muted-text">No activity recorded yet.</p>`}
    </${Section}>`;
}

// ---------------------------------------------------------------------------
export function ConfirmSubmissionDialog({ id }) {
  const job = store.state.jobs.find(j => j.id === id);
  // What Plainhand saw in the application window, to show next to the question.
  const [seen, setSeen] = useState(null);
  useEffect(() => { let stop = false; api('apply/status', { id }).then(r => { if (!stop) setSeen(r.confirmation); }).catch(() => {}); return () => { stop = true; }; }, [id]);
  if (!job) return null;
  return html`<${Dialog} title="Confirm your submission" size="sm" onClose=${closeDialog}>
    <p>Did you personally submit your application for <strong>${job.title}</strong> at <strong>${job.company}</strong> and see confirmation on the employer’s site?</p>
    ${seen ? html`<${Notice} tone="success" title="What Plainhand saw"><ul class="plain-list">${(seen.lines || []).map((line, i) => html`<li key=${i}>${line}</li>`)}${seen.applicationId ? html`<li>Application ID: <strong>${seen.applicationId}</strong></li>` : null}</ul><p class="muted-text">If you confirm, the submitted time is when Plainhand saw this.</p></${Notice}>` : null}
    <${Notice} tone="info">This only updates your tracker. Plainhand does not submit anything from this button. The application window is closed once you confirm.</${Notice}>
    <div class="dialog-actions"><${Button} class="ghost" data-autofocus onClick=${closeDialog}>Not yet</${Button}><${ActionButton} class="primary" icon="check" onClick=${async () => { await api('jobs/update', { id: job.id, status: 'Applied', confirmSubmitted: true }); closeDialog(); toast('Application recorded. Good luck with the next step.'); refresh(); }}>Yes, I submitted it</${ActionButton}></div>
  </${Dialog}>`;
}

// Taking back "I submitted" (pressed by mistake, or the form was never sent).
export function UnsubmitDialog({ id }) {
  const job = store.state.jobs.find(j => j.id === id);
  if (!job) return null;
  return html`<${Dialog} title="Take back “I submitted”" size="sm" onClose=${closeDialog}>
    <p>Did you not actually send your application for <strong>${job.title}</strong> at <strong>${job.company}</strong>?</p>
    <${Notice} tone="info">This puts the role back to “Apply”, clears the submitted record and lets Plainhand help with the form again. It changes nothing on the employer’s site. If you did send it, keep it as submitted and don’t apply twice.</${Notice}>
    <div class="dialog-actions"><${Button} class="ghost" data-autofocus onClick=${closeDialog}>Keep it as submitted</${Button}><${ActionButton} class="primary" icon="undo" onClick=${async () => { await api('jobs/unsubmit', { id: job.id }); closeDialog(); toast('Back to Apply. Nothing was sent by Plainhand.'); refresh(); }}>Yes, I haven’t submitted yet</${ActionButton}></div>
  </${Dialog}>`;
}
