// Get help (local app): plain fixes for the problems people actually hit, a link to the
// project's issue page, and "Copy a problem report", which carries versions and recent
// task outcomes but never resume text, names, emails, phone numbers, job details or links
// (plainhand/support-report.mjs builds it on this computer; nothing is sent anywhere).
import { html, useState, api, toast, howToStart, browserReport } from './core.mjs';
import { ActionButton, Card, PageHeading, Notice } from './components.mjs';

export const ISSUES_URL = 'https://github.com/akhan157/Plainhand/issues/new?template=bug_report.yml';

// [question, answer]. Plain words; "Terminal" is explained where it is unavoidable.
export function helpTopics() {
  return [
    ['This page says Plainhand has stopped',
      `Plainhand is a program on your computer, and it closes when you close its window or shut the computer. Your work is saved. ${howToStart()} This page reconnects by itself.`],
    ['I closed the window and Plainhand stopped',
      'If you started Plainhand from a Terminal window (the app where you type commands), closing that window stops it. Start it again, or use the Plainhand shortcut the installer made, which keeps it running in the background.'],
    ['Claude says I have reached my usage limit',
      'Your Claude plan has a limit on how much it can do in a few hours. The message says when it resets. Plainhand keeps your work. Come back after that time and press Try again.'],
    ['Claude says I am not signed in',
      'Open Connections, press Sign in under step 2, and finish in the browser tab that opens. Then press Check and use.'],
    ['Claude says my plan cannot run Plainhand',
      'Plainhand needs a paid Claude plan (Pro or Max). A free Claude account is not enough. You can check your plan at claude.ai/settings.'],
    ['Claude is busy right now',
      'The service is overloaded, which is not a problem with your account. Wait a few minutes and press Try again.'],
    ['Plainhand cannot reach the internet',
      'Check that your computer is online, then press Try again. Setting up Claude and every AI task need the internet.'],
    ['A task says it stopped when Plainhand closed',
      'Plainhand was closed while it was working. Press Try again. The task starts over from the beginning; nothing you saved is lost.'],
    ['Plainhand does not open, or the address is busy',
      'Plainhand may already be running: look for another browser tab or window with it. If you start it again, it opens the copy that is running, or picks the next free address by itself. Use the address that starts with http://127.0.0.1.'],
    ['Google says "This browser or app may not be secure"',
      'Google blocks Google sign-in inside automated Chromium windows (like Plainhand’s built-in Playwright browser). Your account and computer are fine: sign in with email and password instead, or open the page in your normal Chrome/Edge browser and use the Plainhand Chrome Web Store extension. For AI sign-in, open the sign-in link in your regular browser.'],
    ['Where is my work?',
      'On this computer, in the Plainhand folder. Nothing is stored online. Settings has Export, which saves a copy you can keep.'],
  ];
}

export function SupportPage() {
  const [report, setReport] = useState('');
  const [copied, setCopied] = useState(false);
  const copyReport = async () => {
    let server;
    try { server = (await api('support/report')).report; }
    catch { server = 'Plainhand problem report (browser only)\nCould not retrieve the server report.'; }
    const text = server + '\n\n' + browserReport();
    setReport(text);
    try { await navigator.clipboard.writeText(text); setCopied(true); toast('Problem report copied. Paste it into your message.'); }
    catch { setCopied(false); toast('Could not copy automatically. Select the text below and copy it.', true); }
  };
  return html`
    <${PageHeading} title="Get help" subtitle="Fixes for the usual problems. If none of them works, send us a problem report." />
    <${Card} title="Something went wrong?" icon="info" id="help-topics-title">
      <div class="help-topics">${helpTopics().map(([question, answer]) => html`<details key=${question}><summary>${question}</summary><p>${answer}</p></details>`)}</div>
    </${Card}>
    <${Card} title="Still stuck? Tell us" icon="send" id="help-report-title" subtitle="The report lists your versions, recent task results and failures on this page. It leaves out your resume, names, emails, phone numbers, job details and links.">
      <ol class="help-steps">
        <li>Press <strong>Copy a problem report</strong>.</li>
        <li>Review the text, then share it privately with the person helping you or paste it into a GitHub issue. Include the last step you tried.</li>
      </ol>
      <div class="action-row">
        <${ActionButton} class="primary" icon="copy" onClick=${copyReport}>Copy a problem report</${ActionButton}>
        <a class="button" href=${ISSUES_URL} target="_blank" rel="noreferrer">Report a problem on GitHub</a>
        <a class="button ghost" href="https://github.com/akhan157/Plainhand/issues" target="_blank" rel="noreferrer">See known problems</a>
        <a class="button ghost" href="https://akhan157.github.io/Plainhand/" target="_blank" rel="noreferrer">Plainhand website</a>
      </div>
      ${report ? html`<div class="field"><label for="problem-report">${copied ? 'Copied. This is what was copied:' : 'Select all of this text and copy it:'}</label><textarea id="problem-report" class="report-text" readonly rows="14" value=${report} onFocus=${e => e.currentTarget.select()}></textarea></div>` : null}
      <${Notice} tone="info">Check the report before you post it. Never paste your resume or passwords into a problem report.</${Notice}>
    </${Card}>`;
}
