# Release readiness: combined candidate results (2026-12-12)

Candidate: the combined version `96ad26c` (UI changes plus the benchmark and `fitStale` fix),
then this branch's test and harness repairs on top of it. Compared with public v1.4.2
(`1a388ae`). Linux x64 (CachyOS, kernel 7.3), Node 22.23.5.
Method: [BENCHMARKING.md → Release readiness](BENCHMARKING.md#release-readiness-per-journey).
Reproduce: `npm run benchmark:release -- --baseline v1.4.2`.

## How this was measured

1. **Full run on `96ad26c` exactly** (a clean detached checkout, nothing uncommitted):
   `npm run benchmark:release -- --baseline v1.4.2`, 06:15 to 06:38 UTC. It ran 83 journey
   suites and benchmarks on the candidate source, and the installed checks on both versions.
   Result: **14 pass, 8 unverified, 1 fail**. The one failure was J02's new
   `installed:firstVisit`; the cause is below and was in the harness, not the product.
   - Suites: 81 pass (76 test files, 5 benchmarks). 2 unverified: `test-cloud-app` and
     `test-cloud-workspace-transfer` skip their Postgres tests without
     `PLAINHAND_TEST_DATABASE_URL`.
   - Installed, candidate: install, journey (7 steps), reinstall, crash recovery (8 checks,
     queued task included), provider failures 10/10, out of order 8/8, low-score override
     6/6, provider setup 3/3, offline update 2/2, update and rollback from v1.4.2 all pass.
2. **Repairs on this branch, then a rerun of the affected journeys** on the working tree
   (`node benchmarks/release-readiness.mjs --journeys J02,J21`, suites and installed):
   **J02 pass, J21 pass**. `installed:firstVisit` 8 steps, `installed:journey` 7 steps,
   `test-fast-track` 6/6, `test-fit-stale`, the new `test-profile-return-pending-understanding`,
   `test-novice-failure-ui`, `test-web-ui-full-coverage` 12/12, `test-plainhand-brain-ui`,
   `test-profile-ux-ui` and `test-novice-audit-ux-regressions` all pass. Also
   `test-release-readiness` 8/8 and `npm run test:plainhand-ui`.

Evidence (git ignores `output/`), in the reviewing checkout:
`output/full-96ad26c/README.md` (with `output/full-96ad26c.log`) for the full run, and
`output/rerun-j02-j21/README.md` for the rerun. The first-visit form read back from the
application browser is in `output/rerun-j02-j21/installed/candidate/first-visit/first-visit-filled-form.json`.

Hosted (J23) was not run here. The benchmark skips the Postgres-backed tests without a
database, so J23 stays unverified until the CI `cloud` job passes (it also runs the
`@vercel/nft` trace and the Docker render smoke).

## Verdicts

Candidate (full run, with the J02/J21 rerun after the repairs): **15 pass, 8 unverified,
0 fail** of 23. v1.4.2: 0 pass, 21 unverified, 2 fail. The suites run on the candidate source
only, so the baseline column judges only installed checks.

| Journey | Candidate | Evidence, or why not pass |
| --- | --- | --- |
| J01 Install on a clean computer | unverified | Linux installer passes (own Node.js, PATH line, shortcut, `--check`). macOS/Windows: CI only |
| J02 First run to a correct filled form | pass | Both installed paths fill the fixture Greenhouse form and leave it unsent: Profile first (7 steps) and first visit (8 steps, after the harness repair) |
| J03 Reinstall keeps the work | unverified | Linux passes on both versions (app replaced, workspace unchanged, day-two start, same profile, job and AI). macOS/Windows: CI only |
| J04 Update, restart, roll back | pass | v1.4.2 → candidate → rollback kept profile, job and AI connection; offline update gives one plain sentence |
| J05 Restart and crash recovery | pass | kill -9 with one task running and one queued: both marked stopped, each retry finishes |
| J06 AI provider setup and failures | unverified | Real account sign-in (live). Installed failures 10/10 and real "Set up Claude" pass |
| J07 Resume import variants | unverified | A scan or photo read by a real Claude account (live) |
| J08 Discovery | unverified | Live employer boards (opt-in `benchmark-real-sites`) |
| J09–J12 Evaluation, low-score override, tailoring, approval | pass | |
| J13 Apply in Plainhand's browser | unverified | Workday after sign-in on a live tenant |
| J14 Packaged extension | unverified | Store-installed build with a real toolbar click |
| J15–J22 | pass | J21 (screens) runs the desktop and phone suites, including the unseeded novice journey |
| J23 Self-hosted website | unverified | Postgres tests skipped here; CI `cloud` job |

Baseline failures: v1.4.2's offline `plainhand update` advises `PLAINHAND_VERSION=main`
twice (the candidate fixes this), and v1.4.2's fast track does not load a PDF resume, so
its first visit gets stuck at step 2 ("Loaded my-resume.pdf" never appears).

## What the first-visit check now proves

Starting from the bare address and clicking only what the screen offers:

1. Home offers "Try one job now".
2. The fast-track dialog reads the name from a PDF resume; the job link and description are saved.
3. On Connections, Claude is checked and put in use. The toast reads
   "Claude works. Next: check your fit for Acme Robotics."
4. Connections offers "Check fit for Acme Robotics". It opens that role, which is evaluated and chosen.
5. The role asks for roles and location. "Complete profile" opens the Profile with step 1 open.
6. **"Return to Acme Robotics" reopens the chosen role.** The harness reads the selected job's
   company and title from the workspace file and checks that the panel heading and company
   match them. The panel then says the profile changed since the fit check, and
   "Evaluate again" is used.
7. The packet is prepared and approved.
8. **The fixture form is filled correctly and stays unsent.** The form is the chosen role's
   apply page (`/acme/jobs/1234/apply`), the attached resume is the tailored PDF for it
   (`cv-test-graduate-acme-robotics-…pdf`), first name, last name and email match, the
   phone came from the resume, the form's submission count is 0, and nothing was posted to
   the fixture portal.

## Repairs on this branch

1. **First-visit harness waited for an old toast (the full run's only failure).** With a
   saved role waiting, Connections now says "Claude works. Next: check your fit for
   <company>." and shows a "Check fit for <company>" button. The harness waited 60 s for
   "Claude works. Plainhand will use it.", which only appears when no role is waiting. The
   product was right. Steps 3–4 now wait for the actual toast and click the button the page
   offers, instead of going back to Home.
2. **"Return to" now has to reach the right job.** Before, the harness clicked any
   `Return to …` button and never checked which role opened. It now checks the company and
   title against the selected job. The novice UI suite checks the same thing.
3. **The filled form is checked more closely.** The first-visit phase now also checks the
   apply-page URL and the attached tailored PDF.
4. **The unseeded novice journey no longer seeds anything.** `test-novice-audit-ux-regressions`
   used to write a pending understanding into the workspace in the middle of the journey,
   then remove it again before "Return to". The main journey now uses only visible controls.
   The edge case moved to `tests/test-profile-return-pending-understanding.mjs`. That test
   uses two evaluated roles with the second chosen and a pending understanding. It checks
   that the pending review opens first when there is no role to return to, that "Complete profile" from the
   role opens step 1 instead, and that "Return to Acme Robotics" reopens that role (not the
   other one) and shows the new-fit-check notice. Without the step-1 priority in
   `profile.mjs` the test fails; with it, it passes. Saving the profile clears the old
   understanding by design (`store.saveProfile`), and the test checks that too.
5. **Registry.** `test-fit-stale` and the new test are now J02 checks (they were in
   `test:plainhand`/`test:plainhand-ui` but no journey judged them), and the `firstVisit`
   description matches the path that is actually tested.
6. `isStaleEvaluation` in the role panel reads `job?.fitStale` safely, like the rest of the expression.

Product fixes in `96ad26c` that these checks confirm: "Complete profile" opens step 1 when
roles and location are missing, and step 1 counts as done only when they are saved (except
on the self-hosted site). `/api/state` marks a fit check made before the profile changed
as `fitStale`, and the panel then offers "Evaluate again" instead of a Prepare button that
would be refused. The crash check also covers a queued task now.

## Residual problems and limits

- A hard kill leaves the in-flight AI program running until it finishes. This happens on both
  versions (one orphan per crash run). It does not harm the work but may use quota. Fixing
  it needs pid tracking across starts.
- After a crash, each stopped task in a queue needs its own "Try again". There is no "retry all".
- The first-visit path costs one extra AI evaluation after the profile is completed. This is
  by design, because the fit depends on the profile, but a person may not expect it.
- The first-visit phase runs on Linux only. The macOS/Windows CI workflow still runs only the
  Profile-first journey and the reinstall. macOS and Windows install, reinstall and day two
  were not run here.
- The installer is real (unchanged `install.sh`, real Node.js and npm downloads), but `curl` is
  shimmed for the GitHub tarball and latest-release URLs. The version is pinned, so the
  online latest-release lookup in the unpinned README line is not exercised here.
- The extension check uses the real store zip, Chromium and pairing, with these stand-ins:
  fixture hosts are added to `host_permissions`, the popup opens as a tab, and the server
  address is typed under "advanced".
- Real AI accounts, live boards, live Workday tenants and the store-installed extension need
  live checks. Installed scenarios use the Claude stand-in only.
- `VERSION` still says 1.4.2. A release needs the version bump, or people on 1.4.2 are told
  they are up to date.
- The final commit was not measured by one uninterrupted full run. Its verdicts come from
  the full run on `96ad26c` plus the J02/J21 rerun. The repairs change tests, the benchmark
  registry, docs and one null-safe expression in the role panel.
