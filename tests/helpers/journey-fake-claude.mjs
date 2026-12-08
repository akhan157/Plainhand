// A stand-in `claude` command for the clean-machine journey. It sits on PATH where
// Plainhand looks for the real one, answers `--help` and `auth status` like a signed-in
// CLI, and answers every `-p` call with the same deterministic replies the in-process UI
// tests use (plainhand/test-fixtures.mjs, read from the installed app). Never used by the app.
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const script = (appRoot, logFile) => `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const LOG = ${JSON.stringify(logFile)};
const argv = process.argv.slice(2);
const log = entry => { try { appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\\n'); } catch {} };
if (argv.includes('--version')) { console.log('2.0.0 (Claude Code, journey stand-in)'); process.exit(0); }
if (argv[0] === 'auth' && argv[1] === 'status') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
if (!argv.includes('-p')) { console.log('Usage: claude [options] (journey stand-in)'); process.exit(0); }
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.on('end', async () => {
  try {
    const marker = prompt.indexOf('TASK:\\n'), split = prompt.indexOf('\\n\\nINPUT DATA:\\n');
    if (marker < 0 || split < 0) throw new Error('The prompt has no TASK and INPUT DATA sections.');
    const instruction = prompt.slice(marker + 6, split), data = JSON.parse(prompt.slice(split + '\\n\\nINPUT DATA:\\n'.length));
    const { fixtureAgent } = await import(${JSON.stringify(pathToFileURL(path.join(appRoot, 'plainhand', 'test-fixtures.mjs')).href)});
    const reply = fixtureAgent('claude', instruction, data);
    log({ ok: true, instruction: instruction.slice(0, 48), argv });
    const envelope = { type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(reply), usage: { input_tokens: 10, output_tokens: 10 } };
    process.stdout.write(argv.includes('stream-json') ? JSON.stringify(envelope) + '\\n' : JSON.stringify(envelope));
  } catch (error) {
    log({ ok: false, error: error.message, argv });
    process.stderr.write('journey stand-in: ' + error.message + '\\n');
    process.exit(1);
  }
});
`;

// Writes claude (macOS/Linux) or claude.cmd (Windows) plus its script into `dir`, and
// returns `dir` for the caller to put first on PATH. `logFile` receives one JSON line per call.
export async function installFakeClaude({ dir, appRoot, logFile, platform = process.platform }) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'claude.mjs'), script(appRoot, logFile));
  if (platform === 'win32') {
    // As npm writes it: a batch file that hands every argument to node. The node on the
    // server's PATH is the one the installer downloaded.
    await writeFile(path.join(dir, 'claude.cmd'), '@echo off\r\nnode "%~dp0claude.mjs" %*\r\n');
  } else {
    const shim = path.join(dir, 'claude');
    await writeFile(shim, '#!/bin/sh\nexec node "$(dirname "$0")/claude.mjs" "$@"\n');
    await chmod(shim, 0o755);
  }
  return dir;
}
