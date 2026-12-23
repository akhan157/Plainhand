# Data contract

**Your data** is one folder, `workspace-v2`, inside the app's own data folder:

| File | What it is |
| --- | --- |
| `workspace.json` | Your record, jobs, applications, answers and settings. The only source of truth. |
| `workspace.previous.json` | The save before the last one. Opened if the last one cannot be read. |
| `documents/` | The PDFs Plainhand made for you, named by their content. |
| `submissions/` | The exact files and text of applications you marked as submitted. |
| `history/` | Undo steps for each job's documents. |
| `discovery/` | Postings read from the companies you follow. |
| `secrets/` | Keys and sign-ins, encrypted with your system keychain. Never exported. |
| `connectors/` | The Claude or Codex program, if you chose to use a subscription. |

**Everything in this repository is the program.** An update replaces the program and never opens
your folder.

Rules for the code:

- `workspace.json` changes only through `Workspace.update`, and files only through `core/storage.mjs`.
- Version 1 files are never read or changed in place. Version 1 data comes in only through an export
  the person chooses.
- Personal files from version 1 checkouts (`cv.md`, `config/profile.yml`, `data/`, `reports/`,
  `output/`, `jds/`, `writing-samples/`) stay ignored by git and are never touched by scripts, tests
  or packaging.
