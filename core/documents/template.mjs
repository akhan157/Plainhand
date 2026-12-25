// The one template. The Studio canvas and the PDF are the same body and the same CSS; the
// only differences are data attributes the editor uses to find things, and where the page
// margin comes from (@page when printing, padding on screen).
import { digest, stripInlineMarks } from '../text.mjs';
import { cleanFormat } from './format.mjs';

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Renders only balanced **bold** and *italic* after escaping HTML, so both Studio and PDF
// support emphasis without allowing arbitrary markup.
export function renderInline(value) {
  return esc(value)
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<!\*)\*([^*\s\n](?:[^*\n]*?[^*\s\n])?)\*(?!\*)/g, '<em>$1</em>');
}
const STACKS = { serif: "'Times New Roman', Times, 'Liberation Serif', 'DejaVu Serif', serif", sans: "Arial, Helvetica, 'Liberation Sans', 'DejaVu Sans', sans-serif" };
const PAGE = { letter: [8.5, 11], a4: [8.27, 11.69] };
export const pageSize = format => PAGE[format.page === 'a4' ? 'a4' : 'letter'];

export function documentCss(input) {
  const f = cleanFormat(input), m = f.margins, gap = n => `${+(n * f.spacing).toFixed(2)}pt`;
  const [w, h] = pageSize(f), box = ['top', 'right', 'bottom', 'left'].map(k => `${m[k]}in`).join(' ');
  const tpl = f.template === 'modern'
    ? `\nheader{border-left:2.5pt solid #173d30;padding-left:8pt;margin-bottom:${gap(8)}}\n.contact{color:#333}\nh2{color:#173d30;letter-spacing:.03em;border-left:2pt solid #173d30;padding-left:6pt}\n.dates,.where{color:#333}`
    : f.template === 'executive'
      ? `\nheader{border-bottom:1.25pt solid #000;padding-bottom:${gap(5)};margin-bottom:${gap(8)}}\n.contact{margin-bottom:0}\nh2{letter-spacing:.06em}`
      : '';
  return `@page{size:${w}in ${h}in;margin:${box}}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'${f.font.name.replace(/'/g, '')}',${STACKS[f.font.family]};font-size:${f.font.size}pt;line-height:${f.font.lineHeight};color:#000;overflow-wrap:break-word;-webkit-font-smoothing:auto}
h1{font-size:${f.name.size}pt;line-height:1.1;text-align:${f.name.align};margin-bottom:${gap(2)}}
.contact{text-align:${f.contact.align};margin-bottom:${gap(6)}}
.contact span{white-space:nowrap}
h2{font-size:${f.headings.size}pt;font-weight:700;margin:${gap(8)} 0 ${gap(3)};break-after:avoid;${f.headings.case === 'upper' ? 'text-transform:uppercase;' : f.headings.case === 'title' ? 'text-transform:capitalize;' : ''}${f.headings.rule ? 'border-bottom:1px solid #000;padding-bottom:1pt;' : ''}}
.entry{margin-top:${gap(4)}}.head{break-after:avoid;break-inside:avoid}
.row{display:flex;justify-content:${f.entry.datesRight ? 'space-between' : 'flex-start'};gap:12pt}
.org{font-weight:700}.title{${f.entry.titleItalic ? 'font-style:italic' : 'font-weight:400'}}.dates,.where{white-space:nowrap}
ul{list-style:none;margin:${gap(1)} 0 ${gap(2)}}
li{padding-left:${f.bullet === 'none' ? 0 : 12}pt;position:relative;break-inside:avoid;margin-bottom:${gap(1)}}
${f.bullet === 'none' ? '' : `li::before{content:${JSON.stringify(f.bullet)};position:absolute;left:2pt}`}
p{break-inside:avoid}p.line{margin:${gap(1)} 0}.group{font-weight:700}
.letter p{margin:0 0 ${gap(9)}}.letter .contact{margin-bottom:${gap(18)}}.letter .sign{white-space:pre-line;margin-bottom:0}${tpl}
@media print{html,body{background:#fff}}
@media screen{html{background:transparent}.page{width:${w}in;min-height:${h}in;padding:${box};background:#fff;position:relative}}`;
}

