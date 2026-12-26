import * as T from 'three';
import { describe, expect, it } from 'vitest';
import { cacheOrder, missRatio } from './vertexCache';

function sphere(detail: number) {
  const geo = new T.IcosahedronGeometry(1, detail);
  const pos = geo.getAttribute('position');
  const keys = new Map<string, number>(), index: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map((x) => x.toFixed(5)).join();
    if (!keys.has(key)) keys.set(key, keys.size);
    index.push(keys.get(key)!);
  }
  return new Uint16Array(index);
}

// A triangle as written, rotated so its smallest index leads: the same winding gives the same key.
function triangles(index: ArrayLike<number>) {
  const out: string[] = [];
  for (let i = 0; i < index.length; i += 3) {
    const t = [index[i], index[i + 1], index[i + 2]];
    const r = t.indexOf(Math.min(...t));
    out.push([t[r], t[(r + 1) % 3], t[(r + 2) % 3]].join());
  }
  return out.sort();
}

describe('cacheOrder', () => {
  it('keeps every triangle and its winding', () => {
    for (const detail of [0, 2, 5]) {
      const index = sphere(detail);
      const ordered = cacheOrder(index);
      expect(ordered).toBeInstanceOf(Uint16Array);
      expect(triangles(ordered)).toEqual(triangles(index));
    }
  });

  it('shades fewer vertices per triangle', () => {
    const index = sphere(4);
    expect(missRatio(cacheOrder(index))).toBeLessThan(0.7);
    expect(missRatio(cacheOrder(index))).toBeLessThan(missRatio(index));
  });
});
