import * as THREE from 'three';
import './style.css';
import { TreasureWorld } from './world';
import { SeaAudio } from './audio';
import { hasTouchControls, TouchControls } from './controls';
import {
  BOAT_REWARDS, ISLANDS, HOME, SAIL_COST, bankHaul, boatTier, dig, distance, newGame,
  nextTarget, replay, rescue, shoreSearch, upgradeSails, wealth,
  type GameState, type Island, type Point, type Result,
} from './simulation';
import { GameStore } from './storage';
import { resolveSeaPosition, sailPlan, sailingStep, TRIMS, walkStep, type Trim } from './sailing';
import { nearestShorePoint, shoreDistance, shorePoint } from './shoreline';
import { waveHeight } from './waves';
import { Minimap } from './minimap';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('Missing application root');

app.innerHTML = `
  <main class="experience" aria-label="Treasure Coast">
    <div class="stage"></div>
    <div class="vignette"></div>
    <header class="topbar">
      <div class="identity"><strong>Treasure Coast</strong></div>
      <div class="ship-status" aria-label="Voyage status"><span>BANK <b id="bank">0</b></span><i></i><span>HAUL <b id="cargo">0</b></span></div>
      <div class="top-actions"><button id="chart" class="icon-button" aria-label="Open treasure chart">⌁ <span>Chart</span></button><button id="pause" class="icon-button" aria-label="Pause">Ⅱ <span>Pause</span></button></div>
    </header>
    <section class="mission" aria-live="polite">
      <span class="mission-label" id="mission-label">YOUR FIRST CLUE</span>
      <strong id="objective">Sail to Twin Palm Cove</strong>
      <span id="direction">Ahead</span>
    </section>
    <div class="notice" role="status" id="notice"></div>
    <button class="minimap" id="minimap" aria-label="Open full chart from minimap" title="North-up coastal map. H: harbor, B: moored boat, T/S/L: island bearings. Open the full chart.">
      <canvas width="320" height="320" aria-hidden="true"></canvas>
      <span class="minimap-caption"></span>
    </button>
    <div class="shore-clue" id="shore-clue" hidden>
      <span id="clue-stage"></span><p id="clue-text"></p><strong id="paces"></strong>
    </div>
    <div class="helm desktop-controls">
      <div class="steer" aria-label="Steering controls">
        <button data-hold="left" aria-label="Turn left">‹</button><button data-hold="forward" aria-label="Move forward">↑</button><button data-hold="back" aria-label="Move backward">↓</button><button data-hold="right" aria-label="Turn right">›</button>
      </div>
      <div class="engine-note" id="wind">WIND · FAIR</div>
    </div>
    <div class="mobile-controls" aria-label="Touch controls">
      <div id="stick" class="stick" role="application" aria-label="Move: hold to steer and travel, release to stop">
        <div class="stick-deadzone"></div><div class="stick-thumb"></div>
      </div>
    </div>
    <div class="actions">
      <div id="signal" hidden>
        <div class="signal-row"><span>Signal</span><div id="bars" aria-hidden="true"><i></i><i></i><i></i><i></i></div></div>
        <strong id="trend" aria-live="polite"></strong>
      </div>
      <button id="action" class="primary-control" hidden>Dig</button>
      <button id="trim" title="Change sail trim (T)"><span id="breeze"></span><strong id="sheet"></strong></button>
    </div>
    <div id="overlay" class="overlay" hidden></div>
  </main>`;

const element = <T extends HTMLElement>(selector: string): T => {
  const found = app.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
};
const stage = element<HTMLDivElement>('.stage');
const missionLabel = element<HTMLElement>('#mission-label');
const objective = element<HTMLElement>('#objective');
const direction = element<HTMLElement>('#direction');
const notice = element<HTMLElement>('#notice');
const clue = element<HTMLElement>('#shore-clue');
const clueStage = element<HTMLElement>('#clue-stage');
const clueText = element<HTMLElement>('#clue-text');
const paces = element<HTMLElement>('#paces');
const signal = element<HTMLElement>('#signal');
const bars = element<HTMLElement>('#bars');
const trend = element<HTMLElement>('#trend');
const overlay = element<HTMLElement>('#overlay');
const action = element<HTMLButtonElement>('#action');
const bankText = element<HTMLElement>('#bank');
const cargoText = element<HTMLElement>('#cargo');
const windText = element<HTMLElement>('#wind');
const trimButton = element<HTMLButtonElement>('#trim');
const breeze = element<HTMLElement>('#breeze');
const sheet = element<HTMLElement>('#sheet');
let trimSetting: Trim = 'Auto';
const stick = element<HTMLElement>('#stick');
const minimapButton = element<HTMLButtonElement>('#minimap');
const minimap = new Minimap(element<HTMLCanvasElement>('#minimap canvas'), element<HTMLElement>('.minimap-caption'));
const audio = new SeaAudio();
const touchMode = hasTouchControls();
const mobileLifecycle = touchMode && (matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/.test(navigator.userAgent));
app.classList.toggle('touch-ui', touchMode);

