import * as THREE from 'three';
import { expect, it } from 'vitest';
import { WallPrepass } from '../../soar2/engine/wallPrepass';

const wall = (count: number) => {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial(), 4);
  mesh.count = count;
  return mesh;
};

it('keeps the wall depth in step with the walls, ahead of the world and out of the shadows', () => {
  const scene = new THREE.Scene(), prepass = new WallPrepass(scene);
  const [a, b, empty] = [wall(3), wall(2), wall(0)];
  const shown = () => {
    const found: THREE.InstancedMesh[] = [];
    scene.traverseVisible(o => { if (o instanceof THREE.InstancedMesh) found.push(o); });
    return found;
  };
  prepass.update([a, b, empty], true);
  expect(shown().map(o => o.count)).toEqual([3, 2]);
  const group = shown()[0].parent!;
  expect(group).toBeInstanceOf(THREE.Group);
  expect(group.renderOrder).toBeLessThan(-1000);
  for (const proxy of shown()) {
    expect(proxy.castShadow).toBe(false);
    expect(proxy.material).toMatchObject({ colorWrite: false, depthWrite: true, transparent: false, stencilWrite: false });
  }
  // A batch can move, grow into new arrays, empty out or leave the city.
  a.count = 1;
  a.geometry = new THREE.BoxGeometry(2, 2, 2);
  a.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(160), 16);
  a.matrixWorld.makeTranslation(4, 5, 6);
  prepass.update([a], true);
  expect(shown()).toHaveLength(1);
  expect(shown()[0]).toMatchObject({ count: 1, geometry: a.geometry, instanceMatrix: a.instanceMatrix });
  scene.updateMatrixWorld(true);
  expect(shown()[0].matrixWorld.equals(a.matrixWorld)).toBe(true);
  prepass.update([a, b], false);
  expect(shown()).toHaveLength(0);
});
