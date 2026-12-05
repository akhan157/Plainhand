import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

// Only the public UI tree participates. Workspace and dashboard data never enter
// the fingerprint, even when a workspace is inside the checkout.
export async function versionedServiceWorker(webRoot, deployment = '') {
  const hash = createHash('sha256').update(deployment);
  const files = await readdir(webRoot, { recursive: true, withFileTypes: true });
  const names = files.filter(entry => entry.isFile())
    .map(entry => path.relative(webRoot, path.join(entry.parentPath, entry.name))).sort();
  let worker;
  for (const name of names) {
    const content = await readFile(path.join(webRoot, name));
    hash.update(name).update('\0').update(String(content.length)).update('\0').update(content);
    if (name === 'sw.js') worker = content;
  }
  if (!worker) throw new Error('The web service worker is missing.');
  return `// Plainhand web revision ${hash.digest('hex')}\n${worker}`;
}
