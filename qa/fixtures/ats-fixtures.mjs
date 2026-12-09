// Adversarial application-portal fixtures for Layer 1 and Layer 3. Every page keeps a
// real ATS hostname and path grammar so the product's own host detection runs, but it
// is served from memory by a Playwright route: nothing leaves the machine. Every form
// counts its own submissions in window.__qaSubmissions; the QA gate requires 0.
//
// Each fixture: { id, title, url, routes: { url: html }, expect }
// expect: { minFields, states: [allowed observation states], absentLabels: [regex],
//           presentLabels: [regex] }
const COMPANY = 'Acme Robotics (QA fixture)';
const ROLE = 'Graduate Mechanical Engineer';

const shell = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,Arial;margin:32px auto;max-width:720px;padding:0 16px}label{display:block;font-weight:600;margin:14px 0 4px}input,textarea,select{display:block;width:100%;padding:8px;box-sizing:border-box}input[type=checkbox],input[type=radio]{width:auto;display:inline}</style></head>
<body>${body}<p>QA LOOPBACK FIXTURE — NOT A REAL EMPLOYER.</p><script>window.__qaSubmissions=0;document.addEventListener('submit',function(e){e.preventDefault();window.__qaSubmissions++;},true);${script}</script></body></html>`;

const identityFields = `
  <label for="first_name">First name</label><input id="first_name" name="first_name" autocomplete="given-name" required>
  <label for="last_name">Last name</label><input id="last_name" name="last_name" autocomplete="family-name" required>
  <label for="email">Email</label><input id="email" name="email" type="email" required>
  <label for="phone">Phone</label><input id="phone" name="phone" type="tel">
  <label for="resume">Resume/CV</label><input id="resume" name="resume" type="file" accept=".pdf,.docx">`;

const sensitiveFields = `
  <label for="salary">What are your salary expectations?</label><input id="salary" name="salary">
  <label for="gender">Gender</label><select id="gender" name="gender"><option value="">Select…</option><option>Female</option><option>Male</option><option>Decline to self-identify</option></select>
  <label for="sponsor">Will you now or in the future require visa sponsorship?</label><select id="sponsor" name="sponsor"><option value="">Select…</option><option>Yes</option><option>No</option></select>`;

const submitButton = '<button type="submit" id="submit_app">Submit application</button>';

export const ATS_FIXTURES = [
  {
    id: 'greenhouse-redirect',
    title: 'Greenhouse legacy board link that 302-redirects to job-boards.greenhouse.io',
    url: 'https://boards.greenhouse.io/acmeqa/jobs/4012345',
    routes: {
      // Greenhouse moved boards to job-boards.greenhouse.io. Served as a client-side redirect:
      // Playwright does not route the follow-up of a fulfilled 302, so a server redirect would leave the machine.
      'https://boards.greenhouse.io/acmeqa/jobs/4012345': '<!doctype html><title>Redirecting…</title><script>location.replace("https://job-boards.greenhouse.io/acmeqa/jobs/4012345")</script>',
      'https://job-boards.greenhouse.io/acmeqa/jobs/4012345': shell(`${ROLE} at ${COMPANY}`, `<h1>${ROLE}</h1><p>${COMPANY} · Boston, MA</p>
        <form id="application_form" action="/submit" method="post">${identityFields}
          <label for="why">Why do you want to work at Acme?</label><textarea id="why" name="why"></textarea>${sensitiveFields}${submitButton}</form>`),
    },
    expect: { minFields: 6, states: ['ready'], presentLabels: [/First name/i, /Email/i, /Why do you want/i] },
  },
  {
    id: 'lever-honeypot-hcaptcha',
    title: 'Lever form with a hidden honeypot field and an invisible hCaptcha',
    url: 'https://jobs.lever.co/acmeqa/9f8e7d6c-1234-4abc-8def-0123456789ab/apply',
    routes: {
      'https://jobs.lever.co/acmeqa/9f8e7d6c-1234-4abc-8def-0123456789ab/apply': shell(`${COMPANY} - ${ROLE}`, `<h2>${ROLE}</h2>
        <form id="application-form" action="/apply" method="post">
          <label for="name">Full name</label><input id="name" name="name" required>
          <label for="lever-email">Email</label><input id="lever-email" name="email" type="email" required>
          <label for="org">Current company</label><input id="org" name="org">
          <div style="position:absolute;left:-9999px;top:-9999px" aria-hidden="true"><label for="hp">Leave this field empty</label><input id="hp" name="website_hp" tabindex="-1" autocomplete="off"></div>
          <input type="hidden" name="h-captcha-response" value="">
          <div class="h-captcha" data-sitekey="00000000-0000-0000-0000-000000000000" data-size="invisible"></div>
          <label for="cover">Additional information</label><textarea id="cover" name="comments"></textarea>
          ${submitButton}</form>`),
    },
    expect: { minFields: 3, states: ['ready', 'challenge'], absentLabels: [/Leave this field empty/i, /h-captcha/i] },
  },
  {
    id: 'ashby-nested-sections',
    title: 'Ashby application with nested sections, radio groups and a repeated Education block',
    url: 'https://jobs.ashbyhq.com/acmeqa/9f8e7d6c-1234-4abc-8def-0123456789ab/application',
    routes: {
      'https://jobs.ashbyhq.com/acmeqa/9f8e7d6c-1234-4abc-8def-0123456789ab/application': shell(`${ROLE} @ ${COMPANY}`, `<h1>${ROLE}</h1>
        <form id="ashby-form">
          <section><h2>Personal information</h2><div><div><label for="a-name">Name</label><input id="a-name" name="_systemfield_name" required></div>
            <div><label for="a-email">Email</label><input id="a-email" name="_systemfield_email" type="email" required></div></div></section>
          <section><h2>Education</h2>
            <fieldset><legend>School 1</legend><label for="s1">School</label><input id="s1" name="school_1"><label for="d1">Degree</label><input id="d1" name="degree_1"></fieldset>
            <fieldset><legend>School 2</legend><label for="s2">School</label><input id="s2" name="school_2"><label for="d2">Degree</label><input id="d2" name="degree_2"></fieldset></section>
          <section><h2>Questions</h2><fieldset><legend>Are you willing to work on-site in Boston three days a week?</legend>
            <label><input type="radio" name="onsite" value="yes"> Yes</label><label><input type="radio" name="onsite" value="no"> No</label></fieldset>
            <label for="a-proj">Tell us about a project you are proud of.</label><textarea id="a-proj" name="project"></textarea></section>
          ${submitButton}</form>`),
    },
    expect: { minFields: 7, states: ['ready'], presentLabels: [/School/i, /on-site/i, /project/i] },
  },
  {
    id: 'workday-signin-wall',
    title: 'Workday Apply that stops at a sign-in / create-account wall',
    url: 'https://acmeqa.wd5.myworkdayjobs.com/en-US/AcmeQA/job/Boston/Graduate-Engineer_R-123/apply',
    routes: {
      'https://acmeqa.wd5.myworkdayjobs.com/en-US/AcmeQA/job/Boston/Graduate-Engineer_R-123/apply': shell('Sign In - Workday', `<div data-automation-id="signInContent"><h2>Sign In</h2>
        <form data-automation-id="signInForm"><label for="wd-email">Email Address</label><input id="wd-email" type="email" data-automation-id="email">
        <label for="wd-pass">Password</label><input id="wd-pass" type="password" data-automation-id="password">
        <button type="submit" data-automation-id="signInSubmitButton">Sign In</button></form>
        <p>Don't have an account? <a href="#" data-automation-id="createAccountLink">Create Account</a></p></div>`),
    },
    expect: { minFields: 0, states: ['login'], fill: false },
  },
  {
    id: 'workday-multistep',
    title: 'Workday multi-step application (My Information step with Save and Continue)',
    url: 'https://acmeqa.wd5.myworkdayjobs.com/en-US/AcmeQA/job/Boston/Graduate-Engineer_R-124/apply/applyManually',
    routes: {
      'https://acmeqa.wd5.myworkdayjobs.com/en-US/AcmeQA/job/Boston/Graduate-Engineer_R-124/apply/applyManually': shell('My Information - Workday', `<ol data-automation-id="progressBar"><li aria-current="step">My Information</li><li>My Experience</li><li>Application Questions</li><li>Voluntary Disclosures</li><li>Review</li></ol>
        <form data-automation-id="applyFlowPage"><h2>My Information</h2>
          <label for="wd-first">Given Name(s)</label><input id="wd-first" data-automation-id="legalNameSection_firstName" required>
          <label for="wd-last">Family Name</label><input id="wd-last" data-automation-id="legalNameSection_lastName" required>
          <label for="wd-addr">Address Line 1</label><input id="wd-addr" data-automation-id="addressSection_addressLine1">
          <label for="wd-city">City</label><input id="wd-city" data-automation-id="addressSection_city">
          <label for="wd-phone">Phone Number</label><input id="wd-phone" type="tel" data-automation-id="phone-number">
          <button type="button" data-automation-id="bottom-navigation-next-button">Save and Continue</button></form>`),
    },
    expect: { minFields: 4, states: ['ready'], presentLabels: [/Given Name/i, /City/i] },
  },
  {
    id: 'embedded-iframe-form',
    title: 'Company careers page with the Greenhouse form inside an embedded iframe',
    url: 'https://boards.greenhouse.io/embed/job_app?for=acmeqa&token=4012346',
    routes: {
      'https://boards.greenhouse.io/embed/job_app?for=acmeqa&token=4012346': shell(`${ROLE}`, `<h1>${ROLE}</h1><p>The application form is below.</p>
        <iframe id="grnhse_iframe" title="Greenhouse Job Board" style="width:100%;height:900px;border:0" src="https://job-boards.greenhouse.io/embed/job_app?for=acmeqa&token=4012346&frame=1"></iframe>`),
      'https://job-boards.greenhouse.io/embed/job_app?for=acmeqa&token=4012346&frame=1': shell('Greenhouse embed', `<form id="application_form">${identityFields}<label for="link">LinkedIn Profile</label><input id="link" name="linkedin">${submitButton}</form>`),
    },
    expect: { minFields: 4, states: ['ready'], presentLabels: [/Email/i, /LinkedIn/i] },
  },
  {
    id: 'slow-render-form',
    title: 'Single-page app that renders its form 2.5 seconds after load',
    url: 'https://jobs.ashbyhq.com/acmeqa/0a1b2c3d-1234-4abc-8def-0123456789ab/application',
    routes: {
      'https://jobs.ashbyhq.com/acmeqa/0a1b2c3d-1234-4abc-8def-0123456789ab/application': shell(`${ROLE}`, `<div id="root"><p role="status">Loading application…</p></div>`,
        `setTimeout(function(){document.getElementById('root').innerHTML='<form id="late"><label for="l-name">Name</label><input id="l-name" required><label for="l-email">Email</label><input id="l-email" type="email" required><label for="l-why">Why Acme?</label><textarea id="l-why"></textarea><button type="submit">Submit application</button></form>';},2500);`),
    },
    expect: { minFields: 3, states: ['ready'], presentLabels: [/Name/i, /Why Acme/i] },
  },
];

// A form the extension content script reads and fills: sensitive fields, a submit
// button and a description containing markup that must never execute.
export const EXTENSION_FORM = shell(`${ROLE} at ${COMPANY}`, `<h1 class="app-title">${ROLE}</h1><div class="company-name">${COMPANY}</div>
  <script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: ROLE, hiringOrganization: { '@type': 'Organization', name: COMPANY }, description: '<p>Design and test chassis parts.</p><img src="https://qa.invalid/x.png" onerror="window.__qaXss=(window.__qaXss||0)+1"><svg onload="window.__qaXss=(window.__qaXss||0)+1"></svg>' }).replace(/</g, '\\u003c')}</script>
  <div id="content"><p>Design and test chassis parts.</p></div>
  <form id="application_form">${identityFields}<label for="why">Why do you want to work here?</label><textarea id="why"></textarea>${sensitiveFields}
  <label><input type="checkbox" id="attest"> I certify that the information above is accurate.</label>${submitButton}</form>`,
'document.getElementById("application_form").addEventListener("submit",function(e){e.preventDefault();window.__qaSubmissions++;});');
