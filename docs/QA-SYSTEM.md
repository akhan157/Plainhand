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
  the popup is served. The real content script runs in Chromium: JSON-LD markup stays
  inert, sensitive fields are skipped, and nothing is submitted.

## Layer 2: live read-only canaries (`qa/layer2-live-canaries.mjs`)

- **Boards:** Greenhouse, Lever (US and EU), Ashby, SmartRecruiters, Workable and
  Workday. Each has several stable public boards. The first one that returns
  postings is checked against the job contract, and one posting link must open.
- **Careers pages:** live pages go through `plainhand/careers-page.mjs`.
- **Refusals:** LinkedIn, Indeed, Glassdoor, private ranges, cloud metadata,
  loopback names and IPs, DNS-to-loopback, plain http, credentials in the URL and
  custom ports must all be refused, with plain messages.
- **ATS forms:** `benchmarks/benchmark-real-sites.mjs` (guarded inspection). Reaching
  the Workday sign-in wall counts as a pass.
- **Classification.** Each canary is `pass`, `transient` or `regression`. Network
  errors, 429s, 5xx responses and timeouts are transient (P2). A site that answers but
  is read wrong is a regression (P1). With `--strict`, the exit code is 1 on any
  regression, or when no board could be verified. Nightly runs go through
  `.github/workflows/real-sites-check.yml`, which uploads
  `output/qa-layer2-canaries.{json,md}`.
- **Lever EU.** No stable public EU board is known. Set `QA_LEVER_EU_BOARDS=slug,...`
  to add some. Without one, the canary only checks that the EU API host answers in
  Lever's shape.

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
   tailoring, PDF text check, then the fill. The **extension popup** is loaded in
   Chromium, and the **content script** fills the same form from the approved answers.
   Last, **Get help → Copy a problem report** is checked for zero personal details.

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
modes. The extension's local pairing is not part of v1.3.0, so the plan comes from
the server's approved packet. When pairing ships, `extensionFlow` should call the
plan API instead.

Evidence (screenshots, resume PDFs, the problem report) is written to
`output/qa-layer3-evidence/`.

## Layer 4: UX and copy critic (`qa/layer4-ux-critic.mjs`)

Every main screen is captured in the sample workspace at desktop 1440×900 and mobile
390×844, in light and dark, along with a job's packet and the extension popup at
360×520. That's 51 screens, saved to `output/qa-screenshots/`.

Deterministic gates:

- **P1:** horizontal overflow; primary buttons cut off; controls covering each other
  (not counting sheets, dialogs, or fixed and sticky bars over content); jargon; a
  spinner still running after the page settles; icon-only controls with no accessible
  name; broken images.
- **P2:** dead `#` links; loopback URLs in plain copy.

`--vision` sends each screenshot to `claude -p` (override with `QA_VISION_CMD` or
`--vision-cmd`) and adds its P0/P1/P2 findings. If the model isn't available, that
is a P2 note, not a failure.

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