let state: GameState = newGame();
let store: GameStore | null = null;
let writes = Promise.resolve();
let storageBlocked = false;
let damagedSave = false;
let paused = false;
let keys = new Set<string>();
let held = new Set<string>();
let lookYaw = 0;
let lookPitch = -0.07;
let selected: Point | null = null;
let shoreGuide: { island: Island; from: Point; point: Point } | null = null;
let reading: { range: number; trackingCache: boolean; trend: string; until: number } | null = null;
let digMiss = '';
let elapsed = 0;
let savedAt = 0;
let previousTime = 0;
let noticeTimer = 0;
let chestUntil = 0;
let chestStart = 0;
let chestLocation: Point | null = null;
let pointer: { id: number; x: number; y: number } | null = null;
const touchControls = new TouchControls(stick, () => !paused && !document.hidden);

const qualityArg = new URLSearchParams(location.search).get('quality');
const quality: 'high' | 'low' = qualityArg === 'low' ? 'low' : 'high';
let effectiveQuality = quality;
const renderer = new THREE.WebGLRenderer({ antialias: quality === 'high', powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'low' ? 1 : 1.5));
renderer.shadowMap.enabled = quality === 'high';
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.domElement.className = 'world';
renderer.domElement.setAttribute('aria-label', 'Sailing view. Drag to steer or look; use the on-screen controls or keyboard.');
renderer.domElement.dataset.quality = effectiveQuality;
stage.append(renderer.domElement);
const world = new TreasureWorld(ISLANDS, quality);
let renderDirty = true;
let lastShadowTime = -Infinity;
const lastShadowPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
renderer.domElement.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  if (!paused) pausePanel();
  announce('Graphics were interrupted. Waiting for the browser to restore them.', 12000);
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  previousTime = 0;
  renderDirty = true;
  announce('Graphics restored. Resume when ready.');
});

function resize(): void {
  const width = Math.max(1, stage.clientWidth);
  const height = Math.max(1, stage.clientHeight);
  renderer.setSize(width, height, false);
  world.camera.aspect = width / height;
  world.camera.fov = width < height ? 62 : 54;
  world.camera.updateProjectionMatrix();
  renderDirty = true;
}
window.addEventListener('resize', () => { resetTouch(); resize(); });
resize();

function announce(message: string, duration = 5000): void {
  notice.textContent = message;
  notice.classList.add('visible');
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => notice.classList.remove('visible'), duration);
}

function persist(): void {
  if (!store || storageBlocked) return;
  const snapshot = structuredClone({ ...state, speed: 0, sailing: false, trim: 0 });
  writes = writes.then(() => store!.write(snapshot)).catch(error => {
    storageBlocked = true;
    announce(`Voyage not saved: ${error instanceof Error ? error.message : String(error)}. Check browser storage.`, 12000);
  });
}

function apply(result: Result): void {
  const rewards = BOAT_REWARDS.slice(boatTier(state), boatTier(result.state));
  state = result.state;
  const fitted = rewards.length ? ` New on your boat: ${rewards.map(reward => reward.name).join(', ')}.` : '';
  announce(result.message + fitted, result.success ? 6500 : 4000);
  if (result.success) {
    if (result.treasure) {
      chestLocation = result.treasure;
      chestStart = elapsed;
      chestUntil = elapsed + 4;
      const relic = world.chest.getObjectByName('star-compass');
      if (relic) relic.visible = result.state.vaultFound;
      audio.sound(740);
      lookPitch = -.07;
    }
    persist();
  }
  updateHud();
}

