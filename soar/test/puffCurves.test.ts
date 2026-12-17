import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { curvedPuffGeometry } from '../src/puffCurves';

// Evaluate the packed shader inputs with distinct heights at every sample.
function heights(geo: THREE.InstancedBufferGeometry, name: 'edge' | 'coarse') {
  const a = geo.getAttribute(name + 'A'), b = geo.getAttribute(name + 'B');
  return Array.from({ length: a.count }, (_, i) => {
    let sum = 0, height = 0;
    for (let j = 0; j < 7; j++) {
      const tap = j < 4 ? b.getComponent(i, j) : a.getComponent(i, j - 4);
      if (!tap) break;
      const id = Math.floor(tap / 256), weight = (tap % 256) / 128;
      expect(id).toBeLessThan(geo.getAttribute('samples').count);
      height += Math.sin(id) * weight;
      sum += weight;
    }
    expect(sum).toBe(1);
    return height;
  });
}

describe('curved cloud silhouettes', () => {
  const base = new THREE.InstancedBufferGeometry();
  base.setAttribute('position', new THREE.Float32BufferAttribute([
    1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1,
  ], 3));
  base.setIndex([0, 2, 4, 4, 2, 1, 1, 2, 5, 5, 2, 0, 4, 3, 0, 1, 3, 4, 5, 3, 1, 0, 3, 5]);
  const first = curvedPuffGeometry(base, 48);
  const next = curvedPuffGeometry(first.geo, 85, first.weights);

  it('shares edge vertices and retains most of each original peak', () => {
    expect(first.geo.getAttribute('position').count).toBe(6 + 12);
    expect(next.geo.getAttribute('position').count).toBe(18 + 48);
    for (let i = 0; i < 18; i++) {
      const contribution = next.weights[i].get(i)!;
      expect(contribution).toBeGreaterThan(0.5);
      expect(contribution).toBeLessThan(1);
    }
  });

  it('starts each detail transition exactly on the preceding displaced triangles', () => {
    let previous = Array.from({ length: 6 }, (_, i) => Math.sin(i));
    for (const { geo } of [first, next]) {
      const start = heights(geo, 'coarse'), index = geo.getIndex()!.array;
      expect(start.slice(0, previous.length)).toEqual(previous);
      for (let i = 0; i < index.length; i += 12) {
        const [a, ab, ca, b, bc, , c] = index.slice(i, i + 7);
        for (const [u, v, mid] of [[a, b, ab], [b, c, bc], [c, a, ca]]) {
          expect(start[mid]).toBeCloseTo((previous[u] + previous[v]) / 2, 10);
        }
      }
      previous = heights(geo, 'edge');
    }
  });
});
