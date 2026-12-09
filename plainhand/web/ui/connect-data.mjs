// Documentation checked, NOT real-account coverage. Review monthly and after menu changes.
export const setupCoverage = {
  checkedAt: '2026-12-08', reviewDueAt: '2027-01-08', accountStatus: 'unverified', screenshots: { status: 'pending', assets: [] },
  chatgpt: {
    source: 'https://developers.openai.com/api/docs/guides/custom-mcp-server',
    plans: ['Free', 'Go', 'Plus', 'Pro', 'Work or school'],
    coverage: Object.fromEntries(['Free', 'Go', 'Plus', 'Pro', 'Work or school'].map(plan => [plan, { status: 'unverified', checkedAt: '2026-11-05', note: ['Free', 'Go'].includes(plan) ? 'Availability unconfirmed; no account test.' : 'No real-account test.' }])),
    steps: [
      { title: 'Open Plugins', text: 'On a computer, open ChatGPT Plugins.', link: 'https://chatgpt.com/plugins' },
      { title: 'Add a server', text: 'Choose +, then Add custom MCP server. If this is missing, ask your workspace admin.' },
      { title: 'Name it Plainhand', text: 'Enter Plainhand as the name.' },
      { title: 'Paste the Plainhand link', text: 'Under Connection, paste this Server URL.', copy: 'url' },
      { title: 'Choose OAuth', text: 'Select OAuth for authentication.' },
      { title: 'Review the warning', text: 'Read the permissions and warning. Continue only if you trust Plainhand; select I understand and want to continue.' },
      { title: 'Create the plugin', text: 'Choose Create as a plugin.' },
      { title: 'Install Plainhand', text: 'Find Plainhand in your plugins and choose Install.' },
      { title: 'Sign in to Plainhand', text: 'Use the same Plainhand account as this website.' },
      { title: 'Allow the connection', text: 'Review access and choose Allow. Saving actions may ask for approval in chat; review what will be saved before allowing them.' },
    ],
  },
  // Claude, checked 2026-12-08 against Anthropic's help pages (see the PR for quotes):
  //  - Free, Pro, Max, Ultra, Team and Enterprise can use custom connectors; Free is limited to one.
  //  - Individuals: Customize > Connectors, + Add (or +), Add custom connector. Team/Enterprise:
  //    an Owner adds it first under Organization settings > Connectors; members then Connect.
  //  - Per chat: the + button at the lower left, then Connectors, then the toggle.
  //  - Connectors added on the web or desktop appear in the iOS and Android apps at the next sign-in.
  //  - https://claude.ai/new?q=<text> fills the message box (observed, not documented; never sent by itself).
  claude: {
    source: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
    allowanceSource: 'https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities',
    plans: ['Free', 'Pro', 'Max', 'Ultra', 'Team', 'Enterprise'],
    coverage: Object.fromEntries(['Free', 'Pro', 'Max', 'Ultra', 'Team', 'Enterprise'].map(plan => [plan, { status: 'unverified', checkedAt: '2026-12-08', note: 'Documentation checked; no real-account test.' }])),
    // The whole Connect Claude page: three steps, in the words Claude's own screens use.
    steps: [
      { title: 'Copy this link', text: 'It is Plainhand’s address. You will paste it into Claude in the next step.', copy: 'url' },
      { title: 'Add it in Claude', text: 'Open Claude on a computer. Click Customize, then Connectors. Click +, then Add custom connector. Type Plainhand as the name, paste the link, and click Add.', link: 'https://claude.ai' },
      { title: 'Connect and sign in', text: 'Next to Plainhand, click Connect. Sign in to Plainhand with the same account as this page, then click Allow. This page will say Connected by itself.' },
    ],
  },
};

// Claude's own words for the things people get stuck on. Each is shown under
// "Something not working?" and the first two also open by themselves after a wait.
export const CLAUDE_PROBLEMS = [
  { id: 'no-button', title: 'I can’t find “Add custom connector”', body: [
    'Use Claude on a computer (claude.ai or the desktop app): click Customize, then Connectors, then +. The phone apps can’t add a custom connector yet.',
    'On the Free plan, Claude allows one custom connector. If you already have one, remove it (Customize → Connectors → Disconnect) or upgrade to Pro or Max.',
    'On a Team or Enterprise plan, an Owner has to turn custom connectors on first (Organization settings → Connectors). Use “Using Claude through work?” below to send them the details.',
  ] },
  { id: 'cannot-reach', title: 'Claude says it can’t connect to Plainhand', body: [
    'Check the link you pasted. It must be exactly the one in the box above, ending in /mcp, with no spaces before or after it.',
    'When Claude shows the Plainhand sign-in page, sign in with the same account you use on this page, then click Allow.',
  ] },
  { id: 'not-in-chat', title: 'It says Connected, but Claude can’t find Plainhand in my chat', body: [
    'Start a new chat. Click the + at the lower left of the message box, then Connectors, and turn Plainhand on. Claude only uses connectors that are switched on for that chat.',
    'If Plainhand isn’t in that list, go to Customize → Connectors and click Connect next to it.',
  ] },
  { id: 'signed-out', title: 'Claude says Plainhand needs me to sign in again', body: [
    'Go to Customize → Connectors, click Plainhand, then Connect, and sign in to Plainhand again. Your saved work isn’t affected.',
    'Use the same Plainhand account as this page. A different account saves to a different workspace.',
  ] },
];
export const ADMIN_MESSAGE = origin => `Please turn on custom connectors for our Claude organization, then add one called Plainhand. In Organization settings → Connectors, click Add, hover over Custom, choose Web, and enter this URL: ${origin}/mcp. Choose OAuth as the sign-in method. Plainhand saves job-search drafts for me. I read and approve them myself and submit applications myself.`;

