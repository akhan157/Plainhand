// Defaults for the workspace state keys added in state version 2. Dependency-free, so
// store.mjs (new workspaces), standard.mjs and migrations.mjs (the 1 → 2 step) all share
// one definition without an import cycle: a fresh workspace and a migrated one start
// from exactly the same values.
// Bumped by every release that changes the state shape (re-exported by store.mjs
// and migrations.mjs). Dependency-free so desktop tests can read it without root node_modules.
export const STATE_VERSION = 2;

export const DEFAULT_AUTONOMY = Object.freeze({ enabled: false, perDay: 3, minScore: 4 });
export const DEFAULT_ROLE_ORDER = 'recent';
export const ROLE_ORDERS = Object.freeze(['recent', 'match']);

// Fresh objects every call: callers mutate what they get.
export function v2StateDefaults() {
  return {
    settings: { autonomy: { ...DEFAULT_AUTONOMY }, roleOrder: DEFAULT_ROLE_ORDER },
    claimLine: { decisions: [], statements: [] },
    conflictReview: { decisions: [], questionChecks: [] },
    inbox: [],
  };
}
