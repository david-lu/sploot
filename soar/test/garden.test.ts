import * as THREE from 'three';
import { expect, it } from 'vitest';
import { gardenMap, RoofGarden } from '../src/garden';
import { PLANT_SIZE } from '../src/gardenShade';
import { PART, plantGeometry } from '../src/gardenPlants';
import { leafStrokes, STROKE_ROWS } from '../src/brushstroke';
import { mossDabs } from '../src/moss';
import { TUFT_LIMIT } from '../src/mossTufts';

import { mossAtlas, roofContacts, wallGardens } from '../src/mossProjection';
import { buildingShelter } from '../src/shelter';

const width = 48, height = 160;

it('projects one roof contact down and sideways on just the adjoining wall', () => {
  const garden = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const data = garden.map.image.data!;
  for (let i = 0; i < width * width; i++) data[4 * i] = 0;
  const depths = new Float32Array(4 * width * width);
  const growth = (walls: Uint8Array, x: number, y: number) => walls[4 * (x + width * y)];
  data[4 * (24 * width)] = 255;
  const walls = wallGardens(garden, depths);
  expect(growth(walls, 24, 47)).toBeGreaterThan(220);
  expect(growth(walls, 21, 44)).toBeGreaterThan(0);
  expect(growth(walls, 24, 30)).toBeLessThan(growth(walls, 24, 44));
  expect(walls.some((v, i) => i % 4 === 0 && i >= 4 * width * width && v > 0)).toBe(false);
  // A sill under an opening can start a separate patch below the crown.
  data[4 * (24 * width)] = 0;
  depths[24 + 20 * width] = Infinity;
  const sill = wallGardens(garden, depths);
  expect(growth(sill, 24, 19)).toBeGreaterThan(0);
  expect(growth(sill, 24, 20)).toBe(0);
  expect(growth(sill, 24, 47)).toBe(0);
});

it('keeps the four elevations and precise contact heights separate across models', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(18, 125, 32));
  const a = buildingShelter(mesh).garden, b = buildingShelter(mesh, undefined, 1).garden;
  const stride = 4 * width * width;
  b.top[0] = 143.687;
  const pixels = b.atlas.image.data as Uint8Array;
  b.atlas = mossAtlas(b, pixels.subarray(stride, 5 * stride), pixels.subarray(5 * stride));
  const models = Array.from({ length: 535 }, (_, i) => i === 534 ? b.atlas : a.atlas);
  const contacts = roofContacts(models).image;
  expect(contacts.depth).toBeLessThanOrEqual(256);
  expect(contacts.height).toBe(3 * width);
  for (const roof of [a, b]) {
    const { data, depth } = roof.atlas.image;
    expect(depth).toBe(8);
    const start = roof === a ? 0 : 534 * stride;
    expect(contacts.data!.subarray(start, start + stride)).toEqual(data!.subarray(0, stride));
    const h = (256 * data![1] + data![2]) / 65535;
    expect(Math.abs(h - roof.top[0] / height)).toBeLessThan(1 / 65535);
    for (let i = 1; i <= 4; i++) {
      const wall = data!.subarray(i * stride, (i + 1) * stride);
      expect(wall.some((value, index) => index % 4 === 0 && value > 100)).toBe(true);
      expect(wall[3]).toBe(255);
    }
  }
});

function makeView(shadows?: THREE.Uniform<boolean>, reach?: THREE.Uniform<number>) {
  const view = new RoofGarden(new THREE.MeshLambertMaterial(), shadows, reach);
  const meshes = view.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
  const plants = meshes.filter(m => m.name !== 'root shade' && !m.name.endsWith(' distant')).map(m => m.geometry);
  const distant = meshes.filter(m => m.name.endsWith(' distant')).map(m => m.geometry);
  const shade = meshes.find(m => m.name === 'root shade')!.geometry;
  const layout = () => plants.map(g => g.getAttribute('root').array.slice(0, g.instanceCount * 4));
  return { view, plants, distant, layout, shade };
}

