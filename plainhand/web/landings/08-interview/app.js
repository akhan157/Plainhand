(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ------------------------------------------------------------------
     Interview data. Suggested answers belong to Riley Example (fictional).
  ------------------------------------------------------------------ */
  const QUESTIONS = [
    {
      q: 'Tell me about one project you worked on. What was it, in a sentence?',
      answers: [
        'I wrote a test procedure for impeller wear during an internship at Example Pumps.',
        'I led the suspension team on our Formula SAE car.',
        'I redesigned the rear upright on our Formula SAE car.'
      ]
    },
    {
      q: 'What did you personally do on it? Say it the way you would tell a friend.',
      answers: [
        'I ran 40 bench tests on the procedure I wrote.',
        'I redesigned the rear upright in SolidWorks.',
        'I added a clearance check every 10 hours.'
      ]
    },
    {
      q: 'What changed because of your work? A number helps if you have one.',
      answers: [
        'The upright came out 18% lighter at the same load rating.',
        'The clearance check caught two bad batches.',
        'The lab still uses the procedure.'
      ]
    },
    {
      q: 'Which tools did you use?',
      answers: [
        'SolidWorks and ANSYS for the design and the analysis.',
        'MATLAB for the test data.',
        'Machining on the mill, and MATLAB for the numbers.'
      ]
    },
    {
      q: 'Who else was involved, and which part was yours?',
      answers: [
        'I was the suspension lead, so the design decisions were mine to make and defend.',
        'A senior technician showed me the rig. The test plan was mine.',
        'I helped a teammate with the brake duct, but that was his project.'
      ]
    },
    {
      q: 'Is there anything about this work that a resume would leave out?',
      answers: [
        'I taught two new members how to run the rig.',
        'Our first set of results looked wrong, and I traced it to a worn fixture.',
        'I kept the logbook up to date, which is why the lab trusted the data.'
      ]
    }
  ];

  const VERB_GROUPS = [
    { label: 'Running tests and measuring', verbs: ['ran', 'tested', 'test', 'measured', 'measure', 'benchmarked'] },
    { label: 'Designing and building', verbs: ['designed', 'redesigned', 'design', 'built', 'build', 'made', 'drew', 'modelled', 'modeled', 'machined', 'prototyped'] },
    { label: 'Writing things others can use', verbs: ['wrote', 'write', 'documented', 'drafted', 'published'] },
    { label: 'Leading people', verbs: ['led', 'lead', 'managed', 'organised', 'organized', 'coordinated', 'owned'] },
    { label: 'Helping a team', verbs: ['helped', 'assisted', 'supported', 'joined', 'contributed'] },
    { label: 'Improving something measurable', verbs: ['added', 'improved', 'cut', 'reduced', 'lowered', 'increased', 'shortened', 'sped', 'saved', 'streamlined'] },
    { label: 'Catching and fixing problems', verbs: ['caught', 'found', 'fixed', 'spotted', 'debugged', 'diagnosed', 'traced'] },
    { label: 'Teaching and learning', verbs: ['taught', 'trained', 'explained', 'learned', 'mentored', 'showed'] }
  ];

  const KNOWN_TOOLS = ['solidworks', 'ansys', 'matlab', 'python', 'excel', 'cad', 'fusion', 'autocad', 'catia', 'git', 'sql', 'react', 'node', 'java', 'javascript', 'typescript', 'gd&t', 'lathe', 'mill', 'cnc', 'labview', 'simulink', 'jira', 'figma', 'tableau', 'docker', 'linux', 'c++', 'rust', 'go', 'r'];
  const NOT_TOOLS = new Set(['the', 'and', 'but', 'for', 'was', 'not', 'you', 'our', 'out', 'all', 'one', 'usa', 'ok', 'sae']);
  const STOP_AFTER_NUMBER = new Set(['that', 'and', 'the', 'at', 'in', 'of', 'on', 'to', 'a', 'an', 'with', 'for', 'but', 'so', 'which', 'by', 'it', 'is', 'was', 'i', 'we', 'when', 'because', 'from', 'as']);
  const NUMBER_WORDS = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'twelve', 'twenty', 'fifty', 'hundred']);
  const HEDGES = ['just', 'a bit', 'kind of', 'sort of', 'a little'];

  /* ------------------------------------------------------------------
     State
  ------------------------------------------------------------------ */
  const state = { qi: 0, statements: [], stage: 'asking' };

  const el = {
    convo: $('#convo'),
    log: $('#log'),
    stage: $('#stage'),
    qCount: $('#q-count'),
    qText: $('#q-text'),
    chips: $('#chips'),
    form: $('#answer-form'),
    answer: $('#answer'),
    hint: $('#hint'),
    summary: $('#summary'),
    sumHead: $('#sum-h'),
    sumBody: $('#sum-body'),
    approve: $('#approve'),
    keep: $('#keep'),
    sumNote: $('#sum-note'),
    stack: $('#statements'),
    stackEmpty: $('#stack-empty'),
    steps: $$('#steps li'),
    writing: $('#writing'),
    writingForm: $('#writing-form'),
    writingText: $('#writing-text'),
    writingHint: $('#writing-hint')
  };

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'btn btn-ghost';
  reset.textContent = 'Start over';
  reset.hidden = true;
  $('.sum-actions').appendChild(reset);

  /* ------------------------------------------------------------------
     Analysis: simple, deterministic, built only from the user's words
  ------------------------------------------------------------------ */
  function allText() {
    return state.statements.map(s => s.text).join('\n');
  }

  function sentencesOf(text) {
    return text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  }

  function clip(s, max = 120) {
    return s.length > max ? s.slice(0, max - 1).trimEnd() + '...' : s;
  }

  function findStrengths() {
    const groups = new Map();
    for (const st of state.statements) {
      for (const sentence of sentencesOf(st.text)) {
        const words = sentence.toLowerCase().match(/[a-z']+/g) || [];
        for (const group of VERB_GROUPS) {
          for (const w of words) {
            if (group.verbs.includes(w)) {
              if (!groups.has(group.label)) groups.set(group.label, { label: group.label, verbs: [], quote: sentence, count: 0 });
              const g = groups.get(group.label);
              g.count++;
              if (!g.verbs.includes(w)) g.verbs.push(w);
            }
          }
        }
      }
    }
    return Array.from(groups.values()).sort((a, b) => b.count - a.count).slice(0, 4);
  }

  function findNumbers() {
    const out = [];
    for (const st of state.statements) {
      for (const sentence of sentencesOf(st.text)) {
        const tokens = sentence.split(/\s+/);
        for (let i = 0; i < tokens.length; i++) {
          const raw = tokens[i].replace(/^[("']+|[,;:.!?)"']+$/g, '');
          const lower = raw.toLowerCase();
          const isDigit = /^\d[\d,.]*%?$/.test(raw);
          const isWord = NUMBER_WORDS.has(lower) && (tokens[i + 1] || '').toLowerCase() !== 'of';
          if (!isDigit && !isWord) continue;
          const parts = [raw];
          if (!raw.endsWith('%')) {
            for (let j = i + 1; j < tokens.length && parts.length < 3; j++) {
              const nxt = tokens[j].replace(/[,;:.!?)"']+$/g, '');
              if (!/^[A-Za-z-]+$/.test(nxt) || STOP_AFTER_NUMBER.has(nxt.toLowerCase())) break;
              parts.push(nxt);
              if (/[,;:.!?]$/.test(tokens[j])) break;
            }
          }
          const text = parts.join(' ');
          if (!out.some(o => o.toLowerCase() === text.toLowerCase())) out.push(text);
        }
      }
    }
    return out.slice(0, 6);
  }

  function findTools() {
    const text = allText();
    const found = [];
    const seen = new Set();
    const add = word => {
      const k = word.toLowerCase();
      if (seen.has(k) || NOT_TOOLS.has(k)) return;
      seen.add(k);
      found.push(word);
    };
    const tokens = text.match(/[A-Za-z][A-Za-z+&]*/g) || [];
    for (const t of tokens) {
      const k = t.toLowerCase();
      if (KNOWN_TOOLS.includes(k) && k.length > 1) add(t);
      else if (/^[A-Z][a-z]+[A-Z][A-Za-z]+$/.test(t) || /^[A-Z]{3,}$/.test(t)) add(t);
    }
    return found.slice(0, 6);
  }

  function describeVoice() {
    const text = allText();
    const lines = [];
    const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter(s => s.trim());
    const wordCount = (text.match(/\S+/g) || []).length;
    const avg = sentences.length ? Math.round(wordCount / sentences.length) : 0;
    if (avg <= 12) lines.push(`Short, direct sentences, about ${avg} words each.`);
    else if (avg <= 20) lines.push(`Medium-length sentences, about ${avg} words each.`);
    else lines.push(`Long, flowing sentences, about ${avg} words each.`);

    const saysI = /\bI\b/.test(text) || /\bmy\b/i.test(text);
    lines.push(saysI ? 'You write in the first person, so drafts will say "I" and "my".' : 'You rarely say "I", so drafts will keep that.');

    const contraction = text.match(/\b\w+'(?:t|s|re|ve|ll|d|m)\b/i);
    lines.push(contraction ? `You use contractions (like "${contraction[0]}"), so drafts will too.` : 'You write without contractions, so drafts will too.');

    const lowered = text.toLowerCase();
    const hedges = HEDGES.filter(h => new RegExp('\\b' + h + '\\b').test(lowered));
    if (hedges.length) lines.push(`You soften with ${hedges.map(h => `"${h}"`).join(' and ')}. Plainhand will point out where you could say more.`);

    if (/\b(helped|assisted)\b/.test(lowered)) lines.push('You wrote "helped", so Plainhand keeps that word and will not write "led" for you.');
    return lines;
  }

  /* ------------------------------------------------------------------
     Rendering
  ------------------------------------------------------------------ */
  function h(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function writingCount() {
    return state.statements.filter(s => s.kind === 'writing').length;
  }

  function renderSteps() {
    const n = state.statements.length;
    const hasWriting = writingCount() > 0;
    let current;
    const done = new Set();
    if (state.stage === 'approved') {
      [1, 2, 3, 4, 5].forEach(i => done.add(i));
      current = 0;
      if (!hasWriting) done.delete(3);
    } else if (state.stage === 'summary') {
      current = 4;
      done.add(1); done.add(2);
      if (hasWriting) done.add(3);
    } else if (n === 0) {
      current = 1;
    } else {
      current = 2;
      done.add(1);
      if (hasWriting) done.add(3);
    }
    el.steps.forEach(li => {
      const i = Number(li.dataset.step);
      li.classList.toggle('is-done', done.has(i));
      li.classList.toggle('is-current', i === current);
      if (i === current) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      let tag = li.querySelector('.sr');
      if (!tag) { tag = h('span', 'sr'); tag.style.cssText = ''; li.appendChild(tag); }
      tag.textContent = i === current ? ' (current step)' : done.has(i) ? ' (done)' : '';
      tag.hidden = false;
    });
  }

  function renderStack() {
    el.stack.textContent = '';
    el.stackEmpty.hidden = state.statements.length > 0;
    state.statements.forEach((s, i) => {
      const li = h('li', 'statement');
      const meta = h('div', 'meta');
      meta.appendChild(h('span', '', `Statement ${i + 1}`));
      meta.appendChild(h('span', '', s.kind === 'suggested' ? 'Suggested answer' : s.kind === 'writing' ? 'Something you wrote' : 'Typed by you'));
      const quote = h('blockquote', '', s.text);
      li.appendChild(meta);
      li.appendChild(quote);
      if (s.question) li.appendChild(h('p', 'about', 'In answer to: ' + s.question));
      el.stack.appendChild(li);
    });
  }

  function renderLog() {
    el.log.textContent = '';
    const last = state.statements.filter(s => s.kind !== 'writing').slice(-1)[0];
    if (!last) return;
    el.log.appendChild(h('p', 'bubble bubble-q', last.question));
    el.log.appendChild(h('p', 'bubble bubble-a', last.text));
  }

  function renderQuestion() {
    const q = QUESTIONS[state.qi];
    el.qCount.textContent = `Question ${state.qi + 1} of ${QUESTIONS.length}`;
    el.qText.textContent = q.q;
    el.qText.style.animation = 'none';
    void el.qText.offsetWidth;
    el.qText.style.animation = '';
    el.chips.textContent = '';
    q.answers.forEach(a => {
      const b = h('button', 'chip', a);
      b.type = 'button';
      b.addEventListener('click', () => submit(a, 'suggested', true));
      el.chips.appendChild(b);
    });
    el.answer.value = '';
    el.hint.textContent = '';
    el.hint.classList.remove('is-error');
  }

  function renderSummary() {
    const n = state.statements.length;
    el.sumBody.textContent = '';

    const strengths = findStrengths();
    const blockS = h('div', 'sum-block');
    blockS.appendChild(h('h4', '', 'Strengths'));
    const ulS = h('ul');
    if (strengths.length) {
      strengths.forEach(s => {
        const li = h('li');
        li.appendChild(h('span', 'strength', s.label));
        const quoted = s.verbs.map(v => `"${v}"`).join(', ');
        li.appendChild(h('span', 'quote', `. You used ${quoted}. You said: "${clip(s.quote)}"`));
        ulS.appendChild(li);
      });
    } else {
      ulS.appendChild(h('li', '', 'No action words yet. Say what you did, for example "I ran" or "I built", and this fills in.'));
    }
    blockS.appendChild(ulS);
    el.sumBody.appendChild(blockS);

    const nums = findNumbers();
    const blockN = h('div', 'sum-block');
    blockN.appendChild(h('h4', '', 'Numbers you gave'));
    if (nums.length) {
      const p = h('p');
      nums.forEach(x => p.appendChild(h('span', 'tag', x)));
      blockN.appendChild(p);
      blockN.appendChild(h('p', 'quote', 'Plainhand quotes these exactly. It will not round or restate them.'));
    } else {
      blockN.appendChild(h('p', '', 'None yet. If you have a number, it will be quoted exactly.'));
    }
    el.sumBody.appendChild(blockN);

    const tools = findTools();
    const blockT = h('div', 'sum-block');
    blockT.appendChild(h('h4', '', 'Tools you named'));
    if (tools.length) {
      const p = h('p');
      tools.forEach(x => p.appendChild(h('span', 'tag', x)));
      blockT.appendChild(p);
    } else {
      blockT.appendChild(h('p', '', 'None yet.'));
    }
    el.sumBody.appendChild(blockT);

    const blockV = h('div', 'sum-block');
    blockV.appendChild(h('h4', '', 'Your voice'));
    const ulV = h('ul');
    describeVoice().forEach(line => ulV.appendChild(h('li', '', line)));
    blockV.appendChild(ulV);
    el.sumBody.appendChild(blockV);

    $('#sum-intro').textContent = `Built from your ${n} statement${n === 1 ? '' : 's'}. Approve it only if it's right, or keep talking to add more.`;
    const noMore = state.qi >= QUESTIONS.length;
    el.keep.disabled = noMore;
    el.sumNote.textContent = noMore ? 'That was the last question. You can add something you wrote on the right, or approve what you have.' : '';
  }

  function showStage() {
    const isApproved = state.stage === 'approved';
    const showSummary = state.stage === 'summary' || isApproved;
    el.stage.hidden = showSummary;
    el.summary.hidden = !showSummary;
    el.convo.classList.toggle('is-approved', isApproved);
    el.approve.disabled = isApproved;
    el.keep.disabled = isApproved || state.qi >= QUESTIONS.length;
    reset.hidden = !isApproved;
    el.writing.querySelectorAll('textarea, button').forEach(c => { c.disabled = isApproved; });
    if (isApproved) el.writing.open = false;
  }

  function renderAll() {
    renderSteps();
    renderStack();
    renderLog();
    showStage();
  }

  /* ------------------------------------------------------------------
     Actions
  ------------------------------------------------------------------ */
  function addStatement(text, kind, question) {
    state.statements.push({ text, kind, question });
    if (state.stage === 'asking' && state.statements.length >= 3) {
      state.stage = 'summary';
      renderSummary();
    } else if (state.stage === 'summary') {
      renderSummary();
    }
  }

  function submit(text, kind, fromChip) {
    if (state.stage !== 'asking') return;
    const value = text;
    if (!value.trim()) {
      el.hint.textContent = 'Type something first, or pick a suggestion.';
      el.hint.classList.add('is-error');
      el.answer.focus();
      return;
    }
    const question = QUESTIONS[state.qi].q;
    state.qi = Math.min(state.qi + 1, QUESTIONS.length);
    addStatement(value, kind, question);
    if (state.stage === 'asking' && state.qi < QUESTIONS.length) renderQuestion();
    renderAll();
    if (state.stage === 'summary') el.sumHead.focus();
    else if (fromChip) el.qText.focus();
    else el.answer.focus();
  }

  el.form.addEventListener('submit', e => {
    e.preventDefault();
    submit(el.answer.value, 'typed', false);
  });
  el.answer.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      el.form.requestSubmit();
    }
  });
  el.answer.addEventListener('input', () => {
    el.hint.textContent = 'Press Enter to save. Shift+Enter starts a new line.';
    el.hint.classList.remove('is-error');
  });

  el.writingForm.addEventListener('submit', e => {
    e.preventDefault();
    const value = el.writingText.value;
    if (!value.trim()) {
      el.writingHint.textContent = 'Paste something first.';
      el.writingHint.classList.add('is-error');
      return;
    }
    el.writingText.value = '';
    el.writingHint.textContent = 'Saved, word for word.';
    el.writingHint.classList.remove('is-error');
    addStatement(value, 'writing', 'Something you wrote');
    renderAll();
  });

  el.approve.addEventListener('click', () => {
    state.stage = 'approved';
    el.sumNote.textContent = 'Approved and locked. Your statements stay as the evidence later claims are graded against.';
    renderAll();
    el.sumHead.focus();
  });

  el.keep.addEventListener('click', () => {
    if (state.qi >= QUESTIONS.length) return;
    state.stage = 'asking';
    renderQuestion();
    renderAll();
    el.qText.focus();
  });

  reset.addEventListener('click', () => {
    state.qi = 0;
    state.statements = [];
    state.stage = 'asking';
    el.sumNote.textContent = '';
    el.writingHint.textContent = '';
    renderQuestion();
    renderAll();
    el.qText.focus();
  });

  renderQuestion();
  renderAll();

  /* ------------------------------------------------------------------
     Worked example: choose per claim
  ------------------------------------------------------------------ */
  const claims = $$('.claim');
  const choices = new Map();
  const tally = $('#tally');

  function updateTally() {
    if (!choices.size) { tally.textContent = 'No choices yet.'; return; }
    const vals = Array.from(choices.values());
    const count = k => vals.filter(v => v === k).length;
    const parts = [];
    if (count('suggested')) parts.push(`${count('suggested')} with suggested wording`);
    if (count('mine')) parts.push(`${count('mine')} kept as yours`);
    if (count('remove')) parts.push(`${count('remove')} removed`);
    tally.textContent = `${choices.size} of ${claims.length} decided: ${parts.join(', ')}. Choices like these teach Plainhand where you draw the line.`;
  }

  claims.forEach((claim, idx) => {
    const line = $('[data-line]', claim);
    const result = $('[data-result]', claim);
    claim.addEventListener('click', e => {
      const btn = e.target.closest('button[data-choice]');
      if (!btn) return;
      const choice = btn.dataset.choice;
      const grade = claim.dataset.grade;
      line.classList.remove('is-struck');
      if (choice === 'suggested') {
        line.textContent = claim.dataset.suggested;
        result.textContent = 'Using the suggested wording.';
      } else if (choice === 'mine') {
        line.textContent = claim.dataset.mine;
        result.textContent = grade === 'balanced' ? 'Kept. It already matches the evidence.' : 'Kept yours, as written.';
      } else if (choice === 'remove') {
        line.textContent = claim.dataset.mine;
        line.classList.add('is-struck');
        result.textContent = 'Removed from the packet.';
      } else {
        result.textContent = 'An unsupported claim can never be kept. Remove it, or add a source that backs it.';
        return;
      }
      choices.set(idx, choice);
      claim.classList.add('is-decided');
      updateTally();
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
