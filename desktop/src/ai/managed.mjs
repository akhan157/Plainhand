// Optional, user-initiated subscription connectors. Pin platform tarballs to a
// reviewed release. Never run package lifecycle scripts or inherit API keys.
import { spawn } from 'node:child_process'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, existsSync, mkdirSync, createWriteStream, chmodSync, renameSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { createHash } from 'node:crypto'
import { x as extract } from 'tar'
import builds from './builds.json' with { type: 'json' }

let root
export function configureCLI(dir) {
  root = join(dir, 'connectors')
}
function execute(command, args, cwd, input = '', timeout = 180000) {
  const env = Object.fromEntries(
    [
      'HOME',
      'PATH',
      'USERPROFILE',
      'LOCALAPPDATA',
      'APPDATA',
      'SystemRoot',
      'TMPDIR',
      'TEMP',
      'LANG',
      'TMP',
      'DISPLAY',
      'WAYLAND_DISPLAY',
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
    ]
      .map((k) => [k, process.env[k]])
      .filter(([, v]) => v),
  )
  Object.assign(env, {
    CODEX_HOME: join(root, 'codex-home'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'),
    DISABLE_AUTOUPDATER: '1',
  })
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, shell: false, env, timeout })
    let result = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (b) => {
      result += b
      if (result.length > 2000000) child.kill()
    })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', () => reject(Error('Could not start the optional connector.')))
    child.on('close', (code) =>
      code === 0
        ? resolve(result)
        : reject(Error('Connector failed. Check your subscription or retry browser sign-in.')),
    )
  })
}
function connector(id) {
  const build = builds[process.platform + '-' + process.arch]?.[id]
  if (!['claude', 'codex'].includes(id) || !build || !root) throw Error('Unsupported connector or platform.')
  const name = id + (process.platform === 'win32' ? '.exe' : '')
  return {
    build,
    name,
    file: join(root, basename(build.tarball, '.tgz') + (process.platform === 'win32' ? '.exe' : '')),
  }
}
export async function install(dir, { build, name, file }, fetchImpl = fetch) {
  const stage = mkdtempSync(join(dir, 'stage-'))
  try {
    const archive = join(stage, 'connector.tgz')
    const res = await fetchImpl(build.tarball, { redirect: 'error', signal: AbortSignal.timeout(300000) })
    if (!res.ok) throw Error('Connector download failed.')
    const digest = createHash('sha512')
    await pipeline(
      res.body,
      async function* (source) {
        for await (const chunk of source) {
          digest.update(chunk)
          yield chunk
        }
      },
      createWriteStream(archive, { flags: 'wx', mode: 0o600 }),
    )
    if ('sha512-' + digest.digest('base64') !== build.integrity)
      throw Error('Connector integrity check failed.')
    let entry
    await extract({
      cwd: stage,
      file: archive,
      strict: true,
      filter: (path, item) => {
        if (
          item.type !== 'File' ||
          basename(path) !== name ||
          !/^package\/[a-z0-9_./-]+$/i.test(path) ||
          path.split('/').includes('..')
        )
          return false
        entry = join(stage, path)
        return true
      },
    })
    if (!entry) throw Error('Connector executable is missing.')
    chmodSync(entry, 0o700)
    renameSync(entry, file)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
export async function connectCLI(id) {
  const spec = connector(id)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  for (const folder of ['codex-home', 'claude-home'])
    mkdirSync(join(root, folder), { recursive: true, mode: 0o700 })
  if (!existsSync(spec.file)) await install(root, spec)
  const args = id === 'codex' ? ['login'] : ['auth']
  try {
    await execute(spec.file, [...args, 'status'], root, '', 10000)
  } catch {
    await execute(spec.file, id === 'codex' ? args : ['auth', 'login'], root, '', 300000)
  }
}
export async function runCLI(id, prompt) {
  const { file } = connector(id)
  const args =
    id === 'codex'
      ? [
          'exec',
          '--skip-git-repo-check',
          '--ignore-user-config',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '-c',
          'features.shell_tool=false',
          '-c',
          'features.multi_agent=false',
          '-c',
          'web_search="disabled"',
          '-',
        ]
      : [
          '-p',
          '--tools',
          '',
          '--strict-mcp-config',
          '--mcp-config',
          '{"mcpServers":{}}',
          '--setting-sources',
          '',
          '--disable-slash-commands',
          '--no-session-persistence',
        ]
  const cwd = mkdtempSync(join(tmpdir(), 'plainhand-'))
  try {
    return await execute(file, args, cwd, prompt)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
