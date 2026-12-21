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

  /* ---------- data ---------- */
  const SECTIONS = [
    { id: 'edu', title: 'Education', fixed: 'top' },
    { id: 'exp', title: 'Example Pumps, internship', short: 'Experience' },
    { id: 'proj', title: 'Formula SAE, suspension lead, 2024–2026', short: 'Projects' },
    { id: 'oth', title: 'Community', short: 'Community' },
    { id: 'skl', title: 'Skills', fixed: 'bottom' }
  ];

  const LINES = [
    { id: 'ed1', sec: 'edu', locked: true, text: 'B.S. Mechanical Engineering, Example State University, in progress', tags: [] },
    { id: 'e1', sec: 'exp', text: 'Wrote an impeller-wear test procedure that the lab still uses.', tags: ['test', 'procedure', 'lab'] },
    { id: 'e2', sec: 'exp', text: 'Ran 40 bench tests on the procedure.', tags: ['test', 'bench', 'data'] },
    { id: 'e3', sec: 'exp', text: 'Added a clearance check every 10 hours that caught two bad batches.', tags: ['quality', 'inspection', 'test', 'manufacturing'] },
    { id: 'e4', sec: 'exp', text: 'Logged bench readings in a shared sheet and flagged outliers to the test lead.', tags: ['data', 'test', 'lab', 'bench'] },
    { id: 'e5', sec: 'exp', text: 'Wrote a MATLAB script that fits wear curves to the bench-test data.', tags: ['matlab', 'data', 'test', 'bench'] },
    { id: 'p1', sec: 'proj', text: 'Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating.', tags: ['cad', 'solidworks', 'design', 'suspension'] },
    { id: 'p2', sec: 'proj', text: 'Checked the redesigned upright in ANSYS before it went to the machine shop.', tags: ['analysis', 'ansys', 'design', 'suspension', 'machining'] },
    { id: 'p3', sec: 'proj', text: "Machined the upright's mounting tabs on a manual mill in the university shop.", tags: ['machining', 'manufacturing', 'suspension'] },
    { id: 'p4', sec: 'proj', text: 'Drew the pedal box assembly with GD&T callouts (coursework level).', tags: ['drawings', 'gdt', 'cad', 'quality', 'manufacturing'] },
    { id: 'p5', sec: 'proj', text: 'Ran a SolidWorks workshop for new team members.', tags: ['cad', 'solidworks', 'team'] },
    { id: 'o1', sec: 'oth', text: 'Makerspace volunteer: helped members use the laser cutter.', tags: [] },
    { id: 's1', sec: 'skl', text: 'SolidWorks, ANSYS, MATLAB, GD&T (coursework), machining', tags: ['cad', 'solidworks', 'analysis', 'ansys', 'matlab', 'gdt', 'machining'] }
  ];

  const JOBS = {
    test: {
      role: 'Test Engineering Intern', company: 'Northwind Fluidics',
      body: 'Northwind Fluidics builds fluid-handling hardware and needs an intern for its bench test lab. You will follow written test procedures, log readings, flag results that look wrong and help improve the procedures as you go.',
      w: { test: 3, procedure: 2, bench: 2, data: 2, lab: 1, matlab: 1, quality: 1, analysis: 1, design: 1, suspension: 1, machining: 1, team: 1 }
    },
    cad: {
      role: 'CAD Design Engineer I', company: 'Example Corp',
      body: 'Example Corp is hiring a first-year design engineer to model parts and assemblies, release drawings with correct tolerances and check designs with simple analysis before they go to the shop.',
      w: { cad: 3, solidworks: 3, design: 2, drawings: 2, gdt: 2, analysis: 1, ansys: 1, suspension: 1, machining: 1, team: 1, test: 1 }
    },
    quality: {
      role: 'Manufacturing Quality Engineer I', company: 'Example Components',
      body: 'Example Components needs a quality engineer on the machining line. You will inspect parts against drawings, track defects, write inspection steps and work with machinists when a batch drifts out of tolerance.',
      w: { quality: 3, inspection: 3, manufacturing: 2, gdt: 2, machining: 2, test: 1, drawings: 1, data: 1, procedure: 1, bench: 1, team: 1 }
    }
  };

  const FULL_PAGE = 800;        // cost units that fill one page
  const LINE_COST = 18;         // overhead per line in cost units
  const STEP = 0.2;             // each "shorter" or "longer" moves the limit by 20% of a page
  const cost = (l) => l.text.length + LINE_COST;

  /* ---------- state ---------- */
  const state = {
    job: 'test',
    limit: 1,          // fraction of one page
    lead: null,        // keyword the user asked to lead with
    shorter: 0,
    pins: new Set()
  };
  let firstRender = true;

  const el = {
    tabs: $('tabs'), stage: $('stage'), master: $('master'), page: $('page'),
    pageText: $('page-text'), mUsed: $('m-used'), mFill: $('m-fill'), mMsg: $('m-msg'),
    heroOut: $('hero-out'), heroIn: $('hero-in'), heroCap: $('hero-cap'),
    revState: $('rev-state'), revList: $('rev-list'), revClear: $('rev-clear'),
    form: $('rev-form'), input: $('rev-in'), letter: $('letter'), letterSub: $('letter-sub'),
    prevFor: $('prev-for')
  };

  /* ---------- scoring and selection ---------- */
  function scoreLine(line, job) {
    let sum = 0;
    const hits = [];
    line.tags.forEach((t) => {
      const w = job.w[t] || 0;
      if (w) { sum += w; hits.push([t, w]); }
    });
    hits.sort((a, b) => b[1] - a[1]);
    return { score: Math.min(99, sum * 10), hits };
  }

  function leadMatch(line) {
    if (!state.lead) return false;
    const k = state.lead;
    const sec = SECTIONS.find((s) => s.id === line.sec);
    return line.tags.includes(k) || line.tags.includes(k + 's') || line.text.toLowerCase().includes(k) || sec.title.toLowerCase().includes(k);
  }

  function compute() {
    const job = JOBS[state.job];
    const rows = LINES.map((l, idx) => {
      const s = scoreLine(l, job);
      return { line: l, idx, score: s.score, hits: s.hits, lead: leadMatch(l), pinned: state.pins.has(l.id), kept: false, spill: false, reason: '' };
    });
    const limit = FULL_PAGE * state.limit;
    let used = 0;
    const order = rows.slice().sort((a, b) => {
      const ka = a.line.locked ? 1e6 : (a.pinned ? 1e5 : 0) + (a.lead ? 5e3 : 0) + a.score * 10 - a.idx * 0.01;
      const kb = b.line.locked ? 1e6 : (b.pinned ? 1e5 : 0) + (b.lead ? 5e3 : 0) + b.score * 10 - b.idx * 0.01;
      return kb - ka;
    });
    // locked and pinned lines go in first, even when they overflow
    order.forEach((r) => {
      if (r.line.locked || r.pinned) { r.kept = true; used += cost(r.line); }
    });
    order.forEach((r) => {
      if (r.kept) return;
      if (r.score === 0 && !r.lead) { r.reason = 'No match.'; return; }
      if (used + cost(r.line) <= limit) { r.kept = true; used += cost(r.line); }
      else r.reason = 'Page full, higher scores won.';
    });
    // lines that are kept but past the limit are pinned overflow
    let acc = 0;
    order.filter((r) => r.kept).forEach((r) => {
      acc += cost(r.line);
      if (acc > limit && !r.line.locked) r.spill = true;
    });
    // rank: position in the order among kept lines
    let rank = 0;
    order.forEach((r) => { if (r.kept && !r.line.locked) { rank += 1; r.rank = rank; } });
    return { rows, order, used, limit };
  }

  /* ---------- rendering ---------- */
  const masterEls = {};
  function buildMaster() {
    el.master.textContent = '';
    SECTIONS.forEach((sec) => {
      const lines = LINES.filter((l) => l.sec === sec.id);
      if (!lines.length) return;
      const lab = document.createElement('span');
      lab.className = 'sec-lab';
      lab.textContent = sec.title;
      el.master.appendChild(lab);
      lines.forEach((l) => {
        const row = document.createElement('div');
        row.className = 'ml';
        row.dataset.id = l.id;

        const score = document.createElement('div'); score.className = 'ml-score';
        const body = document.createElement('div'); body.className = 'ml-body';
        const text = document.createElement('span'); text.className = 'ml-text'; text.textContent = l.text;
        const why = document.createElement('span'); why.className = 'ml-why';
        const st = document.createElement('span'); st.className = 'ml-state';
        const meta = document.createElement('div'); meta.className = 'ml-meta';
        meta.append(st, why);
        body.append(text, meta);
        const pinWrap = document.createElement('div');
        if (!l.locked) {
          const pin = document.createElement('button');
          pin.type = 'button'; pin.className = 'pin';
          pin.setAttribute('aria-pressed', 'false');
          pin.setAttribute('aria-label', 'Pin this line: ' + l.text);
          pin.addEventListener('click', () => {
            if (state.pins.has(l.id)) { state.pins.delete(l.id); note('Unpinned. The line goes back to being picked by score.'); }
            else { state.pins.add(l.id); note('Pinned. The line stays on every cut, even when its score is low.'); }
            render(false);
          });
          pinWrap.appendChild(pin);
        }
        row.append(score, body, pinWrap);
        el.master.appendChild(row);
        masterEls[l.id] = { row, score, why, st, pin: row.querySelector('.pin') };
      });
    });
  }

  function note(text) { el.revState.textContent = text; }

  function pageLine(r, i) {
    const d = document.createElement('div');
    d.className = 'pl' + (r.pinned ? ' pinned' : '') + (r.spill ? ' spill' : '');
    if (!reduceMotion) { d.classList.add('enter'); d.style.setProperty('--i', String(i)); }
    const s = document.createElement('span'); s.className = 'pl-s';
    s.textContent = r.line.locked ? '' : String(r.score);
    const t = document.createElement('span'); t.textContent = r.line.text;
    d.append(s, t);
    return d;
  }

  function renderPage(res) {
    const job = JOBS[state.job];
    el.page.textContent = '';
    const nm = document.createElement('div'); nm.className = 'p-name'; nm.textContent = 'Riley Example';
    const ct = document.createElement('div'); ct.className = 'p-contact'; ct.textContent = 'riley@example.com, Austin, TX';
    el.page.append(nm, ct);

    // sections: education first, skills last, middle ones by best line
    const kept = res.order.filter((r) => r.kept);
    const bySec = {};
    kept.forEach((r) => { (bySec[r.line.sec] = bySec[r.line.sec] || []).push(r); });
    const middle = SECTIONS.filter((s) => !s.fixed && bySec[s.id]);
    const best = (id) => Math.max(...bySec[id].map((r) => (r.lead ? 1000 : 0) + r.score));
    middle.sort((a, b) => best(b.id) - best(a.id));
    const seq = [].concat(
      SECTIONS.filter((s) => s.fixed === 'top' && bySec[s.id]),
      middle,
      SECTIONS.filter((s) => s.fixed === 'bottom' && bySec[s.id])
    );
    let i = 0;
    let broke = false;
    seq.forEach((sec) => {
      const wrap = document.createElement('div'); wrap.className = 'p-sec';
      const h = document.createElement('div'); h.className = 'p-sec-h'; h.textContent = sec.title;
      wrap.appendChild(h);
      bySec[sec.id].forEach((r) => {
        if (r.spill && !broke) {
          broke = true;
          const b = document.createElement('div'); b.className = 'brk';
          const sp = document.createElement('span'); sp.textContent = 'Page one ends here';
          b.appendChild(sp);
          wrap.appendChild(b);
        }
        wrap.appendChild(pageLine(r, i++));
      });
      el.page.appendChild(wrap);
    });
    if (!kept.length) {
      const p = document.createElement('p'); p.className = 'p-empty'; p.textContent = 'No lines match.'; el.page.appendChild(p);
    }
    const n = kept.length;
    el.prevFor.textContent = job.role + ', ' + job.company;
    return n;
  }

  function render(animate) {
    const job = JOBS[state.job];
    const res = compute();

    // master rows
    res.rows.forEach((r) => {
      const m = masterEls[r.line.id];
      m.row.classList.toggle('on', r.kept);
      m.row.classList.toggle('cut', !r.kept);
      m.row.classList.toggle('pinned', r.pinned);
      m.score.textContent = r.line.locked ? '--' : String(r.score).padStart(2, '0');
      let why;
      if (r.line.locked) why = 'Degrees are always exact and always kept.';
      else if (r.pinned) why = 'Pinned by you.' + (r.hits.length ? ' Matches ' + r.hits.map((h) => h[0] + ' ' + h[1]).join(', ') + '.' : ' No keyword match.');
      else if (r.kept) why = 'Matches ' + (r.hits.length ? r.hits.map((h) => h[0] + ' ' + h[1]).join(', ') : 'nothing in the posting') + '.' + (r.lead ? ' Moved up because you asked to lead with it.' : '');
      else why = r.reason + (r.hits.length ? ' Matches ' + r.hits.map((h) => h[0] + ' ' + h[1]).join(', ') + '.' : '');
      m.why.textContent = why;
      m.st.textContent = r.kept ? (r.line.locked ? 'Kept' : (r.spill ? 'Kept, spills over' : 'Kept, no. ' + r.rank)) : 'Cut';
      if (m.pin) {
        m.pin.setAttribute('aria-pressed', String(r.pinned));
      }
    });

    // page
    const kept = renderPage(res);
    const pct = Math.round(res.used / FULL_PAGE * 100);
    el.mUsed.textContent = String(pct);
    el.mFill.style.width = Math.min(100, pct) + '%';
    const over = res.used > FULL_PAGE;
    el.mFill.parentElement.classList.toggle('over', over);
    if (over) el.mMsg.textContent = 'Over one page by ' + (pct - 100) + '%. Pinned lines are crowding it. "Keep it to one page" unpins the weakest ones.';
    else if (state.limit < 1) el.mMsg.textContent = 'Fits, with a target of ' + Math.round(state.limit * 100) + '% of the page.';
    else el.mMsg.textContent = 'Fits one page.';

    // hero numerals
    el.heroIn.textContent = String(LINES.length);
    el.heroOut.textContent = String(kept);
    el.heroCap.textContent = 'lines on the page for the ' + job.role.toLowerCase() + ' role';

    el.pageText.textContent = job.role + ': ' + kept + ' of ' + LINES.length + ' lines kept, ' + pct + '% of one page.';

    // revisions list
    el.revList.textContent = '';
    const items = [];
    if (state.shorter > 0) items.push('Shorter: target ' + Math.round(state.limit * 100) + '% of a page');
    else if (state.limit < 1) items.push('Target ' + Math.round(state.limit * 100) + '% of a page');
    if (state.lead) items.push('Leading with: ' + state.lead);
    if (state.pins.size) items.push(state.pins.size + (state.pins.size === 1 ? ' line pinned' : ' lines pinned'));
    items.forEach((t) => { const li = document.createElement('li'); li.textContent = t; el.revList.appendChild(li); });
    el.revClear.hidden = !(state.limit < 1 || state.lead);

    renderLetter(animate);
    firstRender = false;
    return res;
  }

  /* ---------- cover letter ---------- */
  const LETTER = [
    ['Dear ', 'company', ' hiring team,'],
    ['I am applying for the ', 'role', ' role at ', 'company', '. At Example Pumps I wrote an impeller-wear test procedure that the lab still uses, and I ran 40 bench tests on it. As Formula SAE suspension lead I redesigned the rear upright in SolidWorks and cut its weight 18% at the same load rating.'],
    ['I would like to bring that work to ', 'company', ' as a ', 'role', '. Thank you for reading this.'],
    ['Riley Example']
  ];
  let letterView = 'filled';
  function renderLetter(animate) {
    const job = JOBS[state.job];
    el.letter.dataset.lv = letterView;
    el.letter.textContent = '';
    let words = 0;
    LETTER.forEach((parts) => {
      const p = document.createElement('p');
      parts.forEach((part) => {
        if (part === 'company' || part === 'role') {
          const s = document.createElement('span');
          s.className = 'slot' + (animate && letterView === 'filled' && !reduceMotion ? ' flash' : '');
          s.dataset.slot = part;
          const val = part === 'company' ? job.company : job.role;
          s.textContent = letterView === 'filled' ? val : '{' + part + '}';
          p.appendChild(s);
          words += val.split(/\s+/).length;
        } else {
          p.appendChild(document.createTextNode(part));
          words += part.trim().split(/\s+/).filter(Boolean).length;
        }
      });
      el.letter.appendChild(p);
    });
    el.letterSub.textContent = letterView === 'filled'
      ? 'Filled for ' + job.role + ' at ' + job.company + '. ' + words + ' words.'
      : 'The base letter, with {company} and {role} slots still open.';
  }
  document.querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
    letterView = b.dataset.lv;
    document.querySelectorAll('.seg-btn').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderLetter(true);
  }));

  /* ---------- posting ---------- */
  function renderPosting() {
    const job = JOBS[state.job];
    $('post-role').textContent = job.role;
    $('post-co').textContent = job.company + ' (fictional)';
    $('post-body').textContent = job.body;
    const asks = $('asks');
    asks.textContent = '';
    Object.entries(job.w).sort((a, b) => b[1] - a[1]).slice(0, 7).forEach(([k, w]) => {
      const li = document.createElement('li');
      const name = document.createElement('span'); name.textContent = k;
      const bar = document.createElement('span'); bar.className = 'w';
      bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', 'weight ' + w + ' of 3');
      for (let i = 1; i <= 3; i++) { const b = document.createElement('i'); if (i <= w) b.className = 'on'; bar.appendChild(b); }
      li.append(name, bar);
      asks.appendChild(li);
    });
  }

  /* ---------- tabs ---------- */
  const tabs = Array.from(el.tabs.querySelectorAll('.tab'));
  function selectJob(key, focus) {
    state.job = key;
    tabs.forEach((t) => {
      const on = t.dataset.job === key;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on) { el.stage.setAttribute('aria-labelledby', t.id); if (focus) t.focus(); }
    });
    renderPosting();
    render(true);
    note('Cut for ' + JOBS[key].role + '. Pins and revisions carry over.');
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => selectJob(t.dataset.job, false));
    t.addEventListener('keydown', (e) => {
      let n = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (i + tabs.length - 1) % tabs.length;
      else if (e.key === 'Home') n = 0;
      else if (e.key === 'End') n = tabs.length - 1;
      if (n >= 0) { e.preventDefault(); selectJob(tabs[n].dataset.job, true); }
    });
  });

  /* ---------- revisions ---------- */
  function shorter() {
    if (state.limit <= 0.4 + 1e-9) { note('It is already as short as this demo goes. Try "make it longer".'); return; }
    state.limit = Math.max(0.4, +(state.limit - STEP).toFixed(2));
    state.shorter += 1;
    const before = lastKept;
    const r = render(false);
    const now = r.rows.filter((x) => x.kept).length;
    note('Shorter. The weakest lines were dropped, ' + (before - now) + (before - now === 1 ? ' line' : ' lines') + ' cut.');
  }
  function longer() {
    if (state.limit >= 1) { note('The page is already full. Anything longer would run onto a second page.'); return; }
    state.limit = Math.min(1, +(state.limit + STEP).toFixed(2));
    render(false);
    note('Longer. Lines came back in score order.');
  }
  function lead(word) {
    const k = word.toLowerCase().replace(/s$/, '');
    const hit = LINES.some((l) => { const s = state.lead; state.lead = k; const m = leadMatch(l); state.lead = s; return m; });
    if (!hit) { note('Nothing in the master resume matches "' + word + '", so nothing moved.'); return; }
    state.lead = k;
    render(false);
    note('Leading with ' + k + '. Those lines move to the top of their section and their section moves up.');
  }
  function onePage() {
    state.limit = 1;
    state.shorter = 0;
    const dropped = [];
    for (let guard = 0; guard < 20; guard++) {
      const res = compute();
      if (res.used <= FULL_PAGE) break;
      const pinned = res.rows.filter((r) => r.pinned && r.kept).sort((a, b) => a.score - b.score);
      if (!pinned.length) break;
      state.pins.delete(pinned[0].line.id);
      dropped.push(pinned[0].line.id);
    }
    render(false);
    note(dropped.length
      ? 'One page. Unpinned the ' + dropped.length + ' weakest pinned ' + (dropped.length === 1 ? 'line' : 'lines') + ' to make it fit.'
      : 'One page. The target is a full page and everything already fits.');
  }
  let lastKept = 0;
  const baseRender = render;
  // track kept count before each revision
  function withCount(fn) { lastKept = compute().rows.filter((x) => x.kept).length; fn(); }

  document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    const [k, v] = c.dataset.rev.split(':');
    withCount(() => {
      if (k === 'shorter') shorter();
      else if (k === 'longer') longer();
      else if (k === 'lead') lead(v);
      else if (k === 'onepage') onePage();
    });
  }));

  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = el.input.value.trim().toLowerCase();
    if (!q) { note('Type a revision first, such as "make it shorter".'); return; }
    withCount(() => {
      let m;
      if ((m = q.match(/lead(?:ing)? with (?:the )?([a-z]+)/))) lead(m[1]);
      else if (/one page|1 page|single page/.test(q)) onePage();
      else if (/short|trim|cut|tighten|fewer/.test(q)) shorter();
      else if (/long|more|add|back/.test(q)) longer();
      else note('That one is not in this demo. Try "make it shorter", "make it longer", "lead with the suspension project" or "keep it to one page".');
    });
    el.input.value = '';
  });

  el.revClear.addEventListener('click', () => {
    state.limit = 1; state.shorter = 0; state.lead = null;
    render(false);
    note('Revisions cleared. Pins stay until you unpin them.');
    el.revClear.hidden = true;
  });

  /* ---------- init ---------- */
  buildMaster();
  renderPosting();
  render(false);
})();
