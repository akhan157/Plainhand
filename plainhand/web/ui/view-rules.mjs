// Small pure rules the pages share, kept import-free so Node tests can run them.

// A long question or label cut at a word boundary, with a sign that it was cut. The
// caller keeps the full text for hover and screen readers (a title attribute).
export function clipWords(text, max = 240) {
  const full = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (full.length <= max) return full;
  const cut = full.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.\-–—]+$/, '') + '…';
}

// A role sheet (the modal panel below 1280px) belongs to the page it was opened on:
// moving to another page closes it, so Tab starts on the new page, not inside the sheet.
export const panelAfterNavigation = (focus, view, nextView, docked) => !focus || docked || view === nextView ? focus : null;