function headingTo(target: Point): string {
  const dx = target.x - state.position.x;
  const dz = target.z - state.position.z;
  const relative = Math.atan2(dx, -dz) - state.heading;
  const angle = Math.atan2(Math.sin(relative), Math.cos(relative));
  if (Math.abs(angle) < 0.3) return '↑ ahead';
  if (Math.abs(angle) > 2.45) return '↓ astern';
  return angle > 0 ? '↗ starboard' : '↖ port';
}

function currentIsland(): Island | undefined {
  return ISLANDS.find(item => item.id === state.island);
}

const compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
function bearing(angle: number): string {
  const step = Math.round(angle * 4 / Math.PI);
  return compass[(step % 8 + 8) % 8];
}

function updateSearch(island: Island | undefined): void {
  const search = island && shoreSearch(state, island);
  clue.hidden = signal.hidden = !search;
  world.showGoldSand(search && state.landmarkReached ? search.target : null);
  if (!island || !search) {
    reading = null;
    digMiss = '';
    action.classList.remove('search-ready');
    action.removeAttribute('aria-describedby');
    if (island) {
      objective.textContent = 'Explore the coast';
      direction.textContent = 'Walk into the sea to leave';
      action.hidden = true;
    }
    return;
  }
  const trackingCache = !!state.landmarkReached;
  const { range, inArea, vault } = search;
  objective.textContent = !trackingCache ? `Find the ${island.landmark}` : vault ? 'Find the hidden vault' : 'Find the gold sand';
  direction.textContent = trackingCache ? 'Dig beside the glint' : 'Follow the signal';
  clueStage.textContent = trackingCache ? '2 / 2  ·  THE CLUE' : '1 / 2  ·  LANDMARK';
  clueText.textContent = !trackingCache ? island.hint : vault
    ? 'Six paces north of the twins, the vault lies beneath a glint of gold.' : island.clue;
  paces.textContent = `Facing ${bearing(lookYaw)}${trackingCache ? `  ·  ${search.paces}` : ''}`;

  // A new leg has a different origin. Don't mistake that jump for getting colder.
  if (!reading || reading.trackingCache !== trackingCache) {
    reading = { range, trackingCache, trend: '', until: 0 };
    action.setAttribute('aria-describedby', 'signal');
  } else if (Math.abs(range - reading.range) >= .2) {
    reading.trend = range < reading.range ? 'Warmer' : 'Colder';
    reading.range = range;
    reading.until = elapsed + 1.25;
  }
  const change = elapsed < reading.until ? reading.trend : '';
  const level = inArea ? 4 : range < 6 ? 3 : range < 11 ? 2 : 1;
  bars.dataset.level = String(level);
  const hint = inArea ? (change === 'Colder' ? 'Colder' : 'Look for gold') :
    change || (level === 3 ? 'Close' : level === 2 ? 'Faint' : 'Searching');
  const feedback = digMiss || hint;
  if (trend.textContent !== feedback) trend.textContent = feedback;
  signal.dataset.tone = digMiss || hint === 'Colder' ? 'cold' : inArea ? 'gold' : hint === 'Warmer' ? 'warm' : '';
  action.classList.toggle('search-ready', inArea);
  action.hidden = false;
  action.disabled = !inArea;
}

function nearestShore(island: Island): Point {
  if (!shoreGuide || shoreGuide.island !== island || distance(shoreGuide.from, state.position) > 2) {
    shoreGuide = { island, from: { ...state.position }, point: nearestShorePoint(island, state.position) };
  }
  return shoreGuide.point;
}

