import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { cloudSurface, groupSurface } from '../../soar2/engine/cloudMesh';

describe('runs of the cloud surface', () => {
  const grid = { width: 4, height: 12, depth: 12, data: new Uint8Array(4 * 12 * 12) };
  for (const [x, z] of [[1, 1], [2, 1], [10, 2], [5, 9], [6, 9]]) grid.data[(z * 12 + x) * 4 + 1] = 255;
  const { vertices, indices } = cloudSurface(grid, new Vector3(), new Vector3(120, 40, 120));
  const { indices: sorted, groups } = groupSurface(vertices, indices, 40);
  const triangles = (list: Uint32Array) => Array.from({ length: list.length / 3 }, (_, t) => list.slice(3 * t, 3 * t + 3).join()).sort();

  it('keeps every triangle and its winding', () => {
    expect(indices.length).toBeGreaterThan(0);
    expect(triangles(sorted)).toEqual(triangles(indices));
  });

  it('covers the index buffer once, in order', () => {
    let next = 0;
    for (const { start, count } of groups) {
      expect(start).toBe(next);
      next += count;
    }
    expect(next).toBe(indices.length);
    expect(groups.length).toBeGreaterThan(2);
  });

  it('boxes whole triangles', () => {
    const p = new Vector3();
    for (const { box, start, count } of groups) for (let i = start; i < start + count; i++) {
      expect(box.containsPoint(p.fromArray(vertices, 3 * sorted[i]))).toBe(true);
    }
  });
});
