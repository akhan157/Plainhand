// Starts the real app on a throwaway workspace, with a hidden window, and drives the
// Studio end to end. Never touches the real keychain, profile or a running Plainhand.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), require = createRequire(path.join(desktop, 'package.json'));
const packaged = process.env.PLAINHAND_SMOKE_BINARY || '';
if (packaged && !existsSync(packaged)) throw new Error(`No app at ${packaged}`);
const home = await mkdtemp(path.join(tmpdir(), 'ph-smoke-'));
await mkdir(path.join(home, 'temp'));
const args = [...(packaged ? [] : [process.env.PLAINHAND_SMOKE_APP || desktop]), '--desktop-smoke', `--user-data-dir=${home}`, '--password-store=basic', '--use-mock-keychain'];
if (process.platform === 'linux') args.push(`--ozone-platform=${process.env.PLAINHAND_SMOKE_OZONE || 'headless'}`, '--disable-gpu');
const env = { ...process.env, PLAINHAND_DESKTOP_TEST_DATA: home, PLAINHAND_DEBUG: '1', TMPDIR: path.join(home, 'temp'), TEMP: path.join(home, 'temp'), TMP: path.join(home, 'temp'), XDG_CONFIG_HOME: path.join(home, 'config'), XDG_CACHE_HOME: path.join(home, 'cache') };
if (!packaged) env.PLAINHAND_SMOKE_SCRIPT ||= path.join(desktop, 'scripts/studio-smoke.cjs');
for (const name of ['ELECTRON_RUN_AS_NODE', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS']) delete env[name];

const child = spawn(packaged || require('electron'), args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '', errors = '';
child.stdout.on('data', chunk => { output += chunk; process.stdout.write(String(chunk).split('\n').filter(l => /^(DESKTOP_SMOKE|  )/.test(l)).map(l => `${l}\n`).join('')); });
child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-8000); if (process.env.PLAINHAND_SMOKE_VERBOSE) process.stderr.write(chunk); });
const timer = setTimeout(() => child.kill('SIGKILL'), 60 * 1000);
try {
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  if (code !== 0 || !output.includes('DESKTOP_SMOKE_READY')) throw new Error(`The desktop smoke check failed (${code}).\n${errors}`);
  if (!packaged) JSON.parse(await readFile(path.join(home, 'workspace-v2/workspace.json'), 'utf8'));
  if (await access(path.join(home, 'workspace')).then(() => true, () => false)) throw new Error('A version 1 workspace folder was created.');
  console.log('DESKTOP_SMOKE_CLEAN_EXIT');
} finally { clearTimeout(timer); await rm(home, { recursive: true, force: true }); }
