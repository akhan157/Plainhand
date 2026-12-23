// Runs a program without a shell: arguments as a list, the prompt on stdin, bounded output,
// a deadline, and the whole process group stopped when the candidate presses Stop.
import { spawn } from 'node:child_process';

export function runProcess(command, args, { input = '', cwd, env = process.env, signal, timeout = 180000, onOutput, maxOutput = 16e6, keepOpen = false, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32';
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: !windows, windowsHide: true, shell: false });
    let stdout = '', stderr = '', done = false;
    const send = name => { try { if (windows) child.kill(name); else process.kill(-child.pid, name); } catch { /* already gone */ } };
    const stop = () => { send('SIGTERM'); setTimeout(() => { if (child.exitCode === null) send('SIGKILL'); }, 4000).unref(); };
    const finish = (error, value) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', aborted); if (error) reject(Object.assign(error, { stdout, stderr })); else resolve(value); };
    const aborted = () => { stop(); finish(Object.assign(new Error('stopped'), { name: 'AbortError' })); };
    const timer = setTimeout(() => { stop(); finish(Object.assign(new Error('timed out'), { name: 'TimeoutError' })); }, timeout);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', text => { stdout += text; onOutput?.(text); if (stdout.length > maxOutput) { stop(); finish(new Error('too much output')); } });
    child.stderr.on('data', text => { stderr = (stderr + text).slice(-16000); onOutput?.(text); });
    child.on('error', finish);
    child.on('close', code => code === 0 ? finish(null, { stdout, stderr }) : finish(Object.assign(new Error('exited'), { code })));
    child.stdin.on('error', () => {});
    onSpawn?.(child);
    if (keepOpen) { if (input) child.stdin.write(input); } else child.stdin.end(input);
    if (signal?.aborted) aborted(); else signal?.addEventListener('abort', aborted, { once: true });
  });
}
