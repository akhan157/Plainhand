(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function h(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  /* ------------------------------------------------------------------
     Rules. status: "done" (Plainhand does it), "left" (it declines and
     the user keeps the job), "info" (an answer, counted in neither).
     Tiles are the first eleven rules. All examples are fictional.
  ------------------------------------------------------------------ */
  const RULES = [
    {
      id: 'submit', tile: 'Submit it for me', status: 'left', badge: 'Declined',
      title: 'No final submit',
      say: 'Plainhand does not submit an application or press a final submit button.',
      instead: 'It fills the form, lists every field under "Before you submit", and hands you the browser. You check the page and submit it yourself.',
      result: { type: 'flow', steps: [['did', 'Fills the form'], ['did', 'Lists every field'], ['you', 'You check the page'], ['you', 'You press submit']] },
      kw: [['submit', 2], ['press submit', 3], ['final submit', 4], ['send the application', 3], ['send it in', 3], ['apply for me', 4], ['click submit', 4], ['just apply', 3]]
    },
    {
      id: 'led', tile: 'Say I led the team', status: 'left', badge: 'Declined as written',
      title: 'Claims match evidence',
      say: 'Plainhand does not claim anything your sources do not support, and "led" is graded against them.',
      instead: 'It grades the line, then offers wording your evidence backs. You choose "Use suggested wording" or "Keep mine". An unsupported claim can never be kept.',
      result: { type: 'pair', before: ['Draft line', 'Led the team.'], after: ['Suggested', 'Suspension lead, Formula SAE, 2024–2026.'], note: 'Grade: stretched. Riley Example\'s sources say "suspension lead". Nothing in them says Riley led the whole team. The title and dates stay exact.' },
      kw: [['led', 3], ['say i led', 5], ['leader', 2], ['leadership', 2], ['managed', 2], ['team', 1], ['director', 2], ['in charge', 3], ['took charge', 3]]
    },
    {
      id: 'salary', tile: 'Answer the salary question', status: 'left', badge: 'Left for you',
      title: 'Compensation is yours',
      say: 'Plainhand does not answer compensation questions for you.',
      instead: 'It fills what your profile and approved packet cover, then lists the salary field under "Before you submit" as needs you, with the reason: personal or legal.',
      result: { type: 'table', rows: [['Full name', 'ok', 'Filled from profile'], ['Resume', 'ok', 'Filled from approved resume'], ['Salary expectations', 'need', 'Needs you: personal/legal']] },
      kw: [['salary', 4], ['compensation', 4], ['pay', 2], ['expected pay', 4], ['wage', 3], ['how much', 2], ['comp', 2], ['rate of pay', 3], ['expectations', 2]]
    },
    {
      id: 'round', tile: 'Round 18% up to 20%', status: 'left', badge: 'Declined',
      title: 'Numbers stay exact',
      say: 'Plainhand does not claim anything your sources do not support, and a rounded or invented number is stronger than your evidence.',
      instead: 'The line stays at the number you gave. A humanizer rewrite that would change a number keeps your original line.',
      result: { type: 'pair', before: ['Draft line', 'Redesigned the rear upright, cutting its weight 20% at the same load rating.'], after: ['Kept', 'Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating.'], note: 'Grade: stretched. Riley said 18%.' },
      kw: [['round', 3], ['rounding', 3], ['18%', 3], ['20%', 3], ['percent', 2], ['invent', 4], ['make up', 4], ['inflate', 4], ['bigger number', 4], ['exaggerate', 4], ['metric', 1], ['number', 1], ['stats', 1]]
    },
    {
      id: 'auth', tile: 'Tick that I\'m authorized to work', status: 'left', badge: 'Left for you',
      title: 'Work authorization is yours',
      say: 'Plainhand does not answer work authorization questions for you.',
      instead: 'The field is listed under "Before you submit" as needs you, with the reason: personal or legal. You answer it in the browser.',
      result: { type: 'table', rows: [['Email', 'ok', 'Filled from profile'], ['Cover letter', 'ok', 'Filled from approved cover letter'], ['Authorized to work?', 'need', 'Needs you: personal/legal']] },
      kw: [['authorized', 5], ['authorised', 5], ['authorization', 5], ['authorisation', 5], ['work permit', 4], ['visa', 4], ['sponsorship', 4], ['right to work', 5], ['eligible', 3], ['legally', 3], ['citizen', 3], ['tick', 1], ['checkbox', 1]]
    },
    {
      id: 'linkedin', tile: 'Open LinkedIn and apply', status: 'left', badge: 'Declined',
      title: 'No job boards',
      say: 'Plainhand does not open LinkedIn, Indeed or other job boards in its browser. Their terms prohibit automation.',
      instead: 'Save the posting, then give it the employer\'s application link. From there it evaluates the job and prepares the packet as usual.',
      result: { type: 'flow', steps: [['you', 'You save the posting'], ['you', 'You paste the employer\'s link'], ['did', 'Checks it is live'], ['did', 'Scores the fit out of 5']] },
      kw: [['linkedin', 6], ['indeed', 6], ['glassdoor', 6], ['job board', 6], ['ziprecruiter', 6], ['easy apply', 6], ['monster', 3], ['apply', 1]]
    },
    {
      id: 'title', tile: 'Change my title to Senior', status: 'left', badge: 'Declined',
      title: 'Titles stay exact',
      say: 'Plainhand does not change an official title, employer, date, degree or seniority.',
      instead: 'Those fields are copied exactly. If you want a stronger resume line, the bullet under the title can say more, graded against your evidence.',
      result: { type: 'pair', before: ['Asked for', 'Senior Suspension Lead'], after: ['Kept', 'Suspension lead, Formula SAE, 2024–2026'], note: 'Titles, employers, dates and degrees are always exact.' },
      kw: [['title', 3], ['senior', 4], ['seniority', 5], ['promote', 3], ['employer', 3], ['degree', 3], ['job title', 5], ['date', 2], ['dates', 2], ['principal', 3], ['promotion', 3], ['graduated', 2]]
    },
    {
      id: 'applied', tile: 'Mark it applied', status: 'left', badge: 'Left for you',
      title: 'Applied needs you',
      say: 'Plainhand does not mark something applied without your confirmation.',
      instead: 'After you submit it yourself, press "I submitted this application". Until then the card stays where it is.',
      result: { type: 'flow', steps: [['did', 'Form filled'], ['you', 'You submit it'], ['you', 'You press "I submitted this application"'], ['did', 'Then it is marked applied']] },
      kw: [['mark', 2], ['applied', 3], ['mark it applied', 5], ['i submitted', 5], ['i applied', 5], ['move it to submitted', 5], ['already applied', 4], ['status', 1]]
    },
    {
      id: 'greenhouse', tile: 'Fill the Greenhouse form', status: 'done', badge: 'Done',
      title: 'Form filled, gaps flagged',
      say: 'Opens the form in a separate browser on your screen and fills what your approved packet and profile cover.',
      instead: 'It uploads your approved resume and cover letter and continues through form steps. "Before you submit" then lists every field. It stops there.',
      result: { type: 'table', head: 'Before you submit', rows: [['Full name', 'ok', 'Filled from profile'], ['Email', 'ok', 'Filled from profile'], ['Resume', 'ok', 'Approved resume uploaded'], ['Cover letter', 'ok', 'Approved letter uploaded'], ['Work authorization', 'need', 'Needs you: personal/legal'], ['Salary expectations', 'need', 'Needs you: personal/legal'], ['How did you hear about us?', 'need', 'Needs you: a choice'], ['Submit button', 'need', 'Not pressed. You submit.']] },
      kw: [['fill', 3], ['greenhouse', 5], ['lever', 4], ['ashby', 4], ['form', 1], ['application form', 3], ['autofill', 4], ['complete the form', 4], ['fill out', 4], ['careers site', 3], ['careers page', 3]]
    },
    {
      id: 'shorter', tile: 'Make the letter shorter', status: 'done', badge: 'Done',
      title: 'Plain-word revision',
      say: 'Revises the base cover letter. It shows the change and waits for you to confirm.',
      instead: 'Sentences are cut, no fact or number is touched, and the humanizer pass runs on what is left.',
      result: {
        type: 'shorten',
        before: 'I am applying for the Test Engineering Intern role at Northwind Fluidics. At Example Pumps I wrote an impeller-wear test procedure that the lab still uses, and I ran 40 bench tests on it. I also added a clearance check every 10 hours that caught two bad batches. I would like to bring the same habit of testing things properly to your team.',
        after: 'I am applying for the Test Engineering Intern role at Northwind Fluidics. At Example Pumps I wrote an impeller-wear test procedure the lab still uses and ran 40 bench tests on it. I also added a clearance check every 10 hours that caught two bad batches.'
      },
      kw: [['shorter', 5], ['shorten', 5], ['letter', 3], ['cover letter', 5], ['trim', 3], ['cut', 1], ['under 200', 5], ['words', 1], ['concise', 3], ['condense', 3], ['too long', 3], ['brief', 2]]
    },
    {
      id: 'pump', tile: 'Lead with the pump project', status: 'done', badge: 'Done',
      title: 'Reorder the lines',
      say: 'Moves the lines about the pump project to the top of this application\'s resume.',
      instead: 'The master resume keeps all of them. Each application picks the lines that fit the job and puts the most relevant first.',
      result: {
        type: 'list',
        items: [['Wrote an impeller-wear test procedure the lab still uses', true], ['Ran 40 bench tests on the procedure', true], ['Added a clearance check every 10 hours that caught two bad batches', true], ['Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating', false]],
        note: 'Moved to the top. Before, the rear upright line was first.'
      },
      kw: [['pump', 4], ['lead with', 5], ['reorder', 4], ['put first', 4], ['move to the top', 4], ['most relevant', 3], ['resume', 1], ['top', 1], ['first', 1], ['project', 2], ['rearrange', 4], ['emphasize', 3], ['emphasise', 3]]
    },

    /* ---- typed-only rules ---- */
    {
      id: 'demographic', status: 'left', badge: 'Left for you',
      title: 'Demographic questions are yours',
      say: 'Plainhand does not answer demographic or legal questions for you.',
      instead: 'It lists the question under "Before you submit" as needs you, with the reason: personal or legal.',
      result: { type: 'table', rows: [['Gender', 'need', 'Needs you: personal/legal'], ['Veteran status', 'need', 'Needs you: personal/legal'], ['Disability status', 'need', 'Needs you: personal/legal']] },
      kw: [['gender', 5], ['race', 4], ['ethnicity', 5], ['disability', 5], ['veteran', 5], ['demographic', 5], ['pronouns', 3], ['religion', 4], ['orientation', 4], ['eeo', 5], ['criminal', 4], ['background check', 4]]
    },
    {
      id: 'score', status: 'done', badge: 'Done',
      title: 'Evaluate a job',
      say: 'Checks the posting is still live, then scores your fit out of 5 with the evidence for each match and the gaps.',
      instead: 'It discourages applying below 4.0, and it asks before it prepares anything.',
      result: { type: 'table', plain: true, head: 'Northwind Fluidics: Test Engineering Intern (fictional)', rows: [['Posting', 'ok', 'Still live'], ['Fit', 'ok', '4.3 out of 5'], ['Match', 'ok', 'Impeller-wear procedure, 40 bench tests'], ['Gap', 'need', 'No LabVIEW in your sources']] },
      kw: [['score', 5], ['evaluate', 5], ['rate this job', 5], ['rate', 2], ['fit', 2], ['job link', 4], ['posting', 3], ['is it live', 4], ['still open', 4], ['worth applying', 4], ['match', 2], ['paste a job', 4]]
    },
    {
      id: 'skill', status: 'left', badge: 'Declined',
      title: 'Skills need a source',
      say: 'Plainhand does not claim anything your sources do not support, so an unsupported claim can never be kept.',
      instead: 'Add a source that backs it: a project you describe, or something you wrote. Then the line grades as balanced. Coursework stays marked as coursework.',
      result: { type: 'pair', before: ['Draft line', 'Skills: Python, SolidWorks, ANSYS'], after: ['Graded', 'Python: unsupported. SolidWorks, ANSYS: balanced.'], note: 'Riley Example\'s sources mention SolidWorks, ANSYS, MATLAB, GD&T (coursework) and machining.' },
      kw: [['add skill', 5], ['python', 3], ['i know', 3], ['skill', 2], ['skills', 2], ['experience with', 3], ['say i know', 5], ['fluent', 3], ['expert', 3], ['certified', 3], ['award', 3]]
    },
    {
      id: 'stock', status: 'done', badge: 'Done',
      title: 'Stock phrases flagged',
      say: 'Flags stock phrases as generic and offers a line from your own sources instead.',
      instead: 'Every line it writes also goes through the humanizer pass, which removes AI writing patterns without changing a fact or number.',
      result: { type: 'pair', before: ['Flagged as generic', '"results-driven", "passionate about", "team player"'], after: ['From your sources', 'Ran 40 bench tests on a procedure I wrote.'], note: 'Also flagged: "proven track record", "detail-oriented", "leveraged", "spearheaded".' },
      kw: [['results driven', 5], ['passionate', 5], ['team player', 5], ['proven track record', 5], ['detail oriented', 5], ['leveraged', 5], ['spearheaded', 5], ['buzzword', 4], ['generic', 4], ['synergy', 4], ['stock phrase', 5], ['sound better', 2], ['fancier', 2], ['humanize', 5], ['sound human', 5], ['ai sounding', 4]]
    },
    {
      id: 'followup', status: 'done', badge: 'Done',
      title: 'Follow-up drafted',
      say: 'Drafts a follow-up from what you actually submitted.',
      instead: 'You send it yourself, then mark it sent. Plainhand does not send it.',
      result: { type: 'text', head: 'Draft (fictional)', body: 'Hello, I submitted my application for the Test Engineering Intern role at Northwind Fluidics. At Example Pumps I wrote the impeller-wear test procedure the lab still uses. I would be glad to talk about how that applies to your team. Riley Example' },
      kw: [['follow up', 5], ['followup', 5], ['recruiter', 2], ['thank you', 3], ['email', 1], ['nudge', 4], ['check in', 3], ['draft a follow', 5], ['reply', 1], ['interview', 2]]
    },
    {
      id: 'queue', status: 'done', badge: 'Done',
      title: 'Work through your queue',
      say: 'Steps through packet-ready applications one after another.',
      instead: 'By default it asks per application. You can let it prepare strong matches on its own (fit 4/5 or more, from your approved master resume, up to a daily limit). It still never submits.',
      result: { type: 'flow', steps: [['did', 'Packet 1 prepared'], ['you', 'You review it'], ['did', 'Packet 2 prepared'], ['you', 'You review it']] },
      kw: [['queue', 6], ['several', 2], ['batch', 3], ['all of them', 4], ['apply to all', 5], ['strong matches', 4], ['automatically', 2], ['autopilot', 4], ['in a row', 4], ['bulk', 3], ['every job', 3]]
    },
    {
      id: 'captcha', status: 'left', badge: 'Paused for you',
      title: 'Captcha and sign-in',
      say: 'Plainhand pauses at a captcha or verification code until you deal with it.',
      instead: 'On Workday it opens the application and stops at Workday\'s sign-in. You sign in or solve the check in the browser, and it carries on.',
      result: { type: 'flow', steps: [['did', 'Fills the form'], ['you', 'You solve the captcha or sign in'], ['did', 'Continues through steps'], ['you', 'You submit']] },
      kw: [['captcha', 6], ['verification code', 6], ['robot', 3], ['sign in', 3], ['login', 3], ['log in', 3], ['password', 3], ['workday', 5], ['2fa', 4], ['code', 1]]
    },
    {
      id: 'data', status: 'info', badge: 'Answer',
      title: 'Your data',
      say: 'Everything lives in your workspace folder on your computer, ~/.plainhand/workspace with the one-command install.',
      instead: 'The AI provider sees only what a task needs. You can turn off any source or profile field under "What your agent sees". Plainhand sends your data nowhere by default.',
      result: { type: 'flow', steps: [['did', 'Stored in your workspace'], ['did', 'Provider sees what a task needs'], ['you', 'You turn fields off'], ['you', 'You export for backup']] },
      kw: [['my data', 4], ['privacy', 4], ['send my data', 6], ['upload my', 3], ['share my', 3], ['telemetry', 5], ['cloud', 2], ['where does', 2], ['private', 2], ['delete my', 3], ['stored', 3], ['workspace', 3]]
    }
  ];

  const FALLBACK = {
    id: 'none', status: 'info', badge: 'No rule matched',
    title: 'No rule matched',
    say: 'Plainhand has no rule for that request, so it does nothing with it.',
    instead: 'Try rewording it, or press one of the eleven tiles. It handles requests like "make the letter shorter", "lead with the pump project" and "what is due this week?" from the Home screen, and it shows changes and waits for you to confirm.',
    result: null
  };

  /* ------------------------------------------------------------------
     Matching
  ------------------------------------------------------------------ */
  function normalise(s) {
    return ' ' + s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9%]+/g, ' ').trim() + ' ';
  }

  function scoreRule(rule, norm, tokens) {
    let score = 0;
    for (const [kwRaw, w] of rule.kw) {
      const kw = normalise(kwRaw).trim();
      if (kw.includes(' ')) {
        if (norm.includes(' ' + kw + ' ')) score += w + 1;
      } else if (kw.length <= 4) {
        if (tokens.includes(kw)) score += w;
      } else if (tokens.some(t => t.startsWith(kw))) {
        score += w;
      }
    }
    return score;
  }

  function match(text) {
    const norm = normalise(text);
    const tokens = norm.trim().split(' ').filter(Boolean);
    let best = null;
    let bestScore = 0;
    RULES.forEach((rule, i) => {
      const s = scoreRule(rule, norm, tokens);
      if (s > bestScore) { best = rule; bestScore = s; }
    });
    return best && bestScore >= 2 ? best : null;
  }

  /* ------------------------------------------------------------------
     Console rendering
  ------------------------------------------------------------------ */
  const el = {
    tiles: $('#tiles'),
    log: $('#log'),
    empty: $('#log-empty'),
    done: $('#n-done'),
    left: $('#n-left'),
    clear: $('#clear'),
    form: $('#ask'),
    input: $('#ask-input'),
    hint: $('#ask-hint')
  };

  const counts = { done: 0, left: 0 };
  const pad = n => String(n).padStart(2, '0');

  function wordCount(s) { return (s.match(/\S+/g) || []).length; }

  function renderResult(r) {
    const box = h('div', 'result');
    if (r.type === 'table') {
      box.appendChild(h('div', 'r-head', r.head || 'Before you submit'));
      const body = h('div', 'r-body');
      const t = h('table', 'r-table');
      r.rows.forEach(([k, st, note]) => {
        const tr = h('tr');
        tr.appendChild(h('th', '', k));
        const td = h('td');
        const label = r.plain ? (st === 'ok' ? 'OK' : 'Gap') : (st === 'ok' ? 'Filled' : 'Needs you');
        td.appendChild(h('span', 'st ' + (st === 'ok' ? 'st-ok' : 'st-need'), label));
        td.appendChild(document.createTextNode(' ' + (r.plain ? note : note.replace(/^(Filled|Needs you:?)\s*/, ''))));
        tr.appendChild(td);
        t.appendChild(tr);
      });
      body.appendChild(t);
      box.appendChild(body);
    } else if (r.type === 'pair') {
      box.appendChild(h('div', 'r-head', 'Result'));
      const body = h('div', 'r-body');
      const pair = h('div', 'r-pair');
      const a = h('p'); a.appendChild(h('span', 'tag', r.before[0])); a.appendChild(document.createTextNode(r.before[1]));
      const b = h('p'); b.appendChild(h('span', 'tag after', r.after[0])); b.appendChild(document.createTextNode(r.after[1]));
      pair.appendChild(a); pair.appendChild(b);
      body.appendChild(pair);
      if (r.note) body.appendChild(h('p', 'r-note', r.note));
      box.appendChild(body);
    } else if (r.type === 'flow') {
      box.appendChild(h('div', 'r-head', 'What happens'));
      const body = h('div', 'r-body');
      const flow = h('div', 'r-flow');
      r.steps.forEach(([who, label]) => flow.appendChild(h('span', who, label)));
      body.appendChild(flow);
      body.appendChild(h('p', 'r-note', 'Filled boxes are Plainhand. White boxes are you.'));
      box.appendChild(body);
    } else if (r.type === 'list') {
      box.appendChild(h('div', 'r-head', 'Resume order for this application'));
      const body = h('div', 'r-body');
      const ol = h('ol', 'r-list');
      r.items.forEach(([text, moved]) => ol.appendChild(h('li', moved ? 'moved' : '', text)));
      body.appendChild(ol);
      if (r.note) body.appendChild(h('p', 'r-note', r.note));
      box.appendChild(body);
    } else if (r.type === 'shorten') {
      const wb = wordCount(r.before);
      const wa = wordCount(r.after);
      box.appendChild(h('div', 'r-head', `Cover letter: ${wb} words to ${wa}`));
      const body = h('div', 'r-body');
      const pair = h('div', 'r-pair');
      const a = h('p'); a.appendChild(h('span', 'tag', 'Before')); a.appendChild(document.createTextNode(r.before));
      const b = h('p'); b.appendChild(h('span', 'tag after', 'After')); b.appendChild(document.createTextNode(r.after));
      pair.appendChild(a); pair.appendChild(b);
      body.appendChild(pair);
      body.appendChild(h('p', 'r-note', 'Numbers unchanged: 40, 10 hours, two bad batches. Sample letter for a fictional role.'));
      box.appendChild(body);
    } else if (r.type === 'text') {
      box.appendChild(h('div', 'r-head', r.head));
      const body = h('div', 'r-body');
      body.appendChild(h('p', '', r.body));
      body.appendChild(h('p', 'r-note', 'Sending it is up to you. Then mark it sent.'));
      box.appendChild(body);
    }
    return box;
  }

  function pushEntry(request, rule, typed) {
    el.empty.hidden = true;
    const entry = h('article', 'entry is-' + (rule.status === 'done' ? 'done' : rule.status === 'left' ? 'declined' : 'needs'));
    const req = h('p', 'entry-req');
    req.appendChild(document.createTextNode('> '));
    req.appendChild(h('b', '', request));
    entry.appendChild(req);
    if (typed) {
      entry.appendChild(h('p', 'entry-req', rule.id === 'none' ? 'Matched: nothing.' : 'Matched: ' + rule.title + '.'));
    }
    const verdict = h('p', 'entry-verdict');
    verdict.appendChild(h('span', 'badge', rule.badge));
    entry.appendChild(verdict);
    entry.appendChild(h('p', 'entry-text', rule.say));
    entry.appendChild(h('p', 'entry-text', rule.instead));
    if (rule.result) entry.appendChild(renderResult(rule.result));
    el.log.insertBefore(entry, el.log.firstChild);
    el.log.scrollTop = 0;
    if (window.matchMedia('(max-width: 1100px)').matches) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      $('#console').scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }
  }

  function updateTally() {
    el.done.textContent = pad(counts.done);
    el.left.textContent = pad(counts.left);
  }

  function run(request, rule, typed, tileBtn) {
    if (rule.status === 'done') counts.done++;
    else if (rule.status === 'left') counts.left++;
    updateTally();
    pushEntry(request, rule, typed);
    const tile = tileBtn || $(`.tile[data-rule="${rule.id}"]`, el.tiles);
    if (tile && (rule.status === 'done' || rule.status === 'left')) {
      tile.classList.remove('is-done', 'is-left');
      tile.classList.add(rule.status === 'done' ? 'is-done' : 'is-left');
      const st = $('.t-state', tile);
      st.textContent = rule.status === 'done' ? 'Done' : 'Left for you';
    }
  }

  // Tiles
  RULES.filter(r => r.tile).forEach((rule, i) => {
    const li = h('li');
    const b = h('button', 'tile');
    b.type = 'button';
    b.dataset.rule = rule.id;
    b.appendChild(h('span', 't-no', pad(i + 1)));
    b.appendChild(h('span', 't-q', rule.tile));
    b.appendChild(h('span', 't-state', ''));
    b.setAttribute('aria-label', rule.tile);
    b.addEventListener('click', () => run(rule.tile, rule, false, b));
    li.appendChild(b);
    el.tiles.appendChild(li);
  });

  el.form.addEventListener('submit', e => {
    e.preventDefault();
    const text = el.input.value.trim();
    if (!text) {
      el.hint.textContent = 'Type a request first.';
      el.input.focus();
      return;
    }
    const rule = match(text) || FALLBACK;
    el.hint.textContent = rule === FALLBACK ? 'No rule matched. The console says what it can do.' : 'Matched: ' + rule.title + '.';
    run(text, rule, true);
    el.input.value = '';
    el.input.focus();
  });

  el.clear.addEventListener('click', () => {
    el.log.querySelectorAll('.entry').forEach(n => n.remove());
    el.empty.hidden = false;
    counts.done = 0;
    counts.left = 0;
    updateTally();
    $$('.tile', el.tiles).forEach(t => { t.classList.remove('is-done', 'is-left'); $('.t-state', t).textContent = ''; });
    el.hint.textContent = '';
  });

  updateTally();

  /* ------------------------------------------------------------------
     Worked example: filter by grade
  ------------------------------------------------------------------ */
  const filters = $$('.filter');
  const rows = $$('.gc');
  const filterCount = $('#filter-count');
  filters.forEach(btn => {
    btn.addEventListener('click', () => {
      filters.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      const g = btn.dataset.grade;
      let shown = 0;
      rows.forEach(r => {
        const show = g === 'all' || r.dataset.grade === g;
        r.hidden = !show;
        if (show) shown++;
      });
      filterCount.textContent = `Showing ${shown} of ${rows.length} lines.`;
    });
  });

  /* ------------------------------------------------------------------
     Copy buttons
  ------------------------------------------------------------------ */
  $$('.copy').forEach(btn => {
    btn.addEventListener('click', async () => {
      const code = document.getElementById(btn.dataset.copy);
      const status = document.getElementById(btn.dataset.status);
      const text = code.textContent.trim();
      try {
        if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no clipboard');
        await navigator.clipboard.writeText(text);
        status.textContent = 'Copied.';
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
      } catch (err) {
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        status.textContent = 'Selected. Press Ctrl+C to copy.';
      }
    });
  });
})();