it('keeps every species on one slab, clear of holes, steps and lower floors', () => {
  const top = new Float32Array(width * width).fill(152.75);
  top.fill(0, 0, 5 * width);
  top.fill(65, 5 * width, 10 * width);
  top.fill(148.25, 30 * width);
  const moss = gardenMap(top, width, height);
  const { view, plants } = makeView();
  view.show(moss, new THREE.Matrix4());
  expect(moss.map.image.data!.slice(0, 10 * width * 4).every(x => x === 0)).toBe(true);
  for (const geometry of plants) {
    const roots = geometry.getAttribute('root');
    expect(geometry.instanceCount).toBeGreaterThan(0);
    expect(geometry.instanceCount).toBeLessThanOrEqual(roots.count);
    expect(geometry.getAttribute('bloom').count).toBe(roots.count);
    expect(geometry.getAttribute('uv').count).toBe(geometry.getAttribute('position').count);
    for (let i = 0; i < geometry.instanceCount; i++) {
      const x = roots.getX(i) * width, z = roots.getZ(i) * width;
      const corner = Math.floor(x - 0.5) + width * Math.floor(z - 0.5);
      for (const offset of [0, 1, width, width + 1]) {
        expect(roots.getY(i) * height).toBeCloseTo(top[corner + offset], 4);
      }
    }
  }
});

it('roots the short grass only in moss and reuses it without disturbing the taller plants', () => {
  const top = new Float32Array(width * width).fill(height);
  top.fill(0, 12 * width, 19 * width);
  const moss = gardenMap(top, width, height);
  const { view, layout, shade } = makeView(new THREE.Uniform(true));
  const origin = new THREE.Matrix4().makeScale(20, 50, 20);
  const show = (near: boolean) => view.show(moss, origin, undefined, undefined, false, near);
  show(false);
  expect(view.getObjectByName('moss tufts')).toBeUndefined();
  const flowers = layout(), contacts = shade.instanceCount;
  show(true);
  const mat = view.getObjectByName('moss tufts') as THREE.Mesh<THREE.InstancedBufferGeometry>;
  const g = mat.geometry, roots = g.getAttribute('root') as THREE.InstancedBufferAttribute;
  const first = roots.array.slice(0, g.instanceCount * 4), version = roots.version;
  expect(g.instanceCount).toBeGreaterThan(0);
  expect(g.instanceCount).toBeLessThanOrEqual(TUFT_LIMIT);
  expect(g.getAttribute('position').count).toBeLessThanOrEqual(24);
  for (let i = 0; i < g.instanceCount; i++) {
    const x = roots.getX(i) * width - 0.5, z = roots.getZ(i) * width - 0.5;
    const k = Math.floor(x) + Math.floor(z) * width;
    const sample = (off: number) => moss.map.image.data![4 * (k + off)] / 255;
    const mix = THREE.MathUtils.lerp;
    const cover = mix(mix(sample(0), sample(1), x % 1), mix(sample(width), sample(width + 1), x % 1), z % 1);
    expect(cover).toBeGreaterThan(0.489);
    for (const j of [0, 1, width, width + 1]) expect(top[k + j]).toBe(height);
  }
  show(false);
  expect(mat.visible).toBe(false);
  show(true);
  expect(roots.version).toBe(version);
  expect(mat.visible).toBe(true);
  expect(layout()).toEqual(flowers);
  expect(shade.instanceCount).toBe(contacts);
  view.hide();
  expect(g.instanceCount).toBe(0);
  show(true);
  expect(roots.array.slice(0, g.instanceCount * 4)).toEqual(first);
});

it('seeds from each roof position and reuses the draw buffers without altering the moss', () => {
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const original = moss.map.image.data!.slice();
  const { view, plants, layout } = makeView();
  const roof = new THREE.Matrix4();
  view.show(moss, roof);
  const first = layout();
  const roots = plants[0].getAttribute('root') as THREE.InstancedBufferAttribute;
  const version = roots.version;
  view.show(moss, roof);
  expect(roots.version).toBe(version);
  view.show(moss, new THREE.Matrix4().makeTranslation(200, 0, -30));
  expect(layout()).not.toEqual(first);
  view.hide();
  expect(plants.every(g => g.instanceCount === 0)).toBe(true);
  view.show(moss, roof);
  expect(plants[0].getAttribute('root')).toBe(roots);
  expect(layout()).toEqual(first);
  expect(moss.map.image.data).toEqual(original);
});

