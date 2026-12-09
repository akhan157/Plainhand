# From today to the envisioned product

**Status:** gap analysis, refreshed 9 December 2026 for v1.3.0 (first written 26 October 2026)
**Within:** [Product buildout goal](PRODUCT-BUILDOUT-GOAL.md) · follows the [next build plan](NEXT-BUILD-PLAN.md)

## The product, in the owner's words

Plainhand builds a **mini version of the user**, from conversations, stories
and writing samples, that knows their experience, their voice, their taste
and where they draw the line. From one **standard resume and cover letter** it
produces a version per application, either by talking it through or on its
own because it knows them well enough. It **navigates the common job sites and
fills the applications**, answering the standard questions and **tagging what
it can't answer** so the final check is quick. The user critiques, decides and
**submits every application themselves**. The result: high-quality,
accurate applications without the tedium.

## Where each part stands (v1.2.3)

| Part of the vision | Status | Built | What still stands in the way |
| --- | --- | --- | --- |
| **1. The mini-me profile** | **Built** | Conversational intake in the user's words; several writing samples set the voice target; stories with a live "Your current story" view; reviewed understanding with Step 4 corrections ("this reflects me" or "rebuild with my changes", notes kept); profile strength with inline gap inputs; the wording line learned from choices; answer bank; corrections | **Taste** beyond wording (length, tone, structure, which stories lead) is not learned from revisions yet |
| **2. One standard resume and cover letter, varied per application** | **Built** | Master resume approved once, with a base cover letter; each packet selects and orders lines from it; conversational revision ("make it shorter", "lead with the pump project") for master and packet; autonomy dial (ask per application, or prepare strong matches up to a daily limit; never submit) | Nothing structural; taste learning (see 1) would make revisions rarer |
| **3. Accuracy at the user's level** | **Built** | Every claim traced to evidence; independent factual review; claim calibration (undersold ↔ stretched); the user's line; generic-phrase flag; humanizer pass; fact-check override with an explicit, recorded confirmation (v1.2.2) | Market reference: three decisions still pending ([market norms](RESUME-MARKET-NORMS.md)) |
| **4. Covering the most used job sites** | **Partly built** | Fill: Greenhouse, Lever, Ashby, Recruitee, Workable and employers' own careers sites (local app). Discovery: those boards plus SmartRecruiters, **Workday** `*.myworkdayjobs.com` boards (v1.2.3) and **any company's careers page** (v1.2.2); **Clear searched roles** keeps the list manageable (v1.2.3). LinkedIn and Indeed: saved postings plus the employer's link or the manual apply kit; never automated | **Workday past sign-in** is best-effort reading, never verified live. iCIMS, SuccessFactors, Taleo and Handshake have no adapter. SmartRecruiters apply is gated by DataDome. See [site coverage](#site-coverage) |
| **5. Standard questions answered, non-standard tagged** | **Built** | Form inspection; evidence-backed answers; sensitive and unknown fields left blank and listed; sign-in and verification handoff; one **pre-submit check** (filled, left for you, mismatched with the packet); answers typed on the page offered back to the answer bank for approval | Nothing structural |
| **6. A systematic flow for many applications** | **Built** | **Work through your queue**: review packets one after another, then an apply queue of approved applications; campaigns check followed sources on a schedule while the app is open | No measure of time per application |
| **7. The user always submits** | **Built** | Enforced in code: no automatic submission, submit buttons never pressed, "Applied" only by the user's confirmation | Nothing; keep it |
| **8. Proven on real sites** | **Partly proven** | Live fill-only runs on Greenhouse, Lever and Ashby (v1.2.1, Claude Opus, nothing submitted); live read-only discovery on real boards, careers pages and Workday (v1.2.2–v1.2.3) | **M7**: never run end to end with a real candidate account and a real submission by the user |

## Remaining gaps, in order

1. **M7: real submission.** One real application each on Greenhouse, Lever,
   Ashby and Workday (past sign-in), filled by Plainhand and submitted by the
   user. This is the largest unknown and only the owner can run it.
2. **Workday after sign-in, live.** The multi-step adapter is fixture-tested
   only; part of M7.
