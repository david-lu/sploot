import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { cloudSurface } from '../../soar2/engine/cloudMesh';

describe('Soar2 blended cloud surfaces', () => {
  const field = () => ({ width: 4, height: 6, depth: 5, data: new Uint8Array(4 * 6 * 5) });
  const lo = new Vector3(-3, 8, 2), hi = new Vector3(9, 12, 22);
  const at = (x: number, y: number, z: number) => (z * 6 + x) * 4 + y;

  it('leaves air empty', () => {
    const { vertices, indices } = cloudSurface(field(), lo, hi);
    expect(vertices).toHaveLength(0);
    expect(indices).toHaveLength(0);
  });

  it.each([[3, 2, 1], [0, 0, 0], [5, 3, 4]])('closes a tuft at (%i, %i, %i) with outward winding', (x, y, z) => {
    const grid = field();
    grid.data[at(x, y, z)] = 255;
    const { vertices, indices } = cloudSurface(grid, lo, hi);
    expect(vertices).toHaveLength(8 * 3);
    expect(indices).toHaveLength(12 * 3);
    const centre = new Vector3(x * 2 + 1, y + 0.5, z * 4 + 2).add(lo);
    const vertex = (i: number) => new Vector3().fromArray(vertices, 3 * indices[i]);
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertex(i), b = vertex(i + 1), c = vertex(i + 2);
      expect(b.sub(a).cross(c.sub(a)).dot(a.sub(centre))).toBeGreaterThan(0);
    }
  });

  it('moves the skin continuously between texel centres as density increases', () => {
    const grid = field();
    const maxX = (value: number) => {
      grid.data[at(2, 1, 2)] = value;
      const { vertices } = cloudSurface(grid, lo, hi);
      return Math.max(...vertices.filter((_, i) => i % 3 === 0));
    };
    const centre = lo.x + 2.5 * 2;
    const thin = maxX(100), thick = maxX(230);
    expect(thin).toBeGreaterThan(centre);
    expect(thick).toBeGreaterThan(thin);
    expect(thick).toBeLessThan(centre + 2);
  });

  it('leaves a gap between separated banks along a sight line', () => {
    const grid = field();
    grid.data[at(1, 1, 1)] = grid.data[at(1, 1, 3)] = 255;
    const { vertices, indices } = cloudSurface(grid, lo, hi);
    expect(indices).toHaveLength(24 * 3);
    const gap = lo.z + 2.5 * 4;
    for (let i = 0; i < indices.length; i += 3) {
      const sides = [0, 1, 2].map(j => vertices[3 * indices[i + j] + 2] > gap);
      expect(new Set(sides).size).toBe(1);
    }
  });

  it('shares a single skin between occupied neighbours', () => {
    const grid = field();
    grid.data[at(1, 2, 3)] = grid.data[at(2, 2, 3)] = 190;
    const { vertices, indices } = cloudSurface(grid, lo, hi);
    expect(vertices).toHaveLength(12 * 3);
    expect(indices).toHaveLength(10 * 6);
    const edges = new Map<number, number>();
    for (let i = 0; i < indices.length; i++) {
      const a = indices[i], b = indices[i % 3 === 2 ? i - 2 : i + 1];
      const key = Math.min(a, b) * 12 + Math.max(a, b);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    expect([...edges.values()].every(n => n === 2)).toBe(true);
  });
});
