// These functions run in the page in both WebKit and SafariDriver.
export function centerButton(button) {
  button.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
}

export function buttonTarget(button) {
  const rect = button.getBoundingClientRect();
  const x = Math.floor(rect.left + rect.width / 2);
  const y = Math.floor(rect.top + rect.height / 2);
  const viewport = window.visualViewport;
  const hit = document.elementFromPoint(x, y);
  const inView = !viewport || (y >= viewport.offsetTop && y < viewport.offsetTop + viewport.height &&
    x >= viewport.offsetLeft && x < viewport.offsetLeft + viewport.width);
  return { x, y, ready: inView && !button.disabled && !!hit && button.contains(hit), hit: hit?.tagName || '' };
}
