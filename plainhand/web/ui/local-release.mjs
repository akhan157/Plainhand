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

const cleanVersion = value => String(value || '').trim().replace(/^v/, '');

export function compareReleaseVersions(a, b) {
  const parse = value => cleanVersion(value).split(/[.+-]/).map(part => Number(part) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff) return diff;
  }
  return 0;
}

// What to tell the candidate after the page reloads onto a restarted server, judged by
// the version that is actually running, never by the version the update aimed for.
export function completedUpdateMessage({ target, previous, actual }) {
  const want = target && target !== 'latest' ? cleanVersion(target) : '';
  const was = previous ? cleanVersion(previous) : '';
  const now = actual ? cleanVersion(actual) : '';
  if (!now) {
    return { ok: true, text: 'Plainhand restarted.' };
  }
  const reachedTarget = want ? compareReleaseVersions(now, want) >= 0 : false;
  const movedForward = was ? compareReleaseVersions(now, was) > 0 : false;
  if (reachedTarget || movedForward || (!want && !was)) {
    return { ok: true, text: `Updated to Plainhand ${now}.` };
  }
  return {
    ok: false,
    text: `Plainhand restarted, but it is still running ${now}${want ? `, not ${want}` : ''}. Your saved work is safe. Try Update & restart again, or run plainhand update in Terminal.`,
  };
}

// Stored before the restart: { target, previous } (an older page stored the target alone).
export function parseUpdatedTo(raw) {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object') return { target: value.target || null, previous: value.previous || null };
  } catch { /* plain target string */ }
  return { target: raw, previous: null };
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
  // What the last restart reported (restart-error.json via /api/update/status).
  restartError: null,
};

let statusPollTimer = null;
let reconnectTimer = null;
let reconnectTimeoutTimer = null;
let reconnectActive = false;
let reconnectDelay = RECONNECT_FAST_MS;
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
  reconnectActive = false;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (reconnectTimeoutTimer) { clearTimeout(reconnectTimeoutTimer); reconnectTimeoutTimer = null; }
}

// The same server answered after all: the update never restarted it (it failed, or the
// connection only dropped). Leave restart-waiting and show what the server says.
async function recoverFromSameServer() {
  let status = null;
  try { status = await api('update/status'); } catch { return false; }
  noteRestartError(status);
  if (!status?.state || status.state === 'restarting') return false;
  stopReconnectWatch();
  writeSession(UPDATED_TO_RELEASE, null);
  localState.reconnecting = false;
  localState.restartTimedOut = false;
  if (store.restarting) update({ restarting: false });
  if (status.state === 'idle' && localState.job.state === 'updating') {
    localState.job = { state: 'idle' };
    notify();
    return true;
  }
  applyJobState(status);
  notify();
  return true;
}

// One probe at a time: the next one is scheduled only after the previous one finished,
// so a slow server never piles up overlapping requests.
export async function probeRestart({ fetchImpl = typeof fetch === 'undefined' ? null : fetch, currentToken = token, reload = () => location.reload(), recover = recoverFromSameServer } = {}) {
  if (!fetchImpl) return 'unavailable';
  // The whole exchange, body included, is inside the try: a server going down mid-answer
  // (its body cut off while it restarts) is "down" for this probe, never an error that
  // ends the retry loop.
  let nextToken;
  try {
    const response = await fetchImpl('/', { cache: 'no-store' });
    if (!response?.ok) return 'down';
    nextToken = extractSessionToken(await response.text());
  } catch { return 'down'; }
  if (!nextToken) return 'down';
  if (currentToken && nextToken === currentToken) {
    return (await recover()) ? 'recovered' : 'same';
  }
  reload();
  return 'reloaded';
}

function scheduleProbe() {
  if (!reconnectActive) return;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (!reconnectActive) return;
    let outcome = 'down';
    try { outcome = await probeRestart(); } catch { /* keep trying */ }
    if (outcome === 'reloaded' || outcome === 'recovered') { stopReconnectWatch(); return; }
    scheduleProbe();
  }, reconnectDelay);
}

