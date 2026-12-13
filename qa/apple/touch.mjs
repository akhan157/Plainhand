import { Origin, Pointer } from 'selenium-webdriver/lib/input.js';

// On iOS 26.5 Element Click landed on a paragraph after the center hit test
// found the button. Send a single touch at the point we actually verified.
export function tapAt(driver, point) {
  if (!point?.ready) throw new Error('Cannot tap an unverified button');
  const finger = new Pointer('finger', Pointer.Type.TOUCH);
  return driver.actions().insert(finger,
    finger.move({ origin: Origin.VIEWPORT, x: point.x, y: point.y, duration: 0 }),
    finger.press(), { type: 'pause', duration: 80 }, finger.release(),
  ).perform();
}
