#!/usr/bin/env bash
# Is the nightly backup running? Reads latest.json from the backup bucket and reports its age.
#
#   BACKUP_S3_URI=s3://bucket/plainhand [BACKUP_S3_ENDPOINT=https://...] bash scripts/cloud/backup-status.sh
#
# Needs read access to the bucket (your own AWS/R2 login, not the nightly job's write-only key).
# Exit 0: a successful backup finished within BACKUP_MAX_AGE_HOURS (default 30). Exit 1: stale or missing.
set -euo pipefail
: "${BACKUP_S3_URI:?Set BACKUP_S3_URI, for example s3://my-bucket/plainhand}"
endpoint=()
if [[ -n "${BACKUP_S3_ENDPOINT:-}" ]]; then
  endpoint=(--endpoint-url "$BACKUP_S3_ENDPOINT")
  export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
fi
record=$(aws ${endpoint[@]+"${endpoint[@]}"} s3 cp "${BACKUP_S3_URI%/}/latest.json" - --only-show-errors 2>/dev/null) || {
  echo 'NO BACKUP RECORD: latest.json is missing or unreadable. Backups have not completed here, or you lack read access.' >&2; exit 1; }
created=$(sed -n 's/.*"createdAt":"\([^"]*\)".*/\1/p' <<< "$record")
[[ -n "$created" ]] || { echo 'latest.json is unreadable.' >&2; exit 1; }
age_hours=$(( ( $(date -u +%s) - $(date -u -d "$created" +%s) ) / 3600 ))
limit="${BACKUP_MAX_AGE_HOURS:-30}"
summary=$(sed -n 's/.*"object":"\([^"]*\)".*"bytes":\([0-9]*\),"accounts":\([0-9]*\),"workspaceFiles":\([0-9]*\).*/\1, \2 bytes, \3 accounts, \4 workspace files/p' <<< "$record")
if (( age_hours > limit )); then
  echo "STALE: last successful backup was $age_hours hours ago ($created): $summary" >&2; exit 1
fi
echo "OK: last successful backup $created ($age_hours hours ago): $summary"
