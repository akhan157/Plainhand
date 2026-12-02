#!/usr/bin/env node
// Drafts ledger: partial upserts keep stored fields, writes are atomic, and
// concurrent upserts from separate processes all land.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseTable, upsertRow } from '../lib/application-drafts.mjs';

const dir = mkdtempSync(join(tmpdir(), 'plainhand-drafts-ledger-'));
try {
  const draftsPath = join(dir, 'application-drafts.md');
  upsertRow({
    draftsPath, silent: true, company: 'Fictional Robotics', role: 'Test Engineer', draftStatus: 'saved_draft',
    resume: 'output/cv-fictional.pdf', referral: 'Sam Example', resumeUrl: 'https://boards.greenhouse.io/fictional/jobs/1/draft',
    roleUrl: 'https://boards.greenhouse.io/fictional/jobs/1', notes: 'saved after step 2',
  });

  // Status-only update: every omitted field keeps its stored value.
  upsertRow({ draftsPath, silent: true, company: 'Fictional Robotics', role: 'Test Engineer', draftStatus: 'review_ready' });
  let [row] = parseTable(draftsPath);
  assert.equal(row.draftStatus, 'review_ready');
  assert.equal(row.resume, 'output/cv-fictional.pdf');
  assert.equal(row.referral, 'Sam Example');
  assert.equal(row.resumeUrl, 'https://boards.greenhouse.io/fictional/jobs/1/draft');
  assert.equal(row.portal, 'greenhouse');
  assert.equal(row.notes, 'saved after step 2 ; role_url=https://boards.greenhouse.io/fictional/jobs/1');

  // Partial update: only the supplied fields change; role_url survives new notes.
  upsertRow({ draftsPath, silent: true, company: 'Fictional Robotics', role: 'Test Engineer', draftStatus: 'saved_draft', notes: 'resaved', referral: undefined, resume: null });
  [row] = parseTable(draftsPath);
  assert.equal(row.resume, 'output/cv-fictional.pdf');
  assert.equal(row.referral, 'Sam Example');
  assert.equal(row.notes, 'resaved ; role_url=https://boards.greenhouse.io/fictional/jobs/1');

  // An explicit empty value still clears a field.
  upsertRow({ draftsPath, silent: true, company: 'Fictional Robotics', role: 'Test Engineer', draftStatus: 'saved_draft', referral: '' });
  [row] = parseTable(draftsPath);
  assert.equal(row.referral, '');
  assert.equal(row.resume, 'output/cv-fictional.pdf');

  // Concurrent upserts from separate processes: none is lost, no temp/lock file left.
  const concurrentPath = join(dir, 'concurrent.md');
  const moduleUrl = pathToFileURL(join(process.cwd(), 'lib/application-drafts.mjs')).href;
  const writers = 8;
  const perWriter = 5;
  const runWriter = (writer) => new Promise((resolve, reject) => {
    const code = `const { upsertRow } = await import(${JSON.stringify(moduleUrl)});
      for (let i = 0; i < ${perWriter}; i += 1) upsertRow({ draftsPath: ${JSON.stringify(concurrentPath)}, silent: true,
        company: 'Fictional Robotics', role: 'Role ${writer}-' + i, draftStatus: 'filled_not_saved', resume: 'output/r${writer}.pdf' });`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (status) => (status === 0 ? resolve() : reject(new Error(`writer ${writer} exited ${status}: ${stderr}`))));
  });
  await Promise.all(Array.from({ length: writers }, (_, writer) => runWriter(writer)));
  const rows = parseTable(concurrentPath);
  assert.equal(rows.length, writers * perWriter, `expected ${writers * perWriter} rows, got ${rows.length}`);
  for (let writer = 0; writer < writers; writer += 1) {
    for (let i = 0; i < perWriter; i += 1) {
      assert.ok(rows.some((entry) => entry.role === `Role ${writer}-${i}` && entry.resume === `output/r${writer}.pdf`), `missing Role ${writer}-${i}`);
    }
  }
  assert.deepEqual(readdirSync(dir).filter((name) => /\.(?:tmp|lock)$/.test(name)), []);

  console.log('application drafts ledger: passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
