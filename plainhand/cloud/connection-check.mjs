// Written exclusively by the authenticated MCP check_connection tool, never by the UI.
export const CONNECTION_CHECK_PATH = 'data/plainhand/connection-check.json';
export async function readConnectionCheck(workspace) {
  const text = await workspace.read(CONNECTION_CHECK_PATH);
  if (!text || text.length > 4096) return null;
  let marker;
  try { marker = JSON.parse(text); } catch { return null; }
  if (!marker || typeof marker.checkedAt !== 'string' || !Number.isFinite(Date.parse(marker.checkedAt)) || typeof marker.read !== 'boolean' || typeof marker.write !== 'boolean') return null;
  return { checkedAt: marker.checkedAt, read: marker.read, write: marker.write,
    provider: typeof marker.provider === 'string' ? marker.provider.slice(0, 100) : null,
    clientId: typeof marker.clientId === 'string' ? marker.clientId.slice(0, 500) : null };
}

// The "seen" marker: written only by the authenticated MCP endpoint (never by the UI) the
// first time a chat app lists or calls Plainhand's tools, so the website can say
// "Connected" by itself. It records no workspace content, only when and which client.
//   firstSeenAt  first authenticated tools request (connecting the connector does this)
//   lastSeenAt   latest one, refreshed at most every SEEN_REFRESH_MS
//   firstToolAt  first real tool call (the chat actually used Plainhand)
//   lastToolAt   latest tool call, refreshed on the same schedule
export const CONNECTION_SEEN_PATH = 'data/plainhand/connection-seen.json';
export const SEEN_REFRESH_MS = 5 * 60 * 1000;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
async function readSeen(workspace) {
  const text = await workspace.read(CONNECTION_SEEN_PATH);
  if (!text || text.length > 4096) return null;
  let marker;
  try { marker = JSON.parse(text); } catch { return null; }
  const firstSeenAt = iso(marker?.firstSeenAt);
  if (!firstSeenAt) return null;
  return { firstSeenAt, lastSeenAt: iso(marker.lastSeenAt) || firstSeenAt, firstToolAt: iso(marker.firstToolAt), lastToolAt: iso(marker.lastToolAt),
    clientId: typeof marker.clientId === 'string' ? marker.clientId.slice(0, 500) : null };
}
// What the website shows: the seen marker, or an older passing connection check from before
// the seen marker existed. Null means Plainhand has never heard from a chat app.
export async function readConnection(workspace) {
  const seen = await readSeen(workspace);
  if (seen) return seen;
  const check = await readConnectionCheck(workspace);
  if (check?.read === true) return { firstSeenAt: check.checkedAt, lastSeenAt: check.checkedAt, firstToolAt: check.checkedAt, lastToolAt: check.checkedAt, clientId: check.clientId };
  return null;
}
// Best effort: a failure here must never fail the chat's request. Writes only when something
// new happened (first contact, first tool call) or the last write is older than SEEN_REFRESH_MS.
export async function recordConnectionSeen(workspace, { tool = false, clientId = null, now = Date.now() } = {}) {
  try {
    const prev = await readSeen(workspace), at = new Date(now).toISOString();
    const stale = prev && now - Date.parse(prev.lastSeenAt) >= SEEN_REFRESH_MS;
    if (prev && !stale && !(tool && !prev.firstToolAt)) return false;
    await workspace.write(CONNECTION_SEEN_PATH, JSON.stringify({
      firstSeenAt: prev?.firstSeenAt || at, lastSeenAt: at,
      firstToolAt: prev?.firstToolAt || (tool ? at : null), lastToolAt: tool ? at : prev?.lastToolAt || null,
      clientId: clientId || prev?.clientId || null,
    }) + '\n');
    return true;
  } catch { return false; }
}
