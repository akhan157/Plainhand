// Proves the hosted backup → restore path end to end with no cloud account:
// a real Postgres, the real scripts/cloud/backup.sh and restore.sh, real `age` encryption
// and a local S3-compatible store (moto in CI). All people and data are fictional.
//
// Needs: PLAINHAND_TEST_DATABASE_URL (a superuser connection), PLAINHAND_TEST_S3_ENDPOINT,
// and psql, pg_dump, pg_restore, age, age-keygen and aws on PATH (pg_dump at least the
// server's major version). CI job "backup-restore" supplies all of them. Without them
// the suite skips with the reason, and PLAINHAND_REQUIRE_BACKUP_E2E=1 turns a skip into a failure.
//   npm run test:cloud:backup
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { connect, PostgresStorage } from '../plainhand/cloud/postgres-storage.mjs';
import { restoreUser } from '../scripts/cloud/restore-user.mjs';

const root = path.resolve(import.meta.dirname, '..');
const scripts = path.join(root, 'scripts/cloud');
const DB = process.env.PLAINHAND_TEST_DATABASE_URL;
const ENDPOINT = process.env.PLAINHAND_TEST_S3_ENDPOINT;
const has = tool => spawnSync(tool, ['--version'], { encoding: 'utf8' }).status === 0 || spawnSync(tool, ['-version'], { encoding: 'utf8' }).status === 0;
const missing = [!DB && 'PLAINHAND_TEST_DATABASE_URL', !ENDPOINT && 'PLAINHAND_TEST_S3_ENDPOINT',
  ...['psql', 'pg_dump', 'pg_restore', 'age', 'age-keygen', 'aws'].filter(tool => !has(tool))].filter(Boolean);
if (missing.length && process.env.PLAINHAND_REQUIRE_BACKUP_E2E) throw new Error('Backup restore proof cannot run, missing: ' + missing.join(', '));
const skip = missing.length ? 'needs ' + missing.join(', ') : false;

