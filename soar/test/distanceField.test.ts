import { describe, expect, it } from 'vitest';
import { buildField, FAR, triangleDistance2 } from '../../soar2/engine/distanceField';

// A floor at y = 2 and a thin wall at x = 5, as two triangles each.
const quad = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
const scene = new Float32Array([
  ...quad([-9, 2, -9], [29, 2, -9], [29, 2, 29], [-9, 2, 29]),
  ...quad([5, 2, 0], [5, 2, 16], [5, 7, 16], [5, 7, 0]),
]);

describe('wall distance field', () => {
  it('measures faces, edges and corners of a triangle', () => {
    const t = [0, 0, 0, 4, 0, 0, 0, 4, 0];
    expect(triangleDistance2(1, 1, 3, t, 0)).toBeCloseTo(9);
    expect(triangleDistance2(-3, -4, 0, t, 0)).toBeCloseTo(25);
    expect(triangleDistance2(2, -2, 0, t, 0)).toBeCloseTo(4);
    expect(triangleDistance2(4, 4, 0, t, 0)).toBeCloseTo(8);
    expect(triangleDistance2(7, 0, 4, t, 0)).toBeCloseTo(25);
  });

  it('matches the real distance near and far from the walls, in any row order', () => {
    const n = 32, cell = 0.5, field = buildField([scene], [0, 0, 0], n, cell);
    let worst = 0;
    for (let z = 0; z < n; z += 3) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const p = [x, y, z].map(v => (v + 0.5) * cell) as [number, number, number];
      let d = Infinity;
      for (let t = 0; t < scene.length; t += 9) d = Math.min(d, Math.sqrt(triangleDistance2(...p, scene, t)));
      const stored = field[x + n * (y + n * z)] / 255 * FAR;
      worst = Math.max(worst, Math.abs(stored - Math.min(FAR, d)));
    }
    expect(worst).toBeLessThan(0.5 * cell);
  });

  it('is open where there are no walls', () => {
    expect(buildField([], [0, 0, 0], 8, 1).every(v => v === 255)).toBe(true);
  });
});
