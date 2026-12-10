// Reads the text of a Word (.docx) resume with mammoth (BSD-2-Clause), which reads the
// file as data and never runs anything in it. Mammoth turns the document into simple HTML
// (paragraphs, lists, tables); this file turns that into the plain lines a resume is read
// from: one paragraph per line, bullets as "• ", a table row's cells side by side.
//
// Guards before mammoth sees the bytes: the file must be a zip, an old binary .doc or an
// encrypted file gets a plain "save it as .docx or PDF" message, and the zip's own list of
// part sizes is added up so a small file that inflates to gigabytes (a zip bomb) is refused
// without being opened.

export class DocxError extends Error {
  constructor(code, message) { super(message); this.name = 'DocxError'; this.code = code; }
}

const MAX_ENTRIES = 3000;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
const HOW = 'Open it in Word, choose File → Save As → Word Document (.docx) or PDF, and import that.';
const NOT_DOCX = `This does not look like a Word (.docx) file. ${HOW}`;
const TOO_BIG = 'This Word file is too large to read. Save it as a PDF and import that.';

// Adds up the sizes the zip says its parts have, from its central directory.
function declaredSize(buffer) {
  if (buffer.length < 22) throw new DocxError('NOT_DOCX', NOT_DOCX);
  // An old .doc (or a password-protected Word file) is an OLE container, not a zip.
  if (buffer.readUInt32BE(0) === 0xD0CF11E0) throw new DocxError('OLE', `This Word file is saved in the old .doc format or is password protected. ${HOW}`);
  if (buffer.readUInt32LE(0) !== 0x04034b50) throw new DocxError('NOT_DOCX', NOT_DOCX);
  let eocd = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 65557); at--) if (buffer.readUInt32LE(at) === 0x06054b50) { eocd = at; break; }
  if (eocd < 0) throw new DocxError('NOT_DOCX', NOT_DOCX);
  const count = buffer.readUInt16LE(eocd + 10);
  let at = buffer.readUInt32LE(eocd + 16), total = 0;
  if (count === 0xffff || at === 0xffffffff || count > MAX_ENTRIES) throw new DocxError('TOO_BIG', TOO_BIG);
  for (let i = 0; i < count; i++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) throw new DocxError('NOT_DOCX', NOT_DOCX);
    total += buffer.readUInt32LE(at + 24);
    at += 46 + buffer.readUInt16LE(at + 28) + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return total;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = text => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? match;
  const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
  try { return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''; } catch { return ''; }
});

// Mammoth's HTML as plain lines. The HTML is read token by token (a tag, or text between tags);
// text is decoded once and never put back into markup. A table row whose cells are each a
// single short line (a job title and its dates) is one line, the cells apart by spaces; a row
// of longer cells (a sidebar beside a main column) is read cell by cell.
const BLOCK_END = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'div', 'table']);
export function htmlToLines(html) {
  const out = [];
  let line = '', cell = null, row = null;
  const flush = () => { const text = line.replace(/[ \t]+$/g, '').replace(/^[ \t]+/, ''); line = ''; if (text) (cell ? cell : out).push(text); };
  for (const token of String(html ?? '').split(/(<[^<>]*>)/)) {
    if (!token) continue;
    if (!token.startsWith('<')) { line += decode(token); continue; }
    const match = /^<(\/?)([a-z][a-z0-9]*)/i.exec(token);
    if (!match) continue;
    const closing = match[1] === '/', name = match[2].toLowerCase();
    if (name === 'br') { flush(); continue; }
    if (name === 'li' && !closing) { flush(); line += '• '; continue; }
    if (name === 'tr') {
      if (!closing) { flush(); row = []; continue; }
      flush();
      if (row?.length > 1 && row.every(lines => lines.length <= 1)) out.push(row.map(lines => lines[0] || '').filter(Boolean).join('    '));
      else for (const lines of row || []) out.push(...lines);
      row = null; continue;
    }
    if ((name === 'td' || name === 'th') && row) {
      if (!closing) { flush(); cell = []; } else { flush(); row.push(cell); cell = null; }
      continue;
    }
    if (closing && BLOCK_END.has(name)) flush();
  }
  flush();
  return out.join('\n').trim();
}

// The text of a .docx file's bytes. Throws DocxError with a plain message.
export async function docxText(buffer) {
  if (declaredSize(buffer) > MAX_TOTAL_BYTES) throw new DocxError('TOO_BIG', TOO_BIG);
  // Loaded when a Word file is first imported, so starting Plainhand never pays for it.
  let mammoth;
  try { ({ default: mammoth } = await import('mammoth')); }
  catch { throw new DocxError('UNAVAILABLE', `Plainhand's Word reader is not installed here. Open it in Word, choose File → Save As → PDF, and import that.`); }
  let result;
  // Pictures (a photo, a logo) are skipped: they carry no text and can be large.
  try { result = await mammoth.convertToHtml({ buffer }, { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) }); }
  catch (error) {
    // Mammoth names a missing main part when the zip is not a Word document.
    if (/encrypt|password/i.test(error?.message)) throw new DocxError('ENCRYPTED', `This Word file is password protected. Remove the password in Word, or save a copy as PDF, and import that.`);
    throw new DocxError('NOT_DOCX', NOT_DOCX);
  }
  return htmlToLines(result.value);
}
