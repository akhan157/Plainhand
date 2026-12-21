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

  /* ---------- the marked-up letter ---------- */
  const NOTES = {
    g1: {
      kind: 'Generic phrase',
      why: '"Results-driven" is on the stock-phrase list. It says nothing the paragraphs below do not show with real results, so cut it.',
      from: 'results-driven', to: '(cut)'
    },
    g3: {
      kind: 'Generic phrase',
      why: '"Passionate about" is a stock phrase. The plain fact is that you are applying for this role.',
      from: 'am passionate about', to: 'am applying for'
    },
    g2: {
      kind: 'Generic phrase',
      why: '"Leveraged my skills to write" is stock wording around a simple fact. Your source says you wrote the procedure.',
      from: 'leveraged my skills to write', to: 'wrote'
    },
    contrast: {
      kind: 'A "not just X but Y" contrast',
      why: 'This contrast argues against a claim nobody made, and "a foundation the whole lab builds on" is bigger than the evidence. Your source says the lab still uses the procedure.',
      from: 'that is not just a document but a foundation the whole lab builds on', to: 'that the lab still uses'
    },
    num: {
      kind: 'A number that does not match',
      why: 'The draft says 62 bench tests. Your sources say 40.',
      from: '62', to: '40', locked: true
    },
    dash: {
      kind: 'An em dash',
      why: 'The dash is doing the job of a comma. The sentence reads the same with the comma and no pause for effect.',
      from: 'hours —', to: 'hours,'
    },
    triad: {
      kind: 'A forced triad',
      why: 'Care, rigor and curiosity arrive as three because three sounds finished. No source backs any of them with a fact, and the two bad batches already show the care.',
      from: ', showing my care, rigor, and curiosity', to: '(cut)'
    },
    big: {
      kind: 'An inflated claim',
      why: '"Single-handedly revolutionized" is stronger than your evidence. Your source says you redesigned the rear upright and cut its weight 18% at the same load rating. It does not say alone, and it does not say revolutionary.',
      from: 'single-handedly revolutionized', to: 'redesigned'
    }
  };
  const ORDER = ['g1', 'g3', 'g2', 'contrast', 'num', 'dash', 'triad', 'big'];
  const TOTAL = ORDER.length;

  const state = {};   // id -> marked | fixing | fixed | kept
  const marks = {};
  const notes = {};
  const timers = new Set();
  let busy = false;
  let openId = null;

  const sheet = $('sheet');
  const msg = $('msg');
  const nFixed = $('n-fixed');
  const nKept = $('n-kept');
  const nOpen = $('n-open');
  const passBtn = $('pass');

  function say(text) { msg.textContent = text; }
  function later(fn, ms) {
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    timers.add(t);
  }

  /* build notes into the margins */
  ORDER.forEach((id) => {
    const mark = sheet.querySelector('.mark[data-id="' + id + '"]');
    marks[id] = mark;
    state[id] = 'marked';
    const margin = mark.closest('.row').querySelector('.margin');
    const data = NOTES[id];
    const li = document.createElement('li');
    li.className = 'note';
    li.dataset.id = id;
    li.dataset.state = 'marked';

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'note-head';
    head.setAttribute('aria-expanded', 'false');
    head.setAttribute('aria-controls', 'body-' + id);
    const n = document.createElement('span'); n.className = 'n'; n.textContent = mark.dataset.n;
    const kind = document.createElement('span'); kind.className = 'kind'; kind.textContent = data.kind;
    const st = document.createElement('span'); st.className = 'st'; st.textContent = '';
    head.append(n, kind, st);

    const body = document.createElement('div');
    body.className = 'note-body';
    body.id = 'body-' + id;
    body.hidden = true;
    body.setAttribute('role', 'group');
    body.setAttribute('aria-label', 'Note ' + mark.dataset.n + ': ' + data.kind);

    li.append(head, body);
    margin.appendChild(li);
    notes[id] = { li, head, body, st };
    // the mark button's controls point at the note body
    mark.setAttribute('aria-controls', 'body-' + id);
    mark.setAttribute('aria-label', 'Note ' + mark.dataset.n + ': ' + data.kind + '. ' + mark.querySelector('.orig').textContent);

    head.addEventListener('click', () => toggle(id));
    const activate = () => {
      if (sheet.dataset.view !== 'marked') return;
      open(id, true);
    };
    mark.addEventListener('click', activate);
    mark.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });

  function renderBody(id) {
    const data = NOTES[id];
    const body = notes[id].body;
    body.textContent = '';
    const s = state[id];

    const why = document.createElement('p');
    why.className = 'why';
    why.textContent = data.why;
    body.appendChild(why);

    const swap = document.createElement('p');
    swap.className = 'swap';
    const from = document.createElement('span'); from.className = 'from'; from.textContent = data.from.trim();
    const arrow = document.createTextNode(' → ');
    const to = document.createElement('span'); to.className = 'to'; to.textContent = data.to;
    swap.append(from, arrow, to);
    body.appendChild(swap);

    const acts = document.createElement('div');
    acts.className = 'acts';
    if (data.locked) {
      const lock = document.createElement('p');
      lock.className = 'nokeep';
      lock.textContent = s === 'fixed'
        ? 'Back to 40, the figure in your evidence.'
        : 'This one cannot be kept. Nothing in your sources backs 62, so it goes back to 40.';
      if (s !== 'fixed' && s !== 'fixing') {
        const a = document.createElement('button');
        a.type = 'button'; a.className = 'act act-use'; a.textContent = 'Use 40';
        a.addEventListener('click', () => fix(id));
        acts.appendChild(a);
      }
      body.appendChild(acts);
      body.appendChild(lock);
      return;
    }
    if (s === 'marked' || s === 'kept') {
      const a = document.createElement('button');
      a.type = 'button'; a.className = 'act act-use'; a.textContent = 'Use suggested wording';
      a.addEventListener('click', () => fix(id));
      acts.appendChild(a);
    }
    if (s === 'marked') {
      const k = document.createElement('button');
      k.type = 'button'; k.className = 'act act-keep'; k.textContent = 'Keep mine';
      k.addEventListener('click', () => keep(id));
      acts.appendChild(k);
    }
    if (s === 'fixed') {
      const k = document.createElement('button');
      k.type = 'button'; k.className = 'act act-keep'; k.textContent = 'Undo, keep mine';
      k.addEventListener('click', () => keep(id));
      acts.appendChild(k);
    }
    body.appendChild(acts);
  }

  function open(id, focus) {
    if (openId && openId !== id) close(openId);
    openId = id;
    renderBody(id);
    const n = notes[id];
    n.body.hidden = false;
    n.head.setAttribute('aria-expanded', 'true');
    n.li.classList.add('is-open');
    marks[id].classList.add('is-active');
    marks[id].setAttribute('aria-expanded', 'true');
    n.li.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    if (focus) {
      const first = n.body.querySelector('button');
      if (first) first.focus({ preventScroll: true });
    }
  }
  function close(id) {
    const n = notes[id];
    n.body.hidden = true;
    n.head.setAttribute('aria-expanded', 'false');
    n.li.classList.remove('is-open');
    marks[id].classList.remove('is-active');
    marks[id].setAttribute('aria-expanded', 'false');
    if (openId === id) openId = null;
  }
  function toggle(id) { if (openId === id) close(id); else open(id, false); }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openId) {
      const id = openId;
      close(id);
      if (sheet.dataset.view === 'marked') marks[id].focus();
    }
  });

  /* state changes */
  const STATUS_TEXT = { marked: '', fixing: 'fixing', fixed: 'fixed', kept: 'kept' };
  function setState(id, s) {
    state[id] = s;
    marks[id].dataset.state = s;
    notes[id].li.dataset.state = s;
    notes[id].st.textContent = STATUS_TEXT[s];
    if (openId === id) renderBody(id);
    refresh();
  }

  function fix(id, done) {
    if (state[id] === 'fixed' || state[id] === 'fixing') return;
    const wasOpen = openId === id;
    setState(id, 'fixing');
    const finish = () => {
      setState(id, 'fixed');
      if (done) done();
    };
    if (reduceMotion) finish(); else later(finish, 520);
    if (!done) {
      if (NOTES[id].locked) say('The number went back to 40, the figure in your sources.');
      else say('Fix ' + marks[id].dataset.n + ' applied: ' + NOTES[id].kind.toLowerCase() + '.');
    }
    if (wasOpen) {
      const n = notes[id];
      // keep focus on something sensible after the buttons re-render
      later(() => { const b = n.body.querySelector('button'); if (b && openId === id) b.focus({ preventScroll: true }); else if (openId === id) n.head.focus({ preventScroll: true }); }, reduceMotion ? 0 : 560);
    }
  }

  function keep(id) {
    if (NOTES[id].locked) return;
    if (state[id] === 'fixing') return;
    setState(id, 'kept');
    say('Kept your original for note ' + marks[id].dataset.n + '. It stays underlined with a dotted line so you can change your mind.');
    if (openId === id) { const b = notes[id].body.querySelector('button'); if (b) b.focus({ preventScroll: true }); }
  }

  /* counters + numbers */
  function refresh() {
    const vals = ORDER.map((id) => state[id]);
    const fixed = vals.filter((v) => v === 'fixed' || v === 'fixing').length;
    const kept = vals.filter((v) => v === 'kept').length;
    nFixed.textContent = String(fixed);
    nKept.textContent = String(kept);
    nOpen.textContent = String(vals.filter((v) => v === 'marked').length);
    const remaining = vals.filter((v) => v === 'marked').length + (state.num === 'kept' ? 1 : 0);
    passBtn.disabled = busy || remaining === 0;
    renderNums();
  }

  const numsEl = $('nums');
  function renderNums() {
    numsEl.textContent = '';
    const bad = state.num !== 'fixed';
    const items = [
      { t: '10 hours', bad: false },
      { t: (bad ? '62' : '40') + ' bench tests' + (bad ? ': sources say 40' : ''), bad },
      { t: 'two bad batches', bad: false },
      { t: '18% lighter', bad: false }
    ];
    items.forEach((i) => {
      const li = document.createElement('li');
      if (i.bad) li.className = 'bad';
      li.textContent = i.t;
      numsEl.appendChild(li);
    });
  }

  /* humanizer pass */
  passBtn.addEventListener('click', () => {
    if (busy) return;
    const todo = ORDER.filter((id) => state[id] === 'marked' || (state[id] === 'kept' && NOTES[id].locked));
    if (!todo.length) return;
    busy = true;
    passBtn.disabled = true;
    say('Humanizer pass running. Wording is changing, facts are not.');
    let i = 0;
    const next = () => {
      if (i >= todo.length) {
        busy = false;
        refresh();
        say('Humanizer pass done: ' + todo.length + (todo.length === 1 ? ' fix' : ' fixes') + ' applied. Every figure now matches your sources. Switch to Original to compare.');
        return;
      }
      const id = todo[i++];
      marks[id].scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
      fix(id, () => later(next, reduceMotion ? 0 : 160));
    };
    next();
  });

  /* views */
  document.querySelectorAll('.view-btn').forEach((b) => b.addEventListener('click', () => {
    sheet.dataset.view = b.dataset.view;
    document.querySelectorAll('.view-btn').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (b.dataset.view !== 'marked' && openId) close(openId);
    const v = b.dataset.view;
    if (v === 'before') say('Showing your original paragraph, with every phrase as first drafted.');
    else if (v === 'after') say('Showing the letter with the fixes you have accepted. Anything undecided stays as written.');
    else say('Back to the marked-up draft.');
  }));

  /* start over */
  $('again').addEventListener('click', () => {
    timers.forEach(clearTimeout);
    timers.clear();
    busy = false;
    if (openId) close(openId);
    ORDER.forEach((id) => { state[id] = 'marked'; marks[id].dataset.state = 'marked'; notes[id].li.dataset.state = 'marked'; notes[id].st.textContent = ''; });
    sheet.dataset.view = 'marked';
    document.querySelectorAll('.view-btn').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.view === 'marked')));
    refresh();
    say('Nothing changed yet. The humanizer pass applies every fix you have not decided on.');
  });

  refresh();
})();
