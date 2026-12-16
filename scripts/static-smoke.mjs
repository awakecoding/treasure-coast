import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:4320';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  for (const prefix of ['/', '/treasure-coast/']) {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 } });
    const page = await context.newPage();
    const errors = [];
    const external = [];
    const failures = [];
    const escapedPrefix = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) external.push(request.url());
      if (prefix !== '/' && request.url().startsWith(origin) &&
          !new URL(request.url()).pathname.startsWith(prefix)) escapedPrefix.push(request.url());
    });
    page.on('response', response => {
      if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(`${origin}${prefix}?quality=low`, { waitUntil: 'networkidle' });
    assert.equal(await page.title(), 'Treasure Coast', 'page title uses the new name');
    assert.equal(await page.locator('.identity').innerText(), 'Treasure Coast', 'visible branding uses the new name');
    await page.getByRole('button', { name: 'Open treasure chart' }).waitFor();
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('dialog', { name: 'Voyage paused' }).waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    assert.deepEqual(errors, [], 'no uncaught page errors');
    assert.deepEqual(failures, [], 'all static resources loaded');
    assert.deepEqual(external, [], 'no runtime network dependencies');
    assert.deepEqual(escapedPrefix, [], 'nested deployment loads assets below its own prefix');
    console.log(`${prefix}: static site and all assets loaded without external requests`);
    await context.close();
  }
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto(`${origin}/?quality=low`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Pause', exact: true }).tap();
  await page.getByRole('button', { name: 'Close', exact: true }).tap();
  await page.waitForTimeout(300);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('tidebound-treasure-coast-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction('voyage', 'readwrite');
      const store = tx.objectStore('voyage');
      const current = store.get('current');
      current.onsuccess = () => {
        store.put(current.result, 'backup');
        store.put({ damaged: true }, 'current');
      };
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText('Recovered your voyage from its last good save.').waitFor();
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('tidebound-treasure-coast-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction('voyage', 'readwrite');
      tx.objectStore('voyage').put({ damaged: true }, 'current');
      tx.objectStore('voyage').put({ damaged: true }, 'backup');
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText('Saved voyage is damaged.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Pause', exact: true }).tap();
  await page.getByRole('button', { name: 'Reset damaged local save' }).tap();
  await page.getByRole('button', { name: 'Replace damaged save and start fresh' }).tap();
  await page.getByText('A new voyage has begun.').waitFor();
  console.log('Last-good backup recovery and explicit damaged-save reset passed');
  await context.close();
} finally {
  await browser.close();
}
