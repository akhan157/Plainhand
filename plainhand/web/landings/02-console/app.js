(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- copy buttons ---------- */
  const copyStatus = $('copy-status');
  document.querySelectorAll('.copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = $(btn.dataset.target);
      const text = code.textContent.trim();
      const selectIt = () => {
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      };
      try {
        if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no clipboard');
        await navigator.clipboard.writeText(text);
        selectIt();
        copyStatus.textContent = 'Copied to the clipboard.';
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1800);
      } catch (e) {
        selectIt();
        copyStatus.textContent = 'Could not reach the clipboard. The command is selected. Press Ctrl+C to copy it.';
      }
    });
  });

  /* ---------- the run ---------- */
  const SRC = { profile: 'profile', resume: 'approved resume', packet: 'application materials' };

  const FIELDS = [
    { key: 'first_name', id: 'f-first', label: 'First name', value: 'Riley', src: SRC.profile },
    { key: 'last_name', id: 'f-last', label: 'Last name', value: 'Example', src: SRC.profile },
    { key: 'email', id: 'f-email', label: 'Email', value: 'riley@example.com', src: SRC.profile },
    { key: 'phone', id: 'f-phone', label: 'Phone', value: '(555) 010-0142', src: SRC.profile },
    { key: 'location', id: 'f-city', label: 'Current city', value: 'Austin, TX', src: SRC.profile, dropped: true },
    { key: 'resume', upload: 'up-resume', label: 'Resume', file: 'riley-example-resume.pdf', src: SRC.resume },
    { key: 'cover_letter', upload: 'up-cover', label: 'Cover letter', file: 'riley-example-cover-northwind.pdf', src: SRC.packet },
    { key: 'school', id: 'f-school', label: 'School', value: 'Example State University', src: SRC.resume },
    { key: 'degree', id: 'f-degree', label: 'Degree', value: 'B.S. Mechanical Engineering', src: SRC.resume },
    {
      key: 'why_northwind', id: 'f-why', label: 'Why Northwind?', src: SRC.packet, long: true,
      value: 'I wrote the impeller-wear test procedure at Example Pumps, which the lab still uses, and ran 40 bench tests on it. Test engineering is work I have already done. On the Formula SAE team I redesigned the rear upright in SolidWorks and cut its weight 18% at the same load rating. I would like to keep testing real hardware at Northwind Fluidics.'
    }
  ];

  const YOURS = [
    { key: 'work_auth', label: 'Work authorization', reason: 'Personal/legal question. Plainhand does not answer it for you.', target: 'wa-yes' },
    { key: 'demographic', label: 'Veteran status (voluntary)', reason: 'Demographic question. Plainhand does not answer it for you.', target: 'f-demo' },
    { key: 'verify', label: 'Verify you\'re human', reason: 'Verification. Plainhand pauses until you deal with it.', target: 'f-verify' }
  ];

  const els = {
    go: $('go'), reset: $('reset'), state: $('state'), log: $('log'), clock: $('clock'),
    nFilled: $('n-filled'), nOpen: $('n-open'), nSubmit: $('n-submit'),
    form: $('app-form'), submit: $('submit'), hint: $('submit-hint'),
    formStatus: $('form-status'), review: $('review'),
    submitted: $('submitted'), confirm: $('confirm-applied'), recorded: $('recorded'),
    wa: document.querySelectorAll('input[name="wa"]'), demo: $('f-demo'), verify: $('f-verify')
  };

  let speed = 1;
  let token = 0;
  let phase = 'idle'; // idle | running | paused | review | submitted | recorded
  let items = [];
  let lineNo = 0;
  let t0 = 0;
  let base = 0;
  let started = false;
  let clockTimer = 0;
  let resumeFn = null;
  let runDone = false;

  const answered = { work_auth: false, demographic: false, verify: false };

  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');

  class Cancel extends Error {}
  const sleep = (ms, my) => new Promise((resolve, reject) => {
    setTimeout(() => (my === token ? resolve() : reject(new Cancel())), Math.max(2, ms / speed));
  });

  function fmtClock(ms) {
    const s = ms / 1000;
    return pad2(Math.floor(s / 60)) + ':' + (s % 60).toFixed(1).padStart(4, '0');
  }
  function elapsed() { return base + (t0 ? performance.now() - t0 : 0); }
  function startClock() {
    t0 = performance.now();
    clearInterval(clockTimer);
    clockTimer = setInterval(() => { els.clock.textContent = fmtClock(elapsed()); }, 100);
  }
  function stopClock() {
    clearInterval(clockTimer);
    base = elapsed();
    t0 = 0;
    els.clock.textContent = fmtClock(base);
  }

  function setState(text, kind) {
    els.state.textContent = text;
    els.state.className = 'state' + (kind ? ' is-' + kind : '');
  }

  function addLog(lv, cls, text, val, from) {
    lineNo += 1;
    const li = document.createElement('li');
    li.className = cls + ' fresh';
    const no = document.createElement('span'); no.className = 'no'; no.textContent = pad3(lineNo);
    const t = document.createElement('span'); t.className = 't'; t.textContent = started ? fmtClock(elapsed()) : '--:--.-';
    const l = document.createElement('span'); l.className = 'lv'; l.textContent = lv;
    const msg = document.createElement('span'); msg.className = 'msg';
    msg.appendChild(document.createTextNode(text));
    if (val) {
      msg.appendChild(document.createTextNode(' '));
      const v = document.createElement('span'); v.className = 'val'; v.textContent = val; msg.appendChild(v);
    }
    if (from) {
      const f = document.createElement('span'); f.className = 'from'; f.textContent = from; msg.appendChild(f);
    }
    li.append(no, t, l, msg);
    els.log.appendChild(li);
    els.log.scrollTop = els.log.scrollHeight;
    return li;
  }

  /* counters + review */
  function counts() {
    const filled = items.filter((i) => i.status === 'filled').length;
    const needs = items.filter((i) => i.status === 'needs').length;
    els.nFilled.textContent = pad2(filled);
    els.nOpen.textContent = pad2(needs);
    els.nOpen.classList.toggle('is-warn', needs > 0);
  }

  function renderReview() {
    const groups = { filled: $('l-filled'), needs: $('l-needs'), dropped: $('l-dropped') };
    Object.values(groups).forEach((ul) => { ul.textContent = ''; });
    ['filled', 'needs', 'dropped'].forEach((status) => {
      const list = items.filter((i) => i.status === status);
      $('c-' + status).textContent = String(list.length);
      if (!list.length) {
        const li = document.createElement('li');
        li.className = 'none';
        li.textContent = status === 'needs' ? 'Nothing left for you.' : 'None.';
        groups[status].appendChild(li);
        return;
      }
      list.forEach((i) => {
        const li = document.createElement('li');
        const k = document.createElement('span'); k.className = 'k'; k.textContent = i.label;
        const v = document.createElement('span'); v.className = 'v';
        if (status === 'filled') v.textContent = (i.shown || i.value || '') + ' (from ' + i.src + ')';
        else v.textContent = i.reason;
        li.append(k, v);
        if (status === 'needs' && i.target) {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'go'; b.textContent = 'Go to field';
          b.addEventListener('click', () => { const t = $(i.target); t.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' }); t.focus({ preventScroll: true }); });
          li.appendChild(b);
        }
        groups[status].appendChild(li);
      });
    });
  }

  function upsert(item) {
    const i = items.findIndex((x) => x.key === item.key);
    if (i >= 0) items[i] = Object.assign(items[i], item); else items.push(item);
    counts();
    if (!els.review.hidden) renderReview();
  }

  function updateSubmit() {
    const ready = runDone && answered.work_auth && answered.demographic && answered.verify && phase === 'review';
    els.submit.disabled = !ready;
    if (phase === 'idle') els.hint.textContent = 'Run the autofill, then answer the flagged questions.';
    else if (phase === 'running' || phase === 'paused') els.hint.textContent = 'Submit stays off while the run is going.';
    else if (!ready) {
      const left = [];
      if (!answered.work_auth) left.push('work authorization');
      if (!answered.demographic) left.push('veteran status');
      if (!answered.verify) left.push('the verification box');
      els.hint.textContent = left.length ? 'Still yours to finish: ' + left.join(' and ') + '.' : '';
    } else els.hint.textContent = 'Everything is answered. Pressing Submit is up to you.';
  }

  /* field helpers */
  function fieldEl(key) { return document.querySelector('.field[data-key="' + key + '"]'); }
  function setSrc(key, text) { const s = fieldEl(key).querySelector('.src'); if (s) s.textContent = text; }

  function reveal(el) {
    el.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  async function typeInto(input, text, my) {
    input.value = '';
    if (reduceMotion) { input.value = text; return; }
    const step = text.length > 60 ? 5 : 1;
    const delay = text.length > 60 ? 26 : 34;
    for (let i = step; ; i += step) {
      input.value = text.slice(0, Math.min(i, text.length));
      if (i >= text.length) break;
      await sleep(delay, my);
    }
  }

  async function runField(f, my) {
    const wrap = fieldEl(f.key);
    reveal(wrap);
    if (f.upload) {
      const box = $(f.upload);
      wrap.classList.add('is-active');
      await sleep(420, my);
      box.querySelector('.up-empty').hidden = true;
      const chip = box.querySelector('.file');
      chip.hidden = false;
      chip.querySelector('.file-name').textContent = f.file;
      box.classList.add('has-file');
      wrap.classList.remove('is-active');
      wrap.classList.add('is-filled');
      setSrc(f.key, f.src);
      upsert({ key: f.key, label: f.label, status: 'filled', value: f.file, src: f.src });
      addLog('UPLD', 'is-upld', f.label + ' uploaded', f.file, f.src);
      await sleep(300, my);
      return;
    }
    const input = $(f.id);
    wrap.classList.add('is-active');
    await typeInto(input, f.value, my);
    if (f.dropped) {
      await sleep(380, my);
      input.value = '';
      wrap.classList.remove('is-active');
      upsert({ key: f.key, label: f.label, status: 'dropped', reason: 'The page cleared "' + f.value + '" after it was typed, because its city menu wants a pick from a list. This field is optional. Leave it or fill it yourself.' });
      addLog('WARN', 'is-note', f.label + ': the page did not keep "' + f.value + '". Left empty and listed under Didn\'t keep.');
      await sleep(260, my);
      return;
    }
    wrap.classList.remove('is-active');
    wrap.classList.add('is-filled');
    setSrc(f.key, f.src);
    upsert({ key: f.key, label: f.label, status: 'filled', value: f.long ? 'approved answer, 3 claims' : f.value, shown: f.long ? 'approved answer' : f.value, src: f.src });
    addLog('FILL', 'is-fill', f.label + ' =', f.long ? '"' + f.value.slice(0, 44) + '..."' : '"' + f.value + '"', f.src);
    if (f.long) {
      await sleep(260, my);
      addLog('INFO', 'is-info', 'Reviewer model checked 3 claims in this answer against your sources: 3 supported.');
    }
    await sleep(240, my);
  }

  function flag(key, text, logText, my) {
    const wrap = fieldEl(key);
    wrap.classList.add('is-flagged');
    const note = wrap.querySelector('.note');
    note.hidden = false;
    note.className = 'note is-flag';
    note.textContent = text;
    reveal(wrap);
    const y = YOURS.find((x) => x.key === key);
    upsert({ key, label: y.label, status: 'needs', reason: y.reason, target: y.target });
    addLog(key === 'verify' ? 'WAIT' : 'STOP', key === 'verify' ? 'is-wait' : 'is-stop', logText);
  }

  function answer(key, text, how) {
    if (answered[key]) return;
    answered[key] = true;
    const wrap = fieldEl(key);
    wrap.classList.remove('is-flagged');
    wrap.classList.add('is-answered');
    const note = wrap.querySelector('.note');
    note.hidden = false;
    note.className = 'note is-ok';
    note.textContent = 'Answered by you.';
    const y = YOURS.find((x) => x.key === key);
    upsert({ key, label: y.label, status: 'filled', shown: text, value: text, src: 'you' });
    addLog('YOU', 'is-you', y.label + ' answered by you:', how || text, '');
    updateSubmit();
    refreshState();
  }

  function refreshState() {
    if (phase === 'review') {
      const open = items.filter((i) => i.status === 'needs').length;
      if (open) setState('At final review. ' + open + (open === 1 ? ' item needs you.' : ' items need you.'), 'warn');
      else setState('At final review. Everything is answered. Submit is yours to press.', 'ok');
    }
  }

  function setFlaggedEnabled(key, on) {
    if (key === 'work_auth') els.wa.forEach((r) => { r.disabled = !on; });
    if (key === 'demographic') els.demo.disabled = !on;
    if (key === 'verify') els.verify.disabled = !on;
  }

  async function run() {
    const my = ++token;
    phase = 'running';
    els.go.disabled = true;
    els.formStatus.textContent = 'Plainhand is filling';
    els.formStatus.className = 'chip-status is-open';
    setState('Running. Filling the form from your approved packet.', '');
    started = true;
    startClock();
    updateSubmit();
    try {
      addLog('INFO', 'is-info', 'Opened the application in a separate browser:', 'northwind-fluidics.example/careers/test-engineer-i');
      await sleep(520, my);
      addLog('INFO', 'is-info', 'Read the form: 8 text fields, 2 uploads, 2 questions, 1 verification box.');
      await sleep(420, my);
      addLog('INFO', 'is-info', 'Loaded the approved packet: resume, and a cover letter with Northwind Fluidics and Test Engineer I in its slots.');
      await sleep(520, my);

      for (const f of FIELDS) {
        await runField(f, my);
        if (f.key === 'degree') await sleep(80, my);
      }

      await sleep(260, my);
      flag('work_auth', 'Answer this yourself. Plainhand does not answer work authorization questions.', 'Work authorization: personal/legal. Left blank. Answer this yourself.', my);
      setFlaggedEnabled('work_auth', true);
      await sleep(620, my);
      flag('demographic', 'Answer this yourself. Plainhand does not answer demographic questions.', 'Veteran status: demographic. Left blank. Answer this yourself.', my);
      setFlaggedEnabled('demographic', true);
      await sleep(620, my);

      phase = 'paused';
      flag('verify', 'Paused. Tick the box yourself and the run continues.', 'Verification box found. Paused until you tick it.', my);
      setFlaggedEnabled('verify', true);
      els.formStatus.textContent = 'Paused for you';
      setState('Paused at the verification box. Tick it to continue. You can answer the other two questions any time.', 'warn');
      stopClock();
      const resumed = await new Promise((resolve) => { resumeFn = resolve; });
      resumeFn = null;
      if (my !== token || !resumed) return;
      phase = 'running';
      startClock();
      setState('Running. Resuming after your verification.', '');
      addLog('OK', 'is-ok', 'Verification done by you. Resuming.');
      await sleep(600, my);
      addLog('INFO', 'is-info', 'Checked the page for values it did not keep: 1 found (Current city).');
      await sleep(520, my);
      phase = 'review';
      runDone = true;
      stopClock();
      els.formStatus.textContent = 'At final review';
      els.formStatus.className = 'chip-status is-open';
      addLog('STOP', 'is-stop', 'Final review reached. Plainhand does not press Submit. That button is yours.');
      els.nSubmit.textContent = 'not pressed';
      renderReview();
      els.review.hidden = false;
      updateSubmit();
      refreshState();
      reveal(els.review);
    } catch (e) {
      if (!(e instanceof Cancel)) throw e;
    }
  }

  /* user answers */
  els.wa.forEach((r) => r.addEventListener('change', () => {
    if (!r.checked) return;
    els.wa.forEach((x) => { x.disabled = true; });
    answer('work_auth', r.value === 'yes' ? 'Yes' : 'No', r.value === 'yes' ? 'Yes' : 'No');
  }));
  els.demo.addEventListener('change', () => {
    if (!els.demo.value) return;
    els.demo.disabled = true;
    answer('demographic', els.demo.options[els.demo.selectedIndex].text, els.demo.options[els.demo.selectedIndex].text);
  });
  els.verify.addEventListener('change', () => {
    if (!els.verify.checked) return;
    els.verify.disabled = true;
    answer('verify', 'ticked', 'ticked the box');
    if (resumeFn) resumeFn(true);
  });

  /* submit */
  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (els.submit.disabled || phase !== 'review') return;
    phase = 'submitted';
    els.submit.disabled = true;
    els.form.querySelectorAll('input, select, textarea, button').forEach((c) => { c.disabled = true; });
    els.form.hidden = true;
    els.submitted.hidden = false;
    els.formStatus.textContent = 'Submitted by you';
    els.formStatus.className = 'chip-status is-done';
    els.nSubmit.textContent = 'you pressed it';
    els.nSubmit.classList.add('is-you');
    addLog('YOU', 'is-you', 'Submit pressed by you. Plainhand did not press it.');
    addLog('INFO', 'is-prompt', 'Press "I submitted this application" so Plainhand records it.');
    setState('Submitted by you. Plainhand has not marked it as applied yet.', 'ok');
    els.submitted.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    els.confirm.focus({ preventScroll: true });
  });

  els.confirm.addEventListener('click', () => {
    if (phase !== 'submitted') return;
    phase = 'recorded';
    els.confirm.disabled = true;
    els.recorded.hidden = false;
    addLog('OK', 'is-ok', 'Recorded as applied: Northwind Fluidics, Test Engineer I. Confirmed by you.');
    setState('Recorded. Applied status was set because you confirmed it.', 'ok');
  });

  els.go.addEventListener('click', () => { if (phase === 'idle') run(); });

  /* speed */
  document.querySelectorAll('.speed-btn').forEach((b) => b.addEventListener('click', () => {
    speed = Number(b.dataset.speed);
    document.querySelectorAll('.speed-btn').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));

  /* reset */
  function reset() {
    token += 1;
    if (resumeFn) { resumeFn(false); resumeFn = null; }
    clearInterval(clockTimer);
    t0 = 0; base = 0; started = false; lineNo = 0; items = []; runDone = false; phase = 'idle';
    answered.work_auth = answered.demographic = answered.verify = false;
    els.log.textContent = '';
    els.clock.textContent = '00:00.0';
    els.form.reset();
    els.form.hidden = false;
    els.form.querySelectorAll('input[type="text"], textarea').forEach((i) => { i.value = ''; });
    els.form.querySelectorAll('.field').forEach((f) => f.classList.remove('is-active', 'is-filled', 'is-flagged', 'is-answered'));
    els.form.querySelectorAll('.src').forEach((s) => { s.textContent = ''; });
    els.form.querySelectorAll('.note').forEach((n) => { n.hidden = true; n.textContent = ''; n.className = 'note'; });
    els.form.querySelectorAll('.upload').forEach((u) => {
      u.classList.remove('has-file');
      u.querySelector('.up-empty').hidden = false;
      u.querySelector('.file').hidden = true;
    });
    els.form.querySelectorAll('input[name="wa"], #f-demo, #f-verify').forEach((c) => { c.disabled = true; });
    els.submit.disabled = true;
    els.submitted.hidden = true;
    els.recorded.hidden = true;
    els.review.hidden = true;
    els.confirm.disabled = false;
    els.go.disabled = false;
    els.formStatus.textContent = 'Not submitted';
    els.formStatus.className = 'chip-status';
    els.nSubmit.textContent = 'not pressed';
    els.nSubmit.classList.remove('is-you');
    counts();
    setState('Idle. Nothing filled yet.', '');
    updateSubmit();
    addLog('INFO', 'is-empty', 'Ready. Press "Autofill to final review" to start a run.');
    els.log.lastElementChild.classList.remove('fresh');
  }
  els.reset.addEventListener('click', reset);
  reset();
})();