function updateHud(): void {
  minimap.update(state, state.mode === 'sea' ? state.heading : lookYaw, elapsed);
  renderer.domElement.dataset.navigation = JSON.stringify({
    x: state.position.x, z: state.position.z, heading: state.mode === 'sea' ? state.heading : lookYaw,
    speed: state.speed, mode: state.mode, boatX: state.boat.x, boatZ: state.boat.z,
    boatY: world.boat.position.y, boatHeading: -world.boat.rotation.y,
    pitch: world.boat.rotation.x, roll: world.boat.rotation.z,
    waveTime: state.reducedMotion ? 0 : elapsed,
  });
  world.setBoatTier(boatTier(state));
  bankText.textContent = String(state.bank);
  cargoText.textContent = String(state.cargo);
  const island = currentIsland();
  trimButton.hidden = state.mode !== 'sea';
  if (state.mode === 'land' && island) {
    missionLabel.textContent = island.name.toUpperCase();
    action.textContent = 'Dig';
    updateSearch(island);
    windText.textContent = 'ON FOOT · HOLD TO MOVE';
  } else {
    if (reading) updateSearch(undefined);
    const plan = sailPlan(state.position, state.heading, elapsed, trimSetting);
    const from = bearing(plan.windFrom);
    breeze.textContent = `${from} ${Math.round(plan.strength)} kn · ${Math.abs(state.speed).toFixed(1)} kn boat`;
    sheet.textContent = trimSetting === 'Auto' ? `Auto trim · ${plan.best}` :
      `${trimSetting} · ${trimSetting === plan.best ? 'Best trim' : `Try ${plan.best}`}`;
    const targetIsland = nextTarget(state);
    const selectedIsland = selected && ISLANDS.find(item => distance(item, selected!) < .01);
    const destination = selectedIsland ? nearestShore(selectedIsland) :
      selected ?? (targetIsland ? nearestShore(targetIsland) : HOME);
    const home = distance(state.position, HOME) <= 16;
    missionLabel.textContent = state.found.length === 0 ? 'YOUR FIRST CLUE' : state.vaultFound ? 'THE HOMEWARD RUN' : 'THE NEXT LANDMARK';
    objective.textContent = selected ? 'Follow your plotted course' :
      targetIsland ? (state.found.length === 3 ? 'Return to Twin Palm Cove' : `Sail to ${targetIsland.name}`) : 'Return to home harbor';
    direction.textContent = `${headingTo(destination)}  ·  ${Math.round(distance(state.position, destination))} m`;
    action.hidden = !home;
    action.textContent = state.cargo > 0 ? 'Bank' : 'Harbor';
    action.disabled = false;
    windText.textContent = 'HOLD TO MOVE';
  }
}

function closeOverlay(): void {
  overlay.hidden = true;
  overlay.replaceChildren();
  paused = false;
  minimapButton.hidden = false;
  previousTime = 0;
  resetTouch();
}

function resetTouch(): void {
  touchControls.reset();
  const cameraPointer = pointer;
  pointer = null;
  if (cameraPointer && renderer.domElement.hasPointerCapture(cameraPointer.id))
    renderer.domElement.releasePointerCapture(cameraPointer.id);
  keys.clear(); held.clear();
}

function showPanel(title: string, body: HTMLElement): void {
  paused = true;
  minimapButton.hidden = true;
  resetTouch();
  persist();
  overlay.replaceChildren();
  const panel = document.createElement('section');
  panel.className = 'panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', title);
  const header = document.createElement('div');
  header.className = 'panel-header';
  const heading = document.createElement('h1');
  heading.textContent = title;
  const close = document.createElement('button');
  close.className = 'close';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', closeOverlay);
  header.append(heading, close);
  panel.append(header, body);
  overlay.append(panel);
  overlay.hidden = false;
  close.focus();
}

function button(text: string, handler: () => void): HTMLButtonElement {
  const result = document.createElement('button');
  result.className = 'panel-button';
  result.textContent = text;
  result.addEventListener('click', handler);
  return result;
}

