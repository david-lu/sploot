import * as THREE from 'three';
import { expect, it } from 'vitest';
import { drawRoofShadow } from '../../soar2/engine/roofShadow';

function daylight() {
  const sun = new THREE.DirectionalLight();
  sun.position.set(3, 4, 5);
  sun.updateMatrixWorld();
  const shadow = sun.shadow;
  const { camera } = shadow;
  Object.assign(camera, { left: -100, right: 100, top: 60, bottom: -60, near: -500, far: 500 });
  camera.updateProjectionMatrix();
  shadow.mapSize.set(1024, 512);
  const map = shadow.map = new THREE.WebGLRenderTarget(1024, 512);
  shadow.updateMatrices(sun);
  shadow.autoUpdate = false;
  shadow.needsUpdate = true;
  const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorld);
  const bounds = new THREE.Box3().setFromCenterAndSize(at(30, -20, -50), new THREE.Vector3(12, 4, 16));
  return { sun, shadow, map, at, bounds };
}

it('keeps every caster in the changed columns, including occluders far along the ray', () => {
  const { sun, shadow, map, bounds, at } = daylight();
  const grid = shadow.matrix.clone(), full = shadow.getFrustum().clone();
  drawRoofShadow(shadow, bounds, () => {
    shadow.updateMatrices(sun);
    expect(map.scissorTest).toBe(true);
    expect(map.scissor.z).toBeLessThan(200);
    expect(shadow.matrix).toEqual(grid);
    const crop = shadow.getFrustum();
    expect(crop.containsPoint(at(-10, 0, -50))).toBe(false);
    for (const z of [-450, -50, 450]) expect(crop.containsPoint(at(30, -20, z))).toBe(true);
    const ends = [bounds.min, bounds.max];
    for (const { x } of ends) for (const { y } of ends) for (const { z } of ends) {
      const corner = new THREE.Vector3(x, y, z);
      expect(crop.containsPoint(corner)).toBe(true);
      const uv = corner.applyMatrix4(grid);
      const r = map.scissor;
      expect(uv.x * map.width).toBeGreaterThanOrEqual(r.x + 3);
      expect(uv.x * map.width).toBeLessThanOrEqual(r.x + r.z - 3);
      expect(uv.y * map.height).toBeGreaterThanOrEqual(r.y + 3);
      expect(uv.y * map.height).toBeLessThanOrEqual(r.y + r.w - 3);
    }
  });
  expect(shadow.getFrustum()).toEqual(full);
  expect(map.scissorTest).toBe(false);
});

it('clips changes at the map boundary and cancels the crop if the grid moves again', () => {
  const { sun, shadow, map, at } = daylight();
  const bounds = new THREE.Box3().setFromCenterAndSize(at(-99, 58, 0), new THREE.Vector3(12, 4, 16));
  drawRoofShadow(shadow, bounds, () => {
    shadow.updateMatrices(sun);
    expect(map.scissorTest).toBe(true);
    expect(map.scissor.x).toBe(0);
    expect(map.scissor.y + map.scissor.w).toBe(map.height);
    expect(shadow.getFrustum().containsPoint(at(-99, 58, -50))).toBe(true);
    sun.position.y += 0.001;
    sun.updateMatrixWorld();
    shadow.updateMatrices(sun);
    expect(map.scissorTest).toBe(false);
    expect(shadow.getFrustum().containsPoint(at(0, 0, -50))).toBe(true);
  });
});

it('falls back to the whole texture when the light moves or the map is replaced', () => {
  for (const moved of [true, false]) {
    const { sun, shadow, map, bounds, at } = daylight();
    drawRoofShadow(shadow, bounds, () => {
      if (moved) {
        sun.position.x += 0.001;
        sun.updateMatrixWorld();
      } else shadow.map = map.clone();
      shadow.updateMatrices(sun);
      expect(shadow.map!.scissorTest).toBe(false);
      expect(shadow.getFrustum().containsPoint(at(-10, 0, -50))).toBe(true);
    });
  }
});

it('restores the wide frustum and the target even on an interrupted draw', () => {
  const { sun, shadow, map, bounds } = daylight();
  const update = shadow.updateMatrices, full = shadow.getFrustum().clone(), original = map.scissor.clone();
  expect(() => drawRoofShadow(shadow, bounds, () => {
    shadow.updateMatrices(sun);
    expect(map.scissorTest).toBe(true);
    throw new Error('interrupted');
  })).toThrow('interrupted');
  expect(shadow.updateMatrices).toBe(update);
  expect(shadow.getFrustum()).toEqual(full);
  expect(map.scissorTest).toBe(false);
  expect(map.scissor).toEqual(original);
});
