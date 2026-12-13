import test from 'node:test';
import assert from 'node:assert/strict';
import { error } from 'selenium-webdriver';
import { openSafariSession } from './session.mjs';

const timeout = new error.SessionNotCreatedError(
  'Could not create a session: The session timed out while connecting to a Safari instance. ' +
  'The following asynchronous operation timed out: Finding or launching a compatible remote Safari and waiting for its RWIApplication to appear.');

test('a cold simulator gets one more connection attempt', async () => {
  const evidence = {};
  let calls = 0;
  const session = await openSafariSession(true, async () => {
    if (++calls === 1) throw timeout;
    return 'connected';
  }, evidence);
  assert.equal(session, 'connected');
  assert.equal(evidence.sessionAttempts, 2);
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
    }, {}), err => err === failure);
    assert.equal(calls, expected);
  });
}