export const CHECK_REQUEST = '@Plainhand check my connection';
// Short on purpose: Plainhand does the work through its tools, nothing is pasted.
export const EXAMPLE_PROMPTS = [
  'Use Plainhand to build my profile summary',
  'Use Plainhand to draft my master resume',
  'Use Plainhand to tell me what needs my attention this week',
];
export const EXAMPLE_REQUESTS = EXAMPLE_PROMPTS;

// How long the page waits before it offers help. Both are about how long a person needs to
// click through Claude's screens; neither is a server limit.
export const CONNECT_HELP_MS = 45 * 1000;
export const HANDOFF_HELP_MS = 60 * 1000;

// The endpoint records the authenticated connector identity, without guessing its vendor.
export function connectionResult(marker, startedAt, provider) {
  const matches = marker?.provider === provider || (marker?.provider === 'connector' && typeof marker.clientId === 'string' && marker.clientId.length > 0);
  if (!marker || !(Date.parse(marker.checkedAt) > startedAt) || (provider && !matches)) return 'waiting';
  if (marker.read === true && marker.write === true) return 'connected';
  if (marker.read === true && marker.write === false) return 'read-only';
  return 'waiting';
}

const KIND_PROMPTS = {
  interview: () => 'Use Plainhand to build my profile summary.',
  standard: () => 'Use Plainhand to draft my master resume.',
  discover: () => 'Use Plainhand to find new roles from my job sources.',
  evaluate: role => `Use Plainhand to evaluate my fit for ${role}.`,
  prepare: role => `Use Plainhand to prepare my application for ${role}.`,
  revise: (role, request) => role ? `Use Plainhand to revise my application for ${role}: ${request}` : `Use Plainhand to revise my master resume: ${request}`,
};
// The one short sentence that goes to Claude. Evaluate, prepare and revise name the role in
// the candidate's words; two saved roles with the same company and title also carry the ID.
export function handoffPrompt(kind, job, input = {}, jobs = []) {
  const role = job ? `${job.title} at ${job.company}` + (jobs.filter(j => j.company === job.company && j.title === job.title).length > 1 ? ` (Plainhand job ID ${job.id})` : '') : '';
  const request = String(input.request || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  return (KIND_PROMPTS[kind] || (() => `Use Plainhand to help me with ${kind}.`))(role, request);
}
// Observed to fill the message box without sending it; not in Anthropic's documentation.
export const claudeNewChatUrl = prompt => 'https://claude.ai/new?q=' + encodeURIComponent(prompt);

// What the Connect page can honestly say about Claude (see readConnection on the server).
//   state 'none'          nothing has contacted Plainhand
//   state 'other'         only another app (ChatGPT, another client) or an older, unidentified contact
//   state 'disconnected'  Claude reached Plainhand before, but its access was removed
//   state 'stale'         Claude's last contact is older than STALE_DAYS: it may have been disconnected
//   state 'connected'     Claude reached Plainhand recently and still has access
// `connected` is true for 'connected' and 'stale' (Claude was set up and may still work);
// only 'connected' is shown green. `used` means a Claude step actually finished.
export const STALE_DAYS = 14;
const OTHER_NAMES = { chatgpt: 'ChatGPT', other: 'another app' };
export function connectionSummary(connection, now = Date.now()) {
  const claude = connection?.claude || null;
  const other = (connection?.others || [])[0] || (connection?.unknown ? { kind: 'unknown' } : null);
  const otherName = other ? (OTHER_NAMES[other.kind] || 'an app') : null;
  if (!claude) return { connected: false, used: false, state: other ? 'other' : 'none', otherName };
  const idle = now - Date.parse(claude.lastSeenAt);
  const idleDays = Number.isFinite(idle) ? Math.floor(idle / 86400000) : 0;
  const lastOkDays = claude.lastOkAt && Number.isFinite(Date.parse(claude.lastOkAt)) ? Math.floor((now - Date.parse(claude.lastOkAt)) / 86400000) : null;
  const base = { used: !!claude.lastOkAt, idleDays, lastOkDays, otherName };
  if (claude.active === false) return { ...base, connected: false, state: 'disconnected' };
  if (idleDays >= STALE_DAYS) return { ...base, connected: true, state: 'stale' };
  return { ...base, connected: true, state: 'connected' };
}
// The local "AI connected" step on the hosted Get started card: Claude for Claude users,
// ChatGPT (or the older connection check) for ChatGPT users.
export function hostedAiConnected(state, checkPassed = false) {
  if (state?.onboarding?.provider === 'chatgpt') return checkPassed || (state.connection?.others || []).some(item => item.kind === 'chatgpt' && item.active !== false);
  return connectionSummary(state?.connection).connected;
}

export function chatRequest(kind, job, input = {}, provider = 'chatgpt') {
  const task = { interview: 'Build my candidate understanding. Ask me about missing facts.', discover: 'Check my saved job sources for suitable roles.', evaluate: 'Evaluate this job against my saved evidence:', prepare: 'Prepare my application using only my saved evidence:', standard: 'Write my master resume using my saved evidence.', revise: 'Revise my application:' }[kind] || `Help me with ${kind}.`;
  return [(provider === 'chatgpt' ? '@Plainhand ' : '') + task, job ? `${job.company} — ${job.title}\n${job.url || ''}\nPlainhand job ID: ${job.id}` : '', input.request || '', input.text || ''].filter(Boolean).join('\n');
}
