import { HOME, ISLANDS, LANDMARK_RADIUS, SEA, distance, landmarkAt, shoreTarget, type GameState, type Island, type Point } from './simulation';
import { nearestShorePoint, shoreContact, shoreDistance, shorePoint } from './shoreline';

const HULL_CLEARANCE = 6.2;
const APPROACH_DISTANCE = 12;
const BOARD_DISTANCE = 2.4;

function aimedAtBeach(contact: ReturnType<typeof shoreContact>, heading: number, throttle: number): boolean {
  const inward = Math.cos(heading) * contact.nz - Math.sin(heading) * contact.nx;
  return Math.sign(throttle) * inward > .45;
}

export function shoreHint(state: GameState, throttle: number): string {
  const island = ISLANDS.find(item => nearIsland(state.position, item));
  if (!island) return '';
  const contact = shoreContact(island, state.position);
  if (state.mode === 'land') return contact.distance >= 0 ? 'Keep walking out to board' : '';
  return contact.distance < APPROACH_DISTANCE && aimedAtBeach(contact, state.heading, throttle)
    ? 'Keep sailing toward shore to land' : '';
}
export function edgeWarning(p: Point): string {
  const vertical = p.z <= SEA.north + 12 ? 'south' : p.z >= SEA.south - 12 ? 'north' : '';
  const horizontal = p.x <= SEA.west + 12 ? 'east' : p.x >= SEA.east - 12 ? 'west' : '';
  return vertical + horizontal;
}

// The ring clears the widest headland, hull and a margin for tidal drift.
const buoys = ISLANDS.flatMap(island => Array.from({ length: 16 }, (_, i) => ({
  x: island.x + 32 * Math.cos(i * Math.PI / 8),
  z: island.z + 32 * Math.sin(i * Math.PI / 8),
}))).filter(p => p.x >= SEA.west && p.x <= SEA.east && p.z >= SEA.north && p.z <= SEA.south);

