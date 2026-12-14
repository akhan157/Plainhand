import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { firefoxEndpoint } from '../scripts/firefox-preview-startup.mjs';

function child() {
  return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
}

for (const stream of ['stdout', 'stderr']) {
  test('Firefox readiness handles split output on ' + stream, async () => {
    const browser = child();
    const endpoint = firefoxEndpoint(browser);
    browser[stream].write('startup warning\nWebDriver Bi');
    browser[stream].write('Di listening on ws://127.0.0.1:12');
    browser[stream].end('345\n');
    assert.equal(await endpoint, 'ws://127.0.0.1:12345');
    assert.equal(browser.listenerCount('close'), 0);
  });
}

test('Firefox startup reports early exits, crashes and timeouts', async () => {
  for (const [code, signal, expected] of [[1, null, /code 1/], [null, 'SIGTERM', /SIGTERM/]]) {
    const browser = child();
    const endpoint = firefoxEndpoint(browser);
    browser.emit('close', code, signal);
    await assert.rejects(endpoint, expected);
  }
  await assert.rejects(firefoxEndpoint(child(), 10), /timed out/);
});
