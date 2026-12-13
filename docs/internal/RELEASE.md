# Releasing Plainhand

Internal procedure. The candidate-facing side is [docs/UPDATING.md](../UPDATING.md).
A release is one commit, tagged, whose notes are the release page, and whose
gates passed on that commit.

## 1. Review the candidate and decide the version

**Release review and publication** runs every Tuesday at 06:41 UTC and on
manual dispatch. Both modes only produce test builds and reports. Open
the GitHub Actions summary or the `release-decision` artifact. The
`release-plan` artifact includes proposed files, the commit list and changed
paths. Desktop and Android test artifacts, browser previews and Chrome store
review files are separate. Keep unsigned test builds out of public downloads.

| Decision | What to do |
| --- | --- |
| BLOCKED | Fix the failed or missing checks. Never override a mismatched commit. |
| HOLD | No release was authorized. Review the notes, unresolved live checks and applicable human trials. If the app has no changes, do nothing. |
| GO | The owner pushed a stable tag and automated checks passed for that commit. Wait for public download verification before sharing. |

Use a full checkout. Replace vX.Y.Z below with the latest published stable
release, even if other tags exist locally.

```sh
npm run release:prepare -- --baseline vX.Y.Z
npm run release:prepare -- --baseline vX.Y.Z --write
```

The first command previews changes. The second updates VERSION, root and
desktop npm versions and lockfiles, changelog and release notes in a clean
checkout. A breaking commit recommends major, a feat commit minor and other
changes patch. Override with `--bump minor`, `--bump patch` or `--bump major`.
Review the generated wording, support limits and rollback advice. Commit
the edits through normal review. Rerun the workflow on the merged commit.
Keep the browser manifest version independent.



- A release that changes the workspace state shape bumps `STATE_VERSION` in
  `plainhand/migrations.mjs` and adds a migration step. See §2.
- VERSION holds the released version (`1.1.2 # x-release-please-version`). Set it
  in the release commit together with `package.json`'s `version` if it was
  bumped.
- `docs/releases/vX.Y.Z.md` is the release page; the GitHub workflow refuses to
  publish without it. It must have an **Upgrading** section that names the
  command or installer line candidates use.
- CHANGELOG.md keeps the running "Unreleased:" sections; move them under the
  release heading in the release commit.

## 2. If the workspace state changed

Every change to `data/plainhand/workspace.json`'s shape ships with a migration,
in the same commit:

1. Add `{ from: N, to: N + 1, name, up, down }` to `MIGRATIONS` in
   `plainhand/migrations.mjs`; bump `STATE_VERSION` to `N + 1`.
2. `up` is idempotent, adds only what is missing, and never rewrites what the
   candidate wrote. `down` restores what the step changed; the exact pre-migration
   file is also always available from the backup directory.
3. Add `{ release: 'X.Y.Z', state: N + 1 }` to `STATE_VERSION_BY_RELEASE`, so
   `plainhand rollback --version vX.Y.Z` knows which state that release reads.
4. Extend `tests/test-u15-update.mjs` with the real previous shape: records
   keep their values, approvals behave as designed, and `rollbackWorkspace`
   restores the exact bytes.
5. Run the proof against the real tags:
   `node scripts/update-proof.mjs --from v<previous>`. It must reach zero
   failures. Keep `output/u15-update/proof.json` and paste the timings into the
   lane result and the release notes if the candidate steps changed.

## 3. Run the gates

```sh
npm run release:check -- --tag vX.Y.Z
```

It refuses on a dirty tree, when VERSION and the tag disagree, or when the
release notes are missing, then runs in order:

| Gate | Command | Proves |
| --- | --- | --- |
| Fast suite and migrations | `npm run test:plainhand` | Unit and integration tests, including the migration chain, backup, rollback, answer-bank backfill and the release-gate preflight |
| Browser UI | `npm run test:plainhand-ui` | The real UI in Chromium, including the settings and reviewer surfaces |
| Controlled evaluation | `npm run benchmark:eval` | The fixture-agent evaluation and workflow contract, no model spend |
| Simulation | `npm run benchmark:simulation` | The offline workflow simulation benchmark |

A partial run is not a release. If a gate fails, fix it and run the whole check
again. `--dry-run` runs only the preflight (used by tests).

### Which features can ship?

Use the [verification matrix](../VERIFICATION-MATRIX.md) for historical evidence.
A new release needs results for its own commit. Read `REVIEW.md` in the
release-readiness artifact and the separate workflow results. A passing
automated gate can still have unverified live integrations.