export function plotCourse(from: Point, destination: Island | null): Point[] {
  const goal = destination ? nearestShorePoint(destination, from) : HOME;
  const obstacles = ISLANDS.filter(island => island !== destination);
  const clear = (a: Point, b: Point) => {
    const dx = b.x - a.x, dz = b.z - a.z;
    return obstacles.every(island => {
      const t = Math.max(0, Math.min(1, ((island.x - a.x) * dx + (island.z - a.z) * dz) /
        Math.max(.001, dx * dx + dz * dz)));
      return Math.hypot(a.x + dx * t - island.x, a.z + dz * t - island.z) >= 29;
    });
  };
  const departure = obstacles.find(island => distance(from, island) < 29);
  const angle = departure ? Math.atan2(from.z - departure.z, from.x - departure.x) : 0;
  const start = departure ? {
    x: departure.x + 32 * Math.cos(angle),
    z: Math.max(SEA.north, departure.z + 32 * Math.sin(angle)),
  } : from;
  const route: Point[] = departure ? [start] : [];
  if (clear(start, goal)) return [...route, goal];

  // Shortest visible legs around the intervening islands.
  const points = [start, goal, ...buoys];
  const costs = points.map(() => Infinity);
  const previous = new Map<number, number>();
  const pending = new Set(points.keys());
  costs[0] = 0;
  while (pending.size) {
    let best = -1;
    for (const i of pending) if (best < 0 || costs[i] < costs[best]) best = i;
    if (!Number.isFinite(costs[best])) break;
    if (best === 1) {
      const legs = [];
      for (let i = 1; i !== 0; i = previous.get(i)!) legs.push(points[i]);
      return route.concat(legs.reverse());
    }
    pending.delete(best);
    for (const i of pending) {
      const cost = costs[best] + distance(points[best], points[i]);
      if (cost < costs[i] && clear(points[best], points[i])) {
        costs[i] = cost;
        previous.set(i, best);
      }
    }
  }
  throw new Error('No navigable route through the coastal chart');
}
const nearIsland = (point: Point, island: Point) => Math.hypot(point.x - island.x, point.z - island.z) < 36;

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
  time = 0, setting: Trim = 'Auto', fast = false): GameState {
  if (state.mode !== 'sea') return state;
  const start = resolveSeaPosition(state);
  const delta = Math.max(0, Math.min(dt, 1));
  const heading = Math.atan2(Math.sin(start.heading + turn * delta * 1.6), Math.cos(start.heading + turn * delta * 1.6));
  const plan = sailPlan(start.position, heading, time, setting);
  const topSpeed = throttle < 0 ? 3.5 : (8 + start.sailUpgrade * 2) * plan.drive * (fast ? 2 : 1);
  const coast = ISLANDS.find(island => nearIsland(start.position, island));
  const gap = coast ? shoreDistance(coast, start.position) : Infinity;
  const limit = 4 + Math.max(0, gap - HULL_CLEARANCE) * 1.5;
  const target = Math.max(-1, Math.min(1, throttle)) * Math.min(topSpeed, limit);
  let speed = start.speed + (target - start.speed) * (1 - Math.exp(-delta * (target ? 2.4 : 5)));
  if (Math.abs(speed) < .02 && !target) speed = 0;
  // Model a tidal set only under way: releasing the helm still brings the boat to rest.
  const current = Math.min(1, Math.abs(speed) / 4);
  const east = current * .56 * Math.sin(time * .12 - start.position.z * .033);
  const north = current * .32 * Math.cos(time * .09 + start.position.x * .026);
  const x = start.position.x + (Math.sin(heading) * speed + east) * delta;
  const z = start.position.z - (Math.cos(heading) * speed + north) * delta;
  const end = { x: Math.max(SEA.west, Math.min(SEA.east, x)), z: Math.max(SEA.north, Math.min(SEA.south, z)) };
  const path = segmentPoints(start.position, end);
  let slideX = 0, slideZ = 0;
  for (const point of path) {
    point.x += slideX;
    point.z += slideZ;
    const island = ISLANDS.find(item => nearIsland(point, item));
    if (!island) continue;
    const contact = shoreContact(island, point);
    if (contact.distance > HULL_CLEARANCE) continue;
    if (speed * throttle > 0 && aimedAtBeach(contact, heading, throttle)) {
      const boat = { x: point.x + contact.nx * (HULL_CLEARANCE + .1 - contact.distance),
        z: point.z + contact.nz * (HULL_CLEARANCE + .1 - contact.distance) };
      const beach = { x: point.x - contact.nx * contact.distance, z: point.z - contact.nz * contact.distance };
      const position = shorePoint(island, beach, -2);
      const walkingHeading = speed < 0 ? Math.atan2(-Math.sin(heading), -Math.cos(heading)) : heading;
      return { ...start, heading: walkingHeading, mode: 'land', island: island.id, position, boat, speed: 0, sailing: false, trim: 0 };
    }
    // Remove only the inward part of the sweep, keeping motion along the beach.
    slideX += contact.nx * (HULL_CLEARANCE + .01 - contact.distance);
    slideZ += contact.nz * (HULL_CLEARANCE + .01 - contact.distance);
  }
  end.x += slideX;
  end.z += slideZ;
  if (x < SEA.west || x > SEA.east || z < SEA.north || z > SEA.south) {
    const blocked = (x !== end.x && start.position.x === end.x) || (z !== end.z && start.position.z === end.z);
    const position = blocked ? start.position : end;
    return { ...start, heading, position, boat: position, speed: 0, sailing: false, trim: 0 };
  }
  return { ...start, heading, position: end, boat: end, speed,
    sailing: target > 0, trim: target > 0 ? plan.sheet : 0 };
}

export function walkStep(state: GameState, delta: Point): GameState {
  if (state.mode !== 'land') return state;
  const island = ISLANDS.find(item => item.id === state.island);
  if (!island) return state;
  const end = { x: state.position.x + delta.x, z: state.position.z + delta.z };
  const landmark = landmarkAt(island);
  let reached = state.landmarkReached ?? false;
  for (const point of segmentPoints(state.position, end)) {
    if (shoreDistance(island, point) >= BOARD_DISTANCE) {
      const position = shorePoint(island, point, HULL_CLEARANCE + .1);
      const heading = Math.atan2(position.x - island.x, -(position.z - island.z));
      return { ...state, mode: 'sea', island: null, landmarkReached: false, position, boat: position, heading,
        speed: 0, sailing: false, trim: 0 };
    }
    if (!reached && distance(point, landmark) <= LANDMARK_RADIUS && shoreTarget(state, island)) reached = true;
  }
  const boat = shoreDistance(island, end) >= 0 ? shorePoint(island, end, HULL_CLEARANCE + .1) : state.boat;
  return { ...state, position: end, boat, landmarkReached: reached };
}
