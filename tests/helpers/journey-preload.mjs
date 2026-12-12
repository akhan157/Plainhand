// Loaded into the installed Plainhand server with NODE_OPTIONS=--import. It changes how
// the app's own Chromium resolves names, and nothing else: the local employer fixtures
// answer on their real public hostnames, so the product's host detection, guards and
// upload policy run unchanged (the same trick as plainhand/test-site-fixtures.mjs, applied
// to a server started by the real launcher). Never shipped, never read by the app.
//
//   PLAINHAND_JOURNEY_HOST_RULES  Chromium --host-resolver-rules value
//   PLAINHAND_JOURNEY_CDP_PORT    optional: expose the application browser on this port,
//                                 so the journey can read the form Plainhand filled
//   PLAINHAND_JOURNEY_HEADLESS=1  optional: keep the application browser off the screen, for
//                                 a run on a developer's desktop (CI shows it on a display)
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const entry = process.argv[1] ? path.basename(process.argv[1]) : '';
const rules = process.env.PLAINHAND_JOURNEY_HOST_RULES;
// Only the app server: the launcher, the fake claude and the updater inherit NODE_OPTIONS too.
if (rules && entry === 'plainhand-server.mjs') {
  const require = createRequire(realpathSync(process.argv[1]));
  const { chromium } = require('playwright');
  const launch = chromium.launch.bind(chromium);
  chromium.launch = (options = {}) => {
    const args = [...(options.args || []), `--host-resolver-rules=${rules}`, '--ignore-certificate-errors'];
    // Only the application browser (the one the app starts with --no-sandbox) is exposed.
    const port = process.env.PLAINHAND_JOURNEY_CDP_PORT;
    if (port && (options.args || []).includes('--no-sandbox')) args.push(`--remote-debugging-port=${port}`);
    return launch({ ...options, args, ...(process.env.PLAINHAND_JOURNEY_HEADLESS === '1' ? { headless: true } : {}) });
  };
}
