import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalPath, isInside, replaceGeneratedDirectory, statIfPresent } from '../../lib/generated-output.mjs';
import { artifactPath, buildDashboardPayload, loadArtifactMap } from './dashboard-data.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Build the read-only dashboard into a deployable static directory. `rootPath`
// holds the candidate workspace (data, reports, output); `codeRoot` holds the
// dashboard shell and templates. They are the same directory in the default
// layout and differ when the app runs with --data-root.
export async function buildStaticDashboard({
  rootPath = process.cwd(),
  codeRoot = APP_ROOT,
  outDir = path.join(path.resolve(rootPath), 'dashboard-static'),
  artifactMapPath = null,
  log = console.log,
} = {}) {
  rootPath = await canonicalPath(path.resolve(rootPath));
  codeRoot = await canonicalPath(path.resolve(codeRoot));
  outDir = path.resolve(outDir);

  artifactMapPath = artifactMapPath ? path.resolve(artifactMapPath) : null;
  const checkoutRoots = await Promise.all([codeRoot, canonicalPath(APP_ROOT)]);
  const sourceDirectories = ['dashboard', 'dashboard-web', 'fonts', 'lib', 'plainhand', 'templates', 'tests'];
  const inputPaths = [
    ...['data', 'reports', 'output', 'jds', 'batch', 'config', 'modes', 'interview-prep', 'writing-samples', ...sourceDirectories]
      .map(name => path.join(rootPath, name)),
    ...sourceDirectories.map(name => path.join(codeRoot, name)),
  ];
  if (artifactMapPath) inputPaths.push(artifactMapPath);
  const canonicalInputs = await Promise.all(inputPaths.map(input => canonicalPath(input).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return input;
  })));
  const inputs = [...inputPaths, ...canonicalInputs];
  const home = await canonicalPath(path.resolve(os.homedir()));
  const workspaceOutput = path.join(rootPath, 'dashboard-static');

  const overlapsInputs = target => isInside(home, target) || isInside(rootPath, target)
    || checkoutRoots.some(checkout => isInside(checkout, target)
      || (target !== workspaceOutput && isInside(target, checkout)))
    || inputs.some(input => isInside(target, input) || isInside(input, target));

  const { payload, artifactCount } = await replaceGeneratedDirectory(outDir, {
    validatePath(target) {
      if (overlapsInputs(outDir) || overlapsInputs(target)) {
        throw new Error(`Refusing to use dangerous output dir: ${outDir}`);
      }
    },
    async isGenerated(target) {
      return (await statIfPresent(path.join(target, 'index.html')))?.isFile()
        && (await statIfPresent(path.join(target, 'dashboard-data.json')))?.isFile();
    },
    build: staged => prepareDashboard({ rootPath, codeRoot, outDir: staged, artifactMapPath }),
  });

  log(`Built static dashboard in ${outDir}`);
  log(`Apps: ${payload.counts.all}`);
  log(`Artifacts copied: ${artifactCount}`);
  return { outDir, payload, artifactCount };
}

