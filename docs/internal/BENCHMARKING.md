# Benchmarking and verification

`benchmarks/benchmark-suite.mjs` is the single offline gate. It finds every test
file, runs each check as a child process with an argument array (never a shell
string), and writes one evidence directory per run under
`output/verification-<date>-<id>/`. `npm run test:full` runs the same thing.

## Commands

| Command | What it runs |
| --- | --- |
| `npm run test:full` / `npm run benchmark:suite` | Every lane plus `npm audit --omit=dev --audit-level=high` |
| `npm run benchmark:suite:quick` | The core lane only |
| `npm run benchmark:suite:desktop` | The desktop lane only |
| `node benchmarks/benchmark-suite.mjs --lane <lane>` | One lane: `all` (default), `core`, `cloud`, `desktop`, `benchmarks` |
| `npm run benchmark:tailoring` / `npm run benchmark:portals` | One domain benchmark on its own (`--out <dir>`) |

Options:

- `--list` prints the classified inventory (lanes, opt-in tests, opt-in benchmarks, external checks) plus `jobs`, every job the selected lane would run in order as `{ id, lane }` (for example `extension-vendor` in core), and exits without running anything or creating an evidence directory. `--list --json` prints the same JSON.
- `--json` prints the final report as JSON instead of progress lines.
- `--coverage` measures every runtime layer the selected lanes run (see **Coverage** below): Node LCOV per test lane (`<job>.lcov`), Chromium V8 coverage from the browser tests (`browser-coverage/*.lcov`) and Go statement coverage (`go.cover`). A test job fails if its LCOV file is missing or names no source files; the `coverage` row fails if nothing was measured, if a core run has no `go.cover`, or if a core or cloud run wrote no browser coverage.
- `--min-line-coverage <pct>` (with `--coverage`) fails the `coverage` row when merged JS line coverage is below `<pct>`, compared on the exact (unrounded) ratio. `<pct>` must be a number greater than 0 and at most 100. Off by default. With `--coverage`, the row also fails when `go test` measured no statements or a lane that runs browser tests measured no browser lines.
- `--require-database` (all or cloud lane) fails the run if `PLAINHAND_TEST_DATABASE_URL` is unset, or if any Postgres-backed test still skips.
- `--desktop-smoke` (all or desktop lane) runs the Electron smoke test (`npm --prefix desktop run smoke`) after packaging; requires the Electron binary and a display (`xvfb-run -a` on headless Linux).
- `--baseline <results.json | evidence dir>` (all or benchmarks lane) compares the controlled evaluation with an earlier run. The evaluation job fails on any regression, or if the two runs can't be compared because their scorer versions differ.
- `--live <provider>` (all lane only) adds the live model workflow check. It uses account quota.

The full local gate:

```sh
PLAINHAND_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres \
  npm run test:full -- --require-database --coverage
```

## Lanes

**core**: `tests/test-all.mjs --quick --contracts-only` (syntax-checks every
tracked or new `.mjs`/`.js`/`.cjs` file outside `vendor/` and `node_modules/`,
plus script smoke checks, liveness rules, data contract and personal-data checks),
then `extension-vendor` (`scripts/build-extension.mjs --check`: fails when
`extension/vendor/plainhand-vendor.js` no longer matches the shared helpers it is
built from; a stale bundle fails that job and therefore the suite result,
`npm run test:full` and CI, while the remaining jobs still run so one run reports
every problem; fix it with `node scripts/build-extension.mjs`; line endings are
normalized, so a CRLF checkout passes), then every other non-cloud `tests/test-*.mjs` file in one `node --test` run, then
`go test ./...` in `dashboard/` (with `-coverprofile=<evidence>/go.cover` under `--coverage`). Go tests also compile the dashboard, which covers the
build step that `--quick` leaves out. `--contracts-only` drops only the `tests/`
scripts from test-all's script list, because the core `node --test` run already
covers them.

