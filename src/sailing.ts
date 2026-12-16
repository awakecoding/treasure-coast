import { ISLANDS, LANDMARK_RADIUS, distance, landmarkAt, shoreTarget, type GameState, type Point } from './simulation';
import { shoreDistance, shorePoint } from './shoreline';

const HULL_CLEARANCE = 6.2;
const nearIsland = (point: Point, island: Point) => Math.hypot(point.x - island.x, point.z - island.z) < 32;

export const TRIMS = ['Auto', 'Close', 'Reach', 'Run'] as const;
export type Trim = typeof TRIMS[number];

export function sailPlan(position: Point, heading: number, time: number, setting: Trim) {
  const windFrom = -1.86 + .56 * Math.sin(time * .073 + position.z * .013) + .17 * Math.sin(time * .23);
  const strength = 14 + 2.3 * Math.sin(time * .31 + position.x * .04) + 1.5 * Math.cos(time * .9);
  const relative = windFrom - heading;
  const angle = Math.acos(Math.cos(relative));
  const best = angle < 1.15 ? 'Close' : angle < 2.32 ? 'Reach' : 'Run';
  const trim = setting === 'Auto' ? best : setting;
  const sheet = { Close: .2, Reach: .57, Run: .95 };
  const efficiency = setting === 'Auto' ? .9 : 1 - .62 * Math.abs(sheet[trim] - sheet[best]);
  // Keep a little headway into the wind so a lee shore never traps a new player.
  const pointOfSail = .46 + .41 * Math.sin(angle) + .23 * (1 - Math.cos(angle));
  const drive = pointOfSail * Math.sqrt(strength / 14) * efficiency;
  const tack = Math.sin(relative) < 0 ? 1 : -1;
  return { windFrom, strength, best, sheet: sheet[trim], tack, drive };
}

function segmentPoints(start: Point, end: Point): Point[] {
  const steps = Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.z - start.z) / .3));
  return Array.from({ length: steps }, (_, index) => {
    const t = (index + 1) / steps;
    return { x: start.x + (end.x - start.x) * t, z: start.z + (end.z - start.z) * t };
  });
}

export function resolveSeaPosition(state: GameState): GameState {
  if (state.mode !== 'sea') return state;
  const island = ISLANDS.find(item => nearIsland(state.position, item) && shoreDistance(item, state.position) < HULL_CLEARANCE);
  if (!island) return state;
  const position = shorePoint(island, state.position, HULL_CLEARANCE + .1);
  return { ...state, position, boat: position, speed: 0, sailing: false, trim: 0 };
}

export function sailingStep(state: GameState, dt: number, turn: number, throttle: number,
  time = 0, setting: Trim = 'Auto'): GameState {
  if (state.mode !== 'sea') return state;
  const start = resolveSeaPosition(state);
  const delta = Math.max(0, Math.min(dt, 1));
  const heading = Math.atan2(Math.sin(start.heading + turn * delta * 1.6), Math.cos(start.heading + turn * delta * 1.6));
  const plan = sailPlan(start.position, heading, time, setting);
  const topSpeed = throttle < 0 ? 3.5 : (8 + start.sailUpgrade * 2) * plan.drive;
  const target = start.hull > 0 ? Math.max(-1, Math.min(1, throttle)) * topSpeed : 0;
  let speed = start.speed + (target - start.speed) * (1 - Math.exp(-delta * (target ? 2.4 : 5)));
  if (Math.abs(speed) < .02 && !target) speed = 0;
  // Model a tidal set only under way: releasing the helm still brings the boat to rest.
  const current = Math.min(1, Math.abs(speed) / 4);
  const east = current * .56 * Math.sin(time * .12 - start.position.z * .033);
  const north = current * .32 * Math.cos(time * .09 + start.position.x * .026);
  const end = {
    x: Math.max(-100, Math.min(100, start.position.x + (Math.sin(heading) * speed + east) * delta)),
    z: Math.max(-260, Math.min(50, start.position.z - (Math.cos(heading) * speed + north) * delta)),
  };
  for (const point of segmentPoints(start.position, end)) {
    const island = ISLANDS.find(item => nearIsland(point, item) && shoreDistance(item, point) <= HULL_CLEARANCE);
    if (island) {
      const boat = shorePoint(island, point, HULL_CLEARANCE + .1);
      const position = shorePoint(island, point, -2.0);
      const walkingHeading = speed < 0 ? Math.atan2(-Math.sin(heading), -Math.cos(heading)) : heading;
      return { ...start, heading: walkingHeading, mode: 'land', island: island.id, position, boat, speed: 0, sailing: false, trim: 0 };
    }
  }
  const hull = end.z < -160 && Math.abs(speed) > 1 ? Math.max(0, start.hull - delta * .035) : start.hull;
  return { ...start, heading, position: end, boat: end, speed, hull,
    sailing: hull > 0 && target > 0, trim: hull > 0 && target > 0 ? plan.sheet : 0 };
}

export function walkStep(state: GameState, delta: Point): GameState {
  if (state.mode !== 'land') return state;
  const island = ISLANDS.find(item => item.id === state.island);
  if (!island) return state;
  const end = { x: state.position.x + delta.x, z: state.position.z + delta.z };
  const landmark = landmarkAt(island);
  let reached = state.landmarkReached ?? false;
  for (const point of segmentPoints(state.position, end)) {
    if (shoreDistance(island, point) >= -.35) {
      const position = shorePoint(island, point, HULL_CLEARANCE + .1);
      const heading = Math.atan2(position.x - island.x, -(position.z - island.z));
      return { ...state, mode: 'sea', island: null, landmarkReached: false, position, boat: position, heading,
        speed: 0, sailing: false, trim: 0 };
    }
    if (!reached && distance(point, landmark) <= LANDMARK_RADIUS && shoreTarget(state, island)) reached = true;
  }
  return { ...state, position: end, landmarkReached: reached };
}
