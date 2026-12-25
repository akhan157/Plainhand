// Optional: use a Claude Pro/Max or Codex subscription through its official program.
// Plainhand downloads, signs in and runs it; nobody opens a terminal. Hidden unless the
// candidate turns on "More ways to connect" in Settings.
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { UserError } from '../workspace.mjs';
import { downloadProgram } from './package-download.mjs';
import { runProcess } from './process.mjs';

const exe = process.platform === 'win32' ? '.exe' : '';
export const CONNECTORS = {
  'claude-cli': { id: 'claude-cli', name: 'Claude subscription', package: '@anthropic-ai/claude-code', command: `claude${exe}`, file: `claude${exe}`, login: ['auth', 'login'], status: ['auth', 'status'], logout: ['auth', 'logout'] },
  'codex-cli': { id: 'codex-cli', name: 'Codex subscription', package: '@openai/codex', command: `codex${exe}`, file: `codex${exe}`, login: ['login'], status: ['login', 'status'], logout: ['logout'] },
  antigravity: { id: 'antigravity', name: 'Antigravity', package: null, command: `agy${exe}`, file: `agy${exe}`, login: ['login'], logout: ['logout'], systemOnly: true, docs: 'https://www.antigravity.google/docs/install?tab=cli' },
};
const toml = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const EFFORT = new Set(['low', 'medium', 'high']);

// No tools, no project files, no saved session: the program only turns text into text.
export const claudeArgs = ({ model, effort, system }) => ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', ...(model ? ['--model', model] : []), ...(EFFORT.has(effort) ? ['--effort', effort] : []), '--system-prompt', system];
export const codexArgs = ({ model, effort, instructions, result }) => ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only', ...(model ? ['-m', model] : []), ...(EFFORT.has(effort) ? ['-c', `model_reasoning_effort="${effort}"`] : []),
  ...['features.shell_tool=false', `model_instructions_file=${toml(instructions)}`, 'skills.include_instructions=false', 'include_environment_context=false', 'include_permissions_instructions=false', 'include_collaboration_mode_instructions=false', 'features.multi_agent=false', 'features.goals=false', 'features.view_image=false', 'project_doc_max_bytes=0'].flatMap(v => ['-c', v]), '--color', 'never', '-o', result, '-'];
export const antigravityArgs = ({ model, effort, timeoutSeconds = 480 } = {}) => [
  '--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'plan', '--sandbox', '--disable-slash-commands',
  ...(model ? ['--model', model] : []),
  ...(EFFORT.has(effort) ? ['--effort', effort] : []),
  '--print-timeout', `${timeoutSeconds}s`,
];

export function parseAntigravityStream(stdout) {
  const results = [];
  for (const rawLine of String(stdout || '').trim().split('\n')) {
    if (!rawLine.trim()) continue;
    try {
      const event = JSON.parse(rawLine);
      if (event.event === 'result' && event.result !== undefined) results.push(event.result);
    } catch { /* ignore non-JSON progress lines */ }
  }
  const latest = results.at(-1);
  if (latest !== undefined) {
    if (typeof latest === 'string') return { text: latest, model: null };
    if (latest && typeof latest === 'object') {
      if (latest.is_error || ['ERROR', 'CANCELED', 'INTERRUPTED', 'INVALID'].includes(latest.status)) {
        throw new Error(typeof latest.result === 'string' ? latest.result : JSON.stringify(latest));
      }
      if (typeof latest.result === 'string') return { text: latest.result, model: latest.model || null };
      if (typeof latest.response === 'string') return { text: latest.response, model: latest.model || null };
      return { text: JSON.stringify(latest), model: latest.model || null };
    }
  }
  return { text: String(stdout || ''), model: null };
}

function explain(name, output) {
  const text = String(output || ''), fail = (message, code) => new UserError(message, { status: 502, code });
  if (/\b529\b|overloaded/i.test(text)) return fail(`${name} is busy right now. Your work is saved. Try again in a few minutes.`, 'busy');
  if (/usage.?limit|hit your (?:[\w-]+ )?limit|limit (?:reached|exceeded)|quota/i.test(text)) return fail(`You have reached the usage limit of your ${name.toLowerCase()}. Your work is saved. Try again after it resets.`, 'limit');
  if (/(?:not (?:logged|signed) in|please (?:run|log|sign)|log ?in (?:required|again)|authenticat|unauthori[sz]ed|\b401\b|expired)/i.test(text)) return fail(`Sign in to your ${name.toLowerCase()} again in Settings.`, 'signin');
  if (/econn|enotfound|network|offline|unable to connect|fetch failed/i.test(text)) return fail(`Plainhand could not reach ${name}. Check your internet connection, then try again.`, 'network');
  return fail(`${name} could not finish this request. Try again.`, 'failed');
}
const environment = () => { const env = { ...process.env }; for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[key]; return env; };