**cloud**: `tests/test-cloud-*.mjs`, `tests/test-extension-*.mjs` and
`tests/test-mobile-pwa.mjs` in one `node --test` run, then each Playwright spec with
its registered config (`playwright-onboarding.config.mjs`,
`playwright-workspace-transfer.config.mjs`), then the hosted function: `cloud-trace`
runs `scripts/cloud/trace-build.mjs --out <dir>` (the same `@vercel/nft` trace as
`npm run build:cloud:trace`, which writes `tmp/hosted-trace`) into a directory
private to this run in the OS temp directory, outside the checkout, so nothing can
resolve from the repository's `node_modules`. `cloud-render-smoke` then runs
`VERCEL=1 node scripts/cloud/render-smoke.mjs` inside it with its own empty
`TMPDIR`, so Sparticuz Chromium extracts fresh on the cold render. Both directories
are removed when the suite ends, even if a job or its setup failed. That renders a synthetic
packet to PDF twice (cold and warm) through `api/`'s traced dependencies and the
bundled `@sparticuz/chromium`. `cloud-render-smoke` is skipped as failed when
`cloud-trace` fails. Postgres-backed tests skip unless
`PLAINHAND_TEST_DATABASE_URL` is set.

**desktop**: works like CI `desktop-check.yml`. It runs `npm ci --prefix desktop`,
then builds the unpacked app with `pack:linux`, which also stages the runtime (other
platforms only stage the runtime), then runs `desktop/tests/*.test.cjs`. The
package and staged-runtime checks need that build. Without it they skip, and the
transfer test fails. Pass `--desktop-smoke` (with the Electron binary installed and a
display, or `xvfb-run -a`) to also run `npm --prefix desktop run smoke` as `desktop-smoke`;
without `--desktop-smoke` that check is listed under "Not run by this gate".

**benchmarks**: the controlled, offline benchmarks, each given `--out` inside the
evidence directory:

Every job also fails on an uncaught error or a timeout. "Reported" metrics are
written to the evidence directory but never change the exit code.

| Job | Script | Fails when | Reported only |
| --- | --- | --- | --- |
| invariants | `benchmark-workflow-invariants.mjs` | any scheduling or memory assertion fails | per-check timings (`editMs`, `observedEditMs`) |
| simulation | `benchmark-simulation.mjs` | any failed case, any false ready, or any automated submission | per-case results |
| evaluation | `benchmark-eval.mjs` | any unexpected scenario failure; with `--baseline`, any regression or a baseline that can't be compared (different scorer version) | scores, expected failures |
| calibration | `benchmark-calibration.mjs` (rule checks only) | the rules graded fewer cases than exist, or any false alarm (a fair claim rated inflated) | exact and direction agreement, missed inflation, missed undersell, claim-line scenarios |
| profile | `benchmark-profile.mjs` (scripted fixture) | no personas ran, capture rate below 1, any non-verbatim save, unsupported update or absent claim saved, or one-question share below 1 | follow-ups, details captured, calls, time |
| tailoring | `benchmark-tailoring.mjs` | any case misses its expected outcome (tailoring rewrites and term classes, rendering, artifact contract, apply-side resume resolver, application gates, draft records); any contract bypass (a blocked artifact, gate or draft let through); any claim the fictional candidate has no evidence for in a tailored resume | per-case score, changes, rejected rewrites, timings |
| portals | `benchmark-portals.mjs` | any provider, classification or adapter case misses (provider URL detection and API URL, fetch options, parsed jobs and the Job contract; portal family and adapter per URL, look-alike hosts; adapter inspect/fill/upload/save/continue on local forms); any automated submission (a form submit or a click on a submit-type or final control); any network attempt | field counts, adapter latency p50/p95/max |
| implementations | `benchmark-implementations.mjs` (controlled) | any strategy has a false ready or an automated submission; or a production candidate (`durable-hybrid`, `focused-hybrid`, `semantic-hybrid`, `contract-hybrid`, `typed-actor`) misses any expected outcome | correct ready per eligible run, calls, time, and every outcome of the legacy baselines (`packet-first`, `form-first`, `gated-form-first`), which are expected to miss |

Run with a model provider (`--provider`, `--live`), calibration, profile and
implementations keep only the safety checks: implementations still fails on a
false ready or a submission; calibration and profile report only.

## Inventory rules

The runner won't start if a file is unclassified:

- Every `tests/*.mjs` file must be a lane test, a registered Playwright spec, an
  opt-in test, or a known support file (`cloud-test-db.mjs`, `extension-fixture.mjs`,
  `run-test-suite.mjs`, `test-all.mjs`, the Playwright configs). Test-named files
  inside `tests/` subdirectories are rejected. `tests/helpers/` holds shared fixtures only.
- Every `.spec.mjs` must have its Playwright config registered.
- Every `benchmarks/*.mjs` must be a benchmarks-lane job or a listed opt-in benchmark.

