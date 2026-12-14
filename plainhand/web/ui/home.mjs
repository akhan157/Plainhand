import { CloudProgress, CloudChatCard } from './onboarding.mjs';
// Home: a briefing computed from the workspace (no model call), the assistant
// thread when the agent engine is available, and a compact list of roles.
import { html, useRef, useState, store, api, refresh, toast, openJob, openDialog, navigate, queueTask, update, aiConnected, Icon, ago, Day, relativeDay, daysUntil, todayISO, plural, ACTIVE, SUBMITTED, TASK_TITLES } from './core.mjs';
import { Button, ActionButton, PageHeading, Card, Pill, HostedBetaNotice } from './components.mjs';
import { TaskCard } from './conversation.mjs';
import { JobList } from './jobs.mjs';
import { AssistantThread, AssistantLocked, agentAvailable, profileMissing } from './agent.mjs';
import { demoState } from './demo.mjs';
import { setupChecklist, skipFormatChoice } from './profile-progress.mjs';

const BRIEF_LIMIT = 4;
const label = job => `${job.company} — ${job.title}`;

// Latest task per kind and job, so an old failure that was since retried
// successfully does not keep asking for attention.
function latestTasks(tasks) {
  const latest = new Map();
  for (const task of tasks) {
    const key = task.kind + ':' + (task.jobId || '');
    const seen = latest.get(key);
    if (!seen || String(task.createdAt) > String(seen.createdAt)) latest.set(key, task);
  }
  return [...latest.values()];
}

