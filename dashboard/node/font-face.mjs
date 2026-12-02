// The dashboard ships without the optional Iosevka font files. Both the static
// build and the local server remove @font-face sources whose files are not on
// disk, so the browser never requests a 404; the font stacks below them still
// resolve to the system fallbacks.
//
// Each url(...) source in a `src:` list is judged on its own: a missing local
// file is removed, while present local files, local(...) faces and remote or
// data: fallbacks stay. A block is dropped only when no usable source remains.
// Comments and quoted strings are skipped while scanning, so `/* @font-face */`
// or a `)` inside a quoted url never confuse the parser.

// Index just past the comment starting at `i` ("/*"), or past the end of input.
function skipComment(css, i) {
  const end = css.indexOf('*/', i + 2);
  return end < 0 ? css.length : end + 2;
}

// Index just past the quoted string starting at `i`, honoring backslash escapes.
function skipString(css, i) {
  const quote = css[i];
  for (let j = i + 1; j < css.length; j += 1) {
    if (css[j] === '\\') { j += 1; continue; }
    if (css[j] === quote || css[j] === '\n') return j + 1;
  }
  return css.length;
}

function skipSpaceAndComments(css, i) {
  while (i < css.length) {
    if (/\s/.test(css[i])) i += 1;
    else if (css.startsWith('/*', i)) i = skipComment(css, i);
    else break;
  }
  return i;
}

// Index of the "}" closing the block whose "{" is at `open`, or -1.
function closingBrace(css, open) {
  let depth = 0;
  for (let i = open; i < css.length;) {
    const c = css[i];
    if (c === '"' || c === "'") { i = skipString(css, i); continue; }
    if (css.startsWith('/*', i)) { i = skipComment(css, i); continue; }
    if (c === '{') depth += 1;
    else if (c === '}' && --depth === 0) return i;
    i += 1;
  }
  return -1;
}

// Every @font-face block as { start, open, close, end }: `open`/`close` are the
// braces, `end` also covers trailing whitespace (dropped with the block).
export function findFontFaces(css) {
  const blocks = [];
  for (let i = 0; i < css.length;) {
    const c = css[i];
    if (c === '"' || c === "'") { i = skipString(css, i); continue; }
    if (css.startsWith('/*', i)) { i = skipComment(css, i); continue; }
    if (c === '@' && css.slice(i, i + 10).toLowerCase() === '@font-face' && !/[\w-]/.test(css[i + 10] || '')) {
      const open = skipSpaceAndComments(css, i + 10);
      if (css[open] === '{') {
        const close = closingBrace(css, open);
        if (close < 0) break;
        let end = close + 1;
        while (end < css.length && /\s/.test(css[end])) end += 1;
        blocks.push({ start: i, open, close, end });
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return blocks;
}

// Splits `text` on `separator` outside strings, comments and parentheses. Each
// part keeps its exact source text so unchanged parts can be reassembled as-is.
function splitTop(text, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"' || c === "'") { i = skipString(text, i); continue; }
    if (text.startsWith('/*', i)) { i = skipComment(text, i); continue; }
    if (c === '(') depth += 1;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === separator && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
    i += 1;
  }
  parts.push(text.slice(start));
  return parts;
}

const stripComments = text => {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"' || c === "'") { const end = skipString(text, i); out += text.slice(i, end); i = end; continue; }
    if (text.startsWith('/*', i)) { i = skipComment(text, i); out += ' '; continue; }
    out += c;
    i += 1;
  }
  return out;
};

function unescapeCss(value) {
  return value.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/gs, (_, hex, ch) => (hex ? String.fromCodePoint(parseInt(hex, 16) || 0xfffd) : ch));
}

// The url inside one `src` item, or null when the item has no url(...) (for
// example local("Iosevka")).
export function sourceUrl(item) {
  const text = stripComments(item);
  const match = /url\(\s*/i.exec(text);
  if (!match) return null;
  let i = match.index + match[0].length;
  if (text[i] === '"' || text[i] === "'") {
    const end = skipString(text, i);
    return unescapeCss(text.slice(i + 1, end - 1));
  }
  const close = text.indexOf(')', i);
  return unescapeCss(text.slice(i, close < 0 ? text.length : close).trim());
}

// How a font url is served: { remote: true } for http(s), protocol-relative,
// data: and other absolute urls; { pathname } for a same-origin path (relative
// urls resolve against the stylesheet's path); null when the url cannot be parsed.
export function classifyFontUrl(ref, stylesheetPath = '/') {
  const value = String(ref || '').trim();
  if (!value) return null;
  if (value.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(value)) return { remote: true };
  try {
    const base = new URL(stylesheetPath.startsWith('/') ? stylesheetPath : `/${stylesheetPath}`, 'http://localhost');
    const url = new URL(value, base);
    if (url.origin !== 'http://localhost') return { remote: true };
    return { pathname: url.pathname };
  } catch {
    return null;
  }
}

// The file name under fonts/ that a same-origin font path names (/file/fonts/x
// or /assets/fonts/x), or null.
export function fontFileName(pathname) {
  const match = /^\/(?:file|assets)\/fonts\/(.+)$/.exec(pathname || '');
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

// Rewrites one @font-face body, or returns null when no usable source remains.
async function filterBody(body, isUsable) {
  const declarations = splitTop(body, ';');
  let sources = 0;
  let changed = false;
  const kept = [];
  for (const declaration of declarations) {
    const colon = splitTop(declaration, ':');
    const property = stripComments(colon[0]).trim().toLowerCase();
    if (colon.length < 2 || property !== 'src') { kept.push(declaration); continue; }
    const head = declaration.slice(0, colon[0].length + 1);
    const items = splitTop(declaration.slice(head.length), ',');
    const usable = [];
    for (const item of items) {
      if (!stripComments(item).trim()) continue;
      const url = sourceUrl(item);
      if (url === null || await isUsable(url)) usable.push(item);
    }
    if (usable.length === items.length) { kept.push(declaration); sources += usable.length; continue; }
    changed = true;
    if (!usable.length) continue;
    sources += usable.length;
    const trailing = /\s*$/.exec(items[items.length - 1])[0];
    kept.push(`${head}${usable.map((item, index) => (index === 0 ? item.replace(/\s+$/, '') : ` ${item.trim()}`)).join(',')}${trailing}`);
  }
  if (!sources) return null;
  return changed ? kept.join(';') : body;
}

// Removes unavailable sources from every @font-face block. `isUsable(url)` may be
// async; it decides only url(...) sources (local(...) faces are always kept).
export async function filterFontFaces(css, isUsable) {
  const blocks = findFontFaces(css);
  if (!blocks.length) return css;
  let out = '';
  let last = 0;
  for (const block of blocks) {
    out += css.slice(last, block.start);
    const body = await filterBody(css.slice(block.open + 1, block.close), isUsable);
    if (body !== null) out += css.slice(block.start, block.open + 1) + body + css.slice(block.close, block.end);
    last = block.end;
  }
  return out + css.slice(last);
}

// Shared per-source rule: remote and data: sources stay, unparseable ones go, and
// a same-origin path stays when `hasLocal(pathname)` resolves truthy.
export function filterFontFacesFor(css, { stylesheetPath = '/', hasLocal }) {
  return filterFontFaces(css, async url => {
    const target = classifyFontUrl(url, stylesheetPath);
    if (!target) return false;
    if (target.remote) return true;
    return Boolean(await hasLocal(target.pathname));
  });
}
