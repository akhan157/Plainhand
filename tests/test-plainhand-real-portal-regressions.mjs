// Regressions found by reading live Lever and Workday postings (2026-11-05).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApplicationBrowser, defaultFieldAnswers, verifyJob, browserObservation, fieldsOn, titleMatches, canonicalChoice, plannedAnswer, redirectedPosting } from '../plainhand/jobs.mjs';
import { pickCountryOption, pickNamedOption, schoolName } from '../plainhand/option-names.mjs';
import { presubmitCheck } from '../plainhand/presubmit.mjs';
import { Workspace } from '../plainhand/store.mjs';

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
          // Playwright does not intercept the hop after a fulfilled 302 (it would resolve the
          // real network), so a redirect here is a zero-second meta refresh with no heading:
          // the same landing, and open() waits for the target's heading. The live 302 chain
          // (job-boards.greenhouse.io → stripe.com) was checked by hand in the audit follow-up.
          if (body?.redirect) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta http-equiv="refresh" content="0;url=${body.redirect}">` });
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

// ---------------------------------------------------------------------------------------
// Audit 2026-12-06 (D, E, F): a Greenhouse board link that the employer redirects to its own
// careers page, and the lists that spell a country or school differently.
const EMPLOYER = 'https://careers.synthetic-payments.com';
const BOARD_LINK = 'https://job-boards.greenhouse.io/synthetic/jobs/4455';
// The listing page names the posting (gh_jid) and links to the application page; only that
// page embeds the Greenhouse form, as stripe.com does.
const LISTING = `<!doctype html><title>Customer Success Manager | Synthetic Payments</title><h1>Customer Success Manager</h1><p>Chicago or Atlanta.</p>
<a href="/careers/apply/customer-success-manager/4455">Apply now</a>
<footer><label>Enter work email<input type="email" name="newsletter"></label></footer>`;
const withOptions = (html, id, options) => html.replace(new RegExp(`(id="${id}"[^>]*data-options=")[^"]*"`), `$1${options}"`);
async function employerPages({ token = '4455', country = 'Australia|Canada|UK|US', school = 'University of Wisconsin - Milwaukee|University of Wisconsin - Madison|Example State University|Other' } = {}) {
  let form = await fixture('greenhouse-embed-form-2026-12.html');
  form = withOptions(withOptions(form, 'question_7001', country), 'school--0', school);
  const host = (await fixture('greenhouse-embed-host-2026-12.html')).replace('token=1', `token=${token}`);
  return {
    [BOARD_LINK]: { redirect: `${EMPLOYER}/jobs/search?gh_jid=4455` },
    [`${EMPLOYER}/jobs/search`]: { redirect: `${EMPLOYER}/careers/listing/customer-success-manager/4455?gh_jid=4455` },
    [`${EMPLOYER}/careers/listing/`]: LISTING,
    [`${EMPLOYER}/careers/apply/`]: host,
    'https://job-boards.greenhouse.io/embed/job_app': form,
  };
}

test('a Greenhouse board link that redirects to the employer page embedding the same posting is inspected and filled (audit 2026-12-06, D)', async () => {
  const { runtime, job, fields } = await openFixture(BOARD_LINK, await employerPages());
  try {
    assert.ok(fields.length > 10, `the embedded form is read: ${fields.length}`);
    assert.ok(fields.every(field => field.frameIndex > 0), 'only the embedded application is read, not the employer page footer');
    const session = runtime.sessions.get(job.id);
    assert.equal(session.root, 'synthetic-payments.com', 'the session continues on the employer site');
    assert.equal((await runtime.status(job.id)).state, 'ready');
    assert.equal((await runtime.inspect(job)).length, fields.length, 'inspecting again keeps working after the redirect');
    const by = label => fields.find(field => field.label === label);
    const answers = defaultFieldAnswers(fields, danaWithResume);
    // The plan as a model or the packet words it: the school with its year, the country by name.
    answers[by('School').key] = 'University of Wisconsin-Milwaukee, 2017';
    const fill = await runtime.fill(job, answers, null);
    assert.deepEqual(fill.failed, []);
    for (const label of ['First Name', 'Email', 'School', 'Please select the country where you currently reside.'])
      assert.ok(fill.filled.includes(label), `${label} filled: ${JSON.stringify(fill)}`);
    assert.equal(fill.readback[by('School').key], 'University of Wisconsin - Milwaukee');
    assert.equal(fill.readback[by('Please select the country where you currently reside.').key], 'US', 'The list says "US" for the United States.');
    assert.deepEqual(fill.misses.map(item => item.label), ['Resume/CV'], 'only the file, which this test does not pass, is left');
    const frame = session.page.frames().find(f => f.url().startsWith('https://job-boards.greenhouse.io/'));
    assert.equal(await frame.evaluate(() => window.submits || 0), 0, 'nothing was submitted');
  } finally { await runtime.closeAll(); }
});

test('a board link that redirects to an unrelated site, or to another posting, stops at once with a clear message (audit 2026-12-06, D)', async () => {
  for (const [target, message] of [
    ['https://unrelated.example/careers/listing/1', /left the supported hiring portal/],
    [`${EMPLOYER}/careers/listing/other/9999?gh_jid=9999`, /left the supported hiring portal/],
    [`${EMPLOYER}/careers/listing/no-id`, /left the supported hiring portal/],
    // The right job id on a page that shows no Greenhouse form for it is still not an application.
    ['https://unrelated.example/careers/listing/1?gh_jid=4455', /does not show a Greenhouse application form/],
  ]) {
    const started = Date.now();
    const pages = { ...await employerPages(), [BOARD_LINK]: { redirect: target }, 'https://unrelated.example/': LISTING };
    await assert.rejects(openFixture(BOARD_LINK, pages), message, target);
    assert.ok(Date.now() - started < 20000, `fails promptly (${Date.now() - started} ms): ${target}`);
  }
  // An embed for another company's job on the right-looking page is not this application either.
  const other = { ...await employerPages({ token: '9999' }) };
  await assert.rejects(openFixture(BOARD_LINK, other), /does not show a Greenhouse application form|left the supported/);
});

test('a redirect for the same posting whose page embeds no Greenhouse form is not the application', async () => {
  const pages = { ...await employerPages(), [`${EMPLOYER}/careers/apply/`]: '<!doctype html><h1>Customer Success Manager</h1><p>Send us an email.</p>' };
  await assert.rejects(openFixture(BOARD_LINK, pages), /does not show a Greenhouse application form|left the supported|No supported form fields/);
});

test('browserObservation accepts the employer page only for the same posting with the Greenhouse embed (audit 2026-12-06, D)', async () => {
  const pages = await employerPages();
  const browser = await chromium.launch({ headless: true });
  try {
    const observe = async (url, link) => {
      const page = await browser.newPage();
      await page.route('**/*', route => {
        const hit = Object.entries(pages).find(([prefix]) => route.request().url().startsWith(prefix))?.[1];
        return typeof hit === 'string' ? route.fulfill({ contentType: 'text/html', body: hit }) : route.abort();
      });
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector('iframe') || document.body.innerText.length > 0, null, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(1800);
      const fields = await fieldsOn(page);
      const observation = await browserObservation(page, fields, 'job-boards.greenhouse.io', link);
      await page.close();
      return observation;
    };
    const apply = `${EMPLOYER}/careers/apply/customer-success-manager/4455?gh_jid=4455`;
    assert.equal((await observe(apply, BOARD_LINK)).state, 'ready');
    assert.equal((await observe(apply, 'https://job-boards.greenhouse.io/synthetic/jobs/777')).state, 'unsupported', 'another posting');
    assert.equal((await observe(apply, null)).state, 'unsupported', 'no link to compare with: strict as before');
    assert.equal((await observe(`${EMPLOYER}/careers/listing/customer-success-manager/4455?gh_jid=4455`, BOARD_LINK)).state, 'unsupported', 'the listing page has no embed');
    assert.equal(redirectedPosting('http://careers.synthetic-payments.com/x?gh_jid=4455', BOARD_LINK, 'job-boards.greenhouse.io'), '', 'plain HTTP');
    assert.equal(redirectedPosting('https://localhost/x?gh_jid=4455', BOARD_LINK, 'job-boards.greenhouse.io'), '', 'a private host');
    assert.equal(redirectedPosting('https://job-boards.greenhouse.io/synthetic/jobs/4455', BOARD_LINK, 'job-boards.greenhouse.io'), '', 'still on the portal');
  } finally { await browser.close(); }
});

// A react-select-like list that filters by what is typed, as Greenhouse's does.
const listForm = (label, options) => form(`
  <label for="pick">${label}</label>
  <input id="pick" role="combobox" aria-controls="menu" data-options="${options.join('|')}" autocomplete="off">
  <script>
    const input = document.getElementById('pick');
    const render = () => {
      document.getElementById('menu')?.remove();
      const menu = document.createElement('div'); menu.id = 'menu'; menu.setAttribute('role', 'listbox');
      const typed = input.value.trim().toLowerCase();
      for (const text of input.dataset.options.split('|')) {
        if (typed && !text.toLowerCase().includes(typed)) continue;
        const option = document.createElement('div'); option.setAttribute('role', 'option'); option.textContent = text;
        option.addEventListener('click', () => { input.value = text; menu.remove(); });
        menu.append(option);
      }
      input.after(menu);
    };
    input.addEventListener('click', render); input.addEventListener('input', render);
    input.addEventListener('keydown', event => { if (event.key === 'Escape') document.getElementById('menu')?.remove(); });
  </script>`);
async function pickFrom(label, options, answer) {
  const { runtime, job, fields } = await setup(listForm(label, options));
  try {
    const field = fields.find(f => f.label === label);
    const fill = await runtime.fill(job, { [field.key]: answer }, null);
    return { fill, shown: fill.readback[field.key], label };
  } finally { await runtime.closeAll(); }
}

test('a country is found under any spelling the list uses: "United States" for "US", "UK", "The Netherlands" (audit 2026-12-06, E)', async () => {
  const list = ['Australia', 'Canada', 'The Netherlands', 'UAE', 'UK', 'US'];
  for (const [answer, expected] of [['United States', 'US'], ['USA', 'US'], ['United States of America', 'US'], ['U.S.', 'US'], ['United Kingdom', 'UK'], ['Netherlands', 'The Netherlands'], ['United Arab Emirates', 'UAE'], ['Canada', 'Canada']]) {
    const { shown, fill } = await pickFrom('Country of residence', list, answer);
    assert.equal(shown, expected, `${answer}: ${JSON.stringify(fill.misses)}`);
  }
  const unknown = await pickFrom('Country of residence', list, 'Atlantis');
  assert.equal(unknown.shown, '');
  assert.deepEqual(unknown.fill.misses.map(item => item.why), ['no-match']);
  // A list that carries both spellings still takes the exact one.
  assert.equal((await pickFrom('Country of residence', ['US', 'United States'], 'United States')).shown, 'United States');
});

test('a school is found with its year and degree removed and the campus spelled either way (audit 2026-12-06, E)', async () => {
  const list = ['Example State University', 'University of Wisconsin - Madison', 'University of Wisconsin - Milwaukee', 'Other'];
  for (const answer of ['University of Wisconsin-Milwaukee, 2017', 'University of Wisconsin – Milwaukee (2013-2017)', 'University of Wisconsin Milwaukee', 'University of Wisconsin, Milwaukee', 'UWM', 'Univ. of Wisconsin-Milwaukee — B.A. Communication, 2017']) {
    const { shown, fill } = await pickFrom('School', list, answer);
    assert.equal(shown, 'University of Wisconsin - Milwaukee', `${answer}: ${JSON.stringify(fill.misses)}`);
  }
  assert.equal((await pickFrom('School', list, 'B.A., Example State University (2015)')).shown, 'Example State University');
  // Two campuses and no campus named: the candidate's to pick, and the list says why.
  const vague = await pickFrom('School', list, 'University of Wisconsin, 2017');
  assert.equal(vague.shown, '');
  assert.deepEqual(vague.fill.misses.map(item => [item.label, item.why]), [['School', 'no-match']]);
});

test('option naming helpers: countries, schools and choices a select lists under another name (audit 2026-12-06, E)', () => {
  assert.equal(pickCountryOption(['Australia', 'US', 'UK'], 'United States of America'), 1);
  assert.equal(pickCountryOption(['No', 'Yes'], 'Yes'), -1, 'a yes/no list is not countries');
  assert.equal(pickCountryOption(['US', 'United States'], 'USA'), -1, 'two options for one country is not a single answer');
  assert.equal(schoolName('University of Wisconsin-Milwaukee, 2017'), 'University of Wisconsin-Milwaukee');
  assert.equal(schoolName('Example State University — B.A. Communication, 2015'), 'Example State University');
  assert.equal(schoolName('Example College'), 'Example College');
  assert.equal(pickNamedOption(['University of Wisconsin - Milwaukee', 'University of Wisconsin - Madison'], 'University of Wisconsin'), -1);
  const select = { type: 'select-one', label: 'Country', options: [{ value: 'AU', label: 'Australia' }, { value: 'US', label: 'US' }, { value: 'GB', label: 'UK' }] };
  assert.equal(canonicalChoice(select, 'United States'), 'US');
  assert.equal(canonicalChoice(select, 'United Kingdom'), 'GB');
  assert.equal(canonicalChoice(select, 'Narnia'), '');
  assert.equal(canonicalChoice({ type: 'text', label: 'Country' }, 'United States'), 'United States', 'a free-text field takes the answer as written');
  assert.equal(plannedAnswer({ type: 'text', label: 'School' }, 'University of Wisconsin-Milwaukee, 2017'), 'University of Wisconsin-Milwaukee');
});

test('a select that lists a country as "US" takes "United States" (audit 2026-12-06, E)', async () => {
  const { runtime, job, fields } = await setup(form('<label for="c">Country</label><select id="c" name="country"><option value="">Select…</option><option value="AU">Australia</option><option value="US">US</option></select>'));
  try {
    const field = fields.find(f => f.label === 'Country');
    const fill = await runtime.fill(job, { [field.key]: 'United States' }, null);
    assert.deepEqual(fill.failed, []);
    assert.equal(fill.readback[field.key], 'US');
  } finally { await runtime.closeAll(); }
});

test('verifyJob accepts a title the candidate edited, and still refuses another role (audit 2026-12-06, D)', () => {
  const page = 'Customer Success Manager';
  for (const title of ['Customer Success Manager', 'Customer Success Manager (Chicago, company link)', 'Customer Success Manager, Mid-Market', 'Customer Success Manager - Enterprise', 'Senior Customer Success Manager', 'Mid-Market Customer Success Manager', 'Customer Success'])
    assert.equal(titleMatches(title, page), true, title);
  for (const title of ['Account Executive', 'Customer Support Manager', 'Software Engineer (Customer Success Manager track)x'])
    assert.equal(titleMatches(title, page), false, title);
  assert.equal(titleMatches('Customer Success Manager', 'Account Executive, Enterprise'), false);
  assert.equal(titleMatches('', page), false);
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

// --- Workday, as the nightly real-sites check met it (run 48917245249, 2026-12-12) ---
// Workday's career sites now answer a headless browser with Cloudflare's challenge page
// (HTTP 429, cf-mitigated: challenge), and the guarded browser read that as "No supported
// form fields". The live form can't be verified from CI, so these synthetic pages, served
// at a real Workday hostname, cover what the live canary can't: the challenge is recorded as
// a bot check (and its POSTs never leave), and a saved session that expired recovers through
// the person's own sign-in to Workday's signed-in "My Information" step. Nothing is typed,
// clicked, uploaded or submitted.
const WORKDAY_APPLY = 'https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote-USA/Senior-Engineer_R12345/apply';
const WORKDAY_SIGN_IN = `<!doctype html><title>Create Account/Sign In</title>
  <header data-automation-id="header"><span data-automation-id="headerTitle">Acme Careers</span></header>
  <main data-automation-id="authContent"><h1 data-automation-id="authViewTitle">Create Account/Sign In</h1>
  <button type="button" data-automation-id="SignInWithGoogleButton">Sign in with Google</button>
  <button type="button" data-automation-id="SignInWithEmailButton">Sign in with email</button>
  <label for="wd-email">Email Address</label><input id="wd-email" type="email" data-automation-id="email">
  <label for="wd-password">Password</label><input id="wd-password" type="password" data-automation-id="password">
  <button type="button" data-automation-id="signInSubmitButton">Sign In</button></main>`;
const WORKDAY_CONTACT_FIELDS = `
    <label for="wd-country">Country<abbr title="required">*</abbr></label>
    <select id="wd-country" data-automation-id="countryDropdown" required aria-required="true"><option value="">Select One</option><option>United States of America</option><option>Canada</option></select>
    <label for="wd-first">Given Name(s)<abbr title="required">*</abbr></label><input id="wd-first" data-automation-id="legalNameSection_firstName" required aria-required="true">
    <label for="wd-last">Family Name<abbr title="required">*</abbr></label><input id="wd-last" data-automation-id="legalNameSection_lastName" required aria-required="true">
    <label for="wd-mail">Email Address</label><input id="wd-mail" type="email" data-automation-id="email">
    <label for="wd-phone">Phone Number<abbr title="required">*</abbr></label><input id="wd-phone" type="tel" data-automation-id="phone-number" required aria-required="true">`;
const WORKDAY_MY_INFORMATION = `<!doctype html><title>Senior Engineer</title>
  <header data-automation-id="header"><span data-automation-id="headerTitle">Acme Careers</span><button type="button" data-automation-id="utilityButtonSignOut">Sign Out</button></header>
  <main><h1 data-automation-id="jobPostingHeader">Senior Engineer</h1>
  <ol data-automation-id="progressBar"><li data-automation-id="progressBarActiveStep">My Information</li><li>My Experience</li><li>Application Questions</li><li>Review</li></ol>
  <div data-automation-id="applyFlowMyInfoPage">
    ${WORKDAY_CONTACT_FIELDS}
  </div>
  <button type="button" data-automation-id="bottom-navigation-next-button">Save and Continue</button></main>`;
const CLOUDFLARE_CHALLENGE = `<!doctype html><title>Just a moment...</title><div class="wdayLogo"></div><div id="loading">Loading</div>
  <script>fetch('/cdn-cgi/challenge-platform/h/b/fo/synthetic', { method: 'POST', body: 'x' }).catch(() => {});</script>`;
const SIGNED_IN = 'wd-session=synthetic-signed-in';

// A synthetic Workday host. Without its session cookie it shows the sign-in wall, with it
// the signed-in form; `challenge: true` serves Cloudflare's page instead. Every request the
// page lets out is recorded, so a test can show nothing but reads left the browser.
async function workdayRuntime({ storage = null, challenge = false, watch = null, engine = chromium, fixturePage = null } = {}) {
  const requests = [];
  const launch = async options => {
    const browser = await engine.launch({ ...options, headless: true });
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async contextOptions => {
      const context = await newContext(contextOptions);
      // Context routes, registered before open() adds the guard: the guard runs first and
      // only what it lets out reaches these handlers (and the record).
      await context.route('**/*', route => route.abort());
      await context.route('https://acme.wd1.myworkdayjobs.com/**', route => {
        const request = route.request();
        requests.push({ method: request.method(), url: request.url() });
        if (request.method() !== 'GET') return route.abort();
        if (request.resourceType() !== 'document') return route.abort();
        if (challenge) return route.fulfill({ status: 429, headers: { 'content-type': 'text/html; charset=UTF-8', 'cf-mitigated': 'challenge', 'cf-ray': 'synthetic-EWR' }, body: CLOUDFLARE_CHALLENGE });
        const signedIn = String(request.headers().cookie || '').includes(SIGNED_IN);
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixturePage ? fixturePage() : (signedIn ? WORKDAY_MY_INFORMATION : WORKDAY_SIGN_IN) });
      });
      return context;
    };
    return browser;
  };
  const runtime = new ApplicationBrowser({ storage, solver: null, launch: watch ? watch(launch).launch : launch });
  return { runtime, requests };
}

test('Workday behind Cloudflare: the challenge is recorded as a bot check and its POSTs never leave the browser (run 48917245249)', async () => {
  const { watchDocuments, documentChallenge, evaluateRealSiteResults } = await import('../benchmarks/benchmark-real-sites.mjs');
  const { classifyFormRow, strictFormChallengeFindings } = await import('../qa/layer2-live-canaries.mjs');
  let watched;
  const { runtime, requests } = await workdayRuntime({ challenge: true, watch: launch => (watched = watchDocuments(launch)) });
  const job = { id: 'wd-challenge', url: WORKDAY_APPLY };
  try {
    await runtime.open(job, true);
    const status = await runtime.status(job.id);
    assert.equal(status.state, 'challenge');
    assert.match(status.message, /usual browser/);
    const { page } = runtime.sessions.get(job.id);
    await page.route(WORKDAY_APPLY, route => route.fulfill({ contentType: 'text/html', body: WORKDAY_SIGN_IN }));
    await page.reload();
    assert.equal((await runtime.status(job.id)).state, 'login');
  } finally { await runtime.closeAll(); }
  const challenge = documentChallenge(watched.documents);
  assert.deepEqual({ ...challenge, url: undefined }, { vendor: 'cloudflare', httpStatus: 429, mitigated: 'challenge', ray: 'synthetic-EWR', url: undefined });
  // The challenge script's POST was stopped by the guard: only the page read went out.
  assert.ok(requests.every(r => r.method === 'GET'), JSON.stringify(requests));
  const row = { portal: 'workday', posting: { url: WORKDAY_APPLY }, opened: false, challenge, error: 'No supported form fields were found on this page.' };
  const canary = classifyFormRow(row);
  assert.deepEqual([canary.status, canary.challenge, canary.extraction, canary.reachability], ['blocked', 'bot-check', 'not-verified', 'blocked']);
  assert.match(canary.detail, /cf-mitigated: challenge/);
  // Workday's named bot check is a known block; the same wall on another portal fails strict mode.
  assert.deepEqual(strictFormChallengeFindings([canary]), []);
  assert.deepEqual(strictFormChallengeFindings([{ ...canary, id: 'ats-form.lever' }]).map(f => f.severity), ['P1']);
  const report = evaluateRealSiteResults([{ portal: 'greenhouse', opened: true, observation: 'ready', fields: 9 }, row]);
  assert.equal(report.passed, true);
  assert.match(report.warnings.join(' '), /cloudflare bot check \(HTTP 429, cf-mitigated: challenge\)/);
  // The same wall in front of a public form is a failure, not a warning.
  assert.equal(evaluateRealSiteResults([{ ...row, portal: 'greenhouse' }]).passed, false);
});

test('Workday signed-in recovery: an expired saved session stops at sign-in untouched, and the person\'s own sign-in resumes on My Information and is saved', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-workday-recovery-'));
  const storage = new Workspace(root);
  const job = { id: 'wd-recovery', url: WORKDAY_APPLY };
  const first = await workdayRuntime({ storage });
  try {
    // A session saved earlier whose cookie Workday no longer accepts.
    await storage.write(first.runtime.stateFile(job), JSON.stringify({ cookies: [], origins: [] }));
    await first.runtime.open(job, true);
    const expired = await first.runtime.status(job.id);
    assert.equal(expired.state, 'login');
    assert.equal(expired.expiredSession, true);
    assert.match(expired.message, /saved session for acme\.wd1\.myworkdayjobs\.com has expired/);
    const session = first.runtime.sessions.get(job.id);
    // Plainhand typed nothing into the sign-in form.
    assert.deepEqual(await session.page.locator('input').evaluateAll(inputs => inputs.map(input => input.value)), ['', '']);
    // The person signs in themselves (here: Workday sets its session cookie), and the page reloads.
    await session.context.addCookies([{ name: 'wd-session', value: 'synthetic-signed-in', domain: 'acme.wd1.myworkdayjobs.com', path: '/', secure: true }]);
    await session.page.reload({ waitUntil: 'domcontentloaded' });
    const fields = await first.runtime.inspect(job);
    const ready = await first.runtime.status(job.id);
    assert.equal(ready.state, 'ready', ready.message);
    assert.ok(!ready.expiredSession);
    const labels = fields.map(field => field.label).join(' | ');
    for (const label of [/Country/, /Given Name/, /Family Name/, /Phone Number/]) assert.match(labels, label);
    assert.ok(fields.filter(field => field.required).length >= 4, labels);
    // The refreshed session is saved for this portal, and its index does not expose the cookie.
    const saved = JSON.parse(await storage.read(first.runtime.stateFile(job)));
    assert.ok(saved.cookies.some(cookie => cookie.name === 'wd-session'));
    assert.deepEqual((await first.runtime.portalSessions()).map(s => s.origin), ['https://acme.wd1.myworkdayjobs.com']);
    assert.doesNotMatch(await storage.read('data/plainhand/browser/index.json'), /synthetic-signed-in/);
    assert.ok(first.requests.every(r => r.method === 'GET'), JSON.stringify(first.requests));
  } finally { await first.runtime.closeAll(); }
  // Plainhand restarts: the saved session opens the signed-in step directly, with no sign-in.
  const second = await workdayRuntime({ storage });
  try {
    const fields = await second.runtime.open(job, true);
    const status = await second.runtime.status(job.id);
    assert.equal(status.state, 'ready', status.message);
    assert.ok(fields.length >= 5);
    assert.ok(second.requests.every(r => r.method === 'GET'));
  } finally {
    await second.runtime.closeAll();
    await rm(root, { recursive: true, force: true });
  }
});

// The seven labels match Intel's public progress bar. The controls after login
// are synthetic. Every document is fulfilled locally, including the sign-in page.
const WORKDAY_STEPS = [
  ['My Information', WORKDAY_CONTACT_FIELDS],
  ['My Experience', '<label>Job Title<input name="jobTitle" required></label><label>Resume/CV<input name="resume" type="file" required></label>'],
  ['Application Questions', '<label>Will you need sponsorship?<select required><option value="">Select One</option><option>No</option></select></label>'],
  ['Voluntary Disclosures', '<label>Gender<select><option value="">Select One</option><option>Decline to answer</option></select></label>'],
  ['Self Identify', '<label>Disability status<select><option value="">Select One</option><option>Decline to answer</option></select></label>'],
  ['Review', '<button type="submit">Submit Application</button>'],
];
const WORKDAY_REVIEW = `<!doctype html><title>Acme Careers</title>
<main><h1>Senior Engineer</h1><form></form></main>
<script>
  const steps = ${JSON.stringify(WORKDAY_STEPS)};
  const form = document.querySelector('form');
  const saved = [];
  window.submitClicks = 0;
  form.onclick = event => { if (event.target.type === 'submit') window.submitClicks++; };
  window.submissions = 0;
  form.onsubmit = event => { event.preventDefault(); window.submissions++; };
  function show(i) {
    const [label, fields] = steps[i];
    form.innerHTML = '<h2>' + label + '</h2>' + fields;
    if (i === steps.length - 1) {
      for (const value of saved) {
        const item = document.createElement('p');
        item.textContent = value;
        form.append(item);
      }
      return;
    }
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = 'Save and Continue';
    next.onclick = () => {
      if (!form.checkValidity()) return;
      for (const field of form.querySelectorAll('input,select')) {
        saved.push(field.type === 'file' ? field.files[0].name : field.value);
      }
      show(i + 1);
    };
    form.append(next);
  }
  show(0);
