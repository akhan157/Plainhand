// Regressions found by reading live Lever and Workday postings (2026-11-05).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApplicationBrowser, defaultFieldAnswers, verifyJob } from '../plainhand/jobs.mjs';
import { presubmitCheck } from '../plainhand/presubmit.mjs';

async function setup(html, captchaBody = '<p>captcha</p>') {
  const runtime = new ApplicationBrowser({ launch: async options => {
    const browser = await chromium.launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async contextOptions => {
      const context = await newContext(contextOptions);
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        await page.route('**/*', route => route.abort());
        await page.route('https://jobs.lever.co/**', route => route.request().method() === 'GET' ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : route.abort());
        await page.route('https://newassets.hcaptcha.com/**', route => route.fulfill({ contentType: 'text/html', body: captchaBody }));
        return page;
      };
      return context;
    };
    return browser;
  } });
  const job = { id: 'regression', url: 'https://jobs.lever.co/synthetic/123/apply' };
  const fields = await runtime.open(job, true);
  return { runtime, job, fields };
}

const form = extra => `<!doctype html><h1>Engineer</h1><form>
<label><div class="application-label">Resume/CV <span class="required">✱</span></div><div class="application-field">
<a href="#"><span class="default-label">ATTACH RESUME/CV</span><input type="file" name="resume"></a>
<span style="display:none"><div>Couldn't auto-read resume.</div></span><span hidden><div>Analyzing resume...</div></span></div></label>
<label>Full name<input name="name"></label>${extra}</form>`;

test('invisible preloaded hCaptcha frames are not a challenge (Lever)', async () => {
  const { runtime, job } = await setup(form(`
    <iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/" style="position:absolute;top:-9999px;width:300px;height:150px"></iframe>
    <iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/" style="width:1px;height:1px;border:0"></iframe>
    <iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/" style="display:none"></iframe>`));
  try { assert.equal((await runtime.status(job.id)).state, 'ready'); } finally { await runtime.closeAll(); }
});

// E2E swarm run 2 (SITE-06): Lever's hidden hCaptcha asset frames contain the words
// "sign in with email", which made a public form read as a sign-in wall.
test('text inside an invisible frame is not a sign-in wall (Lever)', async () => {
  const { runtime, job } = await setup(form(`
    <iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/" style="position:absolute;top:-9999px;width:300px;height:150px"></iframe>
    <iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/" style="display:none"></iframe>`),
    '<pre>{"i18n":{"login":"Sign in with email","create":"Create an account to continue"}}</pre>');
  try { assert.equal((await runtime.status(job.id)).state, 'ready'); } finally { await runtime.closeAll(); }
});

test('a visible hCaptcha frame is still a challenge', async () => {
  const { runtime, job } = await setup(form(`<iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/" style="width:300px;height:150px"></iframe>`));
  try { assert.equal((await runtime.status(job.id)).state, 'challenge'); } finally { await runtime.closeAll(); }
});

test('hidden status text is not part of a field label (Lever resume)', async () => {
  const { runtime, fields } = await setup(form(''));
  try {
    const resume = fields.find(f => f.type === 'file');
    assert.ok(resume, 'resume field found');
    assert.doesNotMatch(resume.label, /auto-read|Analyzing/);
    assert.equal(resume.label, 'Resume/CV');
  } finally { await runtime.closeAll(); }
});

