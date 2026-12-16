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
  landmark: string;
  hint: string;
  clue: string;
  value: number;
};

export const ISLANDS: Island[] = [
  { id: 'cove', name: 'Twin Palm Cove', x: 0, z: -5, beach: { x: 0, z: 12 }, landmarkX: -4, landmarkZ: -1,
    landmark: 'twin palms', hint: 'Walk between the two leaning palms with red bands.',
    clue: 'Five paces east of the palms, the sand glints gold in the evening light.', value: 80 },
  { id: 'rocks', name: 'Split Rock Key', x: 65, z: -125, beach: { x: 65, z: -108 }, landmarkX: 61, landmarkZ: -122,
    landmark: 'split rock', hint: 'Look for two tall stones. Walk into the gap between them.',
    clue: 'Walk five paces east of the gap. Dig where gold flecks shine in the sand.', value: 150 },
  { id: 'mast', name: 'Last Mast Island', x: -55, z: -230, beach: { x: -55, z: -213 }, landmarkX: -59, landmarkZ: -227,
    landmark: 'old mast', hint: 'Look for a wooden crossbar and a hanging rope. Walk to the foot of the mast.',
    clue: 'Five paces east of the mast, look for a glint of gold in the sand.', value: 240 },
];

export const HOME: Point = { x: 0, z: 32 };
export const SEA = { west: -100, east: 100, north: -260, south: 50 };
export const VAULT: Point = { x: -4, z: -7 };
export const VAULT_VALUE = 500;
export const SAIL_COST = 100;
export const BOAT_REWARDS = [
  { coins: 80, name: 'Gold rails' },
  { coins: 230, name: 'Amber lanterns' },
  { coins: 470, name: 'Gilded sail borders' },
  { coins: 970, name: 'Star Compass crest' },
  { coins: 1940, name: 'Royal blue sails' },
];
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
  landmarkReached?: boolean;
  cargo: number;
  bank: number;
  found: IslandId[];
  vaultFound: boolean;
  sailUpgrade: number;
  voyage: number;
  muted: boolean;
  reducedMotion: boolean;
}

export function newGame(): GameState {
  return {
    version: 1, mode: 'sea', position: { ...HOME }, boat: { ...HOME }, heading: 0, speed: 0,
    sailing: false, trim: 0, island: null, cargo: 0, bank: 0, found: [], vaultFound: false,
    sailUpgrade: 0, voyage: 1, muted: false, reducedMotion: false,
  };
}

// Count treasure aboard immediately and keep the value of fitted upgrades.
export function wealth(state: GameState): number {
  return state.bank + state.cargo + state.sailUpgrade * SAIL_COST;
}

export function boatTier(state: GameState): number {
  const coins = wealth(state);
  const next = BOAT_REWARDS.findIndex(reward => coins < reward.coins);
  return next < 0 ? BOAT_REWARDS.length : next;
}

export function nextTarget(state: GameState): Island | null {
  return ISLANDS.find(island => !state.found.includes(island.id)) ?? (state.vaultFound ? null : ISLANDS[0]);
}

export function shoreTarget(state: GameState, island: Island): Point | null {
  if (!state.found.includes(island.id)) return cacheAt(island);
  if (state.found.length === ISLANDS.length && !state.vaultFound && island.id === 'cove') return VAULT;
  return null;
}

export const landmarkAt = (island: Island): Point => ({ x: island.landmarkX, z: island.landmarkZ });
export const LANDMARK_RADIUS = 2;
const SEARCH_RADIUS = 2.9;
const DIG_RADIUS = 1.55;

