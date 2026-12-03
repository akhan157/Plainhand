// The Android version for a release tag: v1.2.3 → versionName 1.2.3, versionCode 10203.
// Android only installs an update whose versionCode is higher, so the code rises with
// every tag. Minor and patch stay below 100.
//
//   node mobile/scripts/release-version.mjs v1.2.3   → -PplainhandVersionName=1.2.3 -PplainhandVersionCode=10203
export function androidVersion(tag) {
  const match = /^v(\d{1,3})\.(\d{1,2})\.(\d{1,2})$/.exec(String(tag || ''));
  if (!match) throw new Error(`Use a release tag like v1.2.3 (got ${JSON.stringify(tag)}).`);
  const [major, minor, patch] = match.slice(1).map(Number);
  return { name: `${major}.${minor}.${patch}`, code: major * 10000 + minor * 100 + patch };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { name, code } = androidVersion(process.argv[2]);
  console.log(`-PplainhandVersionName=${name} -PplainhandVersionCode=${code}`);
}