function chartPanel(): void {
  const body = document.createElement('div');
  const intro = document.createElement('p');
  intro.className = 'panel-intro';
  intro.textContent = 'Plot a course, then approach any shore to land automatically. Walk into the sea to leave.';
  const map = document.createElement('canvas');
  map.width = 640; map.height = 380; map.className = 'chart-map';
  map.setAttribute('aria-label', 'Treasure coast chart showing your boat, islands and harbor.');
  const ctx = map.getContext('2d');
  if (!ctx) throw new Error('Cannot draw the chart');
  ctx.fillStyle = '#d8d0ae'; ctx.fillRect(0, 0, 640, 380);
  ctx.strokeStyle = '#a4a78d'; ctx.lineWidth = 1;
  for (let x = 20; x < 640; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 380); ctx.stroke(); }
  for (let y = 10; y < 380; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(640, y); ctx.stroke(); }
  const project = (point: Point): Point => ({ x: 320 + point.x * 2.2, z: 50 + (38 - point.z) * 1.12 });
  for (const island of ISLANDS) {
    const p = project(island);
    ctx.fillStyle = '#93a887'; ctx.strokeStyle = '#637f6c'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(p.x, p.z, 25, 16, -0.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#2c514a'; ctx.font = 'bold 14px Georgia'; ctx.fillText(island.name, p.x + 29, p.z + 4);
    if (state.found.includes(island.id)) { ctx.fillStyle = '#b27c36'; ctx.fillText('✦', p.x - 4, p.z + 5); }
  }
  const h = project(HOME); ctx.fillStyle = '#375d5d'; ctx.font = 'bold 13px Georgia'; ctx.fillText('⌂ Harbor', h.x + 9, h.z);
  const p = project(state.mode === 'sea' ? state.position : state.boat);
  ctx.fillStyle = '#a74e34'; ctx.beginPath(); ctx.arc(p.x, p.z, 5, 0, Math.PI * 2); ctx.fill();
  const choices = document.createElement('div'); choices.className = 'chart-choices';
  for (const island of ISLANDS) {
    const label = `${island.name} · ${state.found.includes(island.id) ? 'cache found' : 'clue awaits'}`;
    choices.append(button(label, () => { selected = { x: island.x, z: island.z }; closeOverlay(); announce(`Course plotted to ${island.name}.`); }));
  }
  choices.append(button('Home harbor · bank and refit', () => { selected = HOME; closeOverlay(); announce('Course plotted to home harbor.'); }));
  const log = document.createElement('section');
  log.className = 'voyage-log';
  const heading = document.createElement('h2');
  heading.textContent = 'Voyage log';
  const entries = document.createElement('p');
  const found = ISLANDS.filter(island => state.found.includes(island.id)).map(island => `${island.name}: map fragment and ${island.value} coins`);
  if (state.vaultFound) found.push('Hidden vault: Star Compass and 500 coins');
  entries.textContent = found.length ? found.join(' · ') : 'No discoveries yet. Your first clue is at Twin Palm Cove.';
  log.append(heading, entries);
  body.append(intro, map, choices, log);
  showPanel('Treasure chart', body);
}

function harborPanel(): void {
  const body = document.createElement('div');
  const summary = document.createElement('p'); summary.className = 'panel-intro';
  summary.textContent = `Banked ${state.bank} coins · aboard ${state.cargo} coins`;
  const tier = boatTier(state);
  const next = BOAT_REWARDS[tier];
  const fittings = document.createElement('section');
  fittings.className = 'voyage-log';
  const heading = document.createElement('h2');
  heading.textContent = 'Boat treasures';
  const list = document.createElement('p');
  list.textContent = tier ? BOAT_REWARDS.slice(0, tier).map(reward => reward.name).join(' · ') :
    'Your boat gains decorations as you collect treasure.';
  const progress = document.createElement('p');
  progress.textContent = next ? `${next.name} in ${next.coins - wealth(state)} more coins.` : 'All decorations fitted.';
  fittings.append(heading, list, progress);
  const choices = document.createElement('div'); choices.className = 'panel-choices';
  const sails = button(state.sailUpgrade ? 'Faster sails · fitted' : `Faster sails · ${SAIL_COST} coins`,
    () => { apply(upgradeSails(state)); harborPanel(); });
  sails.disabled = !!state.sailUpgrade || state.bank < SAIL_COST;
  choices.append(sails);
  if (state.vaultFound) choices.append(button('Begin another voyage', () => { const result = replay(state); apply(result); if (result.success) closeOverlay(); }));
  body.append(summary, fittings, choices);
  showPanel('Home harbor', body);
}

