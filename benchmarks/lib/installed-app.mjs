// Drives an installed Plainhand through its real entry points: the `plainhand` launcher
// the installer wrote, and the same HTTP API the web page calls (with the session token
// the page itself is given). Used by the release-readiness benchmark's installed-product
// scenarios. Nothing here submits an application or contacts an employer.
import { spawn } from 'node:child_process';

const READY = /Plainhand is ready → (http:\/\/127\.0\.0\.1:\d+)/;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Starts `plainhand --foreground --no-open` as the fake user and resolves once it prints
// its address. The returned handle can stop it politely or kill it like a power cut.
export async function startApp(user, { port, env = {}, timeout = 180_000, log = () => {} } = {}) {
  const child = spawn(user.launcher, ['--foreground', '--no-open', '--port', String(port)], {
    env: user.env(env), cwd: user.home, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let output = '';
  const take = chunk => { const text = String(chunk); output += text; log(text); };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
  const url = await Promise.race([
    (async () => { for (;;) { const match = READY.exec(output); if (match) return match[1]; await sleep(100); } })(),
    exited.then(exit => { throw new Error(`plainhand exited before it was ready (${JSON.stringify(exit)}):\n${output.slice(-2000)}`); }),
    sleep(timeout).then(() => { throw new Error(`plainhand was not ready after ${timeout} ms:\n${output.slice(-2000)}`); }),
  ]);
  const app = {
    url, child, exited,
    get output() { return output; },
    token: null,
    async connect() {
      const html = await (await fetch(url + '/')).text();
      const token = /<meta name="plainhand-session" content="([0-9a-f]+)">/.exec(html)?.[1];
      if (!token) throw new Error('The page carried no session token.');
      app.token = token;
      return app;
    },
    // Calls the API like the page does. Resolves { status, body } and never throws on a
    // 4xx/5xx, so a scenario can assert on the person-facing error text.
    async api(path, data) {
      const response = await fetch(`${url}/api/${path}`, {
        method: data === undefined ? 'GET' : 'POST',
        headers: { 'X-Plainhand-Token': app.token, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      const text = await response.text();
      let body; try { body = JSON.parse(text); } catch { body = { raw: text }; }
      return { status: response.status, body };
    },
    async state() {
      const { status, body } = await app.api('state');
      if (status !== 200) throw new Error(`GET /api/state → ${status} ${JSON.stringify(body).slice(0, 300)}`);
      return body;
    },
    // A clean stop: SIGTERM to the launcher's process group, as closing the window does.
    async stop() {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { return; }
      const done = await Promise.race([exited, sleep(20_000).then(() => null)]);
      if (!done) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} await exited; }
    },
    // A power cut or a force-quit: SIGKILL to the whole group, no chance to save.
    async crash() {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      await exited;
    },
  };
  return app.connect();
}

// Polls until `probe` returns a truthy value or the time runs out.
export async function waitFor(label, probe, { timeout = 60_000, every = 250 } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try { last = await probe(); } catch (error) { last = error; }
    if (last && !(last instanceof Error)) return last;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}.`);
    await sleep(every);
  }
}

export const taskById = (state, id) => (state.tasks || []).find(task => task.id === id) || null;
export const jobById = (state, id) => (state.jobs || []).find(job => job.id === id) || null;
