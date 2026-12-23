// The page helper in real Chromium (see host.cjs), one subtest per case.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const desktop = path.resolve(import.meta.dirname, '../../desktop');
test('The page helper in a real page', { timeout: 60000 }, async t => {
  let electron; try { electron = createRequire(path.join(desktop, 'package.json'))('electron'); } catch { throw new Error('Electron is not installed. Run: npm --prefix desktop ci'); }
  const home = await mkdtemp(path.join(tmpdir(), 'ph-pages-')), env = { ...process.env, PLAINHAND_TEST_HOME: home };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'NODE_OPTIONS', 'NODE_TEST_CONTEXT']) delete env[name];
  try {
    const child = spawn(electron, [path.join(import.meta.dirname, 'host.cjs'), '--password-store=basic', '--use-mock-keychain', ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', errors = ''; child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { errors += c; });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    const results = out.split('\n').filter(l => l.startsWith('CASE ')).map(l => JSON.parse(l.slice(5)));
    assert.equal(code, 0, errors); assert.ok(results.length > 5, errors);
    for (const r of results) await t.test(r.name, () => { if (!r.ok) throw new Error(r.error); });
  } finally { await rm(home, { recursive: true, force: true }); }
});
