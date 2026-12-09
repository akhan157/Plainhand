// The clean-machine journey (tests/clean-machine-journey.mjs) leans on three helpers that
// only run on the CI machines. These checks keep them honest on every platform that runs the suite:
//   - the stand-in `claude` answers Plainhand's real calls the way the product reads them;
//   - the installers accept a full commit or a branch, and still refuse anything else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { executeAgent, CLI_INSTRUCTIONS, windowsShellCommand, claudeModelArgs } from '../plainhand/agents.mjs';
import { installFakeClaude } from './helpers/journey-fake-claude.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';

test('the stand-in claude answers Plainhand’s calls, streamed or not, and logs the arguments it received', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-journey-claude-'));
  const logFile = path.join(dir, 'calls.log');
  const previous = process.env.PATH;
  try {
    await installFakeClaude({ dir: path.join(dir, 'bin'), appRoot: root, logFile });
    process.env.PATH = `${path.join(dir, 'bin')}${path.delimiter}${previous}`;
    assert.deepEqual(await executeAgent('claude', 'Return {"ok":true}. This is a connection test; no candidate data is included.', {}), { ok: true });
    const evaluated = await executeAgent('claude', 'Evaluate this job against the candidate evidence.', { job: { title: 'Engineer' } }, { onText: () => {} });
    assert.equal(evaluated.recommendation, 'Apply');
    await assert.rejects(executeAgent('claude', 'A task nobody wrote a reply for.', {}), /not signed in|Something went wrong while talking to Claude/);
    const calls = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(calls.map(call => call.ok), [true, true, false]);
    for (const { argv } of calls) {
      assert.equal(argv[argv.indexOf('--tools') + 1], '');
      assert.equal(argv[argv.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
      assert.equal(argv[argv.indexOf('--system-prompt') + 1], CLI_INSTRUCTIONS);
    }
    assert.ok(calls[1].argv.includes('stream-json'), 'the streamed call asked for stream-json');
  } finally {
    process.env.PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('install.sh installs a full commit or a branch and refuses other versions', { skip: win && 'install.sh runs under sh' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-installer-ref-'));
  try {
    // A curl that records the address it was asked for and then fails, so nothing is installed.
    await writeFile(path.join(dir, 'curl'), `#!/bin/sh\nfor arg in "$@"; do case "$arg" in https://*) printf '%s\\n' "$arg" >> "${dir}/urls";; esac; done\nexit 22\n`);
    await chmod(path.join(dir, 'curl'), 0o755);
    const install = version => spawnSync('sh', [path.join(root, 'install.sh'), '--no-start'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, PLAINHAND_HOME: path.join(dir, 'home'), PLAINHAND_BIN_DIR: path.join(dir, 'bin'), PLAINHAND_VERSION: version },
    });
    const sha = 'db8ec5787ba54ba21fd9fa2a7af8cf070363cda8';
    const asked = async () => (await readFile(path.join(dir, 'urls'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).at(-1);
    install(sha);
    assert.equal(await asked(), `https://codeload.github.com/akhan157/Plainhand/tar.gz/${sha}`);
    install('refs/heads/ci/clean-machine-journey');
    assert.equal(await asked(), 'https://codeload.github.com/akhan157/Plainhand/tar.gz/refs/heads/ci/clean-machine-journey');
    for (const bad of ['db8ec57', 'latset', 'refs/tags/v1', 'main; rm -rf ~', 'refs/heads/../x y']) {
      const result = install(bad);
      assert.equal(result.status, 2, `${bad}: ${result.stderr}`);
      assert.match(result.stderr, /PLAINHAND_VERSION must be latest, main, a release tag such as v1\.1\.2, a full commit, or refs\/heads\/<branch>\./);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// What a Windows program's C runtime makes of a command line (CommandLineToArgvW rules).
function windowsSplit(line) {
  const args = [];
  let current = '', has = false, quoted = false;
  for (let i = 0; i < line.length; i++) {
    let slashes = 0;
    while (line[i] === '\\') { slashes++; i++; }
    if (line[i] === '"') {
      current += '\\'.repeat(Math.floor(slashes / 2)); has = true;
      if (slashes % 2) current += '"'; else quoted = !quoted;
    } else {
      current += '\\'.repeat(slashes);
      if (i >= line.length) break;
      if (/\s/.test(line[i]) && !quoted) { if (has || current) args.push(current); current = ''; has = false; } else { current += line[i]; has = true; }
    }
  }
  if (has || current) args.push(current);
  return args;
}

test('on Windows every argument reaches a .cmd command whole: empty, JSON, a sentence, a path with spaces', () => {
  const args = ['-p', '--output-format', 'json', '--tools', '', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', ...claudeModelArgs({ PLAINHAND_CLAUDE_MODEL: 'sonnet', PLAINHAND_CLAUDE_EFFORT: 'low' }), '--system-prompt', CLI_INSTRUCTIONS,
    '-c', 'model_instructions_file="C:\\Users\\Ana Lopez\\AppData\\Local\\Temp\\plainhand-agent-x\\instructions.txt"', 'ends with a slash\\', 'say "hi" & (bye)'];
  const command = 'C:\\Users\\Ana Lopez\\.plainhand\\app\\node_modules\\.bin\\claude.cmd';
  assert.deepEqual(windowsSplit(windowsShellCommand(command, args)), [command, ...args]);
  assert.equal(windowsShellCommand('claude', ['--tools', '', 'plain-1.2']), 'claude --tools "" plain-1.2');
});
