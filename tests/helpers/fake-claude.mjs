// A stand-in for the Claude program that prints the wording the real one was seen to
// print (from the novice audit of 2026-12-08), so the app's handling of each failure is
// tested against real text instead of invented text. Fictional data only.
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// What the program prints for each mode: [stream, text, exit code].
export const FAKE_CLAUDE_OUTPUT = {
  // The real five-hour limit: a JSON result that says it failed, with the reset time.
  'limit-json': ['stdout', JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: null, api_error: 'usage_limit_reached', result: 'You\'ve hit your 5-hour limit · resets 7:50pm (America/New_York)', session_id: 'test-session', total_cost_usd: 0 }), 1],
  // The newer wording, without the JSON field.
  'limit-text': ['stderr', 'You\'ve hit your limit · resets 6pm (America/Chicago)', 1],
  network: ['stderr', 'API Error: Unable to connect to API (ConnectionRefused)', 1],
  'free-plan': ['stderr', 'Your account does not have access to Claude Code. Please run /login.', 1],
  overloaded: ['stderr', 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 1],
  timeout: ['stderr', 'API Error: Request timed out.', 1],
  'signed-out': ['stderr', 'Invalid API key · Please run /login', 1],
  unknown: ['stderr', 'Error: kaboom', 1],
  // A normal answer: a result envelope holding a JSON reply.
  ok: ['stdout', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"ok":true}', total_cost_usd: 0 }), 0],
};

// Writes an executable named `claude` into a new folder and returns the folder. Put the
// folder first on PATH. FAKE_CLAUDE_MODE picks the behavior; `--version`, `--help` and
// `auth status` always succeed. With FAKE_CLAUDE_LOGIN=1 the program also plays the
// browser sign-in: it prints a sign-in link and "Paste code here", then reads one line.
export async function fakeClaudeDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-fake-claude-'));
  const script = `#!/usr/bin/env node
const outputs = ${JSON.stringify(FAKE_CLAUDE_OUTPUT)};
const args = process.argv.slice(2);
const done = code => process.exit(code);
if (args.includes('--version')) { console.log('2.1.0 (Claude Code)'); done(0); }
else if (args.includes('--help')) { console.log('Usage: claude [options]'); done(0); }
else if (args[0] === 'auth' && args[1] === 'status') { console.log('{"loggedIn":true}'); done(0); }
else if (args[0] === 'auth' && args[1] === 'login') {
  const mode = process.env.FAKE_CLAUDE_LOGIN || 'wrong-code';
  console.log('Opening browser to sign in…');
  console.log('If the browser did not open, visit: https://claude.ai/oauth/authorize?code=true&client_id=fake&state=abc');
  console.log('Paste code here if prompted >');
  let input = '';
  process.stdin.on('data', chunk => {
    input += chunk;
    if (!input.includes('\\n')) return;
    if (mode === 'wrong-code') { console.log('Invalid code. Please make sure the full code was copied'); done(1); }
    // 'ignore-code' says nothing: the person pasted something and Claude never answers.
  });
  process.stdin.on('end', () => { if (mode === 'abandon') done(1); });
} else {
  let prompt = '';
  process.stdin.on('data', chunk => { prompt += chunk; });
  process.stdin.on('end', () => {
    const [stream, text, code] = outputs[process.env.FAKE_CLAUDE_MODE || 'ok'];
    (stream === 'stdout' ? process.stdout : process.stderr).write(text + '\\n', () => done(code));
  });
}
`;
  const file = path.join(dir, 'claude');
  await writeFile(file, script);
  await chmod(file, 0o755);
  return dir;
}