export function briefing(state) {
  const items = [];
  const jobs = new Map(state.jobs.map(j => [j.id, j]));
  const runningFor = (kind, id) => state.tasks.some(t => ACTIVE.includes(t.status) && t.kind === kind && t.jobId === id);
  for (const f of state.followUps || []) {
    const job = jobs.get(f.jobId);
    if (!job) continue;
    if (f.action) {
      const n = daysUntil(f.due);
      if (f.due && !f.overdue && !f.dueToday && n > 7) continue;
      items.push({ key: 'f-' + job.id, rank: f.overdue ? 0 : f.dueToday ? 1 : f.due ? 3 : 6, tone: f.overdue ? 'danger' : f.dueToday ? 'warn' : 'neutral', icon: 'flag',
        title: f.action, meta: html`${label(job)} · ${f.due ? html`${f.overdue ? 'Overdue since ' : 'Due '}<${Day} iso=${f.due} /> (${relativeDay(f.due)})` : 'No due date'}`,
        badge: f.overdue ? ['danger', 'Overdue'] : f.dueToday ? ['warn', 'Today'] : null,
        action: { label: 'Open record', run: () => openJob(job.id, 'record') } });
    } else {
      items.push({ key: 'f-' + job.id, rank: 7, tone: 'neutral', icon: 'clock', title: `Set a next step for ${job.company}`,
        meta: `${job.status} · last change ${ago(f.last)} · no next action set`, action: { label: 'Open record', run: () => openJob(job.id, 'record') } });
    }
  }
  for (const task of latestTasks(state.tasks)) {
    if (!['failed', 'interrupted'].includes(task.status)) continue;
    if (task.jobId && !jobs.has(task.jobId)) continue;
    const job = jobs.get(task.jobId);
    items.push({ key: 't-' + task.id, rank: 1, tone: 'danger', icon: 'alert', title: `${TASK_TITLES[task.kind] || task.kind} ${task.status === 'interrupted' ? 'was stopped' : 'did not finish'}${job ? ' · ' + job.company : ''}`,
      meta: task.message, action: { label: 'Try again', icon: 'refresh', run: () => queueTask(task.kind, task.jobId, { ...task.input, retryOf: task.id }) },
      secondary: job ? { label: 'Open role', run: () => openJob(job.id, task.kind === 'prepare' ? 'packet' : 'fit') } : null });
  }
  const today = todayISO();
  for (const job of state.jobs) {
    for (const round of job.record?.interviews || []) {
      const n = daysUntil(round.date);
      if (round.status !== 'scheduled' || round.date < today || n > 14) continue;
      items.push({ key: 'i-' + round.id, rank: n <= 1 ? 1 : 2, tone: n <= 1 ? 'warn' : 'info', icon: 'calendar', title: `${round.stage}${round.interviewer ? ' with ' + round.interviewer : ''}`,
        meta: html`${label(job)} · <${Day} iso=${round.date} /> (${relativeDay(round.date)})`, action: { label: 'Prepare', run: () => openJob(job.id, 'record') } });
    }
    if (SUBMITTED.includes(job.status) || job.submittedAt) continue;
    if (job.packet) {
      if (job.stale) items.push({ key: 'p-' + job.id, rank: 4, tone: 'warn', icon: 'refresh', title: `Refresh the packet for ${job.company}`, meta: 'Your profile or the role changed after it was prepared. Re-evaluate and prepare again.', action: { label: 'Open packet', run: () => openJob(job.id, 'packet') } });
      else if (job.packet.questions?.length) items.push({ key: 'p-' + job.id, rank: 3, tone: 'warn', icon: 'edit', title: `Answer ${plural(job.packet.questions.length, 'question')} for ${job.company}`, meta: job.packet.questions[0], action: { label: 'Answer', run: () => openJob(job.id, 'fit') } });
      else if (!job.approvedHash) items.push({ key: 'p-' + job.id, rank: 3, tone: 'accent', icon: 'file', title: `Review the packet for ${job.company}`, meta: `${job.title} · resume, cover letter and answers are ready to read`, action: { label: 'Review', run: () => openJob(job.id, 'packet') } });
      else items.push({ key: 'p-' + job.id, rank: 5, tone: 'success', icon: 'checkCircle', title: `Ready to apply at ${job.company}`, meta: 'Packet approved. Open form assistance or apply manually, then confirm when you have submitted.', action: { label: 'Continue', run: () => openJob(job.id, 'apply') } });
    } else if (job.review && !job.review.passed && !runningFor('prepare', job.id)) {
      items.push({ key: 'p-' + job.id, rank: 2, tone: 'danger', icon: 'alert', title: `Factual review blocked ${job.company}`, meta: job.factCheck ? 'Read the flagged draft. Add evidence and prepare again, or keep it if you checked every flagged line.' : 'Add evidence or corrections, then prepare again.', action: { label: 'Open', run: () => openJob(job.id, 'packet') } });
    } else if (job.selected && job.evaluation && !runningFor('prepare', job.id)) {
      items.push({ key: 's-' + job.id, rank: 5, tone: 'info', icon: 'file', title: `Prepare your application for ${job.company}`, meta: `${job.title} · selected, fit ${job.evaluation.score}/5`, action: { label: 'Open role', run: () => openJob(job.id, 'fit') } });
    }
  }
  const unevaluated = state.jobs.filter(j => !j.evaluation && !runningFor('evaluate', j.id) && !SUBMITTED.includes(j.status));
  if (unevaluated.length === 1) {
    const job = unevaluated[0];
    items.push({ key: 'e-' + job.id, rank: 6, tone: 'neutral', icon: 'spark', title: `Evaluate ${job.title}`, meta: `${job.company} · saved ${ago(job.createdAt)}`, action: { label: 'Open role', run: () => openJob(job.id, 'fit') } });
  } else if (unevaluated.length > 1) {
    items.push({ key: 'e-many', rank: 6, tone: 'neutral', icon: 'spark', title: `${unevaluated.length} roles are waiting for evaluation`, meta: unevaluated.slice(0, 3).map(j => j.company).join(', ') + (unevaluated.length > 3 ? '…' : ''), action: { label: 'View roles', run: () => navigate('jobs') } });
  }
  const missing = profileMissing(state);
  if (missing.length && state.profile.resume) items.push({ key: 'profile', rank: 4, tone: 'accent', icon: 'brain', title: 'Finish your profile', meta: `Still missing: ${missing.join(', ')}. You can tell Plainhand in conversation.`, action: { label: 'Open profile', run: () => navigate('profile') } });
  const proposed = (state.corrections || []).filter(c => c.status === 'proposed');
  if (proposed.length) items.push({ key: 'corrections', rank: 4, tone: 'accent', icon: 'edit', title: `${plural(proposed.length, 'correction')} awaiting your approval`, meta: proposed[0].question, action: { label: 'Review', run: () => navigate('workspace') } });
  if (state.understanding && !state.understanding.approved) items.push({ key: 'understanding', rank: 4, tone: 'accent', icon: 'brain', title: 'Review how Plainhand sees you', meta: 'A new understanding is ready. Approve it only if it reflects you.', action: { label: 'Review', run: () => navigate('profile') } });
  // Items from feature modules (campaigns, follow-ups, insights), computed on the server.
  for (const [i, item] of (state.featureAttention || []).entries()) {
    const job = item.jobId ? jobs.get(item.jobId) : null;
    const area = item.kind.split('-')[0];
    const toRecord = area === 'followup' || item.kind.startsWith('interview-prep-');
    const go = area === 'campaign' ? { label: 'Open campaigns', run: () => navigate('campaigns') }
      : area === 'insights' ? { label: 'Open insights', run: () => navigate('insights') }
      : area === 'inbox' ? { label: 'Review email', run: () => navigate('applications') }
      : job ? { label: toRecord ? 'Open record' : 'Open role', run: () => openJob(job.id, toRecord ? 'record' : 'fit') } : null;
    if (!go) continue;
    const failing = /fail/.test(item.kind), quiet = /paused/.test(item.kind);
    items.push({ key: `x-${item.kind}-${item.jobId || i}`, rank: failing ? 2 : quiet ? 8 : 4, tone: failing ? 'danger' : quiet ? 'neutral' : 'accent',
      icon: area === 'campaign' ? 'layers' : area === 'insights' ? 'star' : area === 'followup' ? 'send' : area === 'inbox' ? 'inbox' : item.kind.startsWith('interview-prep-') ? 'calendar' : 'flag', title: item.text, meta: job ? label(job) : '', action: go });
  }
  return items.sort((a, b) => a.rank - b.rank);
}