test('live form inspection resolves Lever card headings, Ashby titles, and Greenhouse file labels', async () => {
  const lever = 'cards[7578c1df-c57f-460d-ae72-49310875c4ea]';
  const { runtime, job, fields } = await setup(form(`
    <ul>
      <li class="application-question"><div class="application-label"><span class="text">Preferred team ✱</span></div><div class="application-field"><select name="${lever}[field1]" required><option value="">Choose</option><option value="platform">Platform</option></select></div></li>
      <li class="application-question"><div class="application-label"><span class="text">Preferred shift *</span></div><div class="application-field"><label><input type="radio" name="${lever}[field2]" value="day">Day</label><label><input type="radio" name="${lever}[field2]" value="night" checked>Night</label></div></li>
    </ul>
    <div class="ashby-application-form-field-entry"><div class="ashby-application-form-question-title">Gender ✱</div><div class="question-options"><label><input type="radio" name="eeo__systemfield_eeoc_gender" value="woman">Woman</label><label><input type="radio" name="eeo__systemfield_eeoc_gender" value="other">Other</label></div></div>
    <div class="ashby-application-form-field-entry"><div class="ashby-application-form-question-title">Preferred schedule</div><div class="question-options"><label><input type="radio" name="ashby-custom-schedule" value="part">Part time</label><label><input type="radio" name="ashby-custom-schedule" value="full">Full time</label></div></div>
    <div class="ashby-application-form-field-entry"><div class="extra-question-title">Preferred program *</div><div class="question-selector"><input role="combobox" aria-controls="programs"><div role="listbox" id="programs"><div role="option">Platform</div></div></div></div>
    <div class="field"><label>Resume/CV *</label><label for="file1">Attach</label><input id="file1" type="file"></div>
    <div class="field"><label>Cover Letter *</label><label for="file2">Attach</label><input id="file2" type="file"></div>
    <label>Email<input type="email" value="my-edited-address@example.invalid"></label>`));
  try {
    const by = Object.fromEntries(fields.map(field => [field.label, field]));
    assert.deepEqual(by['Preferred team'].options.map(option => option.value), ['', 'platform']);
    assert.deepEqual(by['Preferred shift'].options.map(option => option.label), ['Day', 'Night']);
    assert.deepEqual(by.Gender.options.map(option => option.label), ['Woman', 'Other']);
    assert.deepEqual(by['Preferred schedule'].options.map(option => option.label), ['Part time', 'Full time']);
    assert.deepEqual(by['Preferred program'].options, ['Platform']);
    assert.equal(fields.find(field => field.nativeId === 'file1').label, 'Resume/CV');
    assert.equal(fields.find(field => field.nativeId === 'file2').label, 'Cover Letter');

    const answers = { [by.Email.key]: 'profile@example.invalid', [by.Gender.key]: 'woman', [by['Preferred shift'].key]: 'day' };
    const fill = await runtime.fill(job, answers, null);
    assert.equal(fill.readback[by.Email.key], 'my-edited-address@example.invalid');
    assert.equal(fill.readback[by['Preferred shift'].key], 'night');
    assert.equal(fill.readback[by.Gender.key], '');
    assert.deepEqual(fill.kept, [by['Preferred shift'].key, by.Email.key]);
    const check = presubmitCheck({ fields, answers, fill });
    assert.equal(check.items.find(item => item.label === 'Email').reason, 'kept-yours');
  } finally { await runtime.closeAll(); }
});

test('an enabled first-option placeholder is filled and a real existing selection is kept', async () => {
  const { runtime, job, fields } = await setup(form(`
    <label for="team">Preferred team</label>
    <select id="team"><option value="select">-- Select --</option><option value="platform">Platform</option></select>
    <label for="shift">Preferred shift</label>
    <select id="shift"><option value="day" selected>Day</option><option value="night">Night</option></select>`));
  try {
    const team = fields.find(field => field.label === 'Preferred team');
    const shift = fields.find(field => field.label === 'Preferred shift');
    assert.equal(team.value, '');
    assert.equal(shift.value, 'day');
    const answers = { [team.key]: 'platform', [shift.key]: 'night' };
    const fill = await runtime.fill(job, answers, null);
    assert.deepEqual(fill.filled, [team.label]);
    assert.equal(fill.readback[team.key], 'platform');
    assert.equal(fill.readback[shift.key], 'day');
    assert.equal(presubmitCheck({ fields, answers, fill }).items.find(item => item.key === shift.key).reason, 'kept-yours');
  } finally { await runtime.closeAll(); }
});

