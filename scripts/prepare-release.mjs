#!/usr/bin/env node
// Plan entirely from committed files. No network, tags, commits or release credentials.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { androidVersion } from '../mobile/scripts/release-version.mjs';

const stable = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const read = name => git('show', 'HEAD:' + name);
const parts = tag => tag.slice(1).split('.').map(Number);
const bumps = ['major', 'minor', 'patch'];
const bullet = subject => '- ' + subject.replace(/[\\`*_{}[\]<>@~|]/g, '\\$&');

function prepare() {
  const { values } = parseArgs({ options: {
    baseline: { type: 'string' }, bump: { type: 'string' }, out: { type: 'string' },
    write: { type: 'boolean' }, json: { type: 'boolean' },
  } });
  if (values.write && values.out !== undefined) throw new Error('Choose either --write or --out.');
  if (values.bump !== undefined && !bumps.includes(values.bump)) throw new Error('Use --bump patch, minor or major.');
  const baseline = values.baseline ?? git('tag', '--merged', 'HEAD', '--sort=-version:refname').split('\n').find(t => stable.test(t));
  if (!stable.test(baseline)) throw new Error('Provide a stable --baseline vX.Y.Z from a full checkout.');
  const ref = 'refs/tags/' + baseline;
  git('merge-base', '--is-ancestor', ref, 'HEAD');
  const head = git('rev-parse', 'HEAD').trim();
  const range = ref + '..' + head;
  const files = git('diff', '--name-only', '-z', range).split('\0').filter(Boolean);
  const commits = git('log', '--no-merges', '--format=%s', range).split('\n').filter(Boolean);
  const breaking = commits.some(s => /^\w+(?:\([^)]*\))?!:/.test(s))
    || /^BREAKING[ -]CHANGE:/m.test(git('log', '--format=%B', range));
  const recommended = breaking ? 'major' : commits.some(s => /^feat(?:\([^)]*\))?:/.test(s)) ? 'minor' : 'patch';
  const bump = values.bump ?? recommended;
  const next = parts(baseline);
  const index = bumps.indexOf(bump);
  next[index]++;
  next.fill(0, index + 1);
  const source = read('VERSION');
  const current = source.trim().split(/\s+/)[0];
  const packages = ['', 'desktop/'].map(prefix => {
    const pkg = JSON.parse(read(prefix + 'package.json'));
    const lock = JSON.parse(read(prefix + 'package-lock.json'));
    if (!stable.test('v' + current) || [pkg.version, lock.version, lock.packages?.['']?.version].some(v => v !== current)) {
      throw new Error('VERSION and npm package versions must agree.');
    }
    return { prefix, pkg, lock };
  });
  const published = androidVersion(baseline).code;
  const checkedIn = androidVersion('v' + current).code;
  if (checkedIn < published) throw new Error('The app version is older than the baseline.');
  const prepared = checkedIn > published;
  const changed = files.length > 0;
  const version = prepared || !changed ? current : next.join('.');
  const tag = 'v' + version;
  androidVersion(tag); // The candidate must fit the same monotonic version code as Android.
  const extensionChanged = files.some(f => f.startsWith('extension/'));
  const plan = { baseline, head, recommended, bump, tag, version, changed, prepared, extensionChanged, files, commits };
  const changes = commits.map(bullet).join('\n') || (changed ? '- Review changes merged since ' + baseline + '.' : 'None.');
  const status = !changed ? 'No changes since ' + baseline : prepared ? 'Version already set to ' + tag : 'Proposed ' + tag;
  const report = `# Plainhand release plan

**${status}** · ${baseline} → \`${head}\` · ${files.length} changed files

${changed && !prepared ? `Recommended bump **${recommended}** from commit messages. Selected **${bump}**. Confirm compatibility and edit the draft before publishing.` : 'No version changes proposed.'}

${extensionChanged ? 'Extension files changed. Compare the browser package with the published version before a separate upload.' : 'No extension files changed.'}
The extension version stays independent. Verify compatibility with the published build.

## Commits

${changes}
`;
  const output = {};
  if (changed && !prepared) {
    const notes = 'docs/releases/' + tag + '.md';
    if (git('tag', '--list', tag).trim() || git('ls-tree', '--name-only', 'HEAD', '--', notes).trim()) {
      throw new Error('A tag or release notes already exist for ' + tag + '. Review the baseline.');
    }
    const log = read('CHANGELOG.md');
    if (!/^# Changelog\s/i.test(log)) throw new Error('Expected a Changelog heading.');
    const prior = log.slice(log.indexOf('\n') + 1).trimStart();
    const sections = prior.split(/(?=^## )/m);
    const pending = /^## \[?Unreleased\]?(:|\s|$)/i.test(sections[0]) ? sections.shift() : '';
    const summary = pending.split('\n').slice(1).join('\n').trim() || changes;
    const date = git('show', '-s', '--format=%cs', 'HEAD').trim();
    output.VERSION = source.replace(current, version);
    for (const { prefix, pkg, lock } of packages) {
      pkg.version = lock.version = lock.packages[''].version = version;
      output[prefix + 'package.json'] = JSON.stringify(pkg, null, 2) + '\n';
      output[prefix + 'package-lock.json'] = JSON.stringify(lock, null, 2) + '\n';
    }
    output['CHANGELOG.md'] = `# Changelog\n\n## ${version} (${date})\n\nRelease notes: [${notes}](${notes}).\n\n${summary}\n\n${sections.join('')}`;
    output[notes] = `# Plainhand ${version}

## Changes

${summary}

## Upgrading

Run \`plainhand update\` and reopen Plainhand. For a Git checkout, run \`git fetch --tags && git checkout ${tag} && npm ci\`.

To return to the previous release, run \`plainhand rollback --version ${baseline}\`.
`;
  }
  if (values.out !== undefined) {
    const dir = path.resolve(values.out);
    if (existsSync(dir) && readdirSync(dir).length) throw new Error('Choose an empty output directory.');
    output['RELEASE-PLAN.md'] = report;
    output['plan.json'] = JSON.stringify(plan, null, 2) + '\n';
  }
  if (values.write || values.out !== undefined) {
    const root = path.resolve(values.out ?? git('rev-parse', '--show-toplevel').trim());
    if (values.write && git('status', '--porcelain').trim()) throw new Error('Commit or stash your changes before --write.');
    for (const [name, body] of Object.entries(output)) {
      const file = path.join(root, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, body, { flag: values.write ? 'w' : 'wx' });
    }
  }
  console.log(values.json ? JSON.stringify(plan) : report);
}

try { prepare(); }
catch (error) {
  console.error('Release preparation stopped. ' + error.message);
  process.exitCode = 1;
}
