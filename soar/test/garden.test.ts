import { expect, it } from 'vitest';
import { gardenMap } from '../src/garden';

it('roots plants on the roof projection and leaves holes and lower floors unplanted', () => {
  const size = 48, height = 160;
  const top = new Float32Array(size * size).fill(152.75);
  top.fill(0, 0, 5 * size);
  top.fill(65, 5 * size, 10 * size);
  const { map, tufts } = gardenMap(top, size, height);
  const roots = tufts.getAttribute('root');
  expect(roots.count).toBeGreaterThan(0);
  expect(tufts.instanceCount).toBe(roots.count);
  expect(tufts.getAttribute('bloom').count).toBe(roots.count);
  expect(map.image.data!.slice(0, 10 * size * 2).every(x => x === 0)).toBe(true);
  for (let i = 0; i < roots.count; i++) {
    const cell = Math.floor(roots.getX(i) * size) + size * Math.floor(roots.getZ(i) * size);
    expect(map.image.data![2 * cell]).toBeGreaterThan(0);
    expect(roots.getY(i) * height).toBeCloseTo(152.75, 4);
  }
  const again = gardenMap(top, size, height);
  expect(again.tufts.getAttribute('root').array).toEqual(roots.array);
});
