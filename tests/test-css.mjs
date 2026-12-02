import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

// A merge can drop a closing brace silently; every rule after it then lands inside a
// media query and only applies on some screens. Catch that before a browser test does.
test('every stylesheet has balanced braces and no merge markers', async () => {
  const dir = 'plainhand/web/css';
  for (const name of (await readdir(dir)).filter(n => n.endsWith('.css'))) {
    const text = (await readFile(path.join(dir, name), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    text.split('\n').forEach((line, index) => {
      depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
      assert.ok(depth >= 0, `${name}:${index + 1} closes a block that was never opened`);
    });
    assert.equal(depth, 0, `${name} leaves ${depth} block(s) unclosed`);
    assert.doesNotMatch(text, /^(<<<<<<<|=======|>>>>>>>)/m, `${name} contains merge markers`);
  }
});

// An opacity fade on text drops it below WCAG AA contrast for the length of the
// animation (axe flagged dialogs, toasts and panels caught mid-fade). Text-bearing
// motion in the app shell moves or rings instead; only decorative, text-free
// animations may fade.
test('app shell animations never fade text-bearing elements', async () => {
  const text = (await readFile('plainhand/web/css/app.css', 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const textFree = new Set(['fade', 'blink']); // .scrim backdrop and .typing dots
  const keyframes = [...text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g)];
  assert.ok(keyframes.length >= 5, 'expected to find the app keyframes');
  for (const [, name, body] of keyframes) {
    if (textFree.has(name)) continue;
    assert.doesNotMatch(body, /\bopacity\s*:/, `@keyframes ${name} fades opacity; animate transform or a ring instead`);
  }
  for (const name of textFree) {
    for (const [, selector] of text.matchAll(new RegExp(`([^{}]+)\\{[^{}]*animation:[^;{}]*\\b${name}\\b`, 'g'))) {
      assert.match(selector.trim(), /^\.(scrim|typing i)$/, `${name} is only for text-free decoration, not ${selector.trim()}`);
    }
  }
});