export function contactParts(profile) {
  return [profile.location, profile.phone, profile.email, ...(profile.links || []).map(l => String(l.url || l).replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, ''))].map(v => String(v || '').trim()).filter(Boolean);
}
const visible = list => (list || []).filter(item => !item.hidden);
export const shownSections = doc => visible(doc.sections).map(s => ({ ...s, entries: visible(s.entries).map(e => ({ ...e, bullets: visible(e.bullets) })), lines: visible(s.lines) })).filter(s => s.entries.length || s.lines.length);
export const shownNodes = doc => doc.kind === 'letter' ? visible(doc.paragraphs) : shownSections(doc).flatMap(s => [...s.lines, ...s.entries.flatMap(e => e.bullets)]);

export function documentBody(doc, profile, { edit = false } = {}) {
  const at = (attr, id) => edit ? ` data-${attr}="${esc(id)}"` : '';
  const text = (tag, cls, attr, id, value) => `<${tag}${cls ? ` class="${cls}"` : ''}${at(attr, id)}>${attr === 'node' ? renderInline(value) : esc(value)}</${tag}>`;
  const contact = contactParts(profile).map(part => `<span>${esc(part)}</span>`).join(esc(cleanFormat(doc.format).contact.separator));
  const head = `<header${edit ? ' data-contact' : ''}><h1>${esc(profile.name || 'Your name')}</h1>${contact ? `<div class="contact">${contact}</div>` : ''}</header>`;
  if (doc.kind === 'letter') {
    return `<main class="page letter">${head}${text('p', 'greeting', 'field', 'greeting', doc.greeting)}${visible(doc.paragraphs).map(n => text('p', '', 'node', n.id, n.text)).join('')}${text('p', 'sign', 'field', 'closing', doc.closing)}${profile.name ? `<p class="signed">${esc(profile.name)}</p>` : ''}</main>`;
  }
  const bullets = (list, owner) => list.length || edit ? `<ul${at('list', owner)}>${list.map(n => text('li', '', 'node', n.id, n.text)).join('')}</ul>` : '';
  const field = (entry, name, cls) => entry[name] ? text('span', cls, 'field', `${entry.id}.${name}`, entry[name]) : '';
  const sections = shownSections(doc).map(section => {
    const lines = section.lines.map(n => n.group
      ? `<p class="line"><span class="group">${esc(n.group)}: </span>${text('span', '', 'node', n.id, n.text)}</p>`
      : section.type === 'credential' ? '' : text('p', 'line', 'node', n.id, n.text)).join('');
    const list = section.type === 'credential' ? bullets(section.lines, section.id) : '';
    const entries = section.entries.map(entry => {
      // The bold line is the organisation when there is one, otherwise the title.
      const [lead, second] = entry.org ? ['org', 'title'] : ['title', ''];
      const rows = [[field(entry, lead, 'org'), field(entry, 'dates', 'dates')], [second && field(entry, second, 'title'), field(entry, 'location', 'where')]].filter(r => r.some(Boolean));
      return `<div class="entry"${at('entry', entry.id)}><div class="head">${rows.map(([a, b]) => `<div class="row">${a || '<span></span>'}${b}</div>`).join('')}</div>${bullets(entry.bullets, entry.id)}</div>`;
    }).join('');
    return `<section${at('section', section.id)}>${text('h2', '', 'field', `${section.id}.title`, section.title)}${lines}${list}${entries}</section>`;
  }).join('');
  return `<main class="page">${head}${sections}</main>`;
}

export function documentHtml(doc, profile) {
  const title = `${profile.name || 'Resume'}${doc.kind === 'letter' ? ', cover letter' : ', resume'}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${documentCss(doc.format)}</style></head><body>${documentBody(doc, profile)}</body></html>`;
}
// What the page would show right now, contact details included. A PDF is current only while
// this still matches the value it was rendered from.
export const renderHash = (doc, profile) => digest(documentHtml(doc, profile));

export function documentText(doc, profile) {
  const head = [profile.name, contactParts(profile).join(' | '), ''];
  if (doc.kind === 'letter') return [...head, doc.greeting, '', ...visible(doc.paragraphs).flatMap(n => [stripInlineMarks(n.text), '']), doc.closing, profile.name].join('\n').trim();
  const out = [...head];
  for (const s of shownSections(doc)) {
    out.push(s.title.toUpperCase());
    for (const n of s.lines) out.push(`${n.group ? `${n.group}: ` : ''}${stripInlineMarks(n.text)}`);
    for (const e of s.entries) { out.push([e.title, e.org, e.location, e.dates].filter(Boolean).join(' | ')); for (const b of e.bullets) out.push(`- ${stripInlineMarks(b.text)}`); }
    out.push('');
  }
  return out.join('\n').trim();
}
