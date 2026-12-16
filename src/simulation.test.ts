import { describe, expect, it } from 'vitest';
import { bankHaul, boatTier, cacheAt, dig, ISLANDS, landmarkAt, newGame, replay, rescue, shoreSearch, upgradeSails, VAULT } from './simulation';
import { edgeWarning, plotCourse, resolveSeaPosition, sailPlan, sailingStep, shoreHint, walkStep } from './sailing';
import { nearestShorePoint, shoreContact, shoreDistance, shorePoint, shoreRadius, terrainHeight } from './shoreline';
import { waveHeight } from './waves';

describe('expedition rules', () => {
  it('guides a boat from harbor past the cove to either distant island', () => {
    for (const destination of ISLANDS.slice(1)) {
      let state = newGame();
      for (let i = 0; i < 400 && state.mode === 'sea'; i++) {
        const [aim] = plotCourse(state.position, destination);
        const heading = Math.atan2(aim.x - state.position.x, state.position.z - aim.z);
        state = sailingStep({ ...state, heading }, .1, 0, 1, i / 10, 'Auto', true);
      }
      expect(state.island).toBe(destination.id);
    }
  });
  it('warns inward before the edge, brakes there and permits a return', () => {
    expect(edgeWarning({ x: 0, z: 43 })).toBe('north');
    expect(edgeWarning({ x: -96, z: -255 })).toBe('southeast');
    const position = { x: 0, z: 49.9 };
    const stopped = sailingStep({ ...newGame(), position, boat: position, speed: -3 }, .2, 0, -1);
    expect(stopped.position.z).toBe(50);
    expect(stopped.speed).toBe(0);
    expect(sailingStep(stopped, .2, 0, -1).position).toEqual(stopped.position);
    expect(sailingStep(stopped, .2, 0, 1).position.z).toBeLessThan(50);
  });
  it('corrects sideways drift at the clue distance before promising a dig', () => {
    const island = ISLANDS[0];
    const state = { ...newGame(), mode: 'land' as const, island: island.id, landmarkReached: true,
      position: { x: 1, z: .62 } };
    expect(shoreSearch(state, island)).toMatchObject({ paces: '5 paces east', correction: 'north', ready: false });
    const corrected = walkStep(state, { x: 0, z: -1 });
    expect(shoreSearch(corrected, island)).toMatchObject({ correction: null, ready: true });
    expect(dig(corrected).success).toBe(true);
    const vault = { ...state, found: ISLANDS.map(item => item.id), position: { x: -6, z: -7 } };
    expect(shoreSearch(vault, island)).toMatchObject({ paces: '6 paces north', correction: 'east', ready: false });
  });
  it('sweeps fast approaches onto every island from all sides and leaves at the actual exit', () => {
    for (const island of ISLANDS) for (let i = 0; i < 64; i++) {
      const angle = i * Math.PI / 32;
      const direction = { x: Math.cos(angle), z: Math.sin(angle) };
      const origin = { x: island.x + direction.x * 40, z: island.z + direction.z * 40 };
      const position = shorePoint(island, origin, 9.5);
      const heading = Math.atan2(-direction.x, direction.z);
      const landed = sailingStep({ ...newGame(), position, boat: position, heading, speed: 12 }, 1, 0, 1);
      expect(landed.mode).toBe('land');
      expect(landed.island).toBe(island.id);
      expect(shoreDistance(island, landed.boat)).toBeGreaterThan(6.18);
      for (let j = 0; j < 16; j++) {
        const hullAngle = j * Math.PI / 8;
        expect(shoreDistance(island, { x: landed.boat.x + Math.cos(hullAngle) * 5,
          z: landed.boat.z + Math.sin(hullAngle) * 5 })).toBeGreaterThan(1.0);
      }
      expect(shoreDistance(island, landed.position)).toBeLessThan(-1.7);
      expect(shoreDistance(island, landed.position)).toBeGreaterThan(-2.2);
      const left = walkStep(landed, { x: direction.x * 7, z: direction.z * 7 });
      expect(left.mode).toBe('sea');
      expect(shoreDistance(island, left.position)).toBeGreaterThan(6.18);
      expect(Math.hypot(left.position.x - (landed.position.x + direction.x * 7),
        left.position.z - (landed.position.z + direction.z * 7))).toBeLessThan(9);
      expect(sailingStep(left, .1, 0, 0).mode).toBe('sea');
      expect(sailingStep(left, .5, 0, -1).mode).toBe('land');
    }
  });
  it('slows near shore and glides past a beach unless driven into it', () => {
    const island = ISLANDS[0];
    const position = shorePoint(island, newGame().position, 6.3);
    const { nx, nz } = shoreContact(island, position);
    const heading = Math.atan2(-nx, nz);
    const approach = { ...newGame(), position, boat: position, heading, speed: 6 };
    expect(shoreHint(approach, 1)).toMatch(/to land/);
    expect(sailingStep(approach, .1, 0, 1).heading).toBeCloseTo(heading);
    expect(sailingStep(approach, .1, 0, 0).mode).toBe('sea');
    const passing = { ...approach, heading: heading + Math.PI / 2 - .2 };
    expect(shoreHint(passing, 1)).toBe('');
    const glide = sailingStep(passing, .3, 0, 1, 0, 'Auto', true);
    expect(glide.mode).toBe('sea');
    expect(glide.speed).toBeLessThan(6);
    expect(shoreDistance(island, glide.position)).toBeGreaterThanOrEqual(6.2);
    expect(Math.hypot(glide.position.x - position.x, glide.position.z - position.z)).toBeGreaterThan(1);
  });
  it('lets the player wade back to shore before boarding', () => {
    const island = ISLANDS[0];
    const position = shorePoint(island, newGame().position, -1);
    const beach = { ...newGame(), position, mode: 'land' as const, island: island.id, landmarkReached: true };
    const wading = walkStep(beach, { x: 0, z: 2 });
    expect(wading.mode).toBe('land');
    expect(shoreHint(wading, 0)).toMatch(/to board/);
    expect(wading.boat.z).toBeLessThan(beach.boat.z);
    const back = walkStep(wading, { x: 0, z: -2 });
    expect(shoreHint(back, 0)).toBe('');
    expect(back.landmarkReached).toBe(true);
    const aboard = walkStep(wading, { x: 0, z: 3 });
    expect(aboard.mode).toBe('sea');
    expect(aboard.landmarkReached).toBe(false);
    expect(sailingStep(aboard, .5, 0, 1).position.z).toBeGreaterThan(aboard.position.z);
  });
  it('matches terrain waterline and resolves old saves inside an island without losing progress', () => {
    const island = ISLANDS[0];
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12;
      const radius = shoreRadius(island, angle);
      expect(terrainHeight(Math.cos(angle) * radius, Math.sin(angle) * radius, 1)).toBeCloseTo(0, 3);
    }
    const old = { ...newGame(), position: { ...island }, boat: { ...island }, cargo: 80, found: ['rocks' as const] };
    const safe = resolveSeaPosition(old);
    expect(shoreDistance(island, safe.position)).toBeGreaterThan(6.18);
    expect([safe.cargo, safe.found]).toEqual([80, ['rocks']]);
  });
  it('catches a long grazing sweep even when both endpoints are offshore', () => {
    const island = ISLANDS[0];
    const z = island.z + shoreRadius(island, Math.PI / 2) + 6.05;
    const position = { x: island.x - 30, z };
    expect(shoreDistance(island, position)).toBeGreaterThan(6.2);
    expect(shoreDistance(island, { x: island.x + 40, z })).toBeGreaterThan(6.2);
    const result = sailingStep({ ...newGame(), position, boat: position, heading: Math.PI / 2, speed: 800 }, 1, 0, 1);
    expect(result.mode).toBe('land');
    expect(result.position.z).toBeGreaterThan(island.z);
  });
  it('points distant guidance to the nearest shore instead of the marked beach', () => {
    const island = ISLANDS[0];
    const from = { x: -65, z: -230 };
    const target = nearestShorePoint(island, from);
    expect(Math.abs(shoreDistance(island, target))).toBeLessThan(.01);
    expect(Math.hypot(target.x - from.x, target.z - from.z)).toBeLessThan(
      Math.hypot(island.beach.x - from.x, island.beach.z - from.z) - 15);
  });
  it('uses hold-to-move with damping, turns while stopped, and reverses without wind drift', () => {
    const start = newGame();
    const turned = sailingStep(start, .5, 1, 0);
    expect(turned.heading).toBeCloseTo(.8);
    expect(turned.position).toEqual(start.position);
    let moving = sailingStep(start, .5, 0, 1);
    expect(moving.position.z).toBeLessThan(start.position.z);
    for (let i = 0; i < 30; i++) moving = sailingStep(moving, .1, 0, 0);
    expect(moving.speed).toBe(0);
    const stopped = sailingStep(moving, 1, 0, 0);
    expect(stopped.position).toEqual(moving.position);
    expect(sailingStep(start, .5, 0, -1).position.z).toBeGreaterThan(start.position.z);
  });
  it('keeps sailing through southern swells even from a stranded legacy voyage', () => {
    const position = { x: 0, z: -175 };
    const stranded = { ...newGame(), position, boat: position, hull: 0, cargo: 80 };
    const moving = sailingStep(stranded, 1, 0, 1);
    expect(moving.sailing).toBe(true);
    expect(moving.position.z).toBeLessThan(-175);
    expect(moving.cargo).toBe(80);
  });
  it('rewards matching trim and sailing across the wind', () => {
    const start = newGame();
    const { windFrom } = sailPlan(start.position, 0, 0, 'Auto');
    const reach = { ...start, heading: windFrom + Math.PI / 2 };
    const auto = sailingStep(reach, .5, 0, 1);
    const matched = sailingStep(reach, .5, 0, 1, 0, 'Reach');
    const tight = sailingStep(reach, .5, 0, 1, 0, 'Close');
    expect(matched.speed).toBeGreaterThan(auto.speed);
    expect(auto.speed).toBeGreaterThan(tight.speed);
    expect(tight.trim).toBeLessThan(auto.trim);
    const headwind = sailingStep({ ...start, heading: windFrom }, .5, 0, 1);
    expect(headwind.speed).toBeGreaterThan(0);
    expect(headwind.speed).toBeLessThan(auto.speed * .6);
    const run = sailingStep({ ...start, heading: windFrom + Math.PI }, .5, 0, 1);
    expect(run.trim).toBeGreaterThan(auto.trim);
    expect(run.speed).toBeGreaterThan(headwind.speed);
  });
  it('changes wind and tidal set over time without moving a stopped boat', () => {
    const start = newGame();
    const ebb = sailingStep(start, .5, 0, 1, 0);
    const flood = sailingStep(start, .5, 0, 1, 20);
    expect(ebb.position.x).toBeLessThan(start.position.x);
    expect(flood.position.x).toBeGreaterThan(start.position.x);
    expect(ebb.speed).not.toBeCloseTo(flood.speed, 2);
    expect(sailingStep(start, .5, 0, 0, 20).position).toEqual(start.position);
  });
  it('moves a coherent wave field with time and damps it near shore', () => {
    const first = waveHeight(40, 35, 1);
    expect(waveHeight(40, 35, 2)).not.toBeCloseTo(first, 4);
    expect(Math.abs(waveHeight(40, 35, 1) - waveHeight(40.001, 35, 1))).toBeLessThan(.001);
    let shoreEnergy = 0, seaEnergy = 0, stormEnergy = 0;
    for (let i = 0; i < 1000; i++) {
      shoreEnergy += waveHeight(0, -5, i * .2) ** 2;
      seaEnergy += waveHeight(80, 35, i * .2) ** 2;
      stormEnergy += waveHeight(80, -210, i * .2) ** 2;
      expect(Math.abs(waveHeight(80, 35, i * .2))).toBeLessThan(1.3);
    }
    expect(Math.sqrt(shoreEnergy / seaEnergy)).toBeGreaterThan(.25);
    expect(Math.sqrt(shoreEnergy / seaEnergy)).toBeLessThan(.45);
    expect(Math.sqrt(stormEnergy / seaEnergy)).toBeGreaterThan(1.3);
  });
  it('blocks the straight beach shortcut and resets the landmark after departure or tow', () => {
    const island = ISLANDS[0];
    const beach = { ...newGame(), mode: 'land' as const, island: island.id, position: { x: 1, z: 8 } };
    const shortcut = walkStep(beach, { x: 0, z: -9 });
    expect(shortcut.position).toEqual(cacheAt(island));
    expect(dig(shortcut).success).toBe(false);
    expect(shoreSearch(shortcut, island)?.inArea).toBe(false);
    const trail = walkStep(shortcut, { x: -5, z: 0 });
    expect(trail.landmarkReached).toBe(true);
    expect(walkStep(trail, { x: 0, z: 25 }).landmarkReached).toBe(false);
    expect(rescue(trail).state.landmarkReached).toBe(false);
  });
  it('counts net eastward paces and allows misses in the broader search area', () => {
    const island = ISLANDS[0];
    const atPalms = walkStep({ ...newGame(), mode: 'land', island: island.id, position: landmarkAt(island) }, { x: 0, z: 0 });
    const east = walkStep(atPalms, { x: 3, z: 0 });
    expect(shoreSearch(east, island)).toMatchObject({ inArea: true, paces: '3 paces east' });
    expect(dig(east)).toMatchObject({ success: false, state: east });
    const detour = walkStep(east, { x: -2, z: -4 });
    expect(shoreSearch(detour, island)).toMatchObject({ inArea: false, paces: '1 pace east' });
    const back = walkStep(detour, { x: -2, z: 0 });
    expect(shoreSearch(back, island)?.paces).toBe('1 pace west');
    const glint = walkStep(east, { x: 2, z: 0 });
    expect(dig(glint)).toMatchObject({ success: true, state: { cargo: 80 } });
  });
  it('requires an accurate shore dig and reveals the vault only after all three caches', () => {
    let state = newGame();
    expect(dig(state).success).toBe(false);
    for (const island of ISLANDS) {
      state = { ...state, mode: 'land', island: island.id, position: { ...island.beach } };
      expect(dig(state).success).toBe(false);
      expect(dig({ ...state, position: cacheAt(island) }).success).toBe(false);
      state = walkStep({ ...state, position: landmarkAt(island) }, { x: .1, z: 0 });
      state = dig(walkStep(state, { x: 4.9, z: 0 })).state;
      expect(boatTier(state)).toBe(state.found.length);
      expect(shoreSearch(state, island)).toBeNull();
    }
    expect(state.cargo).toBe(470);
    expect(state.found).toHaveLength(3);
    state = { ...state, island: 'cove', position: VAULT };
    expect(dig(state).success).toBe(false);
    state = walkStep(state, { x: 0, z: 6 });
    state = walkStep(state, { x: 0, z: -6 });
    expect(shoreSearch(state, ISLANDS[0])).toMatchObject({ vault: true, paces: '6 paces north' });
    state = dig(state).state;
    expect(state.vaultFound).toBe(true);
    expect(state.cargo).toBe(970);
    expect(boatTier(state)).toBe(4);
    expect(dig(state).success).toBe(false);
  });
  it('keeps boat decorations through banking, buying sails and replay', () => {
    let state = { ...newGame(), cargo: 970 };
    expect(bankHaul({ ...state, position: { x: 80, z: 0 } }).success).toBe(false);
    state = bankHaul(state).state;
    expect([state.bank, state.cargo, boatTier(state)]).toEqual([970, 0, 4]);
    expect(upgradeSails({ ...state, position: { x: 80, z: 0 } }).success).toBe(false);
    state = upgradeSails(state).state;
    expect([state.bank, state.sailUpgrade, boatTier(state)]).toEqual([870, 1, 4]);
    expect(upgradeSails(state).success).toBe(false);
    expect(replay(state).success).toBe(false);
    state = replay({ ...state, vaultFound: true }).state;
    expect([state.bank, state.sailUpgrade, state.voyage, boatTier(state)]).toEqual([870, 1, 2, 4]);
    expect(boatTier({ ...state, cargo: 969 })).toBe(4);
    expect(boatTier({ ...state, cargo: 970 })).toBe(5);
  });
  it('offers a rescue without losing banked coins', () => {
    const state = { ...newGame(), cargo: 80, bank: 90 };
    const recovered = rescue(state).state;
    expect([recovered.cargo, recovered.bank]).toEqual([40, 90]);
    expect(recovered.position).toEqual({ x: 0, z: 32 });
  });
});
