import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:4320';
const output = process.env.EVIDENCE_DIR || 'test-artifacts/exploration';
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const failures = [];
const capture = (page, name) => process.env.SKIP_CAPTURES ? Promise.resolve() :
  page.screenshot({ path: join(output, name) });
const nav = page => page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
async function open(viewport, touch = false, quality = 'low') {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  page.setDefaultTimeout(90000);
  const label = `${viewport.width}x${viewport.height}/${quality}`;
  page.on('pageerror', error => failures.push(`${label}: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') failures.push(`${label}: ${message.text()}`); });
  page.on('response', response => { if (response.status() >= 400) failures.push(`${label}: ${response.status()} ${response.url()}`); });
  page.on('requestfailed', request => failures.push(`${label}: ${request.failure()?.errorText} ${request.url()}`));
  await page.goto(`${origin}/?quality=${quality}`, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => !!document.querySelector('.world')?.dataset.navigation);
  return { context, page };
}
async function visibility(page, hidden) {
  await page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}
async function stopped(page) {
  await page.waitForFunction(() => JSON.parse(document.querySelector('.world').dataset.navigation).speed === 0);
}
async function layout(page) {
  const map = await page.locator('#minimap').boundingBox();
  assert.ok(map && map.width >= 110 && map.height >= 110, 'minimap has a legible on-screen footprint');
  const viewport = page.viewportSize();
  assert.ok(map.x >= 0 && map.y >= 0 && map.x + map.width <= viewport.width && map.y + map.height <= viewport.height);
  const controls = new Map([['#minimap', map]]);
  for (const selector of ['.mission', '.top-actions', '#stick', '#fast', '#action', '#signal', '#shore-clue']) {
    if (!await page.locator(selector).isVisible()) continue;
    const bounds = await page.locator(selector).boundingBox();
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width &&
      bounds.y + bounds.height <= viewport.height, `${selector} fits ${viewport.width}x${viewport.height}`);
    for (const [name, other] of controls) {
      const overlap = Math.min(other.x + other.width, bounds.x + bounds.width) > Math.max(other.x, bounds.x) &&
        Math.min(other.y + other.height, bounds.y + bounds.height) > Math.max(other.y, bounds.y);
      assert.equal(overlap, false, `${name} does not cover ${selector} at ${viewport.width}x${viewport.height}`);
    }
    controls.set(selector, bounds);
  }
  if (controls.has('#signal')) {
    const signal = controls.get('#signal'), dig = controls.get('#action');
    assert.ok(dig && Math.min(Math.abs(signal.x + signal.width - dig.x),
      Math.abs(signal.y + signal.height - dig.y)) <= 10, 'signal sits beside or directly above Dig');
  }
  const colors = await page.locator('#minimap canvas').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const colors = new Set();
    for (let i = 0; i < pixels.length; i += 16) colors.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`);
    return colors.size;
  });
  assert.ok(colors > 20, 'minimap actually draws coast, grid and markers');
}
async function seedLand(page) {
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('tidebound-treasure-coast-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction('voyage', 'readwrite');
      const store = tx.objectStore('voyage');
      const read = store.get('current');
      read.onsuccess = () => store.put({
        ...read.result, mode: 'land', island: 'cove', position: { x: 0, z: 7 },
        boat: { x: 0, z: 23 }, heading: 0, speed: 0, sailing: false, trim: 0,
      }, 'current');
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload({ waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => document.querySelector('#minimap canvas').dataset.mode === 'land');
}

async function checkSearch(page) {
  await seedLand(page);
  const walk = async (key, axis, end) => {
    await page.keyboard.down(key);
    await page.waitForFunction(([axis, end, sign]) => {
      const n = JSON.parse(document.querySelector('.world').dataset.navigation);
      return n[axis] * sign >= end * sign;
    }, [axis, end, axis === 'z' || key === 's' ? -1 : 1], { timeout: 15000 });
    await page.keyboard.up(key);
  };
  const dig = page.getByRole('button', { name: 'Dig', exact: true });
  await walk('w', 'z', -.8);
  assert.ok(await dig.isDisabled(), 'passing the buried chest before the landmark cannot skip the clue');
  await page.mouse.move(260, 340); await page.mouse.down();
  await page.mouse.move(260 + Math.PI / 2 / .004, 340); await page.mouse.up();
  await walk('s', 'x', -3.9);
  assert.match(await page.locator('#paces').innerText(), /Facing E.*paces east/);
  await capture(page, 'east-from-palms.png');
  await walk('w', 'x', -2.7);
  assert.equal(await page.locator('#trend').innerText(), 'Warmer');
  await walk('w', 'x', -1.75);
  assert.ok(await dig.isEnabled(), 'Dig lights up for the area, not just the exact chest');
  await dig.click();
  assert.equal(await page.locator('#trend').innerText(), 'Move closer.');
  await walk('w', 'x', .2);
  assert.equal(await page.locator('#trend').innerText(), 'Look for gold');
  assert.equal(await page.locator('#notice.visible').count(), 0, 'no stale miss over the gold sand');
  await walk('w', 'x', 3.2);
  assert.equal(await page.locator('#trend').innerText(), 'Colder');
  await walk('s', 'x', 1.2);
  await dig.click();
  assert.equal(await page.locator('#cargo').innerText(), '80');
  assert.ok(await page.locator('#signal').isHidden());
}

try {
  const { context, page } = await open({ width: 1280, height: 720 });
  await layout(page);
  assert.equal(await page.locator('.minimap-caption').textContent(), 'At harbor · H', 'harbor is legible even under the player marker');
  const start = await nav(page);
  await page.keyboard.down('w');
  await page.keyboard.down('d');
  await page.waitForFunction(before => {
    const n = JSON.parse(document.querySelector('.world').dataset.navigation);
    return Math.hypot(n.x - before.x, n.z - before.z) > .5;
  }, start);
  const mapHeading = Number(await page.locator('#minimap canvas').getAttribute('data-heading'));
  assert.ok(mapHeading > .05, 'live minimap heading follows steering');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const blurred = await nav(page);
  await stopped(page);
  await page.keyboard.up('w'); await page.keyboard.up('d');
  assert.equal(await page.locator('#overlay').isVisible(), false, 'desktop blur does not open Pause');
  assert.ok((await nav(page)).waveTime > blurred.waveTime + .1, 'visible world continues after blur');
  assert.ok(Math.abs((await nav(page)).heading - blurred.heading) < .001, 'blur releases steering');
  const resting = await nav(page);
  await page.waitForTimeout(500);
  assert.ok(Math.hypot((await nav(page)).x - resting.x, (await nav(page)).z - resting.z) < .01, 'blur releases propulsion');

  await page.mouse.move(500, 300); await page.mouse.down();
  await page.mouse.move(540, 300);
  await page.waitForTimeout(100);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const cleared = await nav(page);
  await page.mouse.move(680, 300); await page.mouse.up();
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await nav(page)).heading - cleared.heading) < .001, 'blur cancels camera drag and capture');
  await page.keyboard.down('w');
  await page.waitForFunction(() => JSON.parse(document.querySelector('.world').dataset.navigation).speed > .5);
  await visibility(page, true);
  const hidden = await nav(page);
  await page.waitForTimeout(700);
  assert.deepEqual(await nav(page), hidden, 'hidden world suspends');
  await visibility(page, false);
  const returned = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
    resolve(JSON.parse(document.querySelector('.world').dataset.navigation)))));
  assert.equal(returned.waveTime, hidden.waveTime, 'first returning frame has no elapsed-time jump');
  assert.equal(returned.speed, 0, 'hidden lifecycle releases propulsion');
  assert.equal(await page.locator('#overlay').isVisible(), false, 'desktop returns without a modal');
  await page.keyboard.up('w');

  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const manual = await nav(page);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await visibility(page, true); await visibility(page, false);
  assert.equal(await page.getByRole('dialog', { name: 'Voyage paused' }).isVisible(), true);
  await page.waitForTimeout(300);
  assert.deepEqual(await nav(page), manual, 'manual pause survives blur and visibility changes');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.locator('#minimap').click();
  await page.getByRole('dialog', { name: 'Treasure chart' }).waitFor();
  assert.equal(await page.locator('#minimap').isVisible(), false, 'full chart retains explicit pause');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await capture(page, 'after-desktop.png');
  console.log('desktop-focus: blur releases keyboard/drag; hidden time freezes; return, manual pause and full chart passed');
  await checkSearch(page);
  console.log('shore search: landmark, pace count, warmer/colder, miss recovery and successful dig passed');
  await context.close();

  for (const [name, viewport] of [
    ['portrait', { width: 390, height: 844 }],
    ['landscape', { width: 844, height: 390 }],
    ['tablet', { width: 1024, height: 768 }],
  ]) {
    const { context, page } = await open(viewport, true);
    await layout(page);
    await capture(page, `after-${name}.png`);
    const cdp = await context.newCDPSession(page);
    const stick = await page.locator('#stick').boundingBox();
    const point = { id: 1, x: stick.x + stick.width * .72, y: stick.y + stick.height * .25 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, y: point.y - 32 }] });
    await page.waitForTimeout(500);
    await visibility(page, true);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await visibility(page, false);
    await page.getByRole('dialog', { name: 'Voyage paused' }).waitFor();
    assert.match(await page.locator('.stick-thumb').getAttribute('style'), /translate\(-50%, -50%\)/);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await stopped(page);
    await seedLand(page);
    await layout(page);
    assert.equal(await page.locator('.minimap-caption').textContent(), '★ Landmark · B Boat');
    await capture(page, `shore-${name}.png`);
    if (name === 'portrait') {
      const before = await nav(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, x: point.x + 40 }] });
      await page.waitForFunction(x => JSON.parse(document.querySelector('.world').dataset.navigation).x > x + .5, before.x);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      const after = await nav(page);
      assert.equal(after.heading, before.heading, 'sidestepping keeps the camera facing forward');
      assert.equal(after.z, before.z, 'sidestepping does not walk forward');
      for (const [width, height] of [[844, 390], [568, 320], [480, 320], [320, 480], [320, 568], [640, 545]]) {
        await page.setViewportSize({ width, height });
        await layout(page);
      }
      await page.setViewportSize(viewport); await layout(page);
    }
    console.log(`${name}: minimap sailing/shore, no control overlap, rotation and mobile safety pause passed`);
    await context.close();
  }
  const high = await open({ width: 844, height: 390 }, false, 'high');
  assert.equal(await high.page.locator('.world').getAttribute('data-quality'), 'high');
  await capture(high.page, 'water-high-a.png');
  const wave = await nav(high.page);
  await high.page.waitForTimeout(1400);
  assert.ok(Math.abs((await nav(high.page)).boatY - wave.boatY) > .002, 'high-tier wave field moves the hull');
  await capture(high.page, 'water-high-b.png');
  await high.context.close();
  assert.deepEqual(failures, [], 'no JS, asset or WebGL shader errors in either tier');
  console.log('shader-quality: low/high render without errors and waves move the shared boat surface');
} finally {
  await browser.close();
}
