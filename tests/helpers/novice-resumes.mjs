// The fictional resumes from the novice audit (tests/fixtures/novice-resumes/), as the files a
// person would actually pick: a text PDF, a two-column PDF, a photo, a scanned PDF, a Word file.
// Everything is rendered at test time, so no PDF or picture is committed.
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';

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
