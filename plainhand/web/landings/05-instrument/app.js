(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (name, attrs = {}, text) => {
    const e = document.createElementNS(SVGNS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    return e;
  };

  /* ---------- data ---------- */
  const EVIDENCE = [
    { id: 'e0', group: 'riley', short: 'Mechanical engineering student', text: 'Enrolled in a mechanical engineering degree' },
    { id: 'e1', group: 'riley', short: 'Wrote the impeller-wear procedure', text: 'Example Pumps internship: wrote an impeller-wear test procedure the lab still uses' },
    { id: 'e2', group: 'riley', short: 'Ran 40 bench tests', text: 'Ran 40 bench tests on that procedure' },
    { id: 'e3', group: 'riley', short: 'Clearance check, two bad batches', text: 'Added a clearance check every 10 hours that caught two bad batches' },
    { id: 'e4', group: 'riley', short: 'Formula SAE suspension lead', text: 'Formula SAE suspension lead, 2024–2026' },
    { id: 'e5', group: 'riley', short: 'Rear upright, 18% lighter', text: 'Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating' },
    { id: 'e6', group: 'riley', short: 'SolidWorks', text: 'Skill: SolidWorks' },
    { id: 'e7', group: 'riley', short: 'ANSYS (skill listed)', text: 'Skill: ANSYS' },
    { id: 'e8', group: 'riley', short: 'MATLAB', text: 'Skill: MATLAB' },
    { id: 'e9', group: 'riley', short: 'GD&T (coursework)', text: 'Skill: GD&T (coursework)' },
    { id: 'e10', group: 'riley', short: 'Machining', text: 'Skill: machining' },
    { id: 'x1', group: 'extra', short: 'Python data-cleanup scripts', text: 'Python scripts that clean bench-test data (class project)' },
    { id: 'x2', group: 'extra', short: 'Shaft fatigue analysis', text: 'Fatigue analysis of a shaft in a machine design course project' },
    { id: 'x3', group: 'extra', short: 'Fluid mechanics lab TA', text: 'Teaching assistant in the fluid mechanics lab, ran flow-bench demos' },
    { id: 'x4', group: 'extra', short: 'Ladder logic for a conveyor', text: 'Wrote ladder logic for a conveyor in a controls lab' },
    { id: 'x5', group: 'extra', short: 'Pressure-vessel design report', text: 'Group design report for a pressure vessel (course project)' },
    { id: 'x6', group: 'extra', short: 'Control charts on lab data', text: 'Statistics course: control charts on lab data' }
  ];
  const EV = Object.fromEntries(EVIDENCE.map(e => [e.id, e]));
  const RILEY = EVIDENCE.filter(e => e.group === 'riley').map(e => e.id);
  const EXTRAS = EVIDENCE.filter(e => e.group === 'extra').map(e => e.id);

  const POSTINGS = [
    { id: 'p1', n: 'P1', title: 'Test Engineering Intern', co: 'Northwind Fluidics', meta: 'Bench lab', note: 'Runs wear and clearance tests on pump assemblies.',
      reqs: [
        { id: 'a', t: 'Enrolled in or recently finished a mechanical engineering degree', w: 1, hard: true, ev: { e0: 'full' } },
        { id: 'b', t: 'Write or follow bench test procedures', w: 3, hard: true, ev: { e1: 'full', e2: 'full', e3: 'half' } },
        { id: 'c', t: 'Collect and analyze test data', w: 2, ev: { e2: 'full', e3: 'full', x1: 'half' } },
        { id: 'd', t: 'SolidWorks for fixtures and test rigs', w: 3, hard: true, ev: { e6: 'full', e5: 'full' } },
        { id: 'e', t: 'Basic machining or shop experience', w: 1, ev: { e10: 'full' } },
        { id: 'f', t: 'MATLAB or Python for data work', w: 1, ev: { e8: 'full', x1: 'full' } },
        { id: 'g', t: 'Pressure or flow instrumentation', w: 2, ev: { x3: 'full', e3: 'half' } },
        { id: 'h', t: 'Statistical process control basics', w: 1, ev: { x6: 'full' } }
      ] },
    { id: 'p2', n: 'P2', title: 'Manufacturing Process Co-op', co: 'Example Corp', meta: 'Plant floor', note: 'Improves a machining and assembly line.',
      reqs: [
        { id: 'a', t: 'Enrolled in or recently finished a mechanical engineering degree', w: 1, hard: true, ev: { e0: 'full' } },
        { id: 'b', t: 'Program PLCs in ladder logic', w: 3, hard: true, ev: { x4: 'full' } },
        { id: 'c', t: 'Read and apply GD&T on drawings', w: 2, ev: { e9: 'half' } },
        { id: 'd', t: 'Machining or fabrication on the shop floor', w: 2, ev: { e10: 'full' } },
        { id: 'e', t: 'Inspection or process-improvement work', w: 2, ev: { e3: 'full', e1: 'half', x6: 'half' } },
        { id: 'f', t: 'SolidWorks for tooling and fixtures', w: 1, ev: { e6: 'full' } },
        { id: 'g', t: 'Analyze production data', w: 1, ev: { x1: 'full', e8: 'half', e2: 'half' } }
      ] },
    { id: 'p3', n: 'P3', title: 'Mechanical Design Intern', co: 'Example Corp', meta: 'Design office', note: 'Owns a bracket assembly from concept to release.',
      reqs: [
        { id: 'a', t: 'Enrolled in or recently finished a mechanical engineering degree', w: 1, hard: true, ev: { e0: 'full' } },
        { id: 'b', t: 'SolidWorks modeling and drawings', w: 3, hard: true, ev: { e6: 'full', e5: 'full' } },
        { id: 'c', t: 'Own a part from concept to release', w: 3, ev: { e5: 'full', e4: 'half' } },
        { id: 'd', t: 'Finite element analysis in ANSYS', w: 2, ev: { e7: 'half' } },
        { id: 'e', t: 'Tolerancing and design for manufacture', w: 2, ev: { e9: 'half', e10: 'half' } },
        { id: 'f', t: 'Written design documentation', w: 2, ev: { x5: 'full', e1: 'half' } },
        { id: 'g', t: 'Fatigue or load-case analysis', w: 2, ev: { x2: 'full' } },
        { id: 'h', t: 'MATLAB or Python', w: 1, ev: { e8: 'full', x1: 'full' } }
      ] }
  ];

  /* ---------- scoring ---------- */
  const COVER = { full: 1, half: 0.5, gap: 0 };
  function evaluate(posting, have, live) {
    const rows = posting.reqs.map(r => {
      const hits = Object.entries(r.ev).filter(([id]) => have.has(id)).map(([id, s]) => ({ id, s }));
      const full = hits.filter(h => h.s === 'full');
      const st = full.length ? 'full' : hits.length ? 'half' : 'gap';
      return { ...r, hits, st, cover: COVER[st] };
    });
    const totalW = rows.reduce((a, r) => a + r.w, 0);
    const got = rows.reduce((a, r) => a + r.w * r.cover, 0);
    const raw = 5 * got / totalW;
    const score = Math.round(raw * 10) / 10;
    const missingHard = rows.filter(r => r.hard && r.st === 'gap');
    let state;
    if (!live) state = 'closed';
    else if (missingHard.length) state = 'blocked';
    else if (score >= 4) state = 'apply';
    else state = 'low';
    return { rows, score, missingHard, state };
  }

  /* ---------- dial ---------- */
  const CX = 160, CY = 164;
  const ang = v => -100 + v * 40;
  const pt = (r, deg) => { const a = deg * Math.PI / 180; return [CX + r * Math.sin(a), CY - r * Math.cos(a)]; };
  const f = n => Math.round(n * 100) / 100;

  function buildDial(svg) {
    const [x0, y0] = pt(116, ang(0)), [x1, y1] = pt(116, ang(5));
    svg.appendChild(svgEl('path', { class: 'd-base', d: `M${f(x0)} ${f(y0)} A116 116 0 0 1 ${f(x1)} ${f(y1)}` }));
    const [z0x, z0y] = pt(122, ang(4)), [z1x, z1y] = pt(122, ang(5));
    svg.appendChild(svgEl('path', { class: 'zone', d: `M${f(z0x)} ${f(z0y)} A122 122 0 0 1 ${f(z1x)} ${f(z1y)}` }));
    for (let i = 0; i <= 50; i++) {
      const v = i / 10, major = i % 10 === 0, mid = i % 5 === 0;
      const len = major ? 16 : mid ? 11 : 6;
      const [ax, ay] = pt(116, ang(v)), [bx, by] = pt(116 - len, ang(v));
      svg.appendChild(svgEl('line', { class: major || mid ? 't' : 't t-minor', x1: f(ax), y1: f(ay), x2: f(bx), y2: f(by) }));
      if (major) { const [lx, ly] = pt(88, ang(v)); svg.appendChild(svgEl('text', { class: 't-lbl', x: f(lx), y: f(ly) }, String(v))); }
    }
    const [tx, ty] = pt(134, ang(4.5));
    svg.appendChild(svgEl('text', { class: 'zone-lbl', x: f(tx), y: f(ty), transform: `rotate(${ang(4.5)} ${f(tx)} ${f(ty)})` }, 'APPLY 4.0+'));
    svg.appendChild(svgEl('text', { class: 'face-lbl', x: CX, y: 118 }, 'FIT SCORE'));
    const needle = svgEl('g', { class: 'needle' });
    needle.appendChild(svgEl('line', { class: 'tail', x1: CX, y1: CY, x2: CX, y2: CY + 14 }));
    needle.appendChild(svgEl('line', { x1: CX, y1: CY, x2: CX, y2: CY - 108 }));
    svg.appendChild(needle);
    svg.appendChild(svgEl('circle', { class: 'hub', cx: CX, cy: CY, r: 7 }));
    svg.appendChild(svgEl('circle', { class: 'hub-in', cx: CX, cy: CY, r: 2.5 }));
    let first = true;
    return {
      set(v) {
        const deg = v == null ? -106 : ang(v);
        svg.dataset.dim = v == null ? 'true' : 'false';
        if (first) {
          first = false;
          needle.style.transition = 'none';
          needle.style.transform = 'rotate(-106deg)';
          void needle.getBoundingClientRect();
          needle.style.transition = '';
        }
        needle.style.transform = `rotate(${deg}deg)`;
      }
    };
  }

  const tweens = new WeakMap();
  function setDigits(el, v) {
    const cur = tweens.get(el) || { shown: null, raf: 0 };
    cancelAnimationFrame(cur.raf);
    if (v == null) { cur.shown = null; el.textContent = '-.-'; tweens.set(el, cur); return; }
    const from = cur.shown == null ? 0 : cur.shown;
    if (reduce || from === v) { cur.shown = v; el.textContent = v.toFixed(1); tweens.set(el, cur); return; }
    const t0 = performance.now(), dur = 800;
    const step = now => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      const val = from + (v - from) * e;
      el.textContent = val.toFixed(1);
      cur.shown = val;
      if (k < 1) cur.raf = requestAnimationFrame(step); else { cur.shown = v; el.textContent = v.toFixed(1); }
    };
    cur.raf = requestAnimationFrame(step);
    tweens.set(el, cur);
  }

  /* ---------- evaluator ---------- */
  const have = new Set(RILEY);
  let current = POSTINGS[0];
  let live = true;
  const mainDial = buildDial($('#mainDial'));
  const heroDial = buildDial($('#heroDial'));

  // hero reading = posting 1 with Riley's profile
  {
    const r = evaluate(POSTINGS[0], new Set(RILEY), true);
    $('#heroDial').setAttribute('aria-label', `Dial reading ${r.score.toFixed(1)} out of 5`);
    requestAnimationFrame(() => setTimeout(() => { heroDial.set(r.score); setDigits($('#heroDigits'), r.score); }, 250));
  }

  function buildPostings() {
    const box = $('#postings');
    POSTINGS.forEach((p, i) => {
      const lab = document.createElement('label');
      lab.className = 'post';
      lab.innerHTML = `<input type="radio" name="posting" value="${p.id}"${i === 0 ? ' checked' : ''}><span class="post-in"><span class="post-id">${p.n}</span><span class="post-t"></span><span class="post-m"></span><span class="post-c"></span></span>`;
      $('.post-t', lab).textContent = p.title;
      $('.post-m', lab).textContent = `${p.co} · ${p.meta}`;
      const hardN = p.reqs.filter(r => r.hard).length;
      $('.post-c', lab).textContent = `${p.note} ${p.reqs.length} requirements, ${hardN} hard.`;
      box.appendChild(lab);
    });
    box.addEventListener('change', e => {
      if (e.target.name !== 'posting') return;
      current = POSTINGS.find(p => p.id === e.target.value);
      render();
    });
  }

  function buildEvidence() {
    const box = $('#evidence');
    const groups = [['riley', 'Riley Example, sample profile'], ['extra', 'Fictional extras you can add']];
    groups.forEach(([g, title]) => {
      const wrap = document.createElement('div');
      wrap.className = 'egroup';
      const h = document.createElement('h4'); h.textContent = title; wrap.appendChild(h);
      const list = document.createElement('div'); list.className = 'elist';
      EVIDENCE.filter(e => e.group === g).forEach(e => {
        const lab = document.createElement('label'); lab.className = 'ev';
        lab.innerHTML = '<input type="checkbox"><span class="ev-in"><span class="sw" aria-hidden="true"></span><span class="ev-t"></span><span class="ev-n"></span></span>';
        const inp = $('input', lab); inp.value = e.id; inp.checked = have.has(e.id);
        $('.ev-t', lab).textContent = e.text;
        list.appendChild(lab);
      });
      wrap.appendChild(list); box.appendChild(wrap);
    });
    box.addEventListener('change', e => {
      if (e.target.type !== 'checkbox') return;
      e.target.checked ? have.add(e.target.value) : have.delete(e.target.value);
      render();
    });
  }

  function syncChecks() {
    $$('#evidence input').forEach(i => { i.checked = have.has(i.value); });
  }

  function updateCounts() {
    $$('#evidence .ev').forEach(lab => {
      const id = $('input', lab).value;
      const n = current.reqs.filter(r => r.ev[id]).length;
      const el = $('.ev-n', lab);
      el.textContent = n ? `${n} req` : 'no match';
      el.dataset.n = n;
    });
  }

  function setGate(id, ok, val) {
    const li = $('#' + id); li.dataset.ok = ok; $('.gate-v', li).textContent = val;
  }

  const VERDICT = {
    apply: r => ['Apply', `Fit ${r.score.toFixed(1)} clears 4.0 and every hard requirement has evidence. Plainhand would prepare the packet. You review it, take over the browser and submit it yourself.`],
    low: r => ['Investigate or skip', `Fit ${r.score.toFixed(1)} is below 4.0, and Plainhand discourages applying below 4.0/5. Check the gaps below. If you have evidence you haven't added, add it. If you don't, skip this one.`],
    blocked: r => ['Blocked on a hard requirement', `Nothing you have covers "${r.missingHard[0].t}"${r.missingHard.length > 1 ? ' and ' + (r.missingHard.length - 1) + ' more' : ''}, which the posting lists as a hard requirement. The score stays blank until every hard requirement has evidence.`],
    closed: () => ['Posting closed', 'Plainhand checks that a posting is still live before it scores anything. This one has been taken down, so there is nothing to apply to. Save a different link.']
  };

  function render() {
    const r = evaluate(current, have, live);
    const dim = r.state === 'blocked' || r.state === 'closed';
    const shown = dim ? null : r.score;
    mainDial.set(shown);
    setDigits($('#digits'), shown);
    $('#postingTag').textContent = `${current.n} · ${current.title}`;
    $('#mainDial').setAttribute('aria-label', shown == null ? 'Dial parked, no score' : `Dial reading ${shown.toFixed(1)} out of 5`);

    // gates
    if (!live) setGate('gate1', 'no', 'closed'); else setGate('gate1', 'yes', 'live');
    const hardTotal = r.rows.filter(x => x.hard).length;
    if (!live) setGate('gate2', 'skip', 'not checked');
    else if (r.missingHard.length) setGate('gate2', 'no', `${hardTotal - r.missingHard.length} of ${hardTotal}`);
    else setGate('gate2', 'yes', `${hardTotal} of ${hardTotal}`);
    if (dim) setGate('gate3', 'skip', 'not scored');
    else setGate('gate3', r.score >= 4 ? 'yes' : 'no', `${r.score.toFixed(1)} ${r.score >= 4 ? '≥' : '<'} 4.0`);

    // verdict
    const [lab, txt] = VERDICT[r.state](r);
    const v = $('#verdict'); v.dataset.state = r.state;
    $('#verdictLabel').textContent = lab; $('#verdictText').textContent = txt;
    $('#readPanel').dataset.state = r.state;
    const mb = $('#minibar'); mb.dataset.state = r.state;
    $('#miniScore').textContent = shown == null ? '-.-' : shown.toFixed(1);
    $('#miniText').textContent = lab;

    // coverage bar
    const cov = $('#coverage'); cov.textContent = '';
    r.rows.forEach(x => {
      const s = document.createElement('span');
      s.className = 'seg-c'; s.style.flexGrow = x.w; s.dataset.st = x.st; s.dataset.hard = x.hard ? 'true' : 'false';
      const i = document.createElement('i'); i.style.width = (x.cover * 100) + '%';
      s.appendChild(i); cov.appendChild(s);
    });

    // requirement rows
    const ul = $('#reqs'); ul.textContent = '';
    r.rows.forEach(x => {
      const li = document.createElement('li'); li.className = 'req'; li.dataset.st = x.st;
      const ic = document.createElement('span'); ic.className = 'req-ic'; ic.setAttribute('aria-hidden', 'true');
      const t = document.createElement('div');
      const name = document.createElement('span'); name.className = 'req-t'; name.textContent = x.t; t.appendChild(name);
      if (x.hard) { const h = document.createElement('span'); h.className = 'hard'; h.textContent = 'HARD'; t.appendChild(h); }
      const w = document.createElement('span'); w.className = 'req-w';
      w.textContent = `weight ${x.w} · ${x.st === 'full' ? 'covered' : x.st === 'half' ? 'covered in part' : 'gap'}`;
      t.appendChild(w);
      const ev = document.createElement('div'); ev.className = 'req-ev';
      if (x.hits.length) {
        const l = document.createElement('ul');
        x.hits.sort((a, b) => (a.s === 'full' ? 0 : 1) - (b.s === 'full' ? 0 : 1)).forEach(h => {
          const i = document.createElement('li'); if (h.s === 'half') i.className = 'part';
          i.textContent = EV[h.id].short + (h.s === 'half' ? ' (in part)' : ''); l.appendChild(i);
        });
        ev.appendChild(l);
      } else {
        ev.textContent = 'No evidence selected.';
      }
      if (x.st !== 'full') {
        const fix = Object.entries(x.ev).filter(([id]) => !have.has(id)).map(([id]) => EV[id].short);
        if (fix.length) { const hn = document.createElement('span'); hn.className = 'hint'; hn.textContent = 'Would be covered by: ' + fix.join('; '); ev.appendChild(hn); }
        else { const hn = document.createElement('span'); hn.className = 'hint'; hn.textContent = 'Everything that matches is already selected.'; ev.appendChild(hn); }
      }
      li.append(ic, t, ev); ul.appendChild(li);
    });

    // gaps
    const g = $('#gaps'); g.textContent = '';
    const gapRows = r.rows.filter(x => x.st === 'gap'), partRows = r.rows.filter(x => x.st === 'half');
    const h4 = document.createElement('h4'); h4.textContent = 'Gaps'; g.appendChild(h4);
    if (!gapRows.length && !partRows.length) {
      const p = document.createElement('p'); p.textContent = 'No gaps. Every requirement has direct evidence.'; g.appendChild(p);
    } else {
      const l = document.createElement('ul');
      gapRows.forEach(x => { const i = document.createElement('li'); i.textContent = `${x.t}${x.hard ? ' (hard requirement)' : ''}: no evidence.`; l.appendChild(i); });
      partRows.forEach(x => { const i = document.createElement('li'); i.textContent = `${x.t}: partly covered. Direct evidence would raise the score.`; l.appendChild(i); });
      g.appendChild(l);
    }
    updateCounts();
  }

  buildPostings(); buildEvidence(); render();
  $('#selRiley').addEventListener('click', () => { have.clear(); RILEY.forEach(i => have.add(i)); syncChecks(); render(); });
  $('#selExtras').addEventListener('click', () => { EXTRAS.forEach(i => have.add(i)); syncChecks(); render(); });
  $('#selNone').addEventListener('click', () => { have.clear(); syncChecks(); render(); });
  $$('input[name="live"]').forEach(i => i.addEventListener('change', () => { live = i.value === 'live' && i.checked; if (i.checked) render(); }));

  /* ---------- claim grader ---------- */
  const CLAIMS = [
    { line: 'Wrote an impeller-wear test procedure.', ev: 'Wrote an impeller-wear test procedure the lab still uses and ran 40 bench tests on it.', g: 1, sug: 'Wrote an impeller-wear test procedure the lab still uses, and ran 40 bench tests on it.' },
    { line: 'Redesigned the rear upright, cutting its weight 18% at the same load rating.', ev: 'Formula SAE suspension lead 2024–2026. Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating.', g: 2, sug: null },
    { line: 'Cut bad batches by half with a clearance check.', ev: 'Added a clearance check every 10 hours that caught two bad batches.', g: 3, sug: 'Added a clearance check every 10 hours that caught two bad batches.' },
    { line: 'Managed a team of 12 engineers on the suspension subsystem.', ev: 'Formula SAE suspension lead 2024–2026. Your sources give no team size.', g: 4, sug: 'Suspension lead on the Formula SAE team, 2024–2026.' }
  ];
  const GNAME = ['', 'Undersold', 'Balanced', 'Stretched', 'Unsupported'];
  const GNOTE = [
    '',
    'You can say more. Your evidence supports a stronger line than the one you wrote.',
    'The line matches your evidence. Nothing to change.',
    'Stronger than your evidence, for example "led" where the source says "helped", or a rounded or invented number.',
    'Nothing in your sources backs this line. Unsupported claims can never be kept.'
  ];
  let claim = null;
  function buildClaims() {
    const box = $('#claimList');
    CLAIMS.forEach((c, i) => {
      const lab = document.createElement('label'); lab.className = 'claim';
      lab.innerHTML = '<input type="radio" name="claim"><span class="claim-in"><small></small><span></span></span>';
      $('input', lab).value = i;
      $('small', lab).textContent = `Resume line ${i + 1}`;
      $('.claim-in > span', lab).textContent = c.line;
      box.appendChild(lab);
    });
    box.addEventListener('change', e => { if (e.target.name === 'claim') pick(Number(e.target.value)); });
    $('#claimList input').checked = true;
    pick(0);
  }
  function pick(i) {
    claim = CLAIMS[i];
    $('#gClaim').textContent = claim.line;
    $('#gEvidence').textContent = claim.ev;
    $('#gGrade').textContent = GNAME[claim.g];
    $('#gSuggest').textContent = claim.sug || 'No change needed.';
    $('#zoneNote').textContent = GNOTE[claim.g];
    $('#gradeScale').dataset.g = claim.g;
    $('#gradeMarker').style.left = (claim.g * 25 - 12.5) + '%';
    $('#gUse').disabled = !claim.sug;
    $('#gResult').textContent = '';
  }
  buildClaims();
  $('#gUse').addEventListener('click', () => { $('#gResult').textContent = `Using: "${claim.sug}"`; });
  $('#gKeep').addEventListener('click', () => {
    $('#gResult').textContent = claim.g === 4
      ? 'Not kept. An unsupported claim can never be kept; add evidence or drop the line.'
      : 'Kept your wording. Plainhand notes where you draw the line.';
  });

  /* ---------- form filter ---------- */
  $$('input[name="ffilter"]').forEach(i => i.addEventListener('change', () => {
    $$('.ftable tbody tr').forEach(tr => { tr.hidden = !(i.value === 'all' || tr.dataset.s === i.value); });
  }));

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
