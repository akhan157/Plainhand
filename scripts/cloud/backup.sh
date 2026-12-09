#!/usr/bin/env bash
# Encrypted backup of the hosted Plainhand schema, streamed straight to S3-compatible
# storage. Plaintext never lands in the checkout, temp files or artifacts: only the
# encrypted bytes are hashed and uploaded.
#
# Writes three objects under BACKUP_S3_URI:
#   plainhand-<UTC time>.dump.age        the encrypted dump
#   plainhand-<UTC time>.dump.age.json   completion record (sha256, size, row counts)
#   latest.json                          the same record, overwritten each success: the health signal
# The completion record is written only after the dump uploaded cleanly, so an object
# without one is a half-finished backup and restore.sh refuses it.
set -euo pipefail
umask 077
fail() { echo "$*" >&2; exit 1; }
: "${BACKUP_DATABASE_URL:?Set the dedicated read-only backup connection}"
: "${BACKUP_AGE_RECIPIENT:?Set the approved age public recipient}"
: "${BACKUP_S3_URI:?Set the approved private s3://bucket/prefix}"
[[ "$BACKUP_S3_URI" =~ ^s3://[^/]+/.+ ]] || fail 'A private bucket prefix is required.'
[[ "${BACKUP_DESTINATION_APPROVED:-}" == yes ]] || fail 'Owner approval of private destination and 14-day lifecycle is required.'
[[ "$BACKUP_AGE_RECIPIENT" == age1* ]] || fail 'BACKUP_AGE_RECIPIENT must be an age public key (it starts with age1). Never put the private key here.'

# AWS S3 by default. For Cloudflare R2, MinIO or another S3-compatible store set
# BACKUP_S3_ENDPOINT (HTTPS; plain http only for localhost tests).
endpoint=()
sse=(--sse AES256)
if [[ -n "${BACKUP_S3_ENDPOINT:-}" ]]; then
  [[ "$BACKUP_S3_ENDPOINT" =~ ^https:// || "$BACKUP_S3_ENDPOINT" =~ ^http://(127\.0\.0\.1|localhost)(:|/|$) ]] \
    || fail 'BACKUP_S3_ENDPOINT must be an https:// URL.'
  endpoint=(--endpoint-url "$BACKUP_S3_ENDPOINT")
  sse=() # The dump is already age-encrypted; many S3-compatible stores reject the SSE header.
  # Newer AWS CLIs add checksum trailers that some S3-compatible stores do not accept.
  export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
fi
case "${BACKUP_S3_SSE:-}" in
  '') ;;
  none) sse=() ;;
  AES256) sse=(--sse AES256) ;;
  *) fail 'BACKUP_S3_SSE must be AES256 or none.' ;;
esac
s3() { aws ${endpoint[@]+"${endpoint[@]}"} s3 "$@"; }

# Credentials supplied by the runner's role or access key. Do not print URL, keys or dump output.
export PGDATABASE="$BACKUP_DATABASE_URL"
unset BACKUP_DATABASE_URL
# libpq tools do not expand a connection URL from the PGDATABASE variable, so pass it explicitly.
psql() { command psql "$PGDATABASE" "$@"; }

scratch=$(mktemp -d)
cleanup() {
  status=$?
  rm -rf "$scratch"
  if [[ $status -ne 0 ]]; then
    echo 'Backup FAILED. Any partly uploaded file has no completion record, so restore will refuse it. latest.json was not updated.' >&2
  fi
}
trap cleanup EXIT

stamp=$(date -u +%Y%m%dT%H%M%SZ)
name="plainhand-$stamp.dump.age"
prefix="${BACKUP_S3_URI%/}"

