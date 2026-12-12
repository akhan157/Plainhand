import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';

const win = process.platform === 'win32';
export const hasNode = dir => existsSync(path.join(dir, win ? 'node.exe' : 'node'));
// PDF steps must also work with only the built-in reader.
const POPPLER = ['pdftotext', 'pdffonts', 'pdftohtml'];
export const hasPoppler = dir => POPPLER.some(name => existsSync(path.join(dir, win ? `${name}.exe` : name)));
// On Linux, Node.js or Poppler often sit in /usr/bin beside sh, env and dirname. Dropping
// that whole folder would also hide the basic tools every program (the stand-in claude
// included) needs, which no clean computer lacks. So such a system folder is replaced by
// a mirror of it without node, npm, npx and the Poppler tools. macOS and Windows keep
// Node.js and Poppler in their own folders, which are simply left out as before.
const MASKED = new Set(['node', 'nodejs', 'npm', 'npx', 'corepack', ...POPPLER]);
export const SYSTEM_DIRS = new Set(['/usr/bin', '/bin', '/usr/local/bin', '/usr/sbin', '/sbin']);
export function cleanMachinePath(root) {
  const mirrors = new Map();
  function maskedMirror(dir) {
    if (mirrors.has(dir)) return mirrors.get(dir);
    const mirror = path.join(root, 'path-mirrors', dir.replace(/[^A-Za-z0-9]+/g, '_'));
    rmSync(mirror, { recursive: true, force: true });
    mkdirSync(mirror, { recursive: true });
    for (const name of readdirSync(dir)) {
      if (MASKED.has(name)) continue;
      symlinkSync(path.join(dir, name), path.join(mirror, name));
    }
    mirrors.set(dir, mirror);
    return mirror;
  }
  return value => String(value || '').split(path.delimiter).filter(Boolean).flatMap(dir => {
    if (!hasNode(dir) && !hasPoppler(dir)) return [dir];
    return !win && SYSTEM_DIRS.has(path.resolve(dir)) ? [maskedMirror(path.resolve(dir))] : [];
  }).join(path.delimiter);
}
