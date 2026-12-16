import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
try {
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:4320/?quality=low', { waitUntil: 'networkidle' });
  const stick = await page.locator('#stick').boundingBox();
  assert.ok(stick);
  assert.equal(await page.locator('#lever').count(), 0);
  const a = { id: 1, x: stick.x + stick.width * 0.72, y: stick.y + stick.height * 0.24 };
  const b = { id: 2, x: 700, y: 430 };
  const before = await page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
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
} finally {
  await context.close();
  await browser.close();
}
