// Synthetic reCAPTCHA fixture shared by the deterministic solver tests and the
// opt-in installed-model checks. Every employer and provider page is routed locally.
import { chromium } from 'playwright';
import { ApplicationBrowser } from '../../plainhand/jobs.mjs';

export const anchorUrl = 'https://www.google.com/recaptcha/api2/anchor?k=synthetic';
export const challengeUrl = 'https://www.google.com/recaptcha/api2/bframe?k=synthetic';
export const audioUrl = 'https://www.google.com/recaptcha/api2/payload?p=synthetic';
export async function fixture({ accepted = true, malicious = false, solver, audio, expected = 'hello world' } = {}) {
  let page, submitted = 0, downloads = 0;
  // Values the page script needs are carried as data attributes, never spliced into
  // the script source, so a transcription value can never become executable code.
  const attribute = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const job = { id: 'local-solver-test', url: 'https://jobs.lever.co/synthetic/123' };
  const runtime = new ApplicationBrowser({ solver, launch: async options => {
    const browser = await chromium.launch(options);
    const createContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await createContext(options);
      const createPage = context.newPage.bind(context);
      context.newPage = async () => {
        page = await createPage();
        await page.route('https://jobs.lever.co/**', route => route.fulfill({ contentType: 'text/html', body: `<h1>Synthetic application</h1><label>Email<input name="email" type="email"></label><iframe id="anchor" src="${anchorUrl}"></iframe><iframe id="challenge" hidden src="${challengeUrl}"></iframe><button id="submit">Submit application</button><script>window.submitted=0;document.querySelector('#submit').onclick=()=>window.submitted++;window.addEventListener('message',e=>{if(e.data==='show')document.querySelector('#challenge').hidden=false;if(e.data==='solved'){document.querySelector('#challenge').hidden=true;document.querySelector('#anchor').contentWindow.postMessage('solved','*')}});</script>` }));
        await page.route('https://www.google.com/recaptcha/**', route => {
          const url = new URL(route.request().url());
          if (url.pathname.endsWith('/payload')) { downloads++; return route.fulfill({ contentType: 'audio/mpeg', body: audio || Buffer.from('SYNTHETIC AUDIO; transcription stub is explicitly injected') }); }
          const body = url.pathname.endsWith('/anchor') ? `<div id="recaptcha-anchor" role="checkbox" aria-checked="false" tabindex="0">Verify</div><script>document.querySelector('#recaptcha-anchor').onclick=()=>parent.postMessage('show','*');window.addEventListener('message',e=>{if(e.data==='solved')document.querySelector('#recaptcha-anchor').setAttribute('aria-checked','true')});</script>` : `<button id="recaptcha-audio-button" type="button">Audio</button><div id="audio" hidden><a class="rc-audiochallenge-tdownload-link" href="${malicious ? 'http://127.0.0.1/private-audio' : audioUrl}">Audio file</a><input id="audio-response"><button id="recaptcha-verify-button" type="button">Verify</button></div><div id="recaptcha-fixture" data-accepted="${accepted ? '1' : '0'}" data-expected="${attribute(expected)}" hidden></div><script>document.querySelector('#recaptcha-audio-button').onclick=()=>document.querySelector('#audio').hidden=false;document.querySelector('#recaptcha-verify-button').onclick=()=>{const fixture=document.querySelector('#recaptcha-fixture');if(fixture.dataset.accepted==='1' && document.querySelector('#audio-response').value===fixture.dataset.expected)parent.postMessage('solved','*')};</script>`;
          return route.fulfill({ contentType: 'text/html', body });
        });
        return page;
      };
      return context;
    };
    return browser;
  } });
  await runtime.open(job, true);
  return { runtime, job, get page() { return page; }, get downloads() { return downloads; } };
}
