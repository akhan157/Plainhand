// Fast-track first role: lets a brand-new local user go from zero to their first
// evaluated role in ~3 minutes (upload/paste resume + paste one job URL) without
// blocking on full master-resume calibration first. Full profile/story calibration
// remains available right after on Home & Profile.
import { html, useState, useRef, store, api, refresh, openJob, navigate, closeDialog, queueTask, aiConnected, toast, Icon } from './core.mjs';
import { Dialog, Field, Notice } from './components.mjs';
import { fillEmptyContact } from './resume-contact.mjs';

const withScheme = value => {
  const text = String(value || '').trim();
  return text && !/^[a-z][a-z0-9+.-]*:/i.test(text) ? `https://${text}` : text;
};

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
  const [name, setName] = useState(state.profile?.name || '');
  const [resume, setResume] = useState(state.profile?.resume || '');
  const [contact, setContact] = useState({ email: state.profile?.email || '', phone: state.profile?.phone || '', location: state.profile?.location || '', links: state.profile?.links || '' });
  const [url, setUrl] = useState('');
  const [company, setCompany] = useState('');
  const [title, setTitle] = useState('');
  const [location, setLocation] = useState('');
  const [lookupNote, setLookupNote] = useState('');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const pendingLookup = useRef(null);
  const latestJob = useRef({ url: '', company: '', title: '', location: '' });
  latestJob.current = { url, company, title, location };

  async function onUpload(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('Choose a resume under 5 MB.', true); return; }
    setBusy(true);
    try {
      const content = await readFileBase64(file);
      const result = await api('resume/import', { name: file.name, content });
      if (result.scan) {
        toast('This file looks like a scan or photo. Upload it from Profile so Plainhand can scan it.', true);
        return;
      }
      const text = result.text || '';
      const merged = fillEmptyContact({ name, ...contact }, text);
      setName(merged.name || name);
      setContact({ email: merged.email || contact.email, phone: merged.phone || contact.phone, location: merged.location || contact.location, links: merged.links || contact.links });
      setResume(text);
      toast('Resume text loaded. Check it, add a job link below, and click Save & start.');
    } catch (error) { toast(error.message, true); }
    finally { setBusy(false); }
  }

  function readPosting() {
    const link = latestJob.current.url.trim();
    if (!link || (latestJob.current.company.trim() && latestJob.current.title.trim())) return pendingLookup.current;
    setReading(true);
    setLookupNote('');
    const run = (async () => {
      try {
        const found = await api('jobs/lookup', { url: withScheme(link) });
        if (found.found) {
          if (!latestJob.current.company.trim() && found.company) setCompany(found.company);
          if (!latestJob.current.title.trim() && found.title) setTitle(found.title);
          if (!latestJob.current.location.trim() && found.location) setLocation(found.location);
          latestJob.current = {
            url: link,
            company: latestJob.current.company.trim() || found.company || '',
            title: latestJob.current.title.trim() || found.title || '',
            location: latestJob.current.location.trim() || found.location || '',
          };
          setLookupNote('Company and role filled in from the posting.');
        } else {
          setLookupNote('Could not read the company and role automatically. Type them in.');
        }
      } catch {
        setLookupNote('Could not read the company and role automatically. Type them in.');
      } finally {
        setReading(false);
        if (pendingLookup.current === run) pendingLookup.current = null;
      }
    })();
    pendingLookup.current = run;
    return run;
  }

  async function submit(event) {
    event.preventDefault();
    if (!resume.trim()) { toast('Upload or paste your resume first.', true); return; }
    setBusy(true);
    try {
      if (pendingLookup.current) await pendingLookup.current;
      const cur = latestJob.current;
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
        description: '',
      });
      closeDialog();
      await refresh(true);
      if (aiConnected(store.state)) {
        openJob(created.id, 'fit');
        queueTask('evaluate', created.id);
        toast('Saved. Evaluating fit for your first role now — you can refine your full profile afterward.');
      } else {
        navigate('connections');
        toast('Resume and role saved. Connect your AI account to evaluate and tailor this role.');
      }
    } catch (error) {
      toast(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  const connected = aiConnected(state);
  return html`<${Dialog} title="Try one job now" description="Start with your resume and one real posting. You can build out your full story and master resume afterward." onClose=${closeDialog}>
    <form class="form-grid" onSubmit=${submit}>
      ${!hasResume ? html`
        <${Field} form="ft" name="name" label="Full name" autocomplete="name" required full value=${name} onInput=${setName} />
        <div class="field full">
          <label for="ft-file">Upload a resume (PDF, DOCX, or TXT)</label>
          <input id="ft-file" type="file" accept=".pdf,.docx,.txt,.md,application/pdf,text/plain" disabled=${busy} onChange=${onUpload} />
        </div>
        <${Field} form="ft" name="resume" label="Or paste your resume text" area full required value=${resume} onInput=${setResume} placeholder="Paste your resume text here…" />
      ` : html`<div class="full"><${Notice} tone="success">Your resume is already saved. Paste one job posting below to jump right in.</${Notice}></div>`}
      <${Field} form="ft" name="url" label="Job posting URL" autocomplete="url" placeholder="https://boards.greenhouse.io/… or jobs.lever.co/…" required full value=${url} onInput=${setUrl} onBlur=${readPosting} hint=${reading ? 'Reading the posting…' : lookupNote} />
      <${Field} form="ft" name="company" label="Company" placeholder="Filled from link, or type it" value=${company} onInput=${setCompany} />
      <${Field} form="ft" name="title" label="Role" placeholder="Filled from link, or type it" value=${title} onInput=${setTitle} />
      <div class="form-footer full">
        <small>${connected ? 'Saves both and starts a fit evaluation. Nothing is ever submitted.' : 'Saves both and takes you to Connections to link your AI.'}</small>
        <button type="submit" class="button primary" disabled=${busy}>${busy ? 'Saving…' : connected ? 'Save & evaluate' : 'Save & connect AI'}<${Icon} name="arrow" /></button>
      </div>
    </form>
  </${Dialog}>`;
}
