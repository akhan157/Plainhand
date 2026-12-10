// How the updater runs npm on every platform.
//
// On Windows `npm` is a .cmd shim, and spawnSync('npm') without a shell fails with ENOENT.
// Running a shell with interpolated arguments is how injection happens, so instead:
// 1. npm_execpath, when npm itself started us and it points at npm-cli.js, run by node;
// 2. npm-cli.js beside node.exe (where the Node.js installer puts it), run by node;
// 3. npm.cmd through cmd.exe /d /s /c, with fixed arguments only (validated below).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

// Only plain npm flags and subcommands may reach cmd.exe.
const SAFE_ARG = /^[A-Za-z0-9][A-Za-z0-9=._-]*$|^--[A-Za-z0-9][A-Za-z0-9=._-]*$/;

export function resolveNpmCommand({ platform = process.platform, execPath = process.execPath, env = process.env, exists = existsSync } = {}) {
  if (platform !== 'win32') return { command: 'npm', prefixArgs: [], verbatim: false };
  const win = path.win32;
  const fromEnv = env.npm_execpath;
  if (fromEnv && /npm-cli\.js$/i.test(fromEnv) && exists(fromEnv)) {
    return { command: execPath, prefixArgs: [fromEnv], verbatim: false };
  }
  const beside = win.join(win.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (exists(beside)) return { command: execPath, prefixArgs: [beside], verbatim: false };
  const shell = env.ComSpec || env.COMSPEC || 'cmd.exe';
  return { command: shell, prefixArgs: ['/d', '/s', '/c'], shellCommand: 'npm.cmd', verbatim: true };
}

export function npmInvocation(args, options = {}) {
  const resolved = resolveNpmCommand(options);
  if (!resolved.shellCommand) {
    return { command: resolved.command, args: [...resolved.prefixArgs, ...args], windowsVerbatimArguments: false };
  }
  for (const arg of args) {
    if (!SAFE_ARG.test(String(arg))) throw new Error(`Refusing to pass an unexpected npm argument through cmd.exe: ${arg}`);
  }
  return {
    command: resolved.command,
    args: [...resolved.prefixArgs, `"${[resolved.shellCommand, ...args].join(' ')}"`],
    windowsVerbatimArguments: true,
  };
}

export function runNpm(args, spawnOptions = {}, resolveOptions = {}) {
  const { command, args: finalArgs, windowsVerbatimArguments } = npmInvocation(args, resolveOptions);
  return spawnSync(command, finalArgs, { ...spawnOptions, windowsHide: true, ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) });
}
