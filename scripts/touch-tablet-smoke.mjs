import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
async function open(width, height) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  const cdp = await page.context().newCDPSession(page);
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:4320/?quality=low', { waitUntil: 'networkidle' });
  return { page, cdp };
}
async function tablet() {
  const { page, cdp } = await open(1024, 768);
  const stick = await page.locator('#stick').boundingBox();
  assert.ok(stick);
  assert.equal(await page.locator('#lever').count(), 0);
  const origin = { id: 1, x: 270, y: 560 };
  const a = { ...origin, x: origin.x + 24, y: origin.y - 32 };
  const b = { id: 2, x: 700, y: 430 };
  const before = await page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
  const floating = await page.locator('#stick').boundingBox();
  assert.equal(floating.x + floating.width / 2, origin.x);
  assert.equal(floating.y + floating.height / 2, origin.y);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [a] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a, b] });
  await page.waitForTimeout(1000);
  const after = await page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
  assert.ok(after.heading > before.heading + 0.05, 'tablet helm steers with a second active touch');
  assert.ok(Math.hypot(after.x - before.x, after.z - before.z) > .3, 'tablet thumb movement travels while held');
  await page.screenshot({ path: 'test-artifacts/touch-tablet.png' });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  assert.match(await page.locator('.stick-thumb').getAttribute('style'), /translate\(-50%, -50%\)/, 'cancel centers helm');
  await page.waitForTimeout(1700);
  const stopped = await page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
  await page.waitForTimeout(500);
  const settled = await page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
  assert.ok(Math.hypot(settled.x - stopped.x, settled.z - stopped.z) < .1, 'cancel stops travel');
  console.log('Tablet thumb controls, concurrent touch and cancellation passed.');
  await page.close();
}

async function phone() {
  const { page, cdp } = await open(390, 844);
  const nav = () => page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
  const start = await nav();
  const stop = page.locator('#stop');
  const fast = page.locator('#fast');
  const cruise = async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 140, y: 740 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 140, y: 644 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await stop.waitFor();
  };
  await page.touchscreen.tap(70, 770);
  await page.waitForTimeout(350);
  assert.equal((await nav()).speed, 0, 'a tap does not start travel');
  await cruise();
  await page.waitForFunction(() => JSON.parse(document.querySelector('.world').dataset.navigation).speed > 4);
  assert.equal(await stop.innerText(), 'Stop');
  const swipe = async (x, y) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 95, y: 390 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await swipe(265, 395);
  await page.waitForFunction(h => JSON.parse(document.querySelector('.world').dataset.navigation).heading > h + 1.3, start.heading);
  const turned = await nav();
  assert.ok(turned.heading < start.heading + 1.8 && turned.speed > 0, 'short swipe steers while cruising');
  await fast.tap();
  await page.waitForFunction(() => JSON.parse(document.querySelector('.world').dataset.navigation).speed > 12);
  assert.equal(await fast.getAttribute('aria-pressed'), 'true');
  await stop.tap();
  await page.waitForFunction(() => JSON.parse(document.querySelector('.world').dataset.navigation).speed === 0);
  const braked = await nav();
  await page.waitForTimeout(350);
  assert.equal((await nav()).x, braked.x, 'Stop holds position without a finger on screen');
  assert.ok(await stop.isHidden());
  await cruise();
  await page.touchscreen.tap(150, 730);
  assert.ok(await stop.isHidden(), 'touching the movement area cancels cruise');
  await cruise();
  await page.locator('#pause').tap();
  await page.getByRole('button', { name: 'Resume voyage' }).tap();
  assert.ok(await stop.isHidden(), 'resume does not restart travel');
  console.log('Phone cruise lock, swipe steering, double speed, braking and pause passed.');
  await page.close();
}

async function crossing() {
  const { page, cdp } = await open(390, 844);
  const nav = () => page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
  const drag = y => cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 140, y }] });
  const hint = page.locator('#shore-hint');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 140, y: 740 }] });
  await drag(700);
  await hint.filter({ hasText: /to land/ }).waitFor();
  await page.locator('#minimap canvas[data-mode="land"]').waitFor();
  const landed = await nav();
  assert.equal(landed.heading, 0, 'landing keeps the approach heading');
  const stick = await page.locator('#stick').boundingBox();
  assert.equal(stick.x + stick.width / 2, 140);
  assert.equal(stick.y + stick.height / 2, 740);
  await drag(690);
  await page.waitForTimeout(850);
  assert.equal((await nav()).z, landed.z, 'held stick waits for center');
  await drag(740);
  await drag(780);
  await hint.filter({ hasText: /to board/ }).waitFor();
  await page.locator('#minimap canvas[data-mode="sea"]').waitFor();
  const aboard = await nav();
  assert.ok(Math.cos(aboard.heading) < 0, 'boarding faces away from the island');
  await drag(640);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
  assert.ok(await page.locator('#stop').isHidden(), 'crossing cannot arm cruise before centering');
  assert.equal((await nav()).z, aboard.z);
  console.log('Continuous thumb contact across landing and boarding passed.');
}

try {
  await tablet();
  await phone();
  await crossing();
} finally {
  await browser.close();
}
