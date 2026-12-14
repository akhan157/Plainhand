import test from 'node:test';
import assert from 'node:assert/strict';
import { Actions } from 'selenium-webdriver/lib/input.js';
import { tapAt, touchOffset } from './touch.mjs';
import { error } from 'selenium-webdriver';
import { openSafariSession, simulatorId } from './session.mjs';

const timeout = new error.SessionNotCreatedError(
  'Could not create a session: The session timed out while connecting to a Safari instance. ' +
  'The following asynchronous operation timed out: Finding or launching a compatible remote Safari and waiting for its RWIApplication to appear.');

test('only a simulator UUID from the preflight is accepted', () => {
  const id = '12345678-ABCD-4abc-ABCD-123456789012';
  assert.equal(simulatorId(id), id);
  for (const invalid of [undefined, '', 'iPhone 17', id + ' extra']) assert.throws(() => simulatorId(invalid));
});

test('slow simulator can connect after multiple startup timeouts', async () => {
  let elapsed = 0;
  const evidence = {};
  let calls = 0;
  const session = await openSafariSession(true, async () => {
    elapsed += 120_000;
    if (++calls < 4) throw timeout;
    return 'connected';
  }, evidence, { now: () => elapsed, wait: async ms => { elapsed += ms; } });
  assert.equal(session, 'connected');
  assert.equal(evidence.sessionAttempts, 4);
});

for (const [label, mobile, failure, expected] of [
  ['persistent simulator timeout', true, timeout, 2],
  ['desktop timeout', false, timeout, 1],
  ['other session failure', true, new error.SessionNotCreatedError('unsupported platform'), 1],
]) {
  test(label + ' propagates', async () => {
    let calls = 0;
    await assert.rejects(openSafariSession(mobile, async () => {
      calls++;
      throw failure;
    }, {}, { now: () => calls * 240_000, wait: async () => {} }), err => err === failure);
    assert.equal(calls, expected);
  });
}

test('iOS sends one touch at the verified center without re-locating the element', async () => {
  const commands = [];
  const driver = { actions: () => new Actions({ execute: command => commands.push(command) }) };
  const point = { x: 113, y: 379, ready: true };
  assert.throws(() => tapAt(driver, { ...point, ready: false }), /unverified/);
  await tapAt(driver, point);
  assert.deepEqual(commands.map(command => command.getName()), ['actions', 'clearActions']);
  const inputs = commands[0].getParameters().actions;
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].parameters.pointerType, 'touch');
  const steps = inputs[0].actions;
  assert.deepEqual(steps.map(step => step.type), ['pointerMove', 'pointerDown', 'pointerUp']);
  assert.deepEqual([steps[0].origin, steps[0].x, steps[0].y], ['viewport', 113, 379]);
});

test('Safari 26.5 touch offset is measured and applied once in viewport coordinates', async () => {
  const sent = { x: 113, y: 379, ready: true };
  assert.deepEqual(touchOffset(sent, sent), { x: 0, y: 0 });
  assert.throws(() => touchOffset(sent, {}), /Invalid/);
  assert.throws(() => touchOffset(sent, { x: 113, y: 0 }), /Invalid/);
  const offset = touchOffset(sent, { x: 113, y: 335 });
  assert.deepEqual(offset, { x: 0, y: 44 });
  const commands = [];
  await tapAt({ actions: () => new Actions({ execute: command => commands.push(command) }) }, sent, offset);
  const move = commands[0].getParameters().actions[0].actions[0];
  assert.deepEqual([move.x, move.y], [113, 423]);
});

