// The shipped user journeys the release-readiness benchmark judges, and what proves each
// one. Shared bar: a first-time, non-technical person reaches a correct filled form for
// review unaided, and can recover and come back without losing work. Stopping, guessing,
// silent errors, wrong data and dead ends are defects.
//
// A journey is a list of requirements. A requirement passes only when every check behind
// it ran and passed; it is "unverified" when it has no check, when a check could not run
// here (another OS, CI only, a live account) or when a check skipped tests. A journey is
// the worst of its requirements: fail > unverified > pass. Nothing is green by default.
//
// Check ids:
//   node:<file>            tests/<file>.mjs run alone with node --test (in-process; AI and
//                          sites are deterministic fixtures)
//   bench:<name>           an offline benchmark from benchmarks/ (controlled)
//   installed:<name>       the real installer, launcher, server and Chromium in an isolated
//                          fake user (benchmarks/lib/fake-user.mjs); the AI is a stand-in
//                          program and employer sites are local fixtures on real hostnames
//   ci:<workflow>:<job>    runs only in GitHub Actions on another OS; unverified locally
//   live:<what>            needs a real account, real money or real employer sites; never
//                          run by this benchmark; always unverified

export const OWNERS = { backend: 'backend/extension/CLI/installer', web: 'plainhand/web visual/browser UX' };

export const BENCHMARKS = {
  simulation: { script: 'benchmark-simulation.mjs', reality: 'controlled simulation' },
  evaluation: { script: 'benchmark-eval.mjs', reality: 'controlled, fixture scorer inputs' },
  tailoring: { script: 'benchmark-tailoring.mjs', reality: 'controlled, fictional candidate' },
  portals: { script: 'benchmark-portals.mjs', reality: 'controlled, local forms, no network' },
  calibration: { script: 'benchmark-calibration.mjs', reality: 'controlled rule checks' },
};

export const INSTALLED = {
  install: 'README one-line installer (install.sh of that version) into an empty HOME: own Node.js, launcher, PATH line, app-menu shortcut, plainhand --version and --check.',
  journey: 'tests/clean-machine-journey.mjs journey: launcher (busy port, second start), Connections, PDF resume without Poppler, format, interview, master resume, add job, evaluate, packet PDF, approve, the app browser fills the fixture Greenhouse form and leaves it unsent.',
  firstVisit: 'tests/clean-machine-journey.mjs first-visit, on its own fresh install: the bare address, "Try one job now" with a PDF resume and a job link, Connections, "Check fit" for the saved role, evaluate, choose, "Complete profile" for the missing roles and location, "Return to" the same role, "Evaluate again" for the changed profile, prepare, approve, the fixture Greenhouse form filled and left unsent. Only what the screen offers is clicked.',
  reinstall: 'The installer run again over the same workspace, then tests/clean-machine-journey.mjs after-reinstall: app replaced, workspace kept, day-two start by typing plainhand in a new shell, same profile, job and AI connection.',
  update: 'Install the public baseline release, complete the first-run journey on it, `plainhand update --version main` to the candidate (served as main), after-reinstall checks, then `plainhand rollback` and start again on the baseline with the same work.',
  crashRecovery: 'Kill -9 Plainhand mid-evaluation with a second evaluation queued behind it, restart through the launcher: work kept, both tasks marked interrupted with a plain message (the queued one not run by itself), each retry finishes.',
  providerFailures: 'Claude missing, signed out, usage limit, offline, overloaded and unreadable answers: each visible and plain, nothing half-saved, retry after recovery works, a finished task cannot be retried twice.',
  outOfOrder: 'Evaluate with no AI, approve before prepare, open the form before approval, Applied without confirmation, unknown task, duplicate queueing: each refused with a reason; nothing changed.',
  providerSetup: '"Set up Claude" with no Claude on the computer: Plainhand downloads the public Claude Code package from npm into the workspace (real network), then Connections reports ready and sign-in needed. No account is used.',
  offlineUpdate: '`plainhand update-check` and `plainhand update` offline (network namespace or simulated DNS failure): a plain sentence, no developer advice, no repetition, nothing changed.',
  lowScoreOverride: 'A 2.6/5 evaluation is saved; choosing it needs a recorded reason; with one, preparing works; an unchanged re-evaluation is stable.',
};

