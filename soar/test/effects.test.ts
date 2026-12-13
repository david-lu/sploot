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
