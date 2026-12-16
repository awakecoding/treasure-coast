import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:4320';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  for (const [preference, mobile] of [['auto', true], ['auto', false], ['low', true], ['high', true]]) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 844, height: 390 },
      hasTouch: mobile, isMobile: mobile,
    });
    await context.addInitScript(preference => {
      const request = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = callback =>
        request(() => window.setTimeout(() => callback(performance.now()), preference === 'auto' ? 300 : 50));
    }, preference);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/?quality=${preference}`, { waitUntil: 'networkidle' });
    const canvas = page.locator('.world');
    if (preference === 'auto') {
      await page.waitForFunction(() => document.querySelector('.world')?.dataset.quality === 'low', null, { timeout: 45000 });
    } else {
      assert.equal(await canvas.getAttribute('data-quality'), preference);
      await page.waitForTimeout(10000);
      assert.equal(await canvas.getAttribute('data-quality'), preference);
    }
    assert.deepEqual(errors, []);
    console.log(`${preference} ${mobile ? 'mobile' : 'desktop'}: rendering preference behaved as expected`);
    await context.close();
  }
} finally { await browser.close(); }
