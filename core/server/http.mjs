// The loopback server behind the desktop window and the extension. It listens on
// 127.0.0.1 only. The window's requests carry a session token the desktop app adds
// outside the page; the extension's carry its own pairing token.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { UserError } from '../workspace.mjs';
import { createExtensionApi, PREFIX } from './extension-api.mjs';

export const PORTS = [3210, 3211, 3212, 3213, 3214, 3215, 3216, 3217, 3218, 3219];
export const SESSION_HEADER = 'x-plainhand-session';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const send = (res, status, data) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.end(JSON.stringify(data)); };
async function readJson(req, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new UserError('That is too large to send.', { status: 413 }); chunks.push(chunk); }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* below */ }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError('That request could not be read.');
  return value;
}

export function createServer({ service, workspace, storage, pairing, appRoot, version = '0', session = randomBytes(32).toString('hex'), log = () => {}, onChange }) {
  const extension = createExtensionApi({ workspace, storage, service, pairing, version, readJson, send, onChange });
  const root = path.resolve(appRoot);
  let port = 0;
  const own = value => { const a = Buffer.from(String(value || '')), b = Buffer.from(session); return a.length === b.length && timingSafeEqual(a, b); };

  async function handle(req, res) {
    // A page on another name that resolves here (DNS rebinding) is refused by its Host.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return send(res, 421, { error: 'Not found.' });
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith(PREFIX)) return extension(req, res, url);
    // Compatibility landing page for Chrome Web Store 1.4.3 extension pairing tab (no secrets or state exposed).
    if (url.pathname === '/extension-connect' && req.method === 'GET') {
      const body = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Connect Plainhand Extension</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1.25rem;color:#161b17}h1{font-size:1.35rem}p{color:#4b5563}</style></head><body><h1>Approve in the Plainhand desktop app</h1><p>Switch to your Plainhand desktop window and approve this browser under <strong>Settings &rarr; Browser extension</strong>. Once approved, you can close this tab.</p></body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'Not found.' });
    if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) || !own(req.headers[SESSION_HEADER])) return send(res, 403, { error: 'Open this from the Plainhand app.' });
    if (url.pathname === '/api/do') {
      if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'That request could not be read.' });
      const { action, input } = await readJson(req, 25 * 1024 * 1024);
      const result = await service.run(String(action), input);
      return send(res, 200, { result: result ?? null, revision: workspace.state.revision });
    }
    if (url.pathname === '/api/file' && req.method === 'GET') {
      const jobId = url.searchParams.get('jobId') || '', kind = url.searchParams.get('kind') || 'resume', what = url.searchParams.get('as');
      const file = what === 'preview' ? await service.preview(jobId, kind) : what === 'kit' ? await service.kitFile(jobId) : await service.file(jobId, kind);
      res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': `${what === 'preview' ? 'inline' : 'attachment'}; filename="${file.name}"` });
      return res.end(file.bytes);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Not found.' });
    const file = path.resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
    if (!file.startsWith(root + path.sep) || !TYPES[path.extname(file)]) return send(res, 404, { error: 'Not found.' });
    let bytes;
    try { bytes = await readFile(file); } catch { return send(res, 404, { error: 'Not found.' }); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN', 'Cache-Control': 'no-cache', 'Cross-Origin-Resource-Policy': 'same-origin' });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      if (!(error instanceof UserError)) log(error);
      if (res.headersSent) return res.destroy();
      const { message, status, code, name, ...rest } = error;
      send(res, error instanceof UserError ? status : 500, error instanceof UserError ? { error: message, code, blockers: rest.blockers, issues: rest.issues } : { error: 'Something went wrong in Plainhand. Your work is saved. Try again.' });
    });
  });
  server.requestTimeout = 120000;
  return {
    session, server,
    // Keeps to a small, known range of ports so a connected extension can find it again.
    async listen(ports = PORTS) {
      for (const candidate of ports) {
        const ok = await new Promise((resolve, reject) => {
          const fail = error => { server.off('listening', done); if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(false); else reject(error); };
          const done = () => { server.off('error', fail); resolve(true); };
          server.once('error', fail); server.once('listening', done); server.listen(candidate, '127.0.0.1');
        });
        if (ok) { port = server.address().port; return { port, origin: `http://127.0.0.1:${port}` }; }
      }
      throw new UserError('Plainhand could not start: every port it uses (3210 to 3219) is taken by another program.');
    },
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }),
    port: () => port,
  };
}
