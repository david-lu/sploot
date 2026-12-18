import { expect, it, vi } from 'vitest';
import { BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, MeshStandardMaterial, PlaneGeometry, Texture, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BakedFacades } from '../src/facades';

it('switches far walls without changing the placement, fade or shadow draw', async () => {
  const preview = new BakedFacades();
  const original = new PlaneGeometry(), paint = new MeshLambertMaterial();
  const wall = new InstancedMesh(original, paint, 1);
  const unpack = wall.userData.unpack = new Matrix4().makeScale(20, 20, 20).setPosition(0, 10, 0);
  const shadow = new InstancedMesh(original, paint, 1);
  const fade = new BufferAttribute(new Float32Array(4), 4);
  original.setAttribute('fade', fade);
  original.setAttribute('slabAbove', new BufferAttribute(new Float32Array(2), 2));
  original.setAttribute('washScale', new BufferAttribute(new Float32Array(3), 3));
  const source = new Mesh(new PlaneGeometry(6, 8), new MeshStandardMaterial({ map: new Texture() }));
  source.name = 'b1';
  source.geometry.setAttribute('uv1', source.geometry.getAttribute('uv'));
  const loader = vi.spyOn(GLTFLoader.prototype, 'loadAsync');
  loader.mockResolvedValue({ scene: new Group().add(source) } as Awaited<ReturnType<GLTFLoader['loadAsync']>>);
  try {
    preview.register(1, wall, m => m.material);
    expect(loader).not.toHaveBeenCalled();
    await preview.setEnabled(true);
    expect(wall.geometry.getAttribute('fade')).toBe(fade);
    expect(wall.geometry.getAttribute('slabAbove')).toBe(original.getAttribute('slabAbove'));
    expect(wall.geometry.getAttribute('washScale')).toBe(original.getAttribute('washScale'));
    expect(source.material.alphaMap).toBeInstanceOf(Texture);
    expect(shadow.geometry).toBe(original);
    expect(shadow.material).toBe(paint);
    const point = () => new Vector3().fromBufferAttribute(wall.geometry.getAttribute('position'), 0).applyMatrix4(unpack);
    expect(point().distanceTo(new Vector3(-3, 4, 0))).toBeLessThan(1e-5);
    await preview.setEnabled(false);
    expect(wall.geometry).toBe(original);
    expect(wall.material).toBe(paint);
    await preview.setEnabled(true);
    expect(point().distanceTo(new Vector3(-3, 4, 0))).toBeLessThan(1e-5);
    expect(loader).toHaveBeenCalledTimes(1);
  } finally {
    loader.mockRestore();
  }
});
