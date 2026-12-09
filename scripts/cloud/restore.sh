#!/usr/bin/env bash
# Restore an encrypted Plainhand backup into an EMPTY scratch database.
#
#   RESTORE_DATABASE_URL=postgres://...scratch  BACKUP_AGE_IDENTITY_FILE=./backup.key \
#   RESTORE_DISPOSABLE_CONFIRMED=yes  bash scripts/cloud/restore.sh <backup>
#
# <backup> is a local .dump.age file, an s3://bucket/prefix/plainhand-<time>.dump.age
# object, or s3://bucket/prefix/latest.json (the newest successful backup).
# For S3-compatible stores set RESTORE_S3_ENDPOINT (and AWS_* credentials with read access).
#
# Nothing is applied until the file has passed three checks, and the restore itself is
# one transaction, so a refused or failed restore leaves the scratch database empty:
#   1. a completion record (<backup>.json) exists and its sha256 matches the file;
#   2. the whole file decrypts with your key (age authenticates every chunk);
#   3. pg_restore applies it with --single-transaction.
# Only ciphertext is written to disk (a private temp folder, removed on exit).
set -euo pipefail
umask 077
fail() { echo "Restore refused: $*" >&2; exit 1; }
source_arg="${1:-}"
[[ -n "$source_arg" ]] || { echo 'Usage: restore.sh <backup.dump.age | s3://bucket/prefix/plainhand-....dump.age | s3://bucket/prefix/latest.json>' >&2; exit 2; }
: "${RESTORE_DATABASE_URL:?Use only an empty disposable database}"
: "${BACKUP_AGE_IDENTITY_FILE:?Path to the private age identity}"
[[ "${RESTORE_DISPOSABLE_CONFIRMED:-}" == yes ]] || fail 'confirm an empty disposable destination with RESTORE_DISPOSABLE_CONFIRMED=yes.'
[[ -r "$BACKUP_AGE_IDENTITY_FILE" ]] || fail "cannot read the private key file $BACKUP_AGE_IDENTITY_FILE."
export PGDATABASE="$RESTORE_DATABASE_URL"
unset RESTORE_DATABASE_URL
# libpq tools do not expand a connection URL from the PGDATABASE variable, so pass it explicitly.
psql() { command psql "$PGDATABASE" "$@"; }

endpoint=()
[[ -z "${RESTORE_S3_ENDPOINT:-}" ]] || endpoint=(--endpoint-url "$RESTORE_S3_ENDPOINT")
[[ -z "${RESTORE_S3_ENDPOINT:-}" ]] || export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
s3() { aws ${endpoint[@]+"${endpoint[@]}"} s3 "$@"; }

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cipher="$scratch/backup.age"; record="$scratch/record.json"

# Where does the scratch database stand? Never restore over existing data.
psql -X -At -c 'select 1' >/dev/null 2>&1 || fail 'cannot connect to the scratch database. Check RESTORE_DATABASE_URL.'
existing=$(psql -X -At -c "select count(*) from pg_namespace where nspname = 'plainhand'")
[[ "$existing" == 0 ]] || fail 'this database already has a plainhand schema. Restore only into a new, empty database.'

# Fetch the ciphertext and its completion record.
have_record=no
if [[ "$source_arg" == s3://* ]]; then
  object="$source_arg"
  if [[ "$source_arg" == */latest.json ]]; then
    s3 cp "$source_arg" "$record" --only-show-errors || fail "could not read $source_arg. Check the path and your read access."
    name=$(sed -n 's/.*"object":"\([^"]*\)".*/\1/p' "$record")
    [[ "$name" =~ ^plainhand-[0-9TZ]+\.dump\.age$ ]] || fail 'latest.json does not name a backup file.'
    object="${source_arg%latest.json}$name"
    have_record=yes
  fi
  s3 cp "$object" "$cipher" --only-show-errors || fail "could not download $object. Check the path and your read access."
  [[ $have_record == yes ]] || { s3 cp "$object.json" "$record" --only-show-errors 2>/dev/null && have_record=yes || true; }
else
  [[ -f "$source_arg" ]] || fail "$source_arg is not a file."
  cp "$source_arg" "$cipher"
  if [[ -f "$source_arg.json" ]]; then cp "$source_arg.json" "$record"; have_record=yes; fi
fi

# 1. Completion record.
if [[ $have_record == yes ]]; then
  want=$(sed -n 's/.*"sha256":"\([0-9a-f]\{64\}\)".*/\1/p' "$record")
  [[ -n "$want" ]] || fail 'the completion record is unreadable.'
  have=$(sha256sum "$cipher" | cut -d' ' -f1)
  [[ "$have" == "$want" ]] || fail 'this backup file does not match its completion record. It was changed, damaged or only partly uploaded. Nothing was restored. Try the previous backup.'
elif [[ "${RESTORE_ALLOW_UNVERIFIED:-}" == yes ]]; then
  echo 'Warning: no completion record, continuing because RESTORE_ALLOW_UNVERIFIED=yes.' >&2
else
  fail 'there is no completion record (.json) next to this backup, so it may be a half-finished upload. Nothing was restored. Use an earlier backup, or set RESTORE_ALLOW_UNVERIFIED=yes only if you know why the record is missing.'
fi

# 2. Decrypt the whole file once, discarding the output. age checks every chunk, so any
#    change or truncation fails here before the database is touched.
if ! age --decrypt --identity "$BACKUP_AGE_IDENTITY_FILE" < "$cipher" > /dev/null 2> "$scratch/age.err"; then
  if grep -qi 'no identity matched' "$scratch/age.err"; then
    fail 'this private key cannot open this backup. Use the key that matches the BACKUP_AGE_RECIPIENT the backup was made with. Nothing was restored.'
  fi
  fail "this backup could not be decrypted: it is damaged or was changed ($(tr '\n' ' ' < "$scratch/age.err" | cut -c1-160)). Nothing was restored."
fi

# 3. Apply, all or nothing. The dump carries a read policy for the nightly backup role; the
#    role has to exist for that policy to restore. A login-less placeholder is harmless.
psql -X -q -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'plainhand_backup') then create role plainhand_backup nologin; end if; end \$\$" >/dev/null 2>&1 || true
if ! age --decrypt --identity "$BACKUP_AGE_IDENTITY_FILE" < "$cipher" \
  | pg_restore --single-transaction --exit-on-error --no-owner --no-acl --dbname="$PGDATABASE"; then
  fail 'the database rejected the backup (it may be incomplete). The restore ran as one transaction, so the scratch database was left unchanged.'
fi
read -r accounts files <<< "$(psql -X -At -c "select (select count(*) from plainhand.accounts) || ' ' || (select count(*) from plainhand.workspace_files)")"
echo "Restore complete: $accounts accounts, $files workspace files."