test('calibration works with only touchstart and suppresses the delayed compatibility click', async t => {
  const { installProbe, readProbe, removeProbe } = await import('./touch.mjs');
  const surface = new EventTarget();
  Object.assign(surface, { style: {}, dataset: {}, remove() { this.removed = true; } });
  const before = { window: globalThis.window, document: globalThis.document };
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.window = { visualViewport: { offsetLeft: 0, offsetTop: 44, width: 410, height: 634 } };
  globalThis.document = {
    createElement: () => surface, body: { append() {} },
    elementFromPoint: () => surface, getElementById: () => surface.removed ? null : surface,
  };
  assert.deepEqual(installProbe(), { x: 205, y: 361, ready: true });
  assert.equal(readProbe(), null);
  const start = Object.assign(new Event('touchstart', { cancelable: true }), {
    changedTouches: [{ clientX: 205, clientY: 317 }],
  });
  surface.dispatchEvent(start);
  assert.equal(start.defaultPrevented, true);
  assert.deepEqual(readProbe(), { x: 205, y: 317 });
  surface.dispatchEvent(new Event('touchcancel'));
  assert.throws(readProbe, /cancelled/);
  removeProbe();
  assert.equal(readProbe(), null);
});

test('select an available simulator, preferring iPhone 17 and newest matching runtime', async () => {
  const { iphoneDestination } = await import('./destination.mjs');
  const id = '7A654C94-4A1D-4F23-8C91-662448C37039';
  const unavailable = `
    { platform:iOS Simulator, id:dvtdevice-DVTiOSDeviceSimulatorPlaceholder-iphonesimulator:placeholder, name:Any iOS Simulator Device }
    { platform:iOS, id:${id}, OS:26.5, name:iPhone 17 }
    { platform:iOS Simulator, id:${id}, OS:26.5, name:iPad Air }
    Ineligible destinations for the "BrowserProbe" scheme:
    { platform:iOS Simulator, id:${id}, OS:26.5, name:iPhone 17 }`;
  assert.equal(iphoneDestination(unavailable), undefined);
  const line = (name, os) => `{ platform:iOS Simulator, arch:arm64, id:${id}, OS:${os}, name:${name} }\n`;
  const fallback = line('iPhone 16e', '26.5');
  assert.equal(iphoneDestination(fallback + unavailable).name, 'iPhone 16e');
  assert.deepEqual(iphoneDestination(fallback + line('iPhone 17', '26.2') + line('iPhone 17', '26.4')),
    { id, name: 'iPhone 17', os: '26.4' });
});

test('focused iOS typing requires trusted input and exact text before reload', async t => {
  const { typeFocused } = await import('./touch.mjs');
  const prior = globalThis.window;
  globalThis.window = {};
  t.after(() => { if (prior === undefined) delete globalThis.window; else globalThis.window = prior; });
  const commands = [];
  const input = new EventTarget();
  const driver = {
    executeScript: (fn, ...args) => fn(...args),
    actions: () => new Actions({ execute: c => commands.push(c) }),
    wait: async check => {
      input.value = 'Alex Example';
      input.dispatchEvent(new Event('input'));
      assert.equal(await check(), false);
      window.qaInput.trusted = 1;
      input.value = 'Alex';
      assert.equal(await check(), false);
      input.value = 'Alex Example';
      assert.equal(await check(), true);
    },
  };
  await typeFocused(driver, input, 'Alex Example');
  assert.deepEqual(commands.map(c => c.getName()), ['actions', 'clearActions']);
  const [keyboard] = commands[0].getParameters().actions;
  assert.equal(keyboard.type, 'key');
  assert.equal(keyboard.actions.filter(a => a.type === 'keyDown').map(a => a.value).join(''), 'Alex Example');
});

test('Safari edit fallback requires the same failure in a plain control', async () => {
  const { typeFocused } = await import('./touch.mjs');
  for (const [unchanged, controlFailed, expected] of [
    [false, false, /timeout/], [true, false, /only in Plainhand/], [true, true, null],
  ]) {
    const responses = [undefined, unchanged, {}, controlFailed, undefined, true];
    let waits = 0;
    const driver = {
      actions: () => new Actions({ execute: async () => {} }),
      executeScript: async () => responses.shift(),
      wait: async () => { if (!waits++) throw new error.TimeoutError('timeout'); },
    };
    const evidence = {};
    const run = typeFocused(driver, {}, 'Alex Example', evidence);
    if (expected) {
      await assert.rejects(run, expected);
      assert.equal(evidence.nameEntry, undefined);
    } else {
      await run;
      assert.equal(evidence.nameEntry, 'browser-insertText');
      assert.equal(waits, 2);
    }
  }
});

