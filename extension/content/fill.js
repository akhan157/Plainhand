// Plainhand page helper. Injected only when the candidate clicks a button in the
// popup (never in the background), after vendor/plainhand-vendor.js.
//
//   __plainhand.read()            the form's questions (labels, types, options) and
//                                 the frames on the page, for the popup
//   __plainhand.fill(request)     enters the approved answers into this frame
//   __plainhand.posting()         company, title and description of a job posting
//   __plainhand.mark(ids)         outlines the questions left for the candidate
//   __plainhand.check()           whether a security check is showing in this frame
//
// It never submits. While fill() runs it holds a submission interlock: a capture-phase
// submit listener that cancels any submit event, and (installed by the service worker
// in the page's own world) a hold on native form-submission methods. A page
// whose own handler tries to send the form when Plainhand picks an option or types a
// value is stopped there, and fill() stops too and says so. The interlock is removed
// when fill() ends, so the candidate's own Submit click works normally afterward.
// Only one fill() runs in a document at a time: a second call while one is running
// enters nothing and leaves the first one's interlock alone.
// The only clicks it makes open a dropdown or choose one of its
// options. Each target must be a recognised form control (a combobox, listbox, option,
// radio or checkbox, or a known application-site select wrapper), never a link, a
// button that could send the form, or anything else, and the shared submit guard must
// agree it is not a submit control. Radios and checkboxes are set directly (with a
// non-activating event React listens for), and file inputs get the approved PDF through
// DataTransfer, so nothing else on the page is ever pressed.
//
// It never gets past a security check. If a visible CAPTCHA or "are you human" widget is
// on the page, fill() stops before it types or clicks anything and asks the candidate to
// complete it themselves; it looks again before every field and after every wait, so a
// check that appears mid-fill stops it there. And fill() only works on the page the plan
// was made for: if the frame navigated, moved to another fragment route (#/jobs/2 after
// the plan was made at #/jobs/1), or is now another site, it enters nothing more.
//
// It also stops before the service worker's hold on native submission runs out. The
// worker passes interlockDeadline (epoch ms), a moment safely before the hold's own
// expiry; from then on fill() writes nothing and says how far it got.
(() => {
  'use strict';
  if (globalThis.__plainhand) return;
  const V = globalThis.__plainhandVendor;
  if (!V) throw new Error('Plainhand helpers did not load.');

  const RESUME = '__resume__';
  const COVER = '__cover_letter__';
  const MAX_TEXT = 20000;
  const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const ctx = { evaluate: async fn => fn(), url: () => location.href };

  // The extractor's types, in the names the server (presubmit, suggestFormAnswers) uses.
  const typeOf = field => field.combobox ? 'combobox' : field.type === 'select' ? 'select-one' : field.type;

  const sectionSelector = 'fieldset,[role="group"],[data-section]';
  function sectionLabel(section) {
    const heading = section.querySelector(':scope > legend,:scope > h2,:scope > h3,:scope > h4');
    return (section.getAttribute('aria-label') || heading?.textContent || section.getAttribute('data-section') || '').trim().slice(0, 160);
  }

  function sectionContext(field) {
    const node = document.querySelector(`[data-co-field="${CSS.escape(field.id)}"]`);
    const section = node?.closest(sectionSelector);
    if (!section) return null;
    const label = sectionLabel(section);
    if (!label) return null;
    const peers = [...document.querySelectorAll(sectionSelector)].filter(el => sectionLabel(el) === label);
    return { label, index: peers.indexOf(section), count: peers.length };
  }

  async function read() {
    const form = await V.extractForm(ctx);
    const fields = form.fields.map(field => ({
      id: field.id,
      label: norm(field.label) || norm(field.nativeName) || norm(field.nativeId) || 'Unlabelled field',
      type: typeOf(field),
      required: Boolean(field.required),
      options: Array.isArray(field.options) ? field.options.map(norm).filter(Boolean).slice(0, 200) : [],
      maxLength: field.maxLength || undefined,
      sectionContext: sectionContext(field),
      filled: field.type === 'file' ? false : Boolean(norm(field.value)),
    }));
    // Frames that may hold the form: the popup asks for access to known
    // application sites the first time one appears.
    const frames = [...document.querySelectorAll('iframe[src]')]
      .map(frame => { try { return new URL(frame.src, location.href).href; } catch { return null; } })
      .filter(src => src && /^https:/.test(src));
    return { url: location.href, title: document.title, top: window === window.top, fields, frames: [...new Set(frames)].slice(0, 20) };
  }

  // ── never submit ────────────────────────────────────────────────────────────
  // Every click goes through here. A target the shared submit guard recognises as
  // a submit control (by type, by HTML's default for a typeless button in a form,
  // or by its wording in any language the guard knows) is refused.
  const refusals = [];
  // The only things fill() ever clicks. A react-select style wrapper is included
  // because some application sites open their menus from it rather than the input.
  const CLICKABLE = [
    '[role="combobox"]', '[role="listbox"]', '[role="option"]', '[role="radio"]', '[role="checkbox"]',
    'input[type="radio"]', 'input[type="checkbox"]', 'select',
    '[class*="select__control"]', '[class*="select__option"]', '[class*="select__dropdown-indicator"]',
  ].join(',');
  const SENDS = 'button[type="submit"],input[type="submit"],input[type="image"],input[type="reset"],button[type="reset"]';
  // A click bubbles: dispatched on a <span role="option"> inside a submit button, it
  // runs that button's activation and sends the form; inside a link it follows the
  // link; inside a <label> it clicks the labelled control. So every ancestor is read,
  // through shadow roots and slots too (the events are composed), not just the target.
  const parentOf = node => node.assignedSlot || node.parentElement || (node.getRootNode?.() instanceof ShadowRoot ? node.getRootNode().host : null);
  function factsSubmit(node) {
    try { return V.isSubmitControl(V.factsOf(node, null)); } catch { return true; }
  }
  // An ancestor a click on its descendant would act through.
  function actsOnClick(node) {
    if (node.matches('a[href],area[href],[role="link"]') || node.matches(SENDS)) return true;
    // <button> with no honoured type is a submit button (in a form) by HTML's default.
    if (node.tagName === 'BUTTON' && node.type !== 'button') return true;
    if (node.tagName === 'LABEL' && node.control && node.control !== node && (node.control.matches(SENDS) || (node.control.tagName === 'BUTTON' && node.control.type !== 'button') || factsSubmit(node.control))) return true;
    return factsSubmit(node);
  }
  function recognizedControl(el) {
    if (!el.matches(CLICKABLE)) return false;
    // A submit, image or reset input acts on the form; a button with no type inside a
    // form is a submit button by default.
    if (el.matches(SENDS) || el.matches('a[href],area[href],[role="link"]')) return false;
    if (el.tagName === 'BUTTON' && el.type !== 'button' && el.form) return false;
    for (let node = parentOf(el); node && node.nodeType === 1; node = parentOf(node)) if (actsOnClick(node)) return false;
    return true;
  }
  function safeToClick(el) {
    if (!el || !(el instanceof Element)) return false;
    if (!recognizedControl(el)) { refusals.push(norm(el.getAttribute('aria-label') || el.textContent).slice(0, 80) || el.tagName.toLowerCase()); return false; }
    let facts;
    try { facts = V.factsOf(el, null); } catch { return false; }
    if (V.isSubmitControl(facts)) { refusals.push(norm(facts.aria || facts.text || facts.value).slice(0, 80) || facts.tag); return false; }
    return true;
  }
  // ── submission interlock ────────────────────────────────────────────────────
  // Counts every submit the page tried while fill() was running. The service worker's
  // page-world hold on native form-submission methods reports through the same counter
  // with a 'plainhand:blocked-submit' event on the document.
  let blockedSubmits = 0;
  let filling = false;
  const BLOCKED_EVENT = 'plainhand:blocked-submit';
  const BLOCKED_SUBMIT = 'Something on this page tried to send the application while Plainhand was filling it. Plainhand blocked it and stopped, so nothing was sent. Check the form, finish it yourself, and submit it yourself when you are ready.';
  // holdExpiresAt (epoch ms) is when the service worker's page-world hold ends. Checked
  // here synchronously, against the clock: on a page that keeps its thread busy past that
  // moment, this listener lets the submit through at the same instant the page-world one
  // does, instead of still cancelling it until its own timers run.
  let holdExpiresAt = null;
  function holdSubmit(event) {
    if (!filling || (holdExpiresAt && Date.now() >= holdExpiresAt)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    blockedSubmits++;
  }
  function noteBlocked() { if (filling) blockedSubmits++; }
  class SubmitStop extends Error {}
  function submitGuard() { if (blockedSubmits > 0) throw new SubmitStop(BLOCKED_SUBMIT); }

  function press(el) {
    if (!safeToClick(el)) return false;
    submitGuard();
    // A security check that appeared since the last look stops the click.
    guard();
    const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    submitGuard();
    guard();
    el.dispatchEvent(new MouseEvent('click', opts));
    // The page's click handler tried to send the form: stop here.
    submitGuard();
    return true;
  }
  const key = (el, name) => el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

  // ── React-safe value setting ────────────────────────────────────────────────
  // React keeps its own copy of an input's value; assigning el.value updates that
  // copy too, so React thinks nothing changed and puts the old value back. The
  // prototype's setter changes only the DOM, and the input event then tells React.
  function nativeSet(el, prop, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, prop)?.set;
    if (setter) setter.call(el, value); else el[prop] = value;
  }
  const fire = (el, ...types) => { for (const type of types) el.dispatchEvent(new Event(type, { bubbles: true })); };

  // Focusing a field runs the page's own focus handlers, which can route the page to
  // another role, show a security check or try to send the form. So every helper looks
  // again right after focus(), before it writes anything.
  function focusThenGuard(el) {
    el.focus?.();
    submitGuard();
    guard();
  }

  // Set once setText has put a value into the field (before change fires), so a stop that
  // comes between input and change still reports that field as entered.
  let wroteText = false;
  function setText(el, value) {
    guard();
    focusThenGuard(el);
    if (el.isContentEditable) el.textContent = value;
    else nativeSet(el, 'value', value);
    wroteText = true;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    // An input handler may route the page elsewhere, show a security check or try to send
    // the form: look again before firing change on what may now be a stale field.
    submitGuard();
    guard();
    fire(el, 'change');
    el.blur?.();
    return norm(el.isContentEditable ? el.textContent : el.value) === norm(value);
  }

  // Radios and checkboxes: set checked, then a plain (non-activating) click event,
  // which is what React's onChange for these inputs listens for, plus input/change.
  function setChecked(el, checked) {
    submitGuard();
    guard();
    if (!safeToClick(el)) return false;
    guard();
    nativeSet(el, 'checked', checked);
    el.dispatchEvent(new Event('click', { bubbles: true }));
    fire(el, 'input', 'change');
    submitGuard();
    return el.checked === checked;
  }

  function setSelect(el, value) {
    const options = [...el.options].filter(o => !o.disabled && norm(o.textContent) && !/^(select|choose|--)/i.test(norm(o.textContent)));
    let index = V.pickComboboxOption(options.map(o => o.textContent), value);
    if (index < 0) index = options.findIndex(o => norm(o.value).toLowerCase() === norm(value).toLowerCase());
    if (index < 0) return 'no-match';
    submitGuard();
    guard();
    nativeSet(el, 'value', options[index].value);
    wroteText = true;
    fire(el, 'input');
    // Like setText: an input handler may route the page, show a security check or try to
    // send the form. Look again before firing change on what may now be a stale field.
    submitGuard();
    guard();
    fire(el, 'change');
    return el.value === options[index].value ? 'filled' : 'failed';
  }

  const visible = el => { const box = el.getBoundingClientRect(); const style = getComputedStyle(el); return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'; };
  function optionsFor(el) {
    const ids = [el.getAttribute('aria-controls'), el.getAttribute('aria-owns')].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
    const lists = ids.map(id => document.getElementById(id)).filter(Boolean);
    const scoped = lists.flatMap(list => [...list.querySelectorAll('[role="option"]')]).filter(visible);
    return scoped.length ? scoped : [...document.querySelectorAll('[role="option"]')].filter(visible);
  }
  function comboboxSelection(el) {
    const group = el.closest('[class*="select__container"], [class*="field-entry"], [class*="form-group"], [class*="question"], label') || el.parentElement;
    const selector = '[class*="singleValue"], [class*="single-value"], [data-selected-value]';
    const display = (el.matches(selector) ? el : el.querySelector(selector))
      || (group?.querySelectorAll('[role="combobox"]').length === 1 ? group.querySelector(selector) : null);
    const input = el.tagName === 'INPUT';
    const expanded = el.getAttribute('aria-expanded') === 'true';
    const placeholders = ['placeholder', 'aria-placeholder'].map(attr => norm(el.getAttribute(attr)).toLowerCase());
    const genericPlaceholder = /^(?:(?:please )?(?:select|choose)(?:\s+an? (?:item|option))?[. …]*|-+|none)$/i;
    const selection = value => {
      const text = norm(value);
      if (placeholders.includes(text.toLowerCase()) || (!input && genericPlaceholder.test(text))) return '';
      return text;
    };
    const explicit = selection(el.getAttribute('aria-valuetext')) || selection(display?.textContent) || selection(display?.getAttribute('data-selected-value'));
    if (explicit) return explicit;
    if (input) return expanded ? '' : selection(el.value);
    if (expanded && el.querySelector('[role="listbox"]')) return '';
    return selection(el.innerText);
  }
  function comboboxShows(el, value) {
    const seen = [comboboxSelection(el), el.value, el.tagName === 'INPUT' ? '' : el.textContent].filter(Boolean);
    return V.pickComboboxOption(seen, value) >= 0;
  }
  async function setCombobox(el, value) {
    guard();
    focusThenGuard(el);
    if (!press(el)) return 'refused';
    // The opener's click handlers ran: look again before typing.
    submitGuard();
    guard();
    if (el.tagName === 'INPUT') {
      nativeSet(el, 'value', value.slice(0, 200));
      submitGuard();
      guard();
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    }
    let options = [];
    for (let i = 0; i < 20 && !options.length; i++) { await sleep(75); submitGuard(); guard(); options = optionsFor(el); }
    const index = V.pickComboboxOption(options.map(o => o.textContent), value);
    const close = () => {
      submitGuard();
      guard();
      if (el.tagName === 'INPUT' && el.value) { nativeSet(el, 'value', ''); fire(el, 'input'); }
      guard();
      key(el, 'Escape');
    };
    if (index < 0) { close(); return 'no-match'; }
    submitGuard();
    guard();
    if (!press(options[index])) { close(); return 'refused'; }
    await sleep(50);
    submitGuard();
    guard();
    return comboboxShows(el, value) ? 'filled' : 'failed';
  }

  function attach(el, file) {
    guard();
    const bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], file.name, { type: 'application/pdf' }));
    submitGuard();
    guard();
    el.files = transfer.files;
    fire(el, 'input', 'change');
    return el.files?.[0]?.name === file.name;
  }

  // ── security checks ─────────────────────────────────────────────────────────
  // A CAPTCHA or "are you human" check the candidate can see. Plainhand never solves,
  // clicks or works around one: it stops and the candidate completes it. Only a widget
  // that is on screen counts: Lever, for one, preloads invisible hCaptcha frames (1x1
  // or parked far off screen) on every form, and Greenhouse shows the invisible
  // reCAPTCHA badge in a corner; neither asks the candidate for anything.
  const CHALLENGE_HOST = /(^|\.)(hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs\.com|funcaptcha\.com|captcha-delivery\.com|recaptcha\.net)$/i;
  const CHALLENGE_WIDGET = '.g-recaptcha,.h-captcha,.cf-turnstile,#FunCaptcha,#arkose,[data-arkose],[data-plainhand-challenge]';
  const RESPONSE = 'textarea[name="g-recaptcha-response"],textarea[name="h-captcha-response"],input[name="cf-turnstile-response"],input[name="fc-token"],input[name="verification-token"]';
  const SECURITY_CHECK = 'This page has a security check. Complete it yourself, then click Fill this form again.';
  // Every element matching selector in root and in every open shadow root under it. A
  // challenge inside a web component (an open shadow root) counts like any other.
  function queryAllDeep(root, selector, seen = new WeakSet()) {
    if (!root || seen.has(root)) return [];
    seen.add(root);
    const found = [...root.querySelectorAll(selector)];
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) found.push(...queryAllDeep(el.shadowRoot, selector, seen));
    return found;
  }
  // The parent element, or the shadow host when el is at the top of a shadow root.
  const upOf = node => node.parentElement || (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
  function onScreen(el) {
    if (!el.isConnected) return false;
    for (let node = el; node && node.nodeType === 1; node = upOf(node)) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    const box = el.getBoundingClientRect();
    return box.width >= 20 && box.height >= 20 && box.bottom > 0 && box.right > 0
      && box.top < Math.max(document.documentElement.scrollHeight, innerHeight) && box.left < Math.max(document.documentElement.scrollWidth, innerWidth);
  }
  function challengeFrame(frame) {
    let url;
    try { url = new URL(frame.src, location.href); } catch { return null; }
    if (url.hostname === 'www.google.com' && url.pathname.startsWith('/recaptcha/')) return { kind: 'recaptcha', challenge: /\/bframe/.test(url.pathname), invisible: url.searchParams.get('size') === 'invisible' };
    if (CHALLENGE_HOST.test(url.hostname)) return { kind: url.hostname, challenge: /\/bframe|challenge/i.test(url.pathname + url.hash) && !/checkbox/i.test(url.hash), invisible: url.searchParams.get('size') === 'invisible' };
    return null;
  }
  // Completed already: the widget's own response field holds a token.
  const solved = el => {
    const scope = el.closest(CHALLENGE_WIDGET) || el.closest('form') || el.getRootNode?.() || document;
    return queryAllDeep(scope, RESPONSE).some(input => norm(input.value));
  };
  function securityCheck() {
    for (const frame of queryAllDeep(document, 'iframe')) {
      const vendor = challengeFrame(frame);
      if (!vendor || !onScreen(frame)) continue;
      // An open challenge (the picture puzzle an invisible widget pops up) is on screen
      // and asking the candidate: it counts whatever widget it came from.
      if (vendor.challenge) return true;
      if (vendor.invisible || frame.closest('.grecaptcha-badge,[data-size="invisible"]')) continue;
      // A checkbox widget is done once it holds a token.
      if (!solved(frame)) return true;
    }
    for (const widget of queryAllDeep(document, CHALLENGE_WIDGET)) {
      if (!widget.matches('[data-plainhand-challenge]') && (widget.matches('[data-size="invisible"]') || widget.closest('.grecaptcha-badge'))) continue;
      if (onScreen(widget) && !solved(widget)) return true;
    }
    return false;
  }

  // The page the plan was made for. A plain fragment (#apply, #section-2) is a place on
  // the page and is ignored. A routed fragment (#/jobs/1, #!/jobs/1) is how a single-page
  // careers site names its posting, so it is part of the page: /careers#/jobs/1 is not
  // /careers#/jobs/2. Same rule as core/apply/posting-match.mjs.
  function hashRoute(href) {
    let hash;
    try { hash = new URL(href).hash; } catch { return null; }
    const route = hash.match(/^#!?(\/.*)$/)?.[1];
    if (!route) return null;
    return route.replace(/\/+$/, '') || '/';
  }
  const pageOf = href => {
    const base = String(href || '').split('#')[0];
    const route = hashRoute(href);
    return route ? `${base}#route=${route}` : base;
  };
  function samePage(expectedUrl, expectedOrigin) {
    if (expectedOrigin && location.origin !== expectedOrigin) return false;
    if (expectedUrl && pageOf(location.href) !== pageOf(expectedUrl)) return false;
    return true;
  }

  // What the running fill must stay within: the page it was planned for and the moment
  // the submission hold stops being safe to rely on. Set by fill() for its duration.
  let bounds = null;
  const PAGE_CHANGED = 'This page changed since Plainhand read it, so nothing was entered. Click Fill this form again.';
  const PAGE_MOVED = 'This page moved to a different role while Plainhand was filling it, so Plainhand stopped. Check the form, then click Fill this form again.';
  const HOLD_ENDING = 'Plainhand stopped filling before its hold on this page\'s Submit button ran out, so nothing more was entered. Check the form, then click Fill this form again or finish it yourself.';
  class SecurityStop extends Error {}
  class PageStop extends Error {}
  class DeadlineStop extends Error {}
  const pastDeadline = () => Boolean(bounds?.deadline) && Date.now() >= bounds.deadline;
  // Checked before every field write and click, and after every wait: the hold can be
  // about to run out, the page can route to another role, and a security check can
  // appear at any moment (a widget that pops a puzzle once the form is touched). Each
  // stops the fill there, leaving the rest for the candidate.
  function guard() {
    if (pastDeadline()) throw new DeadlineStop(HOLD_ENDING);
    if (bounds && !samePage(bounds.expectedUrl, bounds.expectedOrigin)) throw new PageStop(PAGE_MOVED);
    if (securityCheck()) throw new SecurityStop(SECURITY_CHECK);
  }

  // request: { fields: [{ id, label, type }] as read, answers: { id: value },
  //            identity: [id] (name fields Plainhand may fill despite a sensitive word),
  //            files: { resume?: { name, base64 }, cover?: { name, base64 } },
  //            expectedUrl?, expectedOrigin? (the page the plan was made for),
  //            interlockDeadline? (epoch ms: nothing is written from then on),
  //            holdExpiresAt? (epoch ms: the page-world hold's own expiry; this frame's
  //            submit listener stops cancelling submits then too) }
  // One fill at a time in this document. A second fill() while one runs returns at once,
  // touching no field and leaving the running fill's submit listener and counters alone.
  let fillInFlight = false;
  const FILL_BUSY = 'Plainhand is already filling this page. Wait a moment for it to finish.';
  async function fill(request) {
    if (fillInFlight) return { url: location.href, error: FILL_BUSY, reason: 'busy', filled: [], skipped: [], failed: [], refused: [] };
    fillInFlight = true;
    try { return await fillOnce(request); } finally { fillInFlight = false; }
  }
  async function fillOnce(request) {
    blockedSubmits = 0;
    filling = true;
    const deadline = Number(request?.interlockDeadline);
    bounds = { expectedUrl: request?.expectedUrl, expectedOrigin: request?.expectedOrigin, deadline: Number.isFinite(deadline) && deadline > 0 ? deadline : null };
    const expires = Number(request?.holdExpiresAt);
    holdExpiresAt = Number.isFinite(expires) && expires > 0 ? expires : null;
    document.addEventListener('submit', holdSubmit, true);
    document.addEventListener(BLOCKED_EVENT, noteBlocked, true);
    try {
      const result = await fillFields(request);
      // A submit tried by the last field's own handlers, after its click or change.
      if (blockedSubmits > 0 && !result.error) return { ...result, error: BLOCKED_SUBMIT, reason: 'submit-blocked', blocked: blockedSubmits };
      return blockedSubmits > 0 ? { ...result, blocked: blockedSubmits } : result;
    } finally {
      filling = false;
      bounds = null;
      holdExpiresAt = null;
      document.removeEventListener('submit', holdSubmit, true);
      document.removeEventListener(BLOCKED_EVENT, noteBlocked, true);
    }
  }

  async function fillFields(request) {
    refusals.length = 0;
    const { fields = [], answers = {}, identity = [], files = {}, expectedUrl, expectedOrigin } = request || {};
    const filled = [], skipped = [], failed = [];
    const stop = (error, reason) => ({ url: location.href, error, reason, filled, skipped, failed, refused: [] });
    // Nothing is typed, clicked or attached on a page other than the one that was matched,
    // or once the submission hold is about to run out.
    if (pastDeadline()) return stop(HOLD_ENDING, 'hold-expiring');
    if (!samePage(expectedUrl, expectedOrigin)) return stop(PAGE_CHANGED, 'page-changed');
    if (securityCheck()) return stop(SECURITY_CHECK, 'security-check');
    const skip = (field, reason) => skipped.push({ id: field.id, label: field.label, reason });
    // Read again: if the page changed since the plan, a stale answer must never land in a different question.
    const now = new Map((await read()).fields.map(field => [field.id, field]));
    if (pastDeadline()) return stop(HOLD_ENDING, 'hold-expiring');
    if (!samePage(expectedUrl, expectedOrigin)) return stop(filled.length ? PAGE_MOVED : PAGE_CHANGED, 'page-changed');
    if (securityCheck()) return stop(SECURITY_CHECK, 'security-check');
    for (const field of fields) {
      wroteText = false;
      if (blockedSubmits > 0) return stop(BLOCKED_SUBMIT, 'submit-blocked');
      if (pastDeadline()) return stop(HOLD_ENDING, 'hold-expiring');
      if (!samePage(expectedUrl, expectedOrigin)) return stop(filled.length ? PAGE_MOVED : PAGE_CHANGED, 'page-changed');
      if (securityCheck()) return stop(SECURITY_CHECK, 'security-check');
      const value = answers[field.id];
      const current = now.get(field.id);
      if (!current || current.label !== field.label || current.type !== field.type) { if (value !== undefined) skip(field, 'changed'); continue; }
      const options = field.type === 'radio' ? ' ' + current.options.join(' ') : '';
      if (V.isSensitiveLabel(field.label + options) && !(identity.includes(field.id) && ['text', 'textarea', 'email', 'tel', 'url'].includes(field.type))) { skip(field, 'sensitive'); continue; }
      if (typeof value !== 'string' || !value.trim()) { skip(field, field.type === 'file' ? 'document' : 'no-answer'); continue; }
      const nodes = [...document.querySelectorAll(`[data-co-field="${CSS.escape(field.id)}"]`)];
      const el = nodes[0];
      if (!el) { skip(field, 'changed'); continue; }
      try {
        if (field.type === 'file') {
          const wanted = value === RESUME ? files.resume : value === COVER ? files.cover : null;
          const fits = value === RESUME ? V.isResumeLabel(field.label) : value === COVER ? /cover.?letter/i.test(field.label) : false;
          if (!wanted || !fits) { skip(field, 'document'); continue; }
          if (el.files?.length) { skip(field, 'kept-yours'); continue; }
          (attach(el, wanted) ? filled : failed).push({ id: field.id, label: field.label });
          continue;
        }
        if (value === RESUME || value === COVER) { skip(field, 'document'); continue; }
        const text = value.slice(0, field.maxLength > 0 ? Math.min(field.maxLength, MAX_TEXT) : MAX_TEXT);
        let outcome;
        if (field.type === 'radio') {
          // Each radio carries its own option text; a blank one (unlabeled, empty value) is never a choice.
          const choices = nodes
            .map(node => ({ node, label: String(node.getAttribute('data-co-option') ?? node.value ?? '').trim() }))
            .filter(choice => choice.label);
          const index = V.pickComboboxOption(choices.map(choice => choice.label), text);
          if (index < 0) outcome = 'no-match';
          else if (nodes.some(node => node.checked)) outcome = 'kept-yours';
          else outcome = setChecked(choices[index].node, true) ? 'filled' : 'failed';
        } else if (field.type === 'checkbox') {
          if (!/^(yes|true|checked|on)$/i.test(text.trim())) outcome = 'no-answer';
          else if (el.checked) outcome = 'kept-yours';
          else outcome = setChecked(el, true) ? 'filled' : 'failed';
        } else if (field.type === 'select-one') {
          outcome = el.selectedIndex > 0 && norm(el.value) ? 'kept-yours' : setSelect(el, text);
        } else if (field.type === 'combobox') {
          if (el.tagName === 'SELECT') outcome = el.selectedIndex > 0 ? 'kept-yours' : setSelect(el, text);
          else {
            const selected = comboboxSelection(el);
            outcome = selected ? (V.pickComboboxOption([selected], text) >= 0 ? 'filled' : 'kept-yours') : await setCombobox(el, text);
          }
        } else {
          if (current.filled && norm(el.isContentEditable ? el.textContent : el.value) !== norm(text)) outcome = 'kept-yours';
          else outcome = setText(el, text) ? 'filled' : 'failed';
        }
        if (outcome === 'filled') filled.push({ id: field.id, label: field.label });
        else if (outcome === 'failed') failed.push({ id: field.id, label: field.label });
        else skip(field, outcome);
      } catch (error) {
        // The value went in before the stop (an input handler set it off): say so.
        if (wroteText) filled.push({ id: field.id, label: field.label });
        if (error instanceof SubmitStop) return stop(BLOCKED_SUBMIT, 'submit-blocked');
        if (error instanceof SecurityStop) return stop(SECURITY_CHECK, 'security-check');
        if (error instanceof DeadlineStop) return stop(HOLD_ENDING, 'hold-expiring');
        if (error instanceof PageStop) return stop(filled.length ? PAGE_MOVED : PAGE_CHANGED, 'page-changed');
        failed.push({ id: field.id, label: field.label });
      }
      // Typing or choosing set off the page's own submit (a change handler): stop here.
      if (blockedSubmits > 0) return stop(BLOCKED_SUBMIT, 'submit-blocked');
    }
    return { url: location.href, filled, skipped, failed, refused: [...refusals] };
  }

  // A job posting's company, title and description, for "Save this job". The
  // posting's own JobPosting data first, then the page's heading and main text.
  function posting() {
    const text = node => norm(node?.innerText || node?.textContent || '');
    // An inert document: markup from the page's JSON-LD loads no images and runs no handlers.
    const fromHtml = html => (new DOMParser().parseFromString(String(html || ''), 'text/html').body?.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    let ld = null;
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(script.textContent);
        const list = [].concat(data, data?.['@graph'] || []);
        ld = list.find(item => item && [].concat(item['@type']).includes('JobPosting')) || ld;
      } catch {}
    }
    const meta = name => document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content || '';
    const host = location.hostname.replace(/^www\./, '');
    const company = norm(ld?.hiringOrganization?.name || (typeof ld?.hiringOrganization === 'string' ? ld.hiringOrganization : '') || meta('og:site_name') || host.split('.')[0]);
    const title = norm(ld?.title || text(document.querySelector('h1')) || meta('og:title') || document.title);
    const main = document.querySelector('main, [role="main"], article, #content, .content') || document.body;
    const description = (ld?.description ? fromHtml(ld.description) : (main.innerText || main.textContent || '')).slice(0, 45000);
    return { company: company.slice(0, 200), title: title.slice(0, 300), url: location.href, description };
  }

  // For the service worker: is a security check showing in this frame? Asked of the top
  // frame before an embedded form is filled, so a check around the form stops it too.
  const check = () => ({ url: location.href, top: window === window.top, challenge: securityCheck() });

  // Outlines what is left for the candidate. The outline goes when they get to the field.
  function mark(ids) {
    let first = null, count = 0;
    for (const id of ids || []) {
      const el = document.querySelector(`[data-co-field="${CSS.escape(id)}"]`);
      if (!el) continue;
      const box = ['radio', 'checkbox'].includes(el.type) ? el.closest('fieldset,[role="group"],[role="radiogroup"]') || el.closest('label') || el : el;
      const before = [box.style.outline, box.style.outlineOffset];
      box.style.outline = '2px solid #b23a1e';
      box.style.outlineOffset = '3px';
      box.addEventListener('focusin', () => { [box.style.outline, box.style.outlineOffset] = before; }, { once: true });
      first ||= box; count++;
    }
    first?.scrollIntoView({ block: 'center' });
    return count;
  }

  globalThis.__plainhand = Object.freeze({ read, fill, posting, mark, check });
})();
