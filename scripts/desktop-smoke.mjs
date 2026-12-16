import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();
const nav = () => page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
try {
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:4320/?quality=low', { waitUntil: 'networkidle' });
  const before = await nav();
  await page.getByRole('button', { name: 'Open treasure chart' }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.keyboard.down('w');
  await page.waitForFunction(z => {
    const canvas = document.querySelector('.world');
    return canvas && JSON.parse(canvas.dataset.navigation).z < z - 1;
  }, before.z, { timeout: 10000 });
  const moved = await nav();
  await page.keyboard.up('w');
  assert.ok(moved.z < before.z - 1, 'keyboard sails after dismissing a dialog');
  await page.keyboard.down('a');
  await page.waitForFunction(heading => {
    const canvas = document.querySelector('.world');
    return canvas && JSON.parse(canvas.dataset.navigation).heading < heading;
  }, moved.heading, { timeout: 10000 });
  await page.keyboard.up('a');
  assert.ok((await nav()).heading < moved.heading, 'keyboard turns the boat');
  await page.waitForTimeout(1800);
  const stopped = await nav();
  await page.waitForTimeout(600);
  assert.ok(Math.hypot((await nav()).x - stopped.x, (await nav()).z - stopped.z) < .1, 'released controls stop');
  const forward = page.getByRole('button', { name: 'Move forward' });
  const bounds = await forward.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  assert.ok(Math.hypot((await nav()).x - stopped.x, (await nav()).z - stopped.z) > .3, 'pointer control moves while held');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Voyage paused' }).waitFor();
  console.log('Desktop hold-to-move, pointer controls, release, turning and pause passed');
} finally {
  await context.close();
  await browser.close();
}