test('simulator discovery skips duplicate Xcode aliases and bounds attempts', async () => {
  const { toolchainOrder } = await import('./destination.mjs');
  assert.deepEqual(toolchainOrder('A', ['A', 'B', 'B', 'C', 'D']), ['A', 'A', 'B', 'C']);
  assert.deepEqual(toolchainOrder('A', []), ['A', 'A', 'A', 'A']);
});

test('only a completely dropped touch on the unchanged guide can use element click', async () => {
  const { canUseElementClick } = await import('./touch.mjs');
  const target = { ready: true, x: 154, y: 357 };
  const guide = 'Add to iPhone Home Screen';
  const timeout = new error.TimeoutError();
  assert.ok(canUseElementClick(guide, timeout, [], target, target));
  for (const events of [undefined, [{ type: 'touchstart' }], [{ type: 'click', onButton: false }]]) {
    assert.equal(canUseElementClick(guide, timeout, events, target, target), false);
  }
  assert.equal(canUseElementClick(guide, timeout, [], { ...target, y: 320 }, target), false);
  assert.equal(canUseElementClick(guide, timeout, [], { ...target, ready: false }, target), false);
  assert.equal(canUseElementClick('Done', timeout, [], target, target), false);
  assert.equal(canUseElementClick(guide, new Error(), [], target, target), false);
});

test('a stalled Safari command stops the service and never replays input', async () => {
  const { boundCommands } = await import('./session.mjs');
  const stopped = [];
  const executor = { calls: 0, execute() { this.calls++; return new Promise(() => {}); } };
  boundCommands(executor, name => stopped.push(name), 10);
  await assert.rejects(executor.execute({ getName: () => 'actions' }), /stalled during actions/);
  assert.deepEqual(stopped, ['actions']);
  assert.equal(executor.calls, 1);
});

test('completed Safari commands preserve results and errors and disarm their timers', async () => {
  const { boundCommands } = await import('./session.mjs');
  const stopped = [];
  const executor = { execute(command) { if (command.fail) throw new Error('test error'); return 42; } };
  boundCommands(executor, name => stopped.push(name), 10);
  const command = { getName: () => 'findElement' };
  assert.equal(await executor.execute(command), 42);
  await assert.rejects(executor.execute({ ...command, fail: true }), /test error/);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(stopped, []);
});

test('native launch retry excludes every started journey and is limited to one', async () => {
  const { retrySafariLaunch } = await import('./session.mjs');
  const failure = "Keyboard.swift:13: error: XCTest : Application 'com.apple.mobilesafari' ";
  const log = failure + 'does not have a process ID';
  const first = { attempt: 1, code: 65, loads: 0, log };
  assert.ok(retrySafariLaunch(first));
  assert.ok(retrySafariLaunch({ ...first, log: failure + 'has not loaded accessibility' }));
  for (const override of [{ attempt: 2 }, { code: 1 }, { loads: 1 }, { log: 'build error' },
    { log: log + '\nKeyboard.swift:47: error: assertion failed' }, { log: log + '\nKEYBOARD_ENTRY_OK' }]) {
    assert.equal(retrySafariLaunch({ ...first, ...override }), false);
  }
});

test('the workspace reload must keep its route and render the settings control', async () => {
  const { reloadWorkspace } = await import('./journey.mjs');
  const steps = [];
  await reloadWorkspace({
    reload: screen => steps.push(screen),
    visible: selector => steps.push(selector),
    evaluate: () => '#workspace',
  });
  assert.deepEqual(steps, ['workspace', '#extension-title']);
});

test('returning to Home or missing the settings control fails before the guide', async () => {
  const { reloadWorkspace } = await import('./journey.mjs');
  const browser = { reload() {}, visible() {}, evaluate: () => '#home' };
  await assert.rejects(reloadWorkspace(browser), /workspace/);
  await assert.rejects(reloadWorkspace({ ...browser, visible() { throw new Error('missing settings'); } }), /missing settings/);
});

