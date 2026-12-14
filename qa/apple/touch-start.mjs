// A standalone control on the disposable XCTest server. No Plainhand code
// runs here. A real click follows a normal same-origin link to the bare URL.
export function installTouchStart(server, onServed = () => {}) {
  const handlers = server.listeners('request');
  if (handlers.length !== 1) throw new Error('Expected one Plainhand request handler');
  const [serve] = handlers;
  let documentId = 0;
  let contact = 'unknown';
  server.off('request', serve);
  server.on('request', function (req, res) {
    if (req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + server.address().port) {
      return serve.call(this, req, res);
    }
    if (req.url === '/') {
      documentId++;
      contact = 'unknown';
    }
    if (req.url === '/qa-contact') {
      res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' });
      return res.end(contact);
    }
    const signal = /^\/qa-contact\/(\d+)\/(ready|down|pointerup|touchend|pointercancel|touchcancel|click)-(start|other)$/.exec(req.url);
    if (signal) {
      if (Number(signal[1]) === documentId) {
        const [, , event, target] = signal;
        if (event !== 'ready' || contact === 'unknown') contact = event;
        console.log('Native touch observation', documentId, event, target);
      }
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (req.url === '/theme.js' && documentId) {
      // This early, same-origin script is served only by the temporary test
      // server. The observer never writes to the UI or reads field values.
      const end = res.end.bind(res);
      const id = documentId;
      res.end = content => {
        if (res.statusCode !== 200) return end(content);
        return end(Buffer.concat([content, Buffer.from('\n;(' + observeContact.toString() + ')(' + id + ');')]));
      };
    }
    if (req.url !== '/qa-touch') return serve.call(this, req, res);
    res.once('finish', onServed);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    });
    res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Safari touch check</title><style>
        body { display:grid; place-items:center; min-height:100svh; margin:0 }
        a { display:grid; place-items:center; width:80vw; height:40svh; font:22px system-ui }
      </style><body><a href="/" role="button" aria-label="Open Plainhand">Open Plainhand</a></body></html>`);
  });
}

function observeContact(id) {
  const report = (kind, start = false) => {
    fetch('/qa-contact/' + id + '/' + kind + '-' + (start ? 'start' : 'other'),
      { cache: 'no-store', keepalive: true }).catch(() => {});
  };
  for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend', 'pointercancel', 'touchcancel', 'click']) {
    addEventListener(type, event => {
      if (!event.isTrusted) return;
      const kind = type === 'pointerdown' || type === 'touchstart' ? 'down' : type;
      const start = Boolean(event.target?.closest?.('.setup-start button.primary'));
      // Keep diagnostic requests out of the tap's critical path.
      setTimeout(() => report(kind, start), 500);
    }, { capture: true, passive: true, once: true });
  }
  report('ready');
}
