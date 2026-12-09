#!/usr/bin/env node
// Put ONE candidate's workspace files back from a restored backup, without touching anyone else.
//
//   1. Restore the backup into a scratch database with scripts/cloud/restore.sh.
//   2. Check what would change (nothing is written without --apply):
//        RESTORE_SOURCE_DATABASE_URL=<scratch> RESTORE_TARGET_DATABASE_URL=<live> \
//          node scripts/cloud/restore-user.mjs <user-id>
//   3. Apply it:  ... node scripts/cloud/restore-user.mjs <user-id> --apply
//
// Only plainhand.workspace_files rows for that user change, in one transaction that takes the
// same per-candidate lock the app uses. Sign-in sessions, connected apps and every other
// candidate are left alone. The candidate's account must still exist in the live database.
import { pathToFileURL } from 'node:url';
import { connect } from '../../plainhand/cloud/postgres-storage.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function snapshot(sql, userId) {
  const rows = await sql`select path, md5(content) as digest, octet_length(content)::int as bytes from plainhand.workspace_files where user_id = ${userId} order by path`;
  return new Map(rows.map(row => [row.path, row]));
}

// Plan (and optionally apply) the replacement of one candidate's files. Returns the counts.
export async function restoreUser({ source, target, userId, apply = false, allowEmpty = false }) {
  if (!UUID.test(String(userId))) throw new Error('The user id must be the candidate\'s account id (a UUID).');
  userId = String(userId).toLowerCase();
  const [account] = await target`select user_id from plainhand.accounts where user_id = ${userId}`;
  if (!account) throw new Error('This account does not exist in the live database (it may have been deleted). Nothing was restored.');
  const [inBackup] = await source`select user_id from plainhand.accounts where user_id = ${userId}`;
  if (!inBackup) throw new Error('This account is not in the backup you restored into the scratch database. Check the user id and the backup date.');
  const before = await snapshot(source, userId), live = await snapshot(target, userId);
  if (!before.size && !allowEmpty) throw new Error('The backup has no files for this account, so applying would delete the whole live workspace. Pass --allow-empty if that is really what you want.');
  const plan = { restored: 0, added: 0, changed: 0, unchanged: 0, removed: 0 };
  for (const [file, row] of before) {
    const now = live.get(file);
    if (!now) plan.added++; else if (now.digest !== row.digest) plan.changed++; else plan.unchanged++;
  }
  for (const file of live.keys()) if (!before.has(file)) plan.removed++;
  if (!apply) return { applied: false, ...plan };

  await target.begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${'plainhand:' + userId}, 0))`;
    await tx`delete from plainhand.workspace_files where user_id = ${userId}`;
    for (const file of before.keys()) {
      const [row] = await source`select content, updated_at from plainhand.workspace_files where user_id = ${userId} and path = ${file}`;
      await tx`insert into plainhand.workspace_files (user_id, path, content, updated_at) values (${userId}, ${file}, ${row.content}, ${row.updated_at})`;
      plan.restored++;
    }
  });
  return { applied: true, ...plan };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply'), allowEmpty = args.includes('--allow-empty');
  const userId = args.find(arg => !arg.startsWith('--'));
  const sourceUrl = process.env.RESTORE_SOURCE_DATABASE_URL, targetUrl = process.env.RESTORE_TARGET_DATABASE_URL;
  if (!userId || !sourceUrl || !targetUrl) {
    console.error('Usage: RESTORE_SOURCE_DATABASE_URL=<scratch with the restored backup> RESTORE_TARGET_DATABASE_URL=<live> node scripts/cloud/restore-user.mjs <user-id> [--apply] [--allow-empty]');
    process.exit(2);
  }
  if (sourceUrl === targetUrl) { console.error('The scratch database and the live database must be different.'); process.exit(2); }
  if (apply && process.env.RESTORE_USER_CONFIRMED !== 'yes') {
    console.error('Applying replaces this candidate\'s live files. Take a fresh backup first, then set RESTORE_USER_CONFIRMED=yes.');
    process.exit(2);
  }
  const source = connect(sourceUrl, { max: 1 }), target = connect(targetUrl, { max: 2 });
  try {
    const result = await restoreUser({ source, target, userId, apply, allowEmpty });
    const line = `${result.added} file(s) come back, ${result.changed} revert to the backup, ${result.removed} newer file(s) are removed, ${result.unchanged} already match.`;
    console.log(result.applied ? `Restored ${result.restored} file(s) for ${userId}. ${line}` : `Dry run for ${userId}: ${line} Add --apply to do it.`);
  } catch (error) {
    console.error('Restore refused: ' + error.message);
    process.exitCode = 1;
  } finally {
    await source.end(); await target.end();
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
