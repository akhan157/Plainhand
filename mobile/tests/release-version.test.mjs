import assert from 'node:assert/strict';
import test from 'node:test';
import { androidVersion } from '../scripts/release-version.mjs';

test('Android release tags map to increasing version codes', () => {
  assert.deepEqual(androidVersion('v1.10.0'), { name: '1.10.0', code: 11000 });
  assert.ok(androidVersion('v1.10.0').code > androidVersion('v1.9.99').code);
  for (const tag of ['v0.0.0', 'v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2.3-rc.1', 'v1.100.0']) {
    assert.throws(() => androidVersion(tag));
  }
});
