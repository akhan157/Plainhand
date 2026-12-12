// A stand-in `claude` program for the release-readiness benchmark's installed-product
// scenarios. Unlike tests/helpers/journey-fake-claude.mjs (always succeeds), its behavior
// is read from a control file on every call, so one running Plainhand can meet a usage
// limit, a signed-out account or a hung call, and then a working account, without a
// restart, the way a person's real account changes under a running app.
//
// Control file (JSON), all fields optional:
//   { "mode": "ok" | <a FAKE_CLAUDE_OUTPUT failure mode> | "hang" | "garbage",
//     "score": <number>      evaluation score to report instead of the fixture's 4.4,
//     "auth": "signed-in" | "signed-out",
//     "installed": true | false }
// Successful answers come from the installed app's own plainhand/test-fixtures.mjs, the
// same deterministic replies the in-process tests use. Fictional data only.
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FAKE_CLAUDE_OUTPUT } from '../../tests/helpers/fake-claude.mjs';

const script = ({ appRoot, logFile, controlFile }) => `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
const LOG = ${JSON.stringify(logFile)};
const CONTROL = ${JSON.stringify(controlFile)};
const OUTPUTS = ${JSON.stringify(FAKE_CLAUDE_OUTPUT)};
const argv = process.argv.slice(2);
const log = entry => { try { appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...entry }) + '\\n'); } catch {} };
let control = {};
try { control = JSON.parse(readFileSync(CONTROL, 'utf8')); } catch {}
if (control.installed === false) { process.stderr.write('claude: command not found\\n'); process.exit(127); }
if (argv.includes('--version')) { console.log('2.1.0 (Claude Code, release-readiness stand-in)'); process.exit(0); }
if (argv.includes('--help')) { console.log('Usage: claude [options]'); process.exit(0); }
if (argv[0] === 'auth' && argv[1] === 'status') {
  const signedIn = control.auth !== 'signed-out';
  console.log(JSON.stringify({ loggedIn: signedIn }));
  process.exit(signedIn ? 0 : 1);
}
if (!argv.includes('-p')) { console.log('Usage: claude [options]'); process.exit(0); }
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.on('end', async () => {
  const mode = control.mode || 'ok';
  const marker = prompt.indexOf('TASK:\\n'), split = prompt.indexOf('\\n\\nINPUT DATA:\\n');
  const instruction = marker >= 0 && split >= 0 ? prompt.slice(marker + 6, split) : '';
  log({ mode, instruction: instruction.slice(0, 60) });
  if (mode === 'hang') { setInterval(() => {}, 1 << 30); return; }
  if (mode === 'garbage') { process.stdout.write('this is not json at all\\n'); process.exit(0); }
  if (mode !== 'ok') {
    const [stream, text, code] = OUTPUTS[mode] || OUTPUTS.unknown;
    (stream === 'stdout' ? process.stdout : process.stderr).write(text + '\\n', () => process.exit(code));
    return;
  }
  try {
    if (!instruction) throw new Error('The prompt has no TASK and INPUT DATA sections.');
    const data = JSON.parse(prompt.slice(split + '\\n\\nINPUT DATA:\\n'.length));
    const { fixtureAgent } = await import(${JSON.stringify(pathToFileURL(path.join(appRoot, 'plainhand', 'test-fixtures.mjs')).href)});
    const reply = fixtureAgent('claude', instruction, data);
    if (typeof control.score === 'number' && instruction.includes('Evaluate this') && reply && typeof reply === 'object') {
      reply.score = control.score;
      if (control.score < 4) { reply.recommendation = 'Skip'; reply.summary = 'Few of the hard requirements are covered by your sources.'; }
    }
    const envelope = { type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(reply), usage: { input_tokens: 10, output_tokens: 10 } };
    process.stdout.write(argv.includes('stream-json') ? JSON.stringify(envelope) + '\\n' : JSON.stringify(envelope));
  } catch (error) {
    log({ ok: false, error: error.message });
    process.stderr.write('Error: ' + error.message + '\\n');
    process.exit(1);
  }
});
`;

export async function installScenarioClaude({ dir, appRoot, logFile, controlFile, control = { mode: 'ok' } }) {
  await mkdir(dir, { recursive: true });
  await writeFile(controlFile, JSON.stringify(control));
  await writeFile(logFile, '');
  await writeFile(path.join(dir, 'claude.mjs'), script({ appRoot, logFile, controlFile }));
  const shim = path.join(dir, 'claude');
  await writeFile(shim, '#!/bin/sh\nexec node "$(dirname "$0")/claude.mjs" "$@"\n');
  await chmod(shim, 0o755);
  return {
    dir,
    set: next => writeFile(controlFile, JSON.stringify(next)),
  };
}
