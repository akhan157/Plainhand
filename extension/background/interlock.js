// Nothing can be sent while Plainhand is filling: form.submit(), requestSubmit() and submit
// events are held in the page's own world for exactly as long as one fill runs.

// ── fill-time submission interlock ──────────────────────────────────────────
// Runs in the page's own JavaScript world (world: 'MAIN'), where the page's handlers
// call form.submit() and form.requestSubmit(). A page whose option or checkbox handler
// sends the form when Plainhand picks a choice is held: nothing is sent, the attempt is
// counted, and fill.js (in the extension's world) hears of it through a
// 'plainhand:blocked-submit' event and stops. Self-contained: Chrome serialises it.
//
// All or nothing: if either method cannot be held (a page that made it read-only), the
// one already held is put back and the submit listener removed before the error goes
// back to the worker, which then fills nothing. And it ends by itself after expiryMs, so
// a worker that Chrome stops between install and release never leaves the page's own
// Submit dead until reload.
//
// Each hold belongs to one fill, named by holdId. Only releaseFillInterlock(holdId) with
// that same id ends it: a release with no id, or another fill's id, does nothing. And a
// hold already on the page that belongs to another fill is never taken over or ended:
// the install answers { ok: false, reason: 'busy' } and the worker fills nothing.
export function installFillInterlock(expiryMs = 120000, holdId = null) {
  const KEY = '__plainhandFillInterlock';
  if (typeof holdId !== 'string' || !holdId) return { ok: false, reason: 'no-id' };
  const existing = window[KEY];
  if (existing && typeof existing.owns === 'function') {
    let mine = false;
    try { mine = existing.owns(holdId) === true; } catch {}
    // Already held for this very fill: nothing to add. Held for another: never touched.
    if (mine && existing.active) return true;
    if (!mine && existing.active) return { ok: false, reason: 'busy' };
  }
  // The page's own timer functions as they are now, so a page that later replaces
  // window.setTimeout or clearTimeout cannot keep the expiry from running or cancel it.
  const setTimer = window.setTimeout.bind(window);
  const clearTimer = window.clearTimeout.bind(window);
  // The clock as it is now, for the same reason. The hold ends at expiresAt even when the
  // page keeps its thread busy past it and the expiry timer has not run yet: every submit
  // and every held method checks the time itself first.
  const clock = Date.now.bind(Date);
  const wait = Number(expiryMs) > 0 && Number.isFinite(Number(expiryMs)) ? Number(expiryMs) : 120000;
  const expiresAt = clock() + wait;
  const proto = HTMLFormElement.prototype;
  const state = { active: true, blocked: 0, timer: null };
  // Ends the hold (and lets this submit through) once its time is up. Defined below.
  let expireIfDue = () => false;
  const note = () => {
    state.blocked++;
    try { document.dispatchEvent(new CustomEvent('plainhand:blocked-submit')); } catch {}
  };
  // On window, in the capture phase: a submit event reaches this before any listener
  // on document or the form. (A capture listener the page put on window before this
  // one still runs first.)
  const onSubmit = event => {
    if (!state.active || expireIfDue()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    note();
  };
  const originals = {}, held = {};
  const restore = () => {
    for (const name of Object.keys(held)) {
      if (proto[name] !== held[name]) continue;
      try { proto[name] = originals[name]; } catch {}
      if (proto[name] === held[name]) {
        try { Object.defineProperty(proto, name, { value: originals[name], writable: true, configurable: true, enumerable: false }); } catch {}
      }
    }
    window.removeEventListener('submit', onSubmit, true);
  };
  window.addEventListener('submit', onSubmit, true);
  try {
    for (const name of ['submit', 'requestSubmit']) {
      const original = proto[name];
      if (typeof original !== 'function') continue;
      const hold = function (...args) {
        if (state.active && !expireIfDue()) { note(); return undefined; }
        return original.apply(this, args);
      };
      originals[name] = original;
      held[name] = hold;
      proto[name] = hold;
      // A read-only method ignores the assignment outside strict mode: check it took.
      if (proto[name] !== hold) { delete held[name]; throw new Error(`Plainhand could not hold form.${name}().`); }
    }
  } catch (error) {
    state.active = false;
    restore();
    throw error;
  }
  const end = () => {
    if (state.timer !== null) { try { clearTimer(state.timer); } catch {} state.timer = null; }
    state.active = false;
    // Put the page's own methods back (unless the page replaced them since; ours then
    // passes straight through because it is no longer active).
    restore();
    return state.blocked;
  };
  // The record the page sees: no id, no way to end it without the id.
  const record = Object.freeze({
    get active() { return state.active && !expireIfDue(); },
    get blocked() { return state.blocked; },
    owns: id => id === holdId,
    release: id => (id === holdId ? end() : false),
  });
  const forget = () => {
    if (window[KEY] !== record) return;
    try { delete window[KEY]; } catch {}
  };
  expireIfDue = () => {
    if (clock() < expiresAt) return false;
    try { end(); } catch {}
    forget();
    return true;
  };
  state.timer = setTimer(() => {
    state.timer = null;
    try { end(); } catch {}
    forget();
  }, wait);
  try {
    Object.defineProperty(window, KEY, { configurable: true, enumerable: false, writable: false, value: record });
  } catch (error) {
    end();
    throw error;
  }
  if (window[KEY] !== record) { end(); throw new Error('Plainhand could not record its hold on this page.'); }
  return true;
}
// Ends this fill's interlock (named by holdId) and says how many submits it held. Always
// run after a fill settles. Another fill's hold is left exactly as it is.
export function releaseFillInterlock(holdId = null) {
  const KEY = '__plainhandFillInterlock';
  const record = window[KEY];
  if (!record || typeof record.release !== 'function') return { blocked: 0 };
  let blocked;
  try { blocked = record.release(holdId); } catch { return { blocked: 0, released: false }; }
  if (blocked === false) return { blocked: 0, released: false };
  if (window[KEY] === record) { try { delete window[KEY]; } catch {} }
  return { blocked: Number(blocked) || 0 };
}
// Runs func in the page's own world in exactly the target document. Throws when Chrome
// could not run it, so a caller that needs it to have worked can refuse.
async function mainWorld(target, func, args = []) {
  const results = await chrome.scripting.executeScript({ target, world: 'MAIN', func, args });
  return (results || []).map(result => result?.result);
}
export async function inMainWorld(target, func, args = []) {
  try { return await mainWorld(target, func, args); } catch { return null; }
}
// How long the page-world hold lasts if the worker never comes back to release it.
export const FILL_HOLD_MS = 120000;
// The moment a fill must stop writing, for a hold whose expiry timer started no earlier
// than installedAt and runs holdMs: a quarter of the hold (at most five seconds) before
// that expiry, and always strictly before it, so even a very short hold leaves margin.
export function fillDeadline(installedAt, holdMs = FILL_HOLD_MS) {
  const hold = Number(holdMs) > 0 ? Math.floor(Number(holdMs)) : FILL_HOLD_MS;
  return installedAt + Math.max(1, hold - Math.min(5000, Math.max(1, Math.floor(hold / 4))));
}
// Holds submit in every target or in none, each hold named by holdId. Returns
// { installedAt }: the time just before the first install started (so every hold's
// expiry is no earlier than that time plus holdMs). Returns { busy: true } when a target
// already carries another fill's hold, and null when any install could not be
// confirmed; either way every hold this call set is released again (by holdId, so
// another fill's hold is never touched).
export async function holdSubmit(targets, holdId, holdMs = FILL_HOLD_MS) {
  const done = [];
  let installedAt = null;
  let busy = false;
  try {
    for (const target of targets) {
      done.push(target);
      const at = Date.now();
      if (installedAt === null || at < installedAt) installedAt = at;
      const results = await mainWorld(target, installFillInterlock, [holdMs, holdId]);
      if (results.some(result => result?.reason === 'busy')) busy = true;
      if (!results.length || !results.every(result => result === true)) throw new Error('not held');
    }
    return { installedAt };
  } catch {
    for (const target of done) await inMainWorld(target, releaseFillInterlock, [holdId]);
    return busy ? { busy: true } : null;
  }
}
// A new id for each fill's hold.
export const newHoldId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);
