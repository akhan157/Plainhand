// What ends up inside the app. The two checks on real builds run when a build exists;
// CI stages and packs first.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { verifyRuntime } = require('../scripts/verify-package.cjs');
const desktop = path.resolve(__dirname, '..'), staged = path.join(desktop, 'build/runtime'), packed = path.join(desktop, 'dist/linux-unpacked/resources/runtime');

test('the runtime needs only what the engine imports, at the versions the tests ran with', () => {
  const root = require('../../package.json').dependencies, runtime = require('../runtime/package.json').dependencies;
  assert.deepEqual(runtime, root);
  assert.deepEqual(Object.keys(runtime).sort(), ['mammoth', 'pdfjs-dist']);
});
for (const [name, runtime] of [['staged', staged], ['packed', packed]]) test(`the ${name} runtime is complete, starts by itself and holds nothing personal`, { skip: !fs.existsSync(runtime) && `no ${name} build here` }, () => {
  verifyRuntime(runtime);
  // Reads a PDF too: that dependency is installed without its optional drawing part.
  const code = `const { createApp } = await import('./core/app.mjs'), { MemoryStorage } = await import('./core/storage.mjs'), { pdfjsText } = await import('./core/documents/pdf-text.mjs');
    const app = await createApp({ storage: new MemoryStorage(), appRoot: 'app', version: '0', render: async () => Buffer.from('%PDF-'), crypt: { available: async () => false } });
    if (!Array.isArray((await app.service.run('home')).jobs)) process.exit(2);
    await pdfjsText(Buffer.from('%PDF-1.4 broken')).then(() => process.exit(3), error => { if (error.code !== 'DAMAGED') { console.error(error); process.exit(4); } }); await app.close();`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: runtime, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
