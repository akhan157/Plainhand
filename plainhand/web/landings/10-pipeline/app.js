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
     Constants and sample data. Every company, role and candidate
     detail is fictional.
  ------------------------------------------------------------------ */
  const KEY = 'plainhand-pipeline-board-v1';
  const FOLLOWUP_DAYS = 7;
  const COLS = [
    { id: 'saved', name: 'Saved' },
    { id: 'evaluated', name: 'Evaluated' },
    { id: 'packet', name: 'Packet ready' },
    { id: 'approved', name: 'Approved' },
    { id: 'submitted', name: 'Submitted by you' },
    { id: 'followup', name: 'Follow-up' }
  ];
  const COL_IDS = COLS.map(c => c.id);
  const colName = id => (COLS.find(c => c.id === id) || {}).name || id;
  const colIndex = id => COL_IDS.indexOf(id);

  const SETS = {
    test: [
      { id: 't1', grade: 'stretched', mine: 'Cut rear upright weight by 20% at the same load rating.', suggested: 'Cut rear upright weight by 18% at the same load rating.', evidence: 'Riley said "18% lighter at the same load rating".' },
      { id: 't2', grade: 'undersold', mine: 'Ran a few bench tests.', suggested: 'Ran 40 bench tests on an impeller-wear test procedure.', evidence: 'Riley said "I ran 40 bench tests on the procedure I wrote".' },
      { id: 't3', grade: 'balanced', mine: 'Added a clearance check every 10 hours that caught two bad batches.', evidence: 'Matches what Riley said.' },
      { id: 't4', grade: 'generic', mine: 'Passionate about testing and a team player.', suggested: 'Wrote the impeller-wear test procedure the lab still uses.', evidence: 'Stock phrases. Riley wrote the procedure and the lab still uses it.' }
    ],
    design: [
      { id: 'd1', grade: 'unsupported', mine: 'Led the suspension team to a podium finish.', evidence: 'Nothing in Riley\'s sources mentions a podium finish.' },
      { id: 'd2', grade: 'stretched', mine: 'Redesigned the rear upright in SolidWorks, cutting its weight 20%.', suggested: 'Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating.', evidence: 'Riley said "18% lighter at the same load rating".' },
      { id: 'd3', grade: 'balanced', mine: 'Suspension lead, Formula SAE, 2024–2026.', evidence: 'Matches Riley\'s title and dates exactly.' },
      { id: 'd4', grade: 'undersold', mine: 'Used SolidWorks.', suggested: 'Skills: SolidWorks, ANSYS, MATLAB, machining, GD&T (coursework).', evidence: 'Riley\'s sources list these skills and mark GD&T as coursework.' }
    ]
  };
  const GRADE_LABEL = { stretched: 'Stretched', undersold: 'Undersold', balanced: 'Balanced', unsupported: 'Unsupported', generic: 'Generic' };

  const pad2 = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return iso(d); };
  const diffDays = (a, b) => Math.round((parseDay(a) - parseDay(b)) / 86400000);
  const fmt = s => parseDay(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const today = () => iso(new Date());

  function seed() {
    const t = today();
    const cards = [
      { id: 'c1', company: 'Harbor Valve Co.', role: 'Design Engineering Intern', fit: 3.8, score: null, col: 'saved', set: 'design' },
      { id: 'c2', company: 'Example Corp', role: 'Manufacturing Engineering Intern', fit: 4.4, score: null, col: 'saved', set: 'test' },
      { id: 'c3', company: 'Northwind Fluidics', role: 'Test Engineering Intern', fit: 4.3, score: 4.3, col: 'evaluated', set: 'test' },
      { id: 'c4', company: 'Tern Hydraulics', role: 'Mechanical Co-op', fit: 3.6, score: 3.6, col: 'evaluated', set: 'design' },
      { id: 'c5', company: 'Alder Robotics', role: 'Fixtures Engineer Intern', fit: 4.1, score: 4.1, col: 'evaluated', set: 'design' },
      { id: 'c6', company: 'Calder Pumps', role: 'Product Test Intern', fit: 4.5, score: 4.5, col: 'packet', set: 'test' },
      { id: 'c7', company: 'Kestrel Dynamics', role: 'Suspension Systems Intern', fit: 4.6, score: 4.6, col: 'approved', set: 'design', reviewed: true },
      { id: 'c8', company: 'Fathom Marine Systems', role: 'CAD Intern', fit: 4.2, score: 4.2, col: 'submitted', set: 'design', reviewed: true, submittedOn: addDays(t, -3) },
      { id: 'c9', company: 'Brightwater Flow Co.', role: 'Test Technician Intern', fit: 4.4, score: 4.4, col: 'followup', set: 'test', reviewed: true, submittedOn: addDays(t, -9), followupSent: false }
    ];
    return { cards, history: [] };
  }

  /* ------------------------------------------------------------------
     State and persistence
  ------------------------------------------------------------------ */
  let storageOk = true;
  function load() {
    try {
      const raw = window.localStorage.getItem(KEY);
      if (!raw) return seed();
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.cards) || !data.cards.every(c => c && typeof c.id === 'string' && COL_IDS.includes(c.col) && SETS[c.set])) return seed();
      if (!Array.isArray(data.history)) data.history = [];
      return data;
    } catch (e) {
      storageOk = false;
      return seed();
    }
  }
  function save() {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(state));
      storageOk = true;
    } catch (e) {
      storageOk = false;
    }
    el.saved.textContent = storageOk ? 'Your board is kept in this browser.' : 'This browser blocks storage, so the board resets when you reload.';
  }

  const state = load();
  const el = {
    cols: $$('.col'),
    status: $('#status'),
    saved: $('#saved-note'),
    history: $('#history'),
    queuePanel: $('#queue'),
    queueBody: $('#queue-body'),
    queueStart: $('#queue-start'),
    queueCount: $('#queue-count'),
    reset: $('#reset'),
    columns: $('#columns')
  };
  const cardById = id => state.cards.find(c => c.id === id);
  let queue = null;

  function log(who, text) {
    state.history.unshift({ who, text });
    state.history = state.history.slice(0, 40);
  }
  function setStatus(msg, kind) {
    el.status.textContent = msg;
    el.status.className = 'status' + (kind ? ' is-' + kind : '');
  }

  /* ------------------------------------------------------------------
     Rendering
  ------------------------------------------------------------------ */
  function dueOf(card) { return card.submittedOn ? addDays(card.submittedOn, FOLLOWUP_DAYS) : null; }
  function dueText(card) {
    const due = dueOf(card);
    if (!due) return '';
    const d = diffDays(due, today());
    if (d < 0) return `Due ${fmt(due)} (${-d} day${d === -1 ? '' : 's'} overdue)`;
    if (d === 0) return `Due today, ${fmt(due)}`;
    return `Due ${fmt(due)} (in ${d} day${d === 1 ? '' : 's'})`;
  }
  function draftText(card) {
    return `Hello, I submitted my application for the ${card.role} role at ${card.company} on ${fmt(card.submittedOn)}. At Example Pumps I wrote the impeller-wear test procedure the lab still uses, and I would be glad to talk about how that applies to your team.`;
  }

  function mainAction(card) {
    switch (card.col) {
      case 'saved': return { label: 'Evaluate' };
      case 'evaluated': return { label: 'Prepare packet' };
      case 'packet': return { label: 'Review packet' };
      case 'approved': return { label: 'I submitted this application' };
      case 'submitted': return { label: 'Draft follow-up' };
      case 'followup': return card.followupSent ? { label: 'Sent', disabled: true } : { label: 'Mark sent' };
    }
  }

  function buildCard(card) {
    const li = h('li');
    const art = h('article', 'card');
    art.dataset.id = card.id;
    art.dataset.col = card.col;
    art.tabIndex = 0;
    const scoreText = card.score == null ? 'not scored yet' : `fit ${card.score.toFixed(1)} out of 5`;
    art.setAttribute('aria-label', `${card.company}, ${card.role}, ${scoreText}, in ${colName(card.col)}`);

    art.appendChild(h('span', 'grip'));
    const top = h('div', 'card-top');
    top.appendChild(h('span', 'co', card.company));
    const sc = h('span', 'score' + (card.score == null ? ' none' : card.score < 4 ? ' is-low' : ''));
    if (card.score == null) sc.textContent = 'Not scored';
    else { sc.textContent = card.score.toFixed(1); sc.appendChild(h('small', '', '/5')); }
    top.appendChild(sc);
    art.appendChild(top);
    art.appendChild(h('p', 'role', card.role));

    const tags = h('div', 'tags');
    if (card.score != null && card.score < 4 && colIndex(card.col) <= 2) tags.appendChild(h('span', 'tag t-warn', 'Below 4.0'));
    if (card.col === 'approved') tags.appendChild(h('span', 'tag t-ok', 'Claims reviewed'));
    if (card.submittedOn) tags.appendChild(h('span', 'tag', 'Submitted ' + fmt(card.submittedOn)));
    if (card.col === 'submitted') tags.appendChild(h('span', 'tag', 'Follow-up ' + dueText(card).replace(/^Due /, 'due ')));
    if (card.col === 'followup') {
      if (card.followupSent) tags.appendChild(h('span', 'tag t-ok', 'Sent'));
      else {
        const overdue = diffDays(dueOf(card), today()) < 0;
        tags.appendChild(h('span', 'tag' + (overdue ? ' t-due' : ''), dueText(card)));
      }
    }
    if (tags.childNodes.length) art.appendChild(tags);

    if (card.col === 'followup') {
      const d = h('details', 'fu');
      d.open = !card.followupSent;
      d.appendChild(h('summary', '', 'Drafted follow-up'));
      d.appendChild(h('p', '', draftText(card)));
      d.appendChild(h('p', 'fu-sign', 'Riley Example'));
      d.appendChild(h('p', '', card.followupSent ? 'You sent this and marked it sent.' : 'Plainhand wrote the draft. You send it yourself, then press Mark sent.'));
      art.appendChild(d);
    }

    const actions = h('div', 'card-actions');
    const m = mainAction(card);
    const act = h('button', 'act', m.label);
    act.type = 'button';
    act.dataset.act = 'main';
    if (m.disabled) act.disabled = true;
    actions.appendChild(act);
    const mv = h('div', 'mv');
    const i = colIndex(card.col);
    const left = h('button', 'mvb', '←');
    left.type = 'button';
    left.dataset.act = 'left';
    const prev = i > 0 ? COLS[i - 1] : null;
    const next = i < COLS.length - 1 ? COLS[i + 1] : null;
    left.setAttribute('aria-label', prev ? `Move ${card.company} back to ${prev.name}` : 'Cannot move back');
    left.disabled = !prev || card.col === 'submitted';
    const right = h('button', 'mvb', '→');
    right.type = 'button';
    right.dataset.act = 'right';
    right.setAttribute('aria-label', next ? `Move ${card.company} on to ${next.name}` : 'Cannot move on');
    right.disabled = !next;
    mv.appendChild(left);
    mv.appendChild(right);
    actions.appendChild(mv);
    art.appendChild(actions);
    li.appendChild(art);
    return li;
  }

  function render() {
    el.cols.forEach(col => {
      const id = col.dataset.col;
      const list = $('[data-cards]', col);
      list.textContent = '';
      const cards = state.cards.filter(c => c.col === id);
      cards.forEach(c => list.appendChild(buildCard(c)));
      if (!cards.length) {
        const li = h('li');
        li.appendChild(h('p', 'empty', 'Nothing here.'));
        list.appendChild(li);
      }
      $('[data-count]', col).textContent = String(cards.length);
    });
    el.history.textContent = '';
    state.history.slice(0, 14).forEach(entry => {
      const li = h('li');
      li.appendChild(h('span', '', entry.who + ': '));
      li.appendChild(document.createTextNode(entry.text));
      el.history.appendChild(li);
    });
    if (!state.history.length) el.history.appendChild(h('li', '', 'Nothing yet.'));
    el.queueCount.textContent = String(state.cards.filter(c => c.col === 'packet').length);
    renderQueue();
  }

  function focusCard(id) {
    const c = $(`.card[data-id="${id}"]`);
    if (c) c.focus({ preventScroll: false });
  }
  function shake(id) {
    const c = $(`.card[data-id="${id}"]`);
    if (!c) return;
    c.classList.remove('shake');
    void c.offsetWidth;
    c.classList.add('shake');
  }

  /* ------------------------------------------------------------------
     Dialogs
  ------------------------------------------------------------------ */
  const dlgConfirm = $('#dlg-confirm');
  function confirmDialog({ title, body, ok, cancel }) {
    return new Promise(resolve => {
      let result = false;
      $('#confirm-h').textContent = title;
      $('#confirm-body').textContent = body;
      $('#confirm-ok').textContent = ok;
      $('#confirm-cancel').textContent = cancel;
      $('#confirm-ok').onclick = () => { result = true; dlgConfirm.close(); };
      $('#confirm-cancel').onclick = () => { result = false; dlgConfirm.close(); };
      dlgConfirm.onclose = () => { if (dlgConfirm.open) return; resolve(result); };
      dlgConfirm.showModal();
    });
  }

  const dlgReview = $('#dlg-review');
  function reviewDialog(card) {
    return new Promise(resolve => {
      const claims = SETS[card.set];
      const choices = Object.assign({}, card.review || {});
      let approved = false;
      $('#review-h').textContent = `Review packet: ${card.company}`;
      const wrap = $('#review-claims');
      wrap.textContent = '';
      const okBtn = $('#review-ok');

      function updateCount() {
        const n = claims.filter(c => choices[c.id]).length;
        $('#review-count').textContent = `${n} of ${claims.length} claims settled`;
        okBtn.disabled = n < claims.length;
      }

      claims.forEach(claim => {
        const box = h('div', 'claim');
        const top = h('div', 'claim-top');
        top.appendChild(h('span', 'pill p-' + claim.grade, GRADE_LABEL[claim.grade]));
        box.appendChild(top);
        const line = h('p', 'claim-line', claim.mine);
        box.appendChild(line);
        box.appendChild(h('p', 'claim-evidence', claim.evidence));
        const btns = h('div', 'claim-choices');
        const result = h('p', 'claim-result');
        result.setAttribute('role', 'status');
        const defs = [];
        if (claim.grade === 'balanced') defs.push(['keep', 'Looks right']);
        else if (claim.grade === 'unsupported') { defs.push(['remove', 'Remove this line']); defs.push(['blocked', 'Keep mine']); }
        else { defs.push(['suggested', 'Use suggested wording']); defs.push(['mine', 'Keep mine']); }
        const els = {};
        defs.forEach(([key, label]) => {
          const b = h('button', 'btn btn-quiet', label);
          b.type = 'button';
          b.setAttribute('aria-pressed', 'false');
          els[key] = b;
          b.addEventListener('click', () => {
            if (key === 'blocked') {
              result.textContent = 'An unsupported claim can never be kept. Remove it, or add a source that backs it.';
              return;
            }
            choices[claim.id] = key;
            paint();
            updateCount();
          });
          btns.appendChild(b);
        });
        function paint() {
          const c = choices[claim.id];
          Object.entries(els).forEach(([k, b]) => b.setAttribute('aria-pressed', String(k === c)));
          box.classList.toggle('is-done', Boolean(c));
          if (c === 'suggested') { line.textContent = claim.suggested; result.textContent = 'Using the suggested wording.'; }
          else if (c === 'mine') { line.textContent = claim.mine; result.textContent = 'Keeping yours, as written.'; }
          else if (c === 'keep') { result.textContent = 'Kept as written.'; }
          else if (c === 'remove') { line.textContent = claim.mine; result.textContent = 'Removed from the packet.'; }
        }
        box.appendChild(btns);
        box.appendChild(result);
        paint();
        wrap.appendChild(box);
      });
      updateCount();

      okBtn.onclick = () => { approved = true; dlgReview.close(); };
      $('#review-cancel').onclick = () => { dlgReview.close(); };
      dlgReview.onclose = () => {
        if (dlgReview.open) return;
        card.review = choices;
        resolve(approved);
      };
      dlgReview.showModal();
    });
  }

  const dlgSubmit = $('#dlg-submit');
  function submitDialog(card) {
    return new Promise(resolve => {
      let result = null;
      const check = $('#submit-check');
      const date = $('#submit-date');
      const ok = $('#submit-ok');
      check.checked = false;
      ok.disabled = true;
      date.max = today();
      date.value = today();
      $('#submit-body').textContent = `${card.role} at ${card.company}. Plainhand filled the form and stopped. If you checked the page and pressed submit yourself, confirm it here.`;
      check.onchange = () => { ok.disabled = !check.checked || !date.value; };
      date.oninput = () => { ok.disabled = !check.checked || !date.value; };
      ok.onclick = () => { if (!check.checked || !date.value) return; result = date.value > today() ? today() : date.value; dlgSubmit.close(); };
      $('#submit-cancel').onclick = () => { dlgSubmit.close(); };
      dlgSubmit.onclose = () => { if (dlgSubmit.open) return; resolve(result); };
      dlgSubmit.showModal();
    });
  }

  /* ------------------------------------------------------------------
     Move logic. Returns true when the card moved.
  ------------------------------------------------------------------ */
  function block(card, msg) {
    setStatus(msg, 'blocked');
    shake(card.id);
    return false;
  }

  function commit(card, to, note) {
    const from = card.col;
    card.col = to;
    log('You', `moved ${card.company} from ${colName(from)} to ${colName(to)}.` + (note ? ' ' + note : ''));
    save();
    render();
    focusCard(card.id);
  }

  async function requestMove(id, to, via) {
    const card = cardById(id);
    if (!card || card.col === to) return false;
    const from = card.col;
    const late = c => c === 'submitted' || c === 'followup';

    if (late(from) && !late(to)) {
      return block(card, `${card.company} is already submitted, so it cannot move back. You submitted it yourself.`);
    }

    if (to === 'submitted') {
      if (from === 'followup') { commit(card, 'submitted'); setStatus(`${card.company} is back in Submitted by you.`, 'ok'); return true; }
      if (from !== 'approved') return block(card, `${card.company} is in ${colName(from)}. Submitted by you only takes cards from Approved, and only after you confirm you submitted it. Plainhand never moves a card there on its own.`);
      const date = await submitDialog(card);
      if (!date) { setStatus('Nothing moved. The card stays in Approved until you confirm you submitted it.'); focusCard(card.id); return false; }
      card.submittedOn = date;
      card.followupSent = false;
      commit(card, 'submitted', `You confirmed "I submitted this application" for ${fmt(date)}.`);
      setStatus(`${card.company} moved to Submitted by you. A follow-up draft is due ${fmt(addDays(date, FOLLOWUP_DAYS))}.`, 'ok');
      return true;
    }

    if (to === 'followup') {
      if (from !== 'submitted') return block(card, `Follow-ups are drafted for applications you submitted. ${card.company} is in ${colName(from)}.`);
      commit(card, 'followup', 'Plainhand drafted a follow-up.');
      setStatus(`Follow-up drafted for ${card.company}. It is due ${fmt(dueOf(card))}. You send it, then press Mark sent.`, 'ok');
      return true;
    }

    if (to === 'approved') {
      if (from !== 'packet') return block(card, `Nothing reaches Approved without Review packet. ${card.company} needs a packet first, then you review its claims.`);
      const approved = await reviewDialog(card);
      if (!approved) { save(); render(); setStatus('Review closed. The card stays in Packet ready until every claim is settled and you approve.'); focusCard(card.id); return false; }
      card.reviewed = true;
      commit(card, 'approved', 'You approved every graded claim.');
      setStatus(`${card.company} is approved. It is still yours to submit.`, 'ok');
      return true;
    }

    if (to === 'packet') {
      if (from === 'saved') return block(card, `${card.company} has no fit score yet. Evaluate it first, then prepare a packet.`);
      if (from === 'evaluated' && card.score < 4) {
        const go = await confirmDialog({
          title: 'Fit is below 4.0',
          body: `${card.company} scored ${card.score.toFixed(1)} out of 5. Plainhand discourages applying below 4.0. Prepare a packet anyway?`,
          ok: 'Prepare anyway',
          cancel: 'Keep in Evaluated'
        });
        if (!go) { setStatus(`${card.company} stays in Evaluated.`); focusCard(card.id); return false; }
        commit(card, 'packet', `You chose to continue at ${card.score.toFixed(1)}.`);
        setStatus(`Packet ready for ${card.company}, with a below-4.0 warning kept on the card.`, 'ok');
        return true;
      }
      if (from === 'approved') card.reviewed = false;
      commit(card, 'packet');
      setStatus(from === 'approved' ? `${card.company} is back in Packet ready. Review it again before approving.` : `Packet drafted for ${card.company}. Review it before it can be approved.`, 'ok');
      return true;
    }

    if (to === 'evaluated') {
      if (from === 'saved') {
        card.score = card.fit;
        commit(card, 'evaluated', `Plainhand checked the posting is live and scored it ${card.fit.toFixed(1)} out of 5.`);
        setStatus(`Posting checked and scored: ${card.company} is ${card.fit.toFixed(1)} out of 5.` + (card.fit < 4 ? ' That is below 4.0.' : ''), 'ok');
        return true;
      }
      card.reviewed = false;
      commit(card, 'evaluated');
      setStatus(`${card.company} is back in Evaluated.`, 'ok');
      return true;
    }

    // to === 'saved'
    card.reviewed = false;
    commit(card, 'saved');
    setStatus(`${card.company} is back in Saved.`, 'ok');
    return true;
  }

  async function runAction(id, act) {
    const card = cardById(id);
    if (!card) return;
    const i = colIndex(card.col);
    if (act === 'left') return requestMove(id, COL_IDS[i - 1], 'button');
    if (act === 'right') return requestMove(id, COL_IDS[i + 1], 'button');
    switch (card.col) {
      case 'saved': return requestMove(id, 'evaluated', 'button');
      case 'evaluated': return requestMove(id, 'packet', 'button');
      case 'packet': return requestMove(id, 'approved', 'button');
      case 'approved': return requestMove(id, 'submitted', 'button');
      case 'submitted': return requestMove(id, 'followup', 'button');
      case 'followup':
        if (card.followupSent) return;
        card.followupSent = true;
        log('You', `sent the follow-up to ${card.company} and marked it sent.`);
        save(); render(); focusCard(id);
        setStatus(`Marked sent. You sent the follow-up to ${card.company} yourself.`, 'ok');
    }
  }

  /* ------------------------------------------------------------------
     Click, keyboard, drag
  ------------------------------------------------------------------ */
  el.columns.addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.card');
    if (card) runAction(card.dataset.id, btn.dataset.act);
  });

  el.columns.addEventListener('keydown', e => {
    if (!e.target.classList || !e.target.classList.contains('card')) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const card = cardById(e.target.dataset.id);
    if (!card) return;
    const i = colIndex(card.col);
    if (e.key === 'ArrowRight' && i < COLS.length - 1) { e.preventDefault(); requestMove(card.id, COL_IDS[i + 1], 'key'); }
    else if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); requestMove(card.id, COL_IDS[i - 1], 'key'); }
  });

  let drag = null;
  let scrollTimer = null;

  function endDrag() {
    if (!drag) return;
    if (drag.ghost) drag.ghost.remove();
    drag.el.classList.remove('is-dragging');
    el.cols.forEach(c => c.classList.remove('is-over'));
    clearInterval(scrollTimer);
    try { drag.el.releasePointerCapture(drag.pid); } catch (e) { /* already released */ }
    drag = null;
  }

  el.columns.addEventListener('pointerdown', e => {
    const cardEl = e.target.closest('.card');
    if (!cardEl || e.button !== 0) return;
    if (e.target.closest('button, summary, .fu p')) return;
    if (e.pointerType !== 'mouse' && !e.target.closest('.grip')) return;
    drag = { id: cardEl.dataset.id, el: cardEl, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, started: false, pid: e.pointerId, ghost: null, ox: 0, oy: 0 };
    try { cardEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });

  function colAt(x, y) {
    const t = document.elementFromPoint(x, y);
    return t ? t.closest('.col') : null;
  }

  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.pid) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
      drag.started = true;
      const r = drag.el.getBoundingClientRect();
      drag.ox = drag.sx - r.left;
      drag.oy = drag.sy - r.top;
      const ghost = drag.el.cloneNode(true);
      ghost.removeAttribute('tabindex');
      ghost.classList.add('drag-ghost');
      ghost.style.width = r.width + 'px';
      document.body.appendChild(ghost);
      drag.ghost = ghost;
      drag.el.classList.add('is-dragging');
      scrollTimer = setInterval(() => {
        if (!drag) return;
        if (drag.y < 70) window.scrollBy(0, -16);
        else if (drag.y > window.innerHeight - 70) window.scrollBy(0, 16);
      }, 16);
    }
    drag.ghost.style.left = (e.clientX - drag.ox) + 'px';
    drag.ghost.style.top = (e.clientY - drag.oy) + 'px';
    const over = colAt(e.clientX, e.clientY);
    el.cols.forEach(c => c.classList.toggle('is-over', c === over));
  });

  document.addEventListener('pointerup', e => {
    if (!drag || e.pointerId !== drag.pid) return;
    const wasDrag = drag.started;
    const id = drag.id;
    const target = wasDrag ? colAt(e.clientX, e.clientY) : null;
    endDrag();
    if (target) requestMove(id, target.dataset.col, 'drag');
    else if (wasDrag) setStatus('Dropped outside the columns. Nothing moved.');
  });
  document.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.pid) endDrag(); });

  /* ------------------------------------------------------------------
     Queue mode
  ------------------------------------------------------------------ */
  function renderQueue() {
    if (!queue) { el.queuePanel.hidden = true; return; }
    el.queuePanel.hidden = false;
    const body = el.queueBody;
    body.textContent = '';
    const total = queue.ids.length;
    while (queue.index < total) {
      const c = cardById(queue.ids[queue.index]);
      if (c && c.col === 'packet') break;
      queue.index++;
    }
    if (queue.index >= total) {
      body.appendChild(h('p', 'q-step', 'Queue finished'));
      const t = h('p', 'q-title', `${queue.approved} approved, ${queue.skipped} skipped`);
      t.id = 'queue-h';
      body.appendChild(t);
      body.appendChild(h('p', 'q-meta', queue.approved ? 'Approved cards are not submitted. Open each one, check the page in the browser, submit it yourself and confirm.' : 'Skipped cards stay in Packet ready.'));
      const actions = h('div', 'q-actions');
      const close = h('button', 'btn btn-ink', 'Close queue');
      close.type = 'button';
      close.dataset.q = 'close';
      actions.appendChild(close);
      body.appendChild(actions);
      return;
    }
    const card = cardById(queue.ids[queue.index]);
    body.appendChild(h('p', 'q-step', `Packet ${queue.index + 1} of ${total}`));
    const title = h('p', 'q-title', `${card.company}: ${card.role}`);
    title.id = 'queue-h';
    body.appendChild(title);
    body.appendChild(h('p', 'q-meta', `Fit ${card.score.toFixed(1)} out of 5. Plainhand asks per application, and it never submits.`));
    const grades = h('div', 'q-grades');
    SETS[card.set].forEach(cl => grades.appendChild(h('span', 'pill p-' + cl.grade, GRADE_LABEL[cl.grade])));
    body.appendChild(grades);
    const actions = h('div', 'q-actions');
    [['review', 'Review packet', 'btn btn-ink'], ['skip', 'Skip', 'btn btn-quiet'], ['stop', 'Stop queue', 'btn btn-quiet']].forEach(([k, label, cls]) => {
      const b = h('button', cls, label);
      b.type = 'button';
      b.dataset.q = k;
      actions.appendChild(b);
    });
    body.appendChild(actions);
  }

  el.queueStart.addEventListener('click', () => {
    const ids = state.cards.filter(c => c.col === 'packet').map(c => c.id);
    if (!ids.length) {
      queue = null;
      render();
      setStatus('No cards in Packet ready. Prepare a packet for an evaluated card first.', 'blocked');
      return;
    }
    queue = { ids, index: 0, approved: 0, skipped: 0 };
    render();
    setStatus(`Queue started with ${ids.length} packet${ids.length === 1 ? '' : 's'}. It asks about each one.`, 'ok');
    const first = $('[data-q="review"]', el.queueBody);
    if (first) first.focus();
  });

  el.queueBody.addEventListener('click', async e => {
    const btn = e.target.closest('button[data-q]');
    if (!btn || !queue) return;
    const k = btn.dataset.q;
    if (k === 'close' || k === 'stop') { queue = null; render(); setStatus('Queue closed.'); el.queueStart.focus(); return; }
    if (k === 'skip') { queue.skipped++; queue.index++; render(); const n = $('[data-q="review"]', el.queueBody) || $('[data-q="close"]', el.queueBody); if (n) n.focus(); return; }
    if (k === 'review') {
      const id = queue.ids[queue.index];
      const moved = await requestMove(id, 'approved', 'queue');
      if (!queue) return;
      if (moved) { queue.approved++; queue.index++; }
      render();
      const n = $('[data-q="review"]', el.queueBody) || $('[data-q="close"]', el.queueBody);
      if (n) n.focus();
    }
  });

  el.reset.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Reset the board?', body: 'This restores the sample cards and clears the history. Nothing leaves your browser either way.', ok: 'Reset board', cancel: 'Keep my board' });
    if (!ok) return;
    const fresh = seed();
    state.cards = fresh.cards;
    state.history = [];
    queue = null;
    save();
    render();
    setStatus('Board reset to the sample cards.', 'ok');
  });

  save();
  render();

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
