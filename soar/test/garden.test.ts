import * as THREE from 'three';
import { expect, it } from 'vitest';
import { gardenMap, RoofGarden } from '../src/garden';

const width = 48, height = 160;

function makeView() {
  const view = new RoofGarden(new THREE.MeshLambertMaterial());
  const plants = view.children.map(m => (m as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry);
  const layout = () => plants.map(g => g.getAttribute('root').array.slice(0, g.instanceCount * 4));
  return { view, plants, layout };
}

it('keeps every species on one slab, clear of holes, steps and lower floors', () => {
  const top = new Float32Array(width * width).fill(152.75);
  top.fill(0, 0, 5 * width);
  top.fill(65, 5 * width, 10 * width);
  top.fill(148.25, 30 * width);
  const moss = gardenMap(top, width, height);
  const { view, plants } = makeView();
  view.show(moss, new THREE.Matrix4());
  expect(moss.map.image.data!.slice(0, 10 * width * 2).every(x => x === 0)).toBe(true);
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
  for (let i = 0; i < width * width; i++) data[2 * i] = i % width < width / 2 ? 255 : 0;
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
  const covered = occupancy.filter((_, i) => data[2 * i] > 0);
  expect(covered.some(n => n >= 3)).toBe(true);
  expect(covered.filter(n => n === 0).length).toBeGreaterThan(covered.length / 2);
  data.fill(0);
  view.hide();
  view.show(moss, new THREE.Matrix4());
  expect(plants.every(g => g.instanceCount === 0)).toBe(true);
});
