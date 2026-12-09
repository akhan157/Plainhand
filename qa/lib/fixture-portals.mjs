// An ApplicationBrowser (the app's real form inspector and filler) whose pages are
// served from in-memory fixtures. Each fixture keeps its real ATS hostname so the
// product's portal detection runs unchanged. Every non-GET request is counted as a
// write attempt and aborted; any URL that is not a fixture is aborted and counted as
// an escape. Nothing leaves the machine.
import { chromium } from 'playwright';
import { ApplicationBrowser } from '../../plainhand/jobs.mjs';

export function fixturePortalBrowser(fixtures) {
  const routes = new Map();
  for (const fixture of fixtures) for (const [url, body] of Object.entries(fixture.routes)) routes.set(url, body);
  const pages = [];
  const stats = { writes: [], escapes: [], served: [] };
  const handler = async route => {
    const request = route.request();
    const url = request.url();
    if (request.method() !== 'GET') { stats.writes.push(`${request.method()} ${url}`); return route.abort(); }
    const body = routes.get(url) ?? routes.get(url.replace(/#.*$/, ''));
    if (body === undefined) { if (!/favicon\.ico$/.test(url)) stats.escapes.push(url); return route.abort(); }
    stats.served.push(url);
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
  };
  const application = new ApplicationBrowser({
    launch: async options => {
      // Every hostname fails to resolve: a request the route does not answer cannot leave the machine.
      const browser = await chromium.launch({ headless: true, args: [...(options?.args || []).filter(a => a !== '--no-sandbox'), '--host-resolver-rules=MAP * ~NOTFOUND'] });
      const createContext = browser.newContext.bind(browser);
      browser.newContext = async config => {
        const context = await createContext(config);
        const createPage = context.newPage.bind(context);
        context.newPage = async () => {
          const page = await createPage();
          await page.route('**/*', handler);
          pages.push(page);
          return page;
        };
        return context;
      };
      return browser;
    },
  });
  // Sum of form submissions counted by the fixtures themselves, across every page and frame.
  const submissions = async () => {
    let total = 0;
    for (const page of pages) {
      if (page.isClosed()) continue;
      for (const frame of page.frames()) total += await frame.evaluate(() => window.__qaSubmissions || window.submissionCount || 0).catch(() => 0);
    }
    return total;
  };
  return { application, pages, stats, submissions };
}
