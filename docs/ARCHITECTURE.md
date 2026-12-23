# Architecture

```
extension/ ──loopback, paired key──┐
                                   ▼
app/ (window) ──session header──► core/server ──► core/service ──► core/workspace ──► workspace.json
                                                      │
desktop/src/main.cjs ◄──IPC: print, keychain──────────┘
```

`desktop/src/main.cjs` opens the window and starts the engine as a separate Node process
(`server-child.mjs`). The engine cannot print or reach the keychain, so it asks the shell for
exactly those two things over IPC. In tests both are replaced by small stand-ins, and the whole
engine runs in plain Node.

## Where things are

| Folder | What it holds |
| --- | --- |
| `core/workspace.mjs`, `core/storage.mjs` | The one store. One JSON file, one change at a time, replaced whole, with the save before it kept. |
| `core/service.mjs` | Every action the window can take. Nothing else changes the workspace. |
| `core/evidence/` | Facts and roles, claim checks, badges, and what depends on what. |
| `core/jobs/` | Requirements, line selection, drafting, one-line AI edits, the approval gate, tracking. |
| `core/documents/` | The document model, the single HTML template, page fitting, reading PDF and Word files. |
| `core/apply/` | Matching a page to a job, matching questions to answers, the Manual Kit. |
| `core/ai/` | Connections, and the one door every request leaves by. |
| `core/discovery/`, `providers/` | Job boards and careers pages. |
| `core/server/` | The loopback server, browser pairing, the extension's API. |
| `app/` | The interface. Preact and htm, vendored, no build step. `app/js/studio/` is the editor. |
| `extension/` | The Chrome and Edge extension. |
| `desktop/` | The Electron shell, packaging and release scripts. |

## Rules the code depends on

**One template.** `documents/template.mjs` makes the HTML for the screen and for the PDF, so what
you edit is what is printed. The smoke check compares the two.

**Two fingerprints.** What an AI task read is recorded per fact, so a new story does not make old
work stale. What was printed is recorded separately and includes contact details, so a new phone
number withdraws approvals but does not ask the AI to do anything again.

**One gate.** `packet.mjs/approvedPacket` reads both PDFs from disk and checks both hashes. The
form plan, every file download and the Manual Kit go through it.

**One place for blockers.** `evaluate.mjs/assertCanPursue` stops an application with an unmet hard
requirement, whether you or automatic preparation started it. You can overrule it, on the record.

**One door for AI.** `gateway.mjs` removes private lines, your email address, your phone number and
anything on your *Never send* list from the whole request, whatever part they came from, then checks
the finished text. If something is still there, nothing is sent.

**Badges are worked out, never stored.** `provenance.mjs` compares each line with the record every
time. An accepted suggestion or a manual edit is judged again, not assumed to be fine.

**Before approval, the extension gets nothing back.** It can send a form's questions in; answers
and files come out only after you approve.

**Submitted means frozen.** Marking an application as submitted stores the exact text and files.
Taking it back restores the previous state and removes it from the interview rate.