it('leaves open moss between clusters and grows nothing on bare concrete', () => {
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const { view, plants } = makeView();
  const data = moss.map.image.data!;
  for (let i = 0; i < width * width; i++) data[4 * i] = i % width < width / 2 ? 255 : 0;
  view.show(moss, new THREE.Matrix4());
  const occupancy = new Uint16Array(width * width);
  for (const g of plants) {
    const roots = g.getAttribute('root');
    for (let i = 0; i < g.instanceCount; i++) {
      const x = roots.getX(i) * width, z = roots.getZ(i) * width;
      expect(x).toBeLessThan(width / 2 + 0.5);
      occupancy[Math.floor(x) + width * Math.floor(z)]++;
    }
  }
  const covered = occupancy.filter((_, i) => data[4 * i] > 0);
  expect(covered.some(n => n >= 3)).toBe(true);
  expect(covered.filter(n => n === 0).length).toBeGreaterThan(covered.length / 2);
  data.fill(0);
  view.hide();
  view.show(moss, new THREE.Matrix4());
  expect(plants.every(g => g.instanceCount === 0)).toBe(true);
});

it('carries the filtered moss density at each root into both plant detail levels', () => {
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const data = moss.map.image.data!;
  // A linear ramp has a known value between texel centres.
  for (let i = 0; i < width * width; i++) data[4 * i] = 96 + 2 * (i % width) + Math.floor(i / width);
  const { view, plants, distant } = makeView();
  const roof = new THREE.Matrix4().makeScale(20, 20, 20);
  for (const group of [plants, distant]) {
    view.show(moss, roof, new THREE.Vector3(10, group === plants ? 21 : 56, 10));
    for (const g of group) {
      const roots = g.getAttribute('root'), blooms = g.getAttribute('bloom');
      expect(g.instanceCount).toBeGreaterThan(0);
      for (let i = 0; i < g.instanceCount; i++) {
        const x = roots.getX(i) * width - 0.5, z = roots.getZ(i) * width - 0.5;
        expect(blooms.getW(i)).toBeCloseTo((96 + 2 * x + z) / 255, 6);
      }
    }
  }
});

it('keeps most of the concrete bare and scatters moss over the slab without a prescribed path', () => {
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const samples = moss.map.image.data!.filter((_, i) => i % 4 === 0);
  let middle = 0, rim = 0;
  samples.forEach((cover, i) => {
    if (cover < 120) return;
    const u = i % width, v = Math.floor(i / width);
    if (Math.min(u, v, width - u, width - v) > 9) middle++;
    else rim++;
  });
  expect(middle).toBeGreaterThan(0);
  expect(rim).toBeGreaterThan(middle);
  expect(middle + rim).toBeLessThan(samples.length / 2);
});

it('leaves gaps between touches of the same green without alternating light and dark speckles', () => {
  const { data: texture, size } = mossDabs();
  expect(texture.length).toBe(size * size * 2);
  const data = texture.filter((_, i) => i % 2 === 0);
  let untouched = 0, light = 0, dark = 0, sum = 0, opposites = 0;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (value === 128) untouched++;
    if (value > 160) light++;
    if (value < 96) dark++;
    sum += value;
    // Compare marks a brush radius apart, wrapping at the tile boundary.
    const next = i % size + 4 < size ? i + 4 : i + 4 - size;
    if ((value - 128) * (data[next] - 128) < 0) opposites++;
  }
  expect(untouched).toBeGreaterThan(data.length / 2);
  expect(opposites).toBeLessThan(data.length * 0.06);
  expect(Math.min(light, dark)).toBeGreaterThan(data.length / 12);
  // Mipmap filtering should return to the base green at a distance.
  expect(Math.abs(sum / data.length - 128)).toBeLessThan(4);
});

it('groups the moss fringe into tufts with gaps and a neutral average at a distance', () => {
  const { data, size } = mossDabs();
  const heights = data.filter((_, i) => i % 2 === 1);
  let sum = 0, tips = 0, gaps = 0, isolated = 0;
  for (let i = 0; i < heights.length; i++) {
    sum += heights[i];
    if (heights[i] < 32) gaps++;
    if (heights[i] <= 200) continue;
    tips++;
    // Near a tuft's centre, adjacent samples should also carry moss.
    const next = i % size === size - 1 ? i + 1 - size : i + 1;
    if (heights[next] < 32) isolated++;
  }
  expect(Math.min(tips, gaps)).toBeGreaterThan(heights.length / 5);
  expect(isolated).toBeLessThan(tips * 0.01);
  expect(Math.abs(sum / heights.length - 128)).toBeLessThan(4);
});

