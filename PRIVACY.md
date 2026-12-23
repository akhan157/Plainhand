# Plainhand Studio v2 Privacy & Safety Guarantees

Plainhand runs locally on your computer. Your workspace, resumes, career facts, and application history stay on your machine.

## Hard Guarantees Enforced in Code

1. **Zero CAPTCHA Bypass:** Plainhand contains no CAPTCHA solvers, Turnstile clickers, or browser automation evasion. Verification challenges always pause for you in your own browser.
2. **Never Auto-Submits:** Plainhand never presses a final submit button. You review and submit every application yourself.
3. **Full-Payload Privacy Firewall ([src/core/privacy.mjs](src/core/privacy.mjs)):**
   - Your private email and phone number are redacted from every AI prompt and verified absent before serialization leaves your machine.
   - Any source or writing sample you mark **Excluded** is blocked from all provider payloads—including facts, evaluations, and tailoring calls—and asserted absent at runtime.
4. **Encrypted Secrets ([desktop/src/keychain.cjs](desktop/src/keychain.cjs) / [src/core/secrets.mjs](src/core/secrets.mjs)):**
   - API keys and ChatGPT OAuth tokens are encrypted using your OS Keychain (`Electron safeStorage`) or a local owner-only AES-256-GCM vault (`0600`).
5. **Dual-Hash Approved Delivery ([src/extension-bridge.mjs](src/extension-bridge.mjs)):**
   - Both your approved resume PDF and approved cover letter PDF are verified by SHA-256 hash and live `contactHash` on every extension upload.
   - Sensitive fields (compensation, work authorization, demographics, EEO, legal consent) are never autofilled.
