// Fast-track first role: lets a brand-new local user go from zero to their first
// evaluated role in ~3 minutes (upload/paste resume + paste one job URL) without
// blocking on full master-resume calibration first. Full profile/story calibration
// remains available right after on Home & Profile.
import { html, useState, store, api, refresh, openJob, navigate, closeDialog, queueTask, aiConnected, toast, useDraft, recordStuckStep, Icon } from './core.mjs';
import { Dialog, Field, Notice } from './components.mjs';
import { fillEmptyContact } from './resume-contact.mjs';

import { usePosting, withScheme } from './jobs.mjs';

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read this file. Paste your resume text instead.'));
    reader.readAsDataURL(file);
  });
}

export function FastTrackDialog() {
  const state = store.state;
  const hasResume = Boolean(state.profile?.resume?.trim());
  const [draft, setDraft, clearDraft] = useDraft('fast-track', {
    name: state.profile?.name || '',
    resume: state.profile?.resume || '',
    contact: { email: state.profile?.email || '', phone: state.profile?.phone || '', location: state.profile?.location || '', links: state.profile?.links || '' },
    job: { url: '', company: '', title: '', location: '' },
    descriptionUrl: '',
    description: '',
  });
  const name = hasResume && state.profile.name?.trim() ? state.profile.name : draft.name ?? '';
  const resume = hasResume ? state.profile.resume : draft.resume ?? '';
  const contact = hasResume ? state.profile : draft.contact;
  const job = draft.job || { url: '', company: '', title: '', location: '' };
  const { url, company, title } = job;
  const descriptionUrl = draft.descriptionUrl || '';
  const description = draft.description || '';
  const patchDraft = patch => setDraft(prev => ({ ...prev, ...patch }));
  const setName = v => patchDraft({ name: v });
  const setResume = v => patchDraft({ resume: v });
  const setJob = v => setDraft(prev => ({ ...prev, job: typeof v === 'function' ? v(prev.job || { url: '', company: '', title: '', location: '' }) : v }));
  const setDescriptionUrl = v => patchDraft({ descriptionUrl: v });
  const setDescription = v => patchDraft({ description: v });
  const [uploadNote, setUploadNote] = useState('');
  const [lookupNote, setLookupNote] = useState('');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const { set, readPosting, resolvePosting, error, setError } = usePosting(job, setJob, setReading, setLookupNote);

  async function onUpload(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { recordStuckStep('fast-track', 'file_too_large'); setError('Choose a resume under 5 MB.'); return; }
    setBusy(true);
    setUploadNote('');
    try {
      const content = await readFileBase64(file);
      const result = await api('resume/import', { name: file.name, content });
      if (result.scan) {
        recordStuckStep('fast-track', 'resume_scan_needed');
        setError('This file looks like a scan or photo. Paste the text here or upload it from Profile so Plainhand can scan it.');
        return;
      }
      const text = result.text || '';
      const merged = fillEmptyContact({ name, ...contact }, text);
      patchDraft({
        name: merged.name || name,
        contact: { email: merged.email || contact.email, phone: merged.phone || contact.phone, location: merged.location || contact.location, links: merged.links || contact.links },
        resume: text,
      });
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      setUploadNote(words ? `Loaded ${file.name} (${words} words). Check your name and text below.` : `Loaded ${file.name}, but no text was found. Paste your resume text below.`);
      setError('');
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) { recordStuckStep('fast-track', 'missing_required_field'); setError('Enter your full name first.'); return; }
    if (!resume.trim()) { recordStuckStep('fast-track', 'missing_required_field'); setError('Upload or paste your resume first.'); return; }
    setBusy(true);
    try {
      const cur = await resolvePosting();
      if (!cur) return;
      if (description.trim() && descriptionUrl && descriptionUrl !== withScheme(cur.url)) {
        recordStuckStep('fast-track', 'mismatched_description');
        setError('The job link changed. Review the pasted description and confirm it belongs to this role.');
        return;
      }
      const profileChanged = !hasResume || name.trim() !== (state.profile?.name || '').trim() || resume.trim() !== (state.profile?.resume || '').trim();
      if (profileChanged) {
        const nextProfile = {
          ...state.profile,
          name: name.trim() || state.profile?.name || '',
          email: contact.email || state.profile?.email || '',
          phone: contact.phone || state.profile?.phone || '',
          location: contact.location || state.profile?.location || '',
          links: contact.links || state.profile?.links || '',
          resume: resume.trim(),
        };
        await api('profile', { profile: nextProfile, revision: store.state.revision });
        await refresh(true);
      }
      const created = await api('jobs', {
        url: withScheme(cur.url),
        company: cur.company.trim(),
        title: cur.title.trim(),
        location: cur.location.trim(),
        description: description.trim(),
      });
      clearDraft();
      closeDialog();
      await refresh(true);
      if (aiConnected(store.state)) {
        openJob(created.id, 'fit');
        try {
          await queueTask('evaluate', created.id);
        } catch (err) {
          toast(`Resume and role saved. Could not confirm evaluation. ${err.message} Check Activity or choose Evaluate fit to retry.`, true);
          return;
        }
        toast('Saved. Evaluating fit for your first role now — you can refine your full profile afterward.');
      } else {
        navigate('connections');
        toast('Resume and role saved. Connect your AI account to evaluate and tailor this role.');
      }
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  const connected = aiConnected(state);
  return html`<${Dialog} title="Try one job now" description="Start with your resume and one real posting. You can build out your full story and master resume afterward." onClose=${closeDialog}>
    <form class="form-grid" onSubmit=${submit}>
      ${!hasResume || !state.profile?.name?.trim() ? html`<${Field} form="ft" name="name" label="Full name" autocomplete="name" required full value=${name} onInput=${setName} />` : null}
      ${!hasResume ? html`
        <div class="field full">
          <label for="ft-file">Upload a resume (PDF, DOCX, or TXT)</label>
          <input id="ft-file" type="file" accept=".pdf,.docx,.txt,.md,application/pdf,text/plain" disabled=${busy} onChange=${onUpload} />
          ${uploadNote ? html`<small class="hint" role="status">${uploadNote}</small>` : null}
        </div>
        <${Field} form="ft" name="resume" label="Or paste your resume text" area full required value=${resume} onInput=${setResume} placeholder="Paste your resume text here…" />
      ` : html`<div class="full"><${Notice} tone="success">Your resume is already saved. Paste one job posting below to jump right in.</${Notice}></div>`}
      <${Field} form="ft" name="url" label="Job posting URL" autocomplete="url" placeholder="https://boards.greenhouse.io/… or jobs.lever.co/…" required full value=${url} onInput=${set('url')} onBlur=${readPosting} />
      <${Field} form="ft" name="company" label="Company" placeholder="Filled from link, or type it" value=${company} onInput=${set('company')} />
      <${Field} form="ft" name="title" label="Role" placeholder="Filled from link, or type it" value=${title} onInput=${set('title')} />
      <details class="full">
        <summary>Paste the job description (optional)</summary>
        <${Field} form="ft" name="description" label="Job description" area full value=${description} onInput=${text => { setDescription(text); setDescriptionUrl(withScheme(url)); setError(''); }} hint="If the posting requires sign-in or the link didn’t work, paste the full text here for the fit check." />
      </details>
      ${description.trim() && descriptionUrl && descriptionUrl !== withScheme(url) ? html`<div class="full notice tone-warn" role="alert">
        The link changed. Does the pasted job description belong to this role?
        <div class="action-row">
          <button type="button" class="button small" onClick=${() => { setDescriptionUrl(withScheme(url)); setError(''); }}>Keep description</button>
          <button type="button" class="button small" onClick=${() => { setDescription(''); setError(''); }}>Clear description</button>
        </div>
      </div>` : null}
      <small class="full hint posting-status" role="status">${reading ? 'Reading the posting…' : lookupNote || 'Check the company and role before you save.'}</small>
      ${error && html`<div class="full notice tone-danger" role="alert">${error}</div>`}
      <div class="form-footer full">
        <small>${connected ? 'Saves both and starts a fit evaluation. Nothing is ever submitted.' : 'Saves both and takes you to Connections to link your AI.'}</small>
        <button type="submit" class="button primary" disabled=${busy}>${busy ? 'Saving…' : connected ? 'Save & evaluate' : 'Save & connect AI'}<${Icon} name="arrow" /></button>
      </div>
    </form>
  </${Dialog}>`;
}
