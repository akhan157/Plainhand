// Local release checks and one-click in-app Update & Restart for local Plainhand.
// Shared between the top banner (LocalReleaseNotice) and Settings (UpdatesCard).
import { api, extractSessionToken, howToStart, html, Icon, onServerEvent, store, toast, token, update, useEffect, useReducer } from './core.mjs';
import { Spinner } from './components.mjs';

const DISMISSED_RELEASE = 'plainhand.dismissedLocalRelease';
const UPDATED_TO_RELEASE = 'plainhand.updatedToRelease';
const STATUS_POLL_MS = 1500;
const RECONNECT_FAST_MS = 500;
const RECONNECT_SLOW_MS = 2000;
const RESTART_TIMEOUT_MS = 45_000;

export function localReleaseCommand(kind) {
  return kind === 'checkout' ? 'npm run update' : 'plainhand update';
}

const listeners = new Set();
const localState = {
  release: null,
  checking: false,
  checked: false,
  checkError: '',
  starting: false,
  dismissed: false,
  busyError: '',
  job: { state: 'idle' },
  reconnecting: false,
  restartTimedOut: false,
};

let statusPollTimer = null;
let reconnectTimer = null;
let reconnectTimeoutTimer = null;
let eventsSubscribed = false;
let announcedUpdate = false;

function notify() {
  for (const listener of listeners) listener();
}

