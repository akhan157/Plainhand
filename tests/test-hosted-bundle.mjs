// The hosted function must ship every module it imports. On 2026-12-03 an
// unanchored `interview-prep/` rule in .vercelignore dropped
// plainhand/features/interview-prep/instructions.mjs from the upload and every
// hosted request failed with ERR_MODULE_NOT_FOUND. These checks walk the import
// graph from api/index.mjs and fail if .vercelignore or vercel.json's excludeFiles
// would leave any reachable file, or any served web asset, out of the deployment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const rel = file => path.relative(ROOT, file).split(path.sep).join('/');

// Enough of .gitignore semantics for this file: comments, negation is unused,
// a leading or inner slash anchors to the root, a trailing slash means a directory,
// anything else matches a name at any depth.
function vercelIgnoreMatcher(text) {
  const rules = text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const matchers = rules.map(rule => {
    assert.ok(!rule.startsWith('!'), 'negated .vercelignore rules need a real matcher in this test');
    const dir = rule.endsWith('/');
    let body = dir ? rule.slice(0, -1) : rule;
    const anchored = body.startsWith('/') || body.includes('/');
    body = body.replace(/^\//, '');
    const base = anchored ? body : `**/${body}`;
    const globs = dir ? [`${base}/**`] : [base, `${base}/**`];
    return { rule, match: picomatch(globs, { dot: true }) };
  });
  return file => matchers.find(m => m.match(file))?.rule || null;
}

const SPECIFIER = /(?:^|[\s;])(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;(])import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[\s;])import\s*['"]([^'"]+)['"]/gm;

function importGraph(entry) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    // Drop block comments and whole-line comments: JSDoc `import("./x")` types are not imports.
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const match of source.matchAll(SPECIFIER)) {
      const spec = match[1] || match[2] || match[3];
      if (!spec.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), spec);
      assert.ok(existsSync(target) && statSync(target).isFile(), `${rel(file)} imports missing ${spec}`);
      if (/\.m?js$/.test(target)) queue.push(target);
      else seen.add(target);
    }
  }
  return [...seen].map(rel).sort();
}

const ignored = vercelIgnoreMatcher(readFileSync(path.join(ROOT, '.vercelignore'), 'utf8'));
const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const fn = vercel.functions['api/index.mjs'];
const braces = glob => glob.replace(/^\{(.*)\}$/, '$1').split(',');
const excluded = picomatch(braces(fn.excludeFiles), { dot: true });
const included = picomatch(braces(fn.includeFiles), { dot: true });
const graph = importGraph(path.join(ROOT, 'api/index.mjs'));

test('the hosted entry reaches the feature modules (sanity check on the graph walk)', () => {
  assert.ok(graph.length > 50, `only ${graph.length} files reached from api/index.mjs`);
  assert.ok(graph.includes('plainhand/features/interview-prep/instructions.mjs'));
});

test('.vercelignore leaves out no module the hosted function imports', () => {
  const dropped = graph.map(file => [file, ignored(file)]).filter(([, rule]) => rule);
  assert.deepEqual(dropped, [], `dropped from the upload: ${dropped.map(([f, r]) => `${f} (rule ${r})`).join(', ')}`);
});

test("vercel.json's excludeFiles leaves out no module the hosted function imports", () => {
  assert.deepEqual(graph.filter(file => excluded(file)), []);
});

test('every served web asset (PWA manifest, service worker, icons, UI) is uploaded and bundled', () => {
  const web = execFileSync('git', ['ls-files', 'plainhand/web'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const needed of ['plainhand/web/manifest.webmanifest', 'plainhand/web/sw.js', 'plainhand/web/offline.html', 'plainhand/web/icons/icon-192.png']) {
    assert.ok(web.includes(needed), `${needed} is not tracked`);
  }
  assert.deepEqual(web.filter(file => ignored(file) || excluded(file) || !included(file)), []);
});

test('the private local folders stay out of the upload', () => {
  for (const file of ['data/plainhand/workspace.json', 'output/cv.pdf', 'reports/001.md', 'jds/a.md', 'interview-prep/x.md', 'cv.md', 'config/profile.yml', 'modes/_profile.md', 'portals.yml', '.env.local']) {
    assert.ok(ignored(file), `${file} would be uploaded`);
  }
});
