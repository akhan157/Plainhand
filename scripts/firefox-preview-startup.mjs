import { createInterface } from 'node:readline';

// Firefox builds can report readiness on either stream. Read whole lines so
// a pipe boundary never truncates the port. Keep draining both during the run.
export function firefoxEndpoint(browser, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const lines = [browser.stdout, browser.stderr].map(input => createInterface({ input }));
    const timer = setTimeout(() => finish(new Error('Firefox BiDi startup timed out after ' + timeoutMs + 'ms')), timeoutMs);
    function exited(code, signal) {
      finish(new Error('Firefox exited before BiDi startup (' + (signal || 'code ' + code) + ')'));
    }
    function ready(line) {
      const match = line.match(/WebDriver BiDi listening on (ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+)\/?\s*$/);
      if (match) finish(null, match[1]);
    }
    function finish(error, endpoint) {
      clearTimeout(timer);
      browser.off('error', finish);
      browser.off('close', exited);
      for (const stream of lines) stream.off('line', ready);
      if (error) reject(error);
      else resolve(endpoint);
    }
    browser.once('error', finish);
    browser.once('close', exited);
    for (const stream of lines) stream.on('line', ready);
  });
}
