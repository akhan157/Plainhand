// Shared pieces: buttons, fields, dialogs, messages. Every control is a real one.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';

const PATHS = {
  jobs: 'M4 7h16v12H4zM9 7V5h6v2', search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM16 16l4 4', record: 'M6 4h9l3 3v13H6zM9 11h6M9 15h6', chart: 'M5 19V11M12 19V5M19 19v-5', gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2',
  undo: 'M9 7L5 11l4 4M5 11h9a5 5 0 0 1 0 10h-2', redo: 'M15 7l4 4-4 4M19 11h-9a5 5 0 0 0 0 10h2', plus: 'M12 5v14M5 12h14', up: 'M12 19V6M6 12l6-6 6 6', down: 'M12 5v13M6 12l6 6 6-6', trash: 'M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12', close: 'M6 6l12 12M18 6L6 18', check: 'M5 12.5l4.5 4.5L19 7.5', pen: 'M5 19l1-4L16 5l3 3L9 18z', eye: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', off: 'M4 4l16 16M10 6.3A9 9 0 0 1 12 6c5.500 0 9 6 9 6a15 15 0 0 1-3 3.500M6.500 8A15 15 0 0 0 3 12s3.500 6 9 6a9 9 0 0 0 3.500-.7', back: 'M15 5l-7 7 7 7', link: 'M10 14l9-9M13 5h6v6M18 14v5H5V6h5', grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01', lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
};
export const Icon = ({ name, size = 18 }) => html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${PATHS[name]} /></svg>`;

// One message at a time, announced, and never the only place an error appears for long work.
let say = () => {};
export const notify = (text, { error = false, undo } = {}) => say({ text, error, undo, at: Date.now() });
export function Messages() {
  const [m, set] = useState(null); say = set;
  useEffect(() => { if (!m || m.error) return; const t = setTimeout(() => set(null), 4500); return () => clearTimeout(t); }, [m]);
  // Old news does not follow you to another page.
  useEffect(() => { const clear = () => set(x => x && Date.now() - x.at > 1500 ? null : x); addEventListener('hashchange', clear); return () => removeEventListener('hashchange', clear); }, []);
  return html`<div class="messages" role=${m?.error ? 'alert' : 'status'}>${m && html`<div class=${`message ${m.error ? 'bad' : ''}`}><span>${m.text}</span>${m.undo && html`<button class="link" onClick=${() => { m.undo(); set(null); }}>Undo</button>`}<button class="icon-only" aria-label="Dismiss" onClick=${() => set(null)}><${Icon} name="close" size=${16} /></button></div>`}</div>`;
}
// A button that shows it is working, cannot be pressed twice, and reports what failed.
export function Button({ onClick, kind = '', children, busy: external, disabled, onError, ...rest }) {
  const [busy, set] = useState(false), alive = useRef(true); useEffect(() => () => { alive.current = false; }, []);
  const run = async event => { if (!onClick || busy) return; set(true); try { await onClick(event); } catch (error) { (onError || (e => notify(e.message, { error: true })))(error); } finally { if (alive.current) set(false); } };
  return html`<button type="button" class=${`button ${kind}`} disabled=${disabled || busy || external} aria-busy=${busy || external || undefined} onClick=${run} ...${rest}>${children}</button>`;
}
export const Field = ({ label, hint, children, wide }) => html`<label class=${`field ${wide ? 'wide' : ''}`}><span class="label">${label}</span>${children}${hint && html`<span class="hint">${hint}</span>`}</label>`;
// Saves when you leave the field, and says so by doing nothing noisy.
export function SavedInput({ value, onSave, multiline, ...rest }) {
  const [draft, set] = useState(value ?? ''), focused = useRef(false);
  useEffect(() => { if (!focused.current) set(value ?? ''); }, [value]);
  const save = async () => { focused.current = false; if (draft === (value ?? '')) return; try { await onSave(draft); } catch (error) { notify(error.message, { error: true }); } };
  const props = { value: draft, onInput: e => set(e.target.value), onFocus: () => { focused.current = true; }, onBlur: save, ...rest };
  return multiline ? html`<textarea ...${props}></textarea>` : html`<input ...${props} onKeyDown=${e => { if (e.key === 'Enter') e.target.blur(); }} />`;
}
export const Switch = ({ on, label, onChange, disabled, hideLabel }) => html`<button type="button" class="switch" role="switch" aria-checked=${Boolean(on)} aria-label=${hideLabel ? label : undefined} disabled=${disabled} onClick=${() => Promise.resolve(onChange(!on)).catch(e => notify(e.message, { error: true }))}><span class="track"><span class="knob"></span></span>${!hideLabel && html`<span>${label}</span>`}</button>`;
export function Dialog({ title, onClose, children, wide }) {
  const ref = useRef();
  useEffect(() => { const d = ref.current; if (!d.open) d.showModal(); const close = e => { e.preventDefault(); onClose(); }; d.addEventListener('cancel', close); return () => d.removeEventListener('cancel', close); }, []);
  return html`<dialog ref=${ref} class=${wide ? 'wide' : ''} aria-label=${title} onClick=${e => { if (e.target === ref.current) onClose(); }}><div class="dialog"><header><h2>${title}</h2><button class="icon-only" aria-label="Close" onClick=${onClose}><${Icon} name="close" /></button></header>${children}</div></dialog>`;
}
let openConfirm = () => {};
export const confirm = options => new Promise(resolve => openConfirm({ ...options, resolve }));
export function Confirm() {
  const [c, set] = useState(null); openConfirm = set; if (!c) return null;
  const done = value => { set(null); c.resolve(value); };
  return html`<${Dialog} title=${c.title} onClose=${() => done(false)}><p>${c.text}</p><footer><button class="button" onClick=${() => done(false)}>${c.cancel || 'Cancel'}</button><button class=${`button ${c.danger ? 'danger' : 'primary'}`} autofocus onClick=${() => done(true)}>${c.action}</button></footer></${Dialog}>`;
}
export const Empty = ({ title, children }) => html`<div class="empty"><h2>${title}</h2>${children}</div>`;
export const Problem = ({ error, retry }) => html`<div class="notice bad" role="alert"><p>${error.message}</p>${retry && html`<${Button} onClick=${retry}>Try again</${Button}>`}</div>`;
export const ago = at => { const d = Math.floor((Date.now() - Date.parse(at)) / 86400000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 31 ? `${d} days ago` : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
