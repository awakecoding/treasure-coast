import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { terrainHeight } from './shoreline';
import { sailPlan, type Trim } from './sailing';
import type { Point } from './simulation';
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
const skyRotation = 2.747;
const skyGlsl = `
  uniform sampler2D uEnvironment;
  uniform sampler2D uWaterNormal;
  uniform float uEnvReady;
  const vec3 sunDir = normalize(vec3(-100.,40.,-150.));
  vec3 skyLight(vec3 d) {
    float altitude=max(d.y,0.);
    vec3 haze=vec3(.64,.75,.8)+vec3(.54,.31,.13)*pow(max(dot(d,sunDir),0.),8.);
    vec3 sky=vec3(.13,.35,.64);
    if(uEnvReady>.5) {
      vec2 uv=vec2((atan(d.z,d.x)+${skyRotation})*.15915494+.5,asin(min(altitude,1.))*.31830989+.5);
      sky=texture2D(uEnvironment,uv).rgb*vec3(.29,.35,.42);
    }
    vec2 cloudUv=d.xz*.24/(altitude+.13);
    float cloud=texture2D(uWaterNormal,cloudUv).b*.65+texture2D(uWaterNormal,cloudUv*3.7).b*.35;
    float cover=smoothstep(.41,.57,cloud)*smoothstep(.008,.095,altitude);
    vec3 cloudColor=mix(vec3(1.85,1.42,.94),vec3(.34,.42,.52),smoothstep(.49,.69,cloud));
    sky=mix(sky*vec3(.44,.67,.94),cloudColor,cover*.86);
    return mix(sky,haze,.66*exp(-altitude*10.));
  }
`;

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
      // Keep the seamless height field for cloud density alongside the ripple slopes.
      pixels.data[i + 2] = heights[y * 256 + x] * 116;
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
  const grass = new THREE.Color('#677239');
  const darkGrass = new THREE.Color('#27351d');
  for (let r = 0; r <= rings; r++) {
    for (let j = 0; j <= segments; j++) {
      const angle = j / segments * TAU;
      const radius = r / rings * 22;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const y = terrainHeight(x, z, seed);
      positions.push(x, y, z);
      uvs.push(x / 3.4, z / 3.4);
      const shoreline = 18.5 + 1.6 * Math.sin(angle * 3 + seed) + .8 * Math.sin(angle * 7 - seed);
      const patches = Math.sin(x * 1.6 + Math.cos(z)) * Math.cos(z * .95 + seed) + Math.sin(z * .6);
      const path = Math.abs(x + 1.15 * Math.sin(z * .48 + seed) + patches * .4);
      const clearing = THREE.MathUtils.smoothstep(path, .4, 3.4);
      const t = (1 - THREE.MathUtils.smoothstep(radius + patches, shoreline - 8, shoreline - 3)) *
        (.91 + .08 * Math.sin(x * .3 + z * .21)) * (.13 + .87 * clearing);
      const col = sandColor.clone().lerp(grass, t);
      col.lerp(darkGrass, t * Math.max(0, Math.sin(x * 0.4) * Math.cos(z * 0.3)) * 0.22);
      const wetness = 1 - THREE.MathUtils.smoothstep(y + patches * .045, .08, .65);
      col.lerp(wetSand, wetness * .82);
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
    map: sand, normalMap: normal, normalScale: new THREE.Vector2(.28, .28),
    vertexColors: true, roughness: 1,
  });
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      float elevation = cameraPosition.y - (vec4(vViewPosition, 0.) * viewMatrix).y;
      roughnessFactor = mix(.28, roughnessFactor, smoothstep(.08, .55, elevation));
    `);
  };
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  return mesh;
}

function foliageMaterial(wind?: THREE.IUniform<number>): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, side: THREE.DoubleSide, roughness: .72,
  });
  material.onBeforeCompile = shader => {
    if (wind) {
      shader.uniforms.uWindTime = wind;
      shader.vertexShader = `uniform float uWindTime; attribute float flexibility;\n` +
        shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          float gust = dot(position.xz, vec2(.82,.47)) - uWindTime*1.9;
          transformed.xz += vec2(.085,.038) * flexibility *
            (sin(gust) + .32*sin(gust*2.7 + position.y*3.));
        `);
    }
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      vec3 lightDir = mat3(viewMatrix)*normalize(vec3(-100.,40.,-150.));
      float transmission = max(0., -dot(normal, lightDir));
      totalEmissiveRadiance += diffuseColor.rgb * vec3(.86,.65,.21) * transmission;
    `);
  };
  material.customProgramCacheKey = () => wind ? 'coastal-growth' : 'palm-fronds';
  return material;
}

function makeFrond(material: THREE.Material, length: number, seed: number, age: number): THREE.Mesh {
  const rand = random(seed);
  const verts: number[] = [];
  const colors: number[] = [];
  const tone = new THREE.Color('#799844').lerp(new THREE.Color('#314d26'), age);
  if (age > .88) tone.lerp(new THREE.Color('#ad833e'), rand() * .7);
  const addTriangle = (a: number[], b: number[], c: number[], shade: number) => {
    verts.push(...a, ...b, ...c);
    for (const point of [a,b,c]) {
      const light = shade * (.53 + .38 * point[2] / length + .41 * Math.abs(point[0]));
      colors.push(tone.r * light, tone.g * light, tone.b * light);
    }
  };
  const bend = .47 + rand() * .25, twist = (rand() - .5) * .75;
  const center = (t: number): number[] => [twist * t * t, length * (.39 * t - bend * t * t), length * t];
  for (let i = 0; i < 34; i++) {
    const t = i / 34;
    const a = center(t);
    const back = center((i + 1) / 34);
    const rib = .036 * (1 - t);
    addTriangle(a, [a[0] + rib,a[1],a[2]], back, 1.7);
    addTriangle([a[0] + rib,a[1],a[2]], [back[0] + rib,back[1],back[2]], back, 1.7);
    if (i < 3) continue;
    const width = Math.pow(Math.sin(PI * t), .68) * length * .245;
    for (const side of [-1, 1]) {
      const span = side * width * (.8 + rand() * .35);
      const tip = [a[0] + span, a[1] - width * (.33 + rand() * .62), a[2] + .2 + t * .35];
      const mid = [a[0] + span * .48, a[1] - .07 + rand() * .13, a[2] + .12];
      const fold = [mid[0], mid[1] + .022, mid[2] + length * .027];
      const outer = [a[0] + span * .81, mid[1] * .57 + tip[1] * .43, mid[2] * .56 + tip[2] * .44];
      const edge = [outer[0], outer[1] + .012, outer[2] + length * .015];
      const shade = .68 + rand() * .45;
      addTriangle(a, mid, back, shade);
      addTriangle(mid, fold, back, shade * .82);
      addTriangle(mid, outer, fold, shade * .94);
      addTriangle(outer, edge, fold, shade * .89);
      addTriangle(outer, tip, edge, shade * .85);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

type AnimatedFrond = { object: THREE.Object3D; angle: number; phase: number };
type AnimatedSail = { geometry: THREE.BufferGeometry; base: Float32Array; group: THREE.Group; jib: boolean };

function makePalm(height: number, seed: number, fronds: AnimatedFrond[], bark: THREE.Texture, barkNormal: THREE.Texture,
  twin = 0): THREE.Group {
  const rand = random(seed);
  const palm = new THREE.Group();
  const trunkMaterial = new THREE.MeshStandardMaterial({
    map: bark, normalMap: barkNormal, normalScale: new THREE.Vector2(.5, .5),
    color: '#ddd2b9', roughness: 1,
  });
  const trunkPoints: THREE.Vector3[] = [];
  const trunkParts: THREE.Mesh[] = [], ringParts: THREE.Mesh[] = [];
  const ringMaterial = new THREE.MeshStandardMaterial({ color: '#594a37', roughness: 1 });
  const leanX = twin ? twin * 2.45 : (rand() - 0.5) * 3.4;
  const leanZ = twin ? -.45 : (rand() - 0.5) * 3.4;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const arc = t * (2 - t);
    trunkPoints.push(new THREE.Vector3(leanX * arc, t * height - .12, leanZ * arc));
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
  if (twin) {
    const cloth = new THREE.MeshStandardMaterial({ color: '#ae3021', roughness: .92 });
    const wrap = (t: number) => trunkPoints[1].clone().lerp(trunkPoints[2], t);
    palm.add(cylinderBetween(wrap(.2), wrap(.4), .22, cloth, .215),
      cylinderBetween(wrap(.48), wrap(.56), .213, cloth, .211));
  }
  const crown = trunkPoints[8];
  const leafMaterial = foliageMaterial();
  const leafParts: THREE.Mesh[] = [];
  const count = 14 + Math.floor(rand() * 5);
  const start = rand() * TAU;
  for (let i = 0; i < count; i++) {
    const age = i / (count - 1);
    const length = (2.3 + 1.4 * Math.sin(age * PI) + rand() * .7) * height / 7.6;
    const leaf = makeFrond(leafMaterial, length, seed + i * 91, age);
    leaf.rotation.set(-1.14 + age * 1.73 + rand() * .18, start + i * 2.4, (rand() - .5) * .5, 'YXZ');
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
    mesh.castShadow = mesh.receiveShadow = true;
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
  const geo = new THREE.IcosahedronGeometry(1, scale < .4 ? 2 : 7);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const colors: number[] = [];
  const tint = new THREE.Color('#c1bbac').lerp(new THREE.Color('#e9dfc9'), rand());
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const bedding = y + .18 * x + .05 * Math.sin(5 * z + seed);
    const seam = Math.pow(Math.abs(Math.sin(bedding * 6 + seed)), 12);
    const n = 1 + .12 * Math.sin(x * 4 + seed) * Math.cos(z * 5 - seed) +
      .052 * Math.sin(x * 9 + y * 7 + z * 11 + seed) - .055 * seam;
    const spread = n * (1 - .17 * y);
    p.setXYZ(i, x * spread + .12 * y, y * (.55 + .45 * n) * (1.19 - .26 * y * y), z * spread);
    const light = (.63 + 1.22 * THREE.MathUtils.smoothstep(y, -.65, .8)) * (1 - .28 * seam);
    colors.push(tint.r * light, tint.g * light, tint.b * light);
  }
  // Smooth across the longitude seam without welding the texture coordinates.
  const uv = geo.getAttribute('uv');
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const surface = mergeVertices(geo);
  surface.computeVertexNormals();
  const rounded = surface.toNonIndexed();
  rounded.setAttribute('uv', uv);
  rounded.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const rock = new THREE.Mesh(rounded, material);
  rock.scale.set(scale * (0.8 + rand() * 0.35), scale * (0.7 + rand() * 0.5), scale);
  rock.castShadow = rock.receiveShadow = true;
  return rock;
}

function onVaultTrail(seed: number, x: number, z: number): boolean {
  return seed === 1 && Math.abs(x) < 2 && z > -8 && z < 0;
}

function leafTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const rand = random(853);
  ctx.fillStyle = '#deded5';
  ctx.fillRect(0, 0, 256, 512);
  for (const side of [-1, 1]) {
    for (let y = 540; y > 0; y -= 2 + rand() * 3) {
      ctx.beginPath();
      ctx.moveTo(128, y);
      ctx.quadraticCurveTo(128 + side * 70, y - 20, 128 + side * 128, y - 83 + rand() * 9);
      ctx.strokeStyle = rand() < .25 ? '#ffffc499' : '#36472242';
      ctx.lineWidth = .6 + rand() * 2;
      ctx.stroke();
    }
  }
  ctx.fillStyle = '#fffabf';
  ctx.beginPath();
  ctx.moveTo(124, 512); ctx.lineTo(128, 0); ctx.lineTo(132, 512);
  ctx.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 4;
  return texture;
}

function makeUndergrowth(seed: number, quality: 'high' | 'low', landmarkX: number, landmarkZ: number,
  wind: THREE.IUniform<number>, leaves: THREE.Texture): THREE.Mesh {
  const rand = random(seed * 781);
  const detail = random(seed * 1247);
  const vertices: number[] = [], colors: number[] = [], uvs: number[] = [], indices: number[] = [];
  const flexibility: number[] = [];
  const stem = (x: number, y: number, z: number, tx: number, ty: number, tz: number, radius: number) => {
    const start = vertices.length / 3;
    for (let i = 0; i < 8; i++) {
      const a = i * TAU / 8;
      const tone = .55 + detail() * .45;
      for (const t of [0, 1]) {
        const r = radius * (1 - t * .65);
        vertices.push(x + (tx - x) * t + Math.cos(a) * r, y + (ty - y) * t, z + (tz - z) * t + Math.sin(a) * r);
        colors.push(.105 * tone, .076 * tone, .038 * tone);
        uvs.push(.1 + i * .035, t);
        flexibility.push(0);
      }
      const v = start + i * 2, next = start + (i + 1) % 8 * 2;
      indices.push(v, v + 1, next, next, v + 1, next + 1);
    }
  };
  const leaf = (cx: number, cy: number, cz: number, angle: number, length: number, width: number,
    lift: number, shade: number) => {
    const dx = Math.cos(angle), dz = Math.sin(angle), sx = -dz, sz = dx;
    const olive = rand();
    const segments = quality === 'high' ? 10 : 6;
    const twist = detail() - .5, curl = detail() * .58;
    const start = vertices.length / 3;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const arc = lift * t * (2.45 - (1.82 + curl) * t);
      const bend = twist * length * t * t * .45;
      for (let side = -1; side <= 1; side++) {
        const across = width * side * Math.sin(t * PI) ** .76 * (.91 + detail() * .16);
        const y = cy + arc - Math.abs(across) * .32 + twist * across * t * 1.8;
        vertices.push(cx + dx * length * t + sx * (across + bend), y, cz + dz * length * t + sz * (across + bend));
        uvs.push(.5 + side * .5, t);
        flexibility.push(t * t * length);
        const light = shade * (.36 + t * .69) * (side === 0 ? 1.12 : .93);
        colors.push((.04 + .094 * olive) * light, (.13 + .12 * olive) * light, (.036 - .022 * olive) * light);
      }
      if (i === segments) break;
      for (let j = 0; j < 2; j++) {
        const v = start + i * 3 + j;
        if (i > 0) indices.push(v, v + 1, v + 3);
        if (i < segments - 1) indices.push(v + 3, v + 1, v + 4);
      }
    }
  };
  const count = quality === 'high' ? 220 : 110;
  for (let i = 0; i < count; i++) {
    const a = rand() * TAU, r = 3.5 + Math.sqrt(rand()) * 12.2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.abs(x) < 3.6 || Math.hypot(x - landmarkX, z - landmarkZ) < 3.6 ||
        onVaultTrail(seed, x - landmarkX, z - landmarkZ)) continue;
    const base = terrainHeight(x, z, seed);
    const tall = r < 13 && rand() < .24;
    const h = tall ? .6 + rand() * 1.1 : .06;
    const lean = (detail() - .5) * h * .45;
    const leafCount = tall ? 12 : 9;
    for (let j = 0; j < leafCount; j++) {
      const direction = j / leafCount * TAU + rand() * .35;
      const size = (tall ? 1.05 : .55) * (.7 + rand() * .7);
      const t = .12 + rand() * .88;
      leaf(x + lean * t, base - .06 + h * t, z, direction, size, size * (.095 + rand() * .1),
        size * (.52 + rand() * .95), .72 + rand() * .65);
    }
    if (tall) stem(x,base-.1,z, x+lean,base+h,z,.045);
  }
  const treeCount = quality === 'high' ? 8 : 5;
  for (let i = 0; i < treeCount; i++) {
    const side = i % 2 ? 1 : -1;
    const x = side * (6 + rand() * 6), z = -4 - rand() * 8;
    if (Math.hypot(x - landmarkX, z - landmarkZ) < 4.5) continue;
    const y = terrainHeight(x, z, seed), h = 3.3 + rand() * 1.6;
    const lean = (rand() - .5) * .8;
    stem(x,y-.15,z, x+lean,y+h,z,.2);
    for (let j = 0; j < 10; j++) {
      const a = j * 2.4, r = Math.sqrt(rand()) * 1.5;
      const lx = x + lean + Math.cos(a) * r;
      const lz = z + Math.sin(a) * r;
      const ly = y + h - .65 + rand() * 1.5 - r * .18;
      stem(x+lean*.6,y+h*.6,z, lx,ly,lz,.074);
      for (let k = 0; k < 9; k++) {
        const size = .55 + rand() * .75;
        leaf(lx, ly, lz, a + k * 2.4, size, size * (.19 + rand() * .08),
          .18 + rand() * .6, .65 + rand() * .7);
      }
    }
  }
  // Scatter coastal grass in clumps, leaving the middle of the path walkable.
  const clumps = quality === 'high' ? 570 : 240;
  for (let i = 0; i < clumps; i++) {
    const angle = rand() * TAU, r = Math.sqrt(rand()) * 14.6;
    const x = Math.cos(angle) * r, z = Math.sin(angle) * r;
    if (Math.abs(x + 1.15 * Math.sin(z * .48 + seed)) < 1.6 || Math.hypot(x - landmarkX, z - landmarkZ) < 1.2 ||
        onVaultTrail(seed, x - landmarkX, z - landmarkZ)) continue;
    const height = .14 + rand() * .26;
    const straw = rand();
    for (let j = 0; j < 12; j++) {
      const a = j * 2.4, dx = Math.cos(a), dz = Math.sin(a);
      const px = x + rand() * .32 * dx, pz = z + rand() * .32 * dz;
      const y = terrainHeight(px, pz, seed) - .045;
      const h = height * (.5 + rand() * .65);
      const v = vertices.length / 3;
      const w = .009 + detail() * .009, reach = h * (.38 + detail() * .84);
      const mx = px + reach * dx * .31, mz = pz + reach * dz * .31;
      vertices.push(px-dz*w,y,pz+dx*w, px+dz*w,y,pz-dx*w,
        mx-dz*w*.64,y+h*.72,mz+dx*w*.64, mx+dz*w*.64,y+h*.72,mz-dx*w*.64,
        px+reach*dx,y+h,pz+reach*dz);
      indices.push(v,v+1,v+2, v+2,v+1,v+3, v+2,v+3,v+4);
      uvs.push(.4,0, .6,0, .4,.7, .6,.7, .5,1);
      flexibility.push(0, 0, h * .45, h * .45, h * 1.5);
      colors.push(.04,.055,.009, .05,.07,.01, .12,.18,.03, .14,.2,.035, .19+.19*straw,.3+.09*straw,.05+.04*straw);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.setAttribute('flexibility', new THREE.Float32BufferAttribute(flexibility, 1));
  const material = foliageMaterial(wind);
  material.map = leaves;
  const growth = new THREE.Mesh(geometry, material);
  growth.castShadow = growth.receiveShadow = true;
  return growth;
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
      const crags = .055 * Math.sin(x * .37 + depth * 19) + .033 * Math.cos(x * .79 - depth * 8);
      const y = -8 + Math.sin(depth * PI) * (3 + peak * (1 - .98 * gap)) *
        Math.max(.25, erosion + ravines * .14 + crags);
      vertices.push(x, y, depth * 150);
      uvs.push(x / 32, depth * 3 + y / 35);
      const high = THREE.MathUtils.smoothstep(y, 15, 55);
      const bands = .5 + .5 * Math.sin(y * .24 + x * .014);
      const c = baseColor.clone().lerp(vegetation, .86 - high * .36)
        .lerp(stone, high * (.22 + bands * .36))
        .multiplyScalar(.52 + ravines * .58 + .15 * depth);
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
  // Bake skylight and aerial perspective into the distant, static ridges.
  const normals = geometry.getAttribute('normal');
  const tint = geometry.getAttribute('color');
  const haze = new THREE.Color('#a6bfca');
  const face = new THREE.Color();
  for (let i = 0; i < normals.count; i++) {
    const light = Math.max(0, normals.getY(i) * .55 - normals.getX(i) * .8);
    face.fromBufferAttribute(tint, i).multiplyScalar(.42 + light * 1.45)
      .lerp(haze, .59 - layer * .19 + .12 * (1 - (i / tint.count)));
    tint.setXYZ(i, face.r, face.g, face.b);
  }
  const material = new THREE.MeshBasicMaterial({ map: rock, vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
      'diffuseColor.rgb *= mix(vec3(1.), texture2D(map, vMapUv).rgb, .32);');
  };
  return new THREE.Mesh(geometry, material);
}

function sail(width: number, height: number, canvas: THREE.Texture, canvasNormal: THREE.Texture,
  sails: AnimatedSail[], tier: THREE.Uniform<number>, jib = false): THREE.Group {
  const group = new THREE.Group();
  const rows = 36, cols = 40;
  const vertices: number[] = [], uv: number[] = [], indices: number[] = [];
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= cols; x++) {
      const u = x / cols, v = y / rows;
      const w = width * (1 - v * (jib ? .995 : .52));
      const rise = jib ? .68 * (1 - u) * (1 - v) : u * v * .92;
      const fold = .042 * Math.sin(u * 38 + v * 3) + .029 * Math.sin(v * 41 + u * 7);
      const billow = Math.sin(u * PI) * Math.sin(v * PI) * (.52 + fold);
      vertices.push(u * w, v * height + rise, billow);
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
    map: canvas, normalMap: canvasNormal, normalScale: new THREE.Vector2(.56, .56),
    color: '#fff2d7', roughness: .85, side: THREE.DoubleSide,
  });
  fabric.onBeforeCompile = shader => {
    shader.uniforms.uBoatTier = tier;
    shader.uniforms.uMainSail = { value: !jib };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vSailUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSailUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vSailUv;
        uniform float uBoatTier;
        uniform bool uMainSail;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 edge = min(vSailUv, 1. - vSailUv);
        if (uBoatTier >= 3.) {
          vec3 gold = vec3(1.,.57,.075);
          vec3 teal = vec3(.012,.16,.18);
          float border = min(edge.x, edge.y * 2.);
          float aa = max(.002, fwidth(border));
          if (uBoatTier >= 5.) diffuseColor.rgb *= vec3(.034,.12,.46);
          float braid = 1. - smoothstep(.009,.009+aa, min(abs(border-.032),abs(border-.078)));
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(teal,gold,braid), 1.-smoothstep(.09,.09+aa,border));
          if (uMainSail && uBoatTier >= 4.) {
            // Draw in cloth coordinates so the compass billows with the sail.
            vec2 p = (vSailUv - vec2(.5,.48)) * vec2(1.,2.15);
            float r = length(p);
            float blur = max(.003, fwidth(r));
            vec2 a = abs(p);
            vec2 b = abs(vec2(p.x+p.y,p.x-p.y)) * .7071;
            float rays = min(max(a.x,a.y)+3.8*min(a.x,a.y)-.38,
                             max(b.x,b.y)+3.*min(b.x,b.y)-.285);
            float ring = abs(r-.245)-.017;
            float ink = min(rays,ring);
            vec3 crest = mix(teal,gold,1.-smoothstep(-blur,blur,ink));
            crest = mix(crest,teal,1.-smoothstep(.058,.058+blur,r));
            crest = mix(crest,vec3(1.,.86,.39),1.-smoothstep(.031,.031+blur,r));
            diffuseColor.rgb = mix(diffuseColor.rgb,crest,1.-smoothstep(.015,.015+blur,ink));
          }
        }
        float panel = vSailUv.y * 8.;
        float seam = 1. - smoothstep(.01, .018 + fwidth(panel), abs(fract(panel+.5)-.5));
        float hem = 1. - smoothstep(.012, .019, min(edge.x,edge.y));
        float corner = 1. - smoothstep(.085,.09, length(edge));
        diffuseColor.rgb *= 1. - .25 * seam - .3 * max(hem,corner);
        diffuseColor.rgb *= mix(vec3(.69,.51,.33),vec3(1.),smoothstep(0.,.21,vSailUv.y));`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec3 sunlight = mat3(viewMatrix)*normalize(vec3(-100.,40.,-150.));
        totalEmissiveRadiance += diffuseColor.rgb * vec3(.94,.67,.38) * max(-dot(normal,sunlight),0.);`);
  };
  const mesh = new THREE.Mesh(geometry, fabric);
  mesh.castShadow = mesh.receiveShadow = true;
  group.add(mesh);
  sails.push({ geometry, base, group, jib });
  for (const edge of [0, 1]) {
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= rows; i++) {
      points.push(new THREE.Vector3().fromArray(base, (i * (cols + 1) + edge * cols) * 3));
    }
    group.add(line(points, '#a97645', .022));
  }
  return group;
}

function makeBoat(woodTexture: THREE.Texture, woodNormal: THREE.Texture, canvasTexture: THREE.Texture,
  canvasNormal: THREE.Texture, sails: AnimatedSail[]) {
  const boat = new THREE.Group();
  const tier = new THREE.Uniform(0);
  const gold = new THREE.MeshStandardMaterial({
    color: '#ffca4b', emissive: '#995100', metalness: .68, roughness: .22,
  });
  const rails: THREE.Mesh[] = [];
  const wood = new THREE.MeshStandardMaterial({ map: woodTexture, normalMap: woodNormal,
    normalScale: new THREE.Vector2(.4, .4), color: '#ecd2ae', roughness: 0.82 });
  const darkWood = new THREE.MeshStandardMaterial({ map: woodTexture, normalMap: woodNormal,
    normalScale: new THREE.Vector2(.35, .35), color: '#bb9c7d', roughness: 0.9 });
  const trim = wood.clone();
  trim.color.set('#ffe1ac');
  trim.roughness = .52;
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
  const hullFinish = wood.clone();
  hullFinish.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      float rail = abs(vMapUv.x/3.-.5)*2.;
      float wear = smoothstep(.04,.39,diffuseColor.r);
      float paint = smoothstep(.79,.8,rail)*(1.-smoothstep(.94,.95,rail));
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.013,.12,.14),paint*(1.-wear*.62));
      diffuseColor.rgb *= .53 + .47*smoothstep(.5,.72,rail);
    `).replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      roughnessFactor = mix(.25,.69,smoothstep(.5,.72,rail));`);
  };
  const hull = new THREE.Mesh(hullGeo, hullFinish);
  hull.castShadow = hull.receiveShadow = true;
  boat.add(hull);
  for (const z of [-4.7, 4.3]) {
    const post = cylinderBetween(new THREE.Vector3(0, -.43, z), new THREE.Vector3(0, .86, z), .05, trim, .076);
    boat.add(post);
  }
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
    rails.push(line(rail, '#d2a06b', 0.075));
  }
  // Longitudinal planks clip to the curved gunwale.
  for (let i = 0; i < 16; i++) {
    const left = -1.68 + i * .21, right = left + .21;
    const positions: number[] = [], uv: number[] = [], indices: number[] = [];
    for (let j = 0; j <= 48; j++) {
      const z = -4.7 + j / 48 * 9;
      const w = halfWidth(z) * .96;
      positions.push(THREE.MathUtils.clamp(left, -w, w), .73, z, THREE.MathUtils.clamp(right, -w, w), .73, z);
      const v = j / 19 + (i * .37) % 1;
      uv.push(i / 8, v, (i + 1) / 8, v);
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
  const ropeColor = '#c9b58e';
  const mainsail = sail(3.25, 5.1, canvasTexture, canvasNormal, sails, tier);
  mainsail.position.set(0, 2.18, .1);
  const boomEnd = new THREE.Vector3(3.42, -.08, 0);
  const gaffEnd = new THREE.Vector3(1.72, 6.16, 0);
  mainsail.add(cylinderBetween(new THREE.Vector3(0, -.08, 0), boomEnd, .078, darkWood, .055),
    cylinderBetween(new THREE.Vector3(0, 5.14, 0), gaffEnd, .058, darkWood, .037),
    line([boomEnd, gaffEnd, new THREE.Vector3(0, 6.42, 0)], ropeColor, .016),
    line([boomEnd, new THREE.Vector3(1.4, -.9, 0), new THREE.Vector3(0, -1.39, 0)], ropeColor, .022));
  boat.add(mainsail);
  const jib = sail(4.1, 6.65, canvasTexture, canvasNormal, sails, tier, true);
  jib.position.set(0, 1.38, -.21);
  jib.rotation.y = PI / 2;
  boat.add(jib);
  boat.add(line([new THREE.Vector3(0,8.55,.1), new THREE.Vector3(0,1,-4.55)], ropeColor, .021));
  for (const side of [-1, 1]) {
    const foot = new THREE.Vector3(side * halfWidth(1.05) * .94, .8, 1.05);
    const block = new THREE.Vector3(side * 1.4, 1.34, 1);
    boat.add(line([new THREE.Vector3(0, 8.35, .1), block, foot], ropeColor, .019),
      cylinderBetween(foot, block, .035, brass));
  }
  for (let i = 0; i < 3; i++) {
    const tie = new THREE.Mesh(new THREE.TorusGeometry(.15, .022, 6, 20), brass);
    tie.position.set(0, 1.96 + i * .1, .1);
    tie.rotation.x = PI / 2;
    boat.add(tie);
  }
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
    rails.push(line(upperRail, '#c18e5a', .035));
  }
  boat.add(...rails);
  const woodRails = rails.map(rail => rail.material);
  const lanterns = new THREE.Group();
  const amber = new THREE.MeshBasicMaterial({ color: '#fff0a3', toneMapped: false });
  for (const side of [-1, 1]) {
    const lamp = new THREE.Group();
    lamp.position.set(side * halfWidth(3) * .94, 1.12, 3);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(.055, .08, .4, 8), gold);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(.19, .13, .1, 8), gold);
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(.17, .14, .34, 8), amber);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(.24, .19, 8), gold);
    base.position.y = .2;
    glass.position.y = .42;
    cap.position.y = .685;
    lamp.add(post, base, glass, cap);
    lanterns.add(lamp);
  }
  lanterns.visible = false;
  boat.add(lanterns);
  const coil: THREE.Vector3[] = [];
  for (let i = 0; i <= 96; i++) {
    const a = i * TAU / 24, r = .09 + .002 * i;
    coil.push(new THREE.Vector3(.68 + Math.cos(a) * r, .76, 2.78 + Math.sin(a) * r));
  }
  coil.push(new THREE.Vector3(.98,.78,2.45), new THREE.Vector3(1.05,.85,2.15));
  boat.add(line(coil, ropeColor, .022));
  const compass = new THREE.Mesh(new THREE.CylinderGeometry(.13, .13, .055, 16), brass);
  compass.position.set(-.6, 1.29, 1.65); boat.add(compass);
  function setBoatTier(value: number): void {
    if (tier.value === value) return;
    tier.value = value;
    rails.forEach((rail, i) => { rail.material = value >= 1 ? gold : woodRails[i]; });
    lanterns.visible = value >= 2;
  }
  return { boat, setBoatTier };
}

function makeChest(woodTexture: THREE.Texture): THREE.Group {
  const chest = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ map: woodTexture, color: '#d89460', roughness: .8 });
  const gold = new THREE.MeshStandardMaterial({ color: '#edb74d', metalness: .55, roughness: .32 });
  const lining = new THREE.MeshStandardMaterial({ color: '#481728', roughness: .95 });
  function plank(parent: THREE.Group, material: THREE.Material, width: number, height: number, depth: number,
    x: number, y: number, z: number) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    parent.add(mesh);
  }
  plank(chest, wood, 1.5, .68, .9, 0, .3, 0);
  plank(chest, gold, 1.54, .055, .94, 0, .61, 0);
  plank(chest, gold, 1.54, .07, .94, 0, .06, 0);
  plank(chest, lining, 1.41, .03, .81, 0, .635, 0);
  // Build the curved shell and straps in the same frame, hinged at the back rim.
  const lid = new THREE.Group();
  lid.position.set(0, .65, -.45);
  lid.rotation.x = -1.88;
  chest.add(lid);
  function arch(inner: number, outer: number, width: number, x: number, material: THREE.Material) {
    const profile = new THREE.Shape();
    profile.absarc(0, 0, outer, 0, PI, false);
    if (inner) profile.absarc(0, 0, inner, PI, 0, true);
    profile.closePath();
    const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(profile, { depth: width, bevelEnabled: false }), material);
    mesh.rotation.y = -PI / 2;
    mesh.position.set(x + width / 2, 0, .45);
    lid.add(mesh);
  }
  arch(.39, .45, 1.5, 0, wood);
  arch(.38, .39, 1.4, 0, lining);
  for (const x of [-.72, .72]) arch(0, .45, .06, x, wood);
  plank(lid, gold, 1.54, .05, .07, 0, 0, .87);
  for (const x of [-0.52, 0.52]) {
    plank(chest, gold, .09, .61, .95, x, .33, 0);
    arch(.448, .47, .09, x, gold);
  }
  plank(chest, gold, .23, .24, .06, 0, .49, .48);
  plank(chest, lining, .04, .1, .01, 0, .49, .515);
  const pile = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 10, 0, TAU, 0, PI / 2), gold);
  pile.scale.set(.69, .2, .39);
  pile.position.y = .65;
  chest.add(pile);
  const coins = new THREE.InstancedMesh(new THREE.CylinderGeometry(.092, .092, .028, 20), gold, 96);
  const coin = new THREE.Object3D();
  const gemGeometry = new THREE.OctahedronGeometry(.115);
  const gemMaterial = new THREE.MeshStandardMaterial({ color: '#34bd9d', emissive: '#063f31', metalness: 0.4, roughness: 0.18 });
  const rand = random(987);
  for (let i = 0; i < coins.count; i++) {
    const x = (rand() - .5) * 1.26, z = (rand() - .5) * .65;
    const mound = Math.sqrt(Math.max(0, 1 - (x / .69) ** 2 - (z / .39) ** 2));
    coin.position.set(x, .66 + .2 * mound + rand() * .025, z);
    coin.rotation.set(rand() - .5, rand() * TAU, rand() - .5);
    coin.updateMatrix();
    coins.setMatrixAt(i, coin.matrix);
  }
  chest.add(coins);
  for (let i = 0; i < 4; i++) {
    const gem = new THREE.Mesh(gemGeometry, gemMaterial);
    gem.position.set((i - 1.5) * .32, i === 1 || i === 2 ? .89 : .8, i % 2 ? .17 : -.07);
    gem.rotation.set(rand() * PI, rand() * PI, rand() * PI);
    chest.add(gem);
  }
  const relic = new THREE.Group();
  relic.name = 'star-compass';
  const bezel = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.055, 8, 32), gold);
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.31, 32),
    new THREE.MeshStandardMaterial({ color: '#e9dcb6', roughness: 0.55 }));
  const rose = new THREE.Shape();
  rose.moveTo(.28, 0);
  for (let i = 1; i < 16; i++) {
    const angle = i * PI / 8;
    const radius = i % 2 ? .075 : i % 4 ? .17 : .28;
    rose.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
  rose.closePath();
  const star = new THREE.Mesh(new THREE.ShapeGeometry(rose), gemMaterial);
  star.position.z = .012;
  relic.add(bezel, face, star);
  relic.position.set(0, 1.23, -.18);
  relic.rotation.x = -0.2;
  relic.visible = false;
  chest.add(relic);
  chest.visible = false;
  return chest;
}

function makeGoldSand() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const glow = ctx.createRadialGradient(128, 128, 0, 128, 128, 122);
  glow.addColorStop(0, 'rgba(255,204,83,.85)');
  glow.addColorStop(.5, 'rgba(255,176,46,.5)');
  glow.addColorStop(1, 'rgba(249,173,42,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 256, 256);
  const rand = random(536);
  for (let i = 0; i < 420; i++) {
    const a = rand() * TAU, r = rand() * 106;
    ctx.fillStyle = i % 3 ? '#fff3b4' : '#c87619';
    const size = 1 + rand() * 3;
    ctx.fillRect(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sand = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.65, 12, 10).rotateX(-PI / 2),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }));
  const star = new THREE.Shape();
  for (let i = 0; i < 8; i++) {
    const a = i * PI / 4, r = i % 2 ? .16 : 1;
    if (i === 0) star.moveTo(1, 0);
    else star.lineTo(r * Math.cos(a), r * Math.sin(a));
  }
  const glint = new THREE.ShapeGeometry(star);
  const light = new THREE.MeshBasicMaterial({ color: '#fff9c2', toneMapped: false });
  for (const [x, z] of [[-.35, .08], [.1, -.23], [.38, .16]]) {
    const sparkle = new THREE.Mesh(glint, light);
    sparkle.position.set(x, 0, z);
    sand.add(sparkle);
  }
  sand.visible = false;
  return sand;
}

export class TreasureWorld {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(48, 1, 0.1, 1800);
  readonly boat: THREE.Group;
  readonly setBoatTier: (tier: number) => void;
  readonly chest: THREE.Group;
  private readonly fronds: AnimatedFrond[] = [];
  private readonly sails: AnimatedSail[] = [];
  private boomAngle = 0;
  private readonly waterMaterial: THREE.ShaderMaterial;
  private readonly wake: THREE.InstancedMesh;
  private readonly wakeTrail: { x: number; z: number; heading: number; time: number }[] = [];
  private lastWake = -Infinity;
  private readonly nearWater: THREE.Mesh;
  private readonly sparkles: THREE.Points;
  private readonly chestGlint: THREE.Mesh;
  private readonly goldSand = makeGoldSand();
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
      vertexColors: true, map: rockTexture, normalMap: rockNormal,
      normalScale: new THREE.Vector2(.58, .58), roughness: .91,
      emissive: '#615945', emissiveIntensity: .18,
    });
    this.scene.fog = new THREE.FogExp2('#bdd1d6', .00088);
    this.camera.position.set(0, 7, 42);
    this.camera.lookAt(0, 2, 0);
    this.scene.add(new THREE.HemisphereLight('#d8ecff', '#bca67c', 1.15));
    const sun = this.sun = new THREE.DirectionalLight('#ffdbab', 3.15);
    sun.position.set(-100, 40, -150);
    sun.castShadow = quality === 'high';
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -45; sun.shadow.camera.right = 45;
    sun.shadow.camera.top = 45; sun.shadow.camera.bottom = -45;
    sun.shadow.camera.near = 1; sun.shadow.camera.far = 350;
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = .025;
    this.scene.add(sun, sun.target);

    const skyUniforms = {
      uEnvironment: { value: null as THREE.Texture | null }, uEnvReady: { value: 0 },
      uWaterNormal: { value: waterNormalTexture() },
    };
    const sky = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.ShaderMaterial({
      uniforms: skyUniforms, side: THREE.BackSide, depthWrite: false,
      vertexShader: `varying vec3 vDir;
        void main(){
          vDir=position;
          gl_Position=(projectionMatrix*vec4(mat3(viewMatrix)*position,1.)).xyww;
        }`,
      fragmentShader: `
        ${skyGlsl}
        varying vec3 vDir;
        void main(){
          gl_FragColor=vec4(skyLight(normalize(vDir)),1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    sky.frustumCulled = false;
    sky.renderOrder = 1;
    this.scene.add(sky);

    const centers = Array.from({ length: 8 }, (_, i) =>
      new THREE.Vector2(islands[i]?.x ?? 100000, islands[i]?.z ?? 100000));
    this.waterMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uCenters: { value: centers }, uDetail: { value: quality === 'high' ? 1 : 0 },
        uNearCenter: { value: new THREE.Vector2() }, uNear: { value: 0 },
        ...skyUniforms,
        uBoatAxis: { value: new THREE.Vector2() }, uSpeed: { value: 0 },
        uReflection: { value: null },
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
          float fade=1.-smoothstep(55.,85.,border);
          vec3 surface=waveSurface(pos);
          world.y+=surface.x*fade;
          vNormalW=normalize(vec3(-surface.y*fade,1.,-surface.z*fade));
          vReflection=uReflectionMatrix*vec4(world.x,-world.z,0.,1.);
          vWorld=world.xyz; gl_Position=projectionMatrix*viewMatrix*world;
        }`,
      fragmentShader: `
        ${skyGlsl}
        uniform float uTime; uniform vec2 uCenters[8]; uniform float uDetail;
        uniform vec2 uBoatAxis; uniform float uSpeed;
        uniform vec2 uNearCenter; uniform float uNear;
        uniform sampler2D uReflection; uniform sampler2D uSand; uniform float uReflectionReady;
        varying vec3 vWorld; varying vec3 vNormalW; varying vec4 vReflection;
        float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
        float noise(vec2 p){vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);}
        vec2 rotate2(vec2 p, float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c)*p;}
        float shoreEdge(float angle,float seed){
          float ca=(angle-1.5707963)/.42, a=(angle-.72)/.28, b=(angle-2.38)/.28;
          // The beach meets sea level at roughly t=.1 on the terrain ramp.
          return 17.7+1.6*sin(angle*3.+seed)+.8*sin(angle*7.-seed)-.8*exp(-ca*ca)+1.2*(exp(-a*a)+exp(-b*b));
        }
        void main(){
          vec2 p=vWorld.xz; float dist=10000.; vec2 nearest=vec2(0.); float seed=1.;
          if(uNear<.5 && max(abs(p.x-uNearCenter.x),abs(p.y-uNearCenter.y))<89.9) discard;
          for(int i=0;i<8;i++){
            float d=length(p-uCenters[i]);
            if(d<dist){dist=d; nearest=uCenters[i]; seed=float(i)*3.+1.;}
          }
          vec2 local=p-nearest;
          float offshore=dist<42. ? dist-shoreEdge(atan(local.y,local.x),seed) : 24.;
          float shallow=1.-smoothstep(1.,21.,offshore);
          float distanceToEye=length(cameraPosition-vWorld);
          float detail=1.-smoothstep(25.,260.,distanceToEye);
          vec2 flow=vec2(uTime*.016,uTime*.009);
          vec2 a=texture2D(uWaterNormal,rotate2(p*.038,.35)+flow).rg*2.-1.;
          vec2 b=texture2D(uWaterNormal,rotate2(p*.081,-.72)+vec2(.31,.17)-flow*.75).rg*2.-1.;
          vec2 c=texture2D(uWaterNormal,rotate2(p*.22,.92)+vec2(.63,.24)+flow*1.3).rg*2.-1.;
          vec2 micro=vec2(0.);
          if(uDetail>.5) micro=texture2D(uWaterNormal,rotate2(p*.55,-.24)+flow*1.9).rg*2.-1.;
          vec2 slopes=(a*.31+b*.24+c*.16*detail+micro*.11*detail)*mix(.48,1.,detail);
          vec3 n=normalize(vNormalW+vec3(slopes.x,0.,slopes.y));
          vec3 viewDir=normalize(cameraPosition-vWorld);
          float fres=.021+.979*pow(1.-clamp(dot(viewDir,n),0.,1.),5.);
          vec3 col=mix(vec3(.003,.055,.099),vec3(.012,.34,.29),shallow);
          if(offshore<21.){
            float depth=max(.08,.26+offshore*(.32+.12*a.y)+vWorld.y);
            vec3 ray=refract(-viewDir,n,.75);
            float path=depth/max(.3,-ray.y);
            vec2 floorPos=p+ray.xz*path;
            vec3 sand=texture2D(uSand,floorPos/3.4).rgb;
            float caustic=1.-smoothstep(.003,.036,abs(a.x+b.y+c.x));
            vec3 transmission=exp(-path*vec3(1.15,.48,.39));
            col=mix(col,sand*vec3(.89,.94,.74)*(.7+.48*caustic),transmission*shallow);
          }
          vec3 reflected=reflect(-viewDir,n);
          reflected.y=abs(reflected.y);
          vec3 reflection=mix(min(skyLight(reflected),vec3(1.6)),vec3(.39,.58,.71),.28);
          if(uReflectionReady>.5 && vReflection.w>0.) {
            vec2 uv=vReflection.xy/vReflection.w+(slopes+.35*vNormalW.xz)*.085;
            float edge=min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y));
            float inside=smoothstep(.0,.08,edge);
            vec3 mirrored=texture2D(uReflection,clamp(uv,vec2(.002),vec2(.998))).rgb;
            reflection=mix(reflection,min(mirrored,vec3(2.)),inside*.88*detail);
          }
          col=mix(col,reflection,.025+.73*fres);
          float facing=max(dot(reflect(-sunDir,n),viewDir),0.);
          float glint=pow(facing,mix(160.,720.,detail));
          float softGlint=pow(facing,47.)*.075;
          float fragments=.35+.65*smoothstep(.3,.72,noise(rotate2(p*vec2(1.7,.7),.4)+flow*9.));
          col+=vec3(1.,.77,.5)*(glint*fragments*3.8+softGlint);
          vec2 crestFlow=vec2(.54,.91)*uTime*1.9;
          float froth=noise(rotate2((p-crestFlow)*vec2(1.2,3.4),.35))*.45+
            noise(rotate2((p-crestFlow)*vec2(5.,12.),-.2))*.35+.2*fragments;
          float crest=smoothstep(.44,.84,vWorld.y-.05)*smoothstep(.1,.26,length(n.xz));
          col+=vec3(.006,.086,.075)*smoothstep(.1,.8,vWorld.y)*detail;
          col=mix(col,vec3(.62,.8,.76),smoothstep(.54,.8,froth)*crest*.58);
          vec2 relative=p-uNearCenter;
          float bow=dot(relative,uBoatAxis);
          float beam=abs(dot(relative,vec2(-uBoatAxis.y,uBoatAxis.x)));
          float hull=length(vec2(beam/1.55,(bow-.15)/4.45));
          col*=.53+.47*smoothstep(.76,1.48,hull);
          float spray=(1.-smoothstep(.02,.24,abs(hull-1.)))*smoothstep(-3.,2.,bow);
          col=mix(col,vec3(.68,.83,.79),spray*uSpeed*smoothstep(.29,.69,froth));
          if(offshore<6.){
            float breakup=noise(p*.68+flow*3.)+.25*froth;
            float phase=offshore*1.85+uTime*1.65+breakup*1.8;
            float roller=smoothstep(.64,1.,sin(phase))*(1.-smoothstep(1.,6.,offshore));
            float swash=offshore+.85*vWorld.y+.32*sin(phase)-.4*breakup;
            float lace=1.-smoothstep(.06,.62,abs(swash));
            float bubbles=smoothstep(.37,.77,froth*.65+breakup*.35);
            col+=vec3(.01,.09,.07)*roller;
            col=mix(col,vec3(.83,.94,.88),clamp(lace*(.3+.65*bubbles)+roller*bubbles*.76,0.,1.));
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
      textureWidth: quality === 'high' ? 640 : 128,
      textureHeight: quality === 'high' ? 512 : 72,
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
    const nearMaterial = new THREE.ShaderMaterial({
      vertexShader: this.waterMaterial.vertexShader,
      fragmentShader: this.waterMaterial.fragmentShader,
      uniforms: { ...this.waterMaterial.uniforms, uNear: { value: 1 } },
    });
    nearMaterial.polygonOffset = true;
    nearMaterial.polygonOffsetFactor = -1;
    nearMaterial.polygonOffsetUnits = -1;
    const nearWater = this.nearWater = new THREE.Mesh(
      new THREE.PlaneGeometry(180, 180, quality === 'high' ? 144 : 96, quality === 'high' ? 144 : 96), nearMaterial);
    nearWater.rotation.x = -PI / 2;
    nearWater.position.y = .05;
    nearWater.frustumCulled = false;
    this.scene.add(nearWater);
    new HDRLoader().load(new URL('./assets/sunset.hdr', import.meta.url).href, hdr => {
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      hdr.wrapS = THREE.RepeatWrapping;
      this.scene.environment = hdr;
      this.scene.environmentIntensity = .36;
      this.scene.environmentRotation.y = skyRotation;
      skyUniforms.uEnvironment.value = hdr;
      skyUniforms.uEnvReady.value = 1;
    }, undefined, error => loadError('sunset.hdr', error));

    const foliageRand = random(442);
    const leaves = leafTexture();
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
      const wind = this.waterMaterial.uniforms.uTime;
      const undergrowth = makeUndergrowth(seed, quality, island.landmarkX - island.x, island.landmarkZ - island.z, wind, leaves);
      undergrowth.position.set(island.x, 0, island.z);
      this.scene.add(undergrowth);
      if (quality === 'high') {
        const lowGrowth = makeUndergrowth(seed, 'low', island.landmarkX - island.x, island.landmarkZ - island.z, wind, leaves);
        lowGrowth.position.copy(undergrowth.position);
        lowGrowth.visible = false;
        this.scene.add(lowGrowth);
        detailPairs.push({ high: undergrowth, low: lowGrowth });
      }
      const addPalm = (x: number, z: number, height: number, n: number, extra = false, twin = 0) => {
        const palm = makePalm(height, n, this.fronds, bark, barkNormal, twin);
        palm.position.set(x, terrainHeight(x - island.x, z - island.z, seed), z);
        this.scene.add(palm);
        if (extra) highOnly.push(palm);
      };
      const rubble: THREE.BufferGeometry[] = [];
      const scatter = (x: number, z: number, radius: number, count: number) => {
        const rand = random(713 * seed + rubble.length);
        for (let j = 0; j < count; j++) {
          const angle = rand() * TAU, spread = radius * (.8 + rand() * .8);
          const px = x + Math.cos(angle) * spread, pz = z + Math.sin(angle) * spread;
          const height = terrainHeight(px - island.x, pz - island.z, seed);
          if (height < .06 || Math.hypot(px - island.landmarkX, pz - island.landmarkZ) < 1.25 ||
              onVaultTrail(seed, px - island.landmarkX, pz - island.landmarkZ)) continue;
          const stone = makeRock(.08 + rand() ** 2 * .31, 1700 + rubble.length, rockMaterial);
          stone.scale.y *= .65;
          stone.position.set(px, height, pz);
          stone.rotation.y = angle;
          stone.updateMatrix();
          rubble.push(stone.geometry.applyMatrix4(stone.matrix));
        }
      };
      if (index === 0) {
        addPalm(island.landmarkX - .78, island.landmarkZ + .9, 8.2, 800, false, -1);
        addPalm(island.landmarkX + .78, island.landmarkZ - .9, 7.4, 801, false, 1);
      } else if (index === 1) {
        const landmark = new THREE.Group();
        for (const side of [-1, 1]) {
          const rock = makeRock(1, 300 + side, rockMaterial);
          rock.scale.set(1.05, 2.3 + side * .25, 1.35);
          rock.position.set(0, 1.45, side * 1.95);
          rock.rotation.x = side * .18;
          landmark.add(rock);
          scatter(island.landmarkX, island.landmarkZ + side * 1.95, 1.2, 16);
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
        if (Math.hypot(x - island.landmarkX, z - island.landmarkZ) < 4.5) continue;
        addPalm(x, z, 5.3 + foliageRand() * 3, 1000 + index * 100 + i, quality === 'high' && i >= 7);
      }
      for (let i = 0; i < 8; i++) {
        const angle = foliageRand() * TAU;
        const radius = 12 + foliageRand() * 6;
        const rock = makeRock(0.4 + foliageRand() * 1.1, index * 100 + i + 71, rockMaterial);
        const x = Math.cos(angle) * radius, z = Math.sin(angle) * radius;
        rock.position.set(island.x + x, terrainHeight(x, z, seed) + 0.18, island.z + z);
        this.scene.add(rock);
        scatter(rock.position.x, rock.position.z, rock.scale.z, 6);
      }
      for (let i = 0; i < 7; i++) {
        const angle = PI + i / 6 * PI;
        const x = Math.cos(angle) * (12 + foliageRand() * 3);
        const z = Math.sin(angle) * (12 + foliageRand() * 3);
        if (Math.hypot(island.x + x - island.landmarkX, island.z + z - island.landmarkZ) < 4) continue;
        const rock = makeRock(1.7 + foliageRand() * 1.3, 900 + index * 20 + i, rockMaterial);
        rock.position.set(island.x + x, terrainHeight(x, z, seed) + .25, island.z + z);
        this.scene.add(rock);
        scatter(rock.position.x, rock.position.z, rock.scale.z, 9);
      }
      if (rubble.length) {
        const stones = mergeGeometries(rubble);
        if (!stones) throw new Error('Unable to merge coastal stones');
        const scree = new THREE.Mesh(stones, rockMaterial);
        scree.receiveShadow = true;
        this.scene.add(scree);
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
        const count = quality === 'high' ? 72 : 24;
        for (let i = 0; i < count; i++) {
          const angle = rand() * TAU, radius = 4 + Math.sqrt(rand()) * 10;
          const x = Math.cos(angle) * radius, z = Math.sin(angle) * radius;
          if (Math.abs(x) < 2.7 || onVaultTrail(seed, island.x + x - island.landmarkX, island.z + z - island.landmarkZ) ||
              Math.hypot(island.x + x - island.landmarkX, island.z + z - island.landmarkZ) < 2.7) continue;
          const scale = 1.7 + rand() * 1.55;
          const transform = new THREE.Object3D();
          transform.position.set(island.x + x, terrainHeight(x, z, seed), island.z + z);
          transform.rotation.y = rand() * TAU;
          transform.scale.setScalar(scale);
          transform.updateMatrix();
          const target = i < 24 ? placements : extraPlacements;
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
    const vessel = makeBoat(wood, woodNormal, canvas, canvasNormal, this.sails);
    this.boat = vessel.boat;
    this.setBoatTier = vessel.setBoatTier;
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
    this.chestGlint.position.set(.46, .93, .17);
    this.chest.add(this.chestGlint);
    this.scene.add(this.chest, this.goldSand);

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

  showGoldSand(target: Point | null): void {
    const sand = this.goldSand;
    sand.visible = !!target;
    if (!target || (sand.position.x === target.x && sand.position.z === target.z)) return;
    sand.position.set(target.x, this.groundHeight(target.x, target.z), target.z);
    // Drape the patch over the slope instead of letting a flat decal clip into it.
    const height = (x: number, z: number) => this.groundHeight(target.x + x, target.z + z) - sand.position.y;
    const vertices = sand.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      vertices.setY(i, height(vertices.getX(i), vertices.getZ(i)) + .035);
    }
    vertices.needsUpdate = true;
    sand.geometry.computeBoundingSphere();
    for (const star of sand.children) star.position.y = height(star.position.x, star.position.z) + .15;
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

  update(timeSeconds: number, reducedMotion: boolean, speed: number, trim: Trim = 'Auto', dt = 0): void {
    const t = reducedMotion ? 0 : timeSeconds;
    if (this.goldSand.visible) this.goldSand.children.forEach((star, i) => {
      star.quaternion.copy(this.camera.quaternion);
      star.scale.setScalar(reducedMotion ? .095 : .025 + .115 * Math.pow(.5 + .5 * Math.sin(t * 4 + i * 2.1), 3));
    });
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
    (this.waterMaterial.uniforms.uBoatAxis.value as THREE.Vector2).set(Math.sin(heading), -Math.cos(heading));
    this.waterMaterial.uniforms.uSpeed.value = reducedMotion ? 0 : Math.min(1, Math.abs(speed) / 7);
    this.sun.position.set(this.boat.position.x - 100, 40, this.boat.position.z - 150);
    this.sun.target.position.set(this.boat.position.x, 0, this.boat.position.z);
    for (const { group, x, z } of this.fernGroups) {
      group.visible = Math.hypot(this.camera.position.x - x, this.camera.position.z - z) < (this.reducedDetail ? 30 : 60);
    }
    this.waterMaterial.uniforms.uTime.value = t;
    const plan = sailPlan(this.boat.position, heading, t, trim);
    const targetAngle = plan.tack * plan.sheet * 1.46;
    this.boomAngle = reducedMotion || !dt ? targetAngle : THREE.MathUtils.damp(this.boomAngle, targetAngle, 4, dt);
    const pressure = reducedMotion ? 1 : plan.drive;
    for (const frond of this.fronds) {
      frond.object.rotation.x = frond.angle + Math.sin(t * .6 + frond.phase) * .035;
      frond.object.rotation.z = reducedMotion ? 0 : -plan.strength * .003 * (1 + .45 * Math.sin(t * 1.3 + frond.phase));
    }
    for (const sailData of this.sails) {
      const { group, jib, base } = sailData;
      if (!jib) group.rotation.y = this.boomAngle - PI / 2;
      const p = sailData.geometry.getAttribute('position') as THREE.BufferAttribute;
      const fullness = (jib ? 1 : -1) * Math.tanh(this.boomAngle * 5) * (.48 + pressure * .68);
      for (let i = 0; i < p.count; i++) {
        const height = base[i * 3 + 1];
        const flutter = Math.sin(t * 2.8 + height * 1.4 + base[i * 3]) * .08;
        p.setZ(i, base[i * 3 + 2] * fullness * (1 + flutter));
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
