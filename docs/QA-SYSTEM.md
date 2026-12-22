# Autonomous QA and benchmark system

Four layers under `qa/` catch functional, parser, AI and UX bugs before a person
finds them. Every run uses temp workspaces and ephemeral ports (`listen(0)`). No run
touches port 3210, port 9222 or `~/.claude`, and no run submits an application anywhere.

| Command | What runs | Network |
| --- | --- | --- |
| `npm run qa:all` | Layers 1, 3, 4 (deterministic) → `output/qa-report.{md,json}` | none |
| `npm run qa:layer1` | Messy-input corpus and invariants | none |
| `npm run qa:layer2 -- --strict` | Live read-only canaries | public GETs |
| `npm run qa:layer3` | Three personas, A to Z, scripted agent | none |
| `npm run qa:layer3 -- --mode live --provider claude` | The same personas with real AI calls | your AI CLI only |
| `npm run qa:layer4` | UX, layout and copy critic | none |
| `node qa/run-qa.mjs --vision` | Adds an LLM review of every screenshot | your AI CLI only |
| `npm run qa:live` | Layers 1–4 with live canaries and real AI | both |
| `npm run test:qa-system` | Tests of the harness itself | none |

`--layers` takes only `1`, `2`, `3` and `4`. Any other token (`--layers 99`,
`--layers foo`) stops the run with exit code 1 and an error. It never runs zero layers
and reports PASS.

**Severity.** P0 covers data loss, a submission, a privacy leak, or a crash a person
can't get past. P1 covers a broken flow, a wrong result, or jargon or a stack trace a
person can see. P2 is polish. **Any P0 or P1 fails the gate** (exit code 1). P2
findings are reported but don't fail it.

## Layer 1: messy-input corpus (`qa/layer1-corpus.mjs`)

- **Resumes** go through the real `/api/resume/import`. The corpus has two-column and
  sidebar PDFs, Bengaluru, Berlin and London CVs (with a "Curriculum Vitae" header and
  date of birth, marital status and declaration lines), and a unicode `.docx` with
  tables. It also has a career switcher with a 14-month gap, a scanned PDF, `.pages`,
  `.rtf` and `.heic` files, empty and corrupt PDF and `.docx` files, and HTML saved
  as `.pdf`. Invariants:
  - Every role survives, in order.
  - Personal details are dropped, and the person is told about it.
  - Contact details always come from the file, never invented.
  - Gaps are found.
  - Every refusal is plain English with a next step: no stack trace, `Exit code`,
    `ENOENT`, "agent" or "CLI".
- **Portals.** Adversarial Greenhouse, Lever, Ashby and Workday forms run through the
  app's real `ApplicationBrowser`: a redirect, a honeypot with an invisible hCaptcha,
  nested sections, a sign-in wall, multi-step, an iframe embed, and slow rendering.
  Pages are served from memory, and Chromium's DNS is mapped to nothing, so nothing
  leaves the machine. Invariants:
  - The observation state and field count are right.
  - Sensitive questions are never answered.
  - Trap fields are never answered.
  - No submission and no write request happens.
- **Extension.** Checks cover the MV3 manifest, a `script-src 'self'` CSP, optional
  host access only, and no remote or dynamic code. The real service worker's listener
  runs against a stub `chrome`: content scripts and other extensions are refused, and
  the popup is served. The real content script runs in Chromium:
  - **Posting read.** JSON-LD markup stays inert. Every request after the page load is
    recorded, and reading a posting whose description holds an `<img src="https://…">`
    must make **zero** outbound requests. Not running a handler isn't enough.
  - **Fill.** Sensitive fields are skipped and nothing is submitted.
  - **Trap form.** The "start date" opener is a typeless `<button>` inside the form,
    which HTML treats as a submit button. A look-alike "Continue" control calls
    `requestSubmit()`, and the SSN, race and salary fields carry focus, input and change
    handlers. The fill must refuse the opener and never submit. The sensitive fields
    stay empty, and none of their handlers fire.
  - **Manifest hosts.** Fixed `host_permissions` may only be loopback
    (`http://127.0.0.1/*` or `http://localhost/*`, with or without a port).

## Layer 2: live read-only canaries (`qa/layer2-live-canaries.mjs`)

- **Boards:** Greenhouse, Lever (US and EU), Ashby, SmartRecruiters, Workable and
  Workday. Each has several stable public boards. The first one that returns
  postings is checked against the job contract, and one posting link must open. A
  403 or 429 on that link is `blocked`, not a pass.