# Hash and size of the ciphertext are taken as it streams past (tee below): no copy on disk.
# Row level security is on for every table and has no policies for ordinary roles. A backup
# role that is neither BYPASSRLS nor covered by a SELECT policy would get EMPTY tables and
# pg_dump would still succeed, so refuse to run unless every table is readable in full.
hidden=$(psql -X -At -v ON_ERROR_STOP=1 -c "
  select string_agg(c.relname, ', ' order by c.relname)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'plainhand' and c.relkind in ('r', 'p') and c.relrowsecurity and c.relname <> 'resume_scans'
    and not pg_has_role(current_user, c.relowner, 'usage')
    and not exists (select 1 from pg_roles r where r.rolname = current_user and (r.rolbypassrls or r.rolsuper))
    and not exists (select 1 from pg_policies p where p.schemaname = 'plainhand' and p.tablename = c.relname
      and p.cmd in ('SELECT', 'ALL') and (current_user = any (p.roles) or 'public' = any (p.roles)))")
[[ -z "$hidden" ]] || fail "The backup role cannot read every row of: $hidden. Run scripts/cloud/backup-role.sql again as the database owner (it covers new tables)."

# Every row, or no backup. One read-only session holds a snapshot open; inside it the rows
# the backup role can see are compared, table by table, with the exact counts the table
# owner sees (backup_row_counts, from backup-role.sql). pg_dump then reads that very
# snapshot, so a policy that was narrowed or a RESTRICTIVE policy cannot produce a smaller
# backup whose own counts agree with it. Nothing is uploaded and latest.json is untouched.
coproc SNAP { command psql "$PGDATABASE" -X -At -q -v ON_ERROR_STOP=1 2>&1; }
snap_in=${SNAP[1]} snap_out=${SNAP[0]}
ask() { # one statement; prints its result lines
  printf '%s\n\\echo __plainhand_end__\n' "$1" >&"$snap_in"
  local line
  while IFS= read -r -t 120 line <&"$snap_out"; do
    [[ "$line" == __plainhand_end__ ]] && return 0
    printf '%s\n' "$line"
  done
  return 1
}
snapshot=$(ask 'begin isolation level repeatable read, read only; select pg_export_snapshot();') \
  || fail "Could not open a consistent snapshot: $snapshot"
[[ "$snapshot" =~ ^[0-9A-F-]+$ ]] || fail "Could not open a consistent snapshot: $snapshot"
owner_counts=$(ask "select table_name || ' ' || row_count from plainhand.backup_row_counts() where table_name <> 'resume_scans';") \
  || fail "Could not count rows as the table owner. Run scripts/cloud/backup-role.sql again as the database owner (it adds the plainhand.backup_row_counts function). Details: ${owner_counts:-none}"
visible_sql=$(ask "select string_agg(format('select %L || '' '' || count(*) from plainhand.%I', c.relname, c.relname), ' union all ' order by c.relname) || ';' from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'plainhand' and c.relkind in ('r', 'p') and c.relname <> 'resume_scans';") \
  || fail "Could not list the plainhand tables: $visible_sql"
visible_counts=$(ask "$visible_sql") || fail "The backup role could not read every table: $visible_counts"
short=$(LC_ALL=C join -a1 -e missing -o 0,1.2,2.2 <(LC_ALL=C sort <<< "$owner_counts") <(LC_ALL=C sort <<< "$visible_counts") \
  | awk '$2 != $3 { printf "%s%s (sees %s of %s rows)", sep, $1, $3, $2; sep = ", " }')
[[ -n "$owner_counts" && -z "$short" ]] \
  || fail "The backup role cannot see every row: ${short:-no tables were counted}. A read policy on these tables hides rows from it. Run scripts/cloud/backup-role.sql again as the database owner and remove any policy that narrows what plainhand_backup can read. No backup was written; latest.json still names the last good one."
accounts=$(awk '$1 == "accounts" { print $2 }' <<< "$owner_counts")
files=$(awk '$1 == "workspace_files" { print $2 }' <<< "$owner_counts")
[[ "$accounts" =~ ^[0-9]+$ && "$files" =~ ^[0-9]+$ ]] || fail 'The accounts or workspace_files table is missing.'

# Scanned resumes waiting for a candidate's Claude are never backed up: they expire after an
# hour and the daily clean-up deletes them (plainhand/cloud/resume-scan.mjs); a backup would keep them for 14 days.
pg_dump --dbname="$PGDATABASE" --snapshot="$snapshot" --format=custom --no-owner --no-acl --enable-row-security --schema=plainhand --exclude-table-data=plainhand.resume_scans \
  | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" \
  | tee >(sha256sum | cut -d' ' -f1 > "$scratch/sha") >(wc -c | tr -d ' ' > "$scratch/len") \
  | s3 cp - "$prefix/$name" ${sse[@]+"${sse[@]}"} --only-show-errors
ask 'commit;' >/dev/null || true
exec {snap_in}>&-
# The hash and size helpers finish a moment after the upload does (tee closes them at the end of the stream).
for _ in $(seq 1 100); do [[ -s "$scratch/sha" && -s "$scratch/len" ]] && break; sleep 0.1; done
sha=$(cat "$scratch/sha"); bytes=$(cat "$scratch/len")
[[ "$sha" =~ ^[0-9a-f]{64}$ && "$bytes" =~ ^[0-9]+$ && "$bytes" -gt 0 ]] || fail 'Could not measure the uploaded backup.'

record=$(printf '{"format":1,"object":"%s","createdAt":"%s","sha256":"%s","bytes":%s,"accounts":%s,"workspaceFiles":%s}\n' \
  "$name" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$sha" "$bytes" "$accounts" "$files")
printf '%s' "$record" | s3 cp - "$prefix/$name.json" --content-type application/json --only-show-errors
printf '%s' "$record" | s3 cp - "$prefix/latest.json" --content-type application/json --only-show-errors
echo "Backup complete: $name ($bytes bytes encrypted, $accounts accounts, $files workspace files)."
