// The text of an uploaded resume: PDF, Word or plain text.
import { UserError } from '../workspace.mjs';
import { pdfjsText } from './pdf-text.mjs';
import { docxText } from './docx-text.mjs';

export async function readText(name, bytes) {
  try {
    if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return await pdfjsText(bytes, { maxPages: 20 });
    if (bytes.subarray(0, 2).toString('latin1') === 'PK' || bytes.readUInt32BE?.(0) === 0xD0CF11E0) return await docxText(bytes);
  } catch (error) { throw new UserError(error.message); }
  if (/\.(?:txt|md|markdown|text)$/i.test(name || '') && !bytes.includes(0)) return bytes.toString('utf8').replace(/^\uFEFF/, '');
  throw new UserError('Choose a PDF, Word (.docx) or plain text file.');
}
