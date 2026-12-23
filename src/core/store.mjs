import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { digest, now } from './ids.mjs';

export const STATE_VERSION = 2;

export const DEFAULT_FORMAT = Object.freeze({
  page: 'letter',
  margins: { top: 0.55, right: 0.65, bottom: 0.55, left: 0.65 },
  font: { family: 'sans', name: 'Inter', size: 10, lineHeight: 1.28 },
  nameSize: 18,
  headingSize: 10.5,
  headingRule: true,
  datesRight: true,
  bullet: '•',
  targetPages: 1,
  sectionOrder: ['Summary', 'Experience', 'Projects', 'Education', 'Skills', 'Certifications'],
});

export function emptyProfile() {
  return {
    name: '',
    email: '',
    phone: '',
    location: '',
    links: '',
    targetRoles: '',
    yearsExperience: 0,
    constraints: '',
    compensation: '',
    workAuthorization: '',
  };
}

export function initialState() {
  return {
    version: STATE_VERSION,
    revision: 0,
    profile: emptyProfile(),
    sources: [],          // [{ id, kind, label, text, createdAt, updatedAt, excluded }]
    facts: [],            // Structured CandidateFact[] with stable IDs + exact source quotes
    writingSamples: [],   // [{ id, label, text, excluded, createdAt }]
    resumeFormat: structuredClone(DEFAULT_FORMAT),
    jobs: [],             // Structured Job[] with durable postingKey, requirements[], packet, document, approval, submission
    boardSources: [],     // [{ id, name, url, lastCheckedAt, lastObservedComplete, seenPostingKeys }]
    answerBank: [],       // [{ id, question, answer, factIds, sensitive, updatedAt }]
    outcomes: [],         // Immutable submission snapshots + lifecycle events (including reversals)
    privacy: {
      excludedSourceIds: [],
      excludedProfileFields: ['email', 'phone', 'workAuthorization', 'compensation'],
    },
    settings: {
      provider: null,     // 'chatgpt' | 'anthropic-api' | 'openai-api' | 'gemini-api' | 'claude-cli' | 'codex-cli'
      models: {
        'anthropic-api': 'claude-sonnet-4-5',
        'openai-api': 'gpt-4.1',
        'gemini-api': 'gemini-2.5-flash',
      },
      autoPrepare: { enabled: false, minScore: 4.0, perDay: 3 },
      roleOrder: 'relevance', // 'relevance' | 'recent'
      silenceWindowDays: 21,
    },
    events: [],
  };
}

/**
 * Contact identity printed on every rendered PDF. Changing ANY rendered contact
 * field immediately changes contactHash and invalidates rendered PDFs & approvals.
 */
export function contactHash(profile = {}) {
  return digest({
    name: String(profile.name ?? '').trim(),
    email: String(profile.email ?? '').trim(),
    phone: String(profile.phone ?? '').trim(),
    location: String(profile.location ?? '').trim(),
    links: String(profile.links ?? '').trim(),
  });
}

export function defaultDataDir(env = process.env) {
  if (env.PLAINHAND_DATA_DIR) return path.resolve(env.PLAINHAND_DATA_DIR);
  return path.join(os.homedir(), '.plainhand-v2');
}

/**
 * Single authoritative local workspace store.
 * - Atomic temp-file-then-rename writes.
 * - Serialized mutation lock.
 * - No bidirectional overwrite loops with external Markdown/YAML files.
 */
export class WorkspaceStore {
  constructor(dataDir = defaultDataDir()) {
    this.dataDir = path.resolve(dataDir);
    this.stateFile = path.join(this.dataDir, 'workspace.json');
    this.artifactsDir = path.join(this.dataDir, 'artifacts');
    this.queue = Promise.resolve();
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async ensureDirs() {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    await mkdir(this.artifactsDir, { recursive: true, mode: 0o700 });
  }

  async load() {
    try {
      const raw = await readFile(this.stateFile, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        ...initialState(),
        ...parsed,
        profile: { ...emptyProfile(), ...(parsed.profile || {}) },
        resumeFormat: { ...DEFAULT_FORMAT, ...(parsed.resumeFormat || {}), margins: { ...DEFAULT_FORMAT.margins, ...(parsed.resumeFormat?.margins || {}) }, font: { ...DEFAULT_FORMAT.font, ...(parsed.resumeFormat?.font || {}) } },
        privacy: { ...initialState().privacy, ...(parsed.privacy || {}) },
        settings: { ...initialState().settings, ...(parsed.settings || {}) },
      };
    } catch (err) {
      if (err?.code === 'ENOENT') return initialState();
      throw err;
    }
  }

  async save(state) {
    await this.ensureDirs();
    const tmp = `${this.stateFile}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.stateFile);
  }

  mutate(fn) {
    const run = this.queue.then(async () => {
      const state = await this.load();
      const result = await fn(state);
      state.revision = (state.revision || 0) + 1;
      await this.save(state);
      for (const listener of this.listeners) {
        try { listener({ revision: state.revision, at: now() }); } catch {}
      }
      return { state, result };
    });
    this.queue = run.catch(() => {});
    return run;
  }

  resolveArtifact(relativePath) {
    const clean = String(relativePath ?? '').replace(/^\/+/, '');
    const full = path.resolve(this.artifactsDir, clean);
    if (!full.startsWith(this.artifactsDir + path.sep) && full !== this.artifactsDir) {
      throw new Error('Invalid artifact path.');
    }
    return full;
  }

  async writeArtifact(relativePath, data) {
    const full = this.resolveArtifact(relativePath);
    await mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const tmp = `${full}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, buf, { mode: 0o600 });
    await rename(tmp, full);
    return { path: relativePath, sha256: digest(buf), bytes: buf.byteLength };
  }

  async readArtifact(relativePath) {
    const full = this.resolveArtifact(relativePath);
    return readFile(full);
  }

  async removeArtifact(relativePath) {
    const full = this.resolveArtifact(relativePath);
    await rm(full, { force: true });
  }

  async exportBundle() {
    const state = await this.load();
    return { exportedAt: now(), version: STATE_VERSION, workspace: state };
  }

  async importBundle(bundle) {
    if (!bundle || typeof bundle !== 'object' || !bundle.workspace || typeof bundle.workspace !== 'object') {
      throw new Error('Invalid Plainhand workspace export.');
    }
    const incoming = bundle.workspace;
    return this.mutate(state => {
      const base = initialState();
      Object.assign(state, base, incoming, {
        version: STATE_VERSION,
        jobs: (incoming.jobs || []).map(j => ({ ...j, approval: null })),
      });
      state.events.unshift({ at: now(), text: 'Imported workspace bundle. Re-approve packets before uploading.' });
      state.events = state.events.slice(0, 200);
    });
  }
}
