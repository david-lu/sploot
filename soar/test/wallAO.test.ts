import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildingShelter, CELL_STEPS } from '../src/shelter';
import { currentLook, PALETTE_REV, SKIES, upgradeLighting } from '../src/looks';
import { WALL_AO } from '../src/wallAO';

describe('wall occlusion', () => {
  it('admits side light through a broken wall but keeps narrow windows and the next room sheltered', () => {
    // One covered bay with a surviving post. A partition separates it
    // from a second bay with only a narrow window on the opposite side.
    const room = new THREE.Mesh(mergeGeometries([
      new THREE.BoxGeometry(16, 0.2, 16).translate(0, 4, 0),
      ...[-7.9, 7.9].map(x => new THREE.BoxGeometry(0.2, 8, 16).translate(x, 0, 0)),
      new THREE.BoxGeometry(16, 8, 0.2),
      new THREE.BoxGeometry(0.5, 8, 0.2).translate(0, 0, -7.9),
      ...[-4.2, 4.2].map(x => new THREE.BoxGeometry(7.6, 8, 0.2).translate(x, 0, 7.9)),
    ]));
    for (const turn of [0, 1, 2, 3]) {
      room.rotation.y = turn * Math.PI / 2;
      room.updateMatrixWorld();
      const { garden, texture, toUV } = buildingShelter(room);
      function sample(z: number) {
        const { data, width, height, depth } = texture.image;
        const p = new THREE.Vector3(0, 0, z).applyMatrix4(room.matrixWorld).applyMatrix4(toUV);
        const at = Math.floor(p.x * width) + width * (Math.floor(p.y * height) + height * Math.floor(p.z * depth));
        const x = Math.floor(p.x * 24), y = Math.floor(p.y * 48), slice = Math.floor(p.z * 24);
        const col = x + 24 * ((slice >> 2) & 1), layer = 5 + (slice >> 3);
        const side = garden.atlas.image.data![4 * (col + 48 * (y + 48 * layer)) + (slice & 3)];
        return { overhead: data![at * 4], side };
      }
      const broken = sample(-4), enclosed = sample(4);
      expect(broken.overhead).toBeGreaterThan(0.9 * 255);
      expect(Math.abs(broken.overhead - enclosed.overhead)).toBeLessThan(4);
      expect(broken.side).toBe(255);
      expect(enclosed.side).toBe(0);
    }
  });

  it('locates crossing slabs without shared edges and leaves the open side of a doorway clear', () => {
    const geometry = new THREE.BufferGeometry();
    // A floor at y=3.07, a wall at z=5.16, and a return on half the floor.
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 3.07, 0,  10, 3.07, 0,  10, 3.07, 10,  0, 3.07, 10,
      0, 0, 5.16,  10, 0, 5.16,  10, 10, 5.16,  0, 10, 5.16,
      4.37, 0, 0,  4.37, 10, 0,  4.37, 10, 5,  4.37, 0, 5,
    ], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11]);
    const mesh = new THREE.Mesh(geometry);
    mesh.scale.set(3, 2, 4);
    mesh.position.set(-5, 7, 2);
    mesh.updateMatrixWorld();
    const { texture, toUV } = buildingShelter(mesh);
    const { width, height, depth, data } = texture.image;
    const dims = new THREE.Vector3(width, height, depth);
    function plane(x: number, y: number, z: number, axis: number) {
      const cell = new THREE.Vector3(x, y, z).applyMatrix4(mesh.matrixWorld).applyMatrix4(toUV).multiply(dims).floor();
      const i = cell.x + width * (cell.y + height * cell.z);
      const value = data![4 * i + 1 + axis];
      if (value === 0) return null;
      return (cell.getComponent(axis) + 0.5 + (value - 128) / CELL_STEPS) * 10 / dims.getComponent(axis);
    }
    expect(plane(4.57, 3.2, 4.7, 0)).toBeCloseTo(4.37, 1);
    expect(plane(4.57, 3.2, 4.7, 1)).toBeCloseTo(3.07, 2);
    expect(plane(4.57, 3.2, 4.7, 2)).toBeCloseTo(5.16, 1);
    expect(plane(4.57, 3.2, 5.7, 0)).toBeNull();
    expect(plane(4.57, 8, 5.7, 1)).toBeNull();
  });

  it('widens the original wash once without changing custom brushes or lighting', () => {
    const original = {
      ...SKIES['Clear day'], cloudPalette: 'Clear day', cloudRev: PALETTE_REV, buildingRev: 3,
      wallStrength: 0.72, wallReach: 0.67, wallBrush: 1.18, wallBrushSize: 1.24, wallPigment: 'Indigo', skyFill: 1.5,
    };
    const saved = { ...original };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...original, ...WALL_AO });
    for (const edit of [{ wallAO: 'Off' }, { wallAO: 'Smooth' }, { wallStrength: 0 }, { wallReach: 0.5 },
      { wallBrush: 0 }, { wallBrushSize: 2 }, { wallPigment: 'Violet' }, { buildingRev: 4 }]) {
      const custom = { ...original, ...edit };
      upgradeLighting(custom);
      expect(custom).toEqual({ ...original, ...edit });
    }
  });

  it('removes the old indigo tint once and leaves edited wide brushes alone', () => {
    const preset = { ...SKIES['Clear day'], cloudPalette: 'Clear day', cloudRev: PALETTE_REV, buildingRev: 4 };
    const indigo = { ...preset, wallPigment: 'Indigo' };
    const saved = { ...indigo };
    upgradeLighting(saved);
    expect(saved).toEqual(preset);
    expect(saved.wallPigment).toBe('Neutral');
    for (const edit of [{ wallReach: 1.2 }, { wallPigment: 'Violet' }, { buildingRev: 5 }]) {
      const custom = { ...indigo, ...edit };
      upgradeLighting(custom);
      expect(custom).toEqual({ ...indigo, ...edit });
    }
  });

  it('softens the first facade preset once and preserves edited strengths', () => {
    const name = 'Apricot sky';
    for (const [buildingRev, facadeContrast, expected] of [[2, 0.7, 0.42], [2, 0, 0], [2, 0.55, 0.55], [3, 0.7, 0.7]]) {
      const saved = { ...SKIES[name], cloudPalette: name, cloudRev: PALETTE_REV, buildingRev, facadeContrast };
      upgradeLighting(saved);
      expect(saved.facadeContrast).toBe(expected);
    }
  });

  it('softens the old presets while preserving hand-edited wall and shadow settings', () => {
    const previous = {
      'High summer': { localShadowOpacity: 1 },
      'Storm light': { localShadowOpacity: 1, cloudShadowStrength: 0.87 },
      'Golden hour': { localShadowOpacity: 1 },
      'Last embers': { localShadowOpacity: 1, cloudShadowStrength: 0.68, cloudShadeMix: 0.7 },
      'Blue hour': { localShadowOpacity: 1, shadowEven: 0.1 },
      'Wind garden': { localShadowOpacity: 1 },
      'Apricot sky': { localShadowOpacity: 1 },
    };
    for (const [name, old] of Object.entries(previous)) {
      const saved = { ...SKIES[name], ...old, cloudPalette: name, cloudRev: PALETTE_REV, fov: 72 };
      const custom = { ...saved, wallStrength: 0.21 };
      const customSky = { ...saved, cloudShadowStrength: 0 };
      upgradeLighting(saved);
      expect(currentLook(saved)).toBe(name);
      expect(saved.localShadowOpacity).toBeLessThan(old.localShadowOpacity);
      expect(saved.fov).toBe(72);
      for (const edited of [custom, customSky]) {
        const original = structuredClone(edited);
        upgradeLighting(edited);
        expect(edited).toEqual(original);
      }
    }
  });

  it('upgrades existing looks without losing zero strength, disabled washes or hand-picked colours', () => {
    for (const [name, look] of Object.entries(SKIES)) {
      const saved = { ...look, cloudPalette: name, cloudRev: PALETTE_REV };
      for (const key of Object.keys(WALL_AO)) Reflect.deleteProperty(saved, key);
      const edit = { wallAO: 'Off', wallStrength: 0, wallBrush: 0, wallPigment: 'Burnt sienna' };
      const custom = { ...saved, ...edit };
      upgradeLighting(saved);
      upgradeLighting(custom);
      expect(currentLook(saved)).toBe(name);
      expect(custom).toMatchObject(edit);
      expect(currentLook(custom)).toBe('');
    }
  });
});
