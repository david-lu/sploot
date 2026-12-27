import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CityShadowScene } from '../src/cityShadow';
import { readShadow, saveShadow, shadowKey } from '../src/shadowCache';
import { buildingShelter, cachedShelters } from '../src/shelter';

describe('saved shadows', () => {
  const entries = new Map<string, Response>();
  beforeEach(() => {
    entries.clear();
    vi.stubGlobal('location', { href: 'https://example.org/game/?test' });
    vi.stubGlobal('caches', { open: async () => ({
      match: async (address: string) => entries.get(address)?.clone(),
      put: async (address: string, value: Response) => {
        entries.set(address, new Response(await value.arrayBuffer(), { headers: value.headers }));
      },
    }) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('round trips depths exactly and refuses missing, invalid and truncated records', async () => {
    const values = new Float32Array([0, 1, 0.0032, 0.822]);
    const bytes = new Uint8Array(values.buffer);
    expect(await saveShadow('city', 'k', bytes)).toBe(true);
    expect(await readShadow('city', 'k', bytes.length)).toEqual(bytes);
    expect(await readShadow('city', 'k', bytes.length - 1)).toBeUndefined();
    expect(await readShadow('city', 'k', bytes.length + 1)).toBeUndefined();
    expect(await readShadow('city', 'wrong', bytes.length)).toBeUndefined();
    const [address] = entries.keys();
    entries.set(address, new Response(bytes, { headers: { 'x-soar-key': 'k' } }));
    expect(await readShadow('city', 'k', bytes.length)).toBeUndefined();
    vi.stubGlobal('caches', { open: async () => { throw new Error('Storage unavailable'); } });
    expect(await readShadow('city', 'k', bytes.length)).toBeUndefined();
    expect(await saveShadow('city', 'k', bytes)).toBe(false);
  });

  it('invalidates the city across sun, geometry, placement, renderer and resolution changes', async () => {
    const city = new CityShadowScene(), mesh = new THREE.Mesh(new THREE.BoxGeometry());
    const sun = new THREE.Vector3(1, 2, 1).normalize(), matrix = new THREE.Matrix4();
    const setup = (padding = 0) => city.setCasters([{
      mesh, storeys: [{ box: new THREE.Box3().setFromObject(mesh).expandByScalar(padding), matrix }],
      key: shadowKey(mesh.geometry.attributes.position.array as Float32Array),
    }]);
    const load = async (dir = sun, size = 2, backend = 'webgpu') => {
      await city.preload(dir, size, backend);
      return city.takeStartup(dir)!;
    };
    setup();
    const first = await load();
    expect(first.data).toBeUndefined();
    const bytes = new Uint8Array(new Float32Array([0.8, 0.4, 1, 0]).buffer);
    await saveShadow('city', first.key, bytes);
    setup();
    expect((await load()).data).toEqual(bytes);
    expect(city.takeStartup(sun)).toBeUndefined();
    expect((await load(sun, 2, 'webgl')).key).not.toBe(first.key);
    expect((await load(sun, 4)).key).not.toBe(first.key);
    expect((await load(sun.clone().negate())).data).toBeUndefined();
    await city.preload(sun, 2, 'webgpu');
    expect(city.takeStartup(sun.clone().negate())).toBeUndefined();
    setup(10);
    expect((await load()).data).toBeUndefined();
    matrix.makeTranslation(5, 0, -8);
    setup();
    expect((await load()).data).toBeUndefined();
    matrix.identity();
    mesh.geometry.attributes.position.setX(0, 3);
    setup();
    expect((await load()).data).toBeUndefined();
  });

  it('restores each building’s shelter and roof heights from its own part of a batch', async () => {
    const meshes = [new THREE.Mesh(new THREE.BoxGeometry()), new THREE.Mesh(new THREE.ConeGeometry())];
    const keys = ['box', 'cone'], { uniforms } = new CityShadowScene();
    const original = meshes.map(m => buildingShelter(m, uniforms));
    await cachedShelters(meshes, keys, uniforms);
    await vi.waitFor(() => expect(entries.size).toBe(1));
    const restored = await cachedShelters(meshes, keys, uniforms);
    for (const [i, { texture, garden }] of restored.entries()) {
      const data = texture.image.data as Uint8Array, ref = original[i].texture.image.data as Uint8Array;
      expect(data.every((v, j) => v === ref[j])).toBe(true);
      expect(garden.top).toEqual(original[i].garden.top);
    }
    expect(restored[1].texture.image.data!.byteOffset).toBeGreaterThan(0);
  });
});