const aws = { AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || 'test', AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || 'test', AWS_DEFAULT_REGION: 'us-east-1', AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required' };
const bucket = 'plainhand-test-' + randomBytes(5).toString('hex');
const prefix = `s3://${bucket}/plainhand`;
const run = (command, args, env = {}, input) => spawnSync(command, args, { encoding: 'utf8', input, env: { ...process.env, ...aws, ...env }, maxBuffer: 64 * 1024 * 1024 });
const s3 = (...args) => run('aws', ['--endpoint-url', ENDPOINT, 's3', ...args, ...(args[0] === 'cp' ? ['--only-show-errors'] : [])]);
const urlFor = (name, user, password) => { const url = new URL(DB); url.pathname = '/' + name; if (user) { url.username = user; url.password = password; } return url.toString(); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Fictional candidates. Content includes binary bytes, unicode paths and a multi-chunk file.
const PEOPLE = [
  { name: 'Ada Example', id: randomUUID(), big: false },
  { name: 'Grace Sample', id: randomUUID(), big: true },
  { name: 'Linus Test', id: randomUUID(), big: false },
];
const MARKER = 'FICTIONAL-SECRET-MARKER-' + randomBytes(6).toString('hex');

let admin, src, srcName, tmp, key, wrongKey, recipient, backupEnv, backupUrl, firstObject;
const scratch = [];
const backupPassword = 'pw-' + randomBytes(8).toString('hex');

async function freshDb(prefixName) {
  const name = `ph_${prefixName}_${randomBytes(4).toString('hex')}`;
  await admin.unsafe(`create database ${name}`);
  scratch.push(name);
  return name;
}
async function fingerprint(sql) {
  const tables = await sql`select tablename from pg_tables where schemaname = 'plainhand' order by 1`;
  const rows = {};
  for (const { tablename } of tables) {
    const [row] = await sql.unsafe(`select count(*)::int as n, md5(coalesce(string_agg(x::text, chr(10) order by x::text), '')) as h from plainhand."${tablename}" x`);
    rows[tablename] = `${row.n}:${row.h}`;
  }
  const users = await sql`select user_id, md5(string_agg(path || ':' || md5(content), ',' order by path)) as h from plainhand.workspace_files group by user_id order by user_id`;
  return { rows, workspaces: Object.fromEntries(users.map(row => [row.user_id, row.h])) };
}
const hasSchema = async name => { const sql = connect(urlFor(name), { max: 1 }); try { const [r] = await sql`select count(*)::int as n from pg_namespace where nspname = 'plainhand'`; return r.n > 0; } finally { await sql.end(); } };
const runRestore = (target, source, { identity = key, env = {} } = {}) => run('bash', [path.join(scripts, 'restore.sh'), source], {
  RESTORE_DATABASE_URL: urlFor(target), BACKUP_AGE_IDENTITY_FILE: identity, RESTORE_DISPOSABLE_CONFIRMED: 'yes', RESTORE_S3_ENDPOINT: ENDPOINT, ...env,
});
const runBackup = (env = {}) => run('bash', [path.join(scripts, 'backup.sh')], { ...backupEnv, ...env });

test.before(async () => {
  if (skip) return;
  tmp = await mkdtemp(path.join(tmpdir(), 'plainhand-backup-e2e-'));
  key = path.join(tmp, 'key.txt'); wrongKey = path.join(tmp, 'wrong.txt');
  assert.equal(run('age-keygen', ['-o', key]).status, 0);
  assert.equal(run('age-keygen', ['-o', wrongKey]).status, 0);
  recipient = run('age-keygen', ['-y', key]).stdout.trim();
  admin = connect(DB, { max: 1 });
  srcName = await freshDb('src');
  src = connect(urlFor(srcName), { max: 4 });
  await src.unsafe(await readFile(path.join(root, 'plainhand/cloud/schema.sql'), 'utf8'));
  // Fictional accounts, workspaces and connector rows.
  for (const person of PEOPLE) {
    await src`insert into plainhand.accounts (user_id, email) values (${person.id}, ${person.name.split(' ')[0].toLowerCase() + '@example.com'})`;
    const storage = new PostgresStorage(src, person.id);
    await storage.write('data/plainhand/profile.json', Buffer.from(JSON.stringify({ name: person.name, note: MARKER })));
    await storage.write('cv.md', Buffer.from(`# ${person.name}\n\nÜñíçødé résumé — ${MARKER}\n`));
    await storage.write('output/packet-é世界.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0, 255, 1, 254, 0]), randomBytes(2048)]));
    if (person.big) await storage.write('output/large.bin', randomBytes(3 * 1024 * 1024));
    await src`insert into plainhand.sessions (id_hash, user_id, expires_at) values (${sha(person.id)}, ${person.id}, now() + interval '7 days')`;
  }
  await src`insert into plainhand.oauth_clients (client_id, redirect_uris, metadata) values ('client-example', ${['https://example.com/cb']}, '{"client_name":"Example connector"}'::jsonb)`;
  await src`insert into plainhand.oauth_grants (id, user_id, client_id, scope) values (${randomUUID()}, ${PEOPLE[0].id}, 'client-example', 'workspace')`;
  await src`insert into plainhand.rate_limits (key, window_start, count) values ('ip:hash', now(), 3)`;

  // The least-privilege role, exactly as the owner would create it.
  const roleRun = run('psql', [urlFor(srcName), '-X', '-v', 'ON_ERROR_STOP=1', '-v', `backup_password=${backupPassword}`, '-f', path.join(scripts, 'backup-role.sql')]);
  assert.equal(roleRun.status, 0, roleRun.stderr);
  backupUrl = urlFor(srcName, 'plainhand_backup', backupPassword);
  const made = s3('mb', `s3://${bucket}`);
  assert.equal(made.status, 0, made.stderr);
  backupEnv = { BACKUP_DATABASE_URL: backupUrl, BACKUP_AGE_RECIPIENT: recipient, BACKUP_S3_URI: prefix, BACKUP_S3_ENDPOINT: ENDPOINT, BACKUP_DESTINATION_APPROVED: 'yes' };
});

test.after(async () => {
  if (skip) return;
  await src?.end();
  for (const name of scratch) await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.unsafe('drop role if exists plainhand_backup');
  await admin?.end();
  s3('rb', `s3://${bucket}`, '--force');
  await rm(tmp, { recursive: true, force: true });
});

test('the backup role is read-only, covers every table and cannot reach other schemas', { skip }, async () => {
  const sql = connect(backupUrl, { max: 1 });
  try {
    const [{ n }] = await sql`select count(*)::int as n from plainhand.workspace_files`;
    assert.ok(n >= PEOPLE.length * 3, 'the backup role must see the data through its read policy');
    await assert.rejects(sql`delete from plainhand.accounts`, /read-only|permission denied/i);
    await assert.rejects(sql`select 1 from auth.users`, /does not exist|permission denied/i);
  } finally { await sql.end(); }
});

test('backup → restore into a fresh database leaves every user\'s workspace and every table identical', { skip }, async () => {
  // A scanned resume waiting for someone's Claude at backup time is never in the backup.
  const scanMarker = 'SCANNED-RESUME-' + randomBytes(6).toString('hex');
  await src`insert into plainhand.resume_scans (id, user_id, name, kind, pages, status, content, expires_at) values (${randomUUID()}, ${PEOPLE[0].id}, 'scan.png', 'png', 1, 'waiting', ${Buffer.from(scanMarker)}, now() + interval '1 hour')`;
  const backup = runBackup();
  assert.equal(backup.status, 0, backup.stderr);
  assert.match(backup.stdout, /Backup complete: plainhand-\d{8}T\d{6}Z\.dump\.age .* 3 accounts, 10 workspace files/);
  assert.doesNotMatch(backup.stdout + backup.stderr, new RegExp(backupPassword));

  const latest = path.join(tmp, 'latest.json');
  assert.equal(s3('cp', `${prefix}/latest.json`, latest).status, 0, 'latest.json (the health signal) must exist');
  const record = JSON.parse(await readFile(latest, 'utf8'));
  assert.equal(record.accounts, 3); assert.equal(record.workspaceFiles, 10);
  assert.ok(Date.now() - Date.parse(record.createdAt) < 5 * 60_000);
  firstObject = record.object;
  const cipher = path.join(tmp, 'first.dump.age');
  assert.equal(s3('cp', `${prefix}/${firstObject}`, cipher).status, 0);
  const bytes = await readFile(cipher);
  assert.equal(sha(bytes), record.sha256); assert.equal(bytes.length, record.bytes);
  assert.ok(bytes.subarray(0, 21).toString() === 'age-encryption.org/v1', 'object must be an age file');
  assert.ok(!bytes.includes(MARKER) && !bytes.includes('PGDMP') && !bytes.includes('Ada Example'), 'no plaintext may be readable in the stored object');

  const target = await freshDb('restored');
  const restore = runRestore(target, `${prefix}/latest.json`);
  assert.equal(restore.status, 0, restore.stderr);
  assert.match(restore.stdout, /Restore complete: 3 accounts, 10 workspace files/);
  const restored = connect(urlFor(target), { max: 1 });
  try {
    const before = await fingerprint(src), after = await fingerprint(restored);
    assert.equal((await restored`select count(*)::int as n from plainhand.resume_scans`)[0].n, 0, 'no scanned resume is restored');
    assert.equal(before.rows.resume_scans.split(':')[0], '1'); delete before.rows.resume_scans; delete after.rows.resume_scans;
    assert.deepEqual(after.rows, before.rows, 'every other table must match row for row');
    assert.deepEqual(after.workspaces, before.workspaces, 'every user\'s workspace must be identical');
    assert.equal(Object.keys(after.workspaces).length, PEOPLE.length);
    // Spot check: binary and unicode content survives byte for byte.
    const [a, b] = [src, restored].map(sql => sql`select content from plainhand.workspace_files where user_id = ${PEOPLE[1].id} and path = 'output/large.bin'`);
    assert.ok(Buffer.from((await a)[0].content).equals(Buffer.from((await b)[0].content)));
  } finally { await restored.end(); await src`delete from plainhand.resume_scans`; }
});

test('a backup is unreadable without the key and restore says so', { skip }, async () => {
  const target = await freshDb('nokey');
  const wrong = runRestore(target, `${prefix}/latest.json`, { identity: wrongKey });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /Restore refused: this private key cannot open this backup/);
  assert.equal(await hasSchema(target), false, 'nothing may be restored');
  const cipher = path.join(tmp, 'first.dump.age');
  const plain = run('age', ['--decrypt', '-i', wrongKey, cipher]);
  assert.notEqual(plain.status, 0); assert.equal(plain.stdout, '');
  const noArgs = run('bash', [path.join(scripts, 'restore.sh'), cipher], { RESTORE_DATABASE_URL: urlFor(target), BACKUP_AGE_IDENTITY_FILE: path.join(tmp, 'missing.txt'), RESTORE_DISPOSABLE_CONFIRMED: 'yes' });
  assert.match(noArgs.stderr, /cannot read the private key file/);
});

test('restore refuses a tampered, truncated or half-uploaded file with a clear message and changes nothing', { skip }, async () => {
  const cipher = path.join(tmp, 'first.dump.age'), record = cipher + '.json';
  assert.equal(s3('cp', `${prefix}/${firstObject}.json`, record).status, 0);
  const original = await readFile(cipher);

  const tampered = Buffer.from(original); tampered[Math.floor(tampered.length / 2)] ^= 0x01;
  const tamperedFile = path.join(tmp, 'plainhand-tampered.dump.age');
  await writeFile(tamperedFile, tampered); await writeFile(tamperedFile + '.json', await readFile(record));
  let target = await freshDb('tamper');
  let result = runRestore(target, tamperedFile);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Restore refused: this backup file does not match its completion record\. It was changed, damaged or only partly uploaded\. Nothing was restored/);
  assert.equal(await hasSchema(target), false);

  // Even if someone also rewrites the record to match, age's own authentication catches it.
  const forgedRecord = JSON.parse(await readFile(record, 'utf8')); forgedRecord.sha256 = sha(tampered);
  await writeFile(tamperedFile + '.json', JSON.stringify(forgedRecord));
  result = runRestore(target, tamperedFile);
  assert.match(result.stderr, /Restore refused: this backup could not be decrypted: it is damaged or was changed/);
  assert.equal(await hasSchema(target), false);

  const half = path.join(tmp, 'plainhand-half.dump.age');
  await writeFile(half, original.subarray(0, Math.floor(original.length / 2)));
  target = await freshDb('half');
  result = runRestore(target, half);
  assert.match(result.stderr, /no completion record .* half-finished upload/);
  await writeFile(half + '.json', await readFile(record));
  result = runRestore(target, half);
  assert.match(result.stderr, /does not match its completion record/);
  result = runRestore(target, half, { env: { RESTORE_ALLOW_UNVERIFIED: 'yes' } });
  assert.match(result.stderr, /does not match its completion record/); // the override never skips a record that exists
  await rm(half + '.json');
  result = runRestore(target, half, { env: { RESTORE_ALLOW_UNVERIFIED: 'yes' } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not be decrypted: it is damaged or was changed/);
  assert.equal(await hasSchema(target), false);
});

test('a complete, signed but truncated dump rolls back and leaves the scratch database empty', { skip }, async () => {
  const whole = spawnSync('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--schema=plainhand', urlFor(srcName)], { maxBuffer: 256 * 1024 * 1024, env: { ...process.env } }).stdout;
  const cut = whole.subarray(0, Math.floor(whole.length * 0.6));
  const encrypted = spawnSync('age', ['--encrypt', '--recipient', recipient], { input: cut, maxBuffer: 256 * 1024 * 1024 }).stdout;
  const file = path.join(tmp, 'plainhand-cut.dump.age');
  await writeFile(file, encrypted);
  await writeFile(file + '.json', JSON.stringify({ format: 1, object: 'plainhand-cut.dump.age', sha256: sha(encrypted), bytes: encrypted.length }));
  const target = await freshDb('cut');
  const result = runRestore(target, file);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Restore refused: the database rejected the backup/);
  assert.equal(await hasSchema(target), false, 'a failed restore must roll back completely');
});

