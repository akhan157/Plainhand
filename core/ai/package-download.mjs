// Downloads one program published on the npm registry, without npm: find the build for this
// computer, download it, check it against the registry's published SHA-512, unpack it.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { createGunzip } from 'node:zlib';
import { UserError } from '../workspace.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
export function platformSuffix({ platform = process.platform, arch = process.arch, musl = platform === 'linux' && !process.report?.getReport?.().header?.glibcVersionRuntime } = {}) {
  return `-${platform}-${arch}${musl ? '-musl' : ''}`;
}
export async function resolveBuild(name, { fetchImpl = fetch, suffix = platformSuffix() } = {}) {
  const get = async spec => { const r = await fetchImpl(REGISTRY + spec, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`registry ${r.status}`); return r.json(); };
  const main = await get(`${name}/latest`), builds = main.optionalDependencies || {};
  const key = Object.keys(builds).find(k => k.endsWith(suffix)) || Object.keys(builds).find(k => k.endsWith(suffix.replace(/-musl$/, '')));
  if (!key) throw new UserError('There is no version of this program for this computer. Use an API key or ChatGPT instead.');
  const alias = builds[key].match(/^npm:(@?[^@]+)@(.+)$/);
  const build = await get(alias ? `${alias[1]}/${alias[2]}` : `${key}/${builds[key]}`);
  const { tarball, integrity } = build.dist || {};
  if (!String(tarball).startsWith(REGISTRY) || !/^sha512-[A-Za-z0-9+/=]+$/.test(integrity || '')) throw new UserError('This program could not be verified, so it was not installed.');
  return { version: main.version, tarball, integrity };
}

// Reads a .tgz as a stream and writes only regular files inside `target`.
export async function unpack(file, target) {
  let pending = Buffer.alloc(0), entry = null, longName = null;
  const root = path.resolve(target);
  const field = (h, at, n) => { const s = h.subarray(at, at + n).toString('utf8'); const z = s.indexOf('\0'); return z < 0 ? s : s.slice(0, z); };
  const close = async () => { if (entry?.out) { entry.out.end(); await once(entry.out, 'close'); if (entry.mode & 0o111) await chmod(entry.path, 0o755); } };
  const begin = async header => {
    const size = parseInt(field(header, 124, 12).trim() || '0', 8), type = String.fromCharCode(header[156] || 48);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('bad archive');
    const prefix = field(header, 345, 155), name = longName || (prefix ? `${prefix}/` : '') + field(header, 0, 100);
    entry = { left: size, pad: (512 - size % 512) % 512, meta: type === 'x' || type === 'L' ? [] : null, type };
    if (entry.meta || type === 'g') return;
    longName = null;
    if (type !== '0') return; // links and devices are never created
    const full = path.resolve(root, ...name.split('/').slice(1));
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error('bad path in archive');
    await mkdir(path.dirname(full), { recursive: true });
    entry.path = full; entry.mode = parseInt(field(header, 100, 8).trim() || '0', 8); entry.out = createWriteStream(full, { mode: 0o644 });
  };
  for await (const chunk of createReadStream(file).pipe(createGunzip())) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    for (;;) {
      if (!entry) {
        if (pending.length < 512) break;
        const header = pending.subarray(0, 512); pending = pending.subarray(512);
        if (header.every(b => b === 0)) continue;
        await begin(header);
      }
      if (entry.left > 0) {
        if (!pending.length) break;
        const part = pending.subarray(0, Math.min(entry.left, pending.length)); pending = pending.subarray(part.length); entry.left -= part.length;
        if (entry.meta) entry.meta.push(Buffer.from(part)); else if (entry.out && !entry.out.write(part)) await once(entry.out, 'drain');
        if (entry.left > 0) break;
      }
      if (pending.length < entry.pad) break;
      pending = pending.subarray(entry.pad);
      if (entry.meta) { const text = Buffer.concat(entry.meta).toString('utf8'); longName = entry.type === 'L' ? text.replace(/\0+$/, '') : text.match(/^\d+ path=(.*)$/m)?.[1] || null; }
      await close(); entry = null;
    }
  }
  if (entry) throw new Error('archive ended early');
}

export async function downloadProgram(name, directory, { fetchImpl = fetch, onProgress, signal, suffix } = {}) {
  const build = await resolveBuild(name, { fetchImpl, ...(suffix ? { suffix } : {}) });
  await mkdir(directory, { recursive: true });
  const archive = path.join(directory, 'download.tgz'), fresh = path.join(directory, 'incoming'), live = path.join(directory, 'program');
  try {
    const response = await fetchImpl(build.tarball, { signal });
    if (!response.ok) throw new Error(`download ${response.status}`);
    const total = Number(response.headers.get('content-length')) || null, hash = createHash('sha512'), file = await open(archive, 'w', 0o600);
    let received = 0;
    try { for await (const chunk of response.body) { hash.update(chunk); await file.write(chunk); received += chunk.length; onProgress?.({ received, total }); } } finally { await file.close(); }
    if (`sha512-${hash.digest('base64')}` !== build.integrity) throw new UserError('The download did not match its published checksum, so it was not installed. Try again.', { status: 502, code: 'checksum' });
    await rm(fresh, { recursive: true, force: true });
    await unpack(archive, fresh);
    await rm(live, { recursive: true, force: true });
    await rename(fresh, live);
    return { version: build.version, path: live };
  } finally { await rm(archive, { force: true }); await rm(fresh, { recursive: true, force: true }); }
}
