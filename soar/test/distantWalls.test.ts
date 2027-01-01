import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { BAND, BUILDING_DEFAULTS, buildingLevels, detailShare, skylineDistance } from '../src/buildingLod';
import { City } from '../src/city';
import { QUALITY_PRESETS } from '../src/quality';
import { distantGeometry, distantIndices, type WallSurface } from '../src/distantWalls';
import { indexedRuin, kindGeometry } from '../src/ruinMeshes';
import { ruinKinds } from '../src/ruins';
import { simplifyWall } from '../src/simplifyWall';

describe('painted distant buildings', () => {
  it('only starts after the last enabled wall dissolve, including a direct switch', () => {
    for (const buildingReduction of ['Off', '40%', '40% → 80%', '80%'] as const) {
      for (const simplifyAt of [0, 800, 3200]) {
        const levels = buildingLevels(0.58, 35, { ...BUILDING_DEFAULTS, buildingReduction, simplifyAt });
        const centre = skylineDistance(levels);
        if (buildingReduction === 'Off' || buildingReduction === '40%') {
          expect(centre).toBe(Infinity);
          continue;
        }
        const previous = levels.next === 2 ? levels.near : levels.far;
        expect(centre).toBeGreaterThanOrEqual(1800);
        expect(detailShare(previous * (1 + BAND), centre)).toBe(1);
        expect(detailShare(centre, centre)).toBeCloseTo(0.5);
        expect(detailShare(centre * (1 + BAND), centre)).toBe(0);
      }
    }
  });

  it('keeps the painted vertices and envelope of actual intact and broken storeys', async () => {
    await MeshoptSimplifier.ready;
    let simplified = 0;
    for (const kind of ruinKinds().slice(0, 24)) {
      const wall = indexedRuin(kindGeometry(kind, 2).building);
      const positions = wall.attributes.position.array as Float32Array;
      const indices = wall.index!.array as WallSurface['indices'];
      const original = indices.slice();
      const kept = simplifyWall({ positions, indices });
      expect(indices.every((n, i) => n === original[i])).toBe(true);
      if (!kept) continue;
      simplified++;
      expect(kept.length).toBeLessThan(indices.length * 0.8);
      expect(kept.length % 3).toBe(0);
      expect(kept.every(i => i < positions.length / 3)).toBe(true);
      wall.setAttribute('fade', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
      const far = distantGeometry(wall, kept);
      for (const key of ['position', 'uv', 'normal', 'color']) expect(far.attributes[key]).toBe(wall.attributes[key]);
      expect(far.attributes.fade).toBeUndefined();
      const before = new THREE.Box3().setFromBufferAttribute(wall.attributes.position as THREE.BufferAttribute);
      const after = new THREE.Box3(), point = new THREE.Vector3();
      for (const i of kept) after.expandByPoint(point.fromArray(positions, i * 3));
      for (const key of ['x', 'y', 'z'] as const) {
        const limit = (before.max[key] - before.min[key]) * 0.025;
        expect(after.min[key] - before.min[key]).toBeLessThanOrEqual(limit);
        expect(before.max[key] - after.max[key]).toBeLessThanOrEqual(limit);
      }
    }
    expect(simplified).toBeGreaterThan(0);
  });

  it('crosses the last band in either direction, keeping actual cutouts and all rebar', () => {
    // A single visible storey with a shared material for the two far
    // draws. A request for facades need not have a mask for this kit.
    const city = new City(), wall = new THREE.MeshLambertMaterial();
    const lods = Array.from({ length: 4 }, () => {
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), wall, 1);
      mesh.userData.unpack = new THREE.Matrix4();
      const fade = new THREE.InstancedBufferAttribute(new Float32Array(4), 4);
      const slabAbove = new THREE.InstancedBufferAttribute(new Float32Array(2), 2);
      return { meshes: [mesh], slots: [], fade, slabAbove, count: 0 };
    });
    const storey = {
      kind: 0, centre: new THREE.Vector3(), box: new THREE.Box3(new THREE.Vector3(), new THREE.Vector3()),
      matrix: new THREE.Matrix4(), tint: new THREE.Color(), reach: 30, lod: -1,
    };
    Object.assign(city, { ready: true, kinds: [{ lods }], storeys: [storey] });
    vi.spyOn(city.facades, 'enabled', 'get').mockReturnValue(true);
    city.paint.paintConcrete.value = true;
    city.setQuality(QUALITY_PRESETS.Medium);
    const draw = (z: number, dt = 0.25) => {
      city.update(new THREE.Vector3(0, 0, z), 7000, dt, buildingLevels(0.58, 35));
      return lods.map(k => k.count && k.fade.getX(0));
    };
    // A fast camera move between trims must still enter the draw list
    // outside the 6,300 m end of the atmospheric fade.
    expect(draw(8000)).toEqual([0, 0, 0, 0]);
    expect(draw(6400, 1 / 60)).toEqual([0, 0, 0, 1]);
    expect(draw(1650)).toEqual([0, 0, 1, 0]);
    expect(draw(1800)).toEqual([0, 0, 0.5, -0.5]);
    expect(draw(2000)).toEqual([0, 0, 0, 1]);
    expect(draw(1800)).toEqual([0, 0, 0.5, -0.5]);
    lods[2].meshes[0].material = new THREE.MeshLambertMaterial();
    expect(draw(2000)).toEqual([0, 0, 1, 0]);
    lods[2].meshes[0].material = wall;
    city.setQuality(QUALITY_PRESETS.Ultra);
    expect(draw(2000)).toEqual([0, 0, 1, 0]);
  });

  it('falls back to the full index if a worker cannot start', async () => {
    const wall = new THREE.BoxGeometry();
    vi.stubGlobal('Worker', class { constructor() { throw new Error('Blocked'); } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await distantIndices([wall])).toEqual([]);
      expect(wall.index!.count).toBe(36);
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
