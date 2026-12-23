# Plainhand Studio v2 (Gemini Neon Rebuild)

**Your job applications, in your own words — Desktop-first, live-page editable, evidence-structured, zero CLI.**

## Architecture Overview

Plainhand v2 consolidates the product into a single, focused architecture:
**Electron Desktop App + Chrome/Edge Browser Extension**.

### Key Architectural Pillars
1. **Desktop-First with Native PDF Rendering (Zero Playwright)**
   - Built-in Electron `webContents.printToPDF()` ([desktop/src/pdf-renderer.cjs](desktop/src/pdf-renderer.cjs)) renders pixel-identical Letter/A4 PDFs in milliseconds without downloading a separate 200 MB Playwright Chromium binary.
   - Standard OS installers and updates via `electron-updater` replace shell installers and custom self-update locks.
   - Zero CAPTCHA bypasses, zero `--no-sandbox`, and zero automated form-submission clicks.
2. **Zero-CLI AI Connections**
   - **Sign in with ChatGPT** (local PKCE browser OAuth, [src/ai/chatgpt-oauth.mjs](src/ai/chatgpt-oauth.mjs)).
   - **Direct API Keys (Anthropic, OpenAI, Gemini)** entered in Desktop Settings and encrypted via OS Keychain (`Electron safeStorage`, [desktop/src/keychain.cjs](desktop/src/keychain.cjs) + [src/core/secrets.mjs](src/core/secrets.mjs)).
   - Optional hidden managed Claude/Codex CLI fallback ([src/ai/providers.mjs](src/ai/providers.mjs)).
3. **In-App Live-Page Document Studio**
   - Google Docs / Word-like WYSIWYG Resume & Cover Letter Editor ([src/core/document.mjs](src/core/document.mjs) + [src/ui/studio.mjs](src/ui/studio.mjs)) rendered in the exact print HTML/CSS template.
   - Direct inline editing with undo/redo, drag/button reordering of sections/roles/bullets, one-click Master Facts toggle drawer, typography/margin controls, live `Page 1 of 1` / `Overflow` meter, one-click **Fit to 1 page**, targeted single-bullet AI copilot actions, and honest provenance badges (`Verified`, `Edited by you`, `AI copilot`, `Needs check`).
4. **Structured Evidence, Requirement Fit & Trust Invariants**
   - Stable-ID `CandidateFact` items ([src/core/evidence.mjs](src/core/evidence.mjs)) with fine-grained dependency tracking (adding an unrelated story never invalidates existing packets; changing phone/email immediately invalidates stale PDFs via `contactHash`).
   - Explicit Job Requirement tables & unified `hardBlockers` enforcement ([src/core/requirements.mjs](src/core/requirements.mjs)).
   - 2-Stage Tailoring with fallback draft preservation ([src/core/tailor.mjs](src/core/tailor.mjs)), honest calibration ([src/core/calibration.mjs](src/core/calibration.mjs)), full-payload privacy firewall ([src/core/privacy.mjs](src/core/privacy.mjs)), dual-hash verified extension uploads ([src/extension-bridge.mjs](src/extension-bridge.mjs)), word-boundary/multi-location discovery ([src/core/discovery.mjs](src/core/discovery.mjs)), and silence-adjusted Insights ([src/core/insights.mjs](src/core/insights.mjs)).

## Running Locally

```bash
npm test              # Run full v2 core, studio, privacy, discovery, insights & E2E tests
npm run test:desktop  # Run Electron desktop security & integration tests
npm start             # Launch local Plainhand Studio server on http://127.0.0.1:3210
npm run desktop       # Launch Electron Desktop App
```
