// What the desktop shell may open, load and pass on.
const path = require('node:path');
const HELP = 'https://github.com/akhan157/Plainhand/issues/new/choose';
// Sign-in, key and help pages the app itself points to.
const EXTERNAL_HOSTS = new Set(['auth.openai.com', 'chatgpt.com', 'platform.openai.com', 'platform.claude.com', 'console.anthropic.com', 'claude.ai', 'aistudio.google.com', 'chromewebstore.google.com', 'github.com']);
const parsed = raw => { try { return new URL(raw); } catch { return null; } };
const plain = u => u && u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443');
function externalAllowed(raw) {
  const u = parsed(raw);
  // GitHub is a support and download destination, not an arbitrary repository launcher.
  return Boolean(plain(u) && EXTERNAL_HOSTS.has(u.hostname) && (u.hostname !== 'github.com' || /^\/akhan157\/plainhand(?:\/|$)/i.test(u.pathname)));
}
// A posting the candidate asked to open. The engine has already checked it is a public
// address; the shell still refuses anything but ordinary https.
const postingAllowed = raw => { const u = parsed(raw); return Boolean(plain(u) && u.hostname.includes('.') && !/^[\d.]+$|^\[|\.(?:local|internal|localhost)$/i.test(u.hostname)); };
function localAllowed(raw, origin) {
  const u = parsed(raw);
  return Boolean(u && u.origin === origin && u.protocol === 'http:' && !u.username && !u.password);
}
const runtimePath = ({ packaged, resourcesPath, projectRoot }) => packaged ? path.join(resourcesPath, 'runtime') : projectRoot;
function nodeEnvironment(env) {
  const result = { ...env, ELECTRON_RUN_AS_NODE: '1' };
  delete result.NODE_OPTIONS; delete result.ELECTRON_NO_ASAR;
  return result;
}
module.exports = { HELP, externalAllowed, postingAllowed, localAllowed, runtimePath, nodeEnvironment };
