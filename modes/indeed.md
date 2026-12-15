# Mode: indeed — Indeed MCP Integration

Two sub-modes using the Claude Code Indeed MCP connector:
- **`indeed-scan`** — discover new jobs on Indeed and add to pipeline
- **`indeed-apply`** — prepare Indeed Easy Apply drafts via Playwright

---

## indeed-scan — Discover Jobs on Indeed

### Workflow

```text
1. PROFILE  → Read config/profile.yml for target_roles, location, remote_ok
2. RESUME   → Call mcp__claude_ai_Indeed__get_resume (optional: check profile completeness)
3. DEDUP    → Load scan-history.tsv to build known-URL set
4. SEARCH   → Call mcp__claude_ai_Indeed__search_jobs for each (role, location) pair
5. FILTER   → Apply title_filter from portals.yml; skip already-seen URLs
6. DETAILS  → Call mcp__claude_ai_Indeed__get_job_details for each new candidate
7. CLASSIFY → Tag each: [Easy Apply] (indeed.com form) or [External] (ATS redirect)
8. PIPELINE → Append to pipeline.md under ## Indeed Scan — {YYYY-MM-DD}
9. HISTORY  → Append new rows to scan-history.tsv (source: indeed_scan)
```

### Search Queries

Build from `config/profile.yml`:
- **roles**: each entry in `target_roles` (run up to 3 searches to avoid redundancy)
- **location**: `location.primary` (e.g., `"New York, NY"`) + `"remote"` if `location.remote_ok: true`
- **country_code**: derived from location (default `"US"`)
- **job_type**: `"fulltime"` unless profile specifies otherwise

### Deduplication

Before adding to pipeline, check both:
1. Is the job URL already in `scan-history.tsv`?
2. Is company+role already in `data/applications.md`?

Skip if either matches.

### Classifying Easy Apply vs External

After `get_job_details`, inspect the apply URL:
- URL on `indeed.com` (e.g., `https://m.indeed.com/applystart/...`) → `[Easy Apply]`
- URL redirects to ATS (greenhouse, ashby, lever, workday, taleo, icims, etc.) → `[External]`

If apply type is ambiguous from the URL alone, mark `[Easy Apply?]` — the apply mode will confirm at runtime.

### Pipeline Entry Format

Append under a new dated section in `pipeline.md`:

```markdown
## Indeed Scan — {YYYY-MM-DD}

- [ ] {apply_url} | {Company} | {Role} | [Easy Apply]
- [ ] {apply_url} | {Company} | {Role} | [External]
```

### scan-history.tsv Entry

One row per new job (tab-separated):
```
{url}	{YYYY-MM-DD}	indeed_scan_{role_slug}	{title}	{company}	added
```

---

## indeed-apply — Prepare an Indeed Easy Apply draft

After a job is evaluated (score ≥ 4.0/5), this mode prepares a draft for manual submission using Playwright.

### Preconditions

1. Job was sourced from Indeed scan (URL contains `indeed.com` or tagged `[Easy Apply]` in pipeline)
2. Score ≥ 4.0/5 — or user explicitly overrides with a reason
3. Report exists in `reports/` for this job (run auto-pipeline first if not)
4. Confirm the candidate approved draft preparation. Only the candidate submits.

### Workflow

```text
1. LOAD      → Read report + cv.md + output/{num}-{slug}.pdf (tailored PDF)
2. NAVIGATE  → browser_navigate to the job's apply URL
3. CHECK     → Is this still Indeed Easy Apply or did it redirect to external ATS?
               - Stays on indeed.com → proceed with form fill
               - Redirected to ATS → tell user, switch to /career-ops apply
4. SNAPSHOT  → browser_snapshot to read all visible form fields
5. FILL      → Generate responses from cv.md + report for each field (see apply.md Step 5)
6. UPLOAD    → Upload tailored PDF if a resume upload field is present
7. SAVE      → Verify safe draft persistence and record the state in data/application-drafts.md
8. HANDOFF   → Show the summary and stop for manual submission by the candidate
9. UPDATE    → Only after the candidate confirms submission, follow modes/apply.md Post-Submit Finalization
```

### Form Fill Logic

Follow the same rules as `modes/apply.md` Step 5:
- Free text: use report proof points (Block B) and STAR stories (Block F)
- Dropdowns: use cv.md education/experience data
- Work authorization: use verified profile facts and leave uncertain answers for the candidate
- Salary: use `comp.target_min` from `config/profile.yml` as floor
- Resume upload: use tailored PDF from `output/` — generate via `/career-ops pdf` first if missing

### ATS Redirect Handling

If Playwright lands on a non-Indeed domain after navigating:
1. Surface the ATS URL to the user
2. Say: "This is a [Greenhouse/Ashby/Workday] application. Switching to `/career-ops apply` — I'll fill the form there."
3. Continue in `apply` mode

### Manual submission only

Never submit an application. Never click Submit, Apply, Send or any control that might finalize it, even after approval. Show the filled fields, unresolved questions and draft status. The candidate performs the final click.

### Post-Apply

Only after the candidate confirms submission may you mark the existing row in `data/applications.md` as `Applied`. Follow `modes/apply.md` for finalization. Approval to prepare a draft does not establish submission.

---

## indeed-resume — Sync Indeed Resume to cv.md

Quick utility: fetch the user's Indeed resume profile and compare against `cv.md`.

```text
1. Call mcp__claude_ai_Indeed__get_resume
2. Compare key fields: work history, education, skills, summary
3. Report differences — do NOT auto-overwrite cv.md
4. Ask user which gaps (if any) they want to sync
```

Use this when: user wants to check if their Indeed profile is consistent with cv.md, or wants to update cv.md with experience listed on Indeed but not yet in the file.
