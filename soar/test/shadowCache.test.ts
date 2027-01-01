import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CityShadowScene } from '../src/cityShadow';
import { readShadow, saveShadow, shadowKey } from '../src/shadowCache';
import { SHADOW_END, ShadowTiles, type ShadowCaster } from '../src/shadowTiles';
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
    const eye = new THREE.Vector3();
    const load = async (dir = sun, size = 2, backend = 'webgpu') => {
      await city.preload(dir, size, backend);
      return city.prepare(dir, true, eye, size)!;
    };
    setup();
    const first = await load();
    expect(first.data).toBeUndefined();
    const bytes = new Uint8Array(new Float32Array([0.8, 0.4, 1, 0]).buffer);
    await first.save!(Promise.resolve(bytes));
    setup();
    expect((await load()).data).toEqual(bytes);
    expect(city.prepare(sun, true, eye, 2)).toBeUndefined();
    expect((await load(sun, 2, 'webgl')).tile!.key).not.toBe(first.tile!.key);
    expect((await load(sun, 4)).tile!.key).not.toBe(first.tile!.key);
    expect((await load(sun.clone().negate())).data).toBeUndefined();
    await city.preload(sun, 2, 'webgpu');
    const moved = city.prepare(sun.clone().negate(), true, eye, 2)!;
    expect(moved.clear).toBe(true);
    expect(moved.data).toBeUndefined();
    expect(moved.tile!.key).toBeUndefined();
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

  const alongZ = new THREE.Vector3(0, 0, 1);
  const batch = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 4);
  function block(x: number, y: number, z = 0): ShadowCaster {
    const matrix = new THREE.Matrix4().makeTranslation(x, y, z);
    const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, y, z), new THREE.Vector3(40, 40, 40));
    return { mesh: batch, matrix, box, key: shadowKey(new Float32Array(matrix.elements)) };
  }

  it('keeps one complete skyline projection across camera jumps, with no disk transfers', async () => {
    const city = new CityShadowScene(), eye = new THREE.Vector3();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry()), geometry = new THREE.TetrahedronGeometry();
    const storeys = [block(-10000, -5000), block(10000, 5000), block(0, 0, 9000), block(0, 0)];
    const setup = () => city.setCasters([{ mesh, geometry, storeys, key: 'tower' }], 'single');
    setup();
    await city.preload(alongZ, 4096, 'webgl', eye);
    const first = city.prepare(alongZ, true, eye, 4096)!;
    expect(first.tile?.size).toBe(4096);
    expect(first.tile?.key).toBeUndefined();
    expect(first.save).toBeUndefined();
    const [caster] = city.scene.children as THREE.InstancedMesh[];
    expect(caster.geometry).toBe(geometry);
    expect(caster.count).toBe(storeys.length);
    expect(city.uniforms.cityBakedRange.value).toBe(SHADOW_END);
    const view = city.uniforms.cityBakedMatrix.value.clone();
    eye.set(10000, 5000, 0);
    expect(city.prepare(alongZ, true, eye, 4096)).toBeUndefined();
    expect(city.uniforms.cityBakedMatrix.value).toEqual(view);
    expect(city.prepare(alongZ, false, eye, 4096)).toBeUndefined();
    expect(city.uniforms.cityBakedOn.value).toBe(false);
    expect(city.prepare(alongZ, true, eye, 4096)).toBeUndefined();
    expect(city.uniforms.cityBakedOn.value).toBe(true);
    expect(city.prepare(alongZ.clone().negate(), true, eye, 4096)?.clear).toBe(true);
    expect(city.prepare(alongZ, true, eye, 2048)?.tile?.size).toBe(2048);
    setup();
    expect(city.prepare(alongZ, true, eye, 2048)?.clear).toBe(true);
  });

  it('streams only nearby tiles and keeps the full sun ray through a four-way seam', () => {
    const eye = new THREE.Vector3(), blocker = block(0, 0, 9000);
    const city = [block(-10000, -5000), block(10000, 5000), blocker, block(0, 0)];
    const pages = new ShadowTiles(city, alongZ, 4096);
    const seen = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const tile = pages.next(eye)!;
      expect(tile.size).toBe(512);
      expect(tile.groups.get(batch)).toEqual([blocker.matrix, city[3].matrix]);
      seen.add(tile.slot);
    }
    expect(seen.size).toBe(4);
    expect(pages.next(eye)).toBeUndefined();
    const far = new THREE.Vector3(10000, 5000, 0);
    expect(pages.next(far)!.groups.get(batch)).toEqual([city[1].matrix]);
    expect(pages.next(far)).toBeUndefined();
    expect(pages.next(eye)).toBeUndefined();
  });

  it('invalidates only the edited tile and restores its neighbours regardless of batch order', async () => {
    const city = [block(-10000, -5000), block(10000, 5000), block(-500, -500), block(500, 500)];
    const eye = new THREE.Vector3(-500, -500, 0);
    const pages = new ShadowTiles(city, alongZ, 128, 'webgpu');
    await pages.preload(eye);
    const near = pages.next(eye)!, neighbour = pages.next(eye)!;
    const pixels = new Uint8Array(16 * 16 * 4).fill(42);
    await pages.save(near, Promise.resolve(pixels.slice()));
    await pages.save(neighbour, Promise.resolve(pixels.slice()));
    const edited = new ShadowTiles([block(-490, -500), city[3], city[1], city[0]], alongZ, 128, 'webgpu');
    await edited.preload(eye);
    const miss = edited.next(eye)!, hit = edited.next(eye)!;
    expect(miss.slot).toBe(near.slot);
    expect(miss.key).not.toBe(near.key);
    expect(miss.data).toBeUndefined();
    expect(hit.slot).toBe(neighbour.slot);
    expect(hit.data).toEqual(pixels);
  });

  it.each([2048, 4096])('never exposes an incomplete edge or junction while filling a %i atlas', size => {
    // A solid slab spans every boundary. With 12 m of projection padding,
    // each cell covers exactly 2048 m. Try all 112 edge midpoints and all
    // 49 four-way junctions as the eye on the first frame.
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(16360, 16360, 10));
    const box = new THREE.Box3().setFromObject(mesh);
    const city = new CityShadowScene();
    const eye = new THREE.Vector3();
    const draw = () => {
      city.prepare(alongZ, true, eye, size);
      return city.uniforms.cityBakedRange.value;
    };
    for (let x = 1; x < 16; x++) for (let y = 1; y < 16; y++) {
      if (x % 2 && y % 2) continue;
      eye.set((x - 8) * 1024, (y - 8) * 1024, 0);
      city.setCasters([{ mesh, storeys: [{ matrix: new THREE.Matrix4(), box }] }]);
      const adjacent = x % 2 || y % 2 ? 2 : 4;
      for (let i = 1; i < adjacent; i++) expect(draw()).toBe(0);
      expect(draw()).toBeGreaterThan(0);
      for (let i = 0; i < 32; i++) draw();
      expect(draw()).toBe(SHADOW_END);
      // A jump can't carry the old shadow range to an unvisited seam.
      eye.x = eye.x < 0 ? 6144 : -6144;
      expect(draw()).toBe(0);
    }
  });

  it('limits the advance of a new sun over the clouds without exposing an unfinished tile', () => {
    const city = new CityShadowScene();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(16360, 16360, 10));
    city.setCasters([{ mesh, storeys: [{ matrix: new THREE.Matrix4(), box: new THREE.Box3().setFromObject(mesh) }] }]);
    city.revealStep = 80;
    const eye = new THREE.Vector3();
    const advance = () => {
      city.prepare(alongZ, true, eye, 2048);
      return city.uniforms.cityBakedRange.value;
    };
    // Four pages touch the eye. The last one opens the first strip.
    expect([advance(), advance(), advance(), advance()]).toEqual([0, 0, 0, 80]);
    let last = 80;
    for (let i = 0; i < 48; ++i) {
      const current = advance();
      expect(current - last).toBeLessThanOrEqual(80);
      expect(current).toBeGreaterThanOrEqual(last);
      last = current;
    }
    expect(last).toBe(SHADOW_END);
    eye.x = 6144;
    expect(advance()).toBe(0);
  });

  it('tracks the nearest missing edge during small moves between queue refreshes', () => {
    const plane = block(0, 0);
    plane.box.expandByScalar(8160);
    const pages = new ShadowTiles([plane], alongZ, 4096);
    const eye = new THREE.Vector3(100, 1024, 0);
    pages.next(eye);
    const start = pages.coverage(eye);
    expect(start).toBeGreaterThan(80);
    expect(start).toBeLessThan(100);
    eye.x -= 50;
    expect(pages.coverage(eye)).toBeCloseTo(start - 50);
    eye.x = 2;
    expect(pages.coverage(eye)).toBe(0);
  });

  it('defers cold tiles when both readbacks are busy and keeps rendering after a storage failure', async () => {
    const city = [block(-10000, -5000), block(10000, 5000), block(0, 0)];
    const pages = new ShadowTiles(city, alongZ, 128, 'webgl');
    const eye = new THREE.Vector3();
    await pages.preload(eye);
    let finish!: (bytes: Uint8Array<ArrayBuffer>) => void;
    const pixels = new Promise<Uint8Array<ArrayBuffer>>(resolve => { finish = resolve; });
    const first = pages.save(pages.next(eye)!, pixels);
    const second = pages.save(pages.next(eye)!, pixels);
    expect(pages.next(eye)).toBeUndefined();
    finish(new Uint8Array(16 * 16 * 4));
    await Promise.all([first, second]);
    expect(entries.size).toBe(2);
    expect(pages.canSave).toBe(true);
    await pages.save(pages.next(eye)!, Promise.reject(new Error('Readback failed')));
    expect(pages.canSave).toBe(false);
    await pages.preload(eye);
    expect(pages.next(eye)).toBeDefined();
    expect(pages.next(eye)).toBeUndefined();
  });

  it('ignores late storage responses after moving away or changing the projection', async () => {
    const city = [block(-10000, -5000), block(10000, 5000)];
    const pages = new ShadowTiles(city, alongZ, 128, 'webgl');
    const west = new THREE.Vector3(-10000, -5000, 0), east = west.clone().negate();
    const first = pages.preload(west);
    await pages.preload(east);
    await first;
    expect(pages.next(east)!.groups.get(batch)).toEqual([city[1].matrix]);
    expect(pages.next(east)).toBeUndefined();
    const returning = pages.preload(west);
    pages.dispose();
    await returning;
    expect(pages.next(west)).toBeUndefined();
    expect(pages.canSave).toBe(false);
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
      expect(garden.atlas.image.data).toEqual(original[i].garden.atlas.image.data);
      expect(garden.layer).toBe(i);
    }
    expect(restored[1].texture.image.data!.byteOffset).toBeGreaterThan(0);
  });
});
