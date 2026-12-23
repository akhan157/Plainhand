// The page's one way to reach the engine, and the one copy of what the app knows.
import { useEffect, useState } from '../vendor/preact-htm.mjs';

export class ActionError extends Error { constructor(body, status) { super(body.error || 'Something went wrong. Try again.'); Object.assign(this, { code: body.code, issues: body.issues, blockers: body.blockers, status }); } }
let seen = -1;
export async function call(action, input = {}) {
  let response;
  try { response = await fetch('/api/do', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, input }) }); }
  catch { throw new ActionError({ error: 'Plainhand’s local service is not answering. Close and reopen the app.' }, 0); }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new ActionError(body, response.status);
  if (body.revision > seen && seen >= 0) queueMicrotask(refresh);
  return body.result;
}
const listeners = new Set();
let home = null, loading = null;
const publish = () => { for (const fn of listeners) fn(home); };
export function refresh() {
  return loading ||= call('home').then(next => { seen = next.revision; home = next; publish(); return next; }).finally(() => { loading = null; });
}
// The extension and background work change things too, so an open window keeps looking.
async function pulse() {
  if (document.hidden) return;
  try { const p = await call('pulse'); if (!home || p.revision !== home.revision || p.pairing !== home.pairing || JSON.stringify(p.tasks) !== JSON.stringify(home.tasks)) await refresh(); } catch { /* the next look will say */ }
}
setInterval(pulse, 2500); document.addEventListener('visibilitychange', pulse);
export function useHome() { const [value, set] = useState(home); useEffect(() => { listeners.add(set); set(home); return () => listeners.delete(set); }, []); return value; }
// Loads something and reloads it whenever the workspace changes.
export function useLive(action, input, deps = []) {
  const [state, set] = useState({ data: null, error: null }), now = useHome(), key = JSON.stringify(input);
  const load = () => call(action, input).then(data => set({ data, error: null }), error => set(s => ({ data: s.data, error })));
  useEffect(() => { let live = true; call(action, input).then(data => live && set({ data, error: null }), error => live && set(s => ({ data: s.data, error }))); return () => { live = false; }; }, [action, key, now?.revision, ...deps]);
  return { ...state, reload: load };
}
// Waits for background work, however long it takes.
export async function finished(task, onStage = () => {}) {
  let t = task;
  while (t.state === 'running') { onStage(t.stage); await new Promise(r => setTimeout(r, 350)); t = await call('task', { taskId: t.id }); }
  await refresh();
  if (t.state !== 'done') throw new ActionError({ error: t.error, code: t.code || t.state });
  return t.result;
}
export const go = path => { location.hash = `#/${path}`; };
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const el = document.createElement('textarea'); el.value = text; el.style.cssText = 'position:fixed;opacity:0'; document.body.append(el); el.select(); document.execCommand('copy'); el.remove(); }
}
export const fileBase64 = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = () => reject(new Error('That file could not be read.')); r.readAsDataURL(file); });
