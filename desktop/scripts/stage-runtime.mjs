import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, copyFile, lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalPath, isInside, replaceGeneratedDirectory, statIfPresent } from '../../lib/generated-output.mjs';

const desktop = await realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
// --source <checkout> and --target <dir> default to this checkout and
// desktop/build/runtime; they exist for checks that stage into a scratch folder.
const option = name => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : null; };
const codeRoot = path.dirname(desktop);
const root = await realpath(option('--source') || codeRoot);
const defaultTarget = path.join(desktop, 'build/runtime');
const target = option('--target') || defaultTarget;
const home = await canonicalPath(path.resolve(homedir()));
const markerName = '.plainhand-staged-runtime';
const marker = 'Plainhand desktop runtime v1\n';

const overlapsSource = candidate => isInside(home, candidate) || [root, codeRoot].some(checkout =>
  isInside(checkout, candidate) || (isInside(candidate, checkout) && !(checkout === codeRoot && target === defaultTarget && candidate === defaultTarget)));

await replaceGeneratedDirectory(target, {
  validatePath(resolved) {
    if ((target === defaultTarget && resolved !== defaultTarget) || overlapsSource(target) || overlapsSource(resolved)) {
      throw new Error(`Refusing to stage into ${target}: it overlaps the source checkout or home directory.`);
    }
  },
  async isGenerated(resolved) {
    const markerPath = path.join(resolved, markerName);
    if ((await statIfPresent(markerPath))?.isFile() && await readFile(markerPath, 'utf8') === marker) return true;
    // Recognize runtime directories created by earlier versions at the default location.
    return resolved === defaultTarget
      && (await statIfPresent(path.join(resolved, 'plainhand-server.mjs')))?.isFile()
      && (await statIfPresent(path.join(resolved, 'desktop')))?.isDirectory()
      && (await statIfPresent(path.join(resolved, 'desktop', 'server-child.mjs')))?.isFile();
  },
  build: stageRuntime,
});

console.log(`Staged system runtime at ${target}`);

async function stageRuntime(staged) {
  // Tracked system source only. Never copy an entire checkout or workspace.
  const system = /^(?:plainhand\/|lib\/|providers\/|dashboard\/node\/|dashboard-web\/|templates\/|modes\/)/;
  const excluded = /(?:^|\/)(?:_profile\.md|\.env[^/]*|node_modules)(?:\/|$)/;
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0');
  if (!tracked.includes('plainhand-server.mjs')) throw new Error('Missing tracked runtime source: plainhand-server.mjs');
  for (const name of tracked) {
    if (!(system.test(name) || ['plainhand-server.mjs', 'plainhand-mcp.mjs', 'LICENSE', 'VERSION'].includes(name)) || excluded.test(name)) continue;
    const source = path.join(root, name);
    if (!(await lstat(source)).isFile() || !isInside(await realpath(source), root)) {
      throw new Error(`Refusing non-file runtime source: ${name}`);
    }
    const destination = path.join(staged, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
  for (const name of ['package.json', 'package-lock.json']) await copyFile(path.join(desktop, 'runtime', name), path.join(staged, name));
  await mkdir(path.join(staged, 'desktop'), { recursive: true });
  await copyFile(path.join(desktop, 'src/server-child.mjs'), path.join(staged, 'desktop/server-child.mjs'));
  const install = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: staged, stdio: 'inherit', shell: process.platform === 'win32' });
  if (install.status !== 0) throw new Error('Runtime dependency installation failed');
  await writeFile(path.join(staged, markerName), marker);
}