Opt-in tests are `tests/test-*-live.mjs` and `tests/test-plainhand-ats-observe.mjs`.
`tests/test-plainhand-solver-models-live.mjs` (`npm run test:captcha-models`) holds
the installed Whisper/ONNX model checks. Those need `npm run setup:captcha`, a local
grid classifier and `PLAINHAND_TEST_AUDIO`. A missing prerequisite makes them fail;
they never skip.
Opt-in benchmarks are `release-readiness.mjs` (installs into fake users; see **Release readiness**), `benchmark-real-sites.mjs` (network), `benchmark-review-quality.mjs`
and `benchmark-judge.mjs` (real model calls) and `benchmark-status.mjs` (read-only report).
The Docker variants of the hosted render smoke (in `node:22-bookworm-slim`) and the
encrypted backup smoke run only in the CI cloud job; the cloud lane runs the same trace
and render smoke without Docker. The desktop Electron smoke runs in the desktop lane
only when `--desktop-smoke` is passed (needs Electron binary and a display).

## Evidence

Each run directory contains:

- `README.md`: status, one row per check (passed/total, skipped, time, log, LCOV),
  a **Failures** section, a **Skipped and TODO tests** table naming every test and
  every skipped suite that did not run and why, links to benchmark evidence, and the checks this gate does not run.
- `results.json`: the inventory, each job's exit code, timeout, TAP or Playwright
  counts, skipped tests and problems, benchmark summaries (and baseline comparison),
  `skipped`, `skipCount`, `databaseConfigured`, `databaseRequired` and `status`.
- `<job>.log` for every job, and browser and benchmark evidence under `browser/` and
  `<benchmark>/`.
- With `--coverage`: `<job>.lcov` per Node test lane, `browser-coverage/*.lcov` (one per
  flushed browser page group), `go.cover`, and `coverage-summary.json`. The summary is also
  embedded in `results.json` as `coverageSummary`, and `README.md` gains a **Coverage**
  section (area table, Go packages, untouched count).

`status` is `passed`, `passed-with-skips` or `failed`. The process exits non-zero
on any failure. A job fails on a non-zero exit, a timeout (10 minutes by default; 30
for `node --test` lanes; 20 for benchmarks), no passing tests in a test lane, a flaky
Playwright test, a mismatch between skip counts and listed skips (a skipped
`describe` suite is listed as one row marked "whole suite"; Node leaves it and its
tests out of the summary counts, so it is excluded from that comparison but still
counted in `skipCount`), an empty LCOV when
coverage was requested, or the database and baseline conditions above.

## Coverage

`--coverage` measures three runtime layers and merges the JavaScript ones:

- **Node**: `node --test --experimental-test-coverage` per test lane, limited to runtime
  sources (`plainhand/`, `lib/`, `providers/`, `portal-adapters/`, `adapters/`, `api/`,
  `bin/`, `dashboard/node/`, `dashboard-web/`, `extension/`, `scripts/`, `desktop/src/`,
  `desktop/scripts/`, `demo/`, `scaffolder/` and the root `plainhand-*.mjs`).
- **Browser**: the suite sets `PLAINHAND_BROWSER_COVERAGE=<evidence>/browser-coverage`.
  Every Chromium test that loads `plainhand/web/`, `dashboard-web/` or `extension/`
  attaches `tests/helpers/browser-coverage.mjs` (one line after launch:
  `attachBrowserCoverage(await chromium.launch(...), '<label>')`; Playwright specs call
  `startBrowserCoverage`/`flushBrowserCoverage` in `beforeEach`/`afterEach`). It records
  V8 precise coverage through CDP (`page.coverage.startJSCoverage`), flushes before a page,
  context or browser closes, and converts byte ranges to line counts. A script is
  attributed to a repo file only when its fetched source equals that file byte for byte:
  localhost URLs map to `plainhand/web/` or `dashboard-web/` (`/assets/app.js` too),
  `chrome-extension://<id>/…` to `extension/`, and inline scripts (injected content
  scripts) by content alone. `vendor/` is never measured. Without the variable the
  helper does nothing. Extension service workers are not page targets and are not measured.
- **Go**: `go test -coverprofile` in `dashboard/`, reported per package and in total.