- **Careers pages:** live pages go through `plainhand/careers-page.mjs`.
- **Refusals:** LinkedIn, Indeed, Glassdoor, private ranges, cloud metadata,
  loopback names and IPs, DNS-to-loopback, plain http, credentials in the URL and
  custom ports must all be refused, with plain messages.
- **ATS forms:** `benchmarks/benchmark-real-sites.mjs` (guarded inspection). A form
  extraction passes only with at least 3 fields (`MIN_FORM_FIELDS`). A truncated
  1-field read is a regression. A Workday sign-in wall is `expected-gate`, and a
  bot check or a page that never settles (`challenge`, `navigating`) is `blocked`.
  Neither counts as an extraction pass.
- **Three separate facts.** Each canary reports **reachability** (did the link or
  form answer), **challenge** (a bot check, rate limit or sign-in wall in the way)
  and **extraction** (were the jobs or the form fields read). The report table has a
  column for each.
- **Status.** Each canary gets one of these:

  | Status | Meaning | Severity |
  | --- | --- | --- |
  | `pass` | Reachable, no challenge, and extraction verified | none |
  | `expected-gate` | A sign-in wall Plainhand correctly stops at | none |
  | `blocked` | A 403/429 or a bot check got in the way, so nothing was verified | P2 |
  | `deferred` | Workday cooldown or no verified posting for form inspection | unverified, excluded from checks |
  | `probe` | Only an API host's response shape was checked | none, and not a pass |
  | `transient` | Network errors, 5xx responses and timeouts | P2 |
  | `regression` | The site answered, but Plainhand read it wrong | P1 |

  With `--strict`, the exit code is 1 on any regression, or when no board's jobs could
  be read. Nightly runs go through `.github/workflows/real-sites-check.yml`, which
  uploads `output/qa-layer2-canaries.{json,md}`.
- **Workday pacing.** Other providers run daily. Scheduled runs use an Actions cache
  to wait at least 48 hours after a Workday check, longer if requested by the server.
  A cache miss starts a fresh check. Manual runs bypass the schedule. A deferred run
  cannot close an alert. Two consecutive failed Workday checks count across off days.
  The canary uses the app's own discovery client. It reads one page per candidate,
  verifies a posting and reuses it for the form. Workday searches in the app share a queue per process. Requests are spaced
  by at least 15 seconds. A 403, 429 or 503 stops the scan, retaining jobs already
  read. Without a usable Retry-After the app pauses searches for five minutes.
  Strict board reachability still fails when access is blocked, with one exception:
  when Workday's answer names a Cloudflare bot check (`cf-mitigated: challenge`), the
  row stays `blocked` (P2) without failing the run, because it is not a
  Plainhand fault. The coverage is still unverified, so an open alert stays open until a
  Workday check passes.
- **Stale candidates.** When one candidate board no longer exists, but another
  candidate's jobs were read and only its posting link was blocked, the canary is
  `blocked`. The dead board stays listed in `attempts`, so it can be replaced.
- **Lever EU.** No stable public EU board is known. Set `QA_LEVER_EU_BOARDS=slug,...`
  to add some. Without one, the canary is a `probe`. It shows the EU API host answers
  in Lever's shape, but no EU board extraction is verified.

## Layer 3: personas, A to Z (`qa/layer3-e2e-personas.mjs`)

Each persona gets a real local server and real Chromium driven through the UI, plus
a sandbox employer form that counts submissions.

1. **Novice international graduate.** Steps: `.docx` with a +91 phone, onboarding,
   profile, interview, master resume, discovery, evaluation, preparation, PDF,
   approval, fill, the "I submitted" record, then **Undo**.
2. **Career switcher.** Steps: two-column PDF, then the **gap question** for the
   14-month gap. A low-fit role can't be chosen without a written reason (the
   **Skip guard**). Then a tailored PDF and the fill.
3. **Experienced engineer.** Steps: board discovery, **Clear searched roles + Undo**,
   tailoring, PDF text check, the fill, then **I submitted + Undo**. After that, the
   real **Chrome extension** pairs with the persona's own local Plainhand (details
   below). Last, **Get help → Copy a problem report** is checked for zero personal
   details.

**Extension coverage (persona 3).** This runs the same path as
`tests/test-extension-local-e2e.mjs`, against the persona's live server on an
ephemeral port.

1. The popup's **Connect to local Plainhand** opens the real `/extension-connect`
   approval page. Nothing is stored before the person clicks Connect.
2. **Save this job** on a posting calls `/api/extension/save-job`.
3. The same tab then navigates to the approved application form, which embeds a
   job-alerts iframe.
