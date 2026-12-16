import { ISLANDS, type Island, type Point } from './simulation';

export function terrainHeight(x: number, z: number, seed: number): number {
  const angle = Math.atan2(z, x);
  const radius = Math.hypot(x, z);
  const cove = Math.exp(-(((angle - Math.PI / 2) / .42) ** 2));
  const headlands = Math.exp(-(((angle - .72) / .28) ** 2)) + Math.exp(-(((angle - 2.38) / .28) ** 2));
  const edge = 18.5 + 1.6 * Math.sin(angle * 3 + seed) + .8 * Math.sin(angle * 7 - seed)
    - .8 * cove + 1.2 * headlands;
  const t = Math.max(0, Math.min(1, (edge - radius) / 8));
  const hill = Math.exp(-((x + 3) ** 2 / 95 + (z + 8) ** 2 / 65)) * 2.1;
  return -.22 + 2.25 * t + .24 * t * Math.sin(x * .34 + seed) * Math.cos(z * .27) + hill * t
    - 1.5 * Math.max(0, 1 - t / .1);
}

export function shoreRadius(island: Island, angle: number): number {
  const seed = ISLANDS.indexOf(island) * 3 + 1;
  let low = 0, high = 24;
  for (let i = 0; i < 16; i++) {
    const radius = (low + high) / 2;
    if (terrainHeight(Math.cos(angle) * radius, Math.sin(angle) * radius, seed) > 0) low = radius;
    else high = radius;
  }
  return (low + high) / 2;
}

export function shorePoint(island: Island, from: Point, offset = 0): Point {
  const angle = Math.atan2(from.z - island.z, from.x - island.x);
  const radius = shoreRadius(island, angle);
  const radialDerivative = (shoreRadius(island, angle + .001) - shoreRadius(island, angle - .001)) / .002;
  const nx = Math.cos(angle) * radius + Math.sin(angle) * radialDerivative;
  const nz = Math.sin(angle) * radius - Math.cos(angle) * radialDerivative;
  const length = Math.hypot(nx, nz);
  const base = { x: island.x + Math.cos(angle) * radius, z: island.z + Math.sin(angle) * radius };
  let point = { x: base.x + nx / length * offset, z: base.z + nz / length * offset };
  if (offset > 0) {
    for (let i = 0; i < 20 && shoreDistance(island, point) < offset - .02; i++) {
      point = { x: point.x + nx / length * .2, z: point.z + nz / length * .2 };
    }
  }
  return point;
}

const polygons = new Map<Island, Point[]>();
function shoreline(island: Island): Point[] {
  let points = polygons.get(island);
  if (!points) {
    points = Array.from({ length: 256 }, (_, i) => {
      const angle = i * Math.PI * 2 / 256, radius = shoreRadius(island, angle);
      return { x: island.x + Math.cos(angle) * radius, z: island.z + Math.sin(angle) * radius };
    });
    polygons.set(island, points);
  }
  return points;
}

export function shoreDistance(island: Island, point: Point): number {
  return shoreContact(island, point).distance;
}

export function shoreContact(island: Island, point: Point) {
  const points = shoreline(island);
  let minSquared = Infinity, inside = false;
  let nx = 0, nz = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j], b = points[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / (dx * dx + dz * dz)));
    const x = point.x - a.x - t * dx, z = point.z - a.z - t * dz;
    const squared = x * x + z * z;
    if (squared < minSquared) {
      minSquared = squared;
      nx = x;
      nz = z;
    }
    if ((a.z > point.z) !== (b.z > point.z) && point.x < (b.x - a.x) * (point.z - a.z) / (b.z - a.z) + a.x) inside = !inside;
  }
  const distance = Math.sqrt(minSquared) * (inside ? -1 : 1);
  return { distance, nx: nx / (distance || 1), nz: nz / (distance || 1) };
}

export function nearestShorePoint(island: Island, point: Point): Point {
  const at = (angle: number): Point => {
    const radius = shoreRadius(island, angle);
    return { x: island.x + Math.cos(angle) * radius, z: island.z + Math.sin(angle) * radius };
  };
  const distanceSquared = (angle: number): number => {
    const candidate = at(angle);
    return (candidate.x - point.x) ** 2 + (candidate.z - point.z) ** 2;
  };
  const step = Math.PI * 2 / 48;
  let best = 0;
  let bestDistance = distanceSquared(best);
  for (let i = 1; i < 48; i++) {
    const candidate = distanceSquared(i * step);
    if (candidate < bestDistance) { best = i * step; bestDistance = candidate; }
  }
  let lo = best - step, hi = best + step;
  for (let i = 0; i < 12; i++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
    if (distanceSquared(a) < distanceSquared(b)) hi = b; else lo = a;
  }
  return at((lo + hi) / 2);
}
