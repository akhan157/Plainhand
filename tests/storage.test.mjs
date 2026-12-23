import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileStorage, MemoryStorage, normalizePath } from '../core/storage.mjs';

test('normalizePath refuses anything that could leave the workspace', () => {
  assert.equal(normalizePath('data/plainhand/workspace.json'), 'data/plainhand/workspace.json');
  for (const bad of ['', '/etc/passwd', '../x', 'a/../../x', 'a//b', './a', 'a\\b', 'C:/x', 'a/\0b', 'x'.repeat(513), null, 7]) {
    assert.throws(() => normalizePath(bad), /workspace/i, String(bad).slice(0, 20));
  }
});

async function withStores(fn) {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-storage-'));
  try {
    await fn(new FileStorage(root), 'file');
    await fn(new MemoryStorage(), 'memory');
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('file and memory stores behave the same', () => withStores(async (store, kind) => {
  assert.equal(await store.read('cv.md'), null, kind);
  await store.write('output/a.pdf', Buffer.from([0, 1, 2, 255]));
  await store.write('output/b.md', Buffer.from('hello'));
  await store.write('output/nested/c.md', Buffer.from('deep'));
  assert.deepEqual([...await store.read('output/a.pdf')], [0, 1, 2, 255], kind);
  assert.deepEqual(await store.list('output'), ['a.pdf', 'b.md'], kind);
  assert.deepEqual(await store.list('missing'), [], kind);
  await store.remove('output/b.md');
  assert.equal(await store.read('output/b.md'), null, kind);
  await store.remove('output/b.md'); // removing twice is fine
  await assert.rejects(store.write('../escape', Buffer.from('x')), /outside/i, kind);
}));

test('the file store refuses symbolic links inside the workspace', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plainhand-storage-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'plainhand-outside-'));
  try {
    await mkdir(path.join(root, 'data'));
    await symlink(outside, path.join(root, 'data', 'link'));
    await assert.rejects(new FileStorage(root).write('data/link/x', Buffer.from('x')), /symbolic/);
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});
