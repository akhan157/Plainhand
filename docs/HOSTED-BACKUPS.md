# Hosted backups and restore

This is the backup runbook for a Plainhand website you host yourself
([SELF-HOSTING.md](SELF-HOSTING.md)). There is no shared Plainhand website; "owner" here
means you, running your own copy from your own fork. Everything here is
**owner-only**: it changes GitHub settings, a storage account, Supabase and Vercel, and
no code change or CI run does any of it for you. The nightly job stays switched off until
you finish step 6.

Short version: pick R2 (step 2), do steps 1–9, then switch the "beta" note off (step 10).
Allow about an hour. Nothing in this runbook needs a developer once the steps are done.

## What each kind of backup covers

| | Supabase's own backups | This backup (nightly, encrypted, your bucket) |
|---|---|---|
| Plan needed | **Pro, Team or Enterprise.** The Free plan has no backups. Check Dashboard → Database → Backups to see what your project has. | Any plan. R2's free tier covers 10 GB a month (Cloudflare may still ask for a payment method). |
| How far back | Pro: 7 daily backups (Team 14, Enterprise 30). Point-in-time recovery is a paid add-on (Supabase's billing examples price a 7-day window at about $100/month in December 2026) and restores to the second. | 14 days of nightly copies, set by the bucket rule in step 3. |
| What is saved | Whole project: database and Auth users, **including scanned resumes waiting for Claude** (expired after an hour, deleted by the daily clean-up, normally within 25 hours of upload; set `PLAINHAND_DATABASE_BACKUP_DAYS` to this retention so the website can say so). Not Storage files (Plainhand keeps none there). | Only the `plainhand` schema: workspaces, accounts, sign-in sessions, connected apps. **Not** scanned resumes waiting for Claude (`--exclude-table-data`), Supabase Auth, project settings or environment variables. |
| How you restore | Whole project, all people at once, with downtime. Can restore into a new project. | Into any empty Postgres 17 database, then either everything or **one person's workspace** (step 12). |
| Where it lives | Supabase, the same account and provider as the live data. | Your own bucket, encrypted so the bucket holder cannot read it. |

**Is Supabase's backup alone enough?** Not for a product that holds people's job-search
data. It is the right tool for "the whole project is gone", but it cannot put back one
person's workspace without rolling everyone back, it is not an independent copy, and on
the Free plan it does not exist. Run both: turn on Supabase's daily backups (Pro) **and**
this backup. This backup is what lets you fix one person's workspace and what survives
losing the Supabase account.

## Step by step

### 1. Make the encryption key (on your own computer)

Install `age` (`brew install age`, or `sudo apt install age`), then:

```bash
age-keygen -o plainhand-backup.key
```

It prints `Public key: age1…`. That public key is not secret; it goes into GitHub in
step 6. **The file `plainhand-backup.key` is the only way to read a backup.** Put copies in
your password manager and on one offline drive. Never put it in GitHub, Vercel, the
bucket or chat. If you lose it the backups are unreadable, and the drill in step 9 is how
you find that out safely.

### 2. Create the bucket and its login

**Cloudflare R2 (simplest).** In the Cloudflare dashboard open R2 → Create bucket (for
example `plainhand-backups`; keep it private, with no public domain or public access).
Then R2 → Manage API tokens → Create API token with **Object Read & Write**, limited to
that bucket. Copy the three values it shows: the Access Key ID, the Secret Access Key and
the jurisdiction endpoint `https://<account id>.r2.cloudflarestorage.com`.
R2 tokens cannot be limited to writing only, so the nightly job could also delete
backups. The data is encrypted, so the risk is lost backups, not leaked data; keep the
token only in the protected environment (step 5).

**AWS S3 (alternative).** Create a private bucket with all public access blocked and no
versioning, and an IAM role the `hosted-backups` environment can assume through GitHub
OIDC with PutObject on the backup prefix only. The trust and permission details are in
[`docs/internal/HOSTED-DEPLOYMENT.md`](internal/HOSTED-DEPLOYMENT.md#encrypted-backups-and-restoration).
No access key is stored in this route.

### 3. Delete old backups automatically (14 days)

Plainhand's privacy promise is 14-day retention, so the bucket must delete on its own.

- R2: bucket → Settings → Object lifecycle rules → add a rule for prefix `plainhand/`
  that deletes objects 14 days after they are created.
- AWS: `aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration file://scripts/cloud/backup-lifecycle.json`
  (it already targets the prefix `plainhand/`).

Use the bucket path `s3://<bucket>/plainhand` in step 6 so the rule covers it. Deletion by
the provider is not instant, so describe copies as "scheduled to expire after 14 days".

### 4. Create the read-only database login

In the Supabase dashboard open SQL Editor, or run this with `psql` against the project's
database as the owner. Use a long random password and keep it for step 6:

```bash
psql "<owner connection string>" -v ON_ERROR_STOP=1 -v backup_password='<long random password>' \
  -f scripts/cloud/backup-role.sql
```

(In the dashboard's SQL Editor you cannot pass `-v`; paste the file and replace
`:'backup_password'` with the password in quotes.) The login can read the `plainhand`
schema and nothing else, and its sessions are read-only. **Run it again after any release
that adds a table**; the backup refuses to run, with a clear message, if a table is
missing from its permissions, instead of saving an empty copy.

Every backup also counts each table twice in one snapshot: once as the backup login sees
it and once through `plainhand.backup_row_counts()`, which the same SQL file creates and
which counts as the table owner. If any table differs (a read policy was narrowed later, or
someone added a restrictive policy), the backup stops with "The backup role cannot see
every row", uploads nothing and leaves `latest.json` naming the last good backup. Then
`pg_dump` reads that same snapshot, so the counts in the completion record are the rows in
the file. This needs the Session pooler (below): the transaction pooler cannot share a
snapshot between two connections.

Then, in Supabase → Connect, copy the **Session pooler** connection string (GitHub's
runners have no IPv6, and Supabase's direct connection is IPv6 unless you buy the IPv4 add-on). Replace the user with
`plainhand_backup.<project ref>` and the password with the one above. This whole string is
the secret `PLAINHAND_BACKUP_DATABASE_URL` in step 6.

### 5. Create the protected GitHub environment

Repository → Settings → Environments → New environment, named exactly `hosted-backups`.
Tick **Required reviewers** and add yourself (and nobody who should not be able to release
the secrets). Under deployment branches choose **Selected branches** → `main`.

### 6. Set the GitHub variables and secrets (exact names)

Repository → Settings → Secrets and variables → Actions.

**Secrets, in the `hosted-backups` environment:**

| Name | Value |
|---|---|
| `PLAINHAND_BACKUP_DATABASE_URL` | the Session pooler string from step 4 |
| `PLAINHAND_BACKUP_S3_ACCESS_KEY_ID` | R2 Access Key ID (not needed for the AWS role route) |
| `PLAINHAND_BACKUP_S3_SECRET_ACCESS_KEY` | R2 Secret Access Key (not needed for the AWS role route) |

**Variables, on the repository (not the environment, because the on/off gate is read
before the environment):**

| Name | Value |
|---|---|
| `PLAINHAND_BACKUP_AGE_RECIPIENT` | the `age1…` public key from step 1 |
| `PLAINHAND_BACKUP_S3_URI` | `s3://plainhand-backups/plainhand` (your bucket, then `/plainhand`) |
| `PLAINHAND_BACKUP_S3_ENDPOINT` | R2: `https://<account id>.r2.cloudflarestorage.com`. Leave unset for AWS. |
| `PLAINHAND_BACKUP_AWS_ROLE` | AWS route only: the role's ARN. Leave unset for R2. |
| `PLAINHAND_BACKUP_AWS_REGION` | AWS route only, for example `us-east-1`. Leave unset for R2. |
| `PLAINHAND_BACKUP_DESTINATION_APPROVED` | `yes`, only once steps 2 and 3 are done (private bucket, 14-day rule) |
| `PLAINHAND_BACKUPS_ENABLED` | `true`. Set this last; it lets the job run. |

Set exactly one login: either the three R2 values or the AWS role. If anything is missing
the run stops at "Check the destination settings" and names what is missing.

### 7. Run the first backup by hand

Actions → "Hosted encrypted backup (owner gated)" → Run workflow. The environment's
reviewer (you) must approve it. A green run's summary says, for example,
`Backup complete: plainhand-20261209T053012Z.dump.age (48213 bytes encrypted, 12 accounts, 340 workspace files)`.
Check the account and file counts look right for your live site.

Then make it nightly: in your fork, add a schedule under `on:` in
`.github/workflows/hosted-backup.yml` (the file has the exact lines in a comment) and
commit it. The upstream repository has no schedule, because it hosts no website.

### 8. Check the health signal

Every successful backup writes `latest.json` next to the backups: the time, the file
name, its SHA-256 and the counts. This is the signal to watch. With your own read access
to the bucket (your own R2/AWS login, not the nightly job's):

```bash
BACKUP_S3_URI=s3://plainhand-backups/plainhand BACKUP_S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com \
  bash scripts/cloud/backup-status.sh
```

It prints `OK: last successful backup … (3 hours ago)` and exits 0, or says `STALE` or
`NO BACKUP RECORD` and exits 1 (the limit is 30 hours; change it with `BACKUP_MAX_AGE_HOURS`).
Look at it weekly. GitHub emails the person who last edited the workflow's schedule when
a scheduled run fails (check your Actions notification settings), and it switches off
scheduled workflows in a repository with no activity for 60 days, so do not rely on
silence meaning success.

### 9. Run a restore drill into a scratch database

A backup you have never restored is a guess. You need `age`, `awscli` and the PostgreSQL
17 client tools (`pg_restore`, `psql`) on your computer, plus an **empty** scratch
Postgres 17 database. The quickest is Docker on your computer:

```bash
docker run -d --rm --name plainhand-scratch -e POSTGRES_PASSWORD=scratch -p 54329:5432 postgres:17
```

Then, with read access to the bucket (`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` set to
your own):

```bash
export RESTORE_DATABASE_URL=postgres://postgres:scratch@127.0.0.1:54329/postgres
export BACKUP_AGE_IDENTITY_FILE=./plainhand-backup.key
export RESTORE_DISPOSABLE_CONFIRMED=yes
export RESTORE_S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com   # R2 only
bash scripts/cloud/restore.sh s3://plainhand-backups/plainhand/latest.json
```

Success ends with `Restore complete: 12 accounts, 340 workspace files.` Compare those
numbers with step 7. Then delete the scratch database (`docker stop plainhand-scratch`).

The restore refuses, and changes nothing, when:

- the file does not match its completion record (altered, damaged or half-uploaded);
- the key cannot open it ("this private key cannot open this backup");
- the file is cut short or has no completion record;
- the target already has a `plainhand` schema, or you did not confirm it is disposable.

Repeat the drill after any release that changes the database, after a Postgres major
upgrade, and at least monthly.

### 10. Switch the "beta" note off

The website shows "The Plainhand website is in beta … Automatic cloud backups aren't
turned on yet." until you say otherwise. It never turns itself off: a running job is not
proof a restore works. Once steps 7–9 passed and at least one scheduled (not manual) run
is green, in Vercel → your Plainhand project → Settings → Environment Variables, add

```
PLAINHAND_BACKUPS_CONFIRMED = yes     (Production)
```

and redeploy. Only the exact value `yes` counts. To bring the note back, delete the
variable and redeploy. The daily maintenance call (`/api/cron/daily`) also reports
`backupsConfirmed` so you can check what the server believes.

If you have not done the steps, leave the variable unset and the note stays.

## Restoring

### One person's workspace (the common case)

Someone deleted their roles, or a bug damaged one workspace. Everyone else stays as they are.

1. Run a fresh backup first (step 7), so you can undo this.
2. Restore the backup you want into a scratch database (step 9). Choose the last good
   one: for a specific day, pass its file, for example
   `s3://plainhand-backups/plainhand/plainhand-20261208T053011Z.dump.age`.
3. Find the person's account id (the user id in Supabase Auth → Users), then look first:

   ```bash
   export RESTORE_SOURCE_DATABASE_URL=<the scratch database>
   export RESTORE_TARGET_DATABASE_URL=<the live database connection, the owner login>
   node scripts/cloud/restore-user.mjs <account id>
   ```

   It prints, for example, `1 file(s) come back, 1 revert to the backup, 1 newer file(s) are removed, 4 already match.`
   and changes nothing.
4. Apply it:

   ```bash
   RESTORE_USER_CONFIRMED=yes node scripts/cloud/restore-user.mjs <account id> --apply
   ```

Only that person's workspace files change, in one transaction, under the same lock the app
uses. Sign-in sessions, connected apps and all other people are untouched. It refuses if
the account no longer exists live (a deleted account cannot be recreated this way), if the
account is not in the backup, or if the backup has no files for them (add `--allow-empty`
only to wipe on purpose).

### Everything

For a lost or corrupted database: restore into a new empty Postgres 17 database (step 9),
check the counts, point the app's `DATABASE_URL` at it, redeploy, and remove restored
sign-in sessions and connected-app grants (so people sign in again). Supabase Auth is not
in this backup. If Auth was lost too, use Supabase's own project backup (Pro plan) for
Auth. Accounts deleted since the backup must be deleted again before going live.

## What CI proves, and what it cannot

The CI job `backup-restore` (see `.github/workflows/test.yml`) runs
`npm run test:cloud:backup` on every pull request, with no cloud account. It starts
Postgres 17, loads the hosted schema with fictional users and workspaces (including binary
files, non-English file names and a multi-megabyte file), then runs the real `backup.sh`
as the read-only role into a local S3-compatible (moto) bucket with a throwaway `age` key, and the real
`restore.sh` into a fresh database. It checks that every table and every user's workspace
is identical afterwards, that the stored object contains no readable data, that a wrong
key fails, that tampered, truncated and half-uploaded files are refused with a clear message
and leave the target empty, that a failed backup never updates `latest.json`, that a read policy narrowed to one person or a restrictive policy makes the backup fail without touching `latest.json` while the last good backup still restores everyone, that one
person's workspace can be restored without touching anyone else, and that the status
check reports fresh, stale and missing backups.

It cannot prove your real settings: that your bucket is private and expires files, that
your Supabase connection string works from GitHub, or that the real key is the one you
kept. Those are what steps 7–9 check.