export function createConnectors({ root, run = runProcess, download = downloadProgram, openUrl = null, detectSystem = (run === runProcess) }) {
  const dir = id => path.join(root, id), jobs = new Map(), signIns = new Map();
  async function find(folder, name, depth = 6) {
    if (depth < 0) return null;
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    const own = entries.find(e => e.isFile() && e.name === name);
    if (own) return path.join(folder, own.name);
    for (const e of entries) if (e.isDirectory()) { const hit = await find(path.join(folder, e.name), name, depth - 1); if (hit) return hit; }
    return null;
  }
  const hasSystem = async command => run(command, ['--version'], { env: environment(), timeout: 8000 }).then(() => true, () => run(command, ['--help'], { env: environment(), timeout: 8000 }).then(() => true, () => false));
  const program = async id => {
    const spec = CONNECTORS[id];
    if (spec.systemOnly) {
      return (await hasSystem(spec.command)) ? spec.command : null;
    }
    const managed = await find(path.join(dir(id), 'program'), spec.file);
    if (managed) return managed;
    if (detectSystem && spec.command && await hasSystem(spec.command)) return spec.command;
    return null;
  };
  const need = async id => await program(id) || (() => { throw new UserError(CONNECTORS[id].systemOnly ? `Install ${CONNECTORS[id].name} from its setup guide in Settings first.` : `Set up your ${CONNECTORS[id].name.toLowerCase()} in Settings first.`, { code: 'no-ai' }); })();
  return {
    has: id => Boolean(CONNECTORS[id]),
    async status(id) {
      const spec = CONNECTORS[id], job = jobs.get(id), file = await program(id);
      if (spec.systemOnly) return { id, name: spec.name, state: file ? 'ready' : 'absent', systemOnly: true, docs: spec.docs };
      if (job) return { id, name: spec.name, state: 'installing', progress: job.progress };
      if (!file) return { id, name: spec.name, state: 'absent' };
      if (signIns.has(id)) return { id, name: spec.name, state: 'signing-in' };
      const signedIn = await run(file, spec.status, { env: environment(), timeout: 20000 }).then(() => true, () => false);
      return { id, name: spec.name, state: signedIn ? 'ready' : 'signed-out' };
    },
    async install(id) {
      if (!CONNECTORS[id].package) throw new UserError(`Install ${CONNECTORS[id].name} using the setup guide in Settings.`, { code: 'manual-install' });
      if (jobs.has(id)) return jobs.get(id).done;
      const job = { progress: 0 }; jobs.set(id, job);
      job.done = download(CONNECTORS[id].package, dir(id), { onProgress: ({ received, total }) => { job.progress = total ? received / total : 0; } })
        .catch(error => { throw error instanceof UserError ? error : new UserError(`Plainhand could not download ${CONNECTORS[id].name}. Check your internet connection, then try again.`, { status: 502 }); })
        .finally(() => jobs.delete(id));
      return job.done;
    },
    // The program opens the browser itself; when it only prints an address, Plainhand opens it.
    async signIn(id) {
      const file = await need(id);
      if (!CONNECTORS[id].login) return { state: 'ready' };
      signIns.get(id)?.abort();
      const stop = new AbortController(); signIns.set(id, stop);
      let opened = false;
      const done = run(file, CONNECTORS[id].login, { env: environment(), timeout: 10 * 60 * 1000, signal: stop.signal, keepOpen: true, onOutput: text => { const url = text.match(/https:\/\/[^\s"'\x1b]+/)?.[0]; if (url && !opened && openUrl) { opened = true; openUrl(url); } } });
      done.catch(() => {}).finally(() => { if (signIns.get(id) === stop) signIns.delete(id); });
      return { state: 'signing-in' };
    },
    async signOut(id) {
      signIns.get(id)?.abort();
      if (CONNECTORS[id].systemOnly) return;
      const file = await program(id);
      if (file) await run(file, CONNECTORS[id].logout, { env: environment(), timeout: 20000 }).catch(() => {});
    },
    async remove(id) {
      await this.signOut(id);
      if (!CONNECTORS[id].systemOnly) await rm(dir(id), { recursive: true, force: true });
    },
    async complete(id, { system, user, signal }, { model, effort } = {}) {
      const file = await need(id), name = CONNECTORS[id].name, cwd = await mkdtemp(path.join(tmpdir(), 'plainhand-ai-'));
      try {
        const options = { input: user, cwd, env: environment(), signal, timeout: 8 * 60 * 1000 };
        if (id === 'claude-cli') {
          const { stdout } = await run(file, claudeArgs({ model, effort, system }), options), reply = JSON.parse(stdout);
          if (reply.is_error || typeof reply.result !== 'string') throw explain(name, reply.result || stdout);
          return { text: reply.result, usage: { input: reply.usage?.input_tokens ?? null, output: reply.usage?.output_tokens ?? null, cached: reply.usage?.cache_read_input_tokens ?? null }, model: Object.keys(reply.modelUsage || {})[0] || model || null };
        }
        if (id === 'antigravity') {
          const payload = `${JSON.stringify({ event: 'user', message: { content: `${system}\n\n${user}` } })}\n`;
          const { stdout } = await run(file, antigravityArgs({ model, effort }), { ...options, input: payload });
          const parsed = parseAntigravityStream(stdout);
          return { text: parsed.text, usage: { input: null, output: null, cached: null }, model: parsed.model || model || null };
        }
        const instructions = path.join(cwd, 'instructions.txt'), result = path.join(cwd, 'result.txt');
        await writeFile(instructions, `${system}\n`);
        await run(file, codexArgs({ model, effort, instructions, result }), options);
        return { text: await readFile(result, 'utf8'), usage: { input: null, output: null, cached: null }, model: model || null };
      } catch (error) {
        if (error instanceof UserError) throw error;
        if (signal?.aborted) throw new UserError('Stopped. Nothing was changed.', { status: 499, code: 'stopped' });
        if (error.name === 'TimeoutError') throw new UserError(`${name} took too long to answer. Your work is saved. Try again.`, { status: 504, code: 'timeout' });
        throw explain(name, `${error.stderr || ''}\n${error.stdout || ''}`);
      } finally { await rm(cwd, { recursive: true, force: true }).catch(() => {}); }
    },
    close() { for (const stop of signIns.values()) stop.abort(); },
  };
}
