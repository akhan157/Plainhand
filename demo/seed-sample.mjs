// Seed a disposable workspace with the public sample candidate.
// The sample is fictional: jsonresume/resume-schema sample.resume.json (MIT).
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
const index = process.argv.indexOf('--data-root');
const explicitRoot = process.argv[index + 1];
if (index >= 0 && (!explicitRoot || explicitRoot.startsWith('--'))) {
  console.error('Pass a folder after --data-root.');
  process.exit(1);
}
const root = path.resolve(index < 0 ? path.join(tmpdir(), 'plainhand-sample') : explicitRoot);
const profileFile = path.join(here, 'sample-candidate/profile.yml');
const cvFile = path.join(here, 'sample-candidate/cv.md');

// The repository ignores every cv.md (it is the candidate's own file), so a fresh
// clone has no sample cv.md. Without it the CV is rendered from the same facts in
// profile.yml; a local sample cv.md, when present, is used as it is.
function renderSampleCv(profile) {
  const c = profile.candidate || {};
  const n = profile.narrative || {};
  const lines = [`# ${c.full_name}`, '', [c.location, c.email, c.phone, c.linkedin, c.portfolio_url].filter(Boolean).join(' · '), ''];
  if (n.headline || n.exit_story) lines.push('## Summary', '', [n.headline && `${n.headline}.`, n.exit_story].filter(Boolean).join(' '), '');
  if (n.superpowers?.length) lines.push('## Strengths', '', ...n.superpowers.map(item => `- ${item}`), '');
  if (n.proof_points?.length) lines.push('## Selected work', '', ...n.proof_points.map(item => `- ${item.name}${item.hero_metric ? `: ${item.hero_metric}` : ''}`), '');
  return lines.join('\n');
}

await mkdir(path.join(root, 'config'), { recursive: true });
await cp(profileFile, path.join(root, 'config/profile.yml'));
if (existsSync(cvFile)) await cp(cvFile, path.join(root, 'cv.md'));
else await writeFile(path.join(root, 'cv.md'), renderSampleCv(yaml.load(await readFile(profileFile, 'utf8'))));
console.log(`Sample candidate seeded at ${root}`);
console.log('Next: point the app at this workspace, or run node demo/run-sample.mjs --data-root ' + root);
