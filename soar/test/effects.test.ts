import * as THREE from 'three';
import { expect, it } from 'vitest';
import { Effects } from '../src/effects';
import type { Vec3 } from '../src/world';

it('shares the seamless billow texture across smoke, flame and resets', () => {
  const effects = new Effects();
  const textures = () => effects.group.children.map(mesh =>
    (mesh as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>).material.uniforms.tBillows.value);
  const [glow, smoke] = textures();
  expect(smoke).toBeInstanceOf(THREE.DataTexture);
  expect(glow).toBe(smoke);
  expect(smoke.wrapS).toBe(THREE.RepeatWrapping);
  expect(smoke.wrapT).toBe(THREE.RepeatWrapping);
  effects.reset();
  expect(textures()[1]).toBe(smoke);
});

it('flashes at the barrel for a few frames without leaving smoke', () => {
  const effects = new Effects(), eye = new THREE.Vector3();
  effects.muzzle([4, 3, 2]);
  effects.update(1 / 60, eye);
  const [glow, smoke] = effects.group.children;
  expect(glow.visible).toBe(true);
  expect(smoke.visible).toBe(false);
  const position = (glow as THREE.Mesh).geometry.getAttribute('aOffset');
  expect(new THREE.Vector3().fromBufferAttribute(position, 0).toArray()).toEqual([4, 3, 2]);
  effects.update(0.1, eye);
  expect(glow.visible).toBe(false);
});

it('sheds debris trails while the blast expands, then leaves only smoke before clearing', () => {
  const effects = new Effects(), eye = new THREE.Vector3();
  const [glow, smoke] = effects.group.children.map(mesh => (mesh as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry);
  effects.explosion([0, 0, -10]);
  effects.update(0, eye);
  const initial = smoke.instanceCount;
  expect(initial).toBeGreaterThan(0);
  for (let i = 0; i < 6; i++) effects.update(1 / 60, eye);
  expect(glow.instanceCount).toBeGreaterThan(0);
  expect(smoke.instanceCount).toBeGreaterThan(initial);
  effects.update(1.2, eye);
  expect(glow.instanceCount).toBe(0);
  expect(smoke.instanceCount).toBeGreaterThan(0);
  effects.update(1.2, eye);
  expect(smoke.instanceCount).toBe(0);
});

it('throws laser sparks and smoke out from the struck face, then clears both batches', () => {
  const effects = new Effects(), eye = new THREE.Vector3();
  effects.boltImpact([5, 3, 0], [-1, 0, 0]);
  effects.update(1 / 30, eye);
  const [glow, smoke] = effects.group.children.map(mesh => (mesh as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry);
  expect(glow.instanceCount).toBeGreaterThan(1);
  expect(smoke.instanceCount).toBeGreaterThan(0);
  for (const batch of [glow, smoke]) {
    for (let i = 0; i < batch.instanceCount; i++) {
      expect(batch.getAttribute('aOffset').getX(i)).toBeLessThan(5);
      expect(batch.getAttribute('aColour').getW(i)).toBeGreaterThan(0);
    }
  }
  effects.update(0.5, eye);
  expect(effects.group.children.every(mesh => !mesh.visible)).toBe(true);
});

it('kicks dust behind a diagonal lunge and clears it before the next step', () => {
  const effects = new Effects(), eye = new THREE.Vector3();
  effects.lungeDust([0, 0, 0], [-9, 0, 9]);
  effects.update(0.05, eye);
  const [glow, smoke] = effects.group.children.map(mesh => (mesh as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry);
  expect(glow.instanceCount).toBe(0);
  expect(smoke.instanceCount).toBeGreaterThan(0);
  expect(effects.group.children.map(mesh => mesh.visible)).toEqual([false, true]);
  const p = smoke.getAttribute('aOffset');
  for (let i = 0; i < smoke.instanceCount; i++) {
    expect(p.getZ(i) - p.getX(i)).toBeLessThan(0);
    expect(p.getY(i)).toBeGreaterThan(0);
  }
  effects.update(0.4, eye);
  expect(smoke.instanceCount).toBe(0);
  expect(effects.group.children.every(mesh => !mesh.visible)).toBe(true);
});

it('uploads only the active part of each particle buffer and retains the trail between frames', () => {
  const effects = new Effects(), eye = new THREE.Vector3();
  const missile = { pos: [0, 0, 0] as Vec3, vel: [0, 0, 60] as Vec3 };
  const step = (z: number) => {
    missile.pos[2] = z;
    effects.missile(missile, 1 / 60);
    effects.update(1 / 60, eye);
  };
  step(0);
  step(1);
  step(2);
  step(3);
  const [glow, smoke] = effects.group.children.map(mesh => (mesh as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry);
  expect(smoke.instanceCount).toBe(4);
  expect(glow.instanceCount).toBe(1);
  for (const geo of [smoke, glow]) {
    for (const attr of Object.values(geo.attributes)) {
      if (attr instanceof THREE.InstancedBufferAttribute) {
        expect(attr.updateRanges).toEqual([{ start: 0, count: geo.instanceCount * attr.itemSize }]);
      }
    }
  }
  effects.update(4, eye);
  expect(smoke.instanceCount).toBe(0);
  expect(glow.instanceCount).toBe(0);
});