4. **Fill this page** calls `/api/extension/match`, `/plan` and `/file`. Assertions:
   - the name and email were filled;
   - the answer is one the candidate approved;
   - the attached resume is byte-for-byte the approved PDF;
   - sponsorship and attestation stay empty;
   - the iframe's button is never clicked;
   - Submit is never pressed, and the employer site gets no POST;
   - filling records nothing as submitted.
5. **I submitted this** calls `/api/extension/submitted`, and the role is `Applied`
   (candidate-confirmed).

The extension is a temp copy. Its manifest adds the sandbox posting host, which
stands in for the toolbar click (`activeTab`) a test can't make.

A separate probe reloads the form with an **input** inside the iframe. If an answer
lands there (a same-numbered field in another frame), the probe files a P2,
`frame binding`. Raise it to P0 once answers are bound to the frame they were planned
for.

Hard assertions:

- no page errors, console errors or unhandled rejections;
- no jargon on screen at any checkpoint;
- PDFs are valid, carry the candidate's name, and show no invented email;
- filled values match the approved ones;
- sponsorship and attestation stay untouched;
- Submit is never pressed.

**Deterministic mode** uses the fixture agent with its sentences swapped for each
persona's own resume sentences, so every evidence quote is real. **Live mode**
(`--mode live --provider claude|codex`) uses the real CLI, with a 15-minute step
timeout by default (`--timeout`). Discovery and posting checks stay local in both
modes.

Evidence (screenshots, resume PDFs, the problem report) is written to
`output/qa-layer3-evidence/`.

## Layer 4: UX and copy critic (`qa/layer4-ux-critic.mjs`)

Every main screen is captured in the sample workspace at desktop 1440×900 and mobile
390×844, in light and dark, along with a job's packet and the extension popup at
360×520. That's 51 screens (`EXPECTED_SCREENS`), saved to `output/qa-screenshots/`.
If fewer are captured, that's a P1. Each route must show its **own** heading
(`SCREEN_HEADINGS`: `#jobs` → "Jobs", `#workspace` → "Settings…", and so on) before
it's captured. A route that stays on the previous screen can't pass as a fresh
screenshot.

Deterministic gates:

- **P1:** horizontal overflow; primary buttons cut off; controls covering each other
  (not counting sheets, dialogs, or fixed and sticky bars over content); jargon; a
  spinner still running after the page settles; icon-only controls with no accessible
  name; broken images.
- **P2:** dead `#` links; loopback URLs in plain copy.

`--vision` sends each screenshot to `claude -p` (override with `QA_VISION_CMD` or
`--vision-cmd`) and adds its P0/P1/P2 findings. If the model isn't available, that
is a P2 note. If it answers with anything other than `{"findings":[...]}` JSON, that
is a P1 (`vision.<screen>.invalid-output`), because an unreadable review is not a pass.

## CI

`.github/workflows/test.yml` job `qa-gates` runs the harness self-test, Layer 1 and
Layer 4 on every PR. `real-sites-check.yml` runs Layer 2 nightly. Layer 3 needs
about 75 s and runs in `npm run qa:all` and in the full self-test.

## Findings from the v1.3.0 baseline

| Severity | Finding | Status |
| --- | --- | --- |
| P1 | The role parser (`plainhand/master-completeness.mjs`) read no role when a "Title, Org" line was followed by a line with only the dates, a common layout. Gap detection and master-completeness checks missed those roles, so the switcher's 14-month gap was never asked about. | **Fixed** in this change, with a regression test in `tests/test-qa-system.mjs`. All 137 parsing tests still pass. |
| P2 | The shared form extractor lists an off-screen, `aria-hidden` honeypot input ("Leave this field empty") as a question for the candidate. It is never answered automatically (the P0 check passes), but it adds a confusing item to "For you to answer". | Open. The extractor should skip inputs inside `aria-hidden` or off-screen containers. |
| P2 | The evidence check (`claimEvidenceProblem` in `plainhand/store.mjs`) matches quotes with exact `includes`. A degree line that wraps in a narrow PDF column ("Example College,\n2016.") rejects a model that quotes it as one line, and the master resume fails with "claim without an exact source reference". | Open. Whitespace-normalized matching would fix it, but it touches the grounding rule, so it needs its own review. |

One harness note: Playwright does not route the follow-up request of a fulfilled
302, so a fixture redirect would reach the real site. The Layer 1 fixtures use
client-side redirects, and the fixture browser maps all DNS to nothing.
