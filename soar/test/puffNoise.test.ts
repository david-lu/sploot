import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NoiseSlots } from '../src/puffNoise';

describe('cloud vertex noise cache', () => {
  it('pins later hits, replaces only unseen puffs and falls back on overflow', () => {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(42 * 3), 3));
    const ids = new THREE.InstancedBufferAttribute(new Uint32Array(5), 1);
    geo.setAttribute('iBall', ids);
    const slots = new NoiseSlots(geo, 8, 3, 5);
    const dirty = new THREE.InstancedBufferAttribute(new Float32Array(3 * 4), 4);
    const offsets = geo.getAttribute('iNoise');
    function draw(...puffs: number[]) {
      geo.instanceCount = puffs.length;
      ids.array.set(puffs);
      const count = slots.collect(dirty, 0);
      return Array.from({ length: count }, (_, i) => dirty.getW(i));
    }
    expect(draw(1, 2, 3)).toEqual([1, 2, 3]);
    expect(dirty.getZ(0)).toBe(3);
    const first = offsets.getX(0), third = offsets.getX(2);
    expect(draw(4, 3, 1, 6)).toEqual([4]);
    expect(offsets.getX(1)).toBe(third);
    expect(offsets.getX(2)).toBe(first);
    expect(offsets.getX(3)).toBe(-1);
    expect(draw(1, 3, 4)).toEqual([]);
    expect(draw(2, 5, 6)).toEqual([2, 5, 6]);
    slots.reset();
    expect(offsets.getX(0)).toBe(-1);
    expect(draw(6, 2)).toEqual([6, 2]);
  });
});
