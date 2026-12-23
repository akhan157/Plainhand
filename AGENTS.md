# Working on Plainhand

Plainhand is a desktop app and a browser extension. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
says where things are, [`WORKFLOW.md`](WORKFLOW.md) follows one application from start to finish,
and [`DATA_CONTRACT.md`](DATA_CONTRACT.md) says what belongs to the person.

## Rules

- Never submit an application, and never solve or work around a CAPTCHA.
- Never read, print or change personal files: `cv.md`, `config/profile.yml`, `data/`, `reports/`,
  `output/`, or anyone's Plainhand data folder. Tests use the made-up candidate in
  `tests/helpers/fixtures.mjs`.
- An AI request goes through `core/ai/gateway.mjs`. A change to the workspace is an action in
  `core/service.mjs`. An approved file comes from `approvedPacket`. Do not add a second way.
- Two dependencies in the engine. Ask before adding one.
- Do not push, tag or publish unless you are asked to.

## Commands

| | |
| --- | --- |
| `npm test` | The engine, in plain Node |
| `npm run test:extension` | The extension, in Node and in hidden Chromium pages |
| `npm run test:desktop` | The shell, packaging and release scripts. After `npm --prefix desktop run pack:linux` it also checks the packed app |
| `npm run smoke` | The real app on a throwaway workspace. `PLAINHAND_SMOKE_SHOTS=<dir>` saves pictures |
| `npm run build:extension` | Refresh the extension's copy of the shared form helpers |

An app started by hand uses the person's real workspace. For experiments set
`PLAINHAND_DESKTOP_TEST_DATA` to an empty folder.
