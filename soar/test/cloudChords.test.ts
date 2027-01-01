import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { cloudBounds } from '../../soar2/engine/cloudChords';

describe('Soar2 analytic cloud bounds', () => {
  const width = 7, height = 13, depth = 8;
  const lo = new Vector3(-14, -6, -100);
  const step = new Vector3(4, 2, 10);
  const hi = lo.clone().add(new Vector3(height, width, depth).multiply(step));
  const grid = () => ({ width, height, depth, data: new Uint8Array(width * height * depth) });
  const at = (x: number, y: number, z: number) => (z * height + x) * width + y;

  it('excludes empty cells while retaining the first non-empty density', () => {
    const field = grid();
    field.data.fill(66);
    expect(cloudBounds(field, lo, hi)).toHaveLength(0);
    field.data[at(12, 6, 7)] = 67;
    const bounds = cloudBounds(field, lo, hi);
    expect(bounds).toHaveLength(6);
    const centre = lo.clone().add(new Vector3(12.5, 6.5, 7.5).multiply(step));
    expect(new Vector3().fromArray(bounds)).toEqual(centre);
    expect(new Vector3().fromArray(bounds, 3).distanceTo(step.clone().multiplyScalar(Math.sqrt(3)))).toBeLessThan(1e-5);
  });

  it('covers the complete filtering footprint across block boundaries', () => {
    const field = grid();
    const occupied = [[0, 0, 0], [5, 5, 5], [2, 4, 1], [6, 5, 5], [6, 6, 6], [12, 6, 7]];
    for (const [x, y, z] of occupied) field.data[at(x, y, z)] = 192;
    const b = cloudBounds(field, lo, hi);
    expect(b).toHaveLength(4 * 6);
    for (const [x, y, z] of occupied) {
      for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) {
        const pos = new Vector3(x + 0.5 + i, y + 0.5 + j, z + 0.5 + k).multiply(step).add(lo);
        let nearest = Infinity;
        for (let index = 0; index < b.length; index += 6) {
          const point = pos.clone().sub(new Vector3().fromArray(b, index));
          nearest = Math.min(nearest, point.divide(new Vector3().fromArray(b, index + 3)).length());
        }
        expect(nearest).toBeLessThanOrEqual(1.000001);
      }
    }
  });
});
