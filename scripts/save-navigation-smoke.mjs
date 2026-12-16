import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 844, height: 390 } });
const page = await context.newPage();
const nav = () => page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
const oldSave = {
  version: 1, mode: 'sea', position: { x: -55, z: -230 }, boat: { x: -55, z: -230 },
  heading: 0, speed: 5, sailing: true, trim: 1, island: null, hull: 81, cargo: 80, bank: 50,
  found: [], vaultFound: false, sailUpgrade: 0, hullUpgrade: 0, voyage: 1, muted: false, reducedMotion: false,
};
async function seed(save) {
  await page.evaluate(value => new Promise((resolve, reject) => {
    const request = indexedDB.open('tidebound-treasure-coast-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction('voyage', 'readwrite');
      tx.objectStore('voyage').put(value, 'current');
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), save);
}
try {
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:4320/?quality=low', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.waitForTimeout(500);
  await seed(oldSave);
  await page.reload({ waitUntil: 'networkidle' });
  const resolved = await nav();
  assert.ok(Math.hypot(resolved.x + 55, resolved.z + 230) > 22, 'old inside-island save is moved clear');
  assert.equal(await page.locator('#hull').count(), 0);
  assert.equal(await page.locator('#bank').textContent(), '50');
  assert.equal(await page.locator('#cargo').textContent(), '80');
  assert.equal(resolved.speed, 0);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.waitForTimeout(500);
  const distant = { ...oldSave, hull: 0, hullUpgrade: 1, position: { x: -80, z: -225 }, boat: { x: -80, z: -225 } };
  await seed(distant);
  await page.reload({ waitUntil: 'networkidle' });
  const shown = Number((await page.locator('#direction').textContent()).match(/(\d+) m/)[1]);
  assert.ok(shown < Math.hypot(-80, -225 - 12) - 12, 'guidance targets nearer shoreline rather than the fixed beach');
  assert.equal(await page.locator('#bank').textContent(), '190', 'retired hull upgrade is refunded');
  assert.equal(await page.locator('#cargo').textContent(), '80');
  await page.keyboard.down('w');
  await page.waitForFunction(() => JSON.parse(document.querySelector('.world').dataset.navigation).speed > .5);
  await page.keyboard.up('w');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.waitForFunction(() => new Promise(resolve => {
    const request = indexedDB.open('tidebound-treasure-coast-v1');
    request.onsuccess = () => {
      const read = request.result.transaction('voyage').objectStore('voyage').get('current');
      read.onsuccess = () => { request.result.close(); resolve(!('hullUpgrade' in read.result)); };
    };
  }));
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(await page.locator('#bank').textContent(), '190', 'reloading does not refund twice');
  console.log('Legacy clearance, treasure, one-time refund, sailing and nearest-shore guidance passed.');
} finally {
  await context.close();
  await browser.close();
}
