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

// Which chat app a connector client is, from the addresses its sign-in may return to.
// A client chooses its own display name, so the name is never trusted: only Claude's own
// callback hosts make a client "claude". Anything else is "chatgpt" or "other".
const CLAUDE_HOSTS = ['claude.ai', 'claude.com'];
const CHATGPT_HOSTS = ['chatgpt.com', 'chat.openai.com', 'openai.com'];
export function clientKind(redirectUris = []) {
  const hosts = (Array.isArray(redirectUris) ? redirectUris : []).map(uri => { try { const url = new URL(uri); return url.protocol === 'https:' ? url.hostname.toLowerCase() : ''; } catch { return ''; } });
  const all = list => hosts.length > 0 && hosts.every(host => list.includes(host));
  return all(CLAUDE_HOSTS) ? 'claude' : all(CHATGPT_HOSTS) ? 'chatgpt' : 'other';
}
const KINDS = ['claude', 'chatgpt', 'other'];

// The "seen" marker: written only by the authenticated MCP endpoint (never by the UI) when
// a chat app lists or calls Plainhand's tools, so the website can say "Connected" by itself.
// It records no workspace content, only when, and which kind of client, per kind:
//   firstSeenAt  first authenticated tools request (connecting the connector does this)
//   lastSeenAt   latest one, refreshed at most every SEEN_REFRESH_MS
//   firstToolAt  first tool call
//   lastOkAt     latest tool call that finished without an error (a real step done)
// The top-level fields are the newest of any kind, for older readers.
export const CONNECTION_SEEN_PATH = 'data/plainhand/connection-seen.json';
export const SEEN_REFRESH_MS = 5 * 60 * 1000;
// Older than this, a green "Connected" would be a guess: Claude may have been disconnected.
export const CONNECTION_STALE_MS = 14 * 24 * 60 * 60 * 1000;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const entry = marker => {
  const firstSeenAt = iso(marker?.firstSeenAt);
  if (!firstSeenAt) return null;
  return { firstSeenAt, lastSeenAt: iso(marker.lastSeenAt) || firstSeenAt, firstToolAt: iso(marker.firstToolAt), lastToolAt: iso(marker.lastToolAt), lastOkAt: iso(marker.lastOkAt),
    clientId: typeof marker.clientId === 'string' ? marker.clientId.slice(0, 500) : null };
};
async function readSeen(workspace) {
  const text = await workspace.read(CONNECTION_SEEN_PATH);
  if (!text || text.length > 8192) return null;
  let marker;
  try { marker = JSON.parse(text); } catch { return null; }
  const top = entry(marker);
  if (!top) return null;
  const clients = {};
  for (const kind of KINDS) { const item = entry(marker.clients?.[kind]); if (item) clients[kind] = item; }
  return { ...top, clients, legacy: !marker.clients };
}
// What the website shows. `grants` (from oauth.listGrants, each with a `kind`) says which
// clients still hold access; without it, access is unknown (null), never assumed.
//   claude   Claude's own contact record plus `active`, or null if Claude never reached Plainhand
//   others   other kinds of client that did ({ kind, lastSeenAt }); they never count as Claude
//   unknown  contact from before clients were told apart; the person checks again
// Null means Plainhand has never heard from a chat app.
export async function readConnection(workspace, { grants = null } = {}) {
  const seen = await readSeen(workspace);
  const active = kind => Array.isArray(grants) ? grants.some(grant => grant.kind === kind) : null;
  if (seen) {
    const { clients, legacy, ...top } = seen;
    const others = KINDS.filter(kind => kind !== 'claude' && clients[kind]).map(kind => ({ kind, lastSeenAt: clients[kind].lastSeenAt, active: active(kind) }));
    return { ...top, claude: clients.claude ? { ...clients.claude, active: active('claude') } : null, others, unknown: legacy ? { lastSeenAt: top.lastSeenAt } : null };
  }
  const check = await readConnectionCheck(workspace);
  if (check?.read === true) return { firstSeenAt: check.checkedAt, lastSeenAt: check.checkedAt, firstToolAt: check.checkedAt, lastToolAt: check.checkedAt, clientId: check.clientId, claude: null, others: [], unknown: { lastSeenAt: check.checkedAt } };
  return null;
}
// Best effort: a failure here must never fail the chat's request. Writes only when something
// new happened (first contact of this kind, first tool call, a step that finished) or the
// last write is older than SEEN_REFRESH_MS.
export async function recordConnectionSeen(workspace, { tool = false, ok = false, clientId = null, kind = 'other', now = Date.now() } = {}) {
  try {
    if (!KINDS.includes(kind)) kind = 'other';
    const prev = await readSeen(workspace), at = new Date(now).toISOString();
    const mine = prev?.clients?.[kind] || null;
    const old = value => !value || now - Date.parse(value) >= SEEN_REFRESH_MS;
    const news = !mine || (tool && !mine.firstToolAt) || (ok && old(mine.lastOkAt)) || old(mine.lastSeenAt);
    if (!news) return false;
    const next = {
      firstSeenAt: mine?.firstSeenAt || at, lastSeenAt: at,
      firstToolAt: mine?.firstToolAt || (tool ? at : null), lastToolAt: tool ? at : mine?.lastToolAt || null,
      lastOkAt: ok ? at : mine?.lastOkAt || null, clientId: clientId || mine?.clientId || null,
    };
    const clients = { ...(prev?.clients || {}), [kind]: next };
    await workspace.write(CONNECTION_SEEN_PATH, JSON.stringify({
      firstSeenAt: prev?.firstSeenAt || at, lastSeenAt: at,
      firstToolAt: prev?.firstToolAt || next.firstToolAt, lastToolAt: next.lastToolAt || prev?.lastToolAt || null,
      clientId: next.clientId, clients,
    }) + '\n');
    return true;
  } catch { return false; }
}
