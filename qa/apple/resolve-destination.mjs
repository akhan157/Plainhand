import { appendFileSync, readdirSync, realpathSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { iphoneDestination, toolchainOrder } from './destination.mjs';

const selected = realpathSync(execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim());
const installed = readdirSync('/Applications')
  .filter(name => /^Xcode_\d+(?:\.\d+)*\.app$/.test(name))
  .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  .map(name => realpathSync('/Applications/' + name + '/Contents/Developer'));

let listedDestinations = false;
for (const dir of toolchainOrder(selected, installed)) {
  console.log('Checking BrowserProbe destinations with', dir);
  const result = spawnSync('xcodebuild', ['-scheme', 'BrowserProbe', '-showdestinations'], {
    env: { ...process.env, DEVELOPER_DIR: dir }, encoding: 'utf8', timeout: 60000,
  });
  const output = [result.stdout, result.stderr].join('\n');
  console.log(output);
  if (result.status === 0 && /Available destinations for/i.test(output)) listedDestinations = true;
  const phone = result.status === 0 && iphoneDestination(output);
  if (phone) {
    console.log('Selected', phone.name, 'iOS', phone.os, dir);
    appendFileSync(process.env.GITHUB_ENV,
      `DEVELOPER_DIR=${dir}\nIOS_QA_DEVICE=${phone.name}\nIOS_QA_UDID=${phone.id}\n`);
    process.exitCode = 0;
    break;
  }
  if (result.error) console.warn(result.error.message);
  process.exitCode = 1;
  await delay(5000);
}
if (process.exitCode && listedDestinations && process.argv.includes('--allow-download')) {
  console.warn('::warning::No usable iPhone listed. Requesting the iOS runtime on this runner.');
  appendFileSync(process.env.GITHUB_OUTPUT, 'needs_runtime=true\n');
  process.exitCode = 0;
} else if (process.exitCode) {
  console.error('::error::No installed Xcode checked offered an iPhone simulator for BrowserProbe');
}
