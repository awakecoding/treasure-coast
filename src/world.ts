import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { terrainHeight } from './shoreline';
import { waveGlsl, waveHeight } from './waves';

export type IslandVisualData = {
  id: string;
  x: number;
  z: number;
  landmarkX: number;
  landmarkZ: number;
};

const PI = Math.PI;
const TAU = PI * 2;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function waterNormalTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  const pixels = ctx.createImageData(256, 256);
  const rand = random(1871);
  const octaves = [4, 8, 16, 32, 64].map(size => ({
    size, values: Float32Array.from({ length: size * size }, () => rand()),
  }));
  const heights = new Float32Array(256 * 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      let height = 0;
      for (const [level, octave] of octaves.entries()) {
        const px = x * octave.size / 256, py = y * octave.size / 256;
        const ix = Math.floor(px), iy = Math.floor(py);
        const fx = px - ix, fy = py - iy;
        const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
        const sample = (a: number, b: number) => octave.values[(b % octave.size) * octave.size + a % octave.size];
        const a = THREE.MathUtils.lerp(sample(ix, iy), sample(ix + 1, iy), sx);
        const b = THREE.MathUtils.lerp(sample(ix, iy + 1), sample(ix + 1, iy + 1), sx);
        height += THREE.MathUtils.lerp(a, b, sy) * Math.pow(.57, level);
      }
      heights[y * 256 + x] = height;
    }
  }
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const dx = heights[y * 256 + ((x + 1) % 256)] - heights[y * 256 + ((x + 255) % 256)];
      const dy = heights[((y + 1) % 256) * 256 + x] - heights[((y + 255) % 256) * 256 + x];
      const i = (y * 256 + x) * 4;
      pixels.data[i] = 128 + dx * 255;
      pixels.data[i + 1] = 128 + dy * 255;
      pixels.data[i + 2] = 255;
      pixels.data[i + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

function line(points: THREE.Vector3[], color: THREE.ColorRepresentation, radius = 0.025): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.max(8, points.length * 4), radius, 5, false),
    new THREE.MeshStandardMaterial({ color, roughness: 0.9 }),
  );
}

function cylinderBetween(a: THREE.Vector3, b: THREE.Vector3, radius: number, material: THREE.Material,
  radiusTop = radius): THREE.Mesh {
  const delta = b.clone().sub(a);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radiusTop, radius, delta.length(), 8), material);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  return mesh;
}

function makeIsland(seed: number, sand: THREE.Texture, normal: THREE.Texture, quality: 'high' | 'low'): THREE.Mesh {
  const rings = quality === 'high' ? 42 : 28;
  const segments = quality === 'high' ? 112 : 72;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const sandColor = new THREE.Color('#fffdf3');
  const wetSand = new THREE.Color('#a59879');
  const grass = new THREE.Color('#335b3a');
  const darkGrass = new THREE.Color('#203d2d');
  for (let r = 0; r <= rings; r++) {
    for (let j = 0; j <= segments; j++) {
      const angle = j / segments * TAU;
      const radius = r / rings * 22;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const y = terrainHeight(x, z, seed);
      positions.push(x, y, z);
      uvs.push(x / 5, z / 5);
      const shoreline = 18.5 + 1.6 * Math.sin(angle * 3 + seed) + .8 * Math.sin(angle * 7 - seed);
      const t = (1 - THREE.MathUtils.smoothstep(radius, shoreline - 10.5, shoreline - 5.0)) *
        (0.9 + 0.1 * Math.sin(x * 0.3 + z * 0.21));
      const col = sandColor.clone().lerp(grass, t);
      col.lerp(darkGrass, t * Math.max(0, Math.sin(x * 0.4) * Math.cos(z * 0.3)) * 0.22);
      col.lerp(wetSand, THREE.MathUtils.smoothstep(radius, shoreline - 2.2, shoreline - .4) * .45);
      colors.push(col.r, col.g, col.b);
      if (r < rings && j < segments) {
        const a = r * (segments + 1) + j;
        const b = a + segments + 1;
        indices.push(a, b + 1, b, a, a + 1, b + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(positions.length), 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    map: sand, normalMap: normal, normalScale: new THREE.Vector2(.45, .45),
    vertexColors: true, roughness: 1,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  return mesh;
}

function makeFrond(material: THREE.Material, length: number, seed: number): THREE.Mesh {
  const rand = random(seed);
  const verts: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const addTriangle = (a: number[], b: number[], c: number[], shade: number) => {
    const n = verts.length / 3;
    verts.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) colors.push(0.09 * shade, 0.30 * shade, 0.045 * shade);
    indices.push(n, n + 1, n + 2);
  };
  const center = (t: number): number[] => [0, 1.05 * t - 2.65 * t * t, length * t];
  for (let i = 1; i <= 27; i++) {
    const t = i / 29;
    const a = center(t);
    const back = center(Math.min(1, t + 0.065));
    const width = Math.pow(Math.sin(PI * t), 0.7) * (0.95 + rand() * 0.22);
    for (const side of [-1, 1]) {
      const tip = [side * width, a[1] - 0.18 - t * 0.5, a[2] + 0.22 + t * 0.34];
      const mid = [side * width * 0.55, a[1] + 0.04 - t * 0.12, a[2] + 0.12];
      const shade = 0.78 + rand() * 0.34;
      addTriangle(a, mid, back, shade);
      addTriangle(mid, tip, back, shade * 0.88);
    }
    const c = center(Math.min(1, t + 0.065));
    addTriangle([-.025, a[1], a[2]], [.025, a[1], a[2]], [0, c[1], c[2]], 0.85);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

type AnimatedFrond = { object: THREE.Object3D; angle: number; phase: number };
type AnimatedSail = { geometry: THREE.BufferGeometry; base: Float32Array; phase: number };

function makePalm(height: number, seed: number, fronds: AnimatedFrond[], bark: THREE.Texture, barkNormal: THREE.Texture): THREE.Group {
  const rand = random(seed);
  const palm = new THREE.Group();
  const trunkMaterial = new THREE.MeshStandardMaterial({
    map: bark, normalMap: barkNormal, normalScale: new THREE.Vector2(.5, .5),
    color: '#ddd2b9', roughness: 1,
  });
  const trunkPoints: THREE.Vector3[] = [];
  const trunkParts: THREE.Mesh[] = [], ringParts: THREE.Mesh[] = [];
  const ringMaterial = new THREE.MeshStandardMaterial({ color: '#594a37', roughness: 1 });
  const leanX = (rand() - 0.5) * 1.5;
  const leanZ = (rand() - 0.5) * 1.5;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    trunkPoints.push(new THREE.Vector3(leanX * t * t, t * height, leanZ * t * t));
    if (i > 0) {
      const trunk = cylinderBetween(trunkPoints[i - 1], trunkPoints[i], 0.24 - t * 0.1,
        trunkMaterial, 0.22 - t * 0.1);
      trunk.castShadow = true;
      trunkParts.push(trunk);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24 - t * 0.1, 0.018, 5, 10),
        ringMaterial);
      ring.rotation.x = PI / 2;
      ring.position.copy(trunkPoints[i]);
      ringParts.push(ring);
    }
  }
  const crown = trunkPoints[8];
  const leafMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true, side: THREE.DoubleSide, roughness: 0.95,
    emissive: '#39480c', emissiveIntensity: .16,
  });
  const leafParts: THREE.Mesh[] = [];
  for (let i = 0; i < 13; i++) {
    const pivot = new THREE.Group();
    pivot.rotation.y = i / 13 * TAU + rand() * 0.3;
    pivot.rotation.x = -0.15 + rand() * 0.4;
    const leaf = makeFrond(leafMaterial, 3.5 + rand() * 1.2, seed + i * 91);
    leaf.rotation.copy(pivot.rotation);
    leafParts.push(leaf);
  }
  const coconutMaterial = new THREE.MeshStandardMaterial({ color: '#665033', roughness: 1 });
  const coconuts: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const coconut = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), coconutMaterial);
    coconut.position.copy(crown).add(new THREE.Vector3(Math.cos(i * TAU / 3) * 0.22, -0.18, Math.sin(i * TAU / 3) * 0.22));
    coconuts.push(coconut);
  }
  const batch = (parts: THREE.Mesh[], material: THREE.Material): THREE.Mesh => {
    const geometries = parts.map(part => {
      part.updateMatrix();
      return part.geometry.applyMatrix4(part.matrix);
    });
    const geometry = mergeGeometries(geometries);
    geometries.forEach(item => item.dispose());
    if (!geometry) throw new Error('Unable to merge palm geometry');
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    return mesh;
  };
  palm.add(batch(trunkParts, trunkMaterial), batch(ringParts, ringMaterial), batch(coconuts, coconutMaterial));
  const canopy = new THREE.Group();
  canopy.position.copy(crown);
  canopy.add(batch(leafParts, leafMaterial));
  palm.add(canopy);
  fronds.push({ object: canopy, angle: 0, phase: rand() * TAU });
  return palm;
}

