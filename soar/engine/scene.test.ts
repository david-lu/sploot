import { describe, expect, it } from 'vitest';
import { buildTree } from './bvh';
import { pack, STRIDE, type Mesh } from './scene';

function triangle(offset = 0): Mesh {
  return {
    position: new Float32Array([offset, 0, 0, offset + 1, 0, 0, offset, 1, 0]),
    normal: new Float32Array([0, 0, 2, 0, 0, 2, 0, 0, 2]),
    albedo: new Float32Array(9).fill(0.8),
    indices: new Uint32Array([0, 1, 2]),
    roughness: 0.65,
    metallic: 0,
    paintScale: 1,
  };
}

describe('geometry for raster and ray passes', () => {
  it('packs each mesh with its own index base, unit normals and material', () => {
    const { vertices, indices } = pack({ meshes: [triangle(), { ...triangle(4), metallic: 1 }] });
    expect([...indices]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(vertices[6]).toBe(1);
    expect(vertices[3 * STRIDE]).toBe(4);
    expect(vertices[3 * STRIDE + 7]).toBe(1);
  });

  it('rejects invalid buffers before GPU upload', () => {
    expect(() => pack({ meshes: [{ ...triangle(), indices: new Uint32Array([0, 1, 3]) }] })).toThrow(/index/);
    expect(() => pack({ meshes: [triangle(NaN)] })).toThrow(/Non-finite/);
    expect(() =>
      pack({
        meshes: [],
        volume: {
          dimensions: [2, 2, 2],
          density: new Uint8Array(7),
          origin: [0, 0, 0],
          extent: [1, 1, 1],
          extinction: 1,
        },
      }),
    ).toThrow(/volume/);
  });

  it.each([0, 1])('keeps every triangle reachable with centre spacing %i', (spacing) => {
    const meshes = Array.from({ length: 89 }, (_, i) => triangle(((i * 17) % 89) * spacing));
    const { vertices, indices } = pack({ meshes });
    const { triangles, nodes } = buildTree(vertices, indices);
    const words = new Uint32Array(nodes.buffer);
    const visited: number[] = [];
    function check(index: number): number {
      const at = index * 8,
        skip = words[at + 3],
        count = words[at + 7] >>> 28;
      expect(skip).toBeGreaterThan(index);
      if (count === 0) {
        const right = check(index + 1);
        expect(check(right)).toBe(skip);
      } else {
        expect(count).toBeLessThanOrEqual(4);
        expect(skip).toBe(index + 1);
        const start = words[at + 7] & 0x0fffffff;
        for (let j = 3 * start; j < 3 * (start + count); ++j) {
          visited.push(triangles[j]);
          for (let a = 0; a < 3; a++) {
            const value = vertices[triangles[j] * STRIDE + a];
            expect(value).toBeGreaterThanOrEqual(nodes[at + a]);
            expect(value).toBeLessThanOrEqual(nodes[at + 4 + a]);
          }
        }
      }
      return skip;
    }
    expect(check(0)).toBe(nodes.length / 8);
    expect(visited.sort((a, b) => a - b)).toEqual([...indices]);
  });
});