it('paints translucent bristle edges around a continuous leaf centre', () => {
  const { data: texture, size } = leafStrokes(), height = size / STROKE_ROWS;
  expect(texture.length).toBe(size * size * 2);
  const data = texture.filter((_, i) => i % 2 === 0);
  for (let row = 0; row < STROKE_ROWS; row++) {
    for (const side of [-1, 1]) {
      let clear = 0, partial = 0;
      for (let x = 0; x < size; x++) {
        const centre = (row + 0.5) * height * size + x;
        expect(data[centre]).toBe(255);
        const edge = data[centre + side * Math.round(height * 0.4) * size];
        if (!edge) clear++;
        if (edge > 0 && edge < 255) partial++;
      }
      expect(clear).toBeGreaterThan(0);
      expect(partial).toBeGreaterThan(size / 5);
    }
  }
});

it('carries a repeatable stroke along each fold without changing blade coverage', () => {
  const { data, size } = leafStrokes('fold');
  const shade = leafStrokes().data, replay = leafStrokes('fold').data;
  expect(data.every((byte, i) => byte === replay[i])).toBe(true);
  let along = 0, across = 0, coverage = 0;
  for (let i = 0; i < data.length; i += 2) {
    coverage += Math.abs(data[i] - shade[i]);
    if (i % (2 * size)) along += Math.abs(data[i + 1] - data[i - 1]);
    if (i % (2 * size ** 2 / STROKE_ROWS) >= 2 * size) {
      across += Math.abs(data[i + 1] - data[i + 1 - 2 * size]);
    }
  }
  expect(coverage).toBe(0);
  expect(along).toBeGreaterThan(0);
  expect(across).toBeGreaterThan(3 * along);
});

it('fades the stem shade along each leaf texture independently of the bristle opacity', () => {
  const { data, size } = leafStrokes();
  const shade = data.filter((_, i) => i % 2 === 1);
  const ramp = shade.subarray(0, size);
  expect(ramp[0]).toBe(255);
  expect(Math.abs(ramp[Math.floor(size * 0.34)] - 128)).toBeLessThan(3);
  expect(ramp.slice(Math.ceil(size * 0.68)).every(value => value === 0)).toBe(true);
  expect(ramp.every((value, i) => !i || (value <= ramp[i - 1] && ramp[i - 1] - value <= 3))).toBe(true);
  expect(shade.every((value, i) => value === ramp[i % size])).toBe(true);
});

it('toggles contacts without moving the plants and releases them with the garden', () => {
  const shadows = new THREE.Uniform(false);
  const { view, plants, shade, layout } = makeView(shadows);
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  view.show(moss, new THREE.Matrix4().makeScale(20, 110, 20));
  expect(shade.instanceCount).toBe(0);
  const before = layout();
  shadows.value = true;
  view.show(moss, view.matrix.clone());
  const marks = shade.getAttribute('root') as THREE.InstancedBufferAttribute;
  const version = marks.version;
  let n = 0;
  for (const geometry of plants) {
    const roots = geometry.getAttribute('root');
    for (let i = 0; i < geometry.instanceCount; i++, n++) {
      expect(marks.getX(n)).toBe(roots.getX(i));
      expect(marks.getY(n)).toBe(roots.getY(i));
      expect(marks.getZ(n)).toBe(roots.getZ(i));
      expect(marks.getW(n)).toBeGreaterThan(0);
    }
  }
  expect(n).toBeGreaterThan(0);
  expect(shade.instanceCount).toBe(n);
  view.show(moss, view.matrix.clone());
  expect(marks.version).toBe(version);
  shadows.value = false;
  view.show(moss, view.matrix.clone());
  expect(shade.instanceCount).toBe(0);
  expect(layout()).toEqual(before);
  shadows.value = true;
  view.show(moss, view.matrix.clone());
  expect(shade.instanceCount).toBe(n);
  view.hide();
  expect(shade.instanceCount).toBe(0);
});

