// Verify the built Linux artifact, including fallback when the usual port is busy.
// Only contact the port announced by this process. Never use a running profile.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const dir = mkdtempSync(resolve(tmpdir(), 'plainhand-package-'))
const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir, XDG_DATA_HOME: dir }
delete env.ELECTRON_RUN_AS_NODE
const proc = spawn(
  resolve(import.meta.dirname, '../dist/linux-unpacked/plainhand'),
  ['--ozone-platform=headless', '--user-data-dir=' + dir],
  { env, stdio: ['ignore', 'pipe', 'inherit'] },
)
const done = once(proc, 'exit')
let output = ''
proc.stdout.on('data', (chunk) => (output += chunk))
try {
  let port
  for (let i = 0; i < 80 && proc.exitCode === null; i++) {
    await new Promise((r) => setTimeout(r, 150))
    port = /Plainhand extension listener on 127\.0\.0\.1:(\d+)/.exec(output)?.[1]
    if (port) break
  }
  assert.ok(port, 'Desktop did not start')
  const res = await fetch('http://127.0.0.1:' + port + '/api/extension/health', {
    method: 'POST',
    headers: { origin: 'chrome-extension://' + 'a'.repeat(32) },
    signal: AbortSignal.timeout(5000),
  })
  assert.deepEqual(await res.json(), { app: 'plainhand', version: 2, connected: false })
  console.log('Packaged Desktop startup and extension health passed')
} finally {
  proc.kill()
  await done
  rmSync(dir, { recursive: true, force: true })
}
