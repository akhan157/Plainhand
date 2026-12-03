// Copies the extension's page helper into the Android app, so the in-app
// application browser and the browser extension fill forms with the same code.
// The vendor bundle is checked against its sources first; a stale bundle stops the build.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT = path.dirname(MOBILE);
export const FILL_ASSETS = [
  ['extension/vendor/plainhand-vendor.js', 'plainhand-vendor.js'],
  ['extension/content/fill.js', 'fill.js'],
];
export const OUT_DIR = path.join(MOBILE, 'www/plainhand-fill');

export async function syncFillAssets() {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-extension.mjs'), '--check'], { stdio: 'inherit' });
  await mkdir(OUT_DIR, { recursive: true });
  for (const [from, to] of FILL_ASSETS) await copyFile(path.join(ROOT, from), path.join(OUT_DIR, to));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await syncFillAssets();
  console.log(`Copied the page helper into ${path.relative(ROOT, OUT_DIR)}.`);
}
