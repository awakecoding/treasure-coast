import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

mkdirSync('test-artifacts', { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  for (const [name, viewport] of [
    ['landscape', { width: 844, height: 390 }],
    ['portrait', { width: 390, height: 844 }],
  ]) {
    const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.TEST_URL || 'http://127.0.0.1:4320/', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Open treasure chart' }).waitFor();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `test-artifacts/first-${name}.png` });
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(`${name}: initial playable frame captured`);
    await context.close();
  }
} finally { await browser.close(); }
