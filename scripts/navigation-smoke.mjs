import assert from 'node:assert/strict';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const output = process.env.EVIDENCE_DIR;
if (!output) throw new Error('EVIDENCE_DIR is required');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({
  viewport: { width: 844, height: 390 },
  recordVideo: { dir: output, size: { width: 844, height: 390 } },
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => {
  if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) errors.push(message.text());
});
const nav = () => page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
const waitMode = mode => page.waitForFunction(value =>
  JSON.parse(document.querySelector('.world').dataset.navigation).mode === value, mode, { timeout: 60000 });
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function expectedWave(x, z, t) {
  const d = Math.min(Math.hypot(x, z + 5), Math.hypot(x - 65, z + 125), Math.hypot(x + 55, z + 230));
  const k = Math.max(0, Math.min(1, (d - 17) / 12));
  const modes = [
    [.13, .22, 1.58, .50, .7, .23], [-.29, .16, 1.80, .24, 2.1, .18],
    [.38, .47, 2.43, .13, 4.2, .22], [.70, .38, 2.80, .075, 1.4, .20],
    [-.64, .74, 3.10, .04, 3.5, .15], [.58, .90, 3.24, .025, 5.2, .12],
  ];
  return (.35 + .65 * k * k * (3 - 2 * k)) * modes.reduce((height, [kx, kz, speed, amplitude, phase, sharpness]) => {
    const p = x * kx + z * kz - t * speed + phase;
    return height + amplitude * (Math.sin(p) - sharpness * Math.cos(2 * p));
  }, 0);
}
function verifyBoat(n) {
  const sample = (forward, side) => expectedWave(n.boatX + Math.sin(n.heading) * forward + Math.cos(n.heading) * side,
    n.boatZ - Math.cos(n.heading) * forward + Math.sin(n.heading) * side, n.waveTime);
  const expected = (sample(2.5, 0) + sample(-2.5, 0) + sample(0, -1.2) + sample(0, 1.2)) / 4 + .05;
  assert.ok(Math.abs(n.boatY - expected) < .00001, 'boat heave matches the world-coordinate wave field');
}
try {
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:4320/?quality=low', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1400);
  const before = await nav();
  verifyBoat(before);
  await page.screenshot({ path: join(output, 'waves-a.png') });
  await page.waitForTimeout(1200);
  const later = await nav();
  await page.screenshot({ path: join(output, 'waves-b.png') });
  verifyBoat(later);
  assert.ok(Math.abs(before.boatY - later.boatY) > .005, 'boat responds to moving waves at rest');
  await page.keyboard.down('w');
  await waitMode('land');
  const landed = await nav();
  await page.keyboard.down('w');
  await page.waitForTimeout(1200);
  assert.ok(distance(landed, await nav()) < .05, 'held input is cleared on landing');
  await page.keyboard.up('w');
  await page.mouse.move(400, 200);
  await page.mouse.down();
  await page.mouse.move(500, 200);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const looked = await nav();
  assert.ok(Math.abs(looked.heading - landed.heading) > .3, 'drag changes the view ashore');
  assert.ok(Math.abs(looked.boatHeading - landed.boatHeading) < .001, 'looking ashore does not rotate the moored boat');
  await page.mouse.move(500, 200);
  await page.mouse.down();
  await page.mouse.move(400, 200);
  await page.mouse.up();
  await page.screenshot({ path: join(output, 'automatic-landing.png') });
  await page.keyboard.down('s');
  await waitMode('sea');
  const boarded = await nav();
  await page.waitForTimeout(1200);
  assert.ok(distance(boarded, await nav()) < .05, 'held input is cleared when leaving');
  await page.keyboard.up('s');
  verifyBoat(await nav());
  await page.screenshot({ path: join(output, 'automatic-departure.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Reduced motion · off' }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.waitForTimeout(500);
  const reduced = await nav();
  assert.equal(reduced.waveTime, 0);
  assert.equal(reduced.pitch, 0);
  assert.equal(reduced.roll, 0);
  verifyBoat(reduced);
  await page.waitForTimeout(500);
  assert.equal((await nav()).boatY, reduced.boatY);
  assert.deepEqual(errors, []);
  console.log('Wave/boat agreement, moving water, held-input transition reset, and reduced motion passed.');
  const video = page.video();
  await page.close();
  await context.close();
  const videoPath = await video.path();
  renameSync(videoPath, join(output, 'sailing-landing-departure.webm'));
} finally {
  await context.close();
  await browser.close();
}
