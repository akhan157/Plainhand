// Regressions found by reading live Lever and Workday postings (2026-11-05).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { ApplicationBrowser, defaultFieldAnswers } from '../plainhand/jobs.mjs';
import { presubmitCheck } from '../plainhand/presubmit.mjs';

const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The fictional audit candidate (output/ux-audit/persona.md): no LinkedIn.
const dana = { name: 'Dana Whitfield', email: 'dana.whitfield@example.com', phone: '(312) 555-0147', location: 'Chicago, IL', links: '' };
const RESUME = 'Dana Whitfield\nChicago, IL\n\nEXPERIENCE\nBrightline Payroll — Customer Success Manager — Mar 2022 to Jun 2025\n- Kept 88 accounts renewed.\n\nEDUCATION\nExample State University — B.A. Communication, 2015\n';
const danaWithResume = { ...dana, resume: RESUME };

// Serves saved pages by URL prefix; every other request is aborted by the page.
async function openFixture(url, pages) {
  const runtime = new ApplicationBrowser({ launch: async options => {
    const browser = await chromium.launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async contextOptions => {
      const context = await newContext(contextOptions);
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        await page.route('**/*', route => {
          const request = route.request();
          const body = request.method() === 'GET' && Object.entries(pages).find(([prefix]) => request.url().startsWith(prefix))?.[1];
          return body ? route.fulfill({ contentType: 'text/html; charset=utf-8', body }) : route.abort();
        });
        return page;
      };
      return context;
    };
    return browser;
  } });
  const job = { id: 'fixture', url };
  const fields = await runtime.open(job, true);
  return { runtime, job, fields };
}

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

// Live audit, Ashby (Harvey, 2026-12-05): Location was "Unlabelled field", the sponsorship
// and work-model radios were labelled with internal ids, the required yes/no work
// authorization question was never listed, and "Legal First and Last Name" got only the
// last name.
test('Ashby: question titles, required marks and the yes/no question are read; legal name is the full name (audit 2026-12)', async () => {
  const { runtime, job, fields } = await openFixture('https://jobs.ashbyhq.com/synthetic/00000000-0000-4000-8000-000000000000/application', {
    'https://jobs.ashbyhq.com/': await fixture('ashby-application-2026-12.html'),
  });
  try {
    const by = label => fields.find(field => field.label === label);
    assert.equal(fields.some(field => field.label === 'Unlabelled field'), false, JSON.stringify(fields.map(f => f.label)));
    assert.equal(fields.some(field => /^[0-9a-f-]{20,}|_[0-9a-f]{8}-/.test(field.label)), false, 'No internal ids as labels.');
    const location = by('Location');
    assert.equal(location.type, 'combobox');
    assert.equal(location.required, true, 'Ashby marks Location required on its question title only.');
    const sponsorship = by('Will you now or will you in the future require employment visa sponsorship?');
    assert.equal(sponsorship.type, 'radio');
    assert.equal(sponsorship.required, true);
    assert.deepEqual(sponsorship.options.map(option => option.label), ['Yes, I will require Harvey to sponsor my employment', 'No, I do not require sponsorship to work in the country where this role is located']);
    assert.equal(by('Are you currently based in the listed location and able to work in person 3 days per week?').required, true);
    const authorization = by('Are you legally authorized to work in the country where this role is located, for any employer?');
    assert.ok(authorization, 'The yes/no work authorization question is listed.');
    assert.equal(authorization.type, 'checkbox');
    assert.equal(authorization.required, true);

    const answers = defaultFieldAnswers(fields, dana);
    assert.equal(answers[by('Legal First and Last Name').key], 'Dana Whitfield');
    assert.equal(answers[location.key], 'Chicago, IL');
    assert.equal(answers[authorization.key], undefined);
    assert.equal(answers[by('LinkedIn').key], undefined, 'No LinkedIn in the profile: left for her.');
    // The review form could still send an answer for the box; Plainhand never ticks it.
    const fill = await runtime.fill(job, { ...answers, [authorization.key]: 'Yes', [sponsorship.key]: sponsorship.options[1].value }, null);
    assert.ok(fill.filled.includes('Location'), JSON.stringify(fill));
    assert.equal(fill.readback[location.key], 'Chicago, Illinois, United States');
    assert.equal(fill.readback[by('Legal First and Last Name').key], 'Dana Whitfield');
    const page = runtime.sessions.get(job.id).page;
    assert.equal(await page.locator('input[type=checkbox]').isChecked(), false);
    assert.equal(await page.locator('input[type=radio]:checked').count(), 0, 'Sponsorship is never answered by Plainhand.');
    const check = presubmitCheck({ fields, answers, fill, profile: dana });
    const item = label => check.items.find(entry => entry.label === label);
    assert.equal(item('Location').status, 'filled');
    assert.equal(item(authorization.label).status, 'flagged');
    assert.equal(item(authorization.label).reason, 'sensitive');
    assert.equal(item('LinkedIn').status, 'flagged');
    assert.equal(check.ready, false);
  } finally { await runtime.closeAll(); }
});

