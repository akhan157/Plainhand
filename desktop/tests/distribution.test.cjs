const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

function fixture(t, script) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-sign-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['dist', 'scripts']) fs.mkdirSync(path.join(root, dir));
  fs.copyFileSync(path.join(__dirname, '../scripts', script), path.join(root, 'scripts', script));
  return root;
}
test('Mac update metadata uses the finished universal ZIP', t => {
  const root = fixture(t, 'mac-metadata.cjs');
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"2.3.4"}');
  const name = 'Plainhand-2.3.4-mac-universal.zip';
  const bytes = Buffer.from('finished archive');
  fs.writeFileSync(path.join(root, 'dist', name), bytes);
  execFileSync(process.execPath, [path.join(root, 'scripts/mac-metadata.cjs')]);
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'dist/latest-mac.yml'), 'utf8'));
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  assert.deepEqual(meta.files, [{ url: name, size: bytes.length, sha512 }]);
  assert.equal(meta.sha512, sha512);
  assert.equal(meta.path, name);
  assert.equal(meta.version, '2.3.4');
});
test('NSIS hook exports only the uninstaller and refuses an unknown signing phase', async t => {
  const root = fixture(t, 'nsis-sign.cjs');
  const hook = require(path.join(root, 'scripts/nsis-sign.cjs'));
  const target = path.join(root, 'dist/Plainhand.__uninstaller.exe');
  fs.writeFileSync(target, 'fixture');
  const old = process.env.PLAINHAND_NSIS_PHASE;
  t.after(() => {
    if (old === undefined) delete process.env.PLAINHAND_NSIS_PHASE;
    else process.env.PLAINHAND_NSIS_PHASE = old;
  });
  process.env.PLAINHAND_NSIS_PHASE = 'unknown';
  await assert.rejects(hook({ path: target }), /export or embed/);
  process.env.PLAINHAND_NSIS_PHASE = 'export';
  await hook({ path: 'Plainhand.exe' });
  assert.equal(fs.existsSync(path.join(root, 'unsigned-remove')), false);
  await hook({ path: target });
  assert.equal(fs.readFileSync(path.join(root, 'unsigned-remove/Uninstall Plainhand.exe'), 'utf8'), 'fixture');
});

test('electron-builder loads the Windows signing hook without losing publisher checks', async () => {
  const { getConfig, validateConfiguration } = require('app-builder-lib/out/util/config/config');
  const root = path.resolve(__dirname, '..');
  const config = await getConfig(root, 'scripts/nsis-builder.cjs', {});
  await validateConfiguration(config);
  assert.equal(config.win.verifyUpdateCodeSignature, true);
  assert.equal(config.win.signtoolOptions.publisherName, 'SignPath Foundation');
  assert.equal(require(path.resolve(root, config.win.signtoolOptions.sign)), require('../scripts/nsis-sign.cjs'));
  assert.deepEqual(config.win.signtoolOptions.signingHashAlgorithms, ['sha256']);
});
