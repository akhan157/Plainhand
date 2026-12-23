const fs = require('node:fs');
const path = require('node:path');
function verifyRuntime(runtime) {
  for (const name of ['core/app.mjs', 'app/index.html', 'desktop/server-child.mjs']) {
    if (!fs.existsSync(path.join(runtime, name))) throw new Error(`Packaged runtime is missing ${name}`);
  }
  const manifest = require('../runtime/package.json');
  for (const [name, version] of Object.entries(manifest.dependencies)) {
    const packaged = JSON.parse(fs.readFileSync(path.join(runtime, 'node_modules', name, 'package.json'), 'utf8'));
    if (packaged.version !== version) throw new Error(`Packaged dependency version mismatch: ${name}`);
  }
  for (const name of ['data', 'reports', 'output', 'cv.md', 'config', 'jds', 'writing-samples', 'workspace.json', 'node_modules/playwright', 'node_modules/electron', '.env', '.git']) {
    if (fs.existsSync(path.join(runtime, name))) throw new Error(`Personal/workspace file in package: ${name}`);
  }
}
module.exports = async context => {
  const resources = context.electronPlatformName === 'darwin' ? path.join(context.appOutDir, 'Plainhand.app/Contents/Resources') : path.join(context.appOutDir, 'resources');
  verifyRuntime(path.join(resources, 'runtime'));
};
module.exports.verifyRuntime = verifyRuntime;
