// Supplement the outbound-write guard with a DOM interlock. This catches a
// next-looking button whose handler calls submit()/requestSubmit(). The network
// guard remains the independent boundary against direct scripted requests.
const policies = new WeakMap();
// Shown inside the employer's page when the interlock stops a submit the person
// probably meant (their own click). Plainhand never sends anything itself; this only
// explains why nothing happened. Closed shadow root: page scripts and Plainhand's own
// form reading never see it, and it has no controls to click.
export const HOLD_NOTICE = 'Plainhand is holding this form so it can’t be sent by accident. Go back to Plainhand, press “Take over the browser”, then submit here.';
// Runs in the page, at document start (init script) and on a page that is already open
// (a host added later). Idempotent: one listener, one set of patched methods.
function interlock([allowed, notice]) {
  if (!allowed.some(host => location.hostname === host || location.hostname.endsWith('.' + host))) return;
  if (window.__plainhandInterlock) return;
  window.__plainhandInterlock = true;
  // A release requested before this script ran (a frame that loads after the handoff)
  // wins; before any handoff nothing sets it, so every frame starts guarded.
  window.__plainhandBlockSubmission = window.__plainhandWanted === undefined ? true : window.__plainhandWanted;
  window.__plainhandHeld = 0;
  let timer = 0;
  const hold = () => {
    window.__plainhandHeld++;
    try {
      if (window !== window.top) return;
      let host = document.getElementById('plainhand-hold-notice');
      if (!host) {
        host = document.createElement('div');
        host.id = 'plainhand-hold-notice';
        host.style.cssText = 'all:initial;position:fixed;left:0;right:0;top:0;z-index:2147483647;pointer-events:none';
        const root = host.attachShadow({ mode: 'closed' });
        const box = document.createElement('div');
        box.setAttribute('role', 'status');
        box.style.cssText = 'margin:12px auto;max-width:640px;padding:14px 18px;background:#1f3a2b;color:#fff;font:16px/1.45 system-ui,Arial,sans-serif;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.35)';
        box.textContent = notice;
        root.append(box);
        (document.documentElement || document.body).append(host);
      }
      host.style.display = 'block';
      clearTimeout(timer);
      timer = setTimeout(() => { host.style.display = 'none'; }, 15000);
    } catch {}
  };
  // A submit that a person's gesture started (a click or Enter, just now) is worth
  // explaining; a page script quietly calling submit() on its own is not.
  let gestureAt = 0;
  const gesture = event => { if (event.isTrusted && (event.type === 'click' || event.key === 'Enter')) gestureAt = Date.now(); };
  document.addEventListener('click', gesture, true);
  document.addEventListener('keydown', gesture, true);
  const humanLike = () => Date.now() - gestureAt < 1500;
  document.addEventListener('submit', event => {
    if (event.isTrusted) window.__plainhandSubmitAt = Date.now();
    if (window.__plainhandBlockSubmission) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (humanLike()) hold();
    }
  }, true);
  for (const method of ['submit', 'requestSubmit']) {
    const original = HTMLFormElement.prototype[method];
    HTMLFormElement.prototype[method] = function (...args) {
      if (window.__plainhandBlockSubmission) { if (humanLike()) hold(); return; }
      return original.apply(this, args);
    };
  }
  // For a control whose handler sends with fetch() and never submits a form: the network
  // guard refuses the request and calls this so the person is told why.
  window.__plainhandHold = () => { if (humanLike()) hold(); };
}
const blockSubmissionOn = (context, hosts) => context.addInitScript(interlock, [hosts, HOLD_NOTICE]);
// Later documents in any frame read this at creation, so a frame that navigates after the
// guard changed starts in the current state, not in a stale one.
const wantBlocking = enabled => { window.__plainhandWanted = enabled; if (window.__plainhandInterlock) window.__plainhandBlockSubmission = enabled; };
export async function setSubmissionGuard(context, enabled, hosts) {
  let policy = policies.get(context);
  if (!policy) {
    policy = { enabled, hosts: [...hosts] }; policies.set(context, policy);
    await blockSubmissionOn(context, policy.hosts);
    const watch = page => {
      page.on('domcontentloaded', () => updatePage(page, policy).catch(() => {}));
      // An embedded ATS form that moves to its next step after the handoff is a new
      // document in a frame; the main frame's load event does not cover it.
      page.on('framenavigated', frame => updateFrame(frame, policy).catch(() => {}));
    };
    for (const page of context.pages()) watch(page);
    context.on('page', watch);
  } else {
    // A host added later (the employer's careers site a board link redirected to) gets
    // the same interlock on every page loaded from now on.
    const added = hosts.filter(host => !policy.hosts.includes(host));
    if (added.length) { policy.hosts.push(...added); await blockSubmissionOn(context, added); }
  }
  policy.enabled = enabled;
  await context.addInitScript(wantBlocking, enabled);
  for (const page of context.pages()) await updatePage(page, policy);
}
async function updateFrame(frame, policy) {
  try {
    const hostname = new URL(frame.url()).hostname;
    if (policy.hosts.some(host => hostname === host || hostname.endsWith('.' + host))) {
      await frame.evaluate(interlock, [policy.hosts, HOLD_NOTICE]);
      await frame.evaluate(enabled => { window.__plainhandWanted = enabled; window.__plainhandBlockSubmission = enabled; }, policy.enabled);
    }
  } catch {}
}
async function updatePage(page, policy) {
  for (const frame of page.frames()) await updateFrame(frame, policy);
}
// Called when the network guard refuses a write while the guard is on: if the person's own
// click started it, say so in the page. Never sends or retries anything.
export function notifyHeld(request) {
  try { request.frame().evaluate(() => window.__plainhandHold && window.__plainhandHold()).catch(() => {}); } catch {}
}
