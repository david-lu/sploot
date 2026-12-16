import { describe, expect, it } from 'vitest';
import { BoxGeometry } from 'three';
import { exteriorIndices, rankExterior } from '../scripts/building-visibility.mjs';

describe('visibility bake', () => {
  it('removes a hidden interior face before any part of a box, independent of scale', () => {
    const box = new BoxGeometry(2, 2, 2);
    const positions = new Float32Array([...box.attributes.position.array, -0.8, -0.8, 0, 0.8, -0.8, 0, 0, 0.8, 0]);
    const indices = new Uint32Array([24, 25, 26, ...box.index.array]);
    for (const scale of [1, 32]) {
      const order = rankExterior(positions.map(x => scale * x), indices);
      expect(order.at(-1)).toBe(0);
      expect([...exteriorIndices(indices, order, 12)]).toEqual([...box.index.array]);
    }
  });

  it('keeps the original winding, UV seams and triangle order at nested budgets', () => {
    const indices = new Uint16Array([1, 2, 0, 4, 7, 2, 3, 0, 1]);
    const order = new Uint32Array([2, 0, 1]);
    expect([...exteriorIndices(indices, order, 2)]).toEqual([1, 2, 0, 3, 0, 1]);
    expect([...exteriorIndices(indices, order, 1)]).toEqual([3, 0, 1]);
    expect([...exteriorIndices(indices, order, 3)]).toEqual([...indices]);
  });
});