export const JOURNEYS = [
  {
    id: 'J01', title: 'Install on a clean computer', owner: 'backend',
    requirements: [
      { text: 'Linux: the README one-line installer works with no Node.js and no developer tools set up for the person', checks: ['installed:install'] },
      { text: 'Installer helpers: PATH line, shortcut, install lock, busy port, problem report', checks: ['node:test-novice-failure-paths', 'node:test-update-lock-and-freeze', 'node:test-setup'] },
      { text: 'macOS clean machine (no Node.js, zsh, day two)', checks: ['ci:clean-machine-journey:macOS'] },
      { text: 'Windows clean machine (install.ps1, Start menu, day two)', checks: ['ci:clean-machine-journey:Windows', 'ci:installer-check:windows'] },
    ],
  },
  {
    id: 'J02', title: 'First run to a correct filled form, unaided', owner: 'backend',
    requirements: [
      { text: 'Installed app: Connections → profile → master resume → add job → evaluate → packet → approve → fixture Greenhouse form filled with the right data and left unsent; no page errors', checks: ['installed:journey'] },
      { text: 'Installed app, first visit: the path the home screen offers ("Try one job now") reaches the same filled, unsent form by following only what the screen says', checks: ['installed:firstVisit'] },
      { text: 'Three-minute fast track and first fit check', checks: ['node:test-fast-track'] },
      { text: 'After the fast track, "Complete profile" opens the missing roles and location (even over a pending understanding), "Return to" reopens that role, and an out-of-date fit check offers "Evaluate again" instead of a Prepare that fails', checks: ['node:test-fit-stale', 'node:test-profile-return-pending-understanding'] },
      { text: 'Novice failure screens say what to do next', checks: ['node:test-novice-failure-ui'] },
    ],
  },
  {
    id: 'J03', title: 'Reinstall keeps the work', owner: 'backend',
    requirements: [
      { text: 'Linux: running the installer again keeps the workspace and the AI connection; day-two start works', checks: ['installed:reinstall'] },
      { text: 'macOS and Windows reinstall', checks: ['ci:clean-machine-journey:macOS', 'ci:clean-machine-journey:Windows'] },
    ],
  },
  {
    id: 'J04', title: 'Update from the public release, restart, roll back', owner: 'backend',
    requirements: [
      { text: 'Installed: public release → candidate with the documented update command; work, AI connection and day-two start kept; rollback returns to the release with the same work', checks: ['installed:update'] },
      { text: 'Installed: updating with no internet says so plainly and changes nothing', checks: ['installed:offlineUpdate'] },
      { text: 'Migrations, backups, rollback and the in-app Update & Restart', checks: ['node:test-u15-update', 'node:test-local-update', 'node:test-update-lock-and-freeze'] },
      { text: 'In-app update screens', checks: ['node:test-local-update-ui'] },
    ],
  },
  {
    id: 'J05', title: 'Restart and crash recovery', owner: 'backend',
    requirements: [
      { text: 'Installed: a hard kill mid-task loses no work; the task says it was interrupted and can be retried', checks: ['installed:crashRecovery'] },
      { text: 'Interrupted tasks, connectors kept across updates, restart reports', checks: ['node:test-novice-failure-paths', 'node:test-u09-queues'] },
    ],
  },
  {
    id: 'J06', title: 'AI provider setup and failures', owner: 'backend',
    requirements: [
      { text: 'Installed: missing, signed-out, limited, offline, overloaded and unreadable AI are each visible and plain; retry recovers', checks: ['installed:providerFailures'] },
      { text: 'Installed: "Set up Claude" downloads the real Claude program with no Terminal step and then asks for sign-in', checks: ['installed:providerSetup'] },
      { text: 'Real Claude wording, sign-in code paste, direct API keys, ChatGPT sign-in', checks: ['node:test-novice-failure-paths', 'node:test-direct-api', 'node:test-chatgpt-agent'] },
      { text: 'A real AI account signs in and answers (Claude, ChatGPT, Gemini)', checks: ['live:provider-sign-in'] },
    ],
  },
  {
    id: 'J07', title: 'Resume import variants', owner: 'backend',
    requirements: [
      { text: 'Installed: a PDF resume is read on a computer without Poppler', checks: ['installed:journey'] },
      { text: 'PDF, Word .docx, pasted text, scans/photos, odd layouts, contact detection', checks: ['node:test-novice-resume-import', 'node:test-pdf-without-poppler', 'node:test-resume-contact', 'node:test-master-parsing', 'node:test-resume-format'] },
      { text: 'A photo or scanned resume read by a real Claude account', checks: ['live:resume-scan'] },
    ],
  },
  {
    id: 'J08', title: 'Discovery: job sources and campaigns', owner: 'backend',
    requirements: [
      { text: 'Greenhouse, Lever, Ashby, Workday, Workable, SmartRecruiters, Recruitee and careers pages parsed; clear searched roles with undo', checks: ['node:test-scan-runner', 'node:test-scan-state', 'node:test-careers-page', 'node:test-workday-board-and-clear-jobs', 'node:test-board-links', 'bench:portals'] },
      { text: 'Campaigns check sources on a schedule', checks: ['node:test-feature-campaigns', 'node:test-campaign-state', 'node:test-scheduler-runner'] },
      { text: 'Live employer boards still parse today', checks: ['live:real-sites'] },
    ],
  },
  {
    id: 'J09', title: 'Evaluation across scores', owner: 'backend',
    requirements: [
      { text: 'Scores, evidence and gaps across strong, borderline and weak fits; numbers grounded', checks: ['bench:evaluation', 'node:test-eval-judge', 'node:test-eval-numeric-grounding', 'node:test-requirement-evidence', 'node:test-posting-integrity'] },
      { text: 'Installed: a low score is saved with a skip recommendation', checks: ['installed:lowScoreOverride'] },
    ],
  },
  {
    id: 'J10', title: 'Low-score override', owner: 'backend',
    requirements: [
      { text: 'Installed: below 4/5 needs a recorded reason before the role is chosen; with one it can be prepared', checks: ['installed:lowScoreOverride'] },
      { text: 'Recoverable low-score decisions on desktop and phone', checks: ['node:test-web-ui-full-coverage'] },
    ],
  },
  {
    id: 'J11', title: 'Tailoring correctness', owner: 'backend',
    requirements: [
      { text: 'Tailored resume and letter: only supported claims, right terms, rendering, artifact contract', checks: ['bench:tailoring', 'node:test-lib-tailoring-and-artifacts', 'node:test-packet-quality', 'node:test-u03-master', 'node:test-typed-preparation'] },
      { text: 'Claim strength, line binding, humanizer keeps numbers', checks: ['bench:calibration', 'node:test-claim-calibration', 'node:test-claim-line', 'node:test-humanize', 'node:test-pdf-evidence'] },
    ],
  },
  {
    id: 'J12', title: 'Review and approval', owner: 'backend',
    requirements: [
      { text: 'Approval binds the exact packet; any change clears it; revisions', checks: ['node:test-workflow-integrity', 'node:test-u14-cost', 'node:test-approval-state', 'node:test-packet-review-fixes', 'node:test-application-packet-review', 'node:test-u05-revision'] },
      { text: 'Installed: approval and apply steps taken out of order are refused and change nothing', checks: ['installed:outOfOrder'] },
      { text: 'Untrusted posting text never approves or submits', checks: ['node:test-u11-safety', 'node:test-agent-injection'] },
    ],
  },
  {
    id: 'J13', title: "Apply in Plainhand's browser (incl. Workday and custom sites)", owner: 'backend',
    requirements: [
      { text: 'Installed: the fixture Greenhouse form is filled from the approved packet and left unsent', checks: ['installed:journey'] },
      { text: 'Greenhouse, Lever, Ashby, Workday (simulated through Review) and unknown sites; uploads; stops before submit; take over and mark submitted', checks: ['node:test-u08-sites', 'node:test-greenhouse-lever-adapters', 'node:test-workday-ashby-adapters', 'node:test-apply-browser', 'node:test-post-submit-handoff', 'node:test-plainhand-real-portal-regressions', 'bench:portals'] },
      { text: 'Workday steps after sign-in on a live tenant (documented as unverified end to end)', checks: ['live:workday-after-sign-in'] },
    ],
  },
  {
    id: 'J14', title: 'Browser extension (the packaged build)', owner: 'backend',
    requirements: [
      { text: 'In strict runs the candidate and pinned store build use activeTab, pair with local Plainhand and fill Greenhouse, Lever, Ashby, Workday and a custom careers form; sensitive fields left; nothing sent', checks: ['node:test-extension-packaged-portals'] },
      { text: 'Pair, save, fill, interlock, record Applied, disconnect; manifest loads', checks: ['node:test-extension-local-e2e', 'node:test-extension-load', 'node:test-extension-fill', 'node:test-local-extension'] },
      { text: 'The Chrome Web Store build installed by a person, with a real toolbar click', checks: ['live:chrome-web-store'] },
    ],
  },
  {
    id: 'J15', title: 'Tracking after applying', owner: 'backend',
    requirements: [
      { text: 'Tracker round trip, board, contacts, interviews, follow-ups from the submitted packet, history', checks: ['node:test-u10-tracking', 'node:test-application-record', 'node:test-status-history', 'node:test-application-timeline', 'node:test-feature-followups', 'node:test-lib-tracker-scan-update'] },
    ],
  },
  {
    id: 'J16', title: 'Interrupted work and queues', owner: 'backend',
    requirements: [
      { text: 'Installed: a hard kill mid-task, then restart and retry', checks: ['installed:crashRecovery'] },
      { text: 'Queues stop and resume per item; one-job runner and browser checkpoints recover', checks: ['node:test-u09-queues', 'node:test-one-job-runner', 'node:test-one-job-coordinator', 'node:test-browser-checkpoints'] },
    ],
  },
  {
    id: 'J17', title: 'Cross-feature transitions: out of order and retry', owner: 'backend',
    requirements: [
      { text: 'Installed: out-of-order steps refused with a reason; failed tasks retried; finished ones not rerun', checks: ['installed:outOfOrder', 'installed:providerFailures'] },
      { text: 'Action registry gates, undo, queue retry rules', checks: ['node:test-actions', 'node:test-u09-queues', 'node:test-workflow-grounding'] },
    ],
  },
  {
    id: 'J18', title: 'Move or restore a workspace', owner: 'backend',
    requirements: [
      { text: 'Export and import a workspace without losing records', checks: ['node:test-workspace-import', 'node:test-exports', 'node:test-memory-transfer'] },
    ],
  },
  {
    id: 'J19', title: 'Never submits, never writes to an employer', owner: 'backend',
    requirements: [
      { text: 'Simulation and portal benchmarks: no automated submission, no network', checks: ['bench:simulation', 'bench:portals'] },
      { text: 'Submission guard, presubmit checks, post-submit handoff, safety', checks: ['node:test-u11-safety', 'node:test-presubmit', 'node:test-post-submit-handoff'] },
      { text: 'Installed and packaged paths submit nothing', checks: ['installed:journey', 'node:test-extension-packaged-portals'] },
    ],
  },
  {
    id: 'J20', title: 'Job-board postings: apply by hand with the kit', owner: 'backend',
    requirements: [
      { text: 'LinkedIn/Indeed postings are never opened; the manual kit has the link, PDFs and answers', checks: ['node:test-u08-sites', 'node:test-post-submit-handoff'] },
    ],
  },
  {
    id: 'J21', title: 'Screens, layout and visual UX', owner: 'web',
    requirements: [
      { text: 'Local screen navigation, profile and job decisions', checks: ['node:test-web-ui-full-coverage', 'node:test-plainhand-brain-ui', 'node:test-profile-ux-ui'] },
      { text: 'Desktop and phone layout, accessibility, draft recovery and next actions', checks: ['node:test-novice-audit-ux-regressions', 'node:test-browser-qa-regressions'] },
      { text: 'Unconnected account, interrupted first visit, narrow phones and private Help diagnostics', checks: ['node:test-blind-trial-ux-and-support-report'] },
    ],
  },
  {
    id: 'J22', title: 'Sample workspace ("Take a look around")', owner: 'backend',
    requirements: [
      { text: 'The built-in sample opens with fictional data, writes nothing and leaves cleanly', checks: ['node:test-entrypoints-and-api', 'node:test-onboarding'] },
    ],
  },
  {
    id: 'J23', title: 'Self-hosted website (optional)', owner: 'backend',
    requirements: [
      { text: 'Onboarding, workspace transfer, extension API and the hosted app on a self-hosted deployment', checks: ['node:test-cloud-onboarding', 'node:test-cloud-workspace-transfer', 'node:test-cloud-extension-api', 'node:test-cloud-app'] },
      { text: 'Postgres-backed storage, the traced bundle and the render smoke', checks: ['ci:test:cloud'] },
    ],
  },
  {
    id: 'J24', title: 'Assistant, conversations and local tool access', owner: 'backend',
    requirements: [
      { text: 'Propose actions, keep conversations separate and recover interrupted responses', checks: ['node:test-agent-engine', 'node:test-agent-conversations', 'node:test-agent-streaming', 'node:test-plainhand-agent-ui'] },
      { text: 'Local MCP permissions and action boundaries', checks: ['node:test-plainhand-mcp'] },
    ],
  },
  {
    id: 'J25', title: 'Saved answers, corrections and form privacy', owner: 'backend',
    requirements: [
      { text: 'Keep answers tied to sources and respect corrections and scope', checks: ['node:test-answer-bank', 'node:test-reusable-answers', 'node:test-corrections'] },
      { text: 'Protect sensitive fields and saved sessions across sites', checks: ['node:test-field-policy', 'node:test-form-matching', 'node:test-portal-sessions'] },
    ],
  },
  {
    id: 'J26', title: 'Inbox, follow-ups and interview preparation', owner: 'web',
    requirements: [
      { text: 'Read messages, confirm changes and manage follow-ups', checks: ['node:test-feature-inbox', 'node:test-feature-followups-ui', 'node:test-followup-cadence-core'] },
      { text: 'Interview preparation and skill plans', checks: ['node:test-feature-interview-prep', 'node:test-feature-skill-plan'] },
    ],
  },
  {
    id: 'J27', title: 'Campaigns, insights and notification delivery', owner: 'web',
    requirements: [
      { text: 'Manage campaigns and inspect results', checks: ['node:test-feature-campaigns-ui', 'node:test-feature-insights', 'node:test-feature-insights-ui'] },
      { text: 'Schedule and deduplicate local notifications', checks: ['node:test-notifications', 'node:test-notification-delivery'] },
    ],
  },
  {
    id: 'J28', title: 'Mobile web and remote access', owner: 'web',
    requirements: [
      { text: 'Mobile navigation, install, offline recovery and updates', checks: ['node:test-mobile-pwa'] },
      { text: 'Apple browser first visit, draft recovery and iPhone installation guide', checks: ['ci:apple:browser'] },
      { text: 'Remote setup using a simulated deployment', checks: ['node:test-remote'] },
      { text: 'Return to a self-hosted workspace over a second network on real devices', checks: ['live:mobile-return'] },
    ],
  },
];

