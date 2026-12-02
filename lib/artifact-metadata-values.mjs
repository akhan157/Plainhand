// Shared value checks for artifact metadata, used by both the upload resolver
// (lib/apply-artifact-resolver.mjs) and the contract verifier
// (lib/artifact-contract-verifier.mjs), so a file chosen for upload is always one
// the contract verifier also accepts.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FILENAME_DATE_RE = /-(\d{4}-\d{2}-\d{2})\.(?:meta\.md|pdf|html|md)$/;

// A calendar date as YYYY-MM-DD, or null. The date must round-trip through the
// calendar, so 2026-02-30 or 2026-13-01 is refused. An unquoted YAML date arrives
// as a Date at UTC midnight and is accepted; any other non-string (false, 0, a
// number) is refused.
export function normalizeArtifactDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : null;
  }
  if (typeof value !== 'string') return null;
  const match = value.match(DATE_RE);
  if (!match) return null;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return value;
}

// generated_at in milliseconds, or null. Only a non-blank parseable string or a
// valid Date (an unquoted YAML timestamp) counts; false, numbers and other
// non-strings are refused.
export function generatedAtMillis(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value !== 'string' || !value.trim()) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? millis : null;
}

export function filenameArtifactDate(fileName) {
  const match = String(fileName || '').match(FILENAME_DATE_RE);
  return match ? match[1] : null;
}

// Reasons the artifact date fields are unusable. With `fileName`, the date in the
// file name must equal artifact_date.
export function artifactDateProblems(meta, fileName = null) {
  const problems = [];
  const artifactDate = normalizeArtifactDate(meta?.artifact_date);
  if (!artifactDate) problems.push(`invalid artifact_date (${meta?.artifact_date})`);
  if (generatedAtMillis(meta?.generated_at) === null) problems.push(`invalid generated_at (${meta?.generated_at})`);
  if (fileName && artifactDate) {
    const fromName = filenameArtifactDate(fileName);
    if (fromName !== artifactDate) problems.push(`file name date ${fromName || '(none)'} does not match artifact_date ${artifactDate}`);
  }
  return problems;
}