test('restore refuses a destination that already has data and an unconfirmed destination', { skip }, async () => {
  const result = runRestore(srcName, `${prefix}/latest.json`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already has a plainhand schema/);
  const unconfirmed = runRestore(await freshDb('unconfirmed'), `${prefix}/latest.json`, { env: { RESTORE_DISPOSABLE_CONFIRMED: '' } });
  assert.match(unconfirmed.stderr, /confirm an empty disposable destination/);
});

test('backup refuses unsafe setup before touching anything', { skip }, async () => {
  assert.match(runBackup({ BACKUP_DESTINATION_APPROVED: '' }).stderr, /Owner approval/);
  assert.match(runBackup({ BACKUP_AGE_RECIPIENT: 'AGE-SECRET-KEY-1ABC' }).stderr, /public key.*Never put the private key here/);
  assert.match(runBackup({ BACKUP_S3_URI: 's3://bucket' }).stderr, /private bucket prefix/);
  assert.match(runBackup({ BACKUP_S3_ENDPOINT: 'http://storage.example.com' }).stderr, /must be an https:\/\/ URL/);
});

test('a failed backup never updates the health record and its half-written file cannot be restored', { skip }, async () => {
  const latest = path.join(tmp, 'latest-before.json');
  assert.equal(s3('cp', `${prefix}/latest.json`, latest).status, 0);
  const before = await readFile(latest, 'utf8');

  // 1. A table the backup role has no read policy for: refuse, never produce an empty-looking backup.
  await src.unsafe('create table plainhand.later_table (id int primary key); alter table plainhand.later_table enable row level security');
  let result = runBackup();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /cannot read every row of: later_table\. Run scripts\/cloud\/backup-role\.sql again/);
  await src.unsafe('drop table plainhand.later_table');

  // 2. pg_dump fails after the row check passed (a sequence the role cannot read; the
  //    check counts table rows only): the upload is cut short.
  await src.unsafe('create sequence plainhand.later_seq; revoke all on sequence plainhand.later_seq from plainhand_backup');
  const listBefore = s3('ls', `${prefix}/`).stdout;
  result = runBackup();
  await src.unsafe('drop sequence plainhand.later_seq');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Backup FAILED/);
  const listAfter = s3('ls', `${prefix}/`).stdout;
  const partial = listAfter.split('\n').map(line => line.trim().split(/\s+/).pop()).filter(name => /\.dump\.age$/.test(name) && !listBefore.includes(name));
  assert.equal(partial.length, 1, 'the failed run leaves one partial object');
  assert.ok(!listAfter.includes(partial[0] + '.json'), 'a partial object has no completion record');
  assert.equal(s3('cp', `${prefix}/latest.json`, latest).status, 0);
  assert.equal(await readFile(latest, 'utf8'), before, 'latest.json must not change after a failure');
  const target = await freshDb('partial');
  result = runRestore(target, `${prefix}/${partial[0]}`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no completion record/);
  assert.equal(await hasSchema(target), false);
});