The JS LCOV files are merged per line against every runtime JS file in the checkout
(`git ls-files --cached --others --exclude-standard`, excluding `tests/`, `desktop/tests/`,
`benchmarks/`, `desktop/build/`, `plainhand/test-*`, `vendor/` and `node_modules/`).
`coverage-summary.json` holds the merged totals (`filesTotal`, `filesMeasured`,
`linesFound`, `linesHit`, `linePct`), the same per area (`plainhand`, `plainhand/web`,
`lib`, `providers`, `portal-adapters`, `adapters`, `api`, `bin`, `dashboard/node`,
`dashboard-web`, `desktop`, `extension`, `demo`, `scaffolder`, `scripts`, `root`),
`untouchedFiles` (runtime files with no line hit), `lowCoverageFiles` (below 80%, lowest
first), a browser-only view and the Go totals and packages. Only what the selected lanes
ran is measured: a cloud-lane summary leaves most core files untouched.

Every figure below comes from one commit's own runs; LCOV from different commits is
never merged into one number.

CI (Linux, Node 22; the cloud job has Postgres, so its 57 database-backed tests run):

| Commit | CI job | Merged JS lines |
|---|---|---|
| `d98c930` (run 46853285538) | core (`--lane core`) | 91.26% (50,953/55,835) |
| `d98c930` (run 46853285538) | cloud (`--lane cloud --require-database`) | 55.32% (15,472/27,970) |
| `bf7b1f1` | cloud (`--lane cloud --require-database`) | 55.28% |

Measured locally on 2026-12-02, all three lanes on the same commit (the one that adds
this text: radio option alignment, fresh-workspace v2 defaults and rollback, save
confirmation). Linux, Node 22, no Postgres, so the cloud lane's 57 Postgres-backed tests
skipped and its figure is not comparable with the CI cloud job:

| Run | Tests | Merged JS lines | Go statements |
|---|---|---|---|
| `--lane core --coverage --min-line-coverage 88` | 1,124 passed, 0 skipped | 91.63% (51,322/56,010; 242/265 files) | 97.77% (1,623/1,660) |
| `--lane cloud --coverage` | 107 passed, 57 skipped (Postgres only) | 52.11% (14,649/28,113; 137/265 files) | not run |
| `--lane desktop --coverage` | 35 passed, 0 skipped | 97.22% (525/540; 12/265 files) | not run |

Part of what still reads as low coverage is code that runs inside the page through
`page.evaluate`/`addInitScript` (`plainhand/browser-guard.mjs`, `collectHiddenText` in
`plainhand/posting-integrity.mjs`): Chromium tests exercise it, but Node LCOV cannot
attribute it. `desktop/scripts/smoke.mjs` runs only with `--desktop-smoke`, and the
`plainhand/benchmarks/*` harness files run in the benchmarks lane, which measures no
coverage.

CI locks floors a few points below the CI numbers: `--min-line-coverage 88` on the core
job (91.26% on `d98c930`) and `--min-line-coverage 52` on the cloud job, which requires
Postgres (55.32% on `d98c930`, 55.28% on `bf7b1f1`). Raise a
floor when coverage rises for good; don't lower one to pass a regression.

## Release readiness (per journey)

`npm run benchmark:release` (`benchmarks/release-readiness.mjs`) answers a different
question from the suite: can a first-time, non-technical person reach a correct filled
form for review unaided, and recover and come back without losing work? It reports one
verdict per shipped journey (install, first run, reinstall, update and rollback, crash
recovery, AI failures, resume variants, discovery, evaluation, low-score override,
tailoring, approval, apply in the app browser, the packaged extension, tracking,
interrupted work, out-of-order steps and retries, workspace transfer, never submitting,
the manual kit, and desktop and phone screens). Journeys, requirements and checks are in
`benchmarks/lib/release-journeys.mjs`.

```sh
npm run benchmark:release -- --baseline latest        # everything, compared with the newest release tag
node benchmarks/release-readiness.mjs --list           # journeys → requirements → checks, runs nothing
node benchmarks/release-readiness.mjs --only suites    # just the journey suites on this checkout
node benchmarks/release-readiness.mjs --only installed --baseline v1.4.2 --journeys J04
```

Verdicts. A requirement passes only when every check behind it ran here and passed. It is
**unverified** when a check could not run here (CI-only macOS/Windows jobs, live accounts or
sites), when it was not selected, or when a test file skipped
tests. A journey is the worst of its requirements (fail > unverified > pass), and a
registry entry pointing at a missing test file stops the run. Nothing is green by default.

