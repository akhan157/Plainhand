// The in-app fill flow for the Plainhand Android app, kept free of UI imports so it
// runs under Node tests. native-fill.mjs is the Apply tab around it.
//
// It never submits: the page helper refuses submit controls, and the candidate taps
// the employer's Submit button themselves.
export const nativeBrowser = (win = globalThis) => {
  const cap = win.Capacitor;
  if (!cap?.isNativePlatform?.() || !cap.isPluginAvailable?.('ApplicationBrowser')) return null;
  return cap.Plugins?.ApplicationBrowser || null;
};

// The plan API takes these field types, keyed by the page helper's field id.
const PLAN_TYPES = new Set(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'checkbox', 'file', 'select-one', 'combobox', 'radio']);
export const planFields = fields => fields.filter(field => PLAN_TYPES.has(field.type))
  .map(({ id, label, type, required, options, maxLength, sectionContext }) => ({
    key: id, label, type, required, options, maxLength, ...(sectionContext && { sectionContext }),
  }));

// Application forms that employers embed from these hosts are opened directly,
// because the in-app browser can only fill the page's own frame.
const FORM_HOSTS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workday\.com|smartrecruiters\.com|workable\.com|recruitee\.com|icims\.com|jobvite\.com|bamboohr\.com)$/i;
export function embeddedForm(frames = []) {
  for (const src of frames) {
    try { const url = new URL(src); if (url.protocol === 'https:' && FORM_HOSTS.test(url.hostname)) return url.href; } catch {}
  }
  return null;
}

export async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const REASONS = {
  sensitive: 'yours to answer', 'no-answer': 'no saved answer', document: 'attach it yourself', changed: 'the form changed',
  'kept-yours': 'kept what was there', 'no-match': 'no matching option', refused: 'left alone',
};

// One fill of the page showing in the in-app browser, for the role it was opened for.
// deps: { browser, post(path, data), file(jobId, kind) → Blob }. Returns a summary.
export async function fillOpenPage(jobId, { browser, post, file }) {
  const status = (text, busy = false) => browser.setStatus({ text, busy });
  await status('Reading the form…', true);
  const { value: read } = await browser.read();
  if (!read?.fields?.length) {
    const form = embeddedForm(read?.frames);
    if (form) {
      await browser.navigate({ url: form });
      await status('Opened the application form itself. Tap Fill again when it shows.');
      return { opened: form };
    }
    await status('No application form on this page yet. Open the form (often “Apply”), then tap Fill.');
    return { empty: true };
  }
  // A page that belongs to a different saved role must never get this role's answers.
  const { match } = await post('app-fill/match', { url: read.url });
  if (match && match.jobId !== jobId) {
    await status(`This page is your ${match.company} application, not this one. Open it from that role.`);
    return { wrongRole: match };
  }
  const plan = await post('app-fill/plan', { jobId, fields: planFields(read.fields) });
  const files = {};
  if (plan.files?.resume) files.resume = { name: 'resume.pdf', base64: await toBase64(await file(jobId, 'resume')) };
  if (plan.files?.cover) files.cover = { name: 'cover-letter.pdf', base64: await toBase64(await file(jobId, 'cover')) };
  await status('Filling your approved answers…', true);
  const fields = read.fields.filter(field => plan.answers[field.id] !== undefined);
  const { value: result } = await browser.fill({ request: { fields, answers: plan.answers, identity: plan.identity, files } });
  const labelOf = key => read.fields.find(field => field.id === key)?.label || key;
  const summary = {
    at: new Date().toISOString(), url: read.url, company: plan.company, title: plan.title,
    filled: (result?.filled || []).map(item => ({ label: item.label, value: plan.answers[item.id] })),
    skipped: (result?.skipped || []).map(item => ({ label: item.label, reason: REASONS[item.reason] || item.reason })),
    failed: (result?.failed || []).map(item => ({ label: item.label })),
    left: (plan.left || []).map(item => ({ label: item.label || labelOf(item.key), required: !!item.required, text: item.text || '' })),
  };
  const yours = summary.left.length + summary.failed.length;
  await status(`${summary.filled.length} filled · ${yours} for you. Check the page, answer the rest, then tap Submit yourself.`);
  return summary;
}
