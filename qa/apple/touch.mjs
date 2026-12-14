import { Origin, Pointer } from 'selenium-webdriver/lib/input.js';

// On iOS 26.5 Element Click landed on a paragraph after the center hit test
// found the button. Send a single touch at the point we actually verified.
export function tapAt(driver, point, offset = { x: 0, y: 0 }) {
  if (!point?.ready) throw new Error('Cannot tap an unverified button');
  const finger = new Pointer('finger', Pointer.Type.TOUCH);
  return driver.actions().insert(finger,
    finger.move({ origin: Origin.VIEWPORT, x: point.x + offset.x, y: point.y + offset.y, duration: 0 }),
    finger.press(), { type: 'pause', duration: 80 }, finger.release(),
  ).perform();
}

// SafariDriver's viewport origin can differ from DOM client coordinates.
// Measure on an inert surface before touching any app control. Never infer
// success from calibration: the real button must still receive a native tap.
export function installProbe() {
  const surface = document.createElement('button');
  surface.type = 'button';
  surface.id = 'qa-touch-probe';
  surface.style.cssText = 'all:initial;position:fixed;width:100%;height:100%;inset:0;z-index:2147483647;pointer-events:auto;touch-action:none';
  // A delayed compatibility click can otherwise land on the app after removal.
  surface.addEventListener('click', event => {
    event.stopPropagation();
    event.preventDefault();
    surface.dataset.point = JSON.stringify({ x: event.clientX, y: event.clientY });
  }, { once: true });
  document.body.append(surface);
  const viewport = window.visualViewport;
  const x = Math.floor(viewport ? viewport.offsetLeft + viewport.width / 2 : innerWidth / 2);
  const y = Math.floor(viewport ? viewport.offsetTop + viewport.height / 2 : innerHeight / 2);
  return { x, y, ready: document.elementFromPoint(x, y) === surface };
}

export function readProbe() {
  const raw = document.getElementById('qa-touch-probe')?.dataset.point;
  return raw ? JSON.parse(raw) : null;
}

export function removeProbe() {
  document.getElementById('qa-touch-probe')?.remove();
}

export function touchOffset(sent, received) {
  const x = Math.round(sent.x - received.x), y = Math.round(sent.y - received.y);
  if (!(Math.abs(x) <= 100 && Math.abs(y) <= 100)) throw new Error('Invalid Safari touch calibration');
  return { x, y };
}

export async function calibrateTouch(driver) {
  const sent = await driver.executeScript(installProbe);
  try {
    await tapAt(driver, sent);
    const received = await driver.wait(() => driver.executeScript(readProbe), 10000, 'Waiting for calibration click');
    return touchOffset(sent, received);
  } finally {
    await driver.executeScript(removeProbe);
  }
}
