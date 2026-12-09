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

// Mammoth's HTML as plain lines. A table row whose cells are each a single short line (a job title
// and its dates) is one line, the cells apart by spaces; a row of longer cells (a sidebar beside a
// main column) is read cell by cell.
const plain = fragment => decode(String(fragment)
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<li[^>]*>/gi, '\n• ')
  .replace(/<\/(?:p|h[1-6]|li|ul|ol|div)>/gi, '\n')
  .replace(/<[^>]+>/g, ''));
const linesIn = fragment => plain(fragment).split('\n').map(line => line.replace(/[ \t]+$/g, '').replace(/^[ \t]+/, '')).filter(Boolean);
export function htmlToLines(html) {
  const withRows = String(html ?? '').replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (row, inner) => {
    const cells = [...inner.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell => linesIn(cell[1]));
    if (cells.length > 1 && cells.every(lines => lines.length <= 1)) return `<p>${cells.map(lines => lines[0] || '').filter(Boolean).join('    ').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`;
    return cells.map(lines => lines.map(line => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('')).join('<p></p>');
  });
  return linesIn(withRows.replace(/<\/?(?:table|tbody|thead)[^>]*>/gi, '')).join('\n').trim();
}

// The text of a .docx file's bytes. Throws DocxError with a plain message.
export async function docxText(buffer) {
  if (declaredSize(buffer) > MAX_TOTAL_BYTES) throw new DocxError('TOO_BIG', TOO_BIG);
  // Loaded when a Word file is first imported, so starting Plainhand never pays for it.
  let mammoth;
  try { ({ default: mammoth } = await import('mammoth')); }
  catch { throw new DocxError('UNAVAILABLE', `Plainhand's Word reader is not installed here. ${HOW}`); }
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