it('builds eight species with unit fold normals and continuous brush coordinates', () => {
  const { plants } = makeView();
  expect(plants).toHaveLength(8);
  const normal = new THREE.Vector3();
  for (const plant of plants) {
    const p = plant.getAttribute('position'), uv = plant.getAttribute('uv');
    const ink = plant.getAttribute('ink'), normals = plant.getAttribute('normal');
    expect(ink.count).toBe(p.count);
    expect(normals.count).toBe(p.count);
    for (let i = 0; i < p.count; i++) {
      expect(normal.fromBufferAttribute(normals, i).length()).toBeCloseTo(1, 4);
      expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
      expect(uv.getX(i)).toBeLessThanOrEqual(1);
      expect(Math.abs(uv.getY(i))).toBeLessThanOrEqual(1);
      if (ink.getX(i) < PART.stem) expect(ink.getW(i)).toBeGreaterThan(0);
      // The projected width distinguishes pollen strokes from the dome.
      if (ink.getX(i) === PART.pollen) {
        expect(ink.getW(i)).not.toBe(0);
        if (ink.getW(i) > 0) expect(Math.abs(uv.getY(i))).toBe(1);
        else expect(Math.hypot(ink.getZ(i), uv.getY(i))).toBeLessThanOrEqual(1.000001);
      }
    }
    const indices = plant.index!;
    for (let i = 0; i < indices.count; i += 3) {
      const start = indices.getX(i);
      for (let j = 1; j < 3; j++) {
        expect(ink.getX(indices.getX(i + j))).toBe(ink.getX(start));
        expect(ink.getY(indices.getX(i + j))).toBe(ink.getY(start));
        // A bent leaf keeps its stem attachment along the entire paint
        // stroke. Only the stem itself samples a new height at every node.
        const index = indices.getX(i + j);
        if (ink.getX(start) === PART.stem) expect(ink.getZ(index)).toBe(p.getY(index));
        if (ink.getX(start) === PART.pollen) expect(ink.getW(index) > 0).toBe(ink.getW(start) > 0);
        if (ink.getX(start) < PART.stem) expect(ink.getZ(index)).toBe(ink.getZ(start));
      }
    }
  }
});

it('keeps the signed width of twisting leaves and bent stems at both detail levels', () => {
  const { plants, distant } = makeView();
  for (const g of [...plants, ...distant]) {
    const vertices = new Set(g.index!.array);
    const p = g.getAttribute('position'), ink = g.getAttribute('ink');
    const uv = g.getAttribute('uv'), axis = g.getAttribute('color');
    for (const i of vertices) {
      if (ink.getX(i) > PART.stem || uv.getY(i) !== -1) continue;
      const j = uv.getY(i + 1) === 0 ? i + 2 : i + 1;
      // The last distant triangle can end in a single pointed vertex.
      if (!vertices.has(j)) expect(uv.getX(i)).toBe(1);
      expect(uv.getY(j)).toBe(1);
      const across = new THREE.Vector3().fromBufferAttribute(axis, i);
      expect(across).toEqual(new THREE.Vector3().fromBufferAttribute(axis, j));
      const left = new THREE.Vector3().fromBufferAttribute(p, i);
      const right = new THREE.Vector3().fromBufferAttribute(p, j);
      expect(across.multiplyScalar(2 * ink.getW(i)).distanceTo(right.sub(left))).toBeLessThan(1e-6);
    }
  }
});

it('lights both detail levels from the opening direction of each whole petal or floret', () => {
  for (const kind of ['daisy', 'poppy', 'sage', 'oats', 'buttercup'] as const) {
    const { near, far } = plantGeometry(kind);
    for (const g of [near, far]) {
      const p = g.getAttribute('position'), uv = g.getAttribute('uv'), ink = g.getAttribute('ink');
      let count = 0;
      for (const i of new Set(g.index!.array)) {
        if (ink.getX(i) < PART.petal || ink.getX(i) >= PART.pollen) continue;
        const angle = ink.getZ(i);
        if (uv.getX(i) !== 0 || uv.getY(i) !== -1) {
          expect(angle).toBe(ink.getZ(i - 1));
          continue;
        }
        const j = uv.getY(i + 1) === 0 ? i + 2 : i + 1;
        const direction = new THREE.Vector2(p.getZ(j) - p.getZ(i), p.getX(i) - p.getX(j)).normalize();
        expect(direction.x).toBeCloseTo(Math.cos(angle), 4);
        expect(direction.y).toBeCloseTo(Math.sin(angle), 4);
        count++;
      }
      expect(count).toBe(kind === 'poppy' ? 6 : kind === 'daisy' ? 12 : 15);
    }
  }
});

