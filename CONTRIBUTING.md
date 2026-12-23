# Contributing to Plainhand

For anything larger than a bug fix, please
[open an issue](https://github.com/akhan157/plainhand/issues/new/choose) first.

```sh
npm ci && npm --prefix desktop ci
npm run app
```

## Before you open a pull request

- Run `npm run test:all` and `npm run smoke`. On Linux both run without a display.
- If you change anything under `core/apply/upstream/` or `core/apply/field-policy.mjs`, run
  `npm run build:extension`.
- No personal data, including in fixtures and screenshots. Use the made-up candidate in
  `tests/helpers/fixtures.mjs`.
- The interface has no build step, and its Content Security Policy forbids inline scripts.
- Keep the dependency list short. The engine has two.

## Rules that don't bend

- Plainhand never submits an application, and never solves or works around a CAPTCHA.
- A claim the candidate's record does not support is marked, never hidden.
- It never answers pay, work authorization, demographic or legal questions for the candidate.
- It never opens LinkedIn, Indeed or other job boards.
- Approving and marking as submitted belong to the candidate alone.
- Every AI request goes through `core/ai/gateway.mjs`. Every approved file goes through
  `approvedPacket`.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) says where things are and why. By contributing you agree
your work is released under the [MIT License](LICENSE).