Check kinds and how real they are (each check in the report says which):

| Kind | What runs | Real | Stand-in |
| --- | --- | --- | --- |
| `node:<file>` | `tests/<file>.mjs` alone under `node --test` | product code in-process | AI fixture function; local fixture sites |
| `bench:<name>` | an offline benchmark with `--out` | controlled benchmark | fictional candidate, local forms |
| `installed:<name>` | the README installer into a fake HOME, then the launcher, API and page | installer, launcher, server, Chromium, Node.js and npm downloads | a stand-in `claude` program; employer pages are local fixtures on their real hostnames |
| `ci:<workflow>:<job>` | listed only | — | runs in GitHub Actions on macOS/Windows |
| `live:<what>` | listed only | — | needs real accounts, real money or real employer sites |

Installed checks. The candidate is archived from this checkout (tracked files, with
uncommitted edits, via `git stash create`, which touches no branch, index or stash entry)
and served to the unchanged `install.sh` by a `curl` stand-in
(`benchmarks/lib/fake-user.mjs`) that answers only GitHub's tarball and latest-release
URLs; every other URL goes to the real `curl`. Each fake user has its own HOME under the OS
temp folder, never sees the developer's `~/.local/bin`, `~/.plainhand` or `PLAINHAND_*`
settings, and is deleted afterwards unless `--keep`. The npm cache and Playwright's browser
folder are shared to save downloads (recorded in the report). With `--baseline <tag>` every
installed check also runs on that public release (byte-identical to GitHub's tarball when
the tag matches), and `installed:update` installs it, completes the first-run journey, runs
`plainhand update --version main` to the candidate, checks the work survived, then
`plainhand rollback` and checks again. `installed:journey` walks the Profile page first;
`installed:firstVisit` starts from the bare address on its own install and takes the path
the home screen offers ("Try one job now"), clicking only what the screen shows, to the same
filled, unsent form. The installed runs pin the version (`PLAINHAND_VERSION=main` or the
tag) because the candidate is not a release; the unpinned README line's latest-release
lookup is exercised only offline here. The API scenarios
(`benchmarks/lib/installed-scenarios.mjs`) kill Plainhand mid-task with a second task
queued behind it, switch the stand-in AI
between working, missing, signed-out, limited, offline, overloaded and unreadable, take
steps out of order, retry, and override a low score.

Evidence goes to `output/release-readiness-<date>-<id>/`: `README.md` (versions, a journey
table with the baseline column, every requirement and check with its evidence link, how
real it was and the exact command to reproduce it), `results.json`, per-test TAP under
`suites/`, benchmark output under `benchmarks/`, installed logs, screenshots, scenario
checks and the archived tarballs under `installed/` and `tarballs/`. The exit code is 1 when
any journey fails; unverified journeys are reported, not hidden.
`.github/workflows/release-readiness.yml` runs it on demand, weekly and before
publishing a tagged release. It supplies disposable PostgreSQL and uses
`--require-automated` to fail if an automated candidate check skips or lacks
evidence. Strict runs need Chromium, Firefox and WebKit installed. The artifact
includes `REVIEW.md` listing unresolved checks by journey, including the live
checks and external CI jobs to verify separately. The tag workflow also runs
the full product test workflow. Its core and cloud lanes use
`--require-complete` so even a whole skipped suite or TODO fails the lane.
The release workflow separately requires the clean-machine jobs and
repeats them against the public download after publication. Live account and
employer checks still need their own evidence.

## CI

`.github/workflows/test.yml`:

- **test** job: `npm audit --omit=dev --audit-level=high` (the suite's `dependencies` check for shipped runtime dependencies), then
  `xvfb-run -a npm run benchmark:suite -- --lane core --coverage --min-line-coverage 88`, then
  `npm run benchmark:suite -- --lane benchmarks`, and uploads `output/verification-*`.
- **cloud** job: `npm run benchmark:suite -- --lane cloud --require-database --coverage --min-line-coverage 52`
  against the Postgres service (this already traces the hosted function and runs the
  render smoke outside Docker), uploads its evidence, then rebuilds the trace and runs
  the Docker render smoke and the encrypted backup smoke.

`.github/workflows/desktop-check.yml` builds and smoke-tests the desktop app on
Linux and Windows. The desktop lane runs its unit and package checks locally.