function makeRock(scale: number, seed: number, material: THREE.Material): THREE.Mesh {
  const rand = random(seed);
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = 1 + 0.16 * Math.sin(x * 7 + seed) * Math.cos(z * 9 - seed) +
      .07 * Math.sin(x * 13 + y * 9 + z * 11 + seed);
    p.setXYZ(i, x * n, y * n, z * n);
  }
  geo.computeVertexNormals();
  const rock = new THREE.Mesh(geo, material);
  rock.scale.set(scale * (0.8 + rand() * 0.35), scale * (0.7 + rand() * 0.5), scale);
  rock.castShadow = rock.receiveShadow = true;
  return rock;
}

function makeUndergrowth(seed: number, quality: 'high' | 'low', landmarkX: number, landmarkZ: number): THREE.Mesh {
  const rand = random(seed * 781);
  const vertices: number[] = [], colors: number[] = [];
  const leaf = (cx: number, cy: number, cz: number, angle: number, length: number, width: number,
    lift: number, shade: number) => {
    const dx = Math.cos(angle), dz = Math.sin(angle), sx = -dz, sz = dx;
    const points = [
      [cx, cy, cz],
      [cx + dx * length * .48 + sx * width, cy + lift * .8, cz + dz * length * .48 + sz * width],
      [cx + dx * length * .55, cy + lift, cz + dz * length * .55],
      [cx + dx * length * .48 - sx * width, cy + lift * .8, cz + dz * length * .48 - sz * width],
      [cx + dx * length, cy + lift * .3, cz + dz * length],
    ];
    const emit = (index: number, light: number) => {
      vertices.push(...points[index]);
      colors.push(.055 * shade * light, .22 * shade * light, .045 * shade * light);
    };
    for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [1, 4, 2], [2, 4, 3]]) {
      emit(a, .88); emit(b, 1.08); emit(c, 1);
    }
  };
  const count = quality === 'high' ? 155 : 85;
  for (let i = 0; i < count; i++) {
    const a = rand() * TAU, r = 3.5 + Math.sqrt(rand()) * 12.2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if ((z > 4 && Math.abs(x) < 6.3) || Math.hypot(x - landmarkX, z - landmarkZ) < 3.6) continue;
    const base = terrainHeight(x, z, seed);
    const tall = rand() < .18;
    const h = tall ? 1.6 + rand() * 1.8 : .25 + rand() * .65;
    const leafCount = tall ? 12 : 9;
    for (let j = 0; j < leafCount; j++) {
      const direction = j / leafCount * TAU + rand() * .35;
      const size = (tall ? 1.05 : .55) * (.7 + rand() * .7);
      leaf(x, base + h * (.35 + rand() * .65), z, direction, size, size * (.19 + rand() * .08),
        size * (.28 + rand() * .5), .72 + rand() * .65);
    }
    if (tall) {
      const stalk = h * .9;
      const w = .045;
      vertices.push(x-w,base,z, x+w,base,z, x,base+stalk,z);
      for (let j = 0; j < 3; j++) colors.push(.16, .23, .075);
    }
  }
  const treeCount = quality === 'high' ? 8 : 5;
  for (let i = 0; i < treeCount; i++) {
    const side = i % 2 ? 1 : -1;
    const x = side * (6 + rand() * 6), z = -4 - rand() * 8;
    if (Math.hypot(x - landmarkX, z - landmarkZ) < 4.5) continue;
    const y = terrainHeight(x, z, seed), h = 3.3 + rand() * 1.6;
    const lean = (rand() - .5) * .8;
    for (const axis of [0, 1]) {
      const wx = axis === 0 ? .13 : 0, wz = axis === 1 ? .13 : 0;
      vertices.push(x-wx,y,z-wz, x+wx,y,z+wz, x+lean,y+h,z,
        x-wx,y,z-wz, x+lean,y+h,z, x+lean-wx*.3,y+h,z-wz*.3);
      for (let k = 0; k < 6; k++) colors.push(.18, .16, .09);
    }
    for (let j = 0; j < 72; j++) {
      const a = rand() * TAU, r = Math.sqrt(rand()) * 1.5;
      const lx = x + lean + Math.cos(a) * r;
      const lz = z + Math.sin(a) * r;
      const ly = y + h - .65 + rand() * 1.5 - r * .18;
      const size = .55 + rand() * .75;
      leaf(lx, ly, lz, a + (rand() - .5), size, size * (.19 + rand() * .08),
        .18 + rand() * .35, .65 + rand() * .7);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 1, side: THREE.DoubleSide,
  }));
}

function makeMountains(layer: number, quality: 'high' | 'low', rock: THREE.Texture): THREE.Mesh {
  const columns = quality === 'high' ? 400 : 240, rows = 32;
  const vertices: number[] = [], colors: number[] = [], uvs: number[] = [], indices: number[] = [];
  const baseColor = new THREE.Color(layer === 0 ? '#c1d5d2' : layer === 1 ? '#adc4b9' : '#91b2a1');
  const vegetation = new THREE.Color('#456b54');
  const stone = new THREE.Color('#b2a892');
  const rand = random(825 + layer * 91);
  const peaks = Array.from({ length: 17 }, () => ({
    x: -700 + rand() * 1400, width: 35 + rand() * 115, height: 16 + rand() * 73,
  }));
  for (let j = 0; j <= rows; j++) {
    const depth = j / rows;
    for (let i = 0; i <= columns; i++) {
      const x = -700 + i / columns * 1400;
      let peak = 0;
      for (const p of peaks) {
        const slope = (x - p.x - depth * 12) / p.width;
        peak = Math.max(peak, p.height * Math.exp(-slope * slope * 1.65));
      }
      const ravines = Math.abs(Math.sin(x * .042 + depth * 5 + layer));
      const erosion = .65 + .22 * Math.sin(x * .027 + depth * 4.8) +
        .12 * Math.sin(x * .073 - depth * 9.7) + .07 * Math.sin(x * .15 + depth * 15);
      const gap = THREE.MathUtils.smoothstep(x, -200, -100) *
        (1 - THREE.MathUtils.smoothstep(x, 90, 190));
      const y = -8 + Math.sin(depth * PI) * (3 + peak * (1 - .98 * gap)) *
        Math.max(.25, erosion + ravines * .14);
      vertices.push(x, y, depth * 150);
      uvs.push(x / 45, depth * 4 + y / 90);
      const high = THREE.MathUtils.smoothstep(y, 15, 55);
      const bands = .5 + .5 * Math.sin(y * .24 + x * .014);
      const c = baseColor.clone().lerp(vegetation, (1 - high) * .35)
        .lerp(stone, high * (.26 + bands * .18))
        .multiplyScalar(.78 + ravines * .13 + .08 * depth);
      colors.push(c.r, c.g, c.b);
      if (i < columns && j < rows) {
        const n = j * (columns + 1) + i;
        indices.push(n, n + columns + 1, n + 1, n + 1, n + columns + 1, n + columns + 2);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    map: rock, vertexColors: true, roughness: 1, side: THREE.DoubleSide,
    emissive: '#6f999c', emissiveIntensity: .28,
  });
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D(map, vMapUv);
        diffuseColor.rgb *= mix(vec3(1.0), sampledDiffuseColor.rgb, .28);
      #endif`);
  };
  return new THREE.Mesh(geometry, material);
}