function readSession(key) {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function writeSession(key, value) {
  try {
    if (value == null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch { /* storage may be disabled */ }
}

function stopStatusPoll() {
  if (statusPollTimer) { clearInterval(statusPollTimer); statusPollTimer = null; }
}

function stopReconnectWatch() {
  if (reconnectTimer) { clearInterval(reconnectTimer); reconnectTimer = null; }
  if (reconnectTimeoutTimer) { clearTimeout(reconnectTimeoutTimer); reconnectTimeoutTimer = null; }
}

function beginRestartWait(targetVersion) {
  stopStatusPoll();
  if (targetVersion) writeSession(UPDATED_TO_RELEASE, String(targetVersion));
  else if (!readSession(UPDATED_TO_RELEASE)) writeSession(UPDATED_TO_RELEASE, localState.release?.latest || 'latest');
  writeSession(DISMISSED_RELEASE, null);
  localState.dismissed = false;
  localState.busyError = '';
  localState.reconnecting = true;
  localState.restartTimedOut = false;
  update({ restarting: true });
  notify();

  if (reconnectTimer || typeof fetch === 'undefined') return;
  const probe = async () => {
    try {
      const response = await fetch('/', { cache: 'no-store' });
      if (!response.ok) return;
      const nextToken = extractSessionToken(await response.text());
      // Only reload once the new server instance is answering (fresh session token).
      if (!nextToken || (token && nextToken === token)) return;
      stopReconnectWatch();
      location.reload();
    } catch { /* server is still restarting */ }
  };
  reconnectTimer = setInterval(probe, RECONNECT_FAST_MS);
  reconnectTimeoutTimer = setTimeout(() => {
    localState.restartTimedOut = true;
    notify();
    if (reconnectTimer) {
      clearInterval(reconnectTimer);
      reconnectTimer = setInterval(probe, RECONNECT_SLOW_MS);
    }
  }, RESTART_TIMEOUT_MS);
}

function startStatusPoll() {
  if (statusPollTimer) return;
  statusPollTimer = setInterval(async () => {
    try {
      const next = await api('update/status');
      applyJobState(next);
    } catch (error) {
      // A dropped connection while updating means the server likely began its restart.
      if (!error.status && localState.job.state === 'updating') {
        beginRestartWait(localState.job.targetVersion || localState.release?.latest);
      }
    }
  }, STATUS_POLL_MS);
}

function applyJobState(next) {
  if (!next || typeof next !== 'object' || !next.state) return;
  const prevState = localState.job.state;
  localState.job = next;
  if (next.state === 'updating') {
    localState.busyError = '';
    localState.dismissed = false;
    startStatusPoll();
  } else if (next.state === 'restarting') {
    beginRestartWait(next.version || localState.release?.latest);
    return;
  } else if (next.state === 'current') {
    stopStatusPoll();
    if (localState.release) {
      localState.release = { ...localState.release, updateAvailable: false, ...(next.version ? { version: next.version } : {}) };
    }
    if (prevState === 'updating') toast(next.message || 'You already have the latest local release.');
  } else if (next.state === 'failed') {
    stopStatusPoll();
    stopReconnectWatch();
    localState.reconnecting = false;
    localState.restartTimedOut = false;
    if (store.restarting) update({ restarting: false });
  } else if (next.state === 'idle') {
    stopStatusPoll();
  }
  notify();
}

function ensureEvents() {
  if (eventsSubscribed) return;
  eventsSubscribed = true;
  onServerEvent((name, data) => {
    if (name === 'update.status') applyJobState(data);
  });
}

function announceCompletedUpdate() {
  if (announcedUpdate) return;
  announcedUpdate = true;
  const updatedTo = readSession(UPDATED_TO_RELEASE);
  if (!updatedTo) return;
  writeSession(UPDATED_TO_RELEASE, null);
  writeSession(DISMISSED_RELEASE, null);
  const clean = updatedTo === 'latest' ? '' : updatedTo.replace(/^v/, '');
  toast(clean ? `Updated to Plainhand ${clean}.` : 'Plainhand updated and restarted.');
}

export async function syncLocalUpdateStatus() {
  ensureEvents();
  try {
    const status = await api('update/status');
    if (status && status.state && status.state !== 'idle') applyJobState(status);
  } catch { /* quiet if unsupported or offline */ }
}

export async function checkLocalRelease({ force = false, silent = false } = {}) {
  ensureEvents();
  localState.checking = true;
  localState.checkError = '';
  notify();
  try {
    const info = await api('update/check', undefined, force ? { 'X-Plainhand-Check-Force': '1' } : {});
    localState.release = info || null;
    localState.checked = true;
    localState.dismissed = Boolean(info?.latest && readSession(DISMISSED_RELEASE) === info.latest);
    return info;
  } catch {
    if (!silent) localState.checkError = 'Could not check for updates. Try again later.';
    return null;
  } finally {
    localState.checking = false;
    notify();
  }
}

export async function startLocalUpdate() {
  ensureEvents();
  if (localState.starting || localState.job.state === 'updating' || localState.job.state === 'restarting' || localState.reconnecting) return;
  localState.starting = true;
  localState.busyError = '';
  notify();
  try {
    const status = await api('update/apply', {});
    applyJobState(status);
  } catch (error) {
    localState.busyError = error.message || 'Could not start the update. Try again.';
    toast(localState.busyError, true);
    notify();
  } finally {
    localState.starting = false;
    notify();
  }
}

export function dismissLocalRelease() {
  if (localState.release?.latest) writeSession(DISMISSED_RELEASE, localState.release.latest);
  localState.dismissed = true;
  localState.busyError = '';
  notify();
}

export function clearLocalUpdateError() {
  localState.busyError = '';
  if (localState.job.state === 'failed') localState.job = { state: 'idle' };
  notify();
}

export function useLocalRelease() {
  const [, force] = useReducer(n => n + 1, 0);
  useEffect(() => {
    ensureEvents();
    listeners.add(force);
    return () => listeners.delete(force);
  }, []);
  return localState;
}

export function LocalReleaseNotice({ checkOnMount = true } = {}) {
  const state = useLocalRelease();
  useEffect(() => {
    announceCompletedUpdate();
    syncLocalUpdateStatus();
    if (checkOnMount) checkLocalRelease({ silent: true });
  }, [checkOnMount]);

  const { release, job, starting, dismissed, busyError, reconnecting, restartTimedOut } = state;
  const targetLabel = (job.version || job.targetVersion || release?.latest || '').replace(/^v/, '');

  if (reconnecting || job.state === 'restarting') {
    if (restartTimedOut) {
      return html`<section class="update-banner tone-warn" aria-label="Local release update">
        <${Icon} name="alert" />
        <span role="alert"><strong>Plainhand is taking longer than expected to come back.</strong> Your saved work is safe. ${howToStart()} This page reconnects by itself once Plainhand is running.</span>
      </section>`;
    }
    return html`<section class="update-banner" aria-label="Local release update">
      <${Spinner} />
      <span role="status"><strong>Restarting Plainhand${targetLabel ? ` (${targetLabel})` : ''}…</strong> This page will reload by itself in a moment.</span>
    </section>`;
  }

  if (job.state === 'updating') {
    return html`<section class="update-banner" aria-label="Local release update">
      <${Spinner} />
      <span role="status"><strong>Updating Plainhand${targetLabel ? ` to ${targetLabel}` : ''}…</strong> ${job.step || 'Downloading and installing the new release…'} Keep this page open.</span>
    </section>`;
  }

  if (job.state === 'failed') {
    return html`<section class="update-banner tone-warn" aria-label="Local release update">
      <${Icon} name="alert" />
      <span role="alert"><strong>Update did not finish.</strong> ${job.error}</span>
      <div class="update-actions">
        <button type="button" class="button small primary" disabled=${starting} onClick=${startLocalUpdate}>Try again</button>
        <button type="button" class="button small" onClick=${() => { clearLocalUpdateError(); document.getElementById('main')?.focus({ preventScroll: true }); }}>Dismiss</button>
      </div>
    </section>`;
  }

  if (!checkOnMount && !busyError) return null;
  if (!release?.updateAvailable || !release.latest || (dismissed && !busyError)) return null;

  const dismiss = () => {
    dismissLocalRelease();
    document.getElementById('main')?.focus({ preventScroll: true });
  };

  if (busyError) {
    return html`<section class="update-banner tone-warn" aria-label="Local release update">
      <${Icon} name="alert" />
      <span role="alert">${busyError}</span>
      <div class="update-actions">
        <button type="button" class="button small primary" disabled=${starting} onClick=${startLocalUpdate}>Try again</button>
        <button type="button" class="button small" onClick=${dismiss}>Later</button>
      </div>
    </section>`;
  }

  return html`<section class="update-banner" aria-label="Local release update">
    <${Icon} name="refresh" />
    <span role="status"><strong>Plainhand ${release.latest.replace(/^v/, '')} is available.</strong> Your saved work is kept.</span>
    <div class="update-actions">
      <button type="button" class="button small primary" disabled=${starting} onClick=${startLocalUpdate}>${starting ? 'Starting…' : 'Update & restart'}</button>
      <button type="button" class="button small" onClick=${dismiss}>Later</button>
    </div>
  </section>`;
}
