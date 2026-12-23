// The one authoritative copy of the candidate's work.
//
// State lives in workspace.json and nowhere else. Loading never reads a Markdown resume,
// a YAML profile or a tracker table, so nothing outside the app can overwrite an edit.
// Text files come in only through an explicit import, and go out only through an export.
import { randomUUID } from 'node:crypto';

// Plainhand 1 workspaces are versions 1 and 2; core/import-v1.mjs reads their exports.
export const STATE_VERSION = 3;
export const STATE_FILE = 'workspace.json';
export const PREVIOUS_FILE = 'workspace.previous.json';

export const id = prefix => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 14)}`;

export class UserError extends Error {
  constructor(message, { status = 400, code, ...details } = {}) { super(message); this.name = 'UserError'; this.status = status; this.code = code; Object.assign(this, details); }
}
export const notFound = what => new UserError(`That ${what} is no longer here.`, { status: 404, code: 'not_found' });

export function emptyState() {
  return {
    version: STATE_VERSION,
    revision: 0,
    profile: { name: '', email: '', phone: '', location: '', links: [], targetTitles: '', targetPlaces: '', needsSponsorship: null, minimumSalary: null, dealbreakers: [], voice: '' },
    privacy: { neverSend: [] },
    sources: [], roles: [], facts: [],
    jobs: [], companies: [], answers: [],
    submissions: [],
    settings: { ai: { provider: null, models: {}, effort: 'medium' }, autoPrepare: false, minimumFit: 60, resumeFormat: null, silenceDays: 21, advancedConnections: false },
    extension: { pending: [], clients: [] },
    usage: [],
  };
}

const LISTS = ['sources', 'roles', 'facts', 'jobs', 'companies', 'answers', 'submissions', 'usage'];
// Fills in anything missing and rejects anything that is not a Plainhand 2 workspace.
export function validState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UserError('This is not a Plainhand workspace file.');
  if (raw.version > STATE_VERSION) throw new UserError('This workspace was saved by a newer version of Plainhand. Update Plainhand, then open it again.', { code: 'newer' });
  if (raw.version !== STATE_VERSION) throw new UserError('This is not a Plainhand 2 workspace file.');
  const base = emptyState();
  const state = { ...base, ...raw, profile: { ...base.profile, ...raw.profile }, privacy: { ...base.privacy, ...raw.privacy }, extension: { ...base.extension, ...raw.extension }, settings: { ...base.settings, ...raw.settings, ai: { ...base.settings.ai, ...raw.settings?.ai } } };
  for (const key of LISTS) if (!Array.isArray(state[key])) throw new UserError(`The workspace file is damaged (${key}).`);
  return state;
}

export class Workspace {
  #state = null; #queue = Promise.resolve(); #listeners = new Set(); #damaged = false;
  constructor(storage) { this.storage = storage; this.notice = null; }

  async open() {
    const read = async file => { const bytes = await this.storage.read(file); return bytes ? validState(JSON.parse(bytes.toString('utf8'))) : null; };
    try { this.#state = await read(STATE_FILE) || emptyState(); }
    catch (error) {
      if (error.code === 'newer') throw error;
      const previous = await read(PREVIOUS_FILE).catch(() => null);
      if (!previous) throw new UserError('Your workspace file could not be read, and there is no earlier copy. The file has been left as it is.', { status: 500, code: 'damaged' });
      // Keep the damaged bytes for recovery; never replace them silently.
      await this.storage.write(`workspace.damaged-${Date.now()}.json`, await this.storage.read(STATE_FILE));
      this.#state = previous; this.#damaged = true;
      this.notice = 'Your last save could not be read, so Plainhand opened the one before it. The unreadable file was kept.';
    }
    return this;
  }
  get state() { return this.#state; }
  onChange(fn) { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }

  // Every change goes through here, one at a time: a private copy is changed, checked
  // and written before anyone can see it. A change that throws leaves nothing behind.
  update(change) {
    const run = this.#queue.then(async () => {
      const draft = structuredClone(this.#state);
      const result = await change(draft);
      draft.revision = this.#state.revision + 1;
      validState(draft);
      const current = this.#damaged ? null : await this.storage.read(STATE_FILE);
      if (current) await this.storage.write(PREVIOUS_FILE, current);
      await this.storage.write(STATE_FILE, JSON.stringify(draft));
      this.#damaged = false;
      this.#state = draft;
      for (const fn of this.#listeners) { try { fn(draft.revision); } catch { /* a listener never undoes a save */ } }
      return result === undefined ? undefined : structuredClone(result);
    });
    this.#queue = run.catch(() => {});
    return run;
  }
  settled() { return this.#queue; }
}

export const findJob = (state, jobId) => state.jobs.find(job => job.id === jobId) || (() => { throw notFound('role'); })();