function pausePanel(): void {
  const body = document.createElement('div');
  const controls = document.createElement('p'); controls.className = 'panel-intro';
  controls.textContent = touchMode
    ? 'Hold the thumb stick to move and turn; release to stop. Sail into any island to land, and walk into the sea to leave. Drag the view to look around ashore.'
    : 'Hold W/S or the up/down arrows to move, and A/D or left/right to turn. Release to stop. Sail into any island to land; walk into the sea to leave.';
  controls.textContent += ' Wind is shown by where it blows from. Tap the trim button or press T to cycle Auto, Close, Reach and Run. Match the suggested trim to outrun Auto. Steer across headwinds and compensate for currents.';
  const choices = document.createElement('div'); choices.className = 'panel-choices';
  choices.append(button(state.muted ? 'Sound · off' : 'Sound · on', () => {
    state = { ...state, muted: !state.muted };
    audio.setMuted(state.muted);
    if (!state.muted) audio.start().catch(error => announce(`Audio unavailable: ${error instanceof Error ? error.message : String(error)}`));
    persist(); pausePanel();
  }));
  choices.append(button(state.reducedMotion ? 'Reduced motion · on' : 'Reduced motion · off', () => {
    state = { ...state, reducedMotion: !state.reducedMotion }; persist(); pausePanel();
  }));
  if (damagedSave && store) choices.append(button('Reset damaged local save', () => {
    const confirmation = document.createElement('div');
    const explanation = document.createElement('p');
    explanation.className = 'panel-intro';
    explanation.textContent = 'The saved voyage and its backup are unreadable. Starting fresh replaces the damaged current save.';
    confirmation.append(explanation, button('Replace damaged save and start fresh', () => {
      state = newGame(); storageBlocked = false; damagedSave = false; persist(); closeOverlay();
      announce('A new voyage has begun.');
    }), button('Keep damaged save untouched', pausePanel));
    showPanel('Reset damaged save?', confirmation);
  }));
  choices.append(button('Call harbor tow · lose half aboard', () => { apply(rescue(state)); selected = HOME; closeOverlay(); }));
  choices.append(button('Resume voyage', closeOverlay));
  body.append(controls, choices);
  showPanel('Voyage paused', body);
}

element<HTMLButtonElement>('#chart').addEventListener('click', chartPanel);
minimapButton.addEventListener('click', chartPanel);
element<HTMLButtonElement>('#pause').addEventListener('click', pausePanel);
function cycleTrim(): void {
  if (paused || state.mode !== 'sea') return;
  trimSetting = TRIMS[(TRIMS.indexOf(trimSetting) + 1) % TRIMS.length];
  updateHud();
}
trimButton.addEventListener('click', cycleTrim);
action.addEventListener('click', () => {
  if (state.mode === 'land') {
    const result = dig(state);
    if (result.success) apply(result);
    else {
      digMiss = result.message;
      updateHud();
    }
  } else if (action.textContent === 'Harbor') harborPanel();
  else if (action.textContent === 'Bank') apply(bankHaul(state));
});
stick.addEventListener('pointerdown', () => { if (state.mode === 'land') chestUntil = 0; });

for (const control of app.querySelectorAll<HTMLButtonElement>('[data-hold]')) {
  const key = control.dataset.hold!;
  control.addEventListener('pointerdown', event => { event.preventDefault(); control.setPointerCapture(event.pointerId); held.add(key); });
  const release = () => held.delete(key);
  control.addEventListener('pointerup', release);
  control.addEventListener('pointercancel', release);
  control.addEventListener('lostpointercapture', release);
}
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') { if (overlay.hidden) pausePanel(); else closeOverlay(); return; }
  if (paused || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const key = event.key.toLowerCase();
  if (key === 't' && !event.repeat) cycleTrim();
  if (['w', 's', 'a', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
    if (event.repeat && !keys.has(key)) return;
    if (state.mode === 'land') chestUntil = 0;
    event.preventDefault(); keys.add(key);
  }
});
window.addEventListener('keyup', event => keys.delete(event.key.toLowerCase()));
window.addEventListener('blur', () => {
  resetTouch();
});
document.addEventListener('visibilitychange', () => {
  resetTouch();
  previousTime = 0;
  if (document.hidden) {
    state = { ...state, speed: 0, sailing: false, trim: 0 };
    persist();
    if (mobileLifecycle && !paused) pausePanel();
  } else renderDirty = true;
});
renderer.domElement.addEventListener('pointerdown', event => {
  if (paused) return;
  if (state.mode === 'land') chestUntil = 0;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
  renderer.domElement.setPointerCapture(event.pointerId);
});
renderer.domElement.addEventListener('pointermove', event => {
  if (!pointer || pointer.id !== event.pointerId || paused) return;
  const dx = event.clientX - pointer.x;
  const dy = event.clientY - pointer.y;
  if (state.mode === 'sea') state = { ...state, heading: state.heading + dx * 0.004 };
  else { lookYaw += dx * 0.004; lookPitch = Math.max(-1.35, Math.min(0.5, lookPitch - dy * 0.003)); }
  pointer.x = event.clientX; pointer.y = event.clientY;
});
const clearPointer = (event: PointerEvent) => { if (pointer?.id === event.pointerId) pointer = null; };
renderer.domElement.addEventListener('pointerup', clearPointer);
renderer.domElement.addEventListener('pointercancel', clearPointer);
renderer.domElement.addEventListener('lostpointercapture', clearPointer);
document.addEventListener('pointerdown', () => {
  if (!state.muted) audio.start().catch(error => announce(`Audio unavailable: ${error instanceof Error ? error.message : String(error)}`));
}, { once: true });

