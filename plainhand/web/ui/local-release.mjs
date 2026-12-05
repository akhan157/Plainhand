import { api, html, Icon, useEffect, useState } from './core.mjs';

const DISMISSED_RELEASE = 'plainhand.dismissedLocalRelease';

export function localReleaseCommand(kind) {
  return kind === 'checkout' ? 'npm run update' : 'plainhand update';
}

export function LocalReleaseNotice() {
  const [release, setRelease] = useState(null);
  useEffect(() => {
    let active = true;
    api('update/check').then(info => {
      if (!active || !info?.updateAvailable || !info.latest) return;
      try {
        if (sessionStorage.getItem(DISMISSED_RELEASE) === info.latest) return;
      } catch { /* the browser may have disabled storage */ }
      setRelease(info);
    }).catch(() => { /* keep startup quiet when the release feed is unavailable */ });
    return () => { active = false; };
  }, []);
  if (!release) return null;
  const dismiss = () => {
    try { sessionStorage.setItem(DISMISSED_RELEASE, release.latest); } catch { /* storage disabled */ }
    setRelease(null);
    document.getElementById('main')?.focus({ preventScroll: true });
  };
  return html`<section class="update-banner" aria-label="Local release update">
    <${Icon} name="refresh" />
    <span role="status"><strong>Plainhand ${release.latest.replace(/^v/, '')} is available.</strong> Finish your work, run <code>${localReleaseCommand(release.kind)}</code>, then restart Plainhand.</span>
    <button type="button" class="button small" onClick=${dismiss}>Later</button>
  </section>`;
}