test('combobox fill matches a live suffix and refuses a negated option', async () => {
  const { runtime, job, fields } = await setup(form(`
    <label for="region">Preferred region</label>
    <input id="region" role="combobox" aria-controls="regions" data-option="United States +1">
    <label for="level">Program status</label>
    <input id="level" role="combobox" aria-controls="levels" data-option="Not eligible">
    <script>
      for (const input of document.querySelectorAll('[role="combobox"]')) {
        input.addEventListener('click', () => {
          const menu = document.createElement('div');
          menu.id = input.getAttribute('aria-controls');
          menu.setAttribute('role', 'listbox');
          const option = document.createElement('div');
          option.setAttribute('role', 'option');
          option.textContent = input.dataset.option;
          option.addEventListener('click', () => { input.value = option.textContent; menu.remove(); });
          input.addEventListener('keydown', event => { if (event.key === 'Escape') menu.remove(); });
          menu.append(option);
          input.after(menu);
        });
      }
    </script>`));
  try {
    const region = fields.find(field => field.label === 'Preferred region');
    const status = fields.find(field => field.label === 'Program status');
    assert.deepEqual(region.options, []);
    assert.deepEqual(status.options, []);
    const answers = { [region.key]: 'United States', [status.key]: 'Eligible' };
    const fill = await runtime.fill(job, answers, null);
    assert.deepEqual(fill.filled, [region.label]);
    assert.ok(fill.skipped.includes(status.label));
    assert.deepEqual(fill.failed, []);
    assert.equal(fill.expected[region.key], 'United States +1');
    assert.equal(fill.readback[region.key], 'United States +1');
    assert.equal(fill.readback[status.key], '');
    assert.equal(presubmitCheck({ fields, answers, fill }).items.find(item => item.key === region.key).status, 'filled');
  } finally { await runtime.closeAll(); }
});

test('navigation waits for a sign-in wall that renders after the click (Workday)', async () => {
  const { runtime, job } = await setup(`<!doctype html><h1>Engineer</h1><button id="go">Apply</button>
    <script>document.getElementById('go').onclick = () => { document.body.innerHTML = '<h1>Loading</h1>'; setTimeout(() => { document.body.innerHTML = '<h1>Create Account/Sign In</h1><p>Sign in with Google</p><p>Sign in with email</p>'; }, 1800); };</script>`);
  try {
    const result = await runtime.navigate(job, async ({ controls }) => {
      const apply = controls.find(c => /^apply$/i.test(c.label));
      return apply ? { action: 'click', ref: apply.ref, reason: 'test' } : { action: 'stop', reason: 'none' };
    });
    assert.equal(result.state, 'login', result.message);
  } finally { await runtime.closeAll(); }
});

test('an embedded form whose Submit button paints before its fields is still read (careers.airbnb.com)', async () => {
  const { runtime, job, fields } = await setup(`<!doctype html><h1>Engineer</h1><form id="f"><button type="submit">Submit application</button></form>
    <script>setTimeout(() => { document.getElementById('f').insertAdjacentHTML('afterbegin', '<label>First Name<input name="first_name"></label><label>Email<input type="email" name="email"></label>'); }, 2000);</script>`);
  try {
    assert.ok(fields.length >= 2, `expected fields, got ${fields.length}`);
    assert.equal((await runtime.status(job.id)).state, 'ready');
  } finally { await runtime.closeAll(); }
});

test('Greenhouse bare "Attach" file inputs map to resume/cover letter only when nativeId or name identifies them (#21)', () => {
  const answers = defaultFieldAnswers([
    { key: '0:9', type: 'file', label: 'Attach', nativeId: 'resume', name: '' },
    { key: '0:10', type: 'file', label: 'Attach', nativeId: 'cover_letter', name: '' },
    { key: '0:29', type: 'file', label: 'Attach', nativeId: 'question_8623138006', name: '' },
  ], { name: 'Riley Chen', email: 'riley@example.invalid', phone: '555-0100', location: 'Austin, TX' });
  assert.equal(answers['0:9'], '__resume__');
  assert.equal(answers['0:10'], '__cover_letter__');
  assert.equal(answers['0:29'], undefined);
});