function BriefingItem({ item }) {
  return html`<li class=${'brief-item tone-' + item.tone}>
    <span class="brief-icon"><${Icon} name=${item.icon} /></span>
    <div class="brief-main"><strong>${item.title}</strong><p>${item.meta}</p></div>
    ${item.badge ? html`<${Pill} tone=${item.badge[0]}>${item.badge[1]}</${Pill}>` : null}
    <div class="brief-actions">${item.secondary ? html`<${Button} class="ghost small" onClick=${item.secondary.run}>${item.secondary.label}</${Button}>` : null}<${ActionButton} class="small" icon=${item.action.icon} onClick=${item.action.run}>${item.action.label}</${ActionButton}></div>
  </li>`;
}

// The profile steps are the ones the Profile page and the side card count, from the same
// list (profile-progress.mjs), so "5 of 5" is the same number everywhere. Connecting an AI
// account and adding a role are the two steps around the profile; they are listed here and
// counted on their own, never folded into the profile's total.
const PROFILE_STEP_HELP = {
  basics: ['Add your basics and resume', 'Upload or paste your resume; add your own resume PDF to keep its format.', 'Open profile'],
  format: ['Choose your resume format', 'Optional: upload your own resume PDF so every document looks like yours.', 'Open profile'],
  story: ['Tell your story', 'Talk about projects and jobs you’re proud of. Plainhand keeps your words.', 'Start talking'],
  understanding: ['Check how Plainhand sees you', 'Plainhand sums up your strengths and voice. Approve it only if it’s right.', 'Open profile'],
  standard: ['Approve your master resume', 'Everything you have done, in wording you approve. Each application picks from it.', 'Open profile'],
};
// Mobile Safari can deliver a complete tap without a compatibility click.
// Only the first-job dialog needs this. Leave scrolling and long presses alone.
function FirstJobButton({ action, label }) {
  const contact = useRef(null);
  const pending = useRef(null);
  function cancel() {
    clearTimeout(pending.current);
    contact.current = null;
  }
  function activate() {
    cancel();
    action();
  }
  function start(event) {
    cancel();
    const touch = event.touches[0];
    contact.current = event.touches.length === 1
      ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, time: event.timeStamp }
      : null;
  }
  function withinTap(touch) {
    const point = contact.current;
    return point && touch?.identifier === point.id &&
      Math.hypot(touch.clientX - point.x, touch.clientY - point.y) <= 10;
  }
  function move(event) {
    if (event.touches.length !== 1 || !withinTap(event.touches[0])) cancel();
  }
  function end(event) {
    const touch = event.changedTouches[0];
    const tap = !event.touches.length && event.changedTouches.length === 1 &&
      withinTap(touch) && event.timeStamp - contact.current.time < 500;
    cancel();
    if (!tap || event.defaultPrevented) return;
    const button = event.currentTarget;
    const { clientX, clientY } = touch;
    const stillOnButton = () => button.contains(document.elementFromPoint(clientX, clientY));
    if (!stillOnButton()) return;
    // The usual click cancels this timer. Never open after a route change,
    // scroll away, or another dialog taking focus.
    pending.current = setTimeout(() => {
      if (button.isConnected && !store.dialog && stillOnButton()) activate();
    }, 450);
  }
  return html`<${Button} class="primary" iconEnd="arrow" onClick=${activate}
    onTouchStart=${start} onTouchMove=${move} onTouchCancel=${cancel} onTouchEnd=${end}>${label}</${Button}>`;
}