export const CI_CHECKS = {
  'ci:apple:browser': { workflow: '.github/workflows/apple-qa.yml', note: 'Mobile WebKit emulation, macOS Safari and iOS Simulator Safari. Physical-device return remains separate.' },
  'ci:clean-machine-journey:macOS': { workflow: '.github/workflows/clean-machine-journey.yml', note: 'macos-latest: one-line installer with Node.js hidden, the journey, a second install, day two in zsh.' },
  'ci:clean-machine-journey:Windows': { workflow: '.github/workflows/clean-machine-journey.yml', note: 'windows-latest: install.ps1, the journey, a second install, day two in cmd.' },
  'ci:test:cloud': { workflow: '.github/workflows/test.yml', note: 'cloud job: Postgres-backed tests (PLAINHAND_TEST_DATABASE_URL), the @vercel/nft trace and the Docker render smoke.' },
  'ci:installer-check:windows': { workflow: '.github/workflows/clean-machine-journey.yml', note: 'Run plainhand.cmd --check on the candidate before the Windows journey.' },
};

export const LIVE_CHECKS = {
  'live:mobile-return': 'Use a fictional workspace on physical iOS and Android devices, switch networks, reconnect, and verify saved work and sign-out.',
  'live:provider-sign-in': 'Needs real Claude/ChatGPT/Gemini accounts (paid plans); this benchmark uses stand-ins only.',
  'live:resume-scan': 'A scanned or photographed resume is read by the real Claude account.',
  'live:real-sites': 'npm run benchmark:real-sites reads live employer postings over the network (opt-in, CI real-sites-check.yml).',
  'live:workday-after-sign-in': 'Needs a Workday candidate account on a real tenant; the user guide says this is unverified end to end.',
  'live:chrome-web-store': 'The store-published build and a real toolbar click (activeTab) cannot be automated here.',
};

// Distributions that exist in the repository but are not shipped to people yet, listed so
// the inventory is complete and the report never implies they were judged.
export const NOT_SHIPPED = {
  'Desktop installers (.dmg, .exe)': 'README: not released yet; desktop-check.yml builds and smoke-tests them.',
  'Android app': 'Build-from-source only (docs/MOBILE.md); android-check.yml runs the emulator check.',
  'Native iOS (.ipa)': 'Deferred (docs/MOBILE.md).',
  'Shared hosted Plainhand website': 'Retired; only self-hosting is supported (J23).',
};
