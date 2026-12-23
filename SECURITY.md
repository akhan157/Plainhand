# Security Policy

## Reporting a vulnerability

Please don't open a public issue. Report it privately through GitHub:
**[Report a vulnerability](https://github.com/akhan157/plainhand/security/advisories/new)**.

## Supported versions

| Version | Supported |
| --- | --- |
| 2.x | Yes |
| Earlier | No |

## How Plainhand protects you

- **Local only.** The engine listens on `127.0.0.1` and refuses other host names, web pages and
  cross-site requests. The window's requests carry a key made at each start, which the shell adds
  and the page never sees.
- **Browsers are paired by you.** The extension and the app show the same six-digit number, and you
  allow it in the app. The extension proves with a verifier that it is the one that asked. Its key is
  tied to that extension, stored only as a hash, ends after 90 days and can be revoked at any time.
- **Nothing leaves before approval.** A connected browser can send a form's questions in. Answers and
  files come out only for the job on the page, after you approve, and both PDF hashes are checked
  every time.
- **The extension cannot submit.** While it fills, ways of sending the form are held. It stops at a
  security check. [PRIVACY.md](PRIVACY.md) lists what a page could still do on its own.
- **Keys and sign-ins** are encrypted with the system keychain. Without one they are kept in memory
  until you close the app, never written unprotected.
- **A locked-down window.** Sandboxed, isolated, no Node, a strict Content Security Policy, and no
  navigation away from the app. Documents are printed with scripts and network off.
- **Downloads.** Fetches go to public HTTPS addresses only, checked after name lookup. The optional
  Claude and Codex programs come from the npm registry and must match their published checksum.

Problems that need someone who already controls your computer or account, and the AI providers
themselves, are out of scope.