test('a read policy that hides rows fails the backup closed, keeps latest.json, and the last good backup still restores', { skip }, async () => {
  const good = runBackup();
  assert.equal(good.status, 0, good.stderr);
  const latest = path.join(tmp, 'latest-rls.json');
  assert.equal(s3('cp', `${prefix}/latest.json`, latest).status, 0);
  const before = await readFile(latest, 'utf8');
  const listBefore = s3('ls', `${prefix}/`).stdout;
  const expectRefused = async (label, result) => {
    assert.notEqual(result.status, 0, `${label}: the backup must fail\n${result.stdout}`);
    assert.match(result.stderr, /The backup role cannot see every row/, label);
    assert.match(result.stderr, /workspace_files/, label);
    assert.doesNotMatch(result.stdout, /Backup complete/, label);
    assert.equal(s3('cp', `${prefix}/latest.json`, latest).status, 0);
    assert.equal(await readFile(latest, 'utf8'), before, `${label}: latest.json must not change`);
  };
  // 1. The owner narrows the backup role's policy to one person's rows. The role still has
  //    "a SELECT policy", so a check that only looks for one would pass and the dump would
  //    agree with its own (equally narrowed) row counts.
  await src.unsafe(`alter policy plainhand_backup_read on plainhand.workspace_files using (user_id = '${PEOPLE[0].id}')`);
  try { await expectRefused('narrowed permissive policy', runBackup()); }
  finally { await src.unsafe('alter policy plainhand_backup_read on plainhand.workspace_files using (true)'); }
  // 2. A RESTRICTIVE policy for every role ANDs with the backup role's own policy.
  await src.unsafe(`create policy narrow_everyone on plainhand.workspace_files as restrictive for select to public using (user_id <> '${PEOPLE[1].id}')`);
  try { await expectRefused('restrictive policy', runBackup()); }
  finally { await src.unsafe('drop policy narrow_everyone on plainhand.workspace_files'); }
  // 3. Set up before this check existed (no count function): refuse and say how to fix it.
  await src.unsafe('drop function plainhand.backup_row_counts()');
  let result = runBackup();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Run scripts\/cloud\/backup-role\.sql again as the database owner \(it adds the plainhand\.backup_row_counts function\)/);
  const roleRun = run('psql', [urlFor(srcName), '-X', '-v', 'ON_ERROR_STOP=1', '-v', `backup_password=${backupPassword}`, '-f', path.join(scripts, 'backup-role.sql')]);
  assert.equal(roleRun.status, 0, roleRun.stderr);
  // 4. If row level security applies to the counting owner (FORCE ROW LEVEL SECURITY on a
  //    non-superuser owner, as on Supabase, or a function owned by someone else), its own
  //    count could be partial too: refuse rather than trust it. A plain role stands in.
  const counter = 'ph_counter_' + randomBytes(3).toString('hex');
  await src.unsafe(`create role ${counter} nologin; grant usage, create on schema plainhand to ${counter}; alter function plainhand.backup_row_counts() owner to ${counter}`);
  try {
    result = runBackup();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /Row level security applies to accounts even for the database owner/);
  } finally {
    await src.unsafe(`alter function plainhand.backup_row_counts() owner to current_user; revoke all on schema plainhand from ${counter}; drop role ${counter}`);
  }
  assert.equal(s3('cp', `${prefix}/latest.json`, latest).status, 0);
  assert.equal(await readFile(latest, 'utf8'), before, 'latest.json must not change');
  // Nothing new was uploaded: the check runs before the dump.
  assert.equal(s3('ls', `${prefix}/`).stdout, listBefore, 'a refused backup uploads nothing');
  // The last good backup is still the one latest.json names, and it restores in full.
  const target = await freshDb('rlsgood');
  const restored = runRestore(target, `${prefix}/latest.json`);
  assert.equal(restored.status, 0, restored.stderr);
  const restoredSql = connect(urlFor(target), { max: 1 });
  try {
    const [{ n }] = await restoredSql`select count(distinct user_id)::int as n from plainhand.workspace_files`;
    assert.equal(n, PEOPLE.length, 'every person is in the last good backup');
  } finally { await restoredSql.end(); }
  // With the full policy back, a backup succeeds again and its record counts every row.
  const again = runBackup();
  assert.equal(again.status, 0, again.stderr);
  const [{ files }] = await src`select count(*)::int as files from plainhand.workspace_files`;
  assert.match(again.stdout, new RegExp(`, ${files} workspace files\\)`));
});

