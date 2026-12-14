import { setTimeout as delay } from 'node:timers/promises';

export function simulatorId(value) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) {
    throw new Error('Expected the simulator UUID from the WebKit test');
  }
  return value;
}

// A hosted simulator took 376 seconds just to evaluate its first script.
// Only retry the Safari startup handshake, never the product journey.
export async function openSafariSession(mobile, connect, evidence, { now = Date.now, wait = delay } = {}) {
  const start = now();
  evidence.sessionAttempts = 0;
  for (;;) {
    evidence.sessionAttempts++;
    try {
      return await connect();
    } catch (error) {
      if (!mobile || error.name !== 'SessionNotCreatedError' ||
          !error.message.includes('timed out while connecting to a Safari instance') ||
          !error.message.includes('RWIApplication') || now() - start >= 465_000) throw error;
      console.warn('Simulator Safari unavailable after attempt', evidence.sessionAttempts, 'at', now() - start, 'ms');
      await wait(15_000);
      if (now() - start >= 480_000) throw error;
    } finally {
      evidence.sessionElapsedMs = now() - start;
    }
  }
}

// WebDriver waits cannot interrupt an individual hung HTTP command.
// Apply this only after session creation, which has its own startup budget.
export function boundCommands(executor, stop, timeoutMs = 90000) {
  const execute = executor.execute.bind(executor);
  executor.execute = async command => {
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const name = command.getName();
        reject(new Error('SafariDriver stalled during ' + name));
        Promise.resolve().then(() => stop(name)).catch(error => console.warn('SafariDriver shutdown:', error.message));
      }, timeoutMs);
    });
    try {
      return await Promise.race([execute(command), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}

// A cold simulator may time out launching Safari itself. Never rerun an
// assertion, a partial journey, or a build failure as a startup failure.
export function retrySafariLaunch({ attempt, code, loads, log }) {
  if (attempt !== 1 || code !== 65 || loads !== 0 || log.includes('KEYBOARD_ENTRY_OK')) return false;
  const failures = log.split('\n').filter(line => line.includes('Keyboard.swift:') && line.includes('error:'));
  return failures.length === 1 &&
    /Application 'com\.apple\.mobilesafari' (does not have a process ID|has not loaded accessibility)/.test(failures[0]);
}
