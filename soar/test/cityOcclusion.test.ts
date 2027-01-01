import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CityOcclusion } from '../src/cityOcclusion';
import { City } from '../src/city';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const boxAt = (x: number, z = -30) => new THREE.Box3(v(x - 1, -1, z - 1), v(x + 1, 1, z + 1));
function wall() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    -2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0,
  ], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial(), 2);
}

describe('nearby city occlusion', () => {
  it('only hides a complete box well behind a solid front face, and forgets it at the next frame', () => {
    const camera = new THREE.PerspectiveCamera(), mesh = wall(), view = new CityOcclusion();
    const targets = [{ box: boxAt(0) }];
    view.begin(camera, targets);
    view.consider(mesh, new THREE.Matrix4().makeTranslation(0, 0, -4));
    expect(view.hidden(boxAt(0), 29, 2)).toBe(true);
    expect(view.hidden(boxAt(14), 29, 2)).toBe(false); // centre hidden, corner visible
    expect(view.hidden(boxAt(0, -10), 9, 2)).toBe(false);
    expect(view.hidden(boxAt(0, 30), 29, 2)).toBe(false);
    view.begin(camera, targets);
    expect(view.hidden(boxAt(0), 29, 2)).toBe(false);
  });

  it('leaves clipped, translucent, distant, back-facing and partially drawn walls out', () => {
    const camera = new THREE.PerspectiveCamera(60, 1.6, 1), mesh = wall(), view = new CityOcclusion();
    function blocked(matrix = new THREE.Matrix4().makeTranslation(0, 0, -4)) {
      view.begin(camera, [{ box: boxAt(0) }]);
      view.consider(mesh, matrix);
      return view.hidden(boxAt(0), 29, 2);
    }
    expect(blocked()).toBe(true);
    expect(blocked(new THREE.Matrix4().makeTranslation(0, 0, -1.1))).toBe(false);
    expect(blocked(new THREE.Matrix4().makeRotationY(Math.PI).setPosition(0, 0, -4))).toBe(false);
    camera.fov = 175;
    camera.updateProjectionMatrix();
    expect(blocked()).toBe(false);
    camera.fov = 60;
    camera.updateProjectionMatrix();
    mesh.material.alphaTest = 0.5;
    expect(blocked()).toBe(false);
    mesh.material.alphaTest = 0;
    mesh.material.transparent = true;
    expect(blocked()).toBe(false);
    mesh.material.transparent = false;
    mesh.geometry.setDrawRange(0, 3);
    expect(blocked()).toBe(false);
  });

  it('checks each corner against real triangles when translating and turning around a broken wall', () => {
    const camera = new THREE.PerspectiveCamera(), mesh = wall(), view = new CityOcclusion();
    mesh.geometry.setIndex([0, 1, 2]);
    const boxes = Array.from({ length: 36 }, (_, i) => ({ box: boxAt(i - 17) }));
    const matrix = new THREE.Matrix4().makeRotationY(0.29).setPosition(0, 0, -4);
    const points = [0, 1, 2].map(i => new THREE.Vector3().fromBufferAttribute(mesh.geometry.attributes.position, i).applyMatrix4(matrix));
    let hidden = 0;
    for (let x = -4; x < 4; x += 0.25) {
      camera.position.set(x, 0.3, 0);
      camera.lookAt(0, 0, -4);
      camera.updateMatrixWorld();
      view.begin(camera, boxes);
      view.consider(mesh, matrix);
      for (const { box } of boxes) {
        if (!view.hidden(box, box.distanceToPoint(camera.position), 2)) continue;
        hidden++;
        for (const a of [box.min, box.max]) for (const b of [box.min, box.max]) for (const c of [box.min, box.max]) {
          const to = v(a.x, b.y, c.z).sub(camera.position);
          const ray = new THREE.Ray(camera.position, to.normalize());
          const hit = ray.intersectTriangle(points[0], points[1], points[2], true, new THREE.Vector3());
          expect(hit && hit.distanceTo(camera.position)).toBeLessThan(29);
        }
      }
    }
    expect(hidden).toBeGreaterThan(50);
  });

  it('keeps shadow casters and restores the far instance immediately at a reveal or LOD fade', () => {
    const city = new City([], undefined, () => {});
    const camera = new THREE.PerspectiveCamera(75, 1.6, 0.1, 1000);
    const lods = Array.from({ length: 3 }, (_, lod) => {
      const mesh = wall();
      mesh.userData.unpack = new THREE.Matrix4();
      mesh.layers.enable(13);
      mesh.count = 0;
      mesh.visible = false;
      return {
        lod, meshes: [mesh], slots: [], count: 0,
        fade: new THREE.InstancedBufferAttribute(new Float32Array(8), 4),
        slabAbove: new THREE.InstancedBufferAttribute(new Float32Array(4), 2),
      };
    });
    const storeys = [-4, -30].map(z => ({
      kind: 0, centre: v(0, 0, z), box: new THREE.Box3(v(-2, -2, z), v(2, 2, z)), reach: 3,
      matrix: new THREE.Matrix4().makeTranslation(0, 0, z), tint: new THREE.Color(), lod: -1, casting: false,
    }));
    const lines = new THREE.Mesh(new THREE.InstancedBufferGeometry());
    const edges = {
      lines, slots: [], count: 0,
      instances: new THREE.InstancedInterleavedBuffer(new Float32Array(50), 25),
      make() {},
      setInstance() {},
    };
    Object.assign(city, { ready: true, ruins: {}, kinds: [{ lods, edges }], storeys });
    function draw(x: number, near = 50) {
      camera.position.set(x, 0, 0);
      camera.updateMatrixWorld();
      city.update(camera.position, 700, 0.25, { near, far: 200, next: 1 }, camera);
      for (const lod of lods) {
        expect(lod.meshes[0].count).toBe(lod.count);
        expect(lod.meshes[0].visible).toBe(lod.count > 0);
        expect(lod.meshes[0].parent === city.group).toBe(lod.count > 0);
      }
      expect(lines.geometry.instanceCount).toBe(edges.count);
      expect(lines.visible).toBe(city.hasEdges);
      return lods.map(lod => lod.count);
    }
    expect(draw(0)).toEqual([1, 0, 0]);
    expect(city.hasEdges).toBe(true);
    city.setEdges(false, 12);
    expect(city.hasEdges).toBe(false);
    expect(draw(0)).toEqual([1, 0, 0]);
    expect(edges.count).toBe(0);
    city.setEdges(true, 12);
    expect(draw(0)).toEqual([1, 0, 0]);
    expect(edges.count).toBe(1);
    expect(storeys.every(s => s.casting && s.lod >= 0)).toBe(true);
    expect(draw(3)).toEqual([2, 0, 0]);
    expect(draw(0)).toEqual([1, 0, 0]);
    expect(draw(0, 4)).toEqual([1, 2, 0]);
    // Leave through one side, re-enter at the other and widen the lens
    // while only the last sliver of the distant wall is in view.
    expect(draw(42)).toEqual([0, 0, 0]);
    expect(city.hasEdges).toBe(false);
    expect(draw(-42)).toEqual([0, 0, 0]);
    expect(draw(-38)).toEqual([1, 0, 0]);
    camera.fov = 45;
    camera.updateProjectionMatrix();
    expect(draw(-38)).toEqual([0, 0, 0]);
    camera.fov = 80;
    camera.updateProjectionMatrix();
    expect(draw(-38)).toEqual([1, 0, 0]);
    camera.rotation.y = Math.PI;
    expect(draw(0)).toEqual([0, 0, 0]);
    camera.rotation.y = 0;
    expect(draw(0)).toEqual([1, 0, 0]);
    expect(edges.count).toBe(1);
    expect(storeys.every(s => s.casting)).toBe(true);
  });
});
