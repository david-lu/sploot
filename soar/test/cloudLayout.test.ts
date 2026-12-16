import { describe, expect, it } from 'vitest';
import { generateClouds } from '../src/cloudLayout';
import { puffsOf } from '../src/puffs';
import { makeWorld, type Block } from '../src/world';

describe('cloud previews', () => {
  const map = makeWorld();

  it('leaves the startup sky and map alone and repeats a seed independently of earlier previews', () => {
    const before = JSON.stringify(map);
    const first = generateClouds(map, 0);
    const other = generateClouds(map, 1);
    expect(JSON.stringify(generateClouds(map, 0))).toBe(JSON.stringify(first));
    expect(first[0]).not.toEqual(other[0]);
    expect(first.find(c => c.shape === 'sea')).not.toEqual(other.find(c => c.shape === 'sea'));
    expect(map.clouds.every(c => c.seed === undefined)).toBe(true);
    expect(JSON.stringify(map)).toBe(before);
    // The clearance check grows a bank in isolation. Its real neighbours
    // in the renderer must not change even the small curls.
    const last = first.at(-1)!;
    const alone = puffsOf([last]);
    expect(puffsOf([other[0], last]).slice(-alone.length)).toEqual(alone);
  });

  it.each([7, 22, 72344])('raises banks beside walls, leaves roofs clear and caps the currents for seed %i', seed => {
    const clouds = generateClouds(map, seed);
    const beside = new Set<Block>();
    for (const [i, c] of clouds.entries()) {
      const puffs = puffsOf([c]);
      if (i < map.updrafts.length) {
        const [x, y, z] = map.updrafts[i].points.at(-1)!.pos;
        expect(c.shape).toBe('heap');
        expect((c.min[0] + c.max[0]) / 2).toBeCloseTo(x);
        expect((c.min[2] + c.max[2]) / 2).toBeCloseTo(z);
        expect(puffs.every(p => p.y - p.ry > y)).toBe(true);
      }

      // Check each actual ellipsoid against the approach above the roof
      // and its rim. A bank can stand close without entering the wall.
      let alongWall = false;
      const r = Math.max(c.max[0] - c.min[0], c.max[2] - c.min[2]);
      const near = map.blocks.filter(b => b.max[0] > c.min[0] - r && b.min[0] < c.max[0] + r
        && b.max[2] > c.min[2] - r && b.min[2] < c.max[2] + r);
      for (const p of puffs) for (const b of near) {
        const x = Math.max(0, b.min[0] - p.x, p.x - b.max[0]);
        const z = Math.max(0, b.min[2] - p.z, p.z - b.max[2]);
        const y = Math.max(0, b.max[1] - 30 - p.y, p.y - b.max[1] - 60);
        if ((Math.max(0, x - 20) / p.rx) ** 2 + (y / p.ry) ** 2 + (Math.max(0, z - 20) / p.rz) ** 2 < 1)
          throw new Error(`Cloud ${i} covers the roof at ${b.max}`);
        if (c.shape === 'sea') {
          const h2 = 1 - (x / p.rx) ** 2 - (z / p.rz) ** 2;
          if (h2 > 0 && p.y + p.ry * Math.sqrt(h2) > 0.4 * b.max[1])
            throw new Error(`Low bank ${i} hides too much of the wall at ${b.max}`);
        }
        if (c.shape !== 'heap' || p.y < b.min[1] || p.y > b.max[1]) continue;
        const gap = Math.hypot(x, z) - p.rx;
        if (gap < -4) throw new Error(`Cloud ${i} reaches ${-gap} m into the wall at ${b.max}`);
        if (gap < 25) {
          beside.add(b);
          alongWall = true;
        }
      }
      if (alongWall) {
        const top = Math.max(...puffs.map(p => p.y + p.ry));
        const bottom = Math.min(...puffs.map(p => p.y - p.ry));
        expect(top - bottom).toBeGreaterThan(200);
        expect(top - bottom).toBeGreaterThan(0.55 * r);
      }
    }
    expect(beside.size).toBeGreaterThan(10);
    expect(clouds.filter(c => c.shape === 'bed')).toHaveLength(map.clouds.filter(c => c.shape === 'bed').length);
    expect(clouds.filter(c => c.shape === 'sea')).toHaveLength(map.clouds.filter(c => c.shape === 'sea').length);
  });
});