export function shoreSearch(state: GameState, island: Island) {
  const target = shoreTarget(state, island);
  if (!target || state.mode !== 'land' || state.island !== island.id) return null;
  const landmark = landmarkAt(island);
  const range = distance(state.position, state.landmarkReached ? target : landmark);
  const inArea = !!state.landmarkReached && range <= SEARCH_RADIUS;
  const vault = state.found.includes(island.id);
  // Measure displacement along the clue axis: detours and backtracking aren't extra paces.
  const offset = Math.round(vault ? landmark.z - state.position.z : state.position.x - landmark.x);
  const direction = vault ? (offset < 0 ? 'south' : 'north') : (offset < 0 ? 'west' : 'east');
  const paces = `${Math.abs(offset)} ${Math.abs(offset) === 1 ? 'pace' : 'paces'} ${direction}`;
  const ready = inArea && range <= DIG_RADIUS;
  const crossTrack = vault ? target.x - state.position.x : target.z - state.position.z;
  const correction = state.landmarkReached && !ready && offset === (vault ? 6 : 5)
    ? (vault ? (crossTrack > 0 ? 'east' : 'west') : (crossTrack > 0 ? 'south' : 'north'))
    : null;
  return { target, range, inArea, ready, correction, vault, paces };
}

export type Result = { state: GameState; message: string; success: boolean; treasure?: Point };
const fail = (state: GameState, message: string): Result => ({ state, message, success: false });

export function dig(state: GameState): Result {
  if (state.mode !== 'land') return fail(state, 'Reach an island before digging.');
  const island = ISLANDS.find(item => item.id === state.island);
  if (!island) return fail(state, 'This shore is not charted.');
  const search = shoreSearch(state, island);
  if (!search) return fail(state, 'No more caches are marked on this island.');
  if (!state.landmarkReached) return fail(state, `Find the ${island.landmark} first.`);
  if (!search.inArea) return fail(state, 'Follow the clue to the search area.');
  if (!search.ready) return fail(state, search.correction ? `Move ${search.correction}.` : 'Move closer.');
  const { target } = search;
  if (!state.found.includes(island.id)) {
    const found = [...state.found, island.id];
    return { state: { ...state, landmarkReached: false, found, cargo: state.cargo + island.value }, treasure: target, success: true,
      message: `A chest! ${island.value} coins and a map fragment. ${found.length === 3 ? 'The fragments reveal a vault north of the twin palms.' : 'The chart reveals another island.'}` };
  }
  return { state: { ...state, landmarkReached: false, vaultFound: true, cargo: state.cargo + VAULT_VALUE }, treasure: target, success: true,
    message: `The hidden vault! You found the Star Compass and ${VAULT_VALUE} coins. Return to port to bank your haul.` };
}

export function bankHaul(state: GameState): Result {
  if (state.mode !== 'sea' || distance(state.position, HOME) > 16) return fail(state, 'Return to the home harbor to bank your haul.');
  return { state: { ...state, bank: state.bank + state.cargo, cargo: 0, sailing: false, trim: 0, speed: 0 },
    message: `Banked ${state.cargo} coins.`, success: true };
}

export function upgradeSails(state: GameState): Result {
  if (state.mode !== 'sea' || distance(state.position, HOME) > 16) return fail(state, 'Upgrades are available at the home harbor.');
  if (state.sailUpgrade) return fail(state, 'This upgrade is already fitted.');
  if (state.bank < SAIL_COST) return fail(state, `You need ${SAIL_COST} banked coins.`);
  return { state: { ...state, bank: state.bank - SAIL_COST, sailUpgrade: 1 },
    message: 'New sails catch more wind.', success: true };
}

export function rescue(state: GameState): Result {
  const lost = Math.floor(state.cargo / 2);
  return { state: { ...state, mode: 'sea', position: { ...HOME }, boat: { ...HOME }, island: null, landmarkReached: false,
    speed: 0, sailing: false, trim: 0, cargo: state.cargo - lost },
    message: `The harbor crew towed you home. ${lost} coins were lost overboard.`, success: true };
}

export function replay(state: GameState): Result {
  if (!state.vaultFound || state.cargo > 0) return fail(state, 'Find the vault and bank your haul before starting a new voyage.');
  const fresh = newGame();
  return { state: { ...fresh, bank: state.bank, sailUpgrade: state.sailUpgrade,
    voyage: state.voyage + 1, muted: state.muted, reducedMotion: state.reducedMotion },
    message: 'The caches are hidden again. Your bank and boat fittings remain.', success: true };
}
