import { simulatorId } from './session.mjs';

// Xcode may list only placeholders while the hosted runner registers runtimes.
// Read only the scheme's available destinations, never physical devices or Macs.
export function iphoneDestination(output) {
  const available = output.split(/Ineligible destinations for/i)[0];
  const phones = [];
  for (const line of available.split('\n')) {
    if (!/\{\s*platform:\s*iOS Simulator\s*,/.test(line)) continue;
    const id = line.match(/,\s*id:\s*([a-f0-9-]+)\s*,/i)?.[1];
    const name = line.match(/,\s*name:\s*(iPhone [a-zA-Z0-9 .()-]+)\s*[,}]/)?.[1]?.trim();
    const os = line.match(/,\s*OS:\s*([0-9.]+)\s*,/)?.[1];
    if (id && name && os && !line.includes('error:')) phones.push({ id: simulatorId(id), name, os });
  }
  return phones.sort((a, b) => Number(b.name === 'iPhone 17') - Number(a.name === 'iPhone 17')
    || b.os.localeCompare(a.os, 'en', { numeric: true }))[0];
}