function moveOnLand(dt: number): void {
  const island = currentIsland();
  if (!island) return;
  const turning = (held.has('right') || keys.has('d') || keys.has('arrowright') ? 1 : 0) -
    (held.has('left') || keys.has('a') || keys.has('arrowleft') ? 1 : 0);
  lookYaw += Math.max(-1, Math.min(1, turning + touchControls.x)) * dt * 1.6;
  const movement = (held.has('forward') || keys.has('w') || keys.has('arrowup') ? 1 : 0) -
    (held.has('back') || keys.has('s') || keys.has('arrowdown') ? 1 : 0);
  const forward = Math.max(-1, Math.min(1, movement - touchControls.y));
  const previous = state;
  const speed = state.landmarkReached ? 2.8 : 4.5;
  state = walkStep(state, { x: Math.sin(lookYaw) * forward * dt * speed,
    z: -Math.cos(lookYaw) * forward * dt * speed });
  if (distance(previous.position, state.position) > 0) digMiss = '';
  if (!previous.landmarkReached && state.landmarkReached) {
    audio.sound(520);
    persist();
  }
}

function updateCamera(): void {
  const heading = state.heading;
  world.boat.position.set(state.boat.x, 0, state.boat.z);
  world.boat.rotation.y = -heading;
  const reveal = state.mode === 'land' && chestLocation && elapsed < chestUntil;
  if (reveal && chestLocation) {
    let dx = chestLocation.x - state.position.x;
    let dz = chestLocation.z - state.position.z;
    const length = Math.hypot(dx, dz);
    if (length < 0.1) { dx = Math.sin(lookYaw); dz = -Math.cos(lookYaw); }
    else { dx /= length; dz /= length; }
    const cameraX = chestLocation.x - dx * 5;
    const cameraZ = chestLocation.z - dz * 5;
    const chestGround = world.groundHeight(chestLocation.x, chestLocation.z);
    const cameraGround = world.groundHeight(cameraX, cameraZ);
    world.camera.position.set(cameraX, Math.max(cameraGround, chestGround) + 3.2, cameraZ);
    world.camera.lookAt(chestLocation.x, chestGround + 0.6, chestLocation.z);
  } else if (state.mode === 'sea') {
    const distanceToShore = Math.min(...ISLANDS.map(island =>
      distance(state.position, island) < 40 ? shoreDistance(island, state.position) : 40));
    const coastalLift = Math.max(0, Math.min(1, (20 - distanceToShore) / 12));
    const back = THREE.MathUtils.lerp(window.innerWidth < window.innerHeight ? 20 : 13, 4, coastalLift);
    const side = THREE.MathUtils.lerp(window.innerWidth < window.innerHeight ? -4 : -6, -14, coastalLift);
    let cameraPoint = { x: state.position.x - Math.sin(heading) * back + Math.cos(heading) * side,
      z: state.position.z + Math.cos(heading) * back + Math.sin(heading) * side };
    for (const island of ISLANDS) {
      if (distance(cameraPoint, island) < 32 && shoreDistance(island, cameraPoint) < 2)
        cameraPoint = shorePoint(island, cameraPoint, 2.2);
    }
    world.camera.position.set(cameraPoint.x, Math.max(7 + coastalLift * 2.5,
      waveHeight(cameraPoint.x, cameraPoint.z, state.reducedMotion ? 0 : elapsed) + 4), cameraPoint.z);
    const ahead = THREE.MathUtils.lerp(12, 6, coastalLift);
    world.camera.lookAt(state.position.x + Math.sin(heading) * ahead, 2,
      state.position.z - Math.cos(heading) * ahead);
  } else {
    const eye = world.groundHeight(state.position.x, state.position.z) + 1.75;
    const pitch = Math.max(-1.4, lookPitch - (state.landmarkReached ? .42 : 0));
    world.camera.position.set(state.position.x, eye, state.position.z);
    world.camera.lookAt(state.position.x + Math.sin(lookYaw) * 20,
      eye + Math.tan(pitch) * 20, state.position.z - Math.cos(lookYaw) * 20);
  }
  world.chest.visible = Boolean(chestLocation && elapsed < chestUntil);
  if (chestLocation) {
    const rise = Math.min(1, Math.max(0, (elapsed - chestStart) * 2));
    world.chest.position.set(chestLocation.x, world.groundHeight(chestLocation.x, chestLocation.z) - 0.7 + rise * 0.7, chestLocation.z);
  }
}