function sail(width: number, height: number, canvas: THREE.Texture, canvasNormal: THREE.Texture, phase: number,
  sails: AnimatedSail[], triangular = false): THREE.Group {
  const group = new THREE.Group();
  const rows = 18, cols = 16;
  const vertices: number[] = [], uv: number[] = [], indices: number[] = [];
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= cols; x++) {
      const u = x / cols, v = y / rows;
      const w = triangular ? width * (1 - v * 0.88) : width * (0.95 - v * 0.1);
      vertices.push(u * w, v * height, Math.sin(u * PI) * Math.sin(v * PI) * 0.55);
      uv.push(u, v);
      if (x < cols && y < rows) {
        const a = y * (cols + 1) + x;
        indices.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  const base = new Float32Array(vertices);
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(base), 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const fabric = new THREE.MeshStandardMaterial({
    map: canvas, normalMap: canvasNormal, normalScale: new THREE.Vector2(.3, .3),
    color: '#fff9ed', roughness: 0.95, side: THREE.DoubleSide,
  });
  fabric.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vSailUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSailUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vSailUv;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float seamWidth = max(.02, fwidth(vSailUv.x * 6.0));
        float seam = 1.0 - smoothstep(.0, seamWidth, abs(fract(vSailUv.x * 6.0) - .5));
        diffuseColor.rgb *= 1.0 - seam * .16;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(.09, .045, .016) * (gl_FrontFacing ? .25 : .8);`);
  };
  const mesh = new THREE.Mesh(geometry, fabric);
  mesh.castShadow = true;
  group.add(mesh);
  sails.push({ geometry, base, phase });
  for (const edge of [0, 1]) {
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= 18; i++) {
      const v = i / 18;
      const w = triangular ? width * (1 - v * .88) : width * (.95 - v * .1);
      points.push(new THREE.Vector3(edge * w, v * height, .025));
    }
    group.add(line(points, '#a95837', .035));
  }
  return group;
}

function makeBoat(woodTexture: THREE.Texture, woodNormal: THREE.Texture, canvasTexture: THREE.Texture,
  canvasNormal: THREE.Texture, sails: AnimatedSail[]): THREE.Group {
  const boat = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ map: woodTexture, normalMap: woodNormal,
    normalScale: new THREE.Vector2(.4, .4), color: '#ecd2ae', roughness: 0.82 });
  const darkWood = new THREE.MeshStandardMaterial({ map: woodTexture, normalMap: woodNormal,
    normalScale: new THREE.Vector2(.35, .35), color: '#bb9c7d', roughness: 0.9 });
  const trim = new THREE.MeshStandardMaterial({ color: '#d3a26b', roughness: 0.76 });
  const brass = new THREE.MeshStandardMaterial({ color: '#cba55d', metalness: 0.75, roughness: 0.3 });
  const hullPositions: number[] = [], hullUv: number[] = [], hullIndices: number[] = [];
  const sections = 48, sides = 20;
  const halfWidth = (z: number) => {
    const t = (z + 4.7) / 9;
    return Math.max(0.035, 1.65 * Math.pow(Math.sin(Math.PI * Math.max(0, Math.min(1, t))), 0.65) * (0.82 + t * 0.3));
  };
  for (let i = 0; i <= sections; i++) {
    const z = -4.7 + i / sections * 9;
    const width = halfWidth(z);
    for (let j = 0; j <= sides; j++) {
      const a = -PI / 2 + j / sides * PI;
      hullPositions.push(Math.sin(a) * width, 0.72 - Math.cos(a) * (1.13 + width * 0.13), z);
      hullUv.push(j / sides * 3, i / sections * 3);
      if (i < sections && j < sides) {
        const v = i * (sides + 1) + j;
        hullIndices.push(v, v + 1, v + sides + 1, v + 1, v + sides + 2, v + sides + 1);
      }
    }
  }
  const hullGeo = new THREE.BufferGeometry();
  hullGeo.setAttribute('position', new THREE.Float32BufferAttribute(hullPositions, 3));
  hullGeo.setAttribute('uv', new THREE.Float32BufferAttribute(hullUv, 2));
  hullGeo.setIndex(hullIndices);
  hullGeo.computeVertexNormals();
  const hull = new THREE.Mesh(hullGeo, wood);
  hull.castShadow = hull.receiveShadow = true;
  boat.add(hull);
  // Planking follows the hull instead of using a flat, painted stripe.
  for (const side of [-1, 1]) {
    for (let band = 1; band <= 5; band++) {
      const a = (PI / 2) * band / 6;
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= 24; i++) {
        const z = -4.62 + i / 24 * 8.82;
        const w = halfWidth(z);
        points.push(new THREE.Vector3(side * (Math.sin(a) * w + 0.008), 0.72 - Math.cos(a) * (1.13 + w * 0.13), z));
      }
      boat.add(line(points, '#493323', 0.012));
    }
    const rail: THREE.Vector3[] = [];
    for (let i = 0; i <= 24; i++) {
      const z = -4.65 + i / 24 * 8.9;
      rail.push(new THREE.Vector3(side * halfWidth(z), 0.76, z));
    }
    boat.add(line(rail, '#d2a06b', 0.075));
  }
  // Longitudinal planks clip to the curved gunwale.
  for (let i = 0; i < 10; i++) {
    const left = -1.55 + i * .31, right = left + .30;
    const positions: number[] = [], uv: number[] = [], indices: number[] = [];
    for (let j = 0; j <= 48; j++) {
      const z = -4.6 + j / 48 * 8.8;
      const w = halfWidth(z) * .96;
      positions.push(THREE.MathUtils.clamp(left, -w, w), .73, z, THREE.MathUtils.clamp(right, -w, w), .73, z);
      uv.push(0, j / 12, 1, j / 12);
      if (j < 48) {
        const n = j * 2;
        indices.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(indices); geo.computeVertexNormals();
    const board = new THREE.Mesh(geo, i % 4 === 0 ? trim : wood);
    board.receiveShadow = true; boat.add(board);
  }
  const mast = cylinderBetween(new THREE.Vector3(0, 0.68, 0.1), new THREE.Vector3(0, 8.7, 0.1), 0.15, darkWood, 0.09);
  mast.castShadow = true;
  boat.add(mast);
  const boomEnd = new THREE.Vector3(2.85, 2.1, 1.7);
  const boom = cylinderBetween(new THREE.Vector3(0, 2.1, 0.1), boomEnd, 0.075, darkWood, 0.055);
  boat.add(boom);
  const mainsail = sail(3.25, 5.35, canvasTexture, canvasNormal, 0, sails);
  mainsail.position.set(0, 2.18, 0.15);
  mainsail.rotation.y = -0.5;
  boat.add(mainsail);
  const jib = sail(2.6, 4.7, canvasTexture, canvasNormal, 1.8, sails, true);
  jib.position.set(0, 2.2, -0.1);
  jib.rotation.y = 2.5;
  boat.add(jib);
  const ropeColor = '#c9b58e';
  for (const end of [new THREE.Vector3(0, 0.85, -4.55), new THREE.Vector3(-1.3, 0.85, 2.6), new THREE.Vector3(1.3, 0.85, 2.6)]) {
    boat.add(line([new THREE.Vector3(0, 8.35, 0.1), end], ropeColor, 0.018));
  }
  boat.add(line([boomEnd, new THREE.Vector3(1.05, 0.84, 3.4)], ropeColor, 0.02));
  const bowSprit = cylinderBetween(new THREE.Vector3(0, 0.78, -3.8), new THREE.Vector3(0, 1.06, -5.55), 0.07, darkWood, 0.035);
  boat.add(bowSprit);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.47, 1.35), darkWood);
  cabin.position.set(0, 0.95, 1.65);
  cabin.castShadow = true;
  boat.add(cabin);
  const lid = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.09, 1.5), trim);
  lid.position.set(0, 1.22, 1.65);
  boat.add(lid);
  const hatch = new THREE.Mesh(new THREE.BoxGeometry(1.15, .055, .92), darkWood);
  hatch.position.set(0, 1.29, 1.65);
  boat.add(hatch);
  for (let i = 0; i < 7; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(1.06, .025, .09), wood);
    slat.position.set(0, 1.335, 1.29 + i * .12);
    boat.add(slat);
  }
  const glass = new THREE.MeshStandardMaterial({ color: '#315b5e', metalness: .35, roughness: .18 });
  for (const side of [-1, 1]) {
    for (const z of [1.32, 1.92]) {
      const rim = new THREE.Mesh(new THREE.TorusGeometry(.11, .018, 8, 24), brass);
      rim.rotation.y = PI / 2;
      rim.position.set(side * .808, .98, z);
      boat.add(rim);
      const pane = new THREE.Mesh(new THREE.CircleGeometry(.094, 24), glass);
      pane.rotation.y = side * PI / 2;
      pane.position.set(side * .812, .98, z);
      boat.add(pane);
    }
  }
  for (const x of [-0.95, 0.95]) {
    for (const z of [-2.4, 2.9]) {
      const fitting = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), brass);
      fitting.position.set(x * halfWidth(z) / 1.65, 0.84, z);
      boat.add(fitting);
    }
  }
  const tiller = cylinderBetween(new THREE.Vector3(0, 0.86, 3.8), new THREE.Vector3(0.25, 1.08, 2.8), 0.045, darkWood);
  boat.add(tiller);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const z = -2.7 + i * 1.1, x = side * halfWidth(z) * .94;
      boat.add(cylinderBetween(new THREE.Vector3(x, .76, z), new THREE.Vector3(x, 1.12, z), .035, brass));
    }
    const upperRail: THREE.Vector3[] = [];
    for (let i = 0; i <= 20; i++) {
      const z = -3 + i * .3;
      upperRail.push(new THREE.Vector3(side * halfWidth(z) * .94, 1.12, z));
    }
    boat.add(line(upperRail, '#c18e5a', .035));
  }
  const coil = new THREE.Mesh(new THREE.TorusGeometry(.3, .035, 6, 32, TAU * 2.5),
    new THREE.MeshStandardMaterial({ color: '#b7a481', roughness: 1 }));
  coil.rotation.x = PI / 2; coil.scale.set(1, .7, 1); coil.position.set(.9, .8, 2.3); boat.add(coil);
  const compass = new THREE.Mesh(new THREE.CylinderGeometry(.13, .13, .055, 16), brass);
  compass.position.set(-.6, 1.29, 1.65); boat.add(compass);
  return boat;
}

function makeChest(woodTexture: THREE.Texture): THREE.Group {
  const chest = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ map: woodTexture, color: '#8f572e', roughness: 0.8 });
  const gold = new THREE.MeshStandardMaterial({ color: '#d5a846', metalness: 0.78, roughness: 0.25 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.72, 0.9), wood);
  body.position.y = 0.37;
  body.castShadow = true;
  chest.add(body);
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.5, 16, 1, false, 0, PI), wood);
  lid.rotation.z = PI / 2;
  lid.rotation.x = PI / 2;
  lid.position.y = 0.73;
  chest.add(lid);
  for (const x of [-0.52, 0.52]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.76, 0.94), gold);
    band.position.set(x, 0.38, 0);
    chest.add(band);
    const arch = new THREE.Mesh(new THREE.TorusGeometry(0.455, 0.045, 6, 20, PI), gold);
    arch.rotation.y = PI / 2;
    arch.position.set(x, 0.73, 0);
    chest.add(arch);
  }
  const lock = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.28, 0.07), gold);
  lock.position.set(0, 0.67, 0.48);
  chest.add(lock);
  const coinGeometry = new THREE.CylinderGeometry(0.12, 0.12, 0.025, 16);
  const gemGeometry = new THREE.OctahedronGeometry(0.14);
  const gemMaterial = new THREE.MeshStandardMaterial({ color: '#34bd9d', emissive: '#063f31', metalness: 0.4, roughness: 0.18 });
  const rand = random(987);
  for (let i = 0; i < 16; i++) {
    const coin = new THREE.Mesh(coinGeometry, gold);
    coin.position.set((rand() - 0.5) * 2.4, 0.04 + rand() * 0.06, 0.52 + rand() * 0.65);
    coin.rotation.set(rand() * 0.35, rand() * TAU, rand() * 0.35);
    chest.add(coin);
  }
  for (let i = 0; i < 4; i++) {
    const gem = new THREE.Mesh(gemGeometry, gemMaterial);
    gem.position.set((rand() - 0.5) * 1.8, 0.13, 0.7 + rand() * 0.45);
    gem.rotation.set(rand() * PI, rand() * PI, rand() * PI);
    chest.add(gem);
  }
  const relic = new THREE.Group();
  relic.name = 'star-compass';
  const bezel = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.055, 8, 32), gold);
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.31, 32),
    new THREE.MeshStandardMaterial({ color: '#e9dcb6', roughness: 0.55 }));
  const needle = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.42, 4), gemMaterial);
  needle.position.z = 0.025;
  relic.add(bezel, face, needle);
  relic.position.set(0, 1.43, 0.04);
  relic.rotation.x = -0.2;
  relic.visible = false;
  chest.add(relic);
  chest.visible = false;
  return chest;
}

export class TreasureWorld {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(48, 1, 0.1, 1800);
  readonly boat: THREE.Group;
  readonly chest: THREE.Group;
  private readonly fronds: AnimatedFrond[] = [];
  private readonly sails: AnimatedSail[] = [];
  private readonly waterMaterial: THREE.ShaderMaterial;
  private readonly wake: THREE.InstancedMesh;
  private readonly wakeTrail: { x: number; z: number; heading: number; time: number }[] = [];
  private lastWake = -Infinity;
  private readonly nearWater: THREE.Mesh;
  private readonly sparkles: THREE.Points;
  private readonly chestGlint: THREE.Mesh;
  private readonly islands: IslandVisualData[];
  private readonly sun: THREE.DirectionalLight;
  private reducedDetail: boolean;
  private activateLowDetail: () => void = () => {};
  private readonly fernGroups: { group: THREE.Group; x: number; z: number }[] = [];

  constructor(islands: IslandVisualData[], quality: 'high' | 'low') {
    this.islands = islands;
    this.reducedDetail = quality === 'low';
    const detailPairs: { high: THREE.Object3D; low: THREE.Object3D }[] = [];
    const highOnly: THREE.Object3D[] = [];
    const loadError = (name: string, error: unknown) => {
      console.error(`Unable to load ${name}`, error);
      const notice = document.createElement('div');
      notice.textContent = `Visual asset failed to load: ${name}`;
      Object.assign(notice.style, {
        position: 'fixed', left: '12px', bottom: '12px', zIndex: '10000',
        background: '#5d261a', color: '#fff', padding: '8px 12px', font: '13px sans-serif',
      });
      document.body.appendChild(notice);
    };
    const textureLoader = new THREE.TextureLoader();
    const photo = (url: string, name: string, color = false): THREE.Texture => {
      const map = textureLoader.load(url, undefined, undefined, error => loadError(name, error));
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.anisotropy = 4;
      if (color) map.colorSpace = THREE.SRGBColorSpace;
      return map;
    };
    const wood = photo(new URL('./assets/wood_floor_deck-color.jpg', import.meta.url).href, 'wood color', true);
    const woodNormal = photo(new URL('./assets/wood_floor_deck-normal.jpg', import.meta.url).href, 'wood normal');
    const canvas = photo(new URL('./assets/rough_linen-cream.jpg', import.meta.url).href, 'sail color', true);
    const canvasNormal = photo(new URL('./assets/rough_linen-normal.jpg', import.meta.url).href, 'sail normal');
    const sand = photo(new URL('./assets/sand_01-pale.jpg', import.meta.url).href, 'sand color', true);
    const sandNormal = photo(new URL('./assets/sand_01-normal.jpg', import.meta.url).href, 'sand normal');
    const bark = photo(new URL('./assets/palm_tree_bark-color.jpg', import.meta.url).href, 'palm bark', true);
    const barkNormal = photo(new URL('./assets/palm_tree_bark-normal.jpg', import.meta.url).href, 'palm bark normal');
    const rockTexture = photo(new URL('./assets/coast-diffuse.jpg', import.meta.url).href, 'coast rock', true);
    const rockNormal = photo(new URL('./assets/coast-normal.jpg', import.meta.url).href, 'coast rock normal');
    const rockMaterial = new THREE.MeshStandardMaterial({
      color: '#eee8d8', map: rockTexture, normalMap: rockNormal,
      normalScale: new THREE.Vector2(.3, .3), roughness: 1,
      emissive: '#4c4a3c', emissiveIntensity: .12,
    });
    this.scene.fog = new THREE.FogExp2('#a7b5aa', 0.00135);
    this.camera.position.set(0, 7, 42);
    this.camera.lookAt(0, 2, 0);
    this.scene.add(new THREE.HemisphereLight('#cae3e3', '#655c45', 0.85));
    const sun = this.sun = new THREE.DirectionalLight('#ffd29a', 2.75);
    sun.position.set(-100, 40, -150);
    sun.castShadow = quality === 'high';
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -45; sun.shadow.camera.right = 45;
    sun.shadow.camera.top = 45; sun.shadow.camera.bottom = -45;
    sun.shadow.camera.near = 1; sun.shadow.camera.far = 350;
    sun.shadow.bias = -0.0003;
    this.scene.add(sun, sun.target);

    const sky = new THREE.Mesh(new THREE.SphereGeometry(800, 32, 20), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, transparent: true,
      vertexShader: `varying vec3 vDir; void main(){ vDir=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `
        varying vec3 vDir;
        float noise(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
        float fbm(vec2 p){float f=0.; float a=.5; for(int i=0;i<4;i++){vec2 q=floor(p),r=fract(p);r=r*r*(3.-2.*r);float n=mix(mix(noise(q),noise(q+vec2(1,0)),r.x),mix(noise(q+vec2(0,1)),noise(q+vec2(1)),r.x),r.y);f+=a*n;p=p*2.03+12.;a*=.5;}return f;}
        void main(){
          vec3 d=normalize(vDir);
          vec2 uv=d.xz/max(.14,d.y+.23)*1.6;
          float cloud=fbm(uv*1.7)+.22*fbm(uv*4.3+21.);
          float coverage=smoothstep(.53,.77,cloud)*smoothstep(.015,.16,d.y);
          vec3 cloudColor=mix(vec3(.74,.67,.61),vec3(1.,.87,.72),smoothstep(.55,.85,cloud));
          gl_FragColor=vec4(cloudColor,coverage*.58);
        }`,
    }));
    this.scene.add(sky);

    const centers = Array.from({ length: 8 }, (_, i) =>
      new THREE.Vector2(islands[i]?.x ?? 100000, islands[i]?.z ?? 100000));
    this.waterMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uCenters: { value: centers }, uDetail: { value: quality === 'high' ? 1 : 0 },
        uNearCenter: { value: new THREE.Vector2() }, uNear: { value: 0 },
        uEnvironment: { value: null }, uEnvReady: { value: 0 },
        uWaterNormal: { value: waterNormalTexture() }, uReflection: { value: null },
        uSand: { value: sand },
        uReflectionMatrix: { value: new THREE.Matrix4() }, uReflectionReady: { value: 0 },
      },
      vertexShader: `
        uniform float uTime; uniform vec2 uCenters[8]; uniform vec2 uNearCenter; uniform mat4 uReflectionMatrix;
        varying vec3 vWorld; varying vec3 vNormalW; varying vec4 vReflection;
        ${waveGlsl}
        void main(){
          vec3 p=position; vec4 world=modelMatrix*vec4(p,1.);
          vec2 pos=world.xz;
          float border=max(abs(pos.x-uNearCenter.x),abs(pos.y-uNearCenter.y));
          float fade=border<90. ? 1.-smoothstep(50.,70.,border) : smoothstep(125.,145.,border);
          vec3 surface=waveSurface(pos);
          world.y+=surface.x*fade;
          vNormalW=normalize(vec3(-surface.y*fade,1.,-surface.z*fade));
          vReflection=uReflectionMatrix*vec4(world.x,-world.z,0.,1.);
          vWorld=world.xyz; gl_Position=projectionMatrix*viewMatrix*world;
        }`,
      fragmentShader: `
        uniform float uTime; uniform vec2 uCenters[8]; uniform sampler2D uEnvironment; uniform float uEnvReady; uniform float uDetail;
        uniform vec2 uNearCenter; uniform float uNear;
        uniform sampler2D uWaterNormal; uniform sampler2D uReflection; uniform sampler2D uSand; uniform float uReflectionReady;
        varying vec3 vWorld; varying vec3 vNormalW; varying vec4 vReflection;
        float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
        float noise(vec2 p){vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);}
        vec2 envUv(vec3 d){return vec2(fract(atan(d.z,d.x)*.15915494+.5+2.747*.15915494),asin(clamp(d.y,-1.,1.))*.31830989+.5);}
        vec2 rotate2(vec2 p, float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c)*p;}
        float landHeight(vec2 p,float seed){
          float angle=atan(p.y,p.x), radius=length(p);
          float ca=(angle-1.5707963)/.42, a=(angle-.72)/.28, b=(angle-2.38)/.28;
          float edge=18.5+1.6*sin(angle*3.+seed)+.8*sin(angle*7.-seed)-.8*exp(-ca*ca)+1.2*(exp(-a*a)+exp(-b*b));
          float t=clamp((edge-radius)/8.,0.,1.);
          float hill=exp(-((p.x+3.)*(p.x+3.)/95.+(p.y+8.)*(p.y+8.)/65.))*2.1;
          return -.22+2.25*t+.24*t*sin(p.x*.34+seed)*cos(p.y*.27)+hill*t-1.5*max(0.,1.-t/.1);
        }
        void main(){
          vec2 p=vWorld.xz; float dist=10000.; vec2 nearest=vec2(0.); float seed=1.;
          if(uNear<.5 && max(abs(p.x-uNearCenter.x),abs(p.y-uNearCenter.y))<89.9) discard;
          for(int i=0;i<8;i++){
            float d=length(p-uCenters[i]);
            if(d<dist){dist=d; nearest=uCenters[i]; seed=float(i)*3.+1.;}
          }
          float shallow=1.-smoothstep(17.,40.,dist);
          float distanceToEye=length(cameraPosition-vWorld);
          float detail=1.-smoothstep(25.,260.,distanceToEye);
          vec2 flow=vec2(uTime*.016,uTime*.009);
          vec2 a=texture2D(uWaterNormal,rotate2(p*.038,.35)+flow).rg*2.-1.;
          vec2 b=texture2D(uWaterNormal,rotate2(p*.081,-.72)+vec2(.31,.17)-flow*.75).rg*2.-1.;
          vec2 c=texture2D(uWaterNormal,rotate2(p*.22,.92)+vec2(.63,.24)+flow*1.3).rg*2.-1.;
          vec2 micro=vec2(0.);
          if(uDetail>.5) micro=texture2D(uWaterNormal,rotate2(p*.55,-.24)+flow*1.9).rg*2.-1.;
          vec2 slopes=a*.28+b*.22+c*.18*detail+micro*.12*detail;
          vec3 n=normalize(vNormalW+vec3(slopes.x,0.,slopes.y));
          vec3 viewDir=normalize(cameraPosition-vWorld);
          float fres=pow(1.-max(dot(viewDir,n),0.),mix(4.,2.8,detail));
          vec3 col=mix(vec3(.004,.075,.09),vec3(.012,.34,.25),shallow*.94);
          vec3 sandy=texture2D(uSand,p*.12+slopes*.04).rgb;
          float bottom=shallow*(1.-smoothstep(20.,32.,dist))*.22;
          col=mix(col,vec3(.11,.38,.28)+sandy*.22,bottom);
          vec3 reflection=vec3(.13,.21,.20);
          if(uEnvReady>.5) {
            vec3 hdr=texture2D(uEnvironment,envUv(reflect(-viewDir,n))).rgb;
            reflection=mix(reflection,hdr/(vec3(1.)+hdr)*.72,.8);
          }
          col=mix(col,reflection,.10+fres*mix(.35,.52,detail));
          if(uReflectionReady>.5 && vReflection.w>0.) {
            vec2 uv=vReflection.xy/vReflection.w+slopes*.035;
            float edge=min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y));
            float inside=smoothstep(.0,.08,edge);
            vec3 mirrored=texture2D(uReflection,clamp(uv,vec2(.002),vec2(.998))).rgb;
            col=mix(col,mirrored*.55,inside*(.10+fres*.17)*detail);
          }
          vec3 sunDir=normalize(vec3(-.54,.22,-.81));
          float facing=max(dot(reflect(-sunDir,n),viewDir),0.);
          float glint=pow(facing,mix(70.,190.,detail));
          float softGlint=pow(facing,22.)*.13;
          float fragments=.35+.65*smoothstep(.3,.72,noise(rotate2(p*vec2(1.7,.7),.4)+flow*9.));
          col+=vec3(1.,.77,.5)*(glint*fragments*1.9+softGlint);
          vec2 crestFlow=vec2(.54,.91)*uTime*1.9;
          float caps=smoothstep(.44,.72,noise(rotate2((p-crestFlow)*vec2(.8,2.4),.35))*.6+
            noise(rotate2((p-crestFlow)*vec2(1.7,4.2),-.2))*.4);
          float crest=smoothstep(.20,.55,vWorld.y-.05)*smoothstep(.04,.16,length(vNormalW.xz));
          col=mix(col,vec3(.74,.87,.82),caps*crest*mix(.7,1.,detail));
          col+=vec3(.018,.035,.025)*(a.x+b.y)*.3;
          if(dist<24.){
            vec2 local=p-nearest; float angle=atan(local.y,local.x);
            float lo=0.,hi=24.;
            for(int i=0;i<10;i++){float mid=(lo+hi)*.5; if(landHeight(vec2(cos(angle),sin(angle))*mid,seed)>0.) lo=mid; else hi=mid;}
            float shore=(lo+hi)*.5;
            float foamWidth=.45+noise(p*.7+flow*3.)*.45;
            float runup=sin(uTime*1.1-angle*2.)*.28+(vWorld.y-.05)*.75;
            float surf=1.-smoothstep(.08,foamWidth,abs(dist-shore-runup));
            float broken=smoothstep(.32,.68,noise(rotate2(p*.55,.6)+flow*5.)*.6+noise(p*1.2-flow*4.)*.4);
            float wash=(1.-smoothstep(.2,2.5,dist-shore))*smoothstep(-.4,.15,dist-shore);
            col=mix(col,vec3(.78,.89,.83),min(.9,surf*(.3+broken*.6)+wash*broken*.16));
          }
          float fog=1.-exp(-.0000021*dot(cameraPosition-vWorld,cameraPosition-vWorld));
          col=mix(col,vec3(.69,.77,.73),clamp(fog,0.,.8));
          gl_FragColor=vec4(col,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600, quality === 'high' ? 180 : 100, quality === 'high' ? 180 : 100), this.waterMaterial);
    water.rotation.x = -PI / 2;
    water.position.y = 0.05;
    water.frustumCulled = false;
    const reflector = new Reflector(water.geometry, {
      textureWidth: quality === 'high' ? 256 : 128,
      textureHeight: quality === 'high' ? 144 : 72,
      multisample: 0,
    });
    reflector.position.copy(water.position);
    reflector.rotation.copy(water.rotation);
    reflector.updateMatrixWorld();
    const reflectionMaterial = reflector.material as THREE.ShaderMaterial;
    this.waterMaterial.uniforms.uReflection.value = reflector.getRenderTarget().texture;
    this.waterMaterial.uniforms.uReflectionMatrix.value = reflectionMaterial.uniforms.textureMatrix.value;
    let lastReflection = -Infinity;
    const reflectionPosition = new THREE.Vector3();
    const reflectionRotation = new THREE.Quaternion();
    const cameraPosition = new THREE.Vector3();
    const cameraRotation = new THREE.Quaternion();
    water.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
      if (this.reducedDetail) return;
      const now = performance.now();
      camera.getWorldPosition(cameraPosition);
      camera.getWorldQuaternion(cameraRotation);
      const moved = cameraPosition.distanceToSquared(reflectionPosition) > .16 ||
        Math.abs(cameraRotation.dot(reflectionRotation)) < .99992;
      const elapsed = now - lastReflection;
      if (elapsed < 50 || (!moved && elapsed < (quality === 'high' ? 150 : 260))) return;
      lastReflection = now;
      reflectionPosition.copy(cameraPosition);
      reflectionRotation.copy(cameraRotation);
      water.visible = false;
      const fernVisibility = this.fernGroups.map(item => item.group.visible);
      this.fernGroups.forEach(item => { item.group.visible = false; });
      this.nearWater.visible = false;
      try {
        reflector.onBeforeRender(renderer, scene, camera, geometry, material, group);
        this.waterMaterial.uniforms.uReflectionReady.value = 1;
      } finally {
        water.visible = true;
        this.nearWater.visible = true;
        this.fernGroups.forEach((item, index) => { item.group.visible = fernVisibility[index]; });
      }
    };
    this.scene.add(water);
    const nearMaterial = this.waterMaterial.clone();
    nearMaterial.uniforms = { ...this.waterMaterial.uniforms, uNear: { value: 1 } };
    nearMaterial.polygonOffset = true;
    nearMaterial.polygonOffsetFactor = -1;
    nearMaterial.polygonOffsetUnits = -1;
    const nearWater = this.nearWater = new THREE.Mesh(
      new THREE.PlaneGeometry(180, 180, quality === 'high' ? 144 : 96, quality === 'high' ? 144 : 96), nearMaterial);
    nearWater.rotation.x = -PI / 2;
    nearWater.position.y = .05;
    nearWater.frustumCulled = false;
    this.scene.add(nearWater);
    new RGBELoader().load(new URL('./assets/sunset.hdr', import.meta.url).href, hdr => {
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      this.scene.environment = hdr;
      this.scene.environmentIntensity = .22;
      this.scene.background = hdr;
      this.scene.backgroundIntensity = .38;
      this.scene.backgroundBlurriness = .015;
      this.scene.backgroundRotation.y = 2.747;
      this.scene.environmentRotation.y = 2.747;
      this.waterMaterial.uniforms.uEnvironment.value = hdr;
      this.waterMaterial.uniforms.uEnvReady.value = 1;
    }, undefined, error => loadError('sunset.hdr', error));

    const foliageRand = random(442);
    islands.forEach((island, index) => {
      const seed = index * 3 + 1;
      const ground = makeIsland(seed, sand, sandNormal, quality);
      ground.position.set(island.x, 0, island.z);
      this.scene.add(ground);
      if (quality === 'high') {
        const lowGround = makeIsland(seed, sand, sandNormal, 'low');
        lowGround.position.copy(ground.position);
        lowGround.visible = false;
        this.scene.add(lowGround);
        detailPairs.push({ high: ground, low: lowGround });
      }
      const undergrowth = makeUndergrowth(seed, quality, island.landmarkX - island.x, island.landmarkZ - island.z);
      undergrowth.position.set(island.x, 0, island.z);
      this.scene.add(undergrowth);
      if (quality === 'high') {
        const lowGrowth = makeUndergrowth(seed, 'low', island.landmarkX - island.x, island.landmarkZ - island.z);
        lowGrowth.position.copy(undergrowth.position);
        lowGrowth.visible = false;
        this.scene.add(lowGrowth);
        detailPairs.push({ high: undergrowth, low: lowGrowth });
      }
      const addPalm = (x: number, z: number, height: number, n: number, extra = false) => {
        const palm = makePalm(height, n, this.fronds, bark, barkNormal);
        palm.position.set(x, terrainHeight(x - island.x, z - island.z, seed), z);
        this.scene.add(palm);
        if (extra) highOnly.push(palm);
      };
      if (index === 0) {
        addPalm(island.landmarkX, island.landmarkZ, 8.2, 800);
        addPalm(island.landmarkX + 1.8, island.landmarkZ - 0.9, 6.7, 801);
      } else if (index === 1) {
        const landmark = new THREE.Group();
        for (let i = 0; i < 5; i++) {
          const rock = makeRock(i === 0 ? 2.5 : 1.2, 300 + i, rockMaterial);
          rock.position.set(i === 0 ? 0 : Math.cos(i * 2.4) * 1.6, i === 0 ? 1.45 : 0.7, i === 0 ? 0 : Math.sin(i * 2.4) * 1.2);
          landmark.add(rock);
        }
        landmark.position.set(island.landmarkX, terrainHeight(island.landmarkX - island.x, island.landmarkZ - island.z, seed), island.landmarkZ);
        this.scene.add(landmark);
      } else if (index === 2) {
        const mastMaterial = new THREE.MeshStandardMaterial({ map: wood, color: '#6f543b', roughness: 1 });
        const oldMast = new THREE.Group();
        oldMast.add(cylinderBetween(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.55, 6, 0.15), 0.17, mastMaterial, 0.07));
        oldMast.add(cylinderBetween(new THREE.Vector3(-1.5, 4.3, 0.1), new THREE.Vector3(1.7, 4.1, 0.1), 0.08, mastMaterial, 0.05));
        oldMast.add(line([new THREE.Vector3(0.5, 5.7, 0.15), new THREE.Vector3(-1.7, 0.1, 0.7)], '#8b7b62', 0.025));
        oldMast.position.set(island.landmarkX, terrainHeight(island.landmarkX - island.x, island.landmarkZ - island.z, seed), island.landmarkZ);
        this.scene.add(oldMast);
      }
      const count = quality === 'high' ? 11 : 7;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * TAU + 0.5 + foliageRand() * 0.35;
        const radius = 7 + foliageRand() * 5;
        const x = island.x + Math.cos(angle) * radius;
        const z = island.z + Math.sin(angle) * radius;
        if (Math.hypot(x - island.landmarkX, z - island.landmarkZ) < 3) continue;
        addPalm(x, z, 5.3 + foliageRand() * 3, 1000 + index * 100 + i, quality === 'high' && i >= 7);
      }
      for (let i = 0; i < 8; i++) {
        const angle = foliageRand() * TAU;
        const radius = 12 + foliageRand() * 6;
        const rock = makeRock(0.4 + foliageRand() * 1.1, index * 100 + i + 71, rockMaterial);
        const x = Math.cos(angle) * radius, z = Math.sin(angle) * radius;
        rock.position.set(island.x + x, terrainHeight(x, z, seed) + 0.18, island.z + z);
        this.scene.add(rock);
      }
      for (let i = 0; i < 7; i++) {
        const angle = PI + i / 6 * PI;
        const x = Math.cos(angle) * (12 + foliageRand() * 3);
        const z = Math.sin(angle) * (12 + foliageRand() * 3);
        if (Math.hypot(island.x + x - island.landmarkX, island.z + z - island.landmarkZ) < 4) continue;
        const rock = makeRock(1.7 + foliageRand() * 1.3, 900 + index * 20 + i, rockMaterial);
        rock.position.set(island.x + x, terrainHeight(x, z, seed) + .25, island.z + z);
        this.scene.add(rock);
      }
    });

    const fernRoot = `${import.meta.env.BASE_URL}realism/fern/`;
    const fernManager = new THREE.LoadingManager();
    fernManager.onError = url => loadError(`fern resource ${url}`, new Error('Resource failed to load'));
    new GLTFLoader(fernManager).load(`${fernRoot}fern.gltf`, asset => {
      const rand = random(3258);
      const meshes: THREE.Mesh[] = [];
      asset.scene.traverse(object => {
        if (object instanceof THREE.Mesh) meshes.push(object);
      });
      if (!meshes.length) {
        loadError('fern model', new Error('Model contains no meshes'));
        return;
      }
      islands.forEach((island, index) => {
        const placements = meshes.map(() => [] as THREE.Matrix4[]);
        const extraPlacements = meshes.map(() => [] as THREE.Matrix4[]);
        const seed = index * 3 + 1;
        const count = quality === 'high' ? 28 : 15;
        for (let i = 0; i < count; i++) {
          const angle = rand() * TAU, radius = 4 + Math.sqrt(rand()) * 9;
          const x = Math.cos(angle) * radius, z = Math.sin(angle) * radius;
          if ((z > 4 && Math.abs(x) < 6.3) ||
              Math.hypot(island.x + x - island.landmarkX, island.z + z - island.landmarkZ) < 4) continue;
          const scale = 1.1 + rand() * 1.1;
          const transform = new THREE.Object3D();
          transform.position.set(island.x + x, terrainHeight(x, z, seed), island.z + z);
          transform.rotation.y = rand() * TAU;
          transform.scale.setScalar(scale);
          transform.updateMatrix();
          const target = i < 15 ? placements : extraPlacements;
          target[i % meshes.length].push(transform.matrix.clone());
        }
        const group = new THREE.Group();
        const extraGroup = new THREE.Group();
        extraGroup.visible = !this.reducedDetail;
        meshes.forEach((mesh, meshIndex) => {
          if (!(mesh.material instanceof THREE.MeshStandardMaterial)) return;
          const material = mesh.material.clone();
          material.alphaTest = .45;
          material.side = THREE.DoubleSide;
          material.needsUpdate = true;
          for (const [matrices, parent] of [[placements[meshIndex], group], [extraPlacements[meshIndex], extraGroup]] as const) {
            if (!matrices.length) continue;
            const instances = new THREE.InstancedMesh(mesh.geometry, material, matrices.length);
            matrices.forEach((matrix, i) => instances.setMatrixAt(i, matrix));
            instances.receiveShadow = true;
            instances.castShadow = false;
            instances.computeBoundingSphere();
            parent.add(instances);
          }
        });
        group.add(extraGroup);
        highOnly.push(extraGroup);
        this.scene.add(group);
        this.fernGroups.push({ group, x: island.x, z: island.z });
      });
    }, undefined, error => loadError('fern model', error));

    // Sculpted overlapping ridges remain beyond the navigable islands.
    for (let layer = 0; layer < 3; layer++) {
      const ridge = makeMountains(layer, quality, rockTexture);
      ridge.position.z = -700 + layer * 115;
      this.scene.add(ridge);
      if (quality === 'high') {
        const lowRidge = makeMountains(layer, 'low', rockTexture);
        lowRidge.position.copy(ridge.position);
        lowRidge.visible = false;
        this.scene.add(lowRidge);
        detailPairs.push({ high: ridge, low: lowRidge });
      }
    }
    this.boat = makeBoat(wood, woodNormal, canvas, canvasNormal, this.sails);
    this.boat.position.set(0, 0, 30);
    this.scene.add(this.boat);
    this.chest = makeChest(wood);
    const glintShape = new THREE.Shape();
    for (let i = 0; i < 8; i++) {
      const angle = i * PI / 4;
      const radius = i % 2 === 0 ? 0.23 : 0.035;
      const x = Math.cos(angle) * radius, y = Math.sin(angle) * radius;
      if (i === 0) glintShape.moveTo(x, y); else glintShape.lineTo(x, y);
    }
    glintShape.closePath();
    this.chestGlint = new THREE.Mesh(new THREE.ShapeGeometry(glintShape), new THREE.MeshBasicMaterial({
      color: '#fff3b0', transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.chestGlint.position.set(0.52, 1.06, 0.48);
    this.chest.add(this.chestGlint);
    this.scene.add(this.chest);

    const wakeCanvas = document.createElement('canvas');
    wakeCanvas.width = wakeCanvas.height = 64;
    const wakeContext = wakeCanvas.getContext('2d')!;
    const wakeGradient = wakeContext.createRadialGradient(32, 32, 0, 32, 32, 32);
    wakeGradient.addColorStop(0, 'rgba(255,255,255,.85)');
    wakeGradient.addColorStop(.55, 'rgba(255,255,255,.35)');
    wakeGradient.addColorStop(1, 'rgba(255,255,255,0)');
    wakeContext.fillStyle = wakeGradient;
    wakeContext.fillRect(0, 0, 64, 64);
    this.wake = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(wakeCanvas), color: '#d8f4ea', transparent: true, opacity: .52, depthWrite: false, side: THREE.DoubleSide }), 96);
    this.wake.count = 0;
    this.wake.frustumCulled = false;
    this.scene.add(this.wake);
    const sparklePositions: number[] = [];
    const rand = random(766);
    for (let i = 0; i < 45; i++) sparklePositions.push((rand() - 0.5) * 3, rand() * 0.8, -3.2 - rand() * 2);
    const sparkleGeo = new THREE.BufferGeometry();
    sparkleGeo.setAttribute('position', new THREE.Float32BufferAttribute(sparklePositions, 3));
    const sprayCanvas = document.createElement('canvas');
    sprayCanvas.width = sprayCanvas.height = 32;
    const sprayContext = sprayCanvas.getContext('2d')!;
    const gradient = sprayContext.createRadialGradient(16, 16, 0, 16, 16, 16);
    gradient.addColorStop(0, 'rgba(255,255,255,.55)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    sprayContext.fillStyle = gradient;
    sprayContext.fillRect(0, 0, 32, 32);
    this.sparkles = new THREE.Points(sparkleGeo, new THREE.PointsMaterial({
      map: new THREE.CanvasTexture(sprayCanvas), color: '#f5ffff', size: .18,
      transparent: true, opacity: .55, depthWrite: false,
    }));
    this.boat.add(this.sparkles);
    const lowWater = quality === 'high' ? new THREE.PlaneGeometry(1600, 1600, 100, 100) : water.geometry;
    this.activateLowDetail = () => {
      detailPairs.forEach(pair => { pair.high.visible = false; pair.low.visible = true; });
      highOnly.forEach(object => { object.visible = false; });
      water.geometry = lowWater;
      nearWater.geometry.dispose();
      nearWater.geometry = new THREE.PlaneGeometry(180, 180, 96, 96);
      this.waterMaterial.uniforms.uDetail.value = 0;
      this.waterMaterial.uniforms.uReflectionReady.value = 0;
    };
    this.update(0, false, 0);
  }

  useLowDetail(): void {
    if (this.reducedDetail) return;
    this.reducedDetail = true;
    this.activateLowDetail();
  }

  groundHeight(x: number, z: number): number {
    let nearest = 0;
    for (let i = 1; i < this.islands.length; i++) {
      if (Math.hypot(x - this.islands[i].x, z - this.islands[i].z) <
          Math.hypot(x - this.islands[nearest].x, z - this.islands[nearest].z)) nearest = i;
    }
    const island = this.islands[nearest];
    return Math.max(0, terrainHeight(x - island.x, z - island.z, nearest * 3 + 1));
  }

  update(timeSeconds: number, reducedMotion: boolean, speed: number): void {
    const t = reducedMotion ? 0 : timeSeconds;
    const x = this.boat.position.x, z = this.boat.position.z;
    const heading = -this.boat.rotation.y;
    const sample = (forward: number, side: number) => waveHeight(
      x + Math.sin(heading) * forward + Math.cos(heading) * side,
      z - Math.cos(heading) * forward + Math.sin(heading) * side, t);
    const bow = sample(2.5, 0), stern = sample(-2.5, 0);
    const port = sample(0, -1.2), starboard = sample(0, 1.2);
    this.boat.position.y = (bow + stern + port + starboard) / 4 + .05;
    this.boat.rotation.order = 'YXZ';
    this.boat.rotation.x = reducedMotion ? 0 : Math.atan2(bow - stern, 5) * .75;
    this.boat.rotation.z = reducedMotion ? 0 : Math.atan2(starboard - port, 2.4) * .75;
    this.nearWater.position.x = x;
    this.nearWater.position.z = z;
    (this.waterMaterial.uniforms.uNearCenter.value as THREE.Vector2).set(x, z);
    this.sun.position.set(this.boat.position.x - 100, 40, this.boat.position.z - 150);
    this.sun.target.position.set(this.boat.position.x, 0, this.boat.position.z);
    for (const { group, x, z } of this.fernGroups) {
      group.visible = Math.hypot(this.camera.position.x - x, this.camera.position.z - z) < (this.reducedDetail ? 30 : 60);
    }
    this.waterMaterial.uniforms.uTime.value = t;
    for (const frond of this.fronds) frond.object.rotation.x = frond.angle + Math.sin(t * 0.6 + frond.phase) * 0.035;
    for (const sailData of this.sails) {
      const p = sailData.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const base = sailData.base[i * 3 + 2];
        p.setZ(i, base * (1 + Math.sin(t * 1.2 + sailData.phase + sailData.base[i * 3 + 1] * 0.5) * 0.15));
      }
      p.needsUpdate = true;
      sailData.geometry.computeVertexNormals();
    }
    const wakeStrength = Math.min(1, Math.abs(speed) * 0.4);
    if (!reducedMotion && wakeStrength > .15 && timeSeconds - this.lastWake > .12) {
      this.lastWake = timeSeconds;
      this.wakeTrail.push({ x: x - Math.sin(heading) * 3, z: z + Math.cos(heading) * 3, heading, time: timeSeconds });
    }
    while (this.wakeTrail.length && timeSeconds - this.wakeTrail[0].time > 5) this.wakeTrail.shift();
    const marker = new THREE.Object3D();
    let count = 0;
    if (!reducedMotion) for (const entry of this.wakeTrail.slice(-48)) {
      const age = timeSeconds - entry.time;
      for (const side of [-1, 1]) {
        const spread = .7 + age * .28;
        const px = entry.x + Math.cos(entry.heading) * spread * side;
        const pz = entry.z + Math.sin(entry.heading) * spread * side;
        marker.position.set(px, waveHeight(px, pz, t) + .1, pz);
        marker.rotation.set(-PI / 2, 0, -entry.heading + side * .25);
        const fade = Math.max(0, 1 - age / 5);
        marker.scale.set(.16 * fade, (1.3 + age * .18) * fade, 1);
        marker.updateMatrix();
        this.wake.setMatrixAt(count++, marker.matrix);
      }
    }
    this.wake.count = count;
    this.wake.instanceMatrix.needsUpdate = true;
    this.sparkles.visible = wakeStrength > 0.2 && !reducedMotion;
    this.sparkles.position.y = Math.sin(t * 5) * 0.12;
    this.chestGlint.rotation.z = t * 0.35;
    this.chestGlint.scale.setScalar(reducedMotion ? 0.7 : 0.7 + 0.3 * Math.sin(t * 2.5));
  }
}