// Live audit, Greenhouse embedded in an employer page (Stripe, 2026-12-05): the footer
// newsletter was proposed as the application; first/last name, email and phone came out
// blank; Country, Location, School and the screening questions were never listed; and the
// summary said "Ready for your final review · 9 filled · 0 for you" beside "3 filled · 6
// left". Causes: inspection read the host page before the Greenhouse frame loaded;
// aria-activedescendant="" made every react-select unreadable, so it was dropped; the
// phone-country picker removed a hidden input when opened, which renumbered every later
// key and stopped the fill as a "changed form"; checkboxes were never listed.
test('Greenhouse embedded on an employer page: only the application is read, identity fills, every required question is listed (audit 2026-12)', async () => {
  const { runtime, job, fields } = await openFixture('https://careers.synthetic-payments.com/careers/apply/customer-success-manager/1', {
    'https://careers.synthetic-payments.com/': await fixture('greenhouse-embed-host-2026-12.html'),
    'https://job-boards.greenhouse.io/embed/job_app': await fixture('greenhouse-embed-form-2026-12.html'),
  });
  try {
    const labels = fields.map(field => field.label);
    assert.equal(labels.some(label => /work email|company website|choose your country/i.test(label)), false, 'Footer controls are not application fields: ' + JSON.stringify(labels));
    assert.ok(fields.every(field => field.frameIndex > 0), 'Every field comes from the embedded application.');
    const by = label => fields.find(field => field.label === label);
    for (const label of ['Country', 'Location (City)', 'School', 'Please select the country where you currently reside.', 'Will you require us to sponsor you for a work permit now or in the future for the location(s) you selected in your previous response?', 'Gender'])
      assert.equal(by(label)?.type, 'combobox', `${label} is listed: ${JSON.stringify(labels)}`);
    const countries = by('Please select the country or countries you anticipate working in for the role in which you are applying.');
    assert.equal(countries?.type, 'checkbox', 'The checkbox group is one listed question.');
    assert.equal(countries.required, true);
    assert.deepEqual(countries.options.map(option => option.label), ['Canada', 'UK', 'US']);

    const answers = defaultFieldAnswers(fields, danaWithResume);
    const answer = label => answers[by(label).key];
    assert.equal(answer('First Name'), 'Dana');
    assert.equal(answer('Last Name'), 'Whitfield');
    assert.equal(answer('Email'), 'dana.whitfield@example.com');
    assert.equal(answer('Phone'), '(312) 555-0147');
    assert.equal(answer('Country'), 'United States');
    assert.equal(answer('Location (City)'), 'Chicago, IL');
    assert.equal(answer('If located in the US, in what city and state do you reside?'), 'Chicago, IL');
    assert.equal(answer('Please select the country where you currently reside.'), 'United States', 'A Chicago, IL location settles the country of residence.');
    assert.equal(answer('School'), 'Example State University', 'The school comes from the resume education entry.');
    assert.equal(answers[by('Will you require us to sponsor you for a work permit now or in the future for the location(s) you selected in your previous response?').key], undefined);
    assert.equal(answers[countries.key], undefined);

    const fill = await runtime.fill(job, answers, null);
    assert.equal(fill.formChanged, false, 'A renumbering widget is not a changed form.');
    assert.deepEqual(fill.failed, []);
    for (const label of ['First Name', 'Last Name', 'Email', 'Country', 'Phone', 'Location (City)', 'If located in the US, in what city and state do you reside?', 'School', 'Please select the country where you currently reside.'])
      assert.ok(fill.filled.includes(label), `${label} filled: ${JSON.stringify(fill)}`);
    assert.equal(fill.readback[by('Country').key], '+1', 'The short display of "United States +1" counts as kept.');
    assert.equal(fill.readback[by('Location (City)').key], 'Chicago, Illinois, United States');
    const frame = runtime.sessions.get(job.id).page.frames().find(f => f.url().startsWith('https://job-boards.greenhouse.io/'));
    assert.equal(await frame.locator('input[type=checkbox]:checked').count(), 0);
    assert.equal(await frame.evaluate(() => window.submits || 0), 0);

    const check = presubmitCheck({ fields, answers, fill, profile: danaWithResume });
    const flagged = check.items.filter(item => item.status === 'flagged' && item.required).map(item => item.label);
    for (const label of [countries.label, 'Will you require us to sponsor you for a work permit now or in the future for the location(s) you selected in your previous response?', 'Who is your current or previous employer?'])
      assert.ok(flagged.includes(label), `${label} is left for her: ${JSON.stringify(flagged)}`);
    assert.equal(check.summary.mismatched, 0);
    assert.equal(check.summary.filled, 9);
    assert.equal(check.summary.flagged, check.items.length - 9);
    assert.equal(check.ready, false, 'Never ready while required questions are empty.');
  } finally { await runtime.closeAll(); }
});

test('a two-letter code that is also a country is a US state only with a North American phone', async () => {
  const { spelledOutPlace } = await import('../plainhand/jobs.mjs');
  assert.equal(spelledOutPlace('Berlin, DE'), '');
  assert.equal(spelledOutPlace('Bangalore, IN', { phone: '+91 98450 12345' }), '');
  assert.equal(spelledOutPlace('Chicago, IL', { phone: '(312) 555-0142' }), 'Chicago, Illinois');
  assert.equal(spelledOutPlace('Austin, TX'), 'Austin, Texas');
  assert.equal(spelledOutPlace('Toronto, ON'), '');
  // A picker's own option text decides, so the place match still finds Chicago.
  assert.equal(spelledOutPlace('Chicago, IL', { optionText: true }), 'Chicago, Illinois');
});