test('only missing guide calibration contact permits keyboard activation', async () => {
  const { calibrateTouch } = await import('./touch.mjs');
  const timeout = new error.TimeoutError('Waiting for calibration touchstart');
  const guide = 'Add to iPhone Home Screen';
  for (const [name, events, permitted] of [
    [guide, { started: false, cancelled: false }, true],
    [guide, { started: true, cancelled: false }, false],
    [guide, { started: false, cancelled: true }, false],
    [guide, null, false],
    ['Try one job now', { started: false, cancelled: false }, false],
  ]) {
    const results = [{ ready: true, x: 150, y: 350 }, events, undefined];
    const driver = {
      actions: () => new Actions({ execute: async () => {} }),
      executeScript: async () => results.shift(),
      wait: async () => { throw timeout; },
    };
    if (permitted) assert.equal(await calibrateTouch(driver, name), null);
    else await assert.rejects(calibrateTouch(driver, name), timeout);
    assert.equal(results.length, 0);
  }
});

test('guide sends Enter only on a focused guide control', async () => {
  const { activateGuide } = await import('./touch.mjs');
  const commands = [];
  const driver = {
    executeScript: async () => false,
    actions: () => new Actions({ execute: async command => commands.push(command) }),
  };
  await assert.rejects(activateGuide(driver, {}, 'Try one job now'), /Unexpected/);
  await assert.rejects(activateGuide(driver, {}, 'Done'), /lost focus/);
  assert.equal(commands.length, 0);
  driver.executeScript = async () => true;
  await activateGuide(driver, {}, 'Add to iPhone Home Screen');
  const [keyboard] = commands[0].getParameters().actions;
  assert.equal(keyboard.type, 'key');
  assert.deepEqual(keyboard.actions.map(a => a.value), ['\uE007', '\uE007']);
  assert.equal(commands[1].getName(), 'clearActions');
});

test('standalone Safari link needs no script and cannot count as a Plainhand load', async t => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { installTouchStart } = await import('./touch-start.mjs');
  const requests = [];
  const server = createServer((req, res) => { requests.push(req.url); res.end('workspace'); });
  let served = 0;
  installTouchStart(server, () => { served++; });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const start = await fetch(url + '/qa-touch');
  const page = await start.text();
  assert.equal(served, 1);
  assert.match(page, /<a href="\/" role="button" aria-label="Open Plainhand">Open Plainhand<\/a>/);
  assert.doesNotMatch(page, /<script|http:/);
  assert.deepEqual(requests, []);
  for (const path of ['/', '/app.mjs', '/', '/?view=qa']) {
    assert.equal(await (await fetch(url + path)).text(), 'workspace');
  }
  assert.deepEqual(requests, ['/', '/app.mjs', '/', '/?view=qa']);
  assert.equal(served, 1);
});

test('native contact observer keeps a delivered gesture and rejects stale document signals', async t => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { installTouchStart } = await import('./touch-start.mjs');
  const server = createServer((req, res) => res.end(Buffer.from('original')));
  installTouchStart(server);
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const read = async path => (await fetch('http://127.0.0.1:' + server.address().port + path)).text();
  assert.equal(await read('/'), 'original');
  assert.match(await read('/theme.js'), /^original\n;\(function observeContact/);
  assert.equal(await read('/qa-contact'), 'unknown');
  await read('/qa-contact/1/ready-other');
  assert.equal(await read('/qa-contact'), 'ready');
  await read('/qa-contact/1/down-other');
  await read('/qa-contact/1/ready-other');
  assert.equal(await read('/qa-contact'), 'down');
  for (const kind of ['pointerup', 'touchend', 'pointercancel', 'touchcancel']) {
    await read('/qa-contact/1/' + kind + '-start');
    await read('/qa-contact/1/ready-other');
    assert.equal(await read('/qa-contact'), kind);
  }
  await read('/qa-contact/1/click-start');
  assert.equal(await read('/qa-contact'), 'click');
  await read('/');
  await read('/qa-contact/1/ready-other');
  assert.equal(await read('/qa-contact'), 'unknown');
});
