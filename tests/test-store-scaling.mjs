import test from 'node:test';
import assert from 'node:assert/strict';
import { Workspace } from '../plainhand/store.mjs';
import { MemoryStorage } from '../plainhand/storage.mjs';

test('Workspace.load avoids O(N) checkpoint file reads when 250 jobs have only 1 checkpoint and syncs tracker status in O(N)', async () => {
  const storage = new MemoryStorage();
  const readCounts = new Map();
  let listCalls = 0;
  const origRead = storage.read.bind(storage);
  const origList = storage.list.bind(storage);
  storage.read = async rel => {
    readCounts.set(rel, (readCounts.get(rel) || 0) + 1);
    return origRead(rel);
  };
  storage.list = async dir => {
    listCalls++;
    return origList(dir);
  };

  const ws = new Workspace('test-mem', { storage });
  const jobs = Array.from({ length: 250 }, (_, i) => ({
    id: `job-${i}`,
    company: `Company ${i}`,
    title: `Engineer ${i}`,
    status: 'Saved',
    approvedHash: i === 42 ? 'hash-42' : null,
  }));
  await ws.mutate(state => { state.jobs = jobs; });
  await ws.saveBrowserCheckpoint({
    id: 'job-42',
    approvedHash: 'hash-42',
    browserCheckpoint: {
      packetHash: 'hash-42',
      at: '2026-12-11T00:00:00Z',
      result: { filled: ['Full Name'], skipped: [] },
    },
  });
  await ws.write('data/applications.md', '| # | Date | Company | Role | Score | Status |\n| 1 | 2026-12-11 | Company 199 | Engineer 199 | 4.5 | Applied |\n');

  readCounts.clear();
  listCalls = 0;

  const loaded = await ws.load();
  assert.equal(loaded.jobs.length, 250);
  assert.equal(loaded.jobs[42].browserCheckpoint?.packetHash, 'hash-42');
  assert.equal(loaded.jobs[199].status, 'Applied');
  assert.equal(listCalls, 1, 'lists checkpoints directory once instead of probing 250 missing files');
  const checkpointReads = [...readCounts.entries()].filter(([k]) => k.startsWith('data/plainhand/checkpoints/'));
  assert.equal(checkpointReads.length, 1, 'reads only the 1 checkpoint file that actually exists');
});
