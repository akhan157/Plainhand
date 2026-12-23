// Lays the one long column out as real sheets, following the same rules the print engine
// uses: a line, bullet or paragraph is never split, and a heading stays with what follows.
export const GAP = 26, PX = 96;
export function paginate(doc, [, heightIn], margins) {
  const page = doc.querySelector('.page'); if (!page) return { pages: 1, overflow: 0 };
  const atoms = [...page.querySelectorAll('header, h2, .head, li, p')], height = heightIn * PX, top = margins.top * PX, bottom = margins.bottom * PX;
  for (const a of atoms) if (a.dataset.pushed) { a.style.marginTop = ''; delete a.dataset.pushed; }
  const origin = page.getBoundingClientRect().top, rect = a => { const r = a.getBoundingClientRect(); return { top: r.top - origin, bottom: r.bottom - origin }; };
  let sheet = 0, first = 0, overflow = 0;
  for (let i = 0; i < atoms.length; i++) {
    if (rect(atoms[i]).bottom > sheet * (height + GAP) + height - bottom + 0.5) {
      let start = i; while (start > first && atoms[start - 1].matches('h2, .head')) start--;
      if (start > first || i > first) {
        sheet++; const target = sheet * (height + GAP) + top, a = atoms[start];
        // Margins collapse through their parents, so settle on the real position.
        for (let n = 0; n < 4; n++) { const off = target - rect(a).top; if (Math.abs(off) < 0.25) break; a.style.marginTop = `${parseFloat(getComputedStyle(a).marginTop) + off}px`; a.dataset.pushed = '1'; }
        first = start; i = start;
      }
    }
    atoms[i].dataset.sheet = String(sheet);
  }
  for (const a of atoms) if (a.dataset.sheet !== '0') overflow += Math.max(1, Math.round(a.getBoundingClientRect().height / (parseFloat(getComputedStyle(a).lineHeight) || 16)));
  return { pages: sheet + 1, overflow };
}
