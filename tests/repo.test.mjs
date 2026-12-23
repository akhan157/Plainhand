// Rules the whole repository has to keep.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(f => f && existsSync(path.join(root, f)));
const read = file => readFileSync(path.join(root, file), 'utf8');
const json = file => JSON.parse(read(file));
const code = files.filter(f => /\.(mjs|cjs|js)$/.test(f) && !f.includes('/vendor/'));
const shipped = code.filter(f => /^(app|core|providers|extension|desktop\/src)\//.test(f));
const importsOf = text => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[;}\s])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[;\s])import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)|\brequire\(\s*['"]([^'"]+)['"]\s*\)/gm)].map(m => m[1] || m[2] || m[3] || m[4]);

test('the retired parts of version 1 are gone', () => {
  for (const gone of ['lib', 'modes', 'batch', 'dashboard', 'dashboard-web', 'plainhand', 'install.sh', 'install.ps1', 'api', 'solvers']) assert.ok(!files.some(f => f === gone || f.startsWith(`${gone}/`)), `${gone} is still here`);
});
test('nothing gets past a CAPTCHA, drives another browser or turns the sandbox off', () => {
  // The vendored form helper only names Playwright in its comments.
  const words = /playwright|puppeteer|--no-sandbox|no-sandbox|resolveChallenge|solveTurnstile|LocalAudioSolver|2captcha|supabase/i;
  const bad = shipped.filter(f => f !== 'core/apply/upstream/drive-action.mjs' && words.test(read(f)));
  assert.deepEqual(bad, []);
  assert.deepEqual(importsOf(read('core/apply/upstream/drive-action.mjs')).filter(i => !i.startsWith('.')), []);
  for (const file of ['package.json', 'desktop/package.json', 'desktop/runtime/package.json']) assert.doesNotMatch(read(file), /playwright|puppeteer|supabase/i, file);
});
test('every import resolves, and every package is one the app ships', () => {
  const engine = Object.keys(json('package.json').dependencies), shell = [...Object.keys(json('desktop/package.json').dependencies), 'electron'];
  assert.deepEqual(json('desktop/runtime/package.json').dependencies, json('package.json').dependencies);
  for (const file of shipped) for (const name of importsOf(read(file))) {
    if (name.startsWith('.')) { assert.ok(existsSync(path.join(root, path.dirname(file), name)), `${file} imports ${name}`); continue; }
    if (name.startsWith('node:') || builtinModules.includes(name)) continue;
    const allowed = file.startsWith('desktop/') ? shell : file.startsWith('core/') ? engine : [];
    assert.ok(allowed.some(p => name === p || name.startsWith(`${p}/`)), `${file} imports ${name}`);
  }
});
test('every action the window calls exists', () => {
  const service = read('core/service.mjs'), actions = new Set([...service.matchAll(/^\s+(?:async )?(?:'([\w.-]+)'|(\w+))\s*(?:\(|:)/gm)].map(m => m[1] || m[2]));
  const calls = files.filter(f => f.startsWith('app/js/')).flatMap(f => [...read(f).matchAll(/\b(?:call|useLive|work)\(\s*'([\w.-]+)'/g)].map(m => [f, m[1]]));
  assert.ok(calls.length > 40);
  assert.deepEqual(calls.filter(([, name]) => !actions.has(name)), []);
});
test('the workspace never reads or writes the files of version 1', () => {
  const store = shipped.filter(f => /^(core|desktop\/src)\//.test(f));
  assert.deepEqual(store.filter(f => /cv\.md|applications\.md|profile\.yml/.test(read(f))), []);
});
test('the versions agree', () => {
  const version = read('VERSION').trim().split(/\s+/)[0];
  for (const file of ['package.json', 'package-lock.json', 'desktop/package.json', 'desktop/package-lock.json', 'desktop/runtime/package.json', 'desktop/runtime/package-lock.json']) assert.equal(json(file).version, version, file);
  assert.equal(json('extension/manifest.json').version.split('.')[0], version.split('.')[0]);
});
test('the extension carries the current form helpers', () => {
  execFileSync(process.execPath, ['scripts/build-extension.mjs', '--check'], { cwd: root, stdio: 'pipe' });
});
test('links between documents lead somewhere', () => {
  const slug = text => text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
  for (const file of files.filter(f => f.endsWith('.md'))) for (const [, link] of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(https?:|mailto:)/.test(link)) continue;
    const [target, anchor] = link.split('#'), full = target ? path.join(path.dirname(file), target) : file;
    assert.ok(existsSync(path.join(root, full)), `${file} links to ${link}`);
    if (anchor && full.endsWith('.md')) assert.ok([...read(full).matchAll(/^#+\s+(.+)$/gm)].some(m => slug(m[1]) === anchor), `${file} links to ${link}`);
  }
});
test('scripts and workflows name files and commands that exist', () => {
  const scripts = { '': json('package.json').scripts, desktop: json('desktop/package.json').scripts };
  for (const file of files.filter(f => /^\.github\/|^(README|AGENTS|CONTRIBUTING)\.md$/.test(f))) {
    const text = read(file);
    for (const [, desktop, name] of text.matchAll(/npm (?:(--prefix desktop) )?run ([\w:-]+)/g)) assert.ok(scripts[desktop ? 'desktop' : ''][name] || (file.startsWith('.github/') && scripts.desktop[name]), `${file} runs ${name}`);
    for (const [, used] of text.matchAll(/\bnode ((?:desktop\/)?scripts\/[\w-]+\.\w+)/g)) assert.ok(existsSync(path.join(root, used)), `${file} runs ${used}`);
    for (const [, used] of text.matchAll(/uses: \.\/(\S+)/g)) assert.ok(existsSync(path.join(root, used)), `${file} uses ${used}`);
  }
});
test('no personal files are tracked', () => {
  const personal = files.filter(f => /^(data|reports|output|jds|interview-prep|writing-samples)\/|^(cv\.md|article-digest\.md|config\/profile\.yml|\.env)/.test(f));
  assert.deepEqual(personal.filter(f => !/\.gitkeep$|^writing-samples\/README\.md$/.test(f)), []);
});