| Scope | Decision | Evidence needed |
| --- | --- | --- |
| Local install, first visit, profile, fit, packet, approvals, application review, tracking, recovery, update and rollback | Block the app release on automated failure or missing required evidence | J01–J22 automated checks, three browser engines, clean installs on Linux, macOS and Windows, and the full core and offline QA jobs |
| Assistant, saved answers, privacy, inbox, interviews, follow-ups, campaigns and insights | Same app release gate | J24–J27 cover recovery, tool permissions, corrections, sensitive fields, isolation and notification delivery with fictional data |
| Self-hosting and mobile web | Block on broken automated flows, including database restore | J23 and J28 automated checks, hosted first visit, cloud tests, Docker render and the backup job using disposable Postgres and local simulated storage |
| AI provider or scan quality changes | Withhold reliability claims pending live review | Repeat the changed workflow with fictional users and an authorized account within its included usage. Keep every failure, inspect facts and generated files, and record recovery. See J06 and J07. |
| Employer websites | Withhold support claims for unverified sites or steps | Review the read-only canaries for J08 and J13. A challenge or rate limit leaves the step unverified. Check a signed-in Workday tenant separately. Never submit. |
| Store extension | Check the pinned public extension and candidate against the app. Keep their versions independent. See [preview builds](../store/browser-previews.md) and [store releases](../store/chrome-web-store.md) | J14, published version, manual install, toolbar permission, pairing, fill and disconnect on a practice form. Keep the built-in browser fallback while Google reviews an update. |
| Remote access and physical phones | Withhold off-network or device claims until demonstrated | J28 on physical iOS and Android. Switch networks, reconnect to a private test workspace, verify corrections persist and sign out. |
| Signed desktop or Android downloads | Separate publication decision for each asset | Build and test the tagged package, verify signatures and checksums, and exercise installation and upgrade on the target OS. Native iOS remains deferred. |
| Public landing page | Separate deployment gate | The Pages workflow loads the staged site at its repository path at phone and desktop widths, checks local resources and opens the install section. |

Stop publication for any known loss of work, exposure of private information,
unapproved submission, incorrect approval or reproducible blocker on the core
path. A passing test cannot clear an unresolved incident. For usability changes,
observe a first-time tester without coaching as described in the matrix.
Record the commit, environment, expected outcome, actual outcome and supporting
artifact. Keep personal data and credentials out of reports.

The automated workflow enforces the machine checks. Live and human decisions
are maintainer reviews before tagging. If a secondary integration lacks evidence,
state its limit and the working fallback in the release notes.

### Review the evidence for each feature

Read the 28 journey rows and `features.json` in the release decision artifact.
The [Apple testing guide](APPLE-QA.md) covers free infrastructure and physical
device checks. The report matches the benchmark to the candidate commit and
each registered requirement. It combines separate CI jobs with the benchmark.
Missing automated evidence blocks publication. VERIFIED describes only
the stated scope. LIMITED withholds the live support claim. Keep the fallback
and the limitation in release notes until the corresponding external trial
has been reviewed. Live trials are separate evidence and do not automatically
change the automated result. For example, iOS Simulator Safari can pass while
physical mobile return remains LIMITED.

## 4. Tag and publish

```sh
git tag -a vX.Y.Z -m "Plainhand vX.Y.Z"
git push origin vX.Y.Z
```

Only the repository owner pushes an approved stable tag on a commit in main.
The tag triggers `.github/workflows/github-release.yml`. It verifies the release
metadata, runs the reusable product test workflow, runs the full automated
readiness benchmark against the previous
release and checks clean installs on Linux, macOS and Windows. After those jobs
pass it publishes the release and repeats the clean-machine checks with the
unpinned public installers. Verify that the public jobs report the expected
version before sharing. The optional Chrome download comparison reports
store lag independently in the run summary.
The release also includes an SPDX software inventory. Use repository
variables `PUBLISH_DESKTOP=true` and `PUBLISH_ANDROID=true` to opt into
attaching those assets after the public installer checks pass. Otherwise
use the individual asset workflows. Configure Android signing secrets first
(`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
`ANDROID_KEY_PASSWORD`). Windows requires [SignPath approval](DESKTOP.md).
Existing asset names are never overwritten. A failure after publishing
does not unpublish a release. Check the distribution summary and pause
sharing until resolved.

For a hotfix, prepare a patch and run the same gates immediately by manual
dispatch. The owner approves by tagging. Never wait for the weekly schedule
to address a data-loss, privacy or incorrect-fill incident.


## 5. How candidates receive it

| Install kind | How it updates | What it keeps |
| --- | --- | --- |
| Installer (`~/.plainhand/app` + `~/.plainhand/workspace`) | `plainhand update` (runs the installer without starting, then migrates) | The workspace folder, untouched |
| Git checkout | `plainhand update` / `npm run update` (fetch tag, checkout, `npm ci` when the lockfile changed, migrate) | The gitignored user files in place |
| Copies older than 1.2.0 | Re-run the installer line, or `git fetch --tags && git checkout vX.Y.Z && npm ci` | The workspace, untouched |

In every case migrations run automatically when the new version starts, and the
previous state is in `data/plainhand/backups/`.

## 6. After the release

- Verify on a populated install that the published tag updates cleanly and
  rolls back: `node scripts/update-proof.mjs --from v<previous> --to vX.Y.Z`.
- If a release is wrong, do not move the tag. Roll the candidate back with
  `plainhand rollback --version v<previous>` and ship a fix release.

## Ownership

- Release gates, tag, release page and release notes: maintainer with release
  authority.
- Migration design and inspection: implementation lane, reviewed by the root
  reviewer before merge; the author never accepts its own row.
