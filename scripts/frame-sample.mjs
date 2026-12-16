import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  for (const quality of ['high', 'low']) {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.goto(`${process.env.TEST_ORIGIN || 'http://127.0.0.1:4320'}/?quality=${quality}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    const samples = await page.evaluate(() => new Promise(resolve => {
      const frames = [];
      let first;
      let previous;
      function frame(now) {
        first ??= now;
        if (previous !== undefined) frames.push(now - previous);
        previous = now;
        if (now - first < 4000) requestAnimationFrame(frame);
        else resolve(frames);
      }
      requestAnimationFrame(frame);
    }));
    samples.sort((a, b) => a - b);
    console.log(`${quality} software 844x390: median ${samples[Math.floor(samples.length / 2)].toFixed(1)} ms, p95 ${samples[Math.floor(samples.length * 0.95)].toFixed(1)} ms (${samples.length} frames)`);
    await context.close();
  }
} finally {
  await browser.close();
}
