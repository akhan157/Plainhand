export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export const paperCSS = `
.sheet *{box-sizing:border-box}
.sheet{box-sizing:border-box;position:relative;background:white;color:#172833;width:var(--width);height:var(--height);padding:var(--pad);font:var(--font)/var(--leading) Arial,sans-serif;overflow:hidden;text-align:left}
.sheet .window{width:100%;height:100%;overflow:clip}
.sheet .flow{height:100%;column-width:calc(var(--width) - 2 * var(--pad));column-gap:calc(2 * var(--pad));column-fill:auto;overflow-wrap:anywhere;white-space:pre-wrap;orphans:2;widows:2}
.sheet .who{font:bold 2.15em/1.15 Georgia,serif;letter-spacing:-.035em}
.sheet .contact{font-size:.89em;color:#405661;margin:5px 0 1.1em}
.sheet .row{position:relative;padding-bottom:var(--gap);min-height:1em}
.sheet .section{font-weight:bold;font-size:.88em;color:#135950;text-transform:uppercase;letter-spacing:.14em;border-bottom:1px solid #9cb7b6;padding:var(--gap) 0 3px;margin-bottom:var(--gap);break-after:avoid}
.sheet .heading{font-weight:bold;padding-top:4px;break-after:avoid}
.sheet .bullet{padding-left:1.25em}
.sheet .bullet:before{position:absolute;left:.24em;content:"•";color:#19564d}
.sheet [contenteditable]:is(:hover,:focus){outline:1px solid #63a89b;background:#ecf9f6}
.sheet [contenteditable]:empty:before{content:'Type here';color:#879395}
`
export function dimensions(layout) {
  const { size, font, leading, margin, density } = layout
  if (
    !['A4', 'Letter'].includes(size) ||
    [
      [font, 9, 16],
      [leading, 1.1, 2],
      [margin, 0.35, 1.5],
      [density, 0, 24],
    ].some(([n, min, max]) => !Number.isFinite(n) || n < min || n > max)
  )
    throw Error('Invalid page settings.')
  return size === 'Letter' ? ['8.5in', '11in'] : ['210mm', '297mm']
}
export function documentRows(items) {
  return items.flatMap((item) => {
    if (item.excluded) return []
    const children = documentRows(item.children)
    if (['section', 'heading'].includes(item.kind) && !children.length) return []
    return [item, ...children]
  })
}
export function sheet(packet, kind, contact, editable = false) {
  const layout = packet.layout[kind],
    [width, height] = dimensions(layout)
  const { font, leading, margin, density } = layout
  const { name, email, phone, location, links } = contact
  const details = [email, phone, location, links].filter(Boolean).map(esc).join('   ·   ')
  const rows = documentRows(packet[kind])
    .map(
      (n) =>
        `<div class="row ${esc(n.kind)}" data-id="${esc(n.id)}" ${editable ? 'contenteditable="plaintext-only" spellcheck="true"' : ''}>${esc(n.text)}</div>`,
    )
    .join('')
  return `<article class="sheet" style="--width:${width};--height:${height};--font:${font}pt;--leading:${leading};--gap:${density}px;--pad:${margin}in"><div class="window"><div class="flow"><div class="who">${esc(name)}</div><div class="contact">${details}</div>${rows}${kind === 'cover' ? `<div>${esc(name)}</div>` : ''}</div></div></article>`
}
// A column is one printable area. Both the studio and the printer move the same
// flow by a physical sheet width. Never estimate page breaks from character count.
export function measure(page) {
  const flow = page.querySelector('.flow')
  const width = parseFloat(getComputedStyle(page).width)
  const pages = Math.max(1, Math.ceil((flow.scrollWidth - flow.clientWidth - 1) / width) + 1)
  let lines = 0
  if (pages > 1) {
    const last = flow.lastElementChild
    const h =
      ((last.getClientRects()[last.getClientRects().length - 1]?.bottom - flow.getBoundingClientRect().top) *
        width) /
      page.getBoundingClientRect().width
    lines = Math.max(
      1,
      Math.ceil(((pages - 2) * flow.clientHeight + h) / parseFloat(getComputedStyle(flow).lineHeight)),
    )
  }
  return { pages, lines }
}
export function showPage(page, index) {
  page.querySelector('.flow').style.transform = `translateX(calc(-${index} * var(--width)))`
}
export function printHTML(packet, kind, contact) {
  const [w, h] = dimensions(packet.layout[kind])
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><style>@page{size:${w} ${h};margin:0}body{margin:0}.sheet{break-after:page}.sheet:last-child{break-after:auto}${paperCSS}</style>${sheet(packet, kind, contact)}`
}
export async function printPages(contents, html) {
  await contents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  const metrics = await contents.executeJavaScript(`(async()=>{
   await document.fonts.ready
   const page=document.querySelector('.sheet')
   const result=(${measure})(page)
   for(let i=1;i<result.pages;i++){
     const next=page.cloneNode(true)
     document.body.append(next)
     ;(${showPage})(next,i)
   }
   return result
 })()`)
  const bytes = await contents.printToPDF({
    preferCSSPageSize: true,
    printBackground: true,
    generateTaggedPDF: true,
  })
  return { bytes, ...metrics }
}