it('retains the flower centre without individual pollen strokes at a distance', () => {
  for (const kind of ['poppy', 'daisy'] as const) {
    const { near, far } = plantGeometry(kind);
    const ink = near.getAttribute('ink');
    const pollen = (index: number) => ink.getX(index) === PART.pollen;
    const strokes = (index: number) => pollen(index) && ink.getW(index) > 0;
    expect(Array.from(near.index!.array).some(strokes)).toBe(true);
    const distant = Array.from(far.index!.array);
    expect(distant.some(pollen)).toBe(true);
    expect(distant.some(strokes)).toBe(false);
    const p = near.getAttribute('position'), uv = near.getAttribute('uv');
    for (const geometry of [near, far]) {
      const disc = Array.from(new Set(geometry.index!.array)).filter(i => pollen(i) && !strokes(i));
      const centre = disc.find(i => ink.getZ(i) === 0 && uv.getY(i) === 0)!;
      expect(centre).toBeDefined();
      for (const i of disc) {
        const r = -ink.getW(i);
        expect(r).toBeCloseTo(kind === 'poppy' ? 0.025 : 0.026, 6);
        expect(uv.getX(i)).toBe(0);
        expect(p.getX(i)).toBeCloseTo(p.getX(centre) + r * ink.getZ(i), 6);
        expect(p.getZ(i)).toBeCloseTo(p.getZ(centre) + r * uv.getY(i), 6);
      }
    }
  }
});

it('keeps fern leaflets attached to their curved stems at both detail levels', () => {
  const { near, far } = plantGeometry('fern');
  const p = near.getAttribute('position'), uv = near.getAttribute('uv'), ink = near.getAttribute('ink');
  const visible = new Set(far.index!.array);
  const nodes: THREE.Vector3[] = [], leaflets: THREE.Vector3[] = [];
  // Each row has two sides. Only the little grass blades start below the moss.
  for (let i = 0; i < p.count; i += 2) {
    const stem = ink.getX(i) === PART.stem;
    if (!stem && (uv.getX(i) !== 0 || ink.getZ(i) < 0)) continue;
    expect(visible.has(i) && visible.has(i + 1)).toBe(true);
    const centre = new THREE.Vector3().fromBufferAttribute(p, i)
      .lerp(new THREE.Vector3().fromBufferAttribute(p, i + 1), 0.5);
    if (stem) nodes.push(centre);
    else leaflets.push(centre);
  }
  expect(leaflets.length).toBeGreaterThan(0);
  for (const leaf of leaflets) expect(nodes.some(node => node.distanceTo(leaf) < 1e-6)).toBe(true);
});

it('changes plant reach and mesh detail independently on an existing roof', () => {
  const reach = new THREE.Uniform(48);
  const { view, plants, distant, shade } = makeView(new THREE.Uniform(true), reach);
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const roof = new THREE.Matrix4().makeScale(20, 20, 20);
  const eye = new THREE.Vector3(10, 84, 10);
  view.show(moss, roof, eye);
  expect(shade.instanceCount).toBe(0);
  reach.value = 96;
  view.show(moss, roof, eye);
  const total = shade.instanceCount;
  expect(total).toBeGreaterThan(0);
  expect(distant.some(g => g.instanceCount > 0)).toBe(true);
  view.show(moss, roof, eye, undefined, true);
  expect(shade.instanceCount).toBe(total);
  expect(distant.every(g => !g.instanceCount)).toBe(true);
  expect(plants.some(g => g.instanceCount > 0)).toBe(true);
  reach.value = 48;
  view.show(moss, roof, eye, undefined, true);
  expect(shade.instanceCount).toBe(0);
});

it('keeps the same roots and shadows when switching to cheaper distant strips', () => {
  const { view, plants, distant, layout, shade } = makeView(new THREE.Uniform(true));
  const other = makeView();
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const roof = new THREE.Matrix4().makeScale(20, 20, 20);
  const eye = new THREE.Vector3(10, 21, 10);
  view.show(moss, roof, eye);
  const close = layout();
  const marks = shade.getAttribute('root') as THREE.InstancedBufferAttribute;
  const version = marks.version;
  expect(distant).toHaveLength(plants.length);
  expect(distant.every(g => !g.instanceCount)).toBe(true);

  view.show(moss, roof, eye.setY(56));
  for (const [i, g] of distant.entries()) {
    expect(plants[i].instanceCount).toBe(0);
    expect(g.getAttribute('root').array.slice(0, g.instanceCount * 4)).toEqual(close[i]);
    expect(g.getAttribute('position')).toBe(plants[i].getAttribute('position'));
    expect(g.getAttribute('normal')).toBe(plants[i].getAttribute('normal'));
    expect(g.index).toBe(other.distant[i].index);
    expect(g.getAttribute('root')).not.toBe(other.distant[i].getAttribute('root'));
    expect(other.distant[i].instanceCount).toBe(0);
    expect(g.index!.count).toBeLessThanOrEqual(plants[i].index!.count / 2);
    expect(Math.max(...g.index!.array)).toBeLessThan(g.getAttribute('position').count);
  }
  expect(marks.version).toBe(version);
  const roots = distant[0].getAttribute('root') as THREE.InstancedBufferAttribute;
  const uploaded = roots.version;
  view.show(moss, roof, eye.setY(57));
  expect(roots.version).toBe(uploaded);
  view.show(moss, roof, eye.setY(21));
  expect(layout()).toEqual(close);
  expect(marks.version).toBe(version);
});

