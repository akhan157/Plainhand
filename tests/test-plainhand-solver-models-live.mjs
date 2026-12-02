// Opt-in checks for the locally installed solver models. They need machine-specific
// downloads (npm run setup:captcha, an ONNX grid classifier, and a reference audio
// clip), so they are not part of the deterministic offline suite. Run them on purpose:
//
//   PLAINHAND_TEST_AUDIO=<clip.mp3> node --test tests/test-plainhand-solver-models-live.mjs
//
// A missing prerequisite fails with its install step rather than being skipped.
// Every page is a local synthetic fixture; no employer form is ever submitted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { LocalAudioSolver } from '../plainhand/solvers/local-audio.mjs';
import { fixture } from './helpers/recaptcha-fixture.mjs';

test('installed CPU model transcribes real audio inside the complete fixture flow', async () => {
  assert.ok(process.env.PLAINHAND_TEST_AUDIO, 'Set PLAINHAND_TEST_AUDIO to the reference audio clip.');
  const solver = new LocalAudioSolver({ root: process.cwd() });
  assert.equal(await solver.ready(), true, 'Install the local audio solver with npm run setup:captcha.');
  const audio = await readFile(process.env.PLAINHAND_TEST_AUDIO);
  const expected = 'and so my fellow americans ask not what your country can do for you ask what you can do for your country';
  const h = await fixture({ solver, audio, expected });
  try {
    const result = await h.runtime.resolveChallenge(h.job);
    assert.equal(result.solver.state, 'solved', JSON.stringify(result));
    assert.equal(result.state, 'ready');
    assert.equal(await h.page.evaluate(() => window.submitted), 0);
  } finally { await h.runtime.closeAll(); }
});

test('visual grid classifier identifies challenge categories on local ONNX model', async () => {
  const solver = new LocalAudioSolver({ root: process.cwd() });
  assert.ok(existsSync(`${solver.directory}/model/recaptcha_classifier.onnx`) && existsSync(solver.python),
    'Install the local ONNX grid classifier under data/plainhand/solver/model.');
  const buffer = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const result = await solver.classifyGrid(buffer, 'Select all images with traffic lights');
  assert.ok(result);
  assert.equal(result.status, 'success');
  assert.equal(result.targetClass, 'traffic light');
  assert.ok(Array.isArray(result.matchingTiles));
});