async function prepareDashboard({ rootPath, codeRoot, outDir, artifactMapPath }) {
  const importedMap = await loadArtifactMap(artifactMapPath);
  const localArtifacts = await indexLocalArtifacts(rootPath);
  const remoteArtifacts = Object.entries(importedMap).filter(([, url]) => /^https?:\/\//i.test(url));
  const availableMap = Object.fromEntries([
    ...Array.from(localArtifacts.keys(), key => [key, `/${key.split('/').map(encodeURIComponent).join('/')}`]),
    ...remoteArtifacts,
  ]);
  const payload = await buildDashboardPayload({
    rootPath,
    codeRoot,
    linkMode: 'hybrid',
    artifactMap: availableMap,
    localArtifacts,
  });
  const artifactCount = await copyReferencedArtifacts({ outDir, payload, availableMap, localArtifacts });

  await writeDashboardPage({
    sourcePath: path.join(codeRoot, 'dashboard-web', 'terminal.html'),
    destinationPath: path.join(outDir, 'index.html'),
    dataUrl: '/dashboard-data.json',
  });
  await writeDashboardPage({
    sourcePath: path.join(codeRoot, 'dashboard-web', 'terminal.html'),
    destinationPath: path.join(outDir, 'terminal', 'index.html'),
    dataUrl: '/dashboard-data.json',
  });
  await copyFile(path.join(codeRoot, 'dashboard-web', 'login.html'), path.join(outDir, 'login', 'index.html'));

  await copyFile(path.join(codeRoot, 'dashboard-web', 'app.js'), path.join(outDir, 'assets', 'app.js'));
  await copyFile(path.join(codeRoot, 'dashboard-web', 'favicon.svg'), path.join(outDir, 'assets', 'favicon.svg'));
  await copyFile(path.join(codeRoot, 'dashboard-web', 'manifest.webmanifest'), path.join(outDir, 'manifest.webmanifest'));
  await copyFile(path.join(codeRoot, 'dashboard-web', 'sw.js'), path.join(outDir, 'sw.js'));
  await copyFile(path.join(codeRoot, 'dashboard-web', 'offline.html'), path.join(outDir, 'offline.html'));
  await copyFile(path.join(codeRoot, 'dashboard-web', 'apple-touch-icon.png'), path.join(outDir, 'apple-touch-icon.png'));
  for (const iconName of ['icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png']) {
    await copyFile(path.join(codeRoot, 'dashboard-web', 'icons', iconName), path.join(outDir, 'icons', iconName));
  }
  await copyFile(path.join(codeRoot, 'dashboard', 'node', 'dashboard-auth-middleware.js'), path.join(outDir, 'middleware.js'));

  const fontsDir = path.join(codeRoot, 'fonts');
  const fontsAvailable = existsSync(fontsDir);
  if (fontsAvailable) await fs.mkdir(path.join(outDir, 'assets', 'fonts'), { recursive: true });
  await copyCssWithFontRewrite({
    sourcePath: path.join(codeRoot, 'dashboard-web', 'styles.css'),
    destinationPath: path.join(outDir, 'assets', 'styles.css'),
    fontsAvailable,
  });
  await copyCssWithFontRewrite({
    sourcePath: path.join(codeRoot, 'dashboard-web', 'terminal.css'),
    destinationPath: path.join(outDir, 'assets', 'terminal.css'),
    fontsAvailable,
  });
  await copyCssWithFontRewrite({
    sourcePath: path.join(codeRoot, 'dashboard-web', 'login.css'),
    destinationPath: path.join(outDir, 'assets', 'login.css'),
    fontsAvailable,
  });

  if (fontsAvailable) {
    for (const fontName of await fs.readdir(fontsDir)) {
      await copyFile(path.join(fontsDir, fontName), path.join(outDir, 'assets', 'fonts', fontName));
    }
  }

  await fs.writeFile(path.join(outDir, 'dashboard-data.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await fs.writeFile(
    path.join(outDir, 'vercel.json'),
    `${JSON.stringify({
      cleanUrls: false,
      headers: [
        {
          source: '/(dashboard-data\\.json|reports/.*|output/.*)',
          headers: [
            { key: 'Cache-Control', value: 'private, no-store' },
          ],
        },
        {
          source: '/sw\\.js',
          headers: [
            { key: 'Cache-Control', value: 'no-cache' },
            { key: 'Service-Worker-Allowed', value: '/' },
          ],
        },
      ],
    }, null, 2)}\n`,
    'utf8',
  );

  return { payload, artifactCount };
}

// Only regular files resolved inside their original workspace artifact root
// can become local publication sources.
async function indexLocalArtifacts(rootPath) {
  const localArtifacts = new Map();
  for (const directory of ['reports', 'output']) {
    const root = path.join(rootPath, directory);
    if (!(await statIfPresent(root))?.isDirectory()) continue;
    for (const relative of await listFiles(root)) {
      const segments = [directory, ...relative.split(path.sep)];
      if (segments.some(segment => segment.includes('\\'))) continue;
      const key = artifactPath(segments.join('/'));
      if (!key) continue;
      const file = path.join(root, relative);
      const resolved = await resolveLocalArtifact(file, root);
      if (resolved) localArtifacts.set(key, { file: resolved, root });
    }
  }
  return localArtifacts;
}

async function resolveLocalArtifact(file, root) {
  const resolved = await fs.realpath(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (resolved && isInside(resolved, root) && (await statIfPresent(resolved))?.isFile()) return resolved;
  return null;
}

async function copyReferencedArtifacts({ outDir, payload, availableMap, localArtifacts }) {
  const referenced = new Set(payload.apps.flatMap(app => [
    app.reportUrl,
    ...app.outputFiles.map(file => file.url),
    ...(app.timeline?.artifacts.map(artifact => artifact.url) ?? []),
  ]));
  let copied = 0;
  for (const [relative, { file, root }] of localArtifacts) {
    const url = availableMap[relative];
    if (!url.startsWith('/') || !referenced.has(url)) continue;
    const source = await resolveLocalArtifact(file, root);
    if (!source) continue;
    await copyFile(source, path.join(outDir, relative));
    copied++;
  }
  return copied;
}

async function listFiles(directory, prefix = '') {
  let entries;
  try { entries = await fs.readdir(path.join(directory, prefix), { withFileTypes: true }); } catch { return []; }
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(directory, relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
}

async function writeDashboardPage({ sourcePath, destinationPath, dataUrl }) {
  const raw = await fs.readFile(sourcePath, 'utf8');
  const updated = raw.replace(
    /<meta name="dashboard-data-url" content="[^"]*">/,
    `<meta name="dashboard-data-url" content="${dataUrl}">`,
  );
  await fs.mkdir(path.dirname(destinationPath), { recursive: true });
  await fs.writeFile(destinationPath, updated, 'utf8');
}

// The shell ships without the optional Iosevka font files. Keep the CSS usable
// by dropping the @font-face blocks that would otherwise request 404s; the font
// stacks below them still resolve to the system fallbacks.
async function copyCssWithFontRewrite({ sourcePath, destinationPath, fontsAvailable }) {
  let raw = await fs.readFile(sourcePath, 'utf8');
  if (!fontsAvailable) raw = raw.replace(/@font-face\s*\{[^}]*\}\s*/g, '');
  raw = raw.replaceAll('/file/fonts/', '/assets/fonts/');
  await fs.writeFile(destinationPath, raw, 'utf8');
}

async function copyFile(sourcePath, destinationPath) {
  await fs.mkdir(path.dirname(destinationPath), { recursive: true });
  await fs.copyFile(sourcePath, destinationPath);
}

function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) {
      result[key] = true;
      continue;
    }
    result[key] = value;
    i += 1;
  }
  return result;
}

function printHelp() {
  console.log('Usage: node dashboard/node/build-dashboard-static.mjs [--path <workspace-dir>] [--code-root <app-dir>] [--out <dir>] [--artifact-map <json-path>]');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  try {
    await buildStaticDashboard({
      rootPath: path.resolve(args.path || process.cwd()),
      codeRoot: path.resolve(args['code-root'] || APP_ROOT),
      ...(args.out ? { outDir: path.resolve(args.out) } : {}),
      ...(args['artifact-map'] ? { artifactMapPath: path.resolve(args['artifact-map']) } : {}),
    });
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
