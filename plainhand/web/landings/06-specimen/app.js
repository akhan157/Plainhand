(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- sample resume (fictional) ---------- */
  const SECTIONS = {
    experience: { name: 'Experience', entries: [
      { t: 'Test Engineering Intern', o: 'Example Pumps', d: 'Summer 2025', b: [
        'Wrote an impeller-wear test procedure the lab still uses.',
        'Ran 40 bench tests on that procedure.',
        'Added a clearance check every 10 hours that caught two bad batches.'] }
    ] },
    projects: { name: 'Projects', entries: [
      { t: 'Suspension Lead', o: 'Formula SAE team', d: '2024–2026', b: [
        'Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating.'] }
    ] },
    education: { name: 'Education', entries: [
      { t: 'B.S. Mechanical Engineering', o: 'Example University', d: '2022–2026', b: [] }
    ] },
    skills: { name: 'Skills', entries: [], text: 'SolidWorks, ANSYS, MATLAB, GD&T (coursework), machining' }
  };
  const FONTS = {
    garamond: ['EB Garamond', '"EB Garamond", Garamond, serif'],
    literata: ['Literata', '"Literata", Georgia, serif'],
    newsreader: ['Newsreader', '"Newsreader", Georgia, serif'],
    atkinson: ['Atkinson Hyperlegible', '"Atkinson Hyperlegible", Arial, sans-serif'],
    plex: ['IBM Plex Sans', '"IBM Plex Sans", Arial, sans-serif'],
    georgia: ['Georgia', 'Georgia, "Times New Roman", serif'],
    times: ['Times New Roman', '"Times New Roman", Times, serif'],
    helvetica: ['Helvetica', 'Helvetica, Arial, sans-serif'],
    calibri: ['Calibri', 'Calibri, Carlito, "Segoe UI", sans-serif']
  };
  const SIZES = { letter: { w: 816, h: 1056, label: 'Letter' }, a4: { w: 794, h: 1123, label: 'A4' } };
  const HEADS = { caps: 'caps', smallcaps: 'small caps', bold: 'bold', rule: 'rule below' };
  const BULLETS = { dot: 'dots', dash: 'dashes', none: 'no bullets' };

  const DEFAULT = { size: 'letter', margin: 0.75, font: 'garamond', fs: 10.5, head: 'smallcaps', order: ['experience', 'projects', 'education', 'skills'], date: 'right', bullet: 'dot' };
  const state = { ...DEFAULT, order: [...DEFAULT.order] };
  let doc = 'resume', zoom = 'fit', moved = null;

  const SAMPLES = [
    { file: 'riley-example-resume.pdf', blurb: 'One page, Letter, serif body, headings in small caps.', tag: 'Letter · serif',
      fmt: { size: 'letter', margin: 0.8, font: 'georgia', fs: 11, head: 'smallcaps', order: ['education', 'experience', 'projects', 'skills'], date: 'right', bullet: 'dot' } },
    { file: 'RE_cv_europass-style.pdf', blurb: 'A4, sans-serif body, capital headings, dates after the title.', tag: 'A4 · sans-serif',
      fmt: { size: 'a4', margin: 1, font: 'helvetica', fs: 10, head: 'caps', order: ['experience', 'projects', 'skills', 'education'], date: 'after', bullet: 'dash' } },
    { file: 'riley-onepager-compact.pdf', blurb: 'Letter, tight margins, ruled headings, skills first, no bullets.', tag: 'Letter · compact',
      fmt: { size: 'letter', margin: 0.6, font: 'calibri', fs: 10, head: 'rule', order: ['skills', 'experience', 'projects', 'education'], date: 'right', bullet: 'none' } }
  ];

  /* ---------- paper rendering ---------- */
  const paper = $('#paper'), paperIn = $('#paperIn'), sheetScale = $('#sheetScale'), sheetWrap = $('#sheetWrap');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function renderResume() {
    const root = el('div');
    root.appendChild(el('h4', 'p-name', 'Riley Example'));
    root.appendChild(el('p', 'p-contact', 'riley.example@example.com  ·  Springfield  ·  555-0142'));
    state.order.forEach(k => {
      const s = SECTIONS[k], sec = el('section', 'p-sec');
      sec.appendChild(el('h5', 'p-h', s.name));
      s.entries.forEach(en => {
        const e = el('div', 'p-entry'), head = el('div', 'p-eh');
        const left = el('span');
        left.append(el('span', 'p-t', en.t), document.createTextNode(', '), el('span', 'p-o', en.o));
        head.append(left, el('span', 'p-d', en.d));
        e.appendChild(head);
        if (en.b.length) { const ul = el('ul', 'p-ul'); en.b.forEach(b => ul.appendChild(el('li', null, b))); e.appendChild(ul); }
        sec.appendChild(e);
      });
      if (s.text) sec.appendChild(el('p', null, s.text));
      root.appendChild(sec);
    });
    return root;
  }
  function renderLetter() {
    const root = el('div', 'p-letter');
    root.appendChild(el('h4', 'p-name', 'Riley Example'));
    root.appendChild(el('p', 'p-contact', 'riley.example@example.com  ·  Springfield  ·  555-0142'));
    root.appendChild(el('p', 'p-to', 'Dear hiring team at Northwind Fluidics,'));
    root.appendChild(el('p', null, 'I am applying for the Test Engineering Intern role. At Example Pumps I wrote an impeller-wear test procedure that the lab still uses, and I ran 40 bench tests on it. I also added a clearance check every 10 hours that caught two bad batches.'));
    root.appendChild(el('p', null, 'On the Formula SAE team I was suspension lead from 2024 to 2026. I redesigned the rear upright in SolidWorks and cut its weight 18% at the same load rating.'));
    root.appendChild(el('p', null, 'I would like to talk about how your bench lab writes and checks its test procedures.'));
    root.appendChild(el('p', 'p-sign', 'Riley Example'));
    return root;
  }

  function fitScale() {
    const sz = SIZES[state.size];
    if (zoom === 'full') return 1;
    const avail = sheetWrap.clientWidth || sz.w;
    return Math.min(1, avail / sz.w);
  }
  function applyLayout() {
    const sz = SIZES[state.size], m = state.margin * 96, px = state.fs * 96 / 72;
    paper.style.width = sz.w + 'px'; paper.style.height = sz.h + 'px';
    paper.style.setProperty('--ph', sz.h + 'px');
    paper.style.fontFamily = FONTS[state.font][1];
    paper.style.fontSize = px + 'px';
    paperIn.style.padding = m + 'px';
    paper.dataset.head = state.head; paper.dataset.date = state.date; paper.dataset.bullet = state.bullet;
    const sc = fitScale();
    paper.style.transform = `scale(${sc})`;
    sheetScale.style.width = sz.w * sc + 'px'; sheetScale.style.height = sz.h * sc + 'px';
    // overflow check
    const used = paperIn.offsetHeight;
    const note = $('#fitNote');
    if (used > sz.h + 1) { note.textContent = `Runs ${Math.round((used - sz.h) / 96 * 10) / 10} in past one page.`; note.classList.add('warn'); }
    else { note.textContent = `Fits one page, ${Math.max(0, Math.round((sz.h - used) / 96 * 10) / 10)} in to spare.`; note.classList.remove('warn'); }
  }
  function render() {
    paperIn.textContent = '';
    paperIn.appendChild(doc === 'resume' ? renderResume() : renderLetter());
    applyLayout();
    $('#caption').textContent = doc === 'resume'
      ? 'Riley Example is a fictional candidate. Only the settings on the right would be kept from a real PDF.'
      : 'The cover letter uses the same page size, margins, font and size. Section order and bullets only apply to the resume.';
  }

  /* ---------- controls ---------- */
  const sr = el('p', 'sr'); sr.setAttribute('role', 'status'); document.body.appendChild(sr);
  const announce = t => { sr.textContent = ''; setTimeout(() => { sr.textContent = t; }, 30); };

  function buildOrder() {
    const ol = $('#order'); ol.textContent = '';
    state.order.forEach((k, i) => {
      const li = el('li'); li.dataset.k = k; li.draggable = true;
      if (moved === k) li.classList.add('moved');
      const nm = el('span', 'nm', SECTIONS[k].name);
      const up = el('button', 'mv', '↑'); up.type = 'button'; up.dataset.dir = '-1'; up.setAttribute('aria-label', `Move ${SECTIONS[k].name} up`); up.disabled = i === 0;
      const dn = el('button', 'mv', '↓'); dn.type = 'button'; dn.dataset.dir = '1'; dn.setAttribute('aria-label', `Move ${SECTIONS[k].name} down`); dn.disabled = i === state.order.length - 1;
      li.append(el('span', 'grip', '⠿'), nm, up, dn);
      li.firstChild.setAttribute('aria-hidden', 'true');
      ol.appendChild(li);
    });
  }
  function moveSection(k, to) {
    const i = state.order.indexOf(k);
    if (to < 0 || to >= state.order.length || to === i) return;
    state.order.splice(i, 1); state.order.splice(to, 0, k);
    moved = k;
    buildOrder(); render();
    announce(`${SECTIONS[k].name} is now number ${to + 1} of ${state.order.length}.`);
  }
  $('#order').addEventListener('click', e => {
    const b = e.target.closest('button.mv'); if (!b) return;
    const li = b.closest('li'), k = li.dataset.k, dir = Number(b.dataset.dir);
    moveSection(k, state.order.indexOf(k) + dir);
    const nli = $(`#order li[data-k="${k}"]`);
    let tgt = $(`button[data-dir="${dir}"]`, nli);
    if (!tgt || tgt.disabled) tgt = $(`button[data-dir="${-dir}"]`, nli);
    tgt && tgt.focus();
  });
  let dragKey = null;
  $('#order').addEventListener('dragstart', e => {
    const li = e.target.closest('li'); if (!li) return;
    dragKey = li.dataset.k; li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragKey);
  });
  $('#order').addEventListener('dragend', () => { dragKey = null; $$('#order li').forEach(l => l.classList.remove('dragging', 'over')); });
  $('#order').addEventListener('dragover', e => {
    if (!dragKey) return; e.preventDefault();
    const li = e.target.closest('li'); $$('#order li').forEach(l => l.classList.toggle('over', l === li));
  });
  $('#order').addEventListener('drop', e => {
    if (!dragKey) return; e.preventDefault();
    const li = e.target.closest('li'); if (!li) return;
    const k = dragKey; dragKey = null;
    moveSection(k, state.order.indexOf(li.dataset.k));
  });

  function syncControls() {
    const set = (name, v) => { const i = $(`input[name="${name}"][value="${v}"]`); if (i) i.checked = true; };
    set('size', state.size); set('head', state.head); set('date', state.date); set('bullet', state.bullet);
    $('#margin').value = state.margin; $('#marginOut').textContent = state.margin.toFixed(2).replace(/0$/, '') + ' in';
    $('#fs').value = state.fs; $('#fsOut').textContent = state.fs + ' pt';
    $('#font').value = state.font;
    buildOrder();
  }
  ['size', 'head', 'date', 'bullet'].forEach(n => $$(`input[name="${n}"]`).forEach(i => i.addEventListener('change', () => { state[n] = i.value; render(); })));
  $('#margin').addEventListener('input', e => { state.margin = Number(e.target.value); $('#marginOut').textContent = state.margin.toFixed(2).replace(/0$/, '') + ' in'; applyLayout(); });
  $('#fs').addEventListener('input', e => { state.fs = Number(e.target.value); $('#fsOut').textContent = state.fs + ' pt'; applyLayout(); });
  $('#font').addEventListener('change', e => { state.font = e.target.value; applyLayout(); });
  $$('input[name="doc"]').forEach(i => i.addEventListener('change', () => { doc = i.value; render(); }));
  $$('input[name="zoom"]').forEach(i => i.addEventListener('change', () => { zoom = i.value; applyLayout(); }));
  window.addEventListener('resize', () => applyLayout());
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(applyLayout);

  /* ---------- sample files + scan ---------- */
  const filesBox = $('#files'), log = $('#readlog');
  SAMPLES.forEach((s, i) => {
    const b = el('button', 'file'); b.type = 'button'; b.dataset.i = i; b.setAttribute('aria-pressed', 'false');
    const pg = el('span', 'pg'); pg.setAttribute('aria-hidden', 'true'); for (let n = 0; n < 5; n++) pg.appendChild(el('i'));
    const txt = el('span');
    txt.append(el('b', null, s.file), el('span', null, s.blurb), el('em', null, s.tag));
    b.append(pg, txt); filesBox.appendChild(b);
  });
  let scanning = false, fileName = null, savedMsg = false;
  function describeFmt(f) {
    return [
      `page size ${SIZES[f.size].label}`,
      `margins ${f.margin.toFixed(2).replace(/0$/, '')} in`,
      `body font ${FONTS[f.font][0]}`,
      `font size ${f.fs} pt`,
      `headings ${HEADS[f.head]}`,
      `order ${f.order.map(k => SECTIONS[k].name).join(', ')}`,
      `dates ${f.date === 'right' ? 'right-aligned' : 'after the title'}`,
      `bullets ${BULLETS[f.bullet]}`
    ];
  }
  const KEYS = ['size', 'margin', 'font', 'fs', 'head', 'order', 'date', 'bullet'];
  function applyKey(k, f) {
    if (k === 'order') state.order = [...f.order]; else state[k] = f[k];
    syncControls(); render();
    const c = $(`.ctl[data-k="${k === 'size' ? 'size' : k}"]`);
    if (c) { c.classList.add('hit'); setTimeout(() => c.classList.remove('hit'), 700); }
  }
  function hideSaved() { $('#saved').hidden = true; }
  filesBox.addEventListener('click', e => {
    const b = e.target.closest('button.file'); if (!b || scanning) return;
    const s = SAMPLES[Number(b.dataset.i)], lines = describeFmt(s.fmt);
    $$('.file').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    hideSaved(); fileName = s.file; moved = null;
    $('#srcLabel').textContent = `Reading ${s.file}…`;
    $('#saveBtn').disabled = true;
    log.textContent = '';
    const add = (t, cls) => { const li = el('li', cls, t); log.appendChild(li); return li; };
    if (reduce) {
      KEYS.forEach(k => applyKey(k, s.fmt));
      lines.forEach(l => add(l));
      add('text discarded, layout kept');
      finishScan(s);
      return;
    }
    scanning = true; $$('.file').forEach(x => { x.disabled = true; });
    paper.style.setProperty('--ph', SIZES[s.fmt.size].h + 'px');
    paper.classList.add('scanning');
    const busy = add('opening file…', 'busy');
    let step = 0;
    const tick = () => {
      if (step === 0) busy.remove();
      if (step < KEYS.length) {
        applyKey(KEYS[step], s.fmt);
        add(lines[step]);
        step++; setTimeout(tick, 270);
      } else {
        add('text discarded, layout kept');
        paper.classList.remove('scanning');
        finishScan(s);
      }
    };
    setTimeout(tick, 350);
  });
  function finishScan(s) {
    scanning = false; $$('.file').forEach(x => { x.disabled = false; });
    $('#srcLabel').textContent = `Format read from ${s.file}.`;
    $('#saveBtn').disabled = false;
    paper.dataset.flash = '1'; setTimeout(() => { paper.dataset.flash = '0'; }, 600);
    announce(`Format read from ${s.file}. Seven settings applied.`);
  }

  $('#saveBtn').addEventListener('click', () => {
    const box = $('#saved'); box.textContent = '';
    const head = el('b', null, 'Format saved.');
    box.append(head, document.createTextNode(` ${describeFmt(state).join('; ')}. `));
    box.append(document.createTextNode(fileName ? `The text of ${fileName} was not kept. ` : 'No resume text was kept. '));
    box.append(document.createTextNode('Every resume and cover letter now renders in this format.'));
    box.hidden = false;
  });

  buildOrder(); syncControls(); render();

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
})();
