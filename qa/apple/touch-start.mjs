// A standalone control on the disposable XCTest server. No Plainhand code
// runs here. A real click follows a normal same-origin link to the bare URL.
export function installTouchStart(server, onServed = () => {}) {
  const handlers = server.listeners('request');
  if (handlers.length !== 1) throw new Error('Expected one Plainhand request handler');
  const [serve] = handlers;
  server.off('request', serve);
  server.on('request', function (req, res) {
    if (req.method !== 'GET' || req.url !== '/qa-touch' ||
        req.headers.host !== '127.0.0.1:' + server.address().port) {
      return serve.call(this, req, res);
    }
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
