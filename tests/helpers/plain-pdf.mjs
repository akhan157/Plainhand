// A print renderer with no browser: enough of a real PDF to measure pages, overflow and
// text with the same code that reads the shipping renderer's output. Page size, margins,
// type size, line height and spacing come from the document's own CSS, so "Fit to 1 page"
// is exercised for real. The Electron renderer is covered by desktop/test and the smoke run.
const decode = s => s.replace(/&(amp|lt|gt|quot);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[n]);
const pdfText = s => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u00b7/g, '|').replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '\\$&');

export async function plainPdf(html) {
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1], body = html.match(/<body>([\s\S]*)<\/body>/)[1];
  const page = css.match(/@page\{size:([\d.]+)in ([\d.]+)in;margin:([\d.]+)in ([\d.]+)in ([\d.]+)in ([\d.]+)in\}/).slice(1).map(Number);
  const [w, h, top, right, bottom, left] = page.map(n => n * 72), size = Number(css.match(/font-size:([\d.]+)pt;line-height/)[1]), lead = size * Number(css.match(/line-height:([\d.]+);color/)[1]);
  const gap = tag => Number(css.match(new RegExp(`${tag}\\{[^}]*?margin(?:-top)?:([\\d.]+)pt`))?.[1] || 0), gaps = { h2: gap('h2'), entry: gap('\\.entry') };
  const chars = Math.floor((w - left - right) / (size * 0.5)), rows = [];
  for (const m of body.replace(/<div class="row">([\s\S]*?)<\/div>/g, (_, inner) => `<p>${inner.replace(/<\/span><span/g, '</span>    <span')}</p>`).replace(/<div class="entry"/g, '<p data-gap></p>$&').matchAll(/<(h1|h2|li|p|div class="contact")([^>]*)>([\s\S]*?)<\/(?:h1|h2|li|p|div)>/g)) {
    if (m[2].includes('data-gap')) { rows.push({ gap: gaps.entry }); continue; }
    if (m[1] === 'h2') rows.push({ gap: gaps.h2 });
    const text = decode(m[3].replace(/<[^>]+>/g, '')).replace(/ {5,}/g, '    ').trim();
    let line = m[1] === 'li' ? '- ' : '';
    for (const word of text.split(' ')) { if (line.length + word.length + 1 > chars) { rows.push({ text: line }); line = ''; } line += (line && !line.endsWith(' ') ? ' ' : '') + word; }
    if (line.trim()) rows.push({ text: line });
  }
  const pages = [[]]; let y = h - top - size;
  for (const row of rows) { if (row.gap !== undefined) { y -= row.gap; continue; } if (y < bottom) { pages.push([]); y = h - top - size; } pages.at(-1).push(`BT /F1 ${size} Tf ${left.toFixed(1)} ${y.toFixed(1)} Td (${pdfText(row.text)}) Tj ET`); y -= lead; }
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  for (const [i, ops] of pages.entries()) { const stream = ops.join('\n'); objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`); }
  let out = '%PDF-1.4\n'; const at = objects.map((o, i) => { const pos = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return pos; }), xref = out.length;
  return Buffer.from(`${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`, 'latin1');
}
