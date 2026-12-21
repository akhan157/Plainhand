(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const SVGNS = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  /* ---------- fictional workspace contents ---------- */
  // each file: array of [text, sourceId|null]; null lines are never tied to a toggle
  const L = (src, ...lines) => lines.map(t => [t, src]);
  const FILES = {
    'cv.md': { kind: 'Markdown', lines: [
      ...L('cv', '# Master resume', '', '## Experience', '**Test Engineering Intern, Example Pumps** (Summer 2025)',
        '- Wrote an impeller-wear test procedure the lab still uses.', '- Ran 40 bench tests on that procedure.',
        '- Added a clearance check every 10 hours that caught two bad batches.', '',
        '## Projects', '**Suspension Lead, Formula SAE team** (2024–2026)',
        '- Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating.', '',
        '## Education', 'B.S. Mechanical Engineering, Example University (2022–2026)', '',
        '## Skills', 'SolidWorks, ANSYS, MATLAB, GD&T (coursework), machining')
    ] },
    'config/profile.yml': { kind: 'YAML', lines: [
      ...L(null, 'candidate:'),
      ...L('name', '  full_name: "Riley Example"'),
      ...L('contact', '  email: "riley.example@example.com"', '  phone: "555-0142"'),
      ...L('location', '  location: "Springfield"'),
      ...L(null, 'targets:'),
      ...L('targets', '  roles:', '    - "Test engineering intern"', '    - "Mechanical design intern"', '  minimum_fit: 4.0')
    ] },
    'data/applications.md': { kind: 'Markdown', lines: L('apps',
      '| # | Date       | Company            | Role                    | Fit    | Status    |',
      '|---|------------|--------------------|-------------------------|--------|-----------|',
      '| 1 | 2026-11-12 | Northwind Fluidics | Test Engineering Intern | 4.3/5  | Evaluated |',
      '| 2 | 2026-11-14 | Example Corp       | Mechanical Design Intern| 3.4/5  | Skipped   |') },
    'data/plainhand/workspace.json': { kind: 'JSON', lines: [
      ...L(null, '{', '  "version": 3,', '  "settings": {', '    "queueMode": "ask-per-application",', '    "dailyLimit": 5', '  },'),
      ...L('words', '  "profile": {', '    "answers": [', '      {', '        "q": "What did you build at Example Pumps?",',
        '        "a": "I wrote the wear test procedure for impellers. The lab still uses it. I ran 40 bench tests on it."', '      }', '    ],', '    "writingSamples": 2', '  },'),
      ...L('convo', '  "conversation": [', '    { "role": "assistant", "text": "Which project are you proudest of?" },',
        '    { "role": "user", "text": "The rear upright. I redesigned it in SolidWorks and cut 18% of the weight at the same load rating." }', '  ]'),
      ...L(null, '}')
    ] },
    'data/plainhand/remote.json': { kind: 'JSON', remote: true, lines: L(null, '{', '  "url": "https://example-plainhand.vercel.app",', '  "password": "tide-pine-4821"', '}') },
    'reports/001-northwind-fluidics-2026-11-12.md': { kind: 'Markdown', lines: L('reports',
      '# Northwind Fluidics: Test Engineering Intern', 'Posting: live when checked, 12 Nov 2026', 'Fit: 4.3 / 5', '',
      '## Matches', '- Bench test procedures: wrote the impeller-wear procedure at Example Pumps', '- SolidWorks: rear upright redesign', '',
      '## Gaps', '- Statistical process control: no evidence in your sources', '- Flow instrumentation: partly covered', '',
      'Recommendation: apply (4.0 or above)') },
    'output/resume-northwind-fluidics.pdf': { kind: 'PDF', pdf: 'Your approved resume lines for this job, set in your own format.' },
    'output/cover-letter-northwind-fluidics.pdf': { kind: 'PDF', pdf: 'Your approved cover letter for this job, set in your own format.' }
  };
  const TREE = { name: 'workspace', path: '', dir: true, children: [
    { name: 'config', path: 'config', dir: true, children: [{ name: 'profile.yml', path: 'config/profile.yml' }] },
    { name: 'data', path: 'data', dir: true, children: [
      { name: 'applications.md', path: 'data/applications.md' },
      { name: 'plainhand', path: 'data/plainhand', dir: true, children: [
        { name: 'workspace.json', path: 'data/plainhand/workspace.json' },
        { name: 'remote.json', path: 'data/plainhand/remote.json', remote: true } ] } ] },
    { name: 'output', path: 'output', dir: true, children: [
      { name: 'resume-northwind-fluidics.pdf', path: 'output/resume-northwind-fluidics.pdf' },
      { name: 'cover-letter-northwind-fluidics.pdf', path: 'output/cover-letter-northwind-fluidics.pdf' } ] },
    { name: 'reports', path: 'reports', dir: true, children: [{ name: '001-northwind-fluidics-2026-11-12.md', path: 'reports/001-northwind-fluidics-2026-11-12.md' }] },
    { name: 'cv.md', path: 'cv.md' }
  ] };
  const NOTES = {
    'cv.md': 'Resume text. Plainhand picks lines from here for each application.',
    'config/profile.yml': 'Identity and targets. Each field has its own switch under "What your agent sees".',
    'data/applications.md': 'The tracker.',
    'data/plainhand/workspace.json': 'Profile answers in your own words, the conversation, applications and settings.',
    'data/plainhand/remote.json': 'Exists only if you turn on the remote view. It holds the saved URL and password.',
    'reports/001-northwind-fluidics-2026-11-12.md': 'An evaluation report: fit out of 5, evidence for each match, and the gaps.',
    'output/resume-northwind-fluidics.pdf': 'A generated resume for one application.',
    'output/cover-letter-northwind-fluidics.pdf': 'A generated cover letter for one application.'
  };

  /* ---------- sources, tokens ---------- */
  const SRC = {
    cv: { label: 'Resume text', path: 'cv.md', g: 'src' },
    words: { label: 'Your own words', path: 'workspace.json: profile', g: 'src' },
    convo: { label: 'Conversation with the assistant', path: 'workspace.json: conversation', g: 'src' },
    apps: { label: 'Tracker', path: 'data/applications.md', g: 'src' },
    reports: { label: 'Evaluation reports', path: 'reports/', g: 'src' },
    output: { label: 'Generated PDFs and packets', path: 'output/', g: 'src' },
    name: { label: 'Full name', path: 'profile.yml: full_name', g: 'fld' },
    contact: { label: 'Email and phone', path: 'profile.yml: email, phone', g: 'fld' },
    location: { label: 'Location', path: 'profile.yml: location', g: 'fld' },
    targets: { label: 'Target roles and minimum fit', path: 'profile.yml: targets', g: 'fld' }
  };
  const OUTPUT_TOK = 560;
  const chars = {};
  Object.values(FILES).forEach(f => (f.lines || []).forEach(([t, s]) => { if (s) chars[s] = (chars[s] || 0) + t.length + 1; }));
  Object.keys(SRC).forEach(k => { SRC[k].tok = k === 'output' ? OUTPUT_TOK : Math.max(1, Math.ceil((chars[k] || 0) / 4)); });
  const TOTAL_TOK = Object.values(SRC).reduce((a, s) => a + s.tok, 0);

  const TASKS = [
    { id: 'evaluate', name: 'Evaluate a role', blurb: 'Checks the posting is live, then scores fit out of 5 with the evidence for each match and the gaps.',
      ext: [{ n: 'Job posting text', why: 'Read from the employer page, not from your folder', tok: 900 }],
      needs: [['cv', true, 'Evidence for each match'], ['words', false, 'Evidence in your own words'], ['targets', false, 'Roles you are aiming at and your minimum fit']] },
    { id: 'cover', name: 'Write a cover letter', blurb: 'Drafts from your base letter and the lines that fit this job, then runs the humanizer pass and the claim check.',
      ext: [{ n: 'Job posting text', why: 'Read from the employer page, not from your folder', tok: 900 }],
      needs: [['cv', true, 'Lines to pick from'], ['words', false, 'Your voice and your wording'], ['name', false, 'Signature'], ['reports', false, 'The fit evaluation for this job']] },
    { id: 'form', name: 'Fill a form', blurb: 'Opens the application in a separate browser and fills what your approved packet and profile cover. You submit it yourself.',
      ext: [{ n: 'Form fields on the page', why: 'Read from the employer page, not from your folder', tok: 520 }],
      needs: [['name', true, 'Name field'], ['contact', true, 'Email and phone fields'], ['location', false, 'Location field'], ['cv', false, 'Questions about your work history']],
      disk: { output: 'Uploaded by the browser on your screen, not read by the model' } },
    { id: 'followup', name: 'Draft a follow-up', blurb: 'Writes a follow-up from what you actually submitted. You send it and mark it sent.',
      ext: [],
      needs: [['apps', true, 'The row for this application'], ['name', false, 'Signature'], ['output', false, 'The cover letter you submitted']] },
    { id: 'due', name: "What's due this week?", blurb: 'Answers from your tracker and nothing else.',
      ext: [], needs: [['apps', true, 'Dates and next actions']] },
    { id: 'claims', name: 'Check a claim', blurb: 'Grades a line against your sources as undersold, balanced, stretched or unsupported.',
      ext: [{ n: 'The draft line being checked', why: 'Text you pasted or selected', tok: 120 }],
      needs: [['cv', true, 'Evidence to grade against'], ['words', true, 'Evidence in your own words']] }
  ];
  const INSTR_TOK = 300;

  /* ---------- state ---------- */
  const on = new Set(Object.keys(SRC));
  let task = TASKS[0];
  let selPath = 'cv.md';
  let remoteOn = false;
  const open = new Set(['', 'config', 'data', 'data/plainhand', 'output', 'reports']);

  /* ---------- tree ---------- */
  const treeEl = $('#tree');
  function icon(dir) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', dir ? 'M1.5 3.5h4.5l1.5 1.5h7v8h-13z' : 'M3.5 1.5h6l3 3v10h-9z');
    p.setAttribute('fill', dir ? '#dfe9d0' : '#ffffff'); p.setAttribute('stroke', '#2a2923'); p.setAttribute('stroke-width', '1');
    s.appendChild(p);
    return s;
  }
  function srcsOf(path) {
    const f = FILES[path]; if (!f || !f.lines) return null;
    return [...new Set(f.lines.map(l => l[1]).filter(Boolean))];
  }
  function agentState(path) {
    if (path === 'output' || path.startsWith('output/')) return on.has('output') ? 'on' : 'off';
    if (path === 'reports' || path.startsWith('reports/')) return on.has('reports') ? 'on' : 'off';
    const s = srcsOf(path); if (!s) return 'never';
    if (!s.length) return 'never';
    const n = s.filter(x => on.has(x)).length;
    return n === s.length ? 'on' : n === 0 ? 'off' : 'part';
  }
  function visibleNodes() {
    const out = [];
    const walk = (n, level, parent) => {
      if (n.remote && !remoteOn) return;
      out.push({ n, level, parent });
      if (n.dir && open.has(n.path)) n.children.forEach(c => walk(c, level + 1, n));
    };
    walk(TREE, 1, null);
    return out;
  }
  let focusPath = selPath;
  function buildTree(refocus) {
    treeEl.textContent = '';
    const vis = visibleNodes();
    if (!vis.some(v => v.n.path === focusPath)) focusPath = selPath;
    vis.forEach(({ n, level }) => {
      const d = el('div', 'node'); d.setAttribute('role', 'treeitem'); d.setAttribute('aria-level', level);
      d.title = n.name; d.dataset.path = n.path; d.tabIndex = n.path === focusPath ? 0 : -1;
      d.setAttribute('aria-selected', n.path === selPath ? 'true' : 'false');
      if (n.dir) d.setAttribute('aria-expanded', open.has(n.path) ? 'true' : 'false');
      d.style.paddingLeft = (8 + (level - 1) * 16) + 'px';
      const tw = el('span', 'tw', n.dir ? (open.has(n.path) ? '▾' : '▸') : ''); tw.setAttribute('aria-hidden', 'true');
      const ic = el('span', 'ic'); ic.appendChild(icon(!!n.dir));
      const nm = el('span', 'nm', n.dir ? n.name + '/' : n.name);
      d.append(tw, ic, nm);
      const st = agentState(n.path);
      if (st === 'off') { const b = el('span', 'off', 'off'); b.setAttribute('aria-label', 'hidden from your agent'); d.appendChild(b); }
      treeEl.appendChild(d);
    });
    if (refocus) { const f = $(`.node[data-path="${CSS.escape(focusPath)}"]`, treeEl); f && f.focus(); }
  }
  function select(path, focus) {
    selPath = path; focusPath = path;
    $$('.node', treeEl).forEach(nd => { nd.setAttribute('aria-selected', nd.dataset.path === path ? 'true' : 'false'); nd.tabIndex = nd.dataset.path === path ? 0 : -1; });
    renderViewer();
    if (focus) { const f = $(`.node[data-path="${CSS.escape(path)}"]`, treeEl); f && f.focus(); }
  }
  function toggleDir(path, force) {
    const isOpen = open.has(path);
    const want = force == null ? !isOpen : force;
    if (want === isOpen) return;
    want ? open.add(path) : open.delete(path);
    buildTree(true);
  }
  treeEl.addEventListener('click', e => {
    const nd = e.target.closest('.node'); if (!nd) return;
    const path = nd.dataset.path, node = find(TREE, path);
    focusPath = path;
    if (node.dir && e.target.closest('.tw')) { toggleDir(path); select(path, true); return; }
    if (node.dir) toggleDir(path);
    select(path, true);
  });
  function find(n, path) { if (n.path === path) return n; for (const c of n.children || []) { const r = find(c, path); if (r) return r; } return null; }
  treeEl.addEventListener('keydown', e => {
    const nd = e.target.closest('.node'); if (!nd) return;
    const vis = visibleNodes(), i = vis.findIndex(v => v.n.path === nd.dataset.path); if (i < 0) return;
    const cur = vis[i], mv = j => { const t = vis[Math.max(0, Math.min(vis.length - 1, j))]; focusPath = t.n.path; $$('.node', treeEl).forEach(x => { x.tabIndex = x.dataset.path === focusPath ? 0 : -1; }); $(`.node[data-path="${CSS.escape(focusPath)}"]`, treeEl).focus(); };
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); mv(i + 1); break;
      case 'ArrowUp': e.preventDefault(); mv(i - 1); break;
      case 'Home': e.preventDefault(); mv(0); break;
      case 'End': e.preventDefault(); mv(vis.length - 1); break;
      case 'ArrowRight': e.preventDefault();
        if (cur.n.dir) { if (!open.has(cur.n.path)) toggleDir(cur.n.path, true); else mv(i + 1); } break;
      case 'ArrowLeft': e.preventDefault();
        if (cur.n.dir && open.has(cur.n.path)) toggleDir(cur.n.path, false);
        else if (cur.parent) { focusPath = cur.parent.path; buildTree(true); } break;
      case 'Enter': case ' ': e.preventDefault(); if (cur.n.dir) toggleDir(cur.n.path); select(cur.n.path, true); break;
      default: return;
    }
  });

  /* ---------- viewer ---------- */
  function sizeLabel(path) {
    const f = FILES[path]; if (!f) return '';
    if (f.pdf) return '1 page';
    const c = f.lines.reduce((a, l) => a + l[0].length + 1, 0);
    return c + ' characters';
  }
  function sentFor(path) {
    const r = compute();
    const ids = [...r.sent.map(s => s.id)];
    if (path === 'output' || path.startsWith('output/')) return ids.includes('output');
    if (path === 'reports' || path.startsWith('reports/')) return ids.includes('reports');
    const s = srcsOf(path); if (!s) return false;
    return s.some(x => ids.includes(x));
  }
  function renderViewer() {
    const v = $('#viewer'), crumb = $('#crumb'), chips = $('#chips');
    const node = find(TREE, selPath) || TREE;
    crumb.textContent = '~/.plainhand/workspace' + (selPath ? '/' + selPath : '');
    chips.textContent = '';
    v.textContent = '';
    const add = (t, c) => chips.appendChild(el('span', 'chip' + (c ? ' ' + c : ''), t));
    if (node.dir) {
      v.className = 'viewer folder';
      const ul = el('ul', 'dirlist');
      node.children.filter(c => !(c.remote && !remoteOn)).forEach(c => {
        const li = el('li');
        const ic = el('span'); ic.appendChild(icon(!!c.dir));
        const b = el('button', null, c.dir ? c.name + '/' : c.name); b.type = 'button'; b.dataset.go = c.path;
        li.append(ic, b, el('span', 'sz', c.dir ? (c.children.length + ' items') : sizeLabel(c.path)));
        ul.appendChild(li);
      });
      v.appendChild(ul);
      add('Folder');
      $('#viewNote').textContent = selPath === '' ? 'The six locations from the user guide, plus data/plainhand/remote.json if you turn on the remote view.' : '';
      return;
    }
    v.className = 'viewer';
    const f = FILES[selPath];
    add(f.kind); add(sizeLabel(selPath));
    const st = agentState(selPath);
    if (st === 'on') add('Visible to your agent', 'moss');
    else if (st === 'off') add('Hidden from your agent', 'clay');
    else if (st === 'part') add('Partly hidden from your agent', 'clay');
    else add('Never sent to your agent', 'moss');
    if (st !== 'never') add(sentFor(selPath) ? `Sent for: ${task.name}` : `Not sent for: ${task.name}`, sentFor(selPath) ? 'moss' : null);
    if (f.pdf) {
      v.textContent = 'PDF file. Contents are not shown in this demo.\n\n' + f.pdf;
    } else {
      f.lines.forEach(([t, s], i) => {
        const line = el('span', s && !on.has(s) ? 'masked' : null, t + (i < f.lines.length - 1 ? '\n' : ''));
        v.appendChild(line);
      });
    }
    $('#viewNote').textContent = NOTES[selPath] || '';
  }
  $('#viewer').addEventListener('click', e => {
    const b = e.target.closest('button[data-go]'); if (!b) return;
    const p = b.dataset.go; const nd = find(TREE, p);
    if (nd && nd.dir) open.add(p);
    buildTree(false); select(p, false);
  });

  /* ---------- sources UI ---------- */
  function buildSources() {
    const box = $('#sources'); box.textContent = '';
    [['src', 'Sources'], ['fld', 'Profile fields in config/profile.yml']].forEach(([g, title]) => {
      const wrap = el('div', 'sgroup'); wrap.appendChild(el('h3', null, title));
      Object.entries(SRC).filter(([, s]) => s.g === g).forEach(([id, s]) => {
        const lab = el('label', 'src');
        lab.innerHTML = '<input type="checkbox"><span class="src-in"><span class="tg" aria-hidden="true"></span><span class="src-t"></span><span class="src-sz"></span></span>';
        const inp = $('input', lab); inp.value = id; inp.checked = on.has(id);
        const t = $('.src-t', lab); t.textContent = s.label;
        t.appendChild(el('small', null, s.path));
        $('.src-sz', lab).textContent = '~' + s.tok + ' tok';
        wrap.appendChild(lab);
      });
      box.appendChild(wrap);
    });
    box.addEventListener('change', e => {
      if (e.target.type !== 'checkbox') return;
      e.target.checked ? on.add(e.target.value) : on.delete(e.target.value);
      refresh();
    });
  }
  function syncSources() { $$('#sources input').forEach(i => { i.checked = on.has(i.value); }); }
  $('#allOn').addEventListener('click', () => { Object.keys(SRC).forEach(k => on.add(k)); syncSources(); refresh(); });
  $('#allOff').addEventListener('click', () => { on.clear(); syncSources(); refresh(); });

  /* ---------- tasks and result ---------- */
  function buildTasks() {
    const box = $('#tasks');
    TASKS.forEach((t, i) => {
      const lab = el('label', 'task');
      lab.innerHTML = '<input type="radio" name="task"><span></span>';
      const inp = $('input', lab); inp.value = t.id; inp.checked = i === 0;
      $('span', lab).textContent = t.name;
      box.appendChild(lab);
    });
    box.addEventListener('change', e => { if (e.target.name === 'task') { task = TASKS.find(t => t.id === e.target.value); refresh(); } });
  }
  function compute() {
    const sent = [], disk = [], missing = [];
    const needIds = new Set();
    task.needs.forEach(([id, req, why]) => {
      needIds.add(id);
      if (on.has(id)) sent.push({ id, why, tok: SRC[id].tok });
      else { disk.push({ id, why: 'Turned off by you', off: true }); if (req) missing.push(id); }
    });
    Object.keys(SRC).forEach(id => {
      if (needIds.has(id)) return;
      const why = (task.disk && task.disk[id]) || (on.has(id) ? 'Not needed for this task' : 'Turned off by you');
      disk.push({ id, why, off: !on.has(id) });
    });
    return { sent, disk, missing };
  }
  const nf = n => n.toLocaleString('en-US');
  function refresh() {
    const r = compute();
    const ext = task.ext.reduce((a, x) => a + x.tok, 0) + INSTR_TOK;
    const own = r.sent.reduce((a, s) => a + s.tok, 0);
    const total = ext + own;
    $('#taskBlurb').textContent = task.blurb;
    $('#tokNum').textContent = nf(total);
    $('#tokSub').textContent = `${nf(own)} from your folder of about ${nf(TOTAL_TOK)} in the sample, plus ${nf(ext)} that come from the page and from Plainhand itself.`;

    const bar = $('#bar'); bar.textContent = '';
    const segs = [...r.sent.map(s => s.tok), ext];
    segs.forEach(t => { const i = el('i'); i.style.width = (t / total * 100) + '%'; bar.appendChild(i); });

    const bm = $('#blockMsg');
    if (r.missing.length) {
      bm.hidden = false;
      bm.textContent = `${task.name} needs ${r.missing.map(m => SRC[m].label.toLowerCase()).join(' and ')}. With ${r.missing.length > 1 ? 'those' : 'it'} off, Plainhand would ask you to turn ${r.missing.length > 1 ? 'them' : 'it'} back on instead of guessing.`;
    } else bm.hidden = true;

    const sl = $('#sentList'); sl.textContent = '';
    task.ext.forEach(x => sl.appendChild(piece(x.n, x.why, '~' + x.tok)));
    sl.appendChild(piece('Plainhand instructions for this task', 'Part of the app, not your data', '~' + INSTR_TOK));
    r.sent.forEach(s => sl.appendChild(piece(SRC[s.id].label, s.why + ' · ' + SRC[s.id].path, '~' + s.tok)));

    const dl = $('#diskList'); dl.textContent = '';
    r.disk.forEach(d => dl.appendChild(piece(SRC[d.id].label, d.why + ' · ' + SRC[d.id].path, null, d.off)));
    dl.appendChild(piece('Settings in workspace.json', 'Never part of a task · data/plainhand/workspace.json', null));
    if (remoteOn) dl.appendChild(piece('data/plainhand/remote.json', 'Never sent to the AI. Holds your remote view URL and password', null));

    $('#statusSel').textContent = `${on.size} of ${Object.keys(SRC).length} agent sources on`;
    buildTree(false);
    renderViewer();
  }
  function piece(name, why, n, off) {
    const li = el('li', off ? 'off' : null);
    const d = el('div'); d.appendChild(el('b', null, name)); d.appendChild(el('span', 'why', why));
    li.appendChild(d); if (n) li.appendChild(el('span', 'n', n + ' tok'));
    return li;
  }

  /* ---------- remote view ---------- */
  const sw = $('#remoteSw');
  function setRemote() {
    remoteOn = sw.checked;
    $('#remoteState').textContent = remoteOn ? 'on' : 'off';
    $('#remoteText').textContent = remoteOn
      ? 'On. A read-only snapshot of the tracker, reports and output files is stored in your Vercel project, behind a password. Plainhand never changes data through it.'
      : 'Off by default. Nothing leaves this computer and no Vercel project is created.';
    $('#rdOff').hidden = remoteOn; $('#rdOn').hidden = !remoteOn;
    $('#statusRemote').textContent = remoteOn ? 'Remote view on: read-only, password-protected' : 'Remote view off';
    lockGate();
    if (!remoteOn && selPath === 'data/plainhand/remote.json') { selPath = 'data/plainhand/workspace.json'; focusPath = selPath; }
    buildTree(false); refresh();
  }
  function lockGate() { $('#snap').hidden = true; $('#gate').hidden = false; $('#pw').value = ''; $('#gateMsg').textContent = ''; }
  sw.addEventListener('change', setRemote);
  $('#gate').addEventListener('submit', e => {
    e.preventDefault();
    const v = $('#pw').value.trim();
    if (v === 'tide-pine-4821') { $('#gate').hidden = true; $('#snap').hidden = false; $('#gateMsg').textContent = ''; }
    else $('#gateMsg').textContent = v ? 'Wrong password. Nothing is shown.' : 'Enter the password to see anything.';
  });
  $('#lock').addEventListener('click', () => { lockGate(); $('#pw').focus(); });

  /* ---------- install ---------- */
  const CMDS = {
    unix: 'curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh',
    win: 'irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex'
  };
  const cmd = $('#cmdText'), msg = $('#copyMsg');
  $$('input[name="os"]').forEach(i => i.addEventListener('change', () => { cmd.textContent = CMDS[i.value]; msg.textContent = ''; }));
  function selectCmd() { const r = document.createRange(); r.selectNodeContents(cmd); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  $('#copyBtn').addEventListener('click', async () => {
    const text = cmd.textContent.trim();
    try {
      if (!navigator.clipboard || !window.isSecureContext) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      msg.textContent = 'Copied to the clipboard.';
    } catch (e) {
      selectCmd();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      msg.textContent = ok ? 'Copied to the clipboard.' : 'Command selected. Press Ctrl+C (Cmd+C on a Mac) to copy.';
    }
  });

  buildSources(); buildTasks(); buildTree(false); refresh();
})();
