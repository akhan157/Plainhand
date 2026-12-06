// Supplement the outbound-write guard with a DOM interlock. This catches a
// next-looking button whose handler calls submit()/requestSubmit(). The network
// guard remains the independent boundary against direct scripted requests.
const policies = new WeakMap();
// Runs in the page, at document start (init script) and on a page that is already open
// (a host added later). Idempotent: one listener, one set of patched methods.
function interlock(allowed) {
  if (!allowed.some(host => location.hostname === host || location.hostname.endsWith('.' + host))) return;
  if (window.__plainhandInterlock) return;
  window.__plainhandInterlock = true;
  window.__plainhandBlockSubmission = true;
  document.addEventListener('submit', event => {
    if (window.__plainhandBlockSubmission) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  for (const method of ['submit', 'requestSubmit']) {
    const original = HTMLFormElement.prototype[method];
    HTMLFormElement.prototype[method] = function (...args) {
      if (window.__plainhandBlockSubmission) return;
      return original.apply(this, args);
    };
  }
}
const blockSubmissionOn = (context, hosts) => context.addInitScript(interlock, hosts);
export async function setSubmissionGuard(context, enabled, hosts) {
  let policy = policies.get(context);
  if (!policy) {
    policy = { enabled, hosts: [...hosts] }; policies.set(context, policy);
    await blockSubmissionOn(context, policy.hosts);
    context.on('page', page => page.on('domcontentloaded', () => updatePage(page, policy).catch(() => {})));
  } else {
    // A host added later (the employer's careers site a board link redirected to) gets
    // the same interlock on every page loaded from now on.
    const added = hosts.filter(host => !policy.hosts.includes(host));
    if (added.length) { policy.hosts.push(...added); await blockSubmissionOn(context, added); }
  }
  policy.enabled = enabled;
  for (const page of context.pages()) await updatePage(page, policy);
}
async function updatePage(page, policy) {
  for (const frame of page.frames()) {
    try {
      const hostname = new URL(frame.url()).hostname;
      if (policy.hosts.some(host => hostname === host || hostname.endsWith('.' + host))) {
        await frame.evaluate(interlock, policy.hosts);
        await frame.evaluate(enabled => { window.__plainhandBlockSubmission = enabled; }, policy.enabled);
      }
    } catch {}
  }
}