it('bounds each seeded strip in a full gust and expands for the optional root contact', () => {
  const shadows = new THREE.Uniform(false);
  const { view, plants, shade } = makeView(shadows);
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const roof = new THREE.Matrix4().makeRotationY(0.73).scale(new THREE.Vector3(32, 42, 18));
  const metres = PLANT_SIZE * Math.sqrt(32 * 18) / 20;
  const frustum = new THREE.Frustum(), bounds: THREE.Sphere[] = [];
  frustum.intersectsSphere = s => { bounds.push(s.clone()); return true; };
  view.show(moss, roof, undefined, frustum);
  const shoots = bounds.splice(0);
  shadows.value = true;
  view.show(moss, roof, undefined, frustum);
  expect(bounds).toHaveLength(shade.instanceCount);
  const marks = shade.getAttribute('root');
  const place = new THREE.Vector3();
  let k = 0, smaller = 0;
  for (const g of plants) {
    const p = g.getAttribute('position'), roots = g.getAttribute('root'), blooms = g.getAttribute('bloom');
    for (let i = 0; i < g.instanceCount; i++, k++) {
      place.fromBufferAttribute(roots, i).applyMatrix4(roof);
      const clip = shoots[k], scale = roots.getW(i), spread = blooms.getZ(i) * (0.42 + 0.58 * scale);
      expect(clip.containsPoint(place)).toBe(true);
      const lift = clip.center.y - place.y;
      // Test the widest possible bend of every actual vertex, including
      // tips which curl below their attachments. Fade stays inside by convexity.
      let reach = 0;
      for (let j = 0; j < p.count; j++) {
        const y = p.getY(j) * scale, h = Math.max(0, y);
        const r = Math.hypot(p.getX(j), p.getZ(j)) * spread + h * (0.32 + 0.56 * h) * 0.58;
        reach = Math.max(reach, Math.hypot(r * metres, y * metres - lift));
      }
      expect(clip.radius).toBeGreaterThanOrEqual(reach);
      expect(bounds[k].radius).toBeGreaterThanOrEqual(Math.hypot(Math.SQRT2 * marks.getW(k) * metres, lift));
      if (clip.radius < bounds[k].radius) smaller++;
    }
  }
  expect(k).toBe(shoots.length);
  expect(smaller).toBeGreaterThan(0);
});

it('culls plants with their contacts and keeps gusts and shade at the view edge', () => {
  const { view, plants, distant, shade } = makeView(new THREE.Uniform(true));
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const roof = new THREE.Matrix4().makeScale(20, 20, 20);
  const eye = new THREE.Vector3(10, 21, 10);
  view.show(moss, roof, eye);
  const total = shade.instanceCount;
  const marks = shade.getAttribute('root');
  const crossing = marks.getX(0);
  const frustum = new THREE.Frustum();
  // Move a plane just beyond the first root, through its contact mark.
  frustum.planes[0].setComponents(1, 0, 0, -20 * crossing - marks.getW(0) / 2);
  view.show(moss, roof, eye, frustum);
  expect(marks.getX(0)).toBe(crossing);
  frustum.planes[0].constant = -10;
  view.show(moss, roof, eye.setY(34), frustum);
  const active = [...plants, ...distant];
  expect(shade.instanceCount).toBeGreaterThan(0);
  expect(shade.instanceCount).toBeLessThan(total);
  expect(active.reduce((n, g) => n + g.instanceCount, 0)).toBe(shade.instanceCount);
  view.show(moss, roof, eye.setY(68));
  expect(shade.instanceCount).toBe(0);
  expect(active.every(g => !g.instanceCount)).toBe(true);
  view.show(moss, roof, eye.setY(21));
  expect(shade.instanceCount).toBe(total);
});
