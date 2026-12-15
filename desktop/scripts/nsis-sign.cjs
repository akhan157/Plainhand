// NSIS embeds the uninstaller during packaging. The first pass exports it,
// the second embeds the verified SignPath response. Sign the outer EXE last.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
module.exports = async ({ path: target }) => {
  if (!target.endsWith('__uninstaller.exe')) return;
  const root = path.resolve(__dirname, '..');
  if (process.env.PLAINHAND_NSIS_PHASE === 'export') {
    fs.mkdirSync(path.join(root, 'unsigned-remove'), { recursive: true });
    fs.copyFileSync(target, path.join(root, 'unsigned-remove', 'Uninstall Plainhand.exe'));
  } else if (process.env.PLAINHAND_NSIS_PHASE === 'embed') {
    const signed = path.join(root, 'signed-remove', 'Uninstall Plainhand.exe');
    execFileSync('pwsh', ['-NoProfile', '-File', path.join(__dirname, 'verify-signature.ps1'), signed]);
    fs.copyFileSync(signed, target);
  } else throw new Error('Expected export or embed for NSIS signing');
};
