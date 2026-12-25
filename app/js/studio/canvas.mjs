// The page itself. The frame holds exactly the HTML and CSS the PDF is made from; what is
// added here (sheets behind it, pencil marks beside it) never reaches a document.
import { html, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from '../../vendor/preact-htm.mjs';
import { GAP, paginate, PX } from './paginate.mjs';

const GUTTER = 128, EDGE = 28;
const CHROME = `
html{overflow:hidden}body{position:relative;padding:12px ${EDGE}px 40px ${GUTTER}px;width:max-content}
.page{background:transparent!important;z-index:1}
.ph-sheet{position:absolute;left:${GUTTER}px;background:#fff;box-shadow:0 1px 2px rgb(20 35 27/.14),0 8px 26px rgb(20 35 27/.13)}
.ph-sheet.over::before{content:attr(data-label);position:absolute;top:-20px;left:0;font:600 12px Inter,system-ui,sans-serif;color:var(--check)}
[contenteditable]{outline:0;border-radius:2px;cursor:text;transition:background .12s}
[contenteditable]:hover{background:rgb(36 83 166/.07)}[contenteditable]:focus,.ph-on{background:rgb(36 83 166/.11);box-shadow:0 0 0 3px rgb(36 83 166/.11)}
[contenteditable]:empty::before{content:'Type here';color:#8a968e}
.ph-check{background:rgb(178 58 30/.09);box-shadow:inset 0 -1.5px 0 rgb(178 58 30/.55)}
[data-contact]{cursor:pointer}[data-contact]:hover{background:rgb(36 83 166/.07)}
.ph-mark{position:absolute;left:0;width:${GUTTER - 12}px;height:20px;border:0;background:none;padding:0;display:flex;align-items:center;justify-content:flex-end;gap:5px;font:560 12px/1 Inter,system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.ph-mark:focus-visible{outline:2px solid currentColor;border-radius:4px}.ph-mark svg{flex:none}
.ph-verified{color:var(--verified);opacity:.75}.ph-you{color:var(--you)}.ph-check-mark{color:var(--check);font-weight:700}.ph-reworded{color:var(--reworded)}`;
const GLYPH = { verified: 'M3 8.500l3 3 6-7', you: 'M3 12l.8-3L10 2.800l2.200 2.200L6 11.200z', check: 'M5 5.500a2.500 2.500 0 1 1 3.500 2.300c-.7.300-1 .8-1 1.500M7.500 12v.01', reworded: 'M2.500 6c1.500-2 3-2 5 0s3.500 2 5 0M2.500 10c1.500-2 3-2 5 0s3.500 2 5 0' };
const keyOf = el => el.dataset.node || el.dataset.field;
const editable = '[data-node],[data-field]';
function serializeInline(el) {
  if (!el.dataset.node) return el.textContent;
  const walk = node => {
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const inner = [...node.childNodes].map(walk).join('');
    if (!inner.trim()) return inner;
    const tag = node.tagName;
    if (tag === 'STRONG' || tag === 'B') return inner.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1**$2**$3');
    if (tag === 'EM' || tag === 'I') return inner.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1*$2*$3');
    return inner;
  };
  return walk(el);
}

export function Canvas({ view, selected, locked, handle, onSelect, onText, onKey, onContact, onEstimate }) {
  const frame = useRef(), box = useRef(), dirty = useRef(new Map()), timer = useRef(), props = useRef({}), [size, setSize] = useState({ w: 900, h: 1100, scale: 1 });
  props.current = { onSelect, onText, onKey, onContact, onEstimate, view, locked, selected };
  const doc = () => frame.current?.contentDocument;
  const find = key => key && [...doc().querySelectorAll(editable)].find(el => keyOf(el) === key);
  const flush = () => { clearTimeout(timer.current); const list = [...dirty.current]; dirty.current.clear(); return Promise.all(list.map(([key, el]) => props.current.onText(key, el.dataset.node ? 'node' : 'field', serializeInline(el)))); };
  const applyFormat = cmd => {
    const d = doc(), el = d?.activeElement?.closest?.('[data-node]');
    if (!d || !el || props.current.locked) return;
    d.execCommand(cmd);
    dirty.current.set(keyOf(el), el);
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 300);
    requestAnimationFrame(layout);
  };
  useImperativeHandle(handle, () => ({ flush, format: applyFormat, focus(key, end = true) { const el = find(key); if (!el) return; el.focus(); if (end) { const s = doc().getSelection(); s.selectAllChildren(el); s.collapseToEnd(); } el.scrollIntoView({ block: 'nearest' }); }, reveal: key => (find(key) || doc().querySelector(`[data-entry="${CSS.escape(key)}"]`))?.scrollIntoView({ block: 'center', behavior: 'smooth' }), pending: () => dirty.current.size > 0 }));

  function layout() {
    const d = doc(), { view: v } = props.current; if (!d?.querySelector('.page')) return;
    d.querySelectorAll('.ph-sheet,.ph-mark').forEach(x => x.remove());
    const measured = paginate(d, v.page, v.doc.format.margins), [w, h] = v.page.map(n => n * PX), offset = d.querySelector('.page').offsetTop;
    for (let i = 0; i < measured.pages; i++) { const s = d.createElement('div'); s.className = `ph-sheet${i ? ' over' : ''}`; s.dataset.label = `Page ${i + 1}`; s.style.cssText = `top:${offset + i * (h + GAP)}px;width:${w}px;height:${h}px`; d.body.prepend(s); }
    for (const [id, item] of Object.entries(v.assessment.items)) {
      const el = d.querySelector(`[data-node="${CSS.escape(id)}"]`) || d.querySelector(`[data-entry="${CSS.escape(id)}"] .head`); if (!el) continue;
      el.classList.toggle('ph-check', item.badge === 'check');
      // An entry heading only speaks up when something is off, so the margin stays quiet.
      if (el.className.includes('head') && item.badge === 'verified') continue;
      const m = d.createElement('button'); m.type = 'button'; m.className = `ph-mark ph-${item.badge === 'check' ? 'check-mark' : item.badge}`; m.dataset.mark = id; m.title = item.detail; m.setAttribute('aria-label', `${item.label}. ${item.detail}`); m.tabIndex = -1;
      const line = Math.min(el.getBoundingClientRect().height, parseFloat(d.defaultView.getComputedStyle(el).lineHeight) || 18);
      m.style.top = `${el.getBoundingClientRect().top + line / 2 - 10}px`;
      m.innerHTML = `${item.badge === 'verified' ? '' : `<span>${item.label}</span>`}<svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${GLYPH[item.badge]}"/></svg>`;
      d.body.append(m);
    }
    const full = { w: GUTTER + w + EDGE, h: offset + measured.pages * (h + GAP) + 20 };
    setSize(s => s.w === full.w && s.h === full.h ? s : { ...s, ...full }); props.current.onEstimate(measured);
  }
  // Replaces only what changed, so typing is never interrupted by an answer from the engine.
  function show() {
    const d = doc(), { view: v, locked: off } = props.current; if (!d?.body || !v) return;
    if (!d.getElementById('ph-chrome')) {
      const own = d.createElement('style'), page = d.createElement('style'); own.id = 'ph-chrome'; page.id = 'ph-page'; d.head.append(page, own); wire(d);
      const vars = getComputedStyle(document.documentElement); own.textContent = `:root{color-scheme:light dark}${CHROME}`;
      for (const name of ['--check', '--you', '--verified', '--reworded']) d.documentElement.style.setProperty(name, vars.getPropertyValue(name));
    }
    const sheet = d.getElementById('ph-page'); if (sheet.textContent !== v.css) sheet.textContent = v.css;
    const next = d.createElement('div'); next.innerHTML = v.body;
    const ids = root => [...root.querySelectorAll('[data-node],[data-field],[data-entry],[data-section],[data-list]')].map(e => JSON.stringify({ ...e.dataset, pushed: undefined, sheet: undefined })).join();
    const old = d.querySelector('.page'), focus = d.activeElement?.matches?.(editable) ? d.activeElement : null;
    if (old && ids(old) === ids(next)) {
      for (const el of next.querySelectorAll(editable)) { const live = find(keyOf(el)); if (live && live !== focus && !dirty.current.has(keyOf(el)) && live.innerHTML !== el.innerHTML) live.innerHTML = el.innerHTML; }
      const head = old.querySelector('header'), fresh = next.querySelector('header'); if (head.innerHTML !== fresh.innerHTML) head.innerHTML = fresh.innerHTML;
    } else {
      const key = focus && keyOf(focus), at = focus && d.getSelection().focusOffset; old?.remove(); d.body.append(next.firstElementChild);
      const again = key && find(key); if (again) { again.focus(); const text = again.firstChild; if (text && text.nodeType === 3) d.getSelection().collapse(text, Math.min(at, text.length)); }
    }
    for (const el of d.querySelectorAll(editable)) { if (off) el.removeAttribute('contenteditable'); else if (!el.isContentEditable) { el.contentEditable = el.dataset.node ? 'true' : 'plaintext-only'; el.spellcheck = true; el.setAttribute('role', 'textbox'); el.setAttribute('aria-label', el.dataset.node ? 'Line' : 'Heading'); } }
    mark(); layout();
  }
  function mark() { for (const el of doc()?.querySelectorAll('.ph-on') || []) el.classList.remove('ph-on'); find(props.current.selected)?.classList.add('ph-on'); }
  function wire(d) {
    const p = () => props.current;
    d.addEventListener('focusin', e => { const el = e.target.closest?.(editable); if (el) p().onSelect(el.dataset.node || el.dataset.field); });
    d.addEventListener('focusout', () => flush());
    d.addEventListener('click', e => { const m = e.target.closest('.ph-mark'); if (m) return p().onSelect(m.dataset.mark); if (e.target.closest('[data-contact]')) return p().onContact(); if (!e.target.closest(editable)) p().onSelect(null); });
    d.addEventListener('input', e => { const el = e.target.closest(editable); if (!el) return; dirty.current.set(keyOf(el), el); clearTimeout(timer.current); if (el.textContent.trim()) timer.current = setTimeout(flush, 450); requestAnimationFrame(layout); });
    d.addEventListener('paste', e => {
      const el = e.target.closest?.('[data-node]'); if (!el) return;
      e.preventDefault();
      const plain = (e.clipboardData?.getData('text/plain') || '').replace(/\r?\n+/g, ' ');
      d.execCommand('insertText', false, plain);
    });
    d.addEventListener('keydown', e => {
      const el = e.target.closest?.(editable), mod = e.ctrlKey || e.metaKey, key = el && keyOf(el), stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (mod && e.key.toLowerCase() === 'z') { stop(); return p().onKey(e.shiftKey ? 'redo' : 'undo'); }
      if (mod && e.key.toLowerCase() === 'y') { stop(); return p().onKey('redo'); }
      if (mod && e.key.toLowerCase() === 's') { stop(); return p().onKey('save'); }
      if (mod && el?.dataset.node && ['b', 'i'].includes(e.key.toLowerCase())) { stop(); return applyFormat(e.key.toLowerCase() === 'b' ? 'bold' : 'italic'); }
      if (!el) return;
      if (e.key === 'Escape') { stop(); el.blur(); }
      else if (e.key === 'Enter' && el.dataset.field !== 'closing') { stop(); if (el.dataset.node) p().onKey('insert', key); else el.blur(); }
      else if (e.key === 'Backspace' && el.dataset.node && !el.textContent.trim()) { stop(); dirty.current.delete(key); p().onKey('remove', key); }
      else if (e.altKey && el.dataset.node && ['ArrowUp', 'ArrowDown'].includes(e.key)) { stop(); p().onKey(e.key === 'ArrowUp' ? 'up' : 'down', key); }
      else if (!mod && !e.altKey && !e.shiftKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
        // Arrow keys walk from line to line, as they do in a word processor.
        const s = d.getSelection(), r = s.rangeCount && s.getRangeAt(0).getClientRects()[0], b = el.getBoundingClientRect(), up = e.key === 'ArrowUp';
        if (r && (up ? r.top - b.top > r.height : b.bottom - r.bottom > r.height)) return;
        const all = [...d.querySelectorAll(editable)], to = all[all.indexOf(el) + (up ? -1 : 1)]; if (to) { stop(); to.focus(); s.selectAllChildren(to); up ? s.collapseToEnd() : s.collapseToStart(); }
      }
    });
  }
  useLayoutEffect(show, [view, locked]); useEffect(mark, [selected]);
  useEffect(() => {
    // Fit the sheet to the space there is; never enlarge past real size.
    const fit = () => setSize(s => ({ ...s, scale: Math.min(1.15, Math.max(0.4, (box.current.clientWidth - 8) / s.w)) })), watch = new ResizeObserver(fit); watch.observe(box.current); fit();
    return () => { watch.disconnect(); flush(); };
  }, []);
  return html`<div class="canvas" ref=${box}><div class="scaled" style=${`width:${size.w * size.scale}px;height:${size.h * size.scale}px`}><iframe ref=${frame} title=${view.kind === 'letter' ? 'Cover letter page' : 'Resume page'} sandbox="allow-same-origin" srcdoc="<!doctype html><html lang=en><head></head><body></body></html>" onLoad=${show} style=${`width:${size.w}px;height:${size.h}px;transform:scale(${size.scale})`}></iframe></div></div>`;
}
