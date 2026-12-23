import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, copyFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(desktop);
const target = path.join(desktop, 'build', 'runtime');

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const include = /^(?:src\/|providers\/)/;

for (const rel of tracked) {
  if (!(include.test(rel) || ['package.json', 'LICENSE', 'VERSION'].includes(rel))) continue;
  const dest = path.join(target, rel);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(path.join(root, rel), dest);
}

const install = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
  cwd: target,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (install.status !== 0) throw new Error('Failed to install Plainhand v2 desktop runtime dependencies.');

await writeFile(path.join(target, '.plainhand-v2-runtime'), '2.0.0-neon\n');
console.log(`Staged Plainhand v2 desktop runtime at ${target}`);
