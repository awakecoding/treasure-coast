import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const output = process.env.CAPTURE_DIR;
if (!output) throw new Error('CAPTURE_DIR is required');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const url = process.env.TEST_URL || 'http://127.0.0.1:4320/?quality=low';
const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
page.on('console', message => {
  if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
    errors.push(message.text());
  }
});
page.on('response', response => {
  if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) {
    errors.push(`${response.status()} ${response.url()}`);
  }
});
try {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('#stick').waitFor();
  await page.waitForTimeout(1500);
  for (const [name, viewport] of [
    ['first-landscape', { width: 844, height: 390 }],
    ['first-portrait', { width: 390, height: 844 }],
    ['tablet', { width: 1024, height: 768 }],
    ['moving-boat', { width: 844, height: 390 }],
    ['shore', { width: 844, height: 390 }],
  ]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(400);
    if (name === 'moving-boat' || name === 'shore') {
      if (name === 'moving-boat') {
        await page.keyboard.down('w');
        await page.waitForTimeout(1100);
      } else {
        await page.waitForFunction(() => {
          const canvas = document.querySelector('.world');
          return canvas && JSON.parse(canvas.dataset.navigation).mode === 'land';
        }, null, { timeout: 45000 });
        await page.keyboard.up('w');
        await page.waitForTimeout(1000);
      }
    }
    const notice = await page.getByText('Visual asset failed to load:', { exact: false }).allTextContents();
    if (errors.length || notice.length) throw new Error([...errors, ...notice].join('\n'));
    await page.screenshot({ path: join(output, `${name}.png`) });
    console.log(`${name} captured`);
  }
} finally {
  await context.close();
  await browser.close();
}
