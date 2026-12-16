import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';

mkdirSync('test-artifacts', { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const points = new Map();
async function down(id, x, y) {
  points.set(id, { id, x, y });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [...points.values()] });
}
async function move(id, x, y) {
  points.set(id, { id, x, y });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [...points.values()] });
}
async function up(id) {
  points.delete(id);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [...points.values()] });
}
const nav = () => page.locator('.world').evaluate(canvas => JSON.parse(canvas.dataset.navigation));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const delta = (target, from) => Math.atan2(Math.sin(target - from), Math.cos(target - from));
async function stick() {
  const box = await page.locator('#stick').boundingBox();
  assert.ok(box);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, r: box.width * .36 };
}
async function driveTo(target, expectLand, label) {
  let p = await stick();
  await down(1, p.x, p.y);
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    const n = await nav();
    if ((expectLand && n.mode === 'land') || (!expectLand && n.mode === 'sea' && dist(n, target) < 9)) {
      await up(1);
      console.log(`${label}: ${n.mode} at ${n.x.toFixed(1)},${n.z.toFixed(1)}`);
      return;
    }
    assert.equal(n.mode, 'sea', `unexpected landing while approaching ${label}`);
    const desired = Math.atan2(target.x - n.x, -(target.z - n.z));
    const difference = delta(desired, n.heading);
    const turn = Math.max(-1, Math.min(1, difference * 2));
    p = await stick();
    const forward = Math.abs(difference) > .7 ? 0 : .85;
    await move(1, p.x + p.r * turn, p.y - p.r * forward);
    await page.waitForTimeout(140);
  }
  throw new Error(`Timed out sailing to ${label}: ${JSON.stringify(await nav())}`);
}
async function lookAt(target) {
  for (let i = 0; i < 20; i++) {
    const n = await nav();
    const desired = Math.atan2(target.x - n.x, -(target.z - n.z));
    const difference = delta(desired, n.heading);
    if (Math.abs(difference) < .025) return;
    await down(3, 170, 410);
    const radiansPerPixel = 3.6 / page.viewportSize().width;
    await move(3, 170 + Math.max(-120, Math.min(120, difference / radiansPerPixel)), 410);
    await up(3);
    await page.waitForFunction(heading =>
      JSON.parse(document.querySelector('.world').dataset.navigation).heading !== heading, n.heading);
  }
  throw new Error('Could not aim while ashore');
}
async function walkTo(target, expectSea = false) {
  await lookAt(target);
  const p = await stick();
  await down(1, p.x, p.y);
  await move(1, p.x, p.y - p.r);
  await page.waitForFunction(({ target, expectSea }) => {
    const n = JSON.parse(document.querySelector('.world').dataset.navigation);
    return n.mode === 'sea' || (!expectSea && Math.hypot(n.x - target.x, n.z - target.z) < .75);
  }, { target, expectSea }, { timeout: 90000 });
  await up(1);
  const end = await nav();
  assert.equal(end.mode, expectSea ? 'sea' : 'land', `walking to ${JSON.stringify(target)} ended at ${JSON.stringify(end)}`);
}
async function readSave() {
  await page.getByRole('button', { name: 'Pause', exact: true }).tap();
  await page.getByRole('dialog', { name: 'Voyage paused' }).waitFor();
  const save = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('tidebound-treasure-coast-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction('voyage', 'readonly');
      const data = tx.objectStore('voyage').get('current');
      tx.oncomplete = () => { request.result.close(); resolve(data.result); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.getByRole('button', { name: 'Close', exact: true }).tap();
  return save;
}
const islands = [
  { name: 'Twin Palm Cove', center: { x: 0, z: -5 }, cache: { x: 1, z: -1 } },
  { name: 'Split Rock Key', center: { x: 65, z: -125 }, cache: { x: 66, z: -122 } },
  { name: 'Last Mast Island', center: { x: -55, z: -230 }, cache: { x: -54, z: -227 } },
];
async function leaveToward(island, target) {
  const dx = target.x - island.center.x, dz = target.z - island.center.z;
  const length = Math.hypot(dx, dz);
  await walkTo({ x: island.center.x + dx / length * 27, z: island.center.z + dz / length * 27 }, true);
  assert.equal((await nav()).mode, 'sea');
  // Travel away from the departing shore before turning toward a distant target.
  const p = await stick();
  await down(1, p.x, p.y);
  await move(1, p.x, p.y - p.r);
  await page.waitForTimeout(2200);
  await up(1);
}
async function visit(island, next) {
  await driveTo(island.center, true, island.name);
  assert.ok(await page.locator('#action').isDisabled(), 'digging waits for the landmark');
  await walkTo({ x: island.cache.x - 5, z: island.cache.z });
  assert.match(await page.locator('#paces').textContent(), /pace/, 'finding the landmark starts pace tracking');
  if (island === islands[0]) {
    assert.equal((await readSave()).landmarkReached, true);
    await page.reload({ waitUntil: 'networkidle' });
    assert.match(await page.locator('#paces').textContent(), /pace/, 'the active clue survives reload');
  }
  await walkTo(island.cache);
  assert.ok(await page.locator('#action.search-ready').isVisible(), 'search area highlights Dig');
  await page.getByRole('button', { name: 'Dig', exact: true }).tap();
  await page.getByRole('status').getByText(/A chest!/).waitFor();
  await leaveToward(island, next);
}
try {
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:4320/?quality=low', { waitUntil: 'networkidle' });
  await page.locator('#stick').waitFor();
  assert.equal(await page.locator('#lever, #sail, #board').count(), 0);
  let p = await stick();
  const before = await nav();
  await down(1, p.x, p.y);
  await move(1, p.x, p.y - p.r);
  await page.waitForTimeout(1200);
  await up(1);
  assert.ok((await nav()).z < before.z - .5, 'holding the stick moves the boat');
  await page.waitForTimeout(1800);
  const stopped = await nav();
  await page.waitForTimeout(700);
  assert.ok(dist(stopped, await nav()) < .1, 'release brings the boat to a stop');
  p = await stick();
  await down(1, p.x, p.y);
  await move(1, p.x + p.r, p.y);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(200);
  assert.match(await page.locator('.stick-thumb').getAttribute('style'), /translate\(-50%, -50%\)/);
  await up(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(islands[0], islands[1].center);
  let saved = await readSave();
  assert.equal(saved.cargo, 80);
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal((await readSave()).cargo, 80, 'treasure survives reload');
  await visit(islands[1], islands[2].center);
  await visit(islands[2], islands[0].center);
  await driveTo(islands[0].center, true, 'vault island');
  await walkTo({ x: -4, z: -1 });
  await walkTo({ x: -4, z: -7 });
  assert.match(await page.locator('#paces').textContent(), /north/);
  await page.getByRole('button', { name: 'Dig', exact: true }).tap();
  await page.getByRole('status').getByText(/hidden vault/i).waitFor();
  await leaveToward(islands[0], { x: 0, z: 32 });
  await driveTo({ x: 0, z: 32 }, false, 'home harbor');
  await page.getByRole('button', { name: 'Bank', exact: true }).tap();
  saved = await readSave();
  assert.equal(saved.bank, 970);
  assert.equal(saved.cargo, 0);
  await page.getByRole('button', { name: 'Harbor', exact: true }).tap();
  await page.getByRole('button', { name: 'Faster sails · 100 coins' }).tap();
  assert.match(await page.locator('.voyage-log').innerText(), /Gold rails.*Amber lanterns.*Gilded sail borders.*Star Compass crest/);
  assert.equal(await page.locator('#bank').innerText(), '870');
  await page.getByRole('button', { name: 'Begin another voyage' }).tap();
  saved = await readSave();
  assert.deepEqual([saved.voyage, saved.bank, saved.found.length, saved.sailUpgrade], [2, 870, 0, 1]);
  assert.ok(!('hull' in saved) && !('hullUpgrade' in saved));
  assert.deepEqual(errors, []);
  console.log('Touch hold and release, rotation, automatic transitions, all caches, vault, bank, decorations, reload and replay passed.');
} finally {
  await context.close();
  await browser.close();
}
