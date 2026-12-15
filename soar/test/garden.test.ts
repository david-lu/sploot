import * as THREE from 'three';
import { expect, it } from 'vitest';
import { gardenMap, RoofGarden } from '../src/garden';

const width = 48, height = 160;

function makeView() {
  const view = new RoofGarden(new THREE.MeshLambertMaterial());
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

it('frames the run to the parapet with plants on both sides of an open path', () => {
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  const { view, plants } = makeView();
  view.show(moss, new THREE.Matrix4());
  const sides = new Set<number>();
  for (const g of plants) {
    const roots = g.getAttribute('root');
    for (let i = 0; i < g.instanceCount; i++) {
      const z = roots.getZ(i);
      if (z > 0.3) continue;
      const offset = roots.getX(i) - (0.685 + 0.026 * Math.sin(25 * z));
      expect(Math.abs(offset)).toBeGreaterThan(0.04);
      if (z > 0.16 && Math.abs(offset) < 0.18) sides.add(Math.sign(offset));
    }
  }
  expect(sides).toEqual(new Set([-1, 1]));
});

it('keeps one soft contact at each root and releases the shade batch with the garden', () => {
  const { view, plants, shade } = makeView();
  const moss = gardenMap(new Float32Array(width * width).fill(height), width, height);
  view.show(moss, new THREE.Matrix4().makeScale(20, 110, 20));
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
  view.hide();
  expect(shade.instanceCount).toBe(0);
});

it('builds seven species with unit fold normals and continuous brush coordinates', () => {
  const { plants } = makeView();
  expect(plants).toHaveLength(7);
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
    }
    const indices = plant.index!;
    for (let i = 0; i < indices.count; i += 3) {
      const start = indices.getX(i);
      for (let j = 1; j < 3; j++) {
        expect(ink.getX(indices.getX(i + j))).toBe(ink.getX(start));
        expect(ink.getY(indices.getX(i + j))).toBe(ink.getY(start));
      }
    }
  }
});

it('keeps the same roots and shadows when switching to cheaper distant strips', () => {
  const { view, plants, distant, layout, shade } = makeView();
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

it('culls plants with their contacts and keeps gusts and shade at the view edge', () => {
  const { view, plants, distant, shade } = makeView();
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
