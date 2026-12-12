# Release readiness: backend lane results (2026-12-12)

Candidate `872375e` (base `5b8341a` plus this lane's fixes) compared with public v1.4.2
(`1a388ae`, byte-identical to the GitHub release tarball). Linux x64, Node 22.23.5.
Reproduce: `npm run benchmark:release -- --baseline v1.4.2` (evidence lands in
`output/release-readiness-<date>-<id>/`, which is git-ignored). Method:
[BENCHMARKING.md → Release readiness](BENCHMARKING.md#release-readiness-per-journey).

## Verdicts

Candidate: **14 pass, 9 unverified, 0 fail** of 23 journeys. No journey is green on missing
coverage: every unverified one names the CI job, live account or skipped test behind it.

| Journey | Candidate | Why not pass |
| --- | --- | --- |
| J01 Install on a clean computer | unverified | macOS/Windows run only in `clean-machine-journey.yml` / `installer-check.yml` |
| J02 First run to a correct filled form | pass | |
| J03 Reinstall keeps the work | unverified | macOS/Windows CI only |
| J04 Update, restart, roll back | pass | |
| J05 Restart and crash recovery | pass | |
| J06 AI provider setup and failures | unverified | real account sign-in (live) |
| J07 Resume import variants | unverified | scan/photo read by a real Claude account (live) |
| J08 Discovery | unverified | live employer boards (`benchmark-real-sites`, opt-in) |
| J09–J12 Evaluation, low-score override, tailoring, approval | pass | |
| J13 Apply in Plainhand's browser | unverified | Workday after sign-in on a live tenant |
| J14 Packaged extension | unverified | Chrome Web Store build with a real toolbar click |
| J15–J20, J22 | pass | |
| J21 Screens and visual UX | unverified | owned by the web lane (Neon) |
| J23 Self-hosted website | unverified | Postgres-backed tests skip without `PLAINHAND_TEST_DATABASE_URL`; CI cloud job |

Installed checks (real installer, launcher, server, Chromium in fake HOMEs; stand-in AI;
fixture employer pages): v1.4.2 and candidate both pass install, first-run journey,
reinstall, crash recovery, provider failures, out-of-order steps, low-score override and
real "Set up Claude". Only the candidate passes the offline update check. v1.4.2 → candidate
update and rollback pass. The baseline column shows suites as unverified because suites
run on the candidate source only.

Also run: full core lane 1654/1654 pass (`benchmark-suite --lane core`), QA layer 3
121/121, `test-all --contracts-only` 731 pass (7 pre-existing personal-data warnings).

## Defects found and fixed

1. Background start failure hid its reason (installed default): the launcher said only
   "did not start" plus a log path. Now it prints the server's one-line reason; the server
   prints that line before any stack trace.
2. Unreadable workspace file pointed at a backups folder that usually held no copy of it.
   Plainhand now keeps `data/plainhand/backups/workspace-last-start.json` at each clean
   start and names it, with full paths.
3. Offline `plainhand update` told a person to "set PLAINHAND_VERSION=main" (the unreleased
   development version), twice. The updater now resolves the newest release first (API,
   then the release-page redirect that has no rate limit) and stops offline with one
   sentence before touching anything.
4. Approving or opening a role with no packet said to "regenerate" it; now says to prepare one.
5. QA layer-3 persona still expected the low-score toast replaced in `5b8341a`, so
   `npm run qa:all` failed on the base; updated to the decision box.
6. Clean-machine journey on Linux hid all of `/usr/bin` (pdftotext lives there), which broke
   the stand-in `claude`; it now masks only Node.js/Poppler in system folders.

## Coverage gaps (not closed here)

- macOS and Windows install/reinstall/day-two: CI only, not run in this lane.
- Real AI accounts, live boards, live Workday tenants, the store-installed extension: live.
- A hard kill leaves the in-flight AI program running until it finishes (observed on both
  versions; harmless for work, may spend quota). Not fixed: needs pid tracking across starts.
- The packaged-extension test grants the five fixture hosts in the manifest instead of a
  toolbar click (automation cannot press it).
- Installed scenarios use the Claude stand-in only; ChatGPT, Gemini and direct API keys
  are covered in-process only.
- Self-hosted Postgres paths need `PLAINHAND_TEST_DATABASE_URL`.

## UI findings for the web lane (Neon)

- The low-score decision box copy ("Enter a specific reason before choosing this role.",
  "Save and choose role") is now asserted by `qa/layer3-e2e-personas.mjs`; change both
  together.
- New user-facing sentences from this lane that the UI may surface: the no-packet message
  (assistant/API paths), the offline update sentence (in-app Update & Restart), and the
  damaged-workspace start-up message (terminal only). Worth a visual check in
  `local-update-ui`.
- No visual defects were found by the installed first-run journey on either version.
