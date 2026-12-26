import { describe, expect, it } from 'vitest';
import { designKit, KIT_RECIPES, type KitBlock } from '../src/kitBlocks';
import { KIT_TOWERS } from '../src/kitTowers';
import { layoutRuins } from '../src/ruins';
import { BOTTOM } from '../src/world';

const CITY = { half: 2400, cloud: BOTTOM - 60, floor: BOTTOM - 200, launch: { size: 20, top: 600 } };
const top = (bs: KitBlock[]) => Math.max(...bs.map(b => b.y1));
/** The highest roof at least a fifth of the footprint: where the kit's own roof is (above it, masts and plant). */
const roof = (bs: KitBlock[], w: number, d: number) => Math.max(...bs.filter(b => b.top.w * b.top.d >= 0.2 * w * d).map(b => b.y1));

describe('towers built of blocks', () => {
  it('builds each of the kit\'s thirteen towers of blocks: as broad and deep, its roof where the model\'s is', () => {
    expect(KIT_RECIPES.length).toBe(KIT_TOWERS.length);
    KIT_RECIPES.forEach((r, i) => {
      const t = KIT_TOWERS[i], h = r.tiers.reduce((a, tr) => a + tr.h, 0), bs = designKit(0, r.W, r.D, h, { recipe: i });
      expect(r.W).toBeCloseTo(t.size[0], 0);
      expect(r.D).toBeCloseTo(t.size[2], 0);
      expect(top(bs)).toBeCloseTo(h, 1);
      expect(Math.abs(roof(bs, r.W, r.D) / t.roof - 1)).toBeLessThan(0.1);
    });
  });

  it('fills any box it\'s given, to its top, never outside it', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const w = 16 + (seed * 37) % 50, d = 16 + (seed * 53) % 50, h = Math.max(w, d) * (1.4 + (seed % 7) * 0.8);
      const bs = designKit(seed, w, d, h, { style: seed % 2 ? 'scifi' : 'brutalist' });
      expect(bs.length).toBeGreaterThan(2);
      expect(Math.abs(top(bs) - h)).toBeLessThan(0.01 * h + 0.1);
      for (const b of bs) {
        expect(b.y1).toBeGreaterThan(b.y0);
        for (const f of [b.foot, b.top]) {
          expect(Number.isFinite(f.x + f.z + f.w + f.d)).toBe(true);
          expect(Math.abs(f.x) + f.w / 2).toBeLessThan(w * 0.53 + 0.5);
          expect(Math.abs(f.z) + f.d / 2).toBeLessThan(d * 0.53 + 0.5);
        }
      }
    }
  });

  it('makes most of the city the kit\'s shapes: its own towers, or built of blocks after them', () => {
    const { plan } = layoutRuins(7, CITY as never);
    const kit = new Set(plan.sections.filter(s => ['block', 'model'].includes(plan.kinds[s.kind].role)).map(s => s.building));
    expect(kit.size / plan.buildings.length).toBeGreaterThan(0.6);
    const built = plan.kinds.filter(k => k.role === 'block' && !k.cuts);
    // (Each one kind, its floors somewhere to land.)
    for (const k of built) expect(k.decks.length).toBeGreaterThan(0);
    expect(plan.kinds.some(k => k.role === 'block' && k.cuts)).toBe(true);
  });
});
