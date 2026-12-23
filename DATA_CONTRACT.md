# Data contract

## Candidate-owned data

The authoritative v2 workspace is `v2/workspace.json` beneath Electron’s userData directory. It contains contact details, master facts, jobs, fit mappings, application packets, both PDF files, review and approval data, privacy exclusions, pairing token hashes, submission snapshots and subsequent events. Treat the entire directory as private. Desktop writes through a serialized transaction and replaces the file only after a successful operation. Keep unreadable data intact.

Credential records in the same directory are encrypted with Electron safeStorage. Optional native connectors manage separate configuration and credentials in the connectors directory. Paired browsers store a local access token. Exported kits remain under the candidate’s control.

Legacy user-owned paths remain protected, including `cv.md`, `config/profile.yml`, `modes/_profile.md`, `article-digest.md`, `portals.yml`, `data/`, `reports/`, `output/`, `jds/`, `interview-prep/` and personal writing samples. Never read, update, export or remove them as part of a system change. The v2 app starts independently of these paths. It performs no automatic legacy import.

## System files

Application code, packaging, tests, extension sources and documentation contain no candidate records. Keep fixtures fictional. The app does not synchronize user data into the repository or expose a general workspace endpoint to the extension.

## Approval identity

Stable facts carry exact quotes, section, role or project, dates, metrics and ownership. Only referenced evidence contributes to document dependencies. Re-evaluate linked requirements after source edits. New unrelated facts are available on explicit matching or selection. The approval covers posting identity, requirements, rendered contact fields, documents and templates, questions, reviewed answers, referenced facts and both PDF hashes. Verify both files together at delivery. Updates must preserve submission history and user-owned files.
