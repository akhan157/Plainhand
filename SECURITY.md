# Security

Report suspected vulnerabilities through [private security advisories](https://github.com/akhan157/Plainhand/security/advisories/new). Include the app version, OS, browser and a synthetic reproduction. Omit keys, access tokens, applicant data and application documents.

Keep Electron sandboxing, context isolation, main-frame IPC validation and the restrictive renderer policy enabled. Only the privileged process may use credentials or release PDF bytes. Loopback pairing requires desktop consent and a matching extension origin and PKCE verifier. The extension never submits. Every delivery requires current approval and independent verification of both PDFs.

Distribute signed builds via the maintainer’s release process. Pin native connector downloads in desktop/src/ai/builds.json and verify their integrity before extraction. Do not run downloaded install scripts.
