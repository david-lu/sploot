import { describe, expect, test } from 'vitest';
import { makeWorld } from '../src/world';
import { bakePuffs, puffsOf, type Card } from '../src/puffs';

describe('puffs', () => {
  const world = makeWorld();
  const puffs = puffsOf(world.clouds);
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
  test('the field is solid inside a cloud and empty well away from all of them', () => {
    const f = bakePuffs(puffs);
    const at = (x: number, y: number, z: number) => {
      const i = Math.floor(((x - f.min[0]) / (f.max[0] - f.min[0])) * f.nx), j = Math.floor(((y - f.min[1]) / (f.max[1] - f.min[1])) * f.ny), k = Math.floor(((z - f.min[2]) / (f.max[2] - f.min[2])) * f.nz);
      return f.data[(k * f.nx + i) * f.ny + j];
    };
    // (The middle of the biggest puff, a little above its base.)
    const big = puffs.reduce((a, b) => (b.rx > a.rx ? b : a));
    expect(at(big.x, Math.max(big.y, big.base + 30), big.z)).toBeGreaterThan(200);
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
