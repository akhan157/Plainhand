import 'dotenv/config';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { versionedServiceWorker } from '../../plainhand/web-revision.mjs';
import { buildDashboardPayload } from './dashboard-data.mjs';
import { filterFontFacesFor } from './font-face.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = parseArgs(process.argv.slice(2));
const careerOpsPath = path.resolve(args.path || path.resolve(__dirname, '../..'));
const host = args.host || '127.0.0.1';
const port = Number(args.port || 3760);

let workerContent;
const staticRoot = path.join(careerOpsPath, 'dashboard-web');
const outputRoot = path.join(careerOpsPath, 'output');
const reportsRoot = path.join(careerOpsPath, 'reports');
const dataRoot = path.join(careerOpsPath, 'data');

const mimeTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.pdf', 'application/pdf'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.woff2', 'font/woff2'],
]);

if (args.help) {
  printHelp();
  process.exit(0);
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const server = http.createServer(async (req, res) => {
  try {
    // DNS rebinding guard: a page on another site can point its own hostname at
    // 127.0.0.1 and read this server's workspace files. On a loopback bind only
    // loopback Host headers are accepted.
    if (LOOPBACK_HOSTS.has(host) && !isLoopbackHostHeader(req.headers.host)) {
      return sendJson(res, 421, { error: 'Unknown host' });
    }

    const url = new URL(req.url || '/', 'http://localhost');

    if (req.method !== 'GET') {
      return sendJson(res, 405, { error: 'Method not allowed' });
    }

    if (url.pathname === '/api/apps') {
      const payload = await buildDashboardPayload({
        rootPath: careerOpsPath,
        host,
        port,
        linkMode: 'local',
      });
      return sendJson(res, 200, payload);
    }

    if (url.pathname === '/favicon.ico') {
      return serveFile(res, path.join(staticRoot, 'favicon.svg'));
    }

    if (url.pathname === '/sw.js') {
      const content = await (workerContent ||= versionedServiceWorker(staticRoot).catch(error => { workerContent = null; throw error; }));
      res.writeHead(200, { 'Content-Type': mimeTypes.get('.js'), 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
      return res.end(content);
    }

    if (['/manifest.webmanifest', '/offline.html', '/apple-touch-icon.png'].includes(url.pathname)) {
      return serveFile(res, path.join(staticRoot, url.pathname.slice(1)));
    }

    if (url.pathname.startsWith('/icons/')) {
      const iconPath = await resolveServableFile(staticRoot, decodePath(url.pathname.slice(1)));
      return iconPath ? serveFile(res, iconPath) : sendJson(res, 404, { error: 'File not found' });
    }

    if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/file/')) {
      const served = await resolveUrlPath(url.pathname);
      if (!served) return sendJson(res, 404, { error: 'File not found' });
      // Stylesheets lose @font-face blocks whose (optional) font files are absent,
      // so a local load does not log 404s for the Iosevka fonts.
      if (url.pathname.startsWith('/assets/') && path.extname(served).toLowerCase() === '.css') return await serveCss(res, served, url.pathname);
      return await serveFile(res, served);
    }

    if (url.pathname === '/terminal' || url.pathname === '/terminal/' || url.pathname === '/terminal.html') {
      return serveFile(res, path.join(staticRoot, 'terminal.html'));
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      return serveFile(res, path.join(staticRoot, 'terminal.html'));
    }

    if (url.pathname === '/auth/logout') {
      res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    // The stack and the internal message stay in the server log. Sending them to the
    // browser exposes file paths and workspace details to anyone who can reach the port.
    console.error('Dashboard request failed:', error);
    sendJson(res, 500, {
      error: 'Server error',
      message: 'The dashboard could not load that. Try again.',
    });
  }
});

// Close active connections so Ctrl+C and service stops can exit promptly.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  });
}

server.listen(port, host, () => {
  // Report the bound port: with --port 0 the OS picks one.
  console.log(`Career dashboard web listening on http://${host}:${server.address().port}`);
  console.log(`Root: ${careerOpsPath}`);
});

function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      result.help = true;
      continue;
    }
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) {
      result[key] = true;
      continue;
    }
    result[key] = value;
    i += 1;
  }
  return result;
}

function printHelp() {
  console.log('Usage: node dashboard/node/web-dashboard-server.mjs [--path <career-ops-dir>] [--host <host>] [--port <port>]');
}

