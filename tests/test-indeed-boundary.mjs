import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\s+/g, ' ');
test('Indeed keeps the candidate in control of submission and tracker finalization', () => {
  const mode = read('modes/indeed.md');
  for (const text of [mode, read('OPERATING_GUIDE.md'), read('modes/apply.md')]) {
    assert.match(text, /never submit an application/i);
  }
  assert.match(mode, /candidate performs the final click/i);
  assert.match(mode, /only after the candidate confirms submission may you mark .*?`Applied`/i);
  assert.doesNotMatch(mode, /\d+\. SUBMIT\b|→ click submit|proceed only on explicit|ready to submit to|never submit without/i);
});
