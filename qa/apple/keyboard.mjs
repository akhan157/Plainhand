// Run the independent native keyboard check against a fresh loopback workspace.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPlainhand } from '../../plainhand-server.mjs';
import { fixtureProviders } from '../../plainhand/test-fixtures.mjs';
import { installTouchStart } from './touch-start.mjs';
import { retrySafariLaunch, simulatorId } from './session.mjs';

assert.equal(process.platform, 'darwin');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const device = simulatorId(process.env.IOS_QA_UDID);
const root = await mkdtemp(path.join(tmpdir(), 'plainhand-keyboard-'));
let app;
try {
  app = await createPlainhand({ root, providers: fixtureProviders, startFeatures: false });
  let probeLoads = 0;
  installTouchStart(app.server, () => {
    console.log('Standalone touch page served:', ++probeLoads);
  });
  let loads = 0;
  app.server.on('request', req => {
    if (req.method === 'GET' && req.url === '/') loads++;
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  for (let attempt = 1; ; attempt++) {
    const beforeProbe = probeLoads;
    const test = spawn('xcodebuild', [
      'test', '-project', 'qa/apple/keyboard/Keyboard.xcodeproj', '-scheme', 'Keyboard',
      '-destination', 'platform=iOS Simulator,id=' + device,
      '-parallel-testing-enabled', 'NO', '-maximum-concurrent-test-simulator-destinations', '1',
      'PLAINHAND_QA_PORT=' + app.server.address().port,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const stream of [test.stdout, test.stderr]) {
      stream.setEncoding('utf8').on('data', chunk => { log += chunk; process.stdout.write(chunk); });
    }
    const [code] = await once(test, 'close');
    console.log('Safari document requests during XCTest:', loads);
    if (retrySafariLaunch({ attempt, code, loads, log })) {
      console.warn('::warning::Safari failed to launch before any document request. Starting XCTest once more.');
      continue;
    }
    assert.equal(code, 0, 'Native Safari keyboard journey failed');
    assert.ok(probeLoads > beforeProbe && log.includes('SAFARI_LINK_OK'), 'Missing standalone touch proof');
    assert.ok(log.includes('KEYBOARD_RELOAD_OK=' + device), 'Missing keyboard proof on the selected iPhone');
    assert.ok(log.includes('GUIDE_TOUCH_OK=' + device), 'Missing native guide touch proof');
    assert.ok(loads >= 2, 'Safari did not reload the page');
    break;
  }
  assert.equal((await app.workspace.load()).jobs.length, 0);
  console.log('Native keyboard and reload verified on', device, 'with', loads, 'document requests');
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
