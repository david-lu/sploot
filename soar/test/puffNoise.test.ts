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
      ids.needsUpdate = true;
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
    // A new map can reuse an ID for a different shape and add more IDs.
    slots.reset(12);
    expect(draw(6, 11)).toEqual([6, 11]);
    expect(draw(11, 6)).toEqual([]);
  });

  it('reuses unchanged offsets, including shorter prefixes, and restores them after a reset', () => {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12 * 3), 3));
    const ids = new THREE.InstancedBufferAttribute(new Uint32Array([3, 5, 1]), 1);
    geo.setAttribute('iBall', ids);
    const slots = new NoiseSlots(geo, 6, 3, 0);
    const offsets = geo.getAttribute('iNoise') as THREE.InstancedBufferAttribute;
    const dirty = new THREE.InstancedBufferAttribute(new Float32Array(12), 4);
    geo.instanceCount = 3;
    expect(slots.collect(dirty, 0)).toBe(3);
    const first = offsets.version;
    expect(slots.collect(dirty, 2)).toBe(2);
    geo.instanceCount = 2;
    expect(slots.collect(dirty, 0)).toBe(0);
    expect(offsets.version).toBe(first);
    ids.setX(1, 2);
    ids.needsUpdate = true;
    expect(slots.collect(dirty, 0)).toBe(1);
    expect(dirty.getW(0)).toBe(2);
    offsets.array.fill(-1);
    offsets.needsUpdate = true;
    expect(slots.collect(dirty, 0)).toBe(0);
    expect(offsets.getX(1)).toBeGreaterThanOrEqual(0);
    slots.reset();
    expect(slots.collect(dirty, 0)).toBe(2);
  });
});
