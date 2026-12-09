// Messy, fictional candidate resumes for the QA corpus. HTML is rendered to PDF in
// Chromium at run time (nothing binary is committed); .docx files are built in memory.
// Every case lists what must survive import (roles, contact) and what must not
// (personal details a resume should not carry). All people and employers are fictional;
// emails use example.com / example.invalid.
import { makeDocx, fixtureHtml, NAMES } from '../../tests/helpers/novice-resumes.mjs';

const css = 'body{font-family:Arial,sans-serif;font-size:10.5pt;line-height:1.35;margin:0;color:#111}h1{font-size:19pt;margin:0}h2{font-size:10.5pt;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #333;margin:10pt 0 3pt}h3{font-size:10.5pt;margin:5pt 0 0}ul{margin:2pt 0 3pt 14pt;padding:0}p{margin:1pt 0}';

// A left sidebar (contact, skills, languages) beside the main column: a common Canva layout.
export const SIDEBAR_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>${css}.wrap{display:flex;gap:18pt}.side{width:30%;background:#eef2f5;padding:10pt}.main{width:70%}</style></head><body><div class="wrap">
<aside class="side"><h1>Mei Tanaka</h1><p>mei.tanaka@example.com</p><p>(415) 555-0133</p><p>San Francisco, CA</p>
<h2>Skills</h2><p>SQL</p><p>Tableau</p><p>Python</p><p>Stakeholder interviews</p><h2>Languages</h2><p>English</p><p>Japanese</p></aside>
<main class="main"><h2>Experience</h2>
<h3>Data Analyst, Northwind Health</h3><p>2022 – Present</p><ul><li>Built a weekly readmission dashboard used by 14 clinic managers.</li><li>Cut report preparation from 6 hours to 40 minutes.</li></ul>
<h3>Research Assistant, Bayview Public Policy Lab</h3><p>2020 – 2022</p><ul><li>Cleaned and coded survey data from 3,200 respondents.</li></ul>
<h3>Barista, Golden Gate Coffee Co.</h3><p>2018 – 2020</p><ul><li>Trained 5 new staff members on opening procedures.</li></ul>
<h2>Education</h2><p>B.A. Economics, Example State University, 2020</p></main></div></body></html>`;
export const SIDEBAR_ROLES = ['Data Analyst, Northwind Health', 'Research Assistant, Bayview Public Policy Lab', 'Barista, Golden Gate Coffee Co.'];

// A European CV: "Curriculum Vitae" header, Berlin and London addresses, date of birth,
// marital status, nationality and a signed declaration — details a resume should drop.
export const EU_CV_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
<p>CURRICULUM VITAE</p><h1>Lukas Brandt</h1>
<p>Torstraße 101, 10119 Berlin, Germany · +49 30 1234 5678 · lukas.brandt@example.com</p>
<p>Date of birth: 02.05.1993 · Nationality: German · Marital status: Married</p>
<h2>Professional Experience</h2>
<h3>Senior Backend Engineer, Spreeweg Mobility GmbH (Berlin)</h3><p>04/2021 – present</p><ul><li>Led the migration of 40 services from a monolith to Kotlin microservices.</li><li>Reduced p95 latency of the booking API by 48%.</li></ul>
<h3>Software Engineer, Thames Ledger Ltd (London)</h3><p>09/2017 – 03/2021</p><ul><li>Built payment reconciliation jobs processing £2M per day.</li></ul>
<h2>Education</h2><p>M.Sc. Informatik, Technische Universität Berlin, 2017.</p>
<h2>Declaration</h2><p>I hereby declare that the information above is true and complete.</p><p>Berlin, 01.12.2026 — Lukas Brandt</p></body></html>`;
export const EU_CV_ROLES = ['Senior Backend Engineer, Spreeweg Mobility GmbH', 'Software Engineer, Thames Ledger Ltd'];

// A career switcher: teacher → UX researcher, a 14-month employment gap, two columns.
export const SWITCHER_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>${css}.cols{display:flex;gap:16pt}.l{width:66%}.r{width:34%}</style></head><body>
<h1>Dana Okoye</h1><p>dana.okoye@example.com · (312) 555-0188 · Chicago, IL</p>
<div class="cols"><div class="l"><h2>Experience</h2>
<h3>UX Research Fellow, Lakeshore Design Collective</h3><p>Mar 2025 – Present</p><ul><li>Ran 22 moderated usability sessions for a city benefits portal.</li><li>Turned findings into 9 design changes, 7 of them shipped.</li></ul>
<h3>Middle School Science Teacher, Westside Academy</h3><p>Aug 2016 – Dec 2023</p><ul><li>Designed a project-based curriculum for 150 students a year.</li><li>Raised state assessment pass rate from 61% to 78%.</li></ul>
</div><div class="r"><h2>Skills</h2><p>Interviewing</p><p>Survey design</p><p>Figma</p><p>Dovetail</p><h2>Education</h2><p>Google UX Design Certificate, 2024</p><p>B.S. Biology, Example College, 2016.</p></div></div></body></html>`;
export const SWITCHER_ROLES = ['UX Research Fellow, Lakeshore Design Collective', 'Middle School Science Teacher, Westside Academy'];

// A Word file with a header table, unicode names and places, and list items.
export const UNICODE_DOCX_LINES = [
  'Zoë Müller-Ståhl',
  ['zoe.muller@example.com', '+44 20 7946 0958'],
  'London, United Kingdom',
  'EXPERIENCE',
  ['Product Designer, Ångström Studio (Malmö)', '2021 – Present'],
  '• Redesigned the onboarding flow used by 120,000 people; drop-off fell 18%.',
  ['Junior Designer, Café Ñandú (São Paulo)', '2018 – 2021'],
  '• Produced 40+ menu and packaging designs in Portuguese and English.',
  'EDUCATION',
  'BA Graphic Design, Universität der Künste Berlin, 2018',
  'LANGUAGES',
  'English, German, Swedish, Portuguese, 日本語 (basic)',
];
export const UNICODE_DOCX_ROLES = ['Product Designer, Ångström Studio', 'Junior Designer, Café Ñandú'];
export const unicodeDocx = () => makeDocx(UNICODE_DOCX_LINES);

export const NOVICE = { html: fixtureHtml, NAMES };
// Roles in the repo's novice fixtures that must all survive import.
export const TWO_COLUMN_ROLES = ['Project Coordinator, Cascade Build Group', 'Administrative Assistant, Cascade Build Group', 'Operations Associate, Rose City Logistics'];
export const NON_US_ROLES = ['Software Engineer II, Tata Consultancy Services', 'Associate Software Engineer, Infosys'];

// A new graduate from India applying abroad, with a Word resume (Persona 1).
export const GRADUATE_DOCX_LINES = [
  'Aanya Iyer',
  ['aanya.iyer@example.com', '+91 98450 12345'],
  'Bengaluru, Karnataka, India',
  'EDUCATION',
  'B.Tech Mechanical Engineering, Example Institute of Technology, 2026.',
  'EXPERIENCE',
  ['Design Intern, Example Motors (Pune)', 'May 2025 – Jul 2025'],
  '• Built and tested a 3D-printed battery bracket that cut assembly time by 20%.',
  'PROJECTS',
  '• Led a team of 6 to design a solar-powered water pump for a village school.',
];
export const graduateDocx = () => makeDocx(GRADUATE_DOCX_LINES);
