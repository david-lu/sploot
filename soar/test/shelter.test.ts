import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildingShelter } from '../src/shelter';

describe('sky cover', () => {
  it('rises across a covered floor without levelling off along its edge', () => {
    const geometry = new THREE.BufferGeometry();
    // A floor and the roof over it, 10 m square and 10 m apart.
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,  10, 0, 0,  10, 0, 10,  0, 0, 10,
      0, 10, 0,  10, 10, 0,  10, 10, 10,  0, 10, 10,
    ], 3));
    geometry.setIndex([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6]);
    const mesh = new THREE.Mesh(geometry);
    mesh.updateMatrixWorld();
    const { width, height, data } = buildingShelter(mesh).texture.image;
    const cover = (x: number, y = height / 2) => data![4 * (x + width * (y + height * (width / 2)))] / 255;
    // Three cells in, a jamb's share: 3 / hypot(3, 4). Four cells in, one storey.
    expect(cover(0)).toBeLessThan(0.12);
    expect(cover(3)).toBeCloseTo(3 / Math.hypot(3, 4), 1);
    expect(cover(4)).toBeCloseTo(4 / Math.hypot(4, 4), 1);
    expect(cover(width / 2)).toBeGreaterThan(0.85);
    for (let x = 1; x <= width / 2; x++) expect(cover(x)).toBeGreaterThanOrEqual(cover(x - 1));
    expect(cover(12)).toBeGreaterThan(cover(4) + 0.1);
    // The roof leaves the air above it open.
    expect(cover(width / 2, height - 1)).toBe(0);
  });
});
