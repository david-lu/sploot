import * as THREE from 'three';
import { expect, it } from 'vitest';
import { CastBounds } from '../../soar2/engine/castBounds';
import { PLAYER_LAYER } from '../src/actorShadows';
import { SHADOW_UNIFORMS } from '../src/shadowColour';

it('keeps every posed vertex inside the bounds of the cast', () => {
  const geometry = new THREE.CylinderGeometry(0.2, 0.2, 2, 8, 12), { position } = geometry.attributes;
  const index: number[] = [], weight: number[] = [];
  for (let i = 0; i < position.count; i++) {
    const t = position.getY(i) / 2 + 0.5;
    index.push(0, 1, 0, 0);
    weight.push(1 - t, t, 0, 0);
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
  const root = new THREE.Group(), low = new THREE.Bone(), high = new THREE.Bone();
  low.position.y = -1;
  high.position.y = 2;
  low.add(high);
  const body = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  body.add(low);
  body.bind(new THREE.Skeleton([low, high]));
  const prop = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 1.4), body.material);
  high.add(prop);
  for (const o of [body, prop]) o.layers.enable(PLAYER_LAYER);
  root.add(body);

  const sun = new THREE.OrthographicCamera(-4, 4, 4, -4, 37, 190), bounds = new CastBounds(), v = new THREE.Vector3();
  const { playerCast, playerCastFront, playerViewProj } = SHADOW_UNIFORMS;
  for (let k = 0; k < 40; k++) {
    root.position.set(300 * Math.sin(k), 700, 20 * k);
    root.rotation.set(k, 2 * k, 0);
    high.rotation.set(0.4 * k, 0, 0.7 * k);
    root.updateMatrixWorld(true);
    sun.position.set(Math.cos(k), 0.2 + 0.02 * k, Math.sin(k)).setLength(40).add(root.position);
    sun.lookAt(root.position);
    sun.updateMatrixWorld();
    playerViewProj.value.multiplyMatrices(sun.projectionMatrix, sun.matrixWorldInverse);
    bounds.update([root], true);
    const c = playerCast.value;
    for (const mesh of [body, prop]) for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).applyMatrix4(playerViewProj.value);
      const x = v.x / 4 + 0.25, y = v.y / 4 + 0.25;
      expect(Math.min(x - c.x, y - c.y, c.z - x, c.w - y)).toBeGreaterThan(0);
      expect(v.z / 2 + 0.5).toBeGreaterThan(playerCastFront.value);
    }
    // Most of the map stays outside.
    expect((c.z - c.x) * (c.w - c.y)).toBeLessThan(0.1);
  }
  bounds.update([root], false);
  expect(playerCast.value.x).toBe(-1e9);
  // Nothing in view casts nothing.
  root.visible = false;
  bounds.update([root], true);
  expect(playerCast.value.x).toBeGreaterThan(playerCast.value.z);
  expect(Number.isFinite(playerCast.value.x)).toBe(true);
});
