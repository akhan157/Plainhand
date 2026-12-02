import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { LocalAudioSolver, recaptchaFrame, recaptchaAudioUrl } from '../plainhand/solvers/local-audio.mjs';
import { isTurnstileFrameUrl, solveTurnstile } from '../plainhand/jobs.mjs';
import { anchorUrl, audioUrl, fixture } from './helpers/recaptcha-fixture.mjs';

test('solver accepts only verified reCAPTCHA frame/audio origins and paths', () => {
  assert.equal(recaptchaFrame(anchorUrl, 'anchor'), true);
  assert.equal(recaptchaFrame('https://employer.invalid/recaptcha/api2/anchor', 'anchor'), false);
  assert.equal(recaptchaFrame('https://www.google.com.attacker.invalid/recaptcha/api2/anchor', 'anchor'), false);
  assert.equal(recaptchaAudioUrl(audioUrl), true);
  for (const url of ['http://127.0.0.1/private', 'https://www.google.com/private', 'https://user:secret@www.google.com/recaptcha/api2/payload', 'https://www.google.com:444/recaptcha/api2/payload']) assert.equal(recaptchaAudioUrl(url), false);
});

test('Turnstile frames are recognized by exact host, not by a URL substring', () => {
  assert.equal(isTurnstileFrameUrl('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/test'), true);
  assert.equal(isTurnstileFrameUrl('https://sub.challenges.cloudflare.com/turnstile'), true);
  for (const url of ['https://challenges.cloudflare.com.attacker.invalid/turnstile', 'https://attacker.invalid/?next=challenges.cloudflare.com', 'http://challenges.cloudflare.com/turnstile', 'not a url']) {
    assert.equal(isTurnstileFrameUrl(url), false, url);
  }
});

test('same-page local solver resolves an explicit fixture challenge and resumes filling without employer submission', async () => {
  const solver = new LocalAudioSolver({ root: '/tmp/unused-local-solver-fixture', transcribe: async audio => { assert.match(audio.toString(), /SYNTHETIC AUDIO/); return 'Hello, World!'; } });
  const h = await fixture({ solver });
  try {
    assert.equal((await h.runtime.status(h.job.id)).state, 'challenge');
    const result = await h.runtime.resolveChallenge(h.job);
    assert.equal(result.solver.state, 'solved');
    assert.equal(result.state, 'ready');
    assert.equal(h.downloads, 1);
    const fields = await h.runtime.inspect(h.job);
    await h.runtime.fill(h.job, { [fields[0].key]: 'test@example.invalid' });
    assert.equal(await h.page.locator('input').inputValue(), 'test@example.invalid');
    assert.equal(await h.page.evaluate(() => window.submitted), 0);
    assert.equal(await h.page.frames().find(f => recaptchaFrame(f.url(), 'anchor')).locator('#recaptcha-anchor').getAttribute('aria-checked'), 'true');
  } finally { await h.runtime.closeAll(); }
});

test('audio link cannot redirect local transcription to a private or employer URL', async () => {
  let transcribed = false;
  const h = await fixture({ malicious: true, solver: new LocalAudioSolver({ root: '/tmp/unused-local-solver-fixture', transcribe: async () => { transcribed = true; return 'hello world'; } }) });
  try {
    const result = await h.runtime.resolveChallenge(h.job);
    assert.equal(result.solver.state, 'blocked'); assert.equal(result.state, 'challenge');
    assert.equal(transcribed, false); assert.equal(h.downloads, 0);
    assert.equal(await h.page.evaluate(() => window.submitted), 0);
  } finally { await h.runtime.closeAll(); }
});

test('unavailable local model never selects a paid fallback or pretends to solve', async () => {
  const h = await fixture({ solver: new LocalAudioSolver({ root: '/tmp/does-not-exist-plainhand-solver' }) });
  try {
    const result = await h.runtime.resolveChallenge(h.job);
    assert.equal(result.solver.state, 'unavailable'); assert.equal(result.state, 'challenge');
    assert.equal(h.downloads, 0);
  } finally { await h.runtime.closeAll(); }
});


test('solveTurnstile detects and resolves an interactive Turnstile fixture challenge', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('https://jobs.lever.co/test', route => route.fulfill({
      contentType: 'text/html',
      body: `<html><body><input name="cf-turnstile-response" value=""><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/test" style="width:300px;height:65px;display:block;"></iframe><script>window.addEventListener('message',e=>{if(e.data==='solved')document.querySelector('[name=cf-turnstile-response]').value='synthetic-turnstile-pass-token-verified-12345'});</script></body></html>`
    }));
    await page.route('https://challenges.cloudflare.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: `<html><body style="margin:0;padding:0;width:300px;height:65px;"><button id="box" style="width:100%;height:100%;">Verify</button><script>window.addEventListener('click',()=>parent.postMessage('solved','*'));</script></body></html>`
    }));
    await page.goto('https://jobs.lever.co/test');
    const outcome = await solveTurnstile(page);
    assert.equal(outcome.state, 'solved');
    assert.match(outcome.message, /Turnstile/);
    assert.equal(await page.locator('[name="cf-turnstile-response"]').inputValue(), 'synthetic-turnstile-pass-token-verified-12345');
  } finally { await browser.close(); }
});