let slowTime = 0;
let activeSamples = 0;
let windowTime = 0;
let slowWindows = 0;
function frame(now: number): void {
  const dt = previousTime ? Math.min((now - previousTime) / 1000, 0.1) : 0;
  const rawDelta = previousTime ? (now - previousTime) / 1000 : 0;
  previousTime = now;
  if (!paused && !document.hidden) {
    elapsed += dt;
    const priorMode = state.mode;
    if (state.mode === 'sea') {
      const turn = (held.has('right') || keys.has('d') || keys.has('arrowright') ? 1 : 0) -
        (held.has('left') || keys.has('a') || keys.has('arrowleft') ? 1 : 0);
      const throttle = (held.has('forward') || keys.has('w') || keys.has('arrowup') ? 1 : 0) -
        (held.has('back') || keys.has('s') || keys.has('arrowdown') ? 1 : 0) - touchControls.y;
      state = sailingStep(state, dt, Math.max(-1, Math.min(1, turn + touchControls.x)),
        Math.max(-1, Math.min(1, throttle)), elapsed, trimSetting);
    } else moveOnLand(dt);
    if (state.mode !== priorMode) {
      resetTouch();
      if (state.mode === 'land') {
        lookYaw = state.heading;
        lookPitch = -.07;
        selected = null;
        notice.classList.remove('visible');
      } else {
        lookYaw = state.heading;
        announce('Back aboard. Hold to sail.');
      }
      persist();
    }
    if (elapsed - savedAt > 4) { savedAt = elapsed; persist(); }
    if (qualityArg !== 'high' && qualityArg !== 'low' && effectiveQuality === 'high') {
      windowTime += rawDelta;
      activeSamples++;
      if (rawDelta > 0.045) slowTime++;
      if (windowTime >= 4) {
        slowWindows = activeSamples >= 2 && slowTime / activeSamples > 0.65 ? slowWindows + 1 : 0;
        windowTime = 0; activeSamples = 0; slowTime = 0;
        if (slowWindows >= 2) {
          effectiveQuality = 'low'; renderer.domElement.dataset.quality = 'low';
          world.useLowDetail();
          renderer.setPixelRatio(1); renderer.shadowMap.enabled = false; resize();
          announce('Lowered rendering quality for smoother sailing.');
        }
      }
    }
    updateCamera();
    world.update(elapsed, state.reducedMotion, state.speed, trimSetting, dt);
    updateHud();
  }
  if (!document.hidden && (!paused || renderDirty)) {
    if (renderer.shadowMap.enabled &&
        (now - lastShadowTime > 700 || world.boat.position.distanceToSquared(lastShadowPosition) > 4)) {
      renderer.shadowMap.needsUpdate = true;
      lastShadowTime = now;
      lastShadowPosition.copy(world.boat.position);
    }
    renderer.render(world.scene, world.camera);
    renderDirty = false;
  }
  requestAnimationFrame(frame);
}

async function start(): Promise<void> {
  try {
    store = await GameStore.open();
    const result = await store.read();
    if (result.save) state = resolveSeaPosition({ ...result.save, speed: 0, trim: 0, sailing: false });
    if (result.recovered) announce('Recovered your voyage from its last good save.', 9000);
    if (result.damaged) {
      storageBlocked = true;
      damagedSave = true;
      announce('Saved voyage is damaged. It was left untouched. Open Pause to start fresh.', 14000);
    }
  } catch (error) {
    storageBlocked = true;
    announce(`Local saving unavailable: ${error instanceof Error ? error.message : String(error)}. Your voyage is temporary.`, 14000);
  }
  audio.setMuted(state.muted);
  lookYaw = state.heading;
  updateCamera();
  updateHud();
  requestAnimationFrame(frame);
}

start().catch(error => { announce(`Unable to start: ${error instanceof Error ? error.message : String(error)}`, 20000); });