3. **Self-hosted websites: backups are each self-hoster's job.** The shared
   hosted server (`plainhand-cloud.vercel.app`) was retired on 9 December 2026;
   the local app is the product and the website is self-hosted
   (`docs/SELF-HOSTING.md`). Backup, restore and one-person restore stay proven in
   CI (`backup-restore` job). A self-hoster who wants nightly backups follows
   `docs/HOSTED-BACKUPS.md` in their fork and adds the schedule there; otherwise
   the website's note asks people to export.
4. **Browser extension: Web Store publication and parity.** `extension/` works
   unpacked (developer preview). The listing copy is in
   `docs/store/chrome-web-store.md`; publication and parity with the local
   fill (multi-step navigation, readback, pre-submit check on every site) remain.
5. **Connector directories.** The self-hosted connector is a custom MCP connector
   the user adds by their own website's URL. With no shared server, a directory
   listing no longer applies.
6. **Packaging.** Desktop installers (`.dmg`, `.exe`) and the Android APK are
   deferred; the one-line installer is the supported local install.
7. Taste learning, market reference decisions, time per application.

## Site coverage

What matters, from the available data:

- **Workday** runs talent acquisition at **over 40% of the Fortune 500**;
  SAP SuccessFactors about 12%; Oracle Taleo is declining; iCIMS remains
  common ([Jobscan 2026](https://www.jobscan.co/blog/fortune-500-use-applicant-tracking-systems/)).
- **Greenhouse, Lever and Ashby** dominate startups and tech companies
  (already supported; Ashby is the most common among recruiting teams in one
  vendor's data, [Pin 2026](https://www.pin.com/blog/ats-market-share-report)).
- **LinkedIn and Indeed** are the broadest job boards; **Handshake** is the main
  early-career network ([Huntr, 600k applications](https://huntr.co/blog/best-job-search-sites-2026)).
  Boards often hand off to the employer's own ATS, so covering the ATSs
  covers much of the boards' traffic too.

Proposed order:

| Tier | Sites | Why | Hard parts |
| --- | --- | --- | --- |
| Done | Greenhouse, Lever, Ashby, Recruitee, Workable, employer careers sites | Tech and startup roles | Real submission (M7) |
| Partly done | **Workday** | Largest share of large employers | Discovery done (v1.2.3). Apply stops at sign-in; post-sign-in reading is best-effort and unverified live: account creation per employer, multi-page wizard, repeated work-history entry, uploads that re-parse the resume |
| Decided | **LinkedIn and Indeed** | Where most people find roles | Never automated by Plainhand's browser (their terms prohibit it). Saved postings, the employer's link, and the manual apply kit; the developer-preview extension can fill a page the user has open |
| 2 | iCIMS, SAP SuccessFactors, SmartRecruiters and Workable (apply), Handshake | Large employers; new graduates | Varied page structures; Handshake needs a student login |
| 3 | Oracle Taleo, others | Long tail | A general form adapter that inspects any page and tags what it can't map, rather than one adapter per site |

The current browser layer (inspection, evidence-backed fill, readback,
sensitive-field policy, handoff, submit guard) is the foundation each adapter
plugs into; each new site needs its own adapter, a fixture, and a real-site
check.

## Original build order (26 October 2026), with status

1. Prove what exists on real sites (M7): **open** (see remaining gaps).
2. Standard documents, revision by conversation, and the autonomy dial: **built**.
3. Pre-submit check with the answer-bank loop: **built**.
4. Site coverage, starting with Workday: **discovery built; post-sign-in fill unverified**.
   LinkedIn and Indeed: **decided**, no automation (see the tier table).
5. Taste learning: **open**.
6. Market reference: **open**, pending the three decisions.
7. Batch flow (review and apply queues): **built**; time per application **open**.

## Decisions needed

1. The three market-norm decisions (default line, rounding, functional titles).
2. Whether to keep the Android app (`mobile/`), which is built for one website address, or make that address configurable for self-hosters.
3. When to publish the extension to the Chrome Web Store and Edge Add-ons.

Settled since October: Workday went first (discovery in v1.2.3); LinkedIn and
Indeed are not automated; the autonomy dial defaults to "ask me per application".
