# Release readiness: combined candidate results (2026-12-12)

Combined candidate `76bd0b8` (backend lane + web lane), then this branch's fixes on top of it.
Compared with public v1.4.2 (`1a388ae`). Linux x64 (CachyOS, kernel 7.3), Node 22.23.5.
Method: [BENCHMARKING.md → Release readiness](BENCHMARKING.md#release-readiness-per-journey).
Reproduce: `npm run benchmark:release -- --baseline v1.4.2`.

## How this was measured

1. **Full run** on `94022d9`: `npm run benchmark:release -- --baseline v1.4.2`, from 05:40
   to 06:02 UTC. `76bd0b8` changes only tests and docs on top of it (all 11 local views at both
   widths). The run tested 81 suites and benchmarks, and the installed checks for both
   versions. The evidence is in the parent checkout under `output/combined-readiness/`, which
   git ignores.
2. **This branch** fixes two product defects and two benchmark gaps, found by checking
   that the benchmark really proves the goal (see below). The affected checks were rerun
   on their own, not as a second full run:
   - `--only installed --journeys J02,J05,J16`: `installed:journey` and the new
     `installed:firstVisit` pass. After a fixture-URL fix in the new scenario step, J05
     was rerun alone and `installed:crashRecovery` (now with a queue) passes 8/8.
   - `npm run test:plainhand` 1184/1184, `npm run test:plainhand-ui` pass,
     `qa/layer3-e2e-personas.mjs` 121/121, `test-all --contracts-only` 734 pass (the same
     7 personal-data warnings as before), plus the UI suites that touch these screens
     (`test-web-ui-full-coverage` 12/12, `test-profile-ux-ui`, `test-plainhand-brain-ui`,
     `test-onboarding`, `test-fast-track` 6/6, `test-novice-resume-import` 24/24,
     `test-novice-audit-ux-regressions`, `test-novice-failure-ui`) and
     `test-release-readiness` 8/8.
3. **Hosted (J23)**: the parent separately ran all 76 Postgres-backed hosted tests against a
   disposable PostgreSQL, and all 76 passed. This document reports that run; it was not repeated
   here. The benchmark itself skips them without `PLAINHAND_TEST_DATABASE_URL`, so J23 stays
   unverified until the CI `cloud` job also passes, because that job adds the `@vercel/nft`
   trace and the Docker render smoke.

## Verdicts

Candidate (full run, with the reruns above for the changed checks): **15 pass, 8 unverified,
0 fail** of 23. v1.4.2: 0 pass, 22 unverified, 1 fail (suites run on the candidate source only,
so the baseline column judges only installed checks).

| Journey | Candidate | Evidence, or why not pass |
| --- | --- | --- |
| J01 Install on a clean computer | unverified | Linux installer passes (own Node.js, PATH line, shortcut, `--check`). macOS/Windows: CI only |
| J02 First run to a correct filled form | pass | Both installed paths fill the fixture Greenhouse form, unsent: Profile-first (7 steps) and first visit (8 steps, after this branch's fixes) |
| J03 Reinstall keeps the work | unverified | Linux passes; macOS/Windows CI only |
| J04 Update, restart, roll back | pass | v1.4.2 → candidate → rollback kept profile, job and AI connection; offline update is plain |
| J05 Restart and crash recovery | pass | kill -9 with one task running and one queued: both marked stopped, each retry finishes |
| J06 AI provider setup and failures | unverified | Real account sign-in (live). Installed failures 10/10 and real "Set up Claude" pass |
| J07 Resume import variants | unverified | A scan or photo read by a real Claude account (live) |
| J08 Discovery | unverified | Live employer boards (opt-in `benchmark-real-sites`) |
| J09–J12 Evaluation, low-score override, tailoring, approval | pass | |
| J13 Apply in Plainhand's browser | unverified | Workday after sign-in on a live tenant |
| J14 Packaged extension | unverified | Store-installed build with a real toolbar click |
| J15–J22 | pass | J21 (screens) runs the web lane's desktop and phone suites |
| J23 Self-hosted website | unverified | CI `cloud` job; the 76/76 Postgres result above comes from the parent, not this benchmark |

The only baseline failure is v1.4.2's offline `plainhand update` advising
`PLAINHAND_VERSION=main` twice, which the candidate fixes.

## Is the benchmark proving the goal?

Goal: an unassisted novice can install, reach a correct unsent form, recover and come back.
Four places were checked for false passes:

- **First visit compared with the normal journey: this was a false pass, now fixed.** In the full run,
  `installed:journey` goes straight to `/#connections` and the Profile page, and
  `test-fast-track` stops at "Complete profile". So nothing followed what a new person is
  actually offered first ("Try one job now") through to a form. The new installed
  `first-visit` phase does that, and on `76bd0b8` it got stuck twice (defects 1 and 2 below).
  The full run's J02 **pass was therefore not a real pass for that path**.
- **Installer: real, with stated stand-ins.** It runs the unchanged `install.sh` and downloads
  Node.js and npm for real, but `curl` is shimmed only for the GitHub tarball and
  latest-release URLs. The version is pinned (`main` or the tag), so the unpinned README
  line's online latest-release lookup is not exercised here (only offline).
- **Crash during a queue: the gap is closed.** Before this branch, the installed scenario
  killed one running evaluation only, and queued work was covered only in-process and by a
  graceful stop. It now queues a second role behind the hung one, kills Plainhand, and
  checks that the queued task is marked stopped (not run by itself, no score invented) and
  can be retried.
- **Extension: real, with stated stand-ins.** It uses the real store zip, a real Chromium
  and real pairing. Three things are stand-ins. The fixture hosts are added to
  `host_permissions` because a toolbar click cannot be automated. The popup opens as a
  tab. Pairing types the server address under "advanced" because the test server uses a
  random port. J14 stays unverified on the live store check, which is correct.

## Defects found and fixed on this branch

1. **"Complete profile" landed on the wrong step.** After the fast track, preparing needs
   target roles and location. The role panel says to add them, but Profile marked step 1
   ("Your basics and resume", the step that holds those fields) as **Done** with name and
   resume alone, and opened step 3. Step 1 now counts as done only when roles and location
   are also saved, except on the self-hosted site, which never asks for them. Steps 2–3
   still open with name and resume alone (`profile-progress.mjs`, `profile.mjs`).
2. **Prepare failed after doing exactly what the screen asked.** Adding roles and location
   changes the profile, so the earlier fit check is out of date and Prepare refused it
   ("Your profile changed. Evaluate this job again first."). The panel offered only
   "Try again", which repeats the same refusal, with no button to evaluate again.
   `/api/state` now marks such roles `fitStale`, and the panel replaces Prepare with
   "Check the fit again" and an "Evaluate again" button. The profile notice also says to
   check the fit again. Regression test: `tests/test-fit-stale.mjs`.
3. **Benchmark: the first-visit path was not judged.** Added `installed:firstVisit` to J02
   (`tests/clean-machine-journey.mjs first-visit`, on its own fresh install).
4. **Benchmark: crash recovery ignored queued work.** `installed:crashRecovery` now has a
   queued task.
5. **Benchmark: two journeys could not run at once.** The application browser's debugging
   port was fixed at 9333; `JOURNEY_CDP_PORT` now moves it.

Fixed earlier by the backend lane (`872375e` and before): the background-start reason is now
shown, a workspace backup is kept and named, offline `plainhand update` gives one plain
sentence, the wording is "prepare" instead of "regenerate", the QA persona expects the
low-score decision box, and the Linux clean-machine journey masks only Node.js and Poppler.

## Residual problems and limits

- A hard kill leaves the in-flight AI program running until it finishes. This was seen on both
  versions (1 orphan per crash run). It is harmless to the work but may use quota; fixing it needs pid
  tracking across starts.
- After a crash, each stopped task in a queue needs its own "Try again". There is no "retry
  all".
- The first-visit path costs one extra AI evaluation after the profile is completed. This is
  by design, because the fit depends on the profile, but a person may not expect it.
- The first-visit phase runs on Linux only. The macOS/Windows CI workflow still runs only
  the Profile-first journey and the reinstall.
- macOS and Windows install, reinstall and day two were not run here; they run only in
  `clean-machine-journey.yml` and `installer-check.yml`.
- Real AI accounts, live boards, live Workday tenants and the store-installed extension
  need live checks. Installed scenarios use the Claude stand-in only; ChatGPT, Gemini and
  direct API keys are covered in-process only.
- `VERSION` still says 1.4.2 in the candidate. A release needs the version bump, or people on
  1.4.2 are told they are up to date.
- The final SHA was not measured by one uninterrupted full run. Its verdicts come from the full run on
  `94022d9` plus the targeted reruns and suites listed above.