test('one candidate can be restored without touching anyone else', { skip }, async () => {
  const good = runBackup();
  assert.equal(good.status, 0, good.stderr);
  const scratchName = await freshDb('scratch');
  const restore = runRestore(scratchName, `${prefix}/latest.json`);
  assert.equal(restore.status, 0, restore.stderr);

  const [ada, grace] = [PEOPLE[0].id, PEOPLE[1].id];
  const adaStorage = new PostgresStorage(src, ada), graceStorage = new PostgresStorage(src, grace);
  const adaCv = await adaStorage.read('cv.md');
  await adaStorage.write('cv.md', Buffer.from('damaged by a bug'));
  await adaStorage.remove('data/plainhand/profile.json');
  await adaStorage.write('output/new-after-backup.txt', Buffer.from('newer than the backup'));
  await graceStorage.write('cv.md', Buffer.from('Grace edited this after the backup'));
  const before = await fingerprint(src);

  const scratchSql = connect(urlFor(scratchName), { max: 1 });
  try {
    // Plan only: no changes.
    const plan = await restoreUser({ source: scratchSql, target: src, userId: ada });
    assert.deepEqual({ applied: plan.applied, added: plan.added, changed: plan.changed, removed: plan.removed }, { applied: false, added: 1, changed: 1, removed: 1 });
    assert.deepEqual((await fingerprint(src)).workspaces, before.workspaces);

    const cli = (...args) => run('node', [path.join(scripts, 'restore-user.mjs'), ...args], { RESTORE_SOURCE_DATABASE_URL: urlFor(scratchName), RESTORE_TARGET_DATABASE_URL: urlFor(srcName) });
    assert.match(cli(ada).stdout, /Dry run for .*1 file\(s\) come back, 1 revert to the backup, 1 newer file\(s\) are removed/);
    const gated = cli(ada, '--apply');
    assert.equal(gated.status, 2); assert.match(gated.stderr, /Take a fresh backup first/);

    const applied = run('node', [path.join(scripts, 'restore-user.mjs'), ada, '--apply'], { RESTORE_SOURCE_DATABASE_URL: urlFor(scratchName), RESTORE_TARGET_DATABASE_URL: urlFor(srcName), RESTORE_USER_CONFIRMED: 'yes' });
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(applied.stdout, /Restored 3 file\(s\)/);
  } finally { await scratchSql.end(); }

  assert.ok(Buffer.from(await adaStorage.read('cv.md')).equals(Buffer.from(adaCv)), 'Ada\'s file is back');
  assert.ok(await adaStorage.read('data/plainhand/profile.json'));
  assert.equal(await adaStorage.read('output/new-after-backup.txt'), null);
  assert.equal(Buffer.from(await graceStorage.read('cv.md')).toString(), 'Grace edited this after the backup', 'other candidates are untouched');
  const after = await fingerprint(src);
  assert.equal(after.workspaces[grace], before.workspaces[grace]);
  assert.equal(after.workspaces[PEOPLE[2].id], before.workspaces[PEOPLE[2].id]);
  assert.equal(after.rows.sessions, before.rows.sessions);
  assert.equal(after.rows.oauth_grants, before.rows.oauth_grants);

  const other = connect(urlFor(scratchName), { max: 1 });
  try {
    await assert.rejects(restoreUser({ source: other, target: src, userId: randomUUID() }), /does not exist in the live database/);
    await assert.rejects(restoreUser({ source: other, target: src, userId: 'not-a-uuid' }), /must be the candidate's account id/);
    await other`delete from plainhand.workspace_files where user_id = ${ada}`;
    await assert.rejects(restoreUser({ source: other, target: src, userId: ada, apply: true }), /would delete the whole live workspace/);
  } finally { await other.end(); }
});

test('the status check reports a recent backup, a stale one and a missing one', { skip }, async () => {
  const status = (uri, env = {}) => run('bash', [path.join(scripts, 'backup-status.sh')], { BACKUP_S3_URI: uri, BACKUP_S3_ENDPOINT: ENDPOINT, ...env });
  let result = status(prefix);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^OK: last successful backup \d{4}-.* 3 accounts, 10 workspace files/);
  const latest = path.join(tmp, 'stale.json');
  const record = JSON.parse(await readFile(path.join(tmp, 'latest.json'), 'utf8'));
  record.createdAt = new Date(Date.now() - 72 * 3600_000).toISOString().replace(/\.\d+Z$/, 'Z');
  await writeFile(latest, JSON.stringify(record));
  assert.equal(s3('cp', latest, `s3://${bucket}/stale/latest.json`).status, 0);
  result = status(`s3://${bucket}/stale`);
  assert.equal(result.status, 1); assert.match(result.stderr, /STALE: last successful backup was 72 hours ago/);
  result = status(`s3://${bucket}/never-ran`);
  assert.equal(result.status, 1); assert.match(result.stderr, /NO BACKUP RECORD/);
});