test('verifyJob strips embedded application form and EEO widgets from single-page Greenhouse postings', async () => {
  const jdBody = 'We are seeking an early-career Mechanical Engineer to design, prototype, and test electromechanical hardware assemblies using CAD, FEA, and hands-on machining. '.repeat(5);
  const html = `<!doctype html><h1>Early Career Mechanical Engineer</h1><main><p>${jdBody}</p></main>
    <form id="application-form">
      <label>First Name<input name="first_name"></label>
      <label>Email<input type="email" name="email"></label>
      <label>Resume/CV<input type="file" name="resume"></label>
      <label>Voluntary Self-Identification<select name="veteran"><option>Veteran Status</option></select></label>
      <label>How did you hear about Acme?<input name="source"></label>
      <button type="submit">Submit application</button>
    </form>`;
  const result = await verifyJob({ title: 'Early Career Mechanical Engineer', url: 'https://job-boards.greenhouse.io/acme/jobs/12345' }, {
    launch: async options => {
      const browser = await chromium.launch(options);
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async contextOptions => {
        const context = await newContext(contextOptions);
        const newPage = context.newPage.bind(context);
        context.newPage = async () => {
          const page = await newPage();
          await page.route('**/*', route => route.abort());
          await page.route('https://job-boards.greenhouse.io/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
          return page;
        };
        return context;
      };
      return browser;
    },
  });
  assert.equal(result.state, 'active');
  assert.match(result.description, /electromechanical hardware assemblies/);
  assert.doesNotMatch(result.description, /Voluntary Self-Identification|Veteran Status|How did you hear about Acme/);
});

test('Lever: identity fields fill before the resume, and the blocked parseResume read does not fail the attachment', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-fill-order-'));
  const resumePdf = path.join(dir, 'resume.pdf');
  const coverPdf = path.join(dir, 'cover.pdf');
  await writeFile(resumePdf, '%PDF-1.4\nresume\n');
  await writeFile(coverPdf, '%PDF-1.4\ncover\n');
  // Models live Lever: Resume/CV comes first, and choosing a file POSTs it to /parseResume to
  // prefill the form. The guard blocks that write; the file stays in the input for the candidate's submit.
  const html = `<!doctype html><h1>Mechanical Engineer</h1><form>
    <label for="resume">Resume/CV</label><input id="resume" type="file" name="resume">
    <label for="cover">Cover Letter</label><input id="cover" type="file" name="cover">
    <label for="name">Full name</label><input id="name" name="name">
    <label for="email">Email</label><input id="email" type="email" name="email">
    <label for="linkedin">LinkedIn Profile</label><input id="linkedin" name="linkedin">
    <script>
      document.getElementById('resume').addEventListener('change', () => {
        fetch('https://jobs.lever.co/parseResume', { method: 'POST', body: new FormData() }).catch(() => {});
        // Lever shows the chosen file name and the parse status inside the field's label.
        document.querySelector('label[for=resume]').textContent += ' ' + document.getElementById('resume').files[0].name + " Couldn't auto-read resume.";
      });
    </script>
  </form>`;
  const runtime = new ApplicationBrowser({ launch: async options => {
    const browser = await chromium.launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async contextOptions => {
      const context = await newContext(contextOptions);
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        // Everything else is aborted here; the resume read is left to the context guard, as on the live page.
        await page.route('**/*', route => route.request().url() === 'https://jobs.lever.co/parseResume' ? route.fallback() : route.abort());
        await page.route('https://jobs.lever.co/synthetic/456/apply', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
        return page;
      };
      return context;
    };
    return browser;
  } });
  try {
    const job = { id: 'upload-unmount', url: 'https://jobs.lever.co/synthetic/456/apply' };
    const fields = await runtime.open(job, true);
    const answers = defaultFieldAnswers(fields, { name: 'Riley Example', email: 'riley@example.invalid', links: 'https://www.linkedin.com/in/riley-example' });
    const fill = await runtime.fill(job, answers, resumePdf, coverPdf);
    assert.deepEqual(fill.failed, []);
    assert.equal(fill.formChanged, false);
    assert.ok(fill.filled.includes('Full name') && fill.filled.includes('Email') && fill.filled.includes('LinkedIn Profile'));
    assert.ok(fill.filled.includes('Resume/CV') && fill.filled.includes('Cover Letter'));
    const by = Object.fromEntries(fields.map(f => [f.label, f]));
    assert.equal(fill.readback[by['Full name'].key], 'Riley Example');
    assert.equal(fill.readback[by['LinkedIn Profile'].key], 'https://www.linkedin.com/in/riley-example');
    assert.equal(fill.attachments[by['Resume/CV'].key], true);
    assert.equal(fill.attachments[by['Cover Letter'].key], true);
  } finally {
    await runtime.closeAll();
    await rm(dir, { recursive: true, force: true });
  }
});

