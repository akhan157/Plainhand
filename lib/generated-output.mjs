import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';

export function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function statIfPresent(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

// Resolve existing ancestors even when the destination has yet to be created.
export async function canonicalPath(file) {
  if (await statIfPresent(file)) return realpath(file);
  return path.join(await canonicalPath(path.dirname(file)), path.basename(file));
}

export async function replaceGeneratedDirectory(requested, { validatePath, isGenerated, build }) {
  async function validate() {
    const stat = await statIfPresent(requested);
    const target = await canonicalPath(requested);
    await validatePath(target);
    if (stat && (!stat.isDirectory() || ((await readdir(target)).length && !await isGenerated(target)))) {
      throw new Error(`Refusing to replace a directory without generated output: ${requested}`);
    }
    return { target, exists: Boolean(stat) };
  }

  const { target } = await validate();
  const parent = path.dirname(target);
  await mkdir(parent, { recursive: true });
  const temporary = await mkdtemp(path.join(parent, '.plainhand-build-'));
  const staged = path.join(temporary, 'output');
  const previous = path.join(temporary, 'previous');
  let keepPrevious = false;
  try {
    await mkdir(staged);
    const result = await build(staged);
    const current = await validate();
    if (current.target !== target) throw new Error(`Output directory changed during the build: ${requested}`);
    if (current.exists) await rename(target, previous);
    try {
      await rename(staged, target);
    } catch (error) {
      if (current.exists) {
        try {
          await rename(previous, target);
        } catch {
          keepPrevious = true;
          throw new Error(`Could not replace ${target}. Previous output is at ${previous}`, { cause: error });
        }
      }
      throw error;
    }
    return result;
  } finally {
    if (!keepPrevious) await rm(temporary, { recursive: true, force: true });
  }
}