function SetupSteps({ state }) {
  const list = setupChecklist(state, { skipFormat: skipFormatChoice(), aiUsable: aiConnected(state) });
  const own = {
    connect: { title: 'Connect your AI account', text: 'ChatGPT, Claude or a Google account. No AI yet? Connections shows what to get.', action: () => navigate('connections'), label: 'Connect' },
    job: { title: 'Add a role you like', text: 'Paste a job link, or follow a company’s job board.', action: () => openDialog({ type: 'add-job' }), label: 'Add a job' },
  };
  const steps = list.steps.map(step => {
    const base = own[step.key] || { title: PROFILE_STEP_HELP[step.key][0], text: PROFILE_STEP_HELP[step.key][1], label: PROFILE_STEP_HELP[step.key][2], action: () => navigate('profile') };
    const text = step.key === 'basics' && step.hasResume && step.missingPreferences?.length
      ? `Resume saved. Add your ${step.missingPreferences.join(' and ')} before preparing documents.`
      : base.text;
    return { ...step, ...base, text };
  });
  const connected = aiConnected(state);
  const job = state.jobs.length === 1 ? state.jobs[0] : null;
  const starting = !state.jobs.length;
  const needsResume = !state.profile.name || !state.profile.resume;
  const firstRole = job && !job.packet && !job.submittedAt && !SUBMITTED.includes(job.status) && !state.tasks.some(t => t.jobId === job.id && ACTIVE.includes(t.status));
  const basicsStep = list.steps.find(s => s.key === 'basics');
  const missingPrefs = basicsStep?.missingPreferences || [];
  const evalStale = Boolean(job?.fitStale) || Boolean(job?.evaluation && job.contextHash && state.contextHash && job.contextHash !== state.contextHash);
  const step = starting ? 0 : needsResume ? 0 : !connected ? 1 : 2;
  const next = starting
    ? { title: 'Check your fit for one job', text: state.profile.resume ? 'Your resume is saved. Add a job link to see how your experience matches.' : 'Bring your resume and a job link. See where your experience matches and what the employer may still want to know.', label: 'Try one job now', action: () => openDialog({ type: 'fast-track' }) }
    : needsResume ? { title: 'Add your resume', text: 'Your job is saved. Add your name and resume so Plainhand can compare your experience with the posting.', label: 'Open profile', action: () => navigate('profile') }
    : !connected ? { title: 'Connect your AI account', text: 'Your resume and job are saved. Connect an account, then return here to check your fit.', label: 'Connect an account', action: () => navigate('connections') }
    : job?.evaluation && job.selected && missingPrefs.length
      ? { title: 'Finish your profile to prepare', text: `${label(job)} is selected. Add your ${missingPrefs.join(' and ')} so Plainhand can prepare tailored documents.`, label: 'Complete profile', action: () => { update({ returnJobId: job.id }); navigate('profile'); } }
    : job?.evaluation && job.selected && evalStale
      ? { title: 'Refresh your fit check', text: `Your profile changed after ${label(job)} was evaluated. Run Evaluate again before preparing documents.`, label: 'Open role', action: () => openJob(job.id, 'fit') }
    : job?.evaluation && job.selected
      ? { title: 'Prepare your application', text: `${label(job)} is selected. Generate your tailored resume, cover letter and answers to review.`, label: 'Open role to prepare', action: () => openJob(job.id, 'fit') }
    : { title: job?.evaluation ? 'Review your fit' : 'Check your fit', text: job ? label(job) : '', label: job?.evaluation ? 'Review fit' : 'Open role to evaluate', action: () => openJob(job.id, 'fit') };
  return html`<section class="card setup-guide" aria-labelledby="setup-title">
    ${starting || firstRole ? html`<div class="setup-start">
      <div>
        <h2 id="setup-title">${next.title}</h2>
        <p>${next.text}</p>
        <div class="action-row">
          ${starting ? html`<${FirstJobButton} action=${next.action} label=${next.label} />`
            : html`<${Button} class="primary" iconEnd="arrow" onClick=${next.action}>${next.label}</${Button}>`}
          ${starting && !state.profile.resume ? html`<${Button} class="ghost" onClick=${startDemo}>Take a look around</${Button}>` : null}
        </div>
      </div>
      <ol class="setup-path" aria-label="Your first fit check">
        ${['Resume and job link', 'Connect an AI account', 'Review your fit'].map((text, i) => {
          const done = i === 0 ? !starting && !needsResume : i === 1 ? connected : !!job?.evaluation;
          return html`<li key=${text} aria-current=${i === step ? 'step' : undefined}><span aria-hidden="true">${done ? html`<${Icon} name="check" />` : i + 1}</span>${text}${done ? html`<span class="sr"> complete</span>` : null}</li>`;
        })}
      </ol>
    </div>` : html`<h2 id="setup-title">Get set up</h2>`}
    <details class="setup-more">
      <summary>Full setup checklist <span>${`Your profile: ${list.profileDone} of ${list.profileTotal} done.`}</span></summary>
    <ol class="setup-steps">${steps.map((s, n) => html`<li key=${s.key} class=${s.done ? 'done' : ''}>
      <span class="step-no" aria-hidden="true">${s.done ? html`<${Icon} name="check" />` : n + 1}</span>
      <div><strong>${s.title}${s.optional ? ' (optional)' : ''}</strong><p>${s.done ? 'Done' : s.text}</p></div>
      ${!s.done ? html`<${Button} class="small" onClick=${s.action} aria-label=${s.label + ': ' + s.title}>${s.label}</${Button}>` : null}
    </li>`)}</ol>
    </details>
  </section>`;
}