// Maps a request path to a servable file, or null. /assets/* is the dashboard-web
// shell; /assets/fonts/* is served from dashboard-web/fonts, then <root>/fonts,
// like the static build's copy. /file/* links to workspace files; names with
// spaces or non-ASCII characters arrive percent-encoded (/file/output/My%20CV.pdf).
async function resolveUrlPath(pathname) {
  if (pathname.startsWith('/assets/')) {
    const requested = decodePath(pathname.replace(/^\/assets\//, ''));
    if (requested !== null && /^fonts[/\\]/.test(requested)) {
      const font = requested.slice('fonts/'.length);
      return (await resolveFontFile(staticRoot, font)) || resolveFontFile(careerOpsPath, font);
    }
    return resolveServableFile(staticRoot, requested);
  }
  if (pathname.startsWith('/file/')) {
    const requested = decodePath(pathname.replace(/^\/file\//, ''));
    return requested === null ? null : resolveAllowedFile(requested);
  }
  return null;
}

// A font under <parent>/fonts. The fonts directory must be a real directory
// inside `parent`, and the file's real path must stay inside that directory, so
// a symlink in fonts/ can never expose another workspace file (cv.md, .env).
async function resolveFontFile(parent, requested) {
  const fontsDir = path.join(parent, 'fonts');
  const candidate = safeResolve(fontsDir, requested);
  if (!candidate || candidate === fontsDir || hasHiddenSegment(requested)) return null;
  try {
    if (!(await fs.lstat(fontsDir)).isDirectory()) return null;
    const [realParent, realFonts, resolved] = await Promise.all([fs.realpath(parent), fs.realpath(fontsDir), fs.realpath(candidate)]);
    if (!strictlyInside(realParent, realFonts) || !strictlyInside(realFonts, resolved)) return null;
    if (hasHiddenSegment(path.relative(realFonts, resolved))) return null;
    return (await fs.stat(resolved)).isFile() ? resolved : null;
  } catch {
    return null;
  }
}

function strictlyInside(parent, child) {
  const relative = path.relative(parent, child);
  return Boolean(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function serveCss(res, filePath, stylesheetPath) {
  let css;
  try {
    css = await fs.readFile(filePath, 'utf8');
  } catch {
    return sendJson(res, 404, { error: 'File not found' });
  }
  const body = await filterFontFacesFor(css, {
    stylesheetPath,
    hasLocal: async pathname => Boolean(await resolveUrlPath(pathname)),
  });
  res.writeHead(200, { 'Content-Type': mimeTypes.get('.css'), 'Cache-Control': 'no-store' });
  res.end(body);
}

async function resolveAllowedFile(relativePath) {
  const normalized = relativePath.replace(/^[/\\]+/, '');

  for (const root of [careerOpsPath, outputRoot, reportsRoot, dataRoot]) {
    const fullPath = await resolveServableFile(root, normalized, careerOpsPath);
    if (fullPath) return fullPath;
  }
  return null;
}

async function resolveServableFile(root, requested, boundary = root) {
  const candidate = safeResolve(root, requested);
  if (!candidate || hasHiddenSegment(requested)) return null;
  try {
    const [resolved, realBoundary] = await Promise.all([fs.realpath(candidate), fs.realpath(boundary)]);
    const relative = path.relative(realBoundary, resolved);
    if (!safeResolve(realBoundary, relative) || hasHiddenSegment(relative)) return null;
    return (await fs.stat(resolved)).isFile() ? resolved : null;
  } catch {
    return null;
  }
}

function hasHiddenSegment(relative) {
  return relative.split(/[/\\]/).some(part => part.startsWith('.'));
}

// Returns null for a path outside root. Throwing here turned an encoded
// traversal attempt (/file/..%2f..%2fetc%2fpasswd) into a 500.
function safeResolve(root, requested) {
  if (requested === null || requested.includes('\0')) return null;
  const resolved = path.resolve(root, requested);
  const relative = path.relative(root, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return resolved;
}

function decodePath(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function isLoopbackHostHeader(value) {
  if (!value) return false;
  const match = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(String(value).trim().toLowerCase());
  return Boolean(match && LOOPBACK_HOSTS.has(match[1]));
}

async function serveFile(res, filePath) {
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': mimeTypes.get(ext) || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'File not found' });
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}
