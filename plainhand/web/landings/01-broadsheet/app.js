// The evidence desk: a small, client-side version of Plainhand's rule-based claim
// signals (ownership verbs, skill levels, numbers, dropped results, stock phrases).
(() => {
  'use strict';
  const $ = id => document.getElementById(id);

  const dateline = $('dateline');
  if (dateline) {
    try { dateline.textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); } catch { /* keep default */ }
  }

  const SOURCES = {
    pumps: {
      quote: 'I wrote the impeller-wear test procedure and ran 40 bench tests on it. The lab still uses it.',
      cite: 'Riley, talking about the Example Pumps internship',
      suggested: 'Wrote an impeller-wear test procedure the lab still uses; ran 40 bench tests on it',
      start: 'Led the lab’s impeller testing program, running 50+ bench tests',
      presets: ['Helped with impeller testing', 'Wrote an impeller-wear test procedure and ran about 40 bench tests', 'Managed a team of 6 test technicians'],
    },
    fsae: {
      quote: 'I redesigned the rear upright in SolidWorks. It came out 18% lighter at the same load rating.',
      cite: 'Riley, on the Formula SAE suspension work',
      suggested: 'Redesigned the rear upright in SolidWorks, cutting its weight 18% at the same load rating',
      start: 'Spearheaded a suspension redesign that cut weight by 20%',
      presets: ['Redesigned the rear upright in SolidWorks', 'Expert in SolidWorks and ANSYS', 'Redesigned the rear upright, cutting its weight 18%'],
    },
    check: {
      quote: 'I suggested adding a clearance check every 10 hours, and we set it up. It caught two bad batches.',
      cite: 'Riley, on quality work during the internship',
      suggested: 'Added a clearance check every 10 hours that caught two bad batches',
      start: 'Helped with quality checks on the line',
      presets: ['Added a clearance check every 10 hours that caught 2 bad batches', 'Owned quality for the whole production line', 'Results-driven team player with a passion for quality'],
    },
  };

  const VERB_TIERS = [
    ['assisted', 'helped', 'supported', 'contributed', 'participated', 'shadowed', 'observed', 'learned', 'suggested'],
    ['built', 'wrote', 'designed', 'redesigned', 'developed', 'ran', 'running', 'tested', 'created', 'implemented', 'analyzed', 'coordinated', 'organized', 'presented', 'fixed', 'machined', 'added', 'set'],
    ['led', 'owned', 'managed', 'directed', 'headed', 'spearheaded', 'drove', 'oversaw', 'architected', 'founded', 'supervised'],
  ];
  const LEVEL_TIERS = [
    ['learning', 'familiar', 'exposure', 'basic', 'introductory', 'beginner', 'coursework'],
    ['comfortable', 'proficient', 'experienced', 'skilled'],
    ['expert', 'advanced', 'mastery', 'extensive', 'authority'],
  ];
  const GENERIC = ['results-driven', 'results-oriented', 'proven track record', 'passionate about', 'a passion for', 'team player', 'detail-oriented', 'self-starter', 'synergy', 'dynamic', 'spearheaded', 'leveraged', 'hard-working', 'best-in-class', 'cutting-edge', 'wealth of experience'];
  const STOP = new Set('the a an and or of to in on for with at by from that this it its was were is are as be i we my our on into over than then them they their about'.split(' '));
  const SEVERITY = { undersold: -1, balanced: 0, stretched: 1, unsupported: 2 };
  const LABEL = { undersold: 'Undersold', balanced: 'Balanced', stretched: 'Stretched', unsupported: 'Unsupported' };
  const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

  const words = text => (String(text).toLowerCase().replace(/’/g, '\'').match(/[a-z][a-z'-]*/g) || []);
  const tierOf = (text, tiers) => {
    const set = new Set(words(text));
    let tier = -1, word = '';
    tiers.forEach((list, i) => { const hit = list.find(w => set.has(w)); if (hit) { tier = i; word = hit; } });
    return { tier, word };
  };
  const numbers = text => {
    const out = [];
    for (const m of String(text).matchAll(/(about|around|roughly|nearly|approximately|~)?\s*\$?(\d[\d,]*(?:\.\d+)?)(%|\+)?/gi)) {
      const value = Number(m[2].replace(/,/g, ''));
      if (/^(19|20)\d\d$/.test(m[2])) continue;
      out.push({ raw: m[0].trim(), value, hedged: Boolean(m[1]), plus: m[3] === '+' });
    }
    for (const w of words(text)) if (WORD_NUM[w]) out.push({ raw: w, value: WORD_NUM[w], hedged: false, plus: false });
    return out;
  };
  const contentWords = text => new Set(words(text).filter(w => w.length > 3 && !STOP.has(w)).map(w => w.replace(/(ing|ed|s)$/, '')));

  function rate(claim, sourceText) {
    const signals = [];
    const text = claim.trim();
    if (!text) return { rating: 'unsupported', signals: [{ rating: 'unsupported', text: 'There is no claim to check yet.' }] };

    const evNums = numbers(sourceText);
    const evValues = evNums.map(n => n.value);
    const clNums = numbers(text);
    for (const n of clNums) {
      if (evValues.includes(n.value) && !n.plus) continue;
      const near = evValues.find(v => Math.abs(v - n.value) / Math.max(v, 1) <= 0.3);
      if (near !== undefined && n.hedged) signals.push({ rating: 'stretched', text: `“${n.raw}” says it rounds the source's ${near}. Use the exact number if you have it.` });
      else if (near !== undefined) signals.push({ rating: 'stretched', text: `“${n.raw}” rounds the source's ${near} without saying so.` });
      else signals.push({ rating: 'unsupported', text: `“${n.raw}” is not in any source.` });
    }

    const vc = tierOf(text, VERB_TIERS), ve = tierOf(sourceText, VERB_TIERS);
    if (vc.tier > ve.tier && ve.tier >= 0) signals.push({ rating: 'stretched', text: `“${vc.word}” claims more ownership than the source, which says “${ve.word}”.` });
    else if (vc.tier >= 0 && ve.tier > vc.tier) signals.push({ rating: 'undersold', text: `“${vc.word}” says less than the source. You ${ve.word} it.` });

    const lc = tierOf(text, LEVEL_TIERS);
    if (lc.tier >= 1) signals.push({ rating: lc.tier === 2 ? 'unsupported' : 'stretched', text: `“${lc.word}” is a skill level. Nothing in this source rates your skill.` });

    if (evNums.length && !clNums.length) signals.push({ rating: 'undersold', text: `The source gives ${evNums.map(n => n.raw).join(' and ')}. The claim leaves the result out.` });

    const overlap = [...contentWords(text)].filter(w => contentWords(sourceText).has(w));
    if (!overlap.length && !signals.some(s => s.rating === 'unsupported')) signals.push({ rating: 'unsupported', text: 'Nothing in this source mentions what the claim describes.' });

    const lower = text.toLowerCase();
    const generic = GENERIC.filter(p => lower.includes(p));
    if (generic.length) signals.push({ rating: 'generic', text: `Generic phrasing: ${generic.map(g => `“${g}”`).join(', ')}. Hiring managers read this as boilerplate.` });

    const ranked = signals.filter(s => s.rating !== 'generic');
    let rating = 'balanced';
    if (ranked.length) {
      const worst = ranked.reduce((a, b) => (SEVERITY[b.rating] > SEVERITY[a.rating] ? b : a));
      rating = SEVERITY[worst.rating] > 0 ? worst.rating : (ranked.some(s => s.rating === 'undersold') ? 'undersold' : 'balanced');
    }
    if (rating === 'balanced' && !signals.length) signals.push({ rating: 'balanced', text: 'Same strength as the source. Rewording and emphasis are fine.' });
    return { rating, signals };
  }

  // State
  let current = 'pumps';
  let lastRating = 'balanced';
  const decisions = [];

  const claim = $('claim'), stamp = $('stamp'), stampText = $('stamp-text'), signalList = $('signals');
  const suggest = $('suggest'), suggestText = $('suggest-text'), useBtn = $('use-suggested'), keepBtn = $('keep-mine'), note = $('decide-note');

  function render() {
    const src = SOURCES[current];
    const { rating, signals } = rate(claim.value, src.quote);
    if (rating !== lastRating) {
      stamp.classList.remove('thump'); void stamp.offsetWidth; stamp.classList.add('thump');
      lastRating = rating;
    }
    stamp.dataset.rating = rating;
    stampText.textContent = LABEL[rating];
    signalList.replaceChildren(...signals.map(s => { const li = document.createElement('li'); li.dataset.rating = s.rating; li.textContent = s.text; return li; }));
    const same = claim.value.trim() === src.suggested;
    suggest.hidden = same || rating === 'balanced';
    suggestText.textContent = src.suggested;
    useBtn.disabled = same || rating === 'balanced';
    keepBtn.disabled = rating === 'unsupported' || rating === 'balanced';
    if (rating === 'unsupported') note.textContent = 'Unsupported claims can’t be kept. Use the suggested wording or edit the claim.';
    else if (rating === 'balanced') note.textContent = 'Nothing to decide. This line can go in as it is.';
    else note.textContent = '';
  }

  function selectSource(key, focus) {
    current = key;
    document.querySelectorAll('.source-tabs .tab').forEach(t => {
      const on = t.dataset.source === key;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on) { $('source-panel').setAttribute('aria-labelledby', t.id); if (focus) t.focus(); }
    });
    const src = SOURCES[key];
    $('source-text').textContent = `“${src.quote}”`;
    $('source-cite').textContent = src.cite;
    claim.value = src.start;
    const presets = $('presets');
    presets.replaceChildren(...src.presets.map(p => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = p;
      b.addEventListener('click', () => { claim.value = p; render(); });
      return b;
    }));
    render();
  }

  function tabKeys(container, selector, activate) {
    container.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const tabs = [...container.querySelectorAll(selector)];
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      activate(tabs[next], true);
    });
  }

  document.querySelectorAll('.source-tabs .tab').forEach(t => t.addEventListener('click', () => selectSource(t.dataset.source)));
  tabKeys(document.querySelector('.source-tabs'), '.tab', (t, f) => selectSource(t.dataset.source, f));
  claim.addEventListener('input', render);

  function record(kind) {
    const { rating } = rate(claim.value, SOURCES[current].quote);
    decisions.push({ kind, rating, text: claim.value.trim() });
    const ledger = $('ledger');
    ledger.replaceChildren(...decisions.map(d => {
      const li = document.createElement('li');
      const tag = document.createElement('span');
      tag.className = 'tag ' + (d.kind === 'kept' ? 'tag-kept' : 'tag-took');
      tag.textContent = d.kind === 'kept' ? `Kept (${LABEL[d.rating].toLowerCase()})` : `Took suggestion (was ${LABEL[d.rating].toLowerCase()})`;
      li.append(tag, document.createTextNode(`“${d.text}”`));
      return li;
    }));
    const kept = decisions.filter(d => d.kind === 'kept');
    const keptStretch = kept.filter(d => d.rating === 'stretched').length;
    const keptUnder = kept.filter(d => d.rating === 'undersold').length;
    const took = decisions.length - kept.length;
    const parts = [];
    if (took) parts.push(`you took ${took} suggestion${took > 1 ? 's' : ''}`);
    if (keptStretch) parts.push(`kept ${keptStretch} stretch${keptStretch > 1 ? 'es' : ''}`);
    if (keptUnder) parts.push(`kept ${keptUnder} modest line${keptUnder > 1 ? 's' : ''}`);
    $('line-summary').textContent = `So far ${parts.join(', ')}. Plainhand marks the stretches you chose to keep so it doesn't argue with you about them again.`;
  }

  useBtn.addEventListener('click', () => {
    record('took');
    claim.value = SOURCES[current].suggested;
    render();
    note.textContent = 'Suggested wording used. The line now matches the source.';
  });
  keepBtn.addEventListener('click', () => {
    record('kept');
    keepBtn.disabled = true; useBtn.disabled = true;
    note.textContent = 'Kept as you wrote it. Your choice is on the ledger below.';
  });

  selectSource('pumps');

  // Install command
  const CMDS = {
    unix: 'curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh',
    win: 'irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex',
  };
  const cmdText = $('cmd-text'), status = $('copy-status');
  function selectOs(t, focus) {
    document.querySelectorAll('.os-tabs .tab').forEach(x => {
      const on = x === t;
      x.setAttribute('aria-selected', String(on)); x.tabIndex = on ? 0 : -1;
    });
    $('cmd-box').setAttribute('aria-labelledby', t.id);
    cmdText.textContent = CMDS[t.dataset.os];
    status.textContent = '';
    if (focus) t.focus();
  }
  document.querySelectorAll('.os-tabs .tab').forEach(t => t.addEventListener('click', () => selectOs(t)));
  tabKeys(document.querySelector('.os-tabs'), '.tab', selectOs);

  function selectText(el) {
    const range = document.createRange(); range.selectNodeContents(el);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
  }
  $('copy').addEventListener('click', async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(cmdText.textContent);
      status.textContent = 'Copied. Paste it into a terminal.';
    } catch {
      selectText(cmdText);
      status.textContent = 'Selected. Press Ctrl+C (or ⌘C) to copy.';
    }
  });
})();
