// Isolated fake users for the release-readiness benchmark.
//
// A fake user is a throw-away HOME under the OS temp directory. Plainhand is installed
// into it with the README's real install.sh, unchanged. The only stand-in is a `curl`
// shim first on PATH that answers the two GitHub URLs the installer (and the installed
// updater, which reruns install.sh) asks for:
//
//   https://codeload.github.com/akhan157/Plainhand/tar.gz/<ref>   → a local `git archive`
//   https://github.com/akhan157/Plainhand/releases/latest         → the tag named by
//                                                                   PLAINHAND_FAKE_LATEST
//
// Every other URL goes to the real curl. So a public release (a tag such as v1.4.2) and an
// unpublished candidate commit install through the same script, from the same kind of
// tarball GitHub serves, without pushing anything. Nothing reads or writes the developer's
// own ~/.plainhand, ~/.claude, ~/.codex or shell startup files.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const REPO_PREFIX = 'Plainhand';
// AI provider accounts, cloud credentials and tokens a developer may have exported.
export const CREDENTIAL_ENV = /^(ANTHROPIC_|CLAUDE_|OPENAI_|CODEX_|GEMINI_|GOOGLE_|GH_|GITHUB_|AWS_|AZURE_|VERCEL_|SUPABASE_|NPM_TOKEN$|NODE_AUTH_TOKEN$)|(_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i;

// The file name a ref's tarball is kept under (refs/heads/main → refs_heads_main.tar.gz).
export const tarballName = ref => `${String(ref).replace(/[^A-Za-z0-9._-]/g, '_')}.tar.gz`;

// Archives `commit` from the repository at `repo` the way codeload does: one top folder,
// Plainhand-<something>, holding the tracked files at that commit.
export function archiveCommit({ repo, commit, dir, ref }) {
  const sha = execFileSync('git', ['-C', repo, 'rev-parse', `${commit}^{commit}`], { encoding: 'utf8' }).trim();
  const file = path.join(dir, tarballName(ref));
  execFileSync('git', ['-C', repo, 'archive', '--format=tar.gz', `--prefix=${REPO_PREFIX}-${sha.slice(0, 12)}/`, '-o', file, sha]);
  return { ref, sha, file };
}

const curlShim = `#!/bin/sh
# Release-readiness benchmark stand-in for curl (benchmarks/lib/fake-user.mjs).
log="\${PLAINHAND_FAKE_CURL_LOG:-/dev/null}"
if [ "\${PLAINHAND_FAKE_OFFLINE:-}" = 1 ]; then
  echo "curl: (6) Could not resolve host" >&2
  exit 6
fi
url=""; out=""; want_effective=0; prev=""
for arg in "$@"; do
  case "$prev" in -o) out="$arg" ;; -w) case "$arg" in *url_effective*) want_effective=1 ;; esac ;; esac
  case "$arg" in http://*|https://*) url="$arg" ;; esac
  prev="$arg"
done
case "$url" in
  https://codeload.github.com/akhan157/Plainhand/tar.gz/*)
    ref="\${url#https://codeload.github.com/akhan157/Plainhand/tar.gz/}"
    name=$(printf '%s' "$ref" | sed 's/[^A-Za-z0-9._-]/_/g').tar.gz
    file="$PLAINHAND_FAKE_TARBALLS/$name"
    echo "codeload $ref -> $file" >> "$log"
    if [ ! -f "$file" ]; then echo "curl: (22) The requested URL returned error: 404 (no local tarball for $ref)" >&2; exit 22; fi
    if [ -n "$out" ]; then cp "$file" "$out"; else cat "$file"; fi
    exit 0 ;;
  https://github.com/akhan157/Plainhand/releases/latest)
    echo "latest -> \${PLAINHAND_FAKE_LATEST:-}" >> "$log"
    if [ -z "\${PLAINHAND_FAKE_LATEST:-}" ]; then echo "curl: (6) Could not resolve host: github.com" >&2; exit 6; fi
    if [ "$want_effective" = 1 ]; then printf '%s' "https://github.com/akhan157/Plainhand/releases/tag/$PLAINHAND_FAKE_LATEST"; fi
    exit 0 ;;
esac
echo "passthrough $url" >> "$log"
exec "$PLAINHAND_REAL_CURL" "$@"
`;

// Creates a fake user. `tarballs` is the shared folder of archived refs; `latest` is the
// tag the shim reports as the newest GitHub release.
export async function createFakeUser({ name = 'user', tarballs, latest = null, base = os.tmpdir(), shell = '/bin/bash' } = {}) {
  const realCurl = execFileSync('sh', ['-c', 'command -v curl || true'], { encoding: 'utf8' }).trim();
  if (!path.isAbsolute(realCurl)) throw new Error('curl is not installed on an absolute PATH; install.sh needs it.');
  const home = await mkdtemp(path.join(base, `plainhand-fake-${name}-`));
  const shimDir = path.join(home, '.fake-bin');
  await mkdir(shimDir, { recursive: true });
  await writeFile(path.join(shimDir, 'curl'), curlShim);
  await chmod(path.join(shimDir, 'curl'), 0o755);
  const curlLog = path.join(home, 'fake-curl.log');
  await writeFile(curlLog, '');
  const user = {
    name, home, shimDir, curlLog, tarballs, latest, shell,
    plainhandHome: path.join(home, '.plainhand'),
    binDir: path.join(home, '.local', 'bin'),
    get launcher() { return path.join(this.binDir, 'plainhand'); },
    get appRoot() { return path.join(this.plainhandHome, 'app'); },
    get workspace() { return path.join(this.plainhandHome, 'workspace'); },
    env(extra = {}) {
      // A login PATH with the shim first. The developer's ~/.local/bin is left out, so a
      // launcher already installed for the real user can never answer for the fake one.
      const realHome = os.homedir();
      const kept = String(process.env.PATH || '').split(path.delimiter)
        .filter(dir => dir && !dir.startsWith(path.join(realHome, '.local', 'bin')) && !dir.startsWith(path.join(realHome, '.plainhand')));
      const env = {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        SHELL: shell,
        XDG_DATA_HOME: path.join(home, '.local', 'share'),
        XDG_CONFIG_HOME: path.join(home, '.config'),
        PATH: [shimDir, ...kept].join(path.delimiter),
        PLAINHAND_FAKE_TARBALLS: tarballs,
        PLAINHAND_FAKE_CURL_LOG: curlLog,
        PLAINHAND_REAL_CURL: realCurl,
        ...(this.latest ? { PLAINHAND_FAKE_LATEST: this.latest } : {}),
        npm_config_update_notifier: 'false',
        ...extra,
      };
      // Never inherit the developer's Plainhand settings, AI accounts or other credentials:
      // a fake user has no account, so nothing it runs can spend anyone's quota or money.
      for (const key of Object.keys(env)) {
        if (/^PLAINHAND_(HOME|BIN_DIR|PORT|VERSION|APP_ROOT|DATA_ROOT|CONNECTORS)$/.test(key)) delete env[key];
        else if (CREDENTIAL_ENV.test(key)) delete env[key];
      }
      Object.assign(env, extra);
      return env;
    },
    async cleanup() { await rm(home, { recursive: true, force: true }); },
  };
  return user;
}

// Runs a command as the fake user and resolves { code, output, ms }. Never rejects on a
// non-zero exit; the caller decides.
export function runAs(user, command, args, { env = {}, timeout = 15 * 60_000, cwd, input } = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(command, args, { cwd: cwd || user.home, env: user.env(env), stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '';
    if (child.stdin) {
      child.stdin.on('error', error => {
        if (error.code !== 'EPIPE') output += '\nstdin error: ' + error.message;
      });
      child.stdin.end(input);
    }
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } output += `\n[timed out after ${timeout} ms]`; }, timeout);
    child.on('error', error => { output += `\nspawn error: ${error.message}`; });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code: code ?? (signal ? 128 : -1), signal, output, ms: Date.now() - started }); });
  });
}

// The README line, run as the fake user with PLAINHAND_VERSION pinned to `version`
// (latest, main, vX.Y.Z or a full commit). Feed the installer text to sh on stdin.
export function installWithReadmeLine(user, { version, installer, args = ['--no-start'], env = {} }) {
  if (!installer?.trim()) throw new Error('Missing install.sh contents');
  return runAs(user, 'sh', ['-s', '--', ...args], {
    input: installer,
    env: { PLAINHAND_VERSION: version, ...env },
  });
}

// Reads one file from a commit without checking it out.
export function showFile(repo, commit, file) {
  return execFileSync('git', ['-C', repo, 'show', `${commit}:${file}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

export async function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}
