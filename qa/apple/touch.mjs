import { Origin, Pointer } from 'selenium-webdriver/lib/input.js';

// On iOS 26.5 Element Click landed on a paragraph after the center hit test
// found the button. Send a single touch at the point we actually verified.
export function tapAt(driver, point, offset = { x: 0, y: 0 }) {
  if (!point?.ready) throw new Error('Cannot tap an unverified button');
  const finger = new Pointer('finger', Pointer.Type.TOUCH);
  const actions = driver.actions();
  return actions.insert(finger,
    finger.move({ origin: Origin.VIEWPORT, x: point.x + offset.x, y: point.y + offset.y, duration: 0 }),
    finger.press(), finger.release(),
  ).perform().finally(() => actions.clear());
}

// SafariDriver's viewport origin can differ from DOM client coordinates.
// Measure on an inert surface before touching any app control. Never infer
// success from calibration: the real button must still receive a native tap.
export function installProbe() {
  const surface = document.createElement('button');
  surface.type = 'button';
  surface.id = 'qa-touch-probe';
  surface.style.cssText = 'all:initial;position:fixed;width:100%;height:100%;inset:0;z-index:2147483647;pointer-events:auto;touch-action:none';
  // Safari 26.5 delivered touchstart without touchend. Capture the contact
  // position and cancel the compatibility click before releasing the input.
  surface.addEventListener('touchcancel', () => { surface.dataset.cancelled = 'true'; });
  surface.addEventListener('touchstart', event => {
    event.preventDefault();
    const finger = event.changedTouches[0];
    if (finger && event.defaultPrevented) {
      surface.dataset.point = JSON.stringify({ x: finger.clientX, y: finger.clientY });
    }
  }, { passive: false });
  document.body.append(surface);
  const viewport = window.visualViewport;
  const x = Math.floor(viewport ? viewport.offsetLeft + viewport.width / 2 : innerWidth / 2);
  const y = Math.floor(viewport ? viewport.offsetTop + viewport.height / 2 : innerHeight / 2);
  return { x, y, ready: document.elementFromPoint(x, y) === surface };
}

export function readProbe() {
  const raw = document.getElementById('qa-touch-probe')?.dataset.point;
  if (document.getElementById('qa-touch-probe')?.dataset.cancelled) throw new Error('Calibration touch cancelled');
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
    const received = await driver.wait(() => driver.executeScript(readProbe), 45000, 'Waiting for calibration touchstart');
    return touchOffset(sent, received);
  } catch (error) {
    const events = await driver.executeScript(() => {
      const data = document.getElementById('qa-touch-probe')?.dataset;
      return { started: !!data?.point, cancelled: !!data?.cancelled };
    }).catch(() => null);
    console.log('Calibration gesture', { sent, events });
    throw error;
  } finally {
    await driver.executeScript(removeProbe);
  }
}

// Element Send Keys returned successfully on iOS 26.5 without entering the
// expected name. Use the focused control and the WebDriver keyboard source.
export async function typeFocused(driver, input, text, evidence = {}) {
  await driver.executeScript(el => {
    const counts = window.qaInput = { keydowns: 0, inputs: 0, trusted: 0 };
    el.addEventListener('keydown', () => counts.keydowns++);
    el.addEventListener('input', event => {
      counts.inputs++;
      if (event.isTrusted) counts.trusted++;
    });
  }, input);
  const send = async () => {
    const actions = driver.actions();
    try { await actions.sendKeys(text).perform(); }
    finally { await actions.clear(); }
  };
  await send();
  const entered = () => driver.executeScript((el, expected) =>
    window.qaInput.trusted > 0 && el.value === expected, input, text);
  try {
    await driver.wait(entered, 15000, 'Waiting for trusted keyboard input and the full name before reload');
    evidence.nameEntry = 'webdriver-keyboard';
    return;
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    // Only investigate a complete sequence of keydowns with zero edits.
    const unchanged = await driver.executeScript((el, count) =>
      document.activeElement === el && !el.value && window.qaInput.inputs === 0 &&
      window.qaInput.keydowns === count, input, text.length);
    if (!unchanged) throw error;
  }

  // Compare the driver with a plain input outside the app's component tree.
  const control = await driver.executeScript(() => {
    const field = document.createElement('input');
    field.style.cssText = 'position:fixed;top:25%;left:10%;z-index:2147483647;font-size:18px';
    field.dataset.keys = '0';
    field.onkeydown = () => { field.dataset.keys = String(Number(field.dataset.keys) + 1); };
    field.oninput = () => { field.dataset.edited = 'yes'; };
    document.body.append(field);
    field.focus({ preventScroll: true });
    return field;
  });
  try {
    await send();
    evidence.controlAlsoDroppedKeys = await driver.executeScript((field, count) =>
      document.activeElement === field && !field.value && !field.dataset.edited &&
      Number(field.dataset.keys) === count, control, text.length);
  } finally {
    await driver.executeScript((field, el) => {
      field.remove();
      el.focus({ preventScroll: true });
    }, control, input);
  }
  if (!evidence.controlAlsoDroppedKeys) throw new Error('Name entry failed only in Plainhand or the control was inconclusive');
  evidence.nameEntry = 'browser-insertText';
  const inserted = await driver.executeScript((el, value) =>
    document.activeElement === el && !el.value && !window.qaInput.inputs &&
    document.execCommand('insertText', false, value), input, text);
  if (!inserted) throw new Error('Safari refused the browser edit');
  await driver.wait(entered, 15000, 'Waiting for trusted input from the Safari edit');
}

// Only the informational guide may use Element Click after a dropped touch.
// Never replay a partial gesture, a missed target, or a changed page.
export function canUseElementClick(name, error, events, current, original) {
  return name === 'Add to iPhone Home Screen' && error.name === 'TimeoutError' &&
    Array.isArray(events) && events.length === 0 && current.ready &&
    current.x === original.x && current.y === original.y;
}

// SafariDriver lost both touch and Element Click after programmatic page
// scrolling. Move the actual viewport with a finger before tapping the guide.
export async function revealGuide(driver, button) {
  const positions = [];
  for (let i = 0; i < 6; i++) {
    const point = await driver.executeScript(el => {
      const v = window.visualViewport;
      const rect = el.getBoundingClientRect();
      return { y: rect.top + rect.height / 2 - v.offsetTop, height: v.height,
        x: Math.round(v.width * 0.85), scroll: window.scrollY };
    }, button);
    positions.push(point);
    if (point.y < point.height - 90 || positions.at(-2)?.scroll === point.scroll) break;
    const finger = new Pointer('finger', Pointer.Type.TOUCH);
    const actions = driver.actions();
    const move = (fraction, duration) => finger.move({ origin: Origin.VIEWPORT,
      x: point.x, y: Math.round(point.height * fraction), duration });
    try {
      await actions.insert(finger, move(0.75, 0), finger.press(), move(0.35, 550), finger.release()).perform();
    } catch (error) {
      // On success pointerUp already released the finger. SafariDriver hung
      // on a second release during scrolling in job 151405137727.
      await actions.clear().catch(() => {});
      throw error;
    }
    await driver.sleep(600);
  }
  return positions;
}
