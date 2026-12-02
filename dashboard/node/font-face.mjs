// The dashboard ships without the optional Iosevka font files. Both the static
// build and the local server drop @font-face blocks whose fonts are not on disk,
// so the browser never requests a 404; the font stacks below them still resolve
// to the system fallbacks.
const FONT_FACE = /@font-face\s*\{[^}]*\}\s*/g;
const URL_REF = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

// The url(...) references inside one @font-face block.
export function fontFaceUrls(block) {
  return [...block.matchAll(URL_REF)].map(match => match[2].trim());
}

// Keep a block when `keep(urls, block)` resolves truthy; drop it otherwise.
export async function stripFontFaces(css, keep) {
  const blocks = css.match(FONT_FACE) || [];
  const decisions = new Map();
  for (const block of new Set(blocks)) decisions.set(block, Boolean(await keep(fontFaceUrls(block), block)));
  return css.replace(FONT_FACE, block => (decisions.get(block) ? block : ''));
}