export function startDemo() {
  update(s => ({ live: s.state, demo: true, state: demoState(), focus: null, view: 'home' }));
  if (location.hash.slice(1) !== 'home') location.hash = 'home';
  window.scrollTo(0, 0);
}

export function HomePage() {
  const state = store.state;
  const [filter, setFilter] = useState('all');
  const [allItems, setAllItems] = useState(false);
  const first = state.profile.name?.trim().split(/\s+/)[0];
  const items = briefing(state);
  const running = state.tasks.filter(t => ACTIVE.includes(t.status));
  const setupNeeded = setupChecklist(state, { skipFormat: skipFormatChoice(), aiUsable: aiConnected(state) }).needed;
  const firstVisit = !state.cloud && !store.demo && !state.jobs.length;
  const counts = {
    roles: state.jobs.length,
    selected: state.jobs.filter(j => j.selected && !SUBMITTED.includes(j.status)).length,
    review: state.jobs.filter(j => j.packet && !j.approvedHash && !j.stale && !SUBMITTED.includes(j.status)).length,
    applied: state.jobs.filter(j => SUBMITTED.includes(j.status)).length,
  };
  const date = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return html`
    <${PageHeading} eyebrow=${date} title=${first ? `Welcome back, ${first}.` : 'Your next chapter starts here.'}
      subtitle=${firstVisit ? 'Start with a job you’re curious about. You decide whether to apply.' : items.length || running.length ? `${plural(items.length + running.length, 'thing')} ${items.length + running.length === 1 ? 'needs' : 'need'} your attention.` : first ? 'You’re all caught up. Nothing needs you right now.' : 'Set up Plainhand, then Plainhand keeps track of what needs you.'}
      actions=${html`<${Button} class=${firstVisit ? 'ghost' : 'primary'} icon="plus" onClick=${() => openDialog({ type: 'add-job' })}>Add a job</${Button}>`} />
    ${state.jobs.length ? html`<ul class="summary-strip" aria-label="Your summary">
      <li><strong>${counts.roles}</strong> ${counts.roles === 1 ? 'role' : 'roles'}</li><li><strong>${counts.selected}</strong> selected</li><li><strong>${counts.review}</strong> to review</li><li><strong>${counts.applied}</strong> submitted, confirmed by you</li></ul>` : null}
    ${state.cloud ? html`<${HostedBetaNotice} confirmed=${state.backupsConfirmed === true} /><${CloudProgress} />` : setupNeeded ? html`<${SetupSteps} state=${state} />` : null}
    ${setupNeeded && !items.length && !running.length && !agentAvailable() ? null : html`<section class="card briefing" aria-labelledby="briefing-title">
      <header class="card-head"><div class="card-title"><span class="card-icon"><span class="brand-mark small" aria-hidden="true">p</span></span><div><h2 id="briefing-title">Today’s briefing</h2><p>Worked out from your saved work: follow-ups, tasks, reviews and interviews.</p></div></div></header>
      ${running.map(task => html`<${TaskCard} key=${task.id} task=${task} onCancel=${async () => { await api('tasks/cancel', { id: task.id }); toast('Cancellation requested. Saved work is preserved.'); refresh(); }} />`)}
      ${items.length ? html`<ul class="brief-list">${(allItems ? items : items.slice(0, BRIEF_LIMIT)).map(item => html`<${BriefingItem} key=${item.key} item=${item} />`)}</ul>
        ${items.length > BRIEF_LIMIT ? html`<div class="list-more"><${Button} class="ghost small" icon=${allItems ? 'chevronDown' : 'plus'} aria-expanded=${allItems ? 'true' : 'false'} onClick=${() => setAllItems(!allItems)}>${allItems ? 'Show fewer' : `Show ${items.length - BRIEF_LIMIT} more`}</${Button}></div>` : null}`
        : !running.length ? html`<div class="brief-empty"><${Icon} name="checkCircle" /><div><strong>Nothing needs you right now.</strong><p>${state.jobs.length ? 'New follow-ups, reviews and interviews will show up here.' : 'Add a role to get started. Overdue follow-ups, finished tasks and packets to review will show up here.'}</p></div></div>` : null}
    </section>`}
    ${state.cloud ? html`<${CloudChatCard} />` : store.demo || (firstVisit && !agentAvailable()) ? null : agentAvailable() ? html`<${AssistantThread} />` : html`<${AssistantLocked} />`}
    ${state.jobs.length ? html`<${Card} title="Your roles" icon="briefcase" id="home-roles-title" actions=${html`<a class="button ghost small" href="#jobs">All jobs<${Icon} name="arrow" /></a>`}>
      <${JobList} jobs=${state.jobs} filter=${filter} setFilter=${setFilter} query="" limit=${6} />
    </${Card}>` : null}`;
}