function beginRestartWait(targetVersion) {
  stopStatusPoll();
  const previous = localState.release?.version || null;
  const target = targetVersion ? String(targetVersion) : (parseUpdatedTo(readSession(UPDATED_TO_RELEASE))?.target || localState.release?.latest || 'latest');
  writeSession(UPDATED_TO_RELEASE, JSON.stringify({ target, previous }));
  writeSession(DISMISSED_RELEASE, null);
  localState.dismissed = false;
  localState.busyError = '';
  localState.reconnecting = true;
  localState.restartTimedOut = false;
  update({ restarting: true });
  notify();

  if (reconnectActive || typeof fetch === 'undefined') return;
  reconnectActive = true;
  reconnectDelay = RECONNECT_FAST_MS;
  scheduleProbe();
  reconnectTimeoutTimer = setTimeout(() => {
    localState.restartTimedOut = true;
    reconnectDelay = RECONNECT_SLOW_MS;
    notify();
  }, RESTART_TIMEOUT_MS);
}

function startStatusPoll() {
  if (statusPollTimer) return;
  let polling = false;
  statusPollTimer = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const next = await api('update/status');
      applyJobState(next);
    } catch (error) {
      // A dropped connection while updating means the server likely began its restart.
      // If it did not, the restart probe sees the same server and recovers.
      if (!error.status && localState.job.state === 'updating') {
        beginRestartWait(localState.job.targetVersion || localState.release?.latest);
      }
    } finally {
      polling = false;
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

async function announceCompletedUpdate() {
  if (announcedUpdate) return;
  announcedUpdate = true;
  const updatedTo = parseUpdatedTo(readSession(UPDATED_TO_RELEASE));
  if (!updatedTo) return;
  writeSession(UPDATED_TO_RELEASE, null);
  writeSession(DISMISSED_RELEASE, null);
  // Ask the server that is running now which version it is.
  let actual = null;
  try { actual = (await api('update/check'))?.version || null; } catch { /* unknown */ }
  const message = completedUpdateMessage({ ...updatedTo, actual });
  toast(message.text, !message.ok);
}

function noteRestartError(status) {
  if (!status || typeof status !== 'object' || !('restartError' in status)) return;
  const next = status.restartError && typeof status.restartError.error === 'string' ? status.restartError : null;
  if (JSON.stringify(next) === JSON.stringify(localState.restartError)) return;
  localState.restartError = next;
  notify();
}

export async function syncLocalUpdateStatus() {
  ensureEvents();
  try {
    const status = await api('update/status');
    noteRestartError(status);
    if (status && status.state && status.state !== 'idle') applyJobState(status);
  } catch { /* quiet if unsupported or offline */ }
}

// Clears the stored restart error or warning once the person has read it.
export async function dismissRestartError() {
  localState.restartError = null;
  notify();
  try { await api('update/restart-error/dismiss', {}); } catch { /* shown again next time */ }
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

  const { release, job, starting, dismissed, busyError, reconnecting, restartTimedOut, restartError } = state;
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

  // The last restart did not go as planned. An error means Plainhand did not come back
  // by itself (this page is open, so it was started again since); a warning means it came
  // back on another version than the update installed.
  if (restartError) {
    const warning = restartError.kind === 'warning';
    return html`<section class="update-banner tone-warn" aria-label="Last restart">
      <${Icon} name="alert" />
      <span role="alert"><strong>${warning ? 'Plainhand restarted, but not on the expected version.' : 'The last update could not restart Plainhand by itself.'}</strong> ${restartError.error} Your saved work is safe.${restartError.log ? ` Details are in ${restartError.log}.` : ''}</span>
      <div class="update-actions">
        ${warning || release?.updateAvailable ? html`<button type="button" class="button small primary" disabled=${starting} onClick=${async () => { await dismissRestartError(); startLocalUpdate(); }}>Try the update again</button>` : null}
        <button type="button" class="button small" onClick=${() => { dismissRestartError(); document.getElementById('main')?.focus({ preventScroll: true }); }}>Dismiss</button>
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
