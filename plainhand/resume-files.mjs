// Which resume files Plainhand can import, and what to tell a person whose file it cannot.
// Shared by the local app and the hosted one. Messages say what to do next in plain words:
// no jargon, no "agent", no dead end.

export const RESUME_PICKER = '.pdf,.docx,.md,.txt,.png,.jpg,.jpeg';
export const RESUME_LABEL = 'a PDF, Word (.docx), photo or text file';

// Magic bytes, so a file's name is never the only thing believed.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
export const isPdfBytes = bytes => bytes.subarray(0, 5).toString('latin1') === '%PDF-';
export const isPngBytes = bytes => bytes.subarray(0, 4).equals(PNG);
export const isJpegBytes = bytes => bytes.subarray(0, 3).equals(JPEG);
export const isZipBytes = bytes => bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

const SAVE_AS = 'Open it in Word or Google Docs, choose File → Save As (in Google Docs, File → Download), and pick PDF or Word (.docx). Then import that file.';
const UNSUPPORTED = {
  doc: `Plainhand can't read old Word (.doc) files. In Word, choose File → Save As, pick "Word Document (.docx)" or "PDF", then import that file.`,
  pages: `Plainhand can't read Apple Pages files. In Pages, choose File → Export To → PDF (or Word), then import that file.`,
  rtf: `Plainhand can't read .rtf files. ${SAVE_AS}`,
  odt: `Plainhand can't read .odt files. In LibreOffice, choose File → Export as PDF, then import that file.`,
  heic: `Plainhand can't read .heic photos. On a Mac, open it in Preview and choose File → Export, then pick JPEG or PNG. On an iPhone, take a screenshot of the resume instead. Then import that picture.`,
  heif: `Plainhand can't read .heif photos. On a Mac, open it in Preview and choose File → Export, then pick JPEG or PNG. Then import that picture.`,
  webp: `Plainhand can't read .webp pictures. Save it as a .png or .jpg first (any image app can do this), then import that.`,
  gif: `Plainhand can't read .gif pictures. Save it as a .png or .jpg first, then import that.`,
  tif: `Plainhand can't read .tif pictures. Save it as a .png or .jpg first, then import that.`,
  tiff: `Plainhand can't read .tif pictures. Save it as a .png or .jpg first, then import that.`,
  bmp: `Plainhand can't read .bmp pictures. Save it as a .png or .jpg first, then import that.`,
};

// { kind: 'pdf' | 'docx' | 'image' | 'text' } for a file Plainhand reads; throws a plain
// Error for one it cannot.
export function classifyResumeFile(name) {
  const extension = /\.([A-Za-z0-9]+)$/.exec(String(name || ''))?.[1]?.toLowerCase() || '';
  if (extension === 'pdf') return { kind: 'pdf' };
  if (extension === 'docx') return { kind: 'docx' };
  if (['txt', 'md', 'markdown'].includes(extension)) return { kind: 'text' };
  if (['png', 'jpg', 'jpeg'].includes(extension)) return { kind: 'image', type: extension === 'png' ? 'png' : 'jpg' };
  if (UNSUPPORTED[extension]) throw new Error(UNSUPPORTED[extension]);
  throw new Error(`Plainhand can't read this kind of file. Import ${RESUME_LABEL}. ${SAVE_AS}`);
}

// What to say when a scan or photo cannot be read for the person, by why.
export const SCAN_HELP = {
  // No AI that can read it.
  noClaude: `This looks like a scan or a photo, so there's no text in it to copy. Plainhand reads these with Claude, and Claude isn't connected yet. Connect Claude on the Connections page and import the file again. Or open the file in Google Docs (File → Open → Upload; it reads the text for you), then download it as a PDF or Word file and import that.`,
  // The connected AI is not Claude.
  otherAi: `This looks like a scan or a photo, so there's no text in it to copy. Plainhand reads these with Claude, which isn't the AI you connected. Open the file in Google Docs (File → Open → Upload; it reads the text for you), then download it as a PDF or Word file and import that. Or type the main parts into the box below.`,
  // Hosted website.
};