// Live Greenhouse (Anduril, 2026-12-03): every react-select question rendered
// aria-activedescendant="", the value read threw, and the question was dropped from
// the form, so 20 required questions were never seen and could not block "ready".
test('Greenhouse react-select questions with an empty aria-activedescendant are detected and block ready', async () => {
  const combobox = (id, text) => `<div class="select__container"><label id="${id}-label" for="${id}">${text}<span>*</span></label>
<div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>
<div class="select__input-container"><input class="select__input" id="${id}" type="text" role="combobox" aria-autocomplete="list"
 aria-expanded="false" aria-haspopup="true" aria-labelledby="${id}-label" aria-required="true" aria-activedescendant="" value=""></div></div></div></div>`;
  const { runtime, job, fields } = await setup(form(combobox('question_1', 'U.S. WORK AUTHORIZATION') + combobox('question_2', 'Are you able to be onsite 5 days a week?')));
  try {
    const asked = fields.filter(f => /WORK AUTHORIZATION|onsite/i.test(f.label));
    assert.equal(asked.length, 2, 'both questions are on the form');
    assert.ok(asked.every(f => f.required && f.type === 'combobox' && f.value === ''));
    const answers = defaultFieldAnswers(fields, { name: 'Riley Example', email: 'riley@example.invalid' });
    const fill = await runtime.fill(job, answers, null, null);
    const check = presubmitCheck({ fields, answers, fill });
    assert.equal(check.ready, false, 'unanswered required questions keep the application from being ready');
    assert.ok(check.summary.requiredFlagged >= 2);
  } finally { await runtime.closeAll(); }
});

// Live Greenhouse (Anduril, 2026-12-03): picking the phone country removed a hidden
// react-select helper input, every later field's positional key moved by one, and the
// fill stopped after three fields. The picked country also reads back as only "+1".
test('Greenhouse: a dropdown that drops a hidden helper input does not stop the fill, and a short readback counts', async () => {
  const html = `<div class="select__container"><label id="country-label" for="country">Country</label>
<div class="select__control"><input class="select__dummy" type="text" tabindex="-1" style="width:1px">
<div class="select__single-value" id="country-value"></div>
<input id="country" type="text" role="combobox" aria-labelledby="country-label" aria-required="true" aria-activedescendant="" aria-controls="country-list" value="">
<div id="country-list" role="listbox" hidden><div role="option" id="opt-us">United States +1</div><div role="option" id="opt-ca">Canada +1</div></div></div></div>
<label>Phone<input name="phone" type="tel"></label>
<label>Email<input name="email" type="email"></label>
<script>
  const box = document.getElementById('country'), list = document.getElementById('country-list');
  box.addEventListener('click', () => { list.hidden = false; });
  box.addEventListener('input', () => { list.hidden = false; for (const o of list.children) o.hidden = !o.textContent.toLowerCase().includes(box.value.toLowerCase()); });
  for (const o of list.children) o.addEventListener('click', () => {
    document.querySelector('.select__dummy')?.remove();
    document.getElementById('country-value').textContent = '+1';
    box.value = ''; list.hidden = true;
  });
</script>`;
  const { runtime, job, fields } = await setup(form(html));
  try {
    const by = label => fields.find(f => f.label === label).key;
    const answers = { [by('Country')]: 'United States +1', [by('Phone')]: '(555) 010-0142', [by('Email')]: 'riley@example.invalid', [by('Full name')]: 'Riley Example' };
    const fill = await runtime.fill(job, answers, null, null);
    assert.equal(fill.formChanged, false, 'renumbered keys are not a changed form');
    assert.deepEqual(fill.failed, []);
    for (const label of ['Country', 'Phone', 'Email', 'Full name']) assert.ok(fill.filled.includes(label), label);
    assert.equal(fill.expected[by('Country')], '+1', 'the page shows the choice as +1');
    assert.equal(fill.readback[by('Email')], 'riley@example.invalid', 'readback stays under the planned keys');
    const check = presubmitCheck({ fields, answers, fill });
    assert.equal(check.summary.mismatched, 0);
  } finally { await runtime.closeAll(); }
});
