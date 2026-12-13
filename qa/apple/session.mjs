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
