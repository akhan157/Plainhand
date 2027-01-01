# Resume Tailoring Teardown & Plainhand Upgrade Plan

This report combines:
- **Phase 1:** Direct source-code inspection of top open-source tools (**Resume-Matcher** ~29.8k★, **ResumeForge** ~479★, **resume-lm** ~332★).
- **Phase 2:** Live authenticated walkthroughs of **Huntr**, **Jobscan**, and **Teal** using Plainhand's fictional candidate (**Riley Example**) and sample posting (**Northwind Freight — Operations Analyst**) from [fixtures.mjs](../tests/helpers/fixtures.mjs).
- **Phase 3:** A prioritized upgrade plan mapped to Plainhand's exact architecture and files.

---

## 1. Live Test Results: Huntr vs. Jobscan vs. Teal vs. Plainhand

| Dimension | Huntr (Live) | Jobscan (Live — Riley + Northwind) | Teal (Live — Riley + Northwind) | Plainhand Today |
| :--- | :--- | :--- | :--- | :--- |
| **Overall Match / Verdict** | 4D weighted score (`Poor 10` on mismatched U.S. Bank role) with explicit *"Re-evaluate if this job is a realistic target"* Go/No-Go warning. | **90% Match Rate** (`Searchability 85.7%`, `Hard Skills 60%`, `Soft Skills 100%`, `Recruiter Tips 85.7%`, `Formatting 100%`). | **57% Match Score** (`Hard Skills 3/5`: Routing, Python, Tableau; missing Dispatching, Licensing; `Soft Skills 1/2`). | Requirement-by-requirement score (`must` 3×, `preferred` 1×) with verbatim JD quotes. |
| **Hard Blocker Detection (CDL)** | Separates `Must Haves` under `Experience and Background` vs. `Technical and Domain Expertise`. | **Missed as blocker** — buried as 1 paywalled keyword row while showing 90% match. | **Missed as blocker** — reduced to `"Licensing"` and missed `SQL` entirely. | **Best-in-class:** [evaluate.mjs](../core/jobs/evaluate.mjs) flags mandatory CDL as a hard blocker and enforces `assertCanPursue`. |
| **Anti-Hallucination UX** | **Standout:** Uses `<angle brackets>` for missing facts (`<X> years`, `<LMS platform>`) and `[square brackets]` for unverified capabilities, forcing **`Customize And Apply`** instead of silent invention. | One-click Accept/Reject in Power Edit (paywalled behind 7-day trial); per-skill `Generate AI suggestions`. | Free tier gives manual toggles; AI Writer is credit-gated. | **Strongest deterministic verifier:** [claims.mjs](../core/evidence/claims.mjs) + [provenance.mjs](../core/evidence/provenance.mjs) block invented numbers, units, posting-only tools, and raised ownership tiers. |
| **Diff & Review UX** | Dedicated `Suggested Edits` view with red/green inline diff, multi-tag rationale (`Missing Info`, `Tailor Resume`, `Stay Relevant`, `Be Concise`, `ATS Optimize`), `Ignore` / `Customize And Apply`, batch `Apply N Selected`, and top `Review Summary`. | Compare View + real-time score recalculation (AI Optimize paywalled). | Checkbox toggle on **every field & every bullet**, plus live inline `<mark>` keyword highlighting inside bullets (`routing`, `Python`, `Tableau`). | [draft.mjs](../core/jobs/draft.mjs#L83-L92) overwrites `live.text` in-place; [copilot.mjs](../core/jobs/copilot.mjs) has 4 fixed one-line actions. |
| **ATS & Formatting Checks** | `Resume Score` (`Section Completion`, `Content Quality`, `Content Length`), locked templates, warns to rename `About` → `Professional Summary`. | Caught **`EXPERIENCE` heading** (wants `Work History`/`Professional Experience`), **`2018 – 2020` date missing month**, overqualification years, `≥5` measurable results, word count `<1000`, paragraph `<40` words, web presence, Greenhouse ATS tips (acronym + full phrase, full degree name, 1 URL). | Auto-normalized `2018 – 2020` → `01/2018 - 01/2020` on import; `Analyzer` tab counts resume issues. | [ats.mjs](../core/documents/ats.mjs) checks PDF text layer, contact details, garbled glyphs, reading order, and `covered`/`available`/`missing` keywords. |
| **Free Tier Reality** | First 3 AI Tailor suggestions unblurred; remainder scrambled behind paywall. | 5 scans/month; hides some missing hard skills; `AI Optimize` paywalled. | Unlimited resumes + Matching Mode toggles; hides extra keywords & caps AI credits. | Fully local, private, BYOK/subscription—zero artificial paywalls. |

---

## 2. Open-Source Codebase Patterns Audited (Phase 1)

### `srbhr/Resume-Matcher` (~29.8k★)
- **Content-keyed selective undo (`change_review.py`) + exact-text line addressing (`path_for_original`):** Reverts any subset of drafted diffs by content key (never brittle array indices) and re-diffs to verify exactness.
- **Attested keyword placement (`keyword_forcing.py`):** Missing JD keywords require explicit `"I have this"` user confirmation, then weave into `skills`/`summary` + at most 2 bullets under `fact_violations(..., allowed_additions=placed)`.
- **Deterministic writing quality score (`writing_quality.py`):** Flags em-dashes & weak openers (`-40`), first person / AI phrases / `>35` words / **same opening verb ≥3× in one role** (`-10`), and missing metrics (`-5`) before invoking AI.
- **Geometric + exclusive-claim PDF round-trip audit (`ats_parse/checks.py`, `roundtrip.py`, `headings.py`):** Detects multi-column gutters (ignoring flush-right date bands), header/footer contact leaks (dropped by Workday), standard section headings, and exclusive token claims so `"Python Developer"` can't mask a dropped `"Python"` skill.
- **Preservation safety nets (`safety_nets.py`):** Post-AI hooks restore truncated month precision in dates, dropped skills/certs, and contact info.

### `magicapple123/ResumeForge` (~479★)
- **Bidirectional skill alias normalization (`ats_aliases.py`):** Normalizes multi-word phrases *before* tokenization (`spring boot` ↔ `Spring Boot`) and aliases bidirectionally (`Postgres`/`pgsql` ↔ `PostgreSQL`, `k8s` ↔ `Kubernetes`, `React.js` ↔ `React`, `Node.js` ↔ `nodejs`).
- **Two-tier keywords + stuffing cap (`ats_keywords.py`):** Splits **Core** (required-section terms) from **Supplementary** (nice-to-have), flags any term repeated `>6×`, and returns `None` instead of fake `100%` when no keywords exist.
- **5D derived match score (`match_scoring.py`):** Always computed fresh (`skill_coverage`, `experience_years` with merged overlapping month intervals, `project_relevance`, `hard_gate`, `jd_keyword_coverage`); distinguishes **`expression_gap`** (have it, phrased weakly) from **`real_gap`**.
- **Date consistency & reversed-range linting (`ats_rules.py`)** and **field-level fact locks (`fact_locks.py`)**.

### `olyaiy/resume-lm` (~332★) — Anti-Pattern Warning
- Its bullet-improver prompt (`src/lib/prompts.ts`) instructs *"don't invent numbers"* and immediately gives a few-shot example turning *"Helped develop features"* into *"Engineered 15+ React.js features improving engagement by 40%"*—explaining why naive LLM prompts hit the 63% fabrication rate.

---

## 3. Prioritized Upgrade Plan for Plainhand

Plainhand already wins on **truthfulness, hard blockers, privacy, and zero-dependency determinism**. The highest-leverage upgrades borrow the best UX and deterministic checks from Huntr, Teal, Jobscan, Resume-Matcher, and ResumeForge without violating Plainhand's rules (zero new dependencies, single `core/ai/gateway.mjs` door, all mutations through `core/service.mjs`).

### P0 — Highest Impact on Tailoring Quality & Trust

1. **Reviewable Draft Diffs with Rationale & One-Click Undo (Huntr + Resume-Matcher)**
   - **Files:** [core/jobs/draft.mjs](../core/jobs/draft.mjs), [core/documents/model.mjs](../core/documents/model.mjs), [core/service.mjs](../core/service.mjs), `app/js/studio/`
   - **What to build:**
     - Extend `DRAFT` JSON output so each rewritten line returns `{ id, text, why, requirementId }` (keeping `why` ≤ 15 words).
     - Store `draftBase` (original text) + `draftWhy` + `requirementId` on AI-reworded nodes so the Studio shows a **Suggested Edits** diff view (red/green inline diff, rationale badge, one-click **Accept** / **Revert to record** per line, plus batch Accept/Revert).
     - Adopt Huntr's **`<placeholder>` / `[confirm]`** guard: if an AI suggestion needs an unverified detail, render it as a bracketed confirmation badge that cannot be approved until edited/resolved (blocked by [provenance.mjs](../core/evidence/provenance.mjs), just like `PLACEHOLDER` is today).

2. **Bidirectional Skill Aliases, Two-Tier Keywords & Anti-Stuffing Guardrail (ResumeForge + Jobscan + Huntr Data)**
   - **Files:** [core/jobs/keywords.mjs](../core/jobs/keywords.mjs), [core/documents/ats.mjs](../core/documents/ats.mjs)
   - **What to build:**
     - Add a lightweight, zero-dependency bidirectional alias map (`PostgreSQL`↔`Postgres`/`pgsql`, `Kubernetes`↔`k8s`, `JavaScript`↔`JS`, `TypeScript`↔`TS`, `React`↔`React.js`/`ReactJS`, `Node.js`↔`NodeJS`, `CI/CD`, `AWS`↔`Amazon Web Services`, etc.) with phrase normalization before tokenization.
     - Split extracted posting keywords into **Core** (from required/must-have lines) vs **Preferred**, and add a **stuffing / over-optimization warning** (flags single term `>6×` or total keyword coverage `>70%` with a note citing the 40%–60% natural sweet spot).
     - Add **inline keyword highlighting** in the Studio editor (Teal's `<mark>` UX) and surface **hidden master bullets** that contain missing JD keywords so the user can toggle them on in 1 click instead of rewriting.

3. **Attested Missing-Keyword Placement + Directional Single-Line Steering (Resume-Matcher + Huntr)**
   - **Files:** [core/jobs/copilot.mjs](../core/jobs/copilot.mjs), [core/service.mjs](../core/service.mjs), `app/js/studio/`
   - **What to build:**
     - Add an optional free-text `instruction` parameter to `copilot.mjs/suggest()` (e.g., *"emphasize latency"*, *"mention SQL routing"*) while keeping the exact same `acceptRewrite` + `assessNode` fact gates.
     - Add an **"I have this" attested keyword flow**: from `ats.mjs`'s `missing` list, clicking *"I have this"* lets the user confirm a real skill, adds it to the record (or skills section), and optionally proposes up to 2 fact-checked bullet tweaks where only that attested term is allowed as a new token.

### P1 — Stronger Scoring, Writing Rules & ATS Verification

4. **4D Breakdown + Baseline-vs-Tailored Compare (Huntr + Jobscan + ResumeForge)**
   - **Files:** [core/jobs/evaluate.mjs](../core/jobs/evaluate.mjs), [core/jobs/select.mjs](../core/jobs/select.mjs)
   - **What to build:**
     - Surface derived subscores from existing requirements + keywords: **Qualifications** (high weight), **Responsibilities** (medium-high), **Keywords** (low-medium), and **Title Match** (low), plus distinguish **`expression_gap`** (evidence exists in record, hidden or phrased weakly) from **`real_gap`**.
     - Compute a **Baseline (master) vs. Tailored** comparison delta (requirements covered, core keywords covered, measurable results count, writing score) so the user sees exact lift without leaving Studio.
     - Prefer at least one verified metric (`fact.metrics`) in the tailored Summary when available.

5. **Expanded Deterministic Writing & ATS Linter (Jobscan + Resume-Matcher + ResumeForge)**
   - **Files:** [core/jobs/wording.mjs](../core/jobs/wording.mjs), [core/documents/ats.mjs](../core/documents/ats.mjs), [core/documents/model.mjs](../core/documents/model.mjs)
   - **What to build:**
     - In [wording.mjs](../core/jobs/wording.mjs): add deterministic checks for **weak openers** (`Responsible for`, `Worked on`, `Duties included`), **repeated opening verb** (`≥3×` inside one role), **long bullets** (`>35–40` words), **measurable results counter** (`≥5` target), and **"References available upon request"** warning.
     - In [ats.mjs](../core/documents/ats.mjs): add **standard section heading recognition** (warn on creative headings; consider defaulting `work` section title to `Professional Experience` or `Work Experience` instead of bare `Experience`), **date format & reversed-range checks** (flag missing months like `2018 – 2020`, seasonal dates like `Spring 2024`, or `start > end`), **acronym + full-phrase hint** (Greenhouse rule), **exclusive-claim round-trip recall** on the extracted PDF text, and **total experience years vs. JD requirement** check (with merged overlapping intervals).

### P2 — Nice-to-Have Polish
- **ATS-aware hints by detected board** (Plainhand already detects board identity in `core/discovery/identity.mjs` — e.g., Greenhouse, Ashby, Lever, Workday — so [ats.mjs](../core/documents/ats.mjs) can surface tailored parser tips automatically per job!).
- **DOCX export option** alongside PDF for employers or legacy portals that prefer `.docx`.
