# One application, from start to finish

| Step | What happens | Made by | Used by |
| --- | --- | --- | --- |
| 1. Record | A resume becomes facts and roles with stable ids and the exact words they came from | `evidence/resume-parse`, `evidence/facts` | every later step |
| 2. Job | A posting is saved with a lasting id from its board | `discovery/identity`, `discovery/posting-lookup` | discovery, matching, insights |
| 3. Requirements | Each requirement is quoted from the posting and tied to facts. Blockers stop here | `jobs/evaluate` | selection, the approval gate |
| 4. Selection | Lines are ranked and given a page budget. No AI | `jobs/select` | drafting |
| 5. Draft | Chosen lines are worded for the job, reworked to sound like a person, then read by a reviewer. A failed step keeps the last good draft | `jobs/draft`, `jobs/wording` | the Studio |
| 6. Studio | The candidate edits, reorders, includes and fits | `documents/model`, `documents/pages`, `jobs/copilot` | the PDFs |
| 7. Questions | The employer's form is captured, and its answers are drafted or written | `apply/answers` | the approval gate, filling |
| 8. Approval | Both PDFs, the answers and the contact details are fixed under one identity | `jobs/packet` | filling, the Manual Kit |
| 9. Filling | The extension fills the form, or the candidate uses the kit | `server/extension-api`, `apply/manual-kit` | the candidate |
| 10. Submitted | The candidate says so. An exact copy is kept, and the reply clock starts | `jobs/tracking` | insights |

An approval ends when anything under it changes: a line, an answer, a file, a contact detail, the
job's description or a fact a line rests on. Unrelated facts do not count.

Files are named under `core/`. When you change what a step produces, check the steps that use it.
