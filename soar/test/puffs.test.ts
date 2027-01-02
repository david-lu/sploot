import { describe, expect, test } from 'vitest';
import { makeWorld, random, SEA_BASE, SEA_SIZE, type Cloud } from '../src/world';
import { bakePuffs, bakeSea, puffsOf, SEA_RELIEF, type Card, type Puff, type PuffMeta } from '../src/puffs';

// Along the segment joining the centres, how much of the segment lies
// inside each ellipsoid? Leave overlap for the shader's surface roughness.
function joined(a: Puff, b: Puff) {
  const x = a.x - b.x, y = a.y - b.y, z = a.z - b.z;
  const reach = (p: Puff) => 1 / Math.sqrt((x / p.rx) ** 2 + (y / p.ry) ** 2 + (z / p.rz) ** 2);
  return reach(a) + reach(b) > 1.1;
}

describe('puffs', () => {
  const world = makeWorld();
  const meta: PuffMeta = { cloud: [], form: [] };
  const puffs = puffsOf(world.clouds, 11, undefined, meta);
  test('every cloud gets puffs, each a real size', () => {
    expect(puffs.length).toBeGreaterThan(world.clouds.length);
    for (const p of puffs) {
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
      expect(Math.min(p.rx, p.ry, p.rz)).toBeGreaterThan(0);
    }
  });
  test('the same world grows the same clouds', () => {
    expect(puffsOf(world.clouds)).toEqual(puffs);
  });
  test('the starting sky uses both profiles and keeps their lift off the lower deck', () => {
    const banks = world.clouds.filter(b => b.profile);
    expect(banks.some(b => b.profile === 'tower')).toBe(true);
    expect(banks.some(b => b.profile === 'bank')).toBe(true);
    expect(banks.every(b => b.shape === 'heap' && b.min[1] > 900)).toBe(true);
    expect(puffs.every((p, i) => world.clouds[meta.cloud[i]].profile
      ? p.activity !== undefined && p.activity >= 0 && p.activity <= 1
      : p.activity === undefined)).toBe(true);
  });
  test('a rising tower has one high crown, a stepped bank has two unequal shoulders', () => {
    const crown = (profile: Cloud['profile'], seed: number, width: number, height: number) => {
      const r = width / 2;
      const bank = puffsOf([{ shape: 'heap', min: [-r, 1700, -r], max: [r, 1700 + height, r], profile, seed }]);
      const bearing = 2 * Math.PI * random(12 + seed)();
      // Project the actual surface onto a vertical plane along the bank.
      return (u: number) => Math.max(...bank.map(p => {
        const offset = (p.x * Math.cos(bearing) + p.z * Math.sin(bearing) - u * width) / p.rx;
        return Math.abs(offset) < 1 ? (p.y - 1700 + p.ry * Math.sqrt(1 - offset * offset)) / width : 0;
      }));
    };
    const tower = crown('tower', 23, 1460, 949), steps = crown('bank', 31, 1900, 893);
    expect(tower(0.08)).toBeGreaterThan(0.95);
    expect(tower(-0.25)).toBeLessThan(0.7 * tower(0.08));
    expect(steps(-0.2)).toBeGreaterThan(0.52);
    expect(steps(0.22)).toBeGreaterThan(steps(-0.2) + 0.1);
    expect(steps(0)).toBeGreaterThan(0.42);
  });
  test('small folds gather in patches with quieter stretches between them', () => {
    // Count nearby tips on the rising mass, excluding the flat shelf. Compare
    // deciles so a single isolated curl or a single busy spot cannot pass.
    let quiet = 0, busy = 0;
    for (let seed = 0; seed < 8; seed++) {
      const profile = seed % 2 ? 'bank' : 'tower';
      const b: Cloud = {
        shape: 'heap', profile, seed, min: [-800, 0, -800], max: [800, profile === 'tower' ? 1040 : 752, 800],
      };
      const tips = puffsOf([b]).filter(p => p.y > 300 && p.rx < 80);
      expect(tips.length).toBeGreaterThan(100);
      expect(tips.some(p => p.activity === 0)).toBe(true);
      expect(tips.some(p => p.activity! > 0.6)).toBe(true);
      const density = tips.map(p => {
        let count = 0;
        for (const q of tips) {
          if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 + (p.z - q.z) ** 2 < 176 ** 2) count++;
        }
        return count;
      }).sort((a, b) => a - b);
      quiet += density[Math.floor(density.length * 0.1)];
      busy += density[Math.floor(density.length * 0.9)];
    }
    expect(busy).toBeGreaterThan(quiet * 3.3);
  });
  test.each(['tower', 'bank'] as const)('the folds of a %s stay joined across seeds', profile => {
    for (const seed of [0, 1, 7, 23, 31, 107]) {
      const b: Cloud = { shape: 'heap', min: [0, 1000, 0], max: [1120, 1640, 990], profile, seed };
      const rolls = puffsOf([b], 11, undefined, undefined, true);
      for (let j = 1; j < rolls.length; j++) {
        let k = j - 1;
        while (k >= 0 && !joined(rolls[j], rolls[k])) k--;
        if (k < 0) throw new Error(`Detached fold ${j} for ${profile}, seed ${seed}`);
      }
    }
  });
  test('switching a crown preserves the other banks and their lighting metadata', () => {
    const first: Cloud = { min: [0, 1200, 0], max: [1200, 1780, 1000], shape: 'heap' };
    const next: Cloud = { min: [1300, 800, 0], max: [2050, 1090, 650], shape: 'heap' };
    const rest = (profile?: Cloud['profile']) => {
      const meta: PuffMeta = { cloud: [], form: [] };
      const all = puffsOf([{ ...first, profile }, next], 11, undefined, meta, true);
      expect(meta.cloud).toHaveLength(all.length);
      return { form: meta.form.slice(6), puffs: all.filter((_, i) => meta.cloud[i] === 1) };
    };
    expect(rest('tower')).toEqual(rest());
    expect(rest('bank')).toEqual(rest());
  });
  test('lifting the billows of a heap keeps their roots, spacing and count', () => {
    // An untyped bank grows the same rolls and billows without the lift.
    const bank: Cloud = { min: [-450, 1600, -338], max: [450, 1870, 338], seed: 1021 };
    const original = puffsOf([bank], 11, undefined, undefined, true);
    const raised = puffsOf([{ ...bank, shape: 'heap' }], 11, undefined, undefined, true);
    expect(raised).toHaveLength(original.length);
    let taller = 0;
    for (const [i, p] of raised.entries()) {
      const q = original[i];
      expect([p.x, p.z, p.rx, p.rz]).toEqual([q.x, q.z, q.rx, q.rz]);
      expect(p.y - p.ry).toBeCloseTo(q.y - q.ry, 8);
      if (q.y <= bank.min[1]) expect(p).toEqual(q);
      if (p.ry > q.ry) taller++;
    }
    expect(taller).toBeGreaterThan(0);
    expect(taller).toBeLessThan(original.length);
  });
  test('small high heaps grow attached shoulder folds without moving the base or reseeding nearby banks', () => {
    // All the rolls here are too small for the large billow pass.
    const bank: Cloud = { min: [-108, 1600, -108], max: [108, 1755, 108], seed: 5, shape: 'heap' };
    const rolls = puffsOf([bank]);
    const full = puffsOf([bank], 11, undefined, undefined, true);
    expect(full.slice(0, rolls.length)).toEqual(rolls);
    const folds = full.slice(rolls.length);
    expect(folds.length).toBeGreaterThan(0);
    for (const p of folds) {
      expect(p.y - p.ry).toBeGreaterThanOrEqual(bank.min[1]);
      expect(rolls.some(q => joined(q, p))).toBe(true);
    }
    const nearby: Cloud = { ...bank, seed: 8, min: [400, 1600, -108], max: [616, 1755, 108] };
    const meta: PuffMeta = { cloud: [], form: [] };
    const both = puffsOf([nearby, bank], 11, undefined, meta, true);
    expect(both.filter((_, i) => meta.cloud[i] === 1)).toEqual(full);
  });
  test('a broad high heap grows connected heads above its original crown', () => {
    const bank: Cloud = { min: [-263, 1600, -214], max: [263, 1814, 214], seed: 7919, shape: 'heap' };
    const rolls = puffsOf([bank]);
    const full = puffsOf([bank], 11, undefined, undefined, true);
    const top = Math.max(...rolls.map(p => p.y + p.ry));
    expect(full.slice(0, rolls.length)).toEqual(rolls);
    // Look for a group of folds at least two field cells above the old top.
    const high = full.filter(p => p.y + p.ry > top + 76);
    expect(high.length).toBeGreaterThan(1);
    for (const [i, p] of full.entries()) {
      if (p.y + p.ry <= top) continue;
      expect(p.y - p.ry).toBeGreaterThanOrEqual(bank.min[1]);
      expect(full.slice(0, i).some(q => joined(q, p))).toBe(true);
    }
  });
  test('shallow heaps vary between low banks and connected high crowns', () => {
    const height = 270;
    const tops = Array.from({ length: 48 }, (_, i) => {
      const bank = puffsOf([{ min: [-450, 0, -338], max: [450, height, 338], shape: 'heap', seed: 1021 * i }]);
      const top = Math.max(...bank.map(p => p.y + p.ry));
      // Check the entire rising column, including the join to the
      // lower bank, so a detached tip cannot count as extra height.
      for (const [j, puff] of bank.entries()) {
        if (puff.y + puff.ry <= height) continue;
        expect(bank.slice(0, j).some(parent => joined(puff, parent))).toBe(true);
      }
      return top / height;
    });
    expect(tops.filter(h => h < 1.05).length).toBeGreaterThan(8);
    expect(tops.filter(h => h > 1.2).length).toBeGreaterThan(8);
  });
  test.each(['heap', 'streak'] as const)('a %s grows in varied directions without stretching its folds', shape => {
    // Measure the actual silhouettes from below, including the farthest
    // curls. Rotating a stretched bank would still leave its folds elongated.
    const directions = new Set<number>();
    let i = 0;
    for (const [ci, box] of world.clouds.entries()) {
      const start = i;
      while (meta.cloud[i] === ci) i++;
      if (box.shape !== shape) continue;
      const bank = puffs.slice(start, i);
      expect(bank.every(p => Math.max(p.rx, p.rz) < 1.4 * Math.min(p.rx, p.rz))).toBe(true);
      const spans = Array.from({ length: 8 }, (_, k) => {
        const dx = Math.cos(k * Math.PI / 8), dz = Math.sin(k * Math.PI / 8);
        let lo = Infinity, hi = -Infinity;
        for (const p of bank) {
          const at = dx * p.x + dz * p.z, radius = Math.hypot(dx * p.rx, dz * p.rz);
          lo = Math.min(lo, at - radius);
          hi = Math.max(hi, at + radius);
        }
        return hi - lo;
      });
      const long = Math.max(...spans), short = Math.min(...spans);
      expect(long).toBeLessThan(2.1 * short);
      // Nearly circular silhouettes have no clear direction.
      if (long > 1.12 * short) directions.add(spans.indexOf(long));
    }
    expect(directions.size).toBeGreaterThanOrEqual(6);
  });
  test.each(['heap', 'streak'] as const)('a %s has a rolling underside through the middle of the cloud', shape => {
    const h = shape === 'heap' ? 330 : 130, depth = 580;
    const cloud = puffsOf([{ min: [-500, 0, -depth / 2], max: [500, h, depth / 2], shape }]);
    const f = bakePuffs(cloud, 6);
    // Look up through the central half of the footprint. Use the first
    // solid voxel so hidden overlaps cannot count as visible relief.
    const heights: number[] = [];
    for (let z = -140; z <= 140; z += 35) for (let x = -250; x <= 250; x += 50) {
      const i = Math.floor((x - f.min[0]) * f.nx / (f.max[0] - f.min[0]));
      const k = Math.floor((z - f.min[2]) * f.nz / (f.max[2] - f.min[2]));
      const start = (k * f.nx + i) * f.ny;
      const j = f.data.subarray(start, start + f.ny).findIndex(v => v >= 128);
      expect(j).toBeGreaterThanOrEqual(0);
      heights.push(f.min[1] + (j + 0.5) * (f.max[1] - f.min[1]) / f.ny);
    }
    // Discount the extremes so one low puff cannot pass on its own.
    // A thin streak also needs relief relative to its width to read from below.
    heights.sort((a, b) => a - b);
    const trim = Math.floor(heights.length * 0.1);
    expect(heights[trim]).toBeLessThan(-0.16 * h);
    expect(heights[heights.length - 1 - trim] - heights[trim]).toBeGreaterThan(Math.max(0.2 * h, 0.07 * depth));
  });
  test('the rider can reach the top of each current before entering its cloud', () => {
    // The updraft caps come first. Intersect their actual lower curves
    // at the end of the flight path, including the small overlapping curls.
    let i = 0;
    for (const [ci, updraft] of world.updrafts.entries()) {
      const [x, y, z] = updraft.points.at(-1)!.pos;
      let base = Infinity;
      while (meta.cloud[i] === ci) {
        const p = puffs[i++];
        const h2 = 1 - ((x - p.x) / p.rx) ** 2 - ((z - p.z) / p.rz) ** 2;
        if (h2 >= 0) base = Math.min(base, p.y - p.ry * Math.sqrt(h2));
      }
      expect(Number.isFinite(base)).toBe(true);
      expect(base).toBeGreaterThan(y);
    }
  });
  test('the cloud sea has low wind-stretched banks and groups of high crests', () => {
    const banks = world.clouds.filter(c => c.shape === 'sea');
    const rolls = banks.filter(({ min, max }) => max[1] < 20 && max[0] - min[0] > 2 * (max[2] - min[2]));
    expect(rolls.length).toBeGreaterThan(banks.length * 0.1);

    // Measure the surface that is actually visible from above. Average
    // over several neighbouring banks so isolated spikes cannot pass.
    const size = 256, span = 16;
    const tile = bakeSea(world.clouds, puffs, meta, size)!;
    const heights: number[] = [];
    for (let z = 0; z < size; z += span) for (let x = 0; x < size; x += span) {
      let sum = 0;
      for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) sum += tile[(z + j) * size + x + i];
      heights.push(SEA_BASE + SEA_RELIEF * sum / (255 * span * span));
    }
    expect(heights.filter(h => h < -40).length).toBeGreaterThan(heights.length * 0.1);
    expect(heights.filter(h => h > 50).length).toBeGreaterThan(heights.length * 0.1);
    // Even a nearly flat deck can vary over kilometres. Measure the
    // relief between neighbouring shoulders at the scale seen in flight.
    const offset = Math.round(180 * size / SEA_SIZE);
    let rise = 0;
    for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
      const here = tile[z * size + x], next = tile[z * size + (x + offset) % size];
      rise += Math.abs(next - here) * SEA_RELIEF / 255;
    }
    expect(rise / tile.length).toBeGreaterThan(50);
  });
  test('extending the map does not thicken the shadow above a cloud', () => {
    const bank = { x: 0, y: 0, z: 0, rx: 200, ry: 200, rz: 200 };
    const bake = (x: number) => bakePuffs([bank, { ...bank, x }], 22, [64, 64, 64]);
    const near = bake(500), far = bake(1900);
    expect(far.nx).toBe(64);
    expect(far.band).toBeCloseTo(near.band);
  });
  test('the distant sea wraps both axes and keeps the highest bank without baking floating clouds', () => {
    const sea = world.clouds.find(c => c.shape === 'sea')!;
    const heap = world.clouds.find(c => c.shape === 'heap')!;
    const size = 32, edge = SEA_SIZE / 2, radius = SEA_SIZE / size;
    const bank = { x: edge, y: SEA_BASE + 100, z: -edge, rx: radius, ry: 100, rz: radius };
    const high = { ...bank, y: 1000 };
    const tile = bakeSea([sea, heap], [bank, { ...bank, y: SEA_BASE }, high], { cloud: [0, 0, 1], form: [] }, size)!;
    const peak = Math.round((100 + 100 * Math.sqrt(0.5)) * 255 / SEA_RELIEF);
    expect([tile[0], tile[size - 1], tile[size * (size - 1)], tile[size * size - 1]]).toEqual(Array(4).fill(peak));
    expect(tile.filter(v => v > 0)).toHaveLength(4);
    expect(bakeSea([heap], [high], { cloud: [0], form: [] }, size)).toBeNull();
  });
  test('each visible cloud has a filled base and every billow joins the same cloud', () => {
    expect(meta.form).toHaveLength(world.clouds.length * 6);
    expect(meta.cloud).toHaveLength(puffs.length);
    let i = 0;
    for (const [ci, box] of world.clouds.entries()) {
      const start = i;
      while (meta.cloud[i] === ci) i++;
      expect(i).toBeGreaterThan(start);
      if (box.shape === 'bed') continue;
      expect(i - start).toBeGreaterThan(1);
      const base = puffs[start];
      expect(base.rx).toBeGreaterThan((box.max[0] - box.min[0]) / 3);
      expect(base.rz).toBeGreaterThan((box.max[2] - box.min[2]) / 3);
      expect(base.y - base.ry).toBeLessThan(box.min[1]);
      for (let j = start + 1; j < i; j++) {
        let k = j - 1;
        while (k >= start && !joined(puffs[j], puffs[k])) k--;
        if (k < start) throw new Error(`Detached puff ${j} in cloud ${ci}`);
      }
    }
    expect(i).toBe(puffs.length);
  });
  test('the field is solid inside a cloud and empty well away from all of them', () => {
    const f = bakePuffs(puffs);
    const at = (x: number, y: number, z: number) => {
      const i = Math.floor(((x - f.min[0]) / (f.max[0] - f.min[0])) * f.nx), j = Math.floor(((y - f.min[1]) / (f.max[1] - f.min[1])) * f.ny), k = Math.floor(((z - f.min[2]) / (f.max[2] - f.min[2])) * f.nz);
      return f.data[(k * f.nx + i) * f.ny + j];
    };
    // (The middle of the biggest puff.)
    const big = puffs.reduce((a, b) => (b.rx > a.rx ? b : a));
    expect(at(big.x, big.y, big.z)).toBeGreaterThan(200);
    // (Its corner of the field: padding, nothing.)
    expect(f.data[0]).toBe(0);
  });
  test('the cards come with the same clouds, each a sensible size', () => {
    const cards: Card[] = [];
    const withCards = puffsOf(world.clouds, 11, cards);
    expect(withCards.length).toBeGreaterThan(0);
    expect(cards.length).toBeGreaterThan(world.clouds.length / 4);
    for (const c of cards) {
      expect(Number.isFinite(c.x + c.y + c.z + c.w + c.h)).toBe(true);
      expect(c.w).toBeGreaterThan(5);
      expect(Math.abs(c.flip)).toBe(1);
    }
  });
});
