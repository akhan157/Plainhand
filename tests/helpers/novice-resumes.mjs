// The fictional resumes from the novice audit (tests/fixtures/novice-resumes/), as the files a
// person would actually pick: a text PDF, a two-column PDF, a photo, a scanned PDF, a Word file.
// Everything is rendered at test time, so no PDF or picture is committed.
import { readFileSync } from 'node:fs';
import { deflateRawSync, deflateSync } from 'node:zlib';

const dir = new URL('../fixtures/novice-resumes/', import.meta.url);
export const fixtureHtml = name => readFileSync(new URL(`${name}.html`, dir), 'utf8');
export const fixtureBytes = name => readFileSync(new URL(name, dir));

export const NAMES = {
  newGrad: '01-maya-okafor-newgrad',
  gaps: '03-priya-raman-gaps',
  twoColumn: '04-jordan-ellis-twocolumn',
  scanned: '06-lena-fischer-scanned',
  nonUs: '07-aarav-mehta-nonus',
  long: '08-helena-voss-long',
};

export async function pdfFromHtml(browser, html) {
  const page = await browser.newPage();
  try { await page.setContent(html); return await page.pdf({ format: 'Letter', printBackground: true, margin: { top: '0.6in', bottom: '0.6in', left: '0.7in', right: '0.7in' } }); } finally { await page.close(); }
}

// A picture of the page, as a phone camera or a scanner would give: no text in it.
export async function pictureFromHtml(browser, html, type = 'png') {
  const page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
  try { await page.setContent(html); return await page.screenshot({ type: type === 'png' ? 'png' : 'jpeg', ...(type === 'png' ? {} : { quality: 80 }) }); } finally { await page.close(); }
}

// A PDF whose only content is that picture: what a scanner produces.
export async function scannedPdfFromHtml(browser, html) {
  const png = await pictureFromHtml(browser, html, 'png');
  const page = await browser.newPage();
  try {
    await page.setContent(`<body style="margin:0"><img src="data:image/png;base64,${png.toString('base64')}" style="width:100%"></body>`);
    return await page.pdf({ format: 'Letter', printBackground: true });
  } finally { await page.close(); }
}

// A minimal zip with the given entries, deflated: enough to build a .docx for the reader.
export function zip(entries) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const locals = [], central = [];
  let offset = 0;
  for (const [name, content, declared] of entries) {
    const data = Buffer.from(content), packed = deflateRawSync(data), nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc(data), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(8, 10);
    head.writeUInt32LE(crc(data), 16); head.writeUInt32LE(packed.length, 20); head.writeUInt32LE(declared ?? data.length, 24); head.writeUInt16LE(nameBytes.length, 28); head.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed); central.push(head, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// A .docx with one paragraph per line (a line starting "• " is a list item) and, optionally, a
// two-cell table row for each [left, right] pair.
export function makeDocx(lines, { declared } = {}) {
  const paragraph = line => `<w:p><w:r><w:t xml:space="preserve">${xml(line)}</w:t></w:r></w:p>`;
  const body = lines.map(line => Array.isArray(line)
    ? `<w:tbl><w:tr>${line.map(cell => `<w:tc>${paragraph(cell)}</w:tc>`).join('')}</w:tr></w:tbl>`
    : paragraph(line)).join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', document, declared],
  ]);
}

// A picture-only PDF built byte by byte (no browser): one grey picture per page, each page
// with its own bar. Pages listed in `broken` carry an image stream that is not valid data,
// as a damaged scan file would.
export function picturePdf(pages, broken = []) {
  const objects = [];
  const add = body => { objects.push(body); return objects.length; };
  const catalog = add(null), pagesId = add(null);
  const kids = [];
  for (let n = 1; n <= pages; n++) {
    const w = 400, h = 520, raw = Buffer.alloc(w * h, 255);
    for (let y = 40 + n * 10; y < 60 + n * 10; y++) for (let x = 40; x < 360; x++) raw[y * w + x] = 0;
    const data = broken.includes(n) ? Buffer.from('this is not a zlib stream at all, it is broken '.repeat(20)) : deflateSync(raw);
    const img = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]));
    const draw = Buffer.from(`q 612 0 0 792 0 0 cm /Im1 Do Q`);
    const content = add(Buffer.concat([Buffer.from(`<< /Length ${draw.length} >>\nstream\n`), draw, Buffer.from('\nendstream')]));
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 ${img} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${pages} >>`;
  const parts = [Buffer.from('%PDF-1.7\n')], offsets = [];
  let length = parts[0].length;
  objects.forEach((body, i) => { const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body), Buffer.from('\nendobj\n')]); offsets.push(length); parts.push(chunk); length += chunk.length; });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref)]);
}