</script>`;

for (const engine of process.env.PLAINHAND_CROSS_BROWSER === '1' ? [chromium, firefox] : [chromium]) {
  test(`Workday fixture in ${engine.name()}: sign-in, profile, experience and manual decisions through unsent review`, async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'plainhand-workday-review-'));
    const accounts = new Set();
    const registration = WORKDAY_SIGN_IN + `
      <button type="button" id="register">Create local test account</button>
      <script>
        document.querySelector('#register').onclick = async () => {
          const email = document.querySelector('#wd-email');
          if (email.value && email.checkValidity() && await window.registerFixture(email.value)) {
            location.reload();
          }
        };
      </script>`;
    const { runtime, requests } = await workdayRuntime({
      engine, fixturePage: () => accounts.has(dana.email) ? WORKDAY_REVIEW : registration,
    });
    t.after(async () => { await runtime.closeAll(); await rm(root, { recursive: true, force: true }); });
    const job = { id: 'wd-review', url: WORKDAY_APPLY + '/applyManually' };
    const pdf = path.join(root, 'fictional-resume.pdf');
    const { textPdf } = await import('./helpers/hosted-onboarding.mjs');
    await writeFile(pdf, textPdf({ text: 'Dana Whitfield - Customer Success Manager - Fictional QA resume' }));
    await runtime.open(job, true);
    const { page } = runtime.sessions.get(job.id);
    assert.equal((await runtime.status(job.id)).state, 'login');
    await assert.rejects(runtime.fill(job, {}, pdf));
    assert.deepEqual(await page.locator('input').evaluateAll(nodes => nodes.map(n => n.value)), ['', '']);

    // The test person registers locally. No identity provider or employer is contacted.
    await page.exposeFunction('registerFixture', email => {
      if (email !== dana.email || accounts.has(email)) return false;
      accounts.add(email);
      return true;
    });
    await page.locator('#wd-email').fill(dana.email);
    await page.locator('#register').click();
    await page.locator('h2').waitFor({ timeout: 5000 });
    assert.deepEqual([...accounts], [dana.email]);
    assert.equal(await page.locator('h2').innerText(), 'My Information');
    const advance = async expected => {
      const result = await runtime.advance(job);
      assert.ok(result.advanced, JSON.stringify(result));
      assert.equal(await page.locator('h2').innerText(), expected);
    };
    let fields = await runtime.inspect(job);
    const answers = defaultFieldAnswers(fields, dana);
    answers[fields.find(f => /Country/.test(f.label)).key] = 'United States of America';
    await runtime.fill(job, answers, pdf);
    assert.deepEqual(await page.locator('input').evaluateAll(nodes => nodes.map(n => n.value)),
      ['Dana', 'Whitfield', dana.email, dana.phone]);
    await advance('My Experience');
    fields = await runtime.inspect(job);
    const experience = defaultFieldAnswers(fields, dana);
    experience[fields.find(f => f.label === 'Job Title').key] = 'Customer Success Manager';
    await runtime.fill(job, experience, pdf);
    assert.equal(await page.locator('[name=jobTitle]').inputValue(), 'Customer Success Manager');
    assert.equal(await page.locator('[name=resume]').evaluate(el => el.files[0]?.name), path.basename(pdf));
    assert.equal(await page.locator('[name=resume]').evaluate(el => el.files[0].text()), await readFile(pdf, 'utf8'));
    await advance('Application Questions');
    for (const [choice, next] of [['No', 'Voluntary Disclosures'], ['Decline to answer', 'Self Identify'], ['Decline to answer', 'Review']]) {
      fields = await runtime.inspect(job);
      const plan = defaultFieldAnswers(fields, dana);
      assert.ok(!plan[fields[0].key]);
      await runtime.fill(job, plan, pdf);
      assert.equal(await page.locator('select').inputValue(), '');
      if (next === 'Voluntary Disclosures') assert.equal((await runtime.advance(job)).state, 'needs-answers');
      // Only the fictional person makes the sensitive choice.
      await page.locator('select').selectOption({ label: choice });
      await advance(next);
    }
    assert.equal((await runtime.status(job.id)).state, 'review');
    const review = await page.locator('form p').allTextContents();
    assert.deepEqual(review, [
      'United States of America', 'Dana', 'Whitfield', dana.email, dana.phone,
      'Customer Success Manager', path.basename(pdf), 'No', 'Decline to answer', 'Decline to answer',
    ]);
    assert.equal((await runtime.advance(job)).advanced, false);
    await assert.rejects(runtime.fill(job, {}, pdf));
    assert.equal(await page.evaluate(() => window.submissions), 0);
    assert.equal(await page.evaluate(() => window.submitClicks), 0);
    assert.deepEqual(requests.map(r => r.method), ['GET', 'GET']);
    if (process.env.PLAINHAND_WORKDAY_REVIEW === '1' && engine === firefox) {
      const out = path.resolve('output/workday-fixture');
      await mkdir(out, { recursive: true });
      const labels = ['Country', 'First name', 'Last name', 'Email', 'Phone', 'Job title',
        'Résumé', 'Sponsorship needed', 'Gender', 'Disability status'];
      const rows = review.map((value, i) => {
        const safe = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
        const content = i === 6 ? `<a href="fictional-resume.pdf">${safe}</a>` : safe;
        return `<tr><th scope="row">${labels[i]}</th><td>${content}</td></tr>`;
      });
      await writeFile(path.join(out, 'review.html'), `<!doctype html><html lang="en">
        <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Plainhand QA · Workday simulation · Review</title>
        <style>
          body{font:16px/1.5 system-ui;color:#192d39;background:#f4f7f8;margin:4vh auto;padding:0 5%;max-width:720px}
          header{color:#136357;font-weight:700}h1{margin:12px 0 0}p{margin:6px 0 20px}
          table{border-collapse:collapse;width:100%;background:white}
          th,td{padding:10px 14px;text-align:left;border-bottom:1px solid #dce4e7;overflow-wrap:anywhere}
          th{width:40%;font-weight:500;color:#435867}a{color:#00655a}footer{margin:18px 0}
        </style>
        <header>Plainhand QA · Local Workday simulation · Step 7 of 7</header>
        <h1>Application review</h1><p>Fictional candidate · Firefox test · No employer received this information.</p>
        <table>${rows.join('')}</table>
        <footer><strong>Stopped before submission.</strong> The test simulated the candidate’s last three choices.
        Plainhand left those fields blank for the candidate. This copy is read-only.</footer></html>`);
      await writeFile(path.join(out, path.basename(pdf)), await readFile(pdf));
    }
  });
}
