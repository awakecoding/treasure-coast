export type Mode = 'sea' | 'land';
export type Point = { x: number; z: number };
export type IslandId = 'cove' | 'rocks' | 'mast';
export type Island = {
  id: IslandId;
  name: string;
  x: number;
  z: number;
  beach: Point;
  landmarkX: number;
  landmarkZ: number;
  clue: string;
  value: number;
};

export const ISLANDS: Island[] = [
  { id: 'cove', name: 'Twin Palm Cove', x: 0, z: -5, beach: { x: 0, z: 12 }, landmarkX: -4, landmarkZ: -1,
    clue: 'From the twin palms, walk five paces east. Dig where the sand catches the evening light.', value: 80 },
  { id: 'rocks', name: 'Split Rock Key', x: 65, z: -125, beach: { x: 65, z: -108 }, landmarkX: 61, landmarkZ: -122,
    clue: 'Find the split rock. The old captain buried a chest five paces east of it.', value: 150 },
  { id: 'mast', name: 'Last Mast Island', x: -55, z: -230, beach: { x: -55, z: -213 }, landmarkX: -59, landmarkZ: -227,
    clue: 'From the old mast, walk five paces east. Listen for the strongest signal.', value: 240 },
];

export const HOME: Point = { x: 0, z: 32 };
export const VAULT: Point = { x: -4, z: -7 };
export const VAULT_VALUE = 500;
export const maxHull = (state: GameState): number => 100 + state.hullUpgrade * 40;
export const cacheAt = (island: Island): Point => ({ x: island.landmarkX + 5, z: island.landmarkZ });
export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.z - b.z);

export interface GameState {
  version: 1;
  mode: Mode;
  position: Point;
  boat: Point;
  heading: number;
  speed: number;
  sailing: boolean;
  trim: number;
  island: IslandId | null;
  hull: number;
  cargo: number;
  bank: number;
  found: IslandId[];
  vaultFound: boolean;
  sailUpgrade: number;
  hullUpgrade: number;
  voyage: number;
  muted: boolean;
  reducedMotion: boolean;
}

export function newGame(): GameState {
  return {
    version: 1, mode: 'sea', position: { ...HOME }, boat: { ...HOME }, heading: 0, speed: 0,
    sailing: false, trim: 0, island: null, hull: 100, cargo: 0, bank: 0, found: [], vaultFound: false,
    sailUpgrade: 0, hullUpgrade: 0, voyage: 1, muted: false, reducedMotion: false,
  };
}

export function nextTarget(state: GameState): Island | null {
  return ISLANDS.find(island => !state.found.includes(island.id)) ?? (state.vaultFound ? null : ISLANDS[0]);
}

export function shoreTarget(state: GameState, island: Island): Point | null {
  if (!state.found.includes(island.id)) return cacheAt(island);
  if (state.found.length === ISLANDS.length && !state.vaultFound && island.id === 'cove') return VAULT;
  return null;
}

export type Result = { state: GameState; message: string; success: boolean; treasure?: Point };
const fail = (state: GameState, message: string): Result => ({ state, message, success: false });

export function dig(state: GameState): Result {
  if (state.mode !== 'land') return fail(state, 'Reach an island before digging.');
  const island = ISLANDS.find(item => item.id === state.island);
  if (!island) return fail(state, 'This shore is not charted.');
  const target = shoreTarget(state, island);
  if (!target) return fail(state, 'No more caches are marked on this island.');
  if (distance(state.position, target) > 2.4) return fail(state, 'Nothing here. Follow the clue and watch the signal.');
  if (!state.found.includes(island.id)) {
    const found = [...state.found, island.id];
    return { state: { ...state, found, cargo: state.cargo + island.value }, treasure: target, success: true,
      message: `A chest! ${island.value} coins and a map fragment. ${found.length === 3 ? 'The fragments reveal a vault north of the twin palms.' : 'The chart reveals another island.'}` };
  }
  return { state: { ...state, vaultFound: true, cargo: state.cargo + VAULT_VALUE }, treasure: target, success: true,
    message: `The hidden vault! You found the Star Compass and ${VAULT_VALUE} coins. Return to port to bank your haul.` };
}

export function bankHaul(state: GameState): Result {
  if (state.mode !== 'sea' || distance(state.position, HOME) > 16) return fail(state, 'Return to the home harbor to bank your haul.');
  return { state: { ...state, bank: state.bank + state.cargo, cargo: 0, hull: maxHull(state), sailing: false, trim: 0, speed: 0 },
    message: `Banked ${state.cargo} coins. The harbor crew repaired your boat.`, success: true };
}

export function upgrade(state: GameState, kind: 'sail' | 'hull'): Result {
  if (state.mode !== 'sea' || distance(state.position, HOME) > 16) return fail(state, 'Upgrades are available at the home harbor.');
  const cost = kind === 'sail' ? 100 : 140;
  if (state[`${kind}Upgrade`] >= 1) return fail(state, 'This upgrade is already fitted.');
  if (state.bank < cost) return fail(state, `You need ${cost} banked coins.`);
  const updated = { ...state, bank: state.bank - cost, [`${kind}Upgrade`]: 1 };
  if (kind === 'hull') updated.hull = maxHull(updated);
  return { state: updated, message: kind === 'sail' ? 'New sails catch more wind.' : 'Reinforced hull fitted.', success: true };
}

export function rescue(state: GameState): Result {
  const lost = Math.floor(state.cargo / 2);
  return { state: { ...state, mode: 'sea', position: { ...HOME }, boat: { ...HOME }, island: null,
    speed: 0, sailing: false, trim: 0, hull: maxHull(state), cargo: state.cargo - lost },
    message: `The harbor crew towed you home. ${lost} coins were lost overboard.`, success: true };
}

export function replay(state: GameState): Result {
  if (!state.vaultFound || state.cargo > 0) return fail(state, 'Find the vault and bank your haul before starting a new voyage.');
  const fresh = newGame();
  return { state: { ...fresh, bank: state.bank, sailUpgrade: state.sailUpgrade, hullUpgrade: state.hullUpgrade,
    hull: maxHull(state), voyage: state.voyage + 1, muted: state.muted, reducedMotion: state.reducedMotion },
    message: 'The caches are hidden again. Your bank and upgrades remain.', success: true };
}
