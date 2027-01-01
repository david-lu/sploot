import { describe, expect, it } from 'vitest';
import { buildMap, clusters, parseMap, sampleMap, type RuinMap } from '../src/ruinMap';
import { planDistrict } from '../src/cityPlan';
import { convexParts, cornerBite, rng, topBite, type RuinBox, type RuinPrism } from '../src/ruins';

const box = (x: number, z: number, w: number, d: number, y0: number, y1: number): RuinBox =>
  ({ min: [x - w / 2, y0, z - d / 2], max: [x + w / 2, y1, z + d / 2] });
const prism = (b: RuinBox): RuinPrism => ({ poly: [[b.min[0], b.min[2]], [b.max[0], b.min[2]], [b.max[0], b.max[2]], [b.min[0], b.max[2]]], y0: b.min[1], y1: b.max[1] });
const base = { kitTowers: false, damage: 0, style: 'mixed', bridges: false } as const;
const area = (p: number[][]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;

describe('ruin map', () => {
  it('builds the same city from the same map, and another from another seed', () => {
    const a = buildMap(sampleMap()), b = buildMap(sampleMap()), c = buildMap({ ...sampleMap(), seed: 8 });
    expect(JSON.stringify(a.plan.sections)).toBe(JSON.stringify(b.plan.sections));
    expect(JSON.stringify(a.plan.sections)).not.toBe(JSON.stringify(c.plan.sections));
    expect(a.plan.buildings.length).toBeGreaterThanOrEqual(3);
    expect(a.blocks.length).toBeGreaterThan(10);
  });

  it('lays a district out on purpose: street lines, a slot between towers, heights rising to the landmark', () => {
    let spans = 0;
    for (let seed = 1; seed <= 12; seed++) for (const rows of [1, 2]) {
      const d = planDistrict(seed, { blocks: 4, rows });
      // Nothing stands in the avenue but the landmark's podium and the plaza, at its two ends.
      for (const b of d.blocks) if (!d.spans.includes(b) && b.min[0] < -d.avenue.half + 0.01 && b.max[0] > d.avenue.half - 0.01) expect(b.min[2] >= d.avenue.head - 0.01 || b.max[2] <= d.avenue.foot + 0.01, `seed ${seed}`).toBe(true);
      for (const b of d.blocks) if (!d.spans.includes(b) && b.max[2] > d.avenue.foot && b.min[2] < d.avenue.head) expect(b.max[0] <= -d.avenue.half + 0.01 || b.min[0] >= d.avenue.half - 0.01, `seed ${seed}: in the avenue`).toBe(true);
      // The landmark is the tallest thing.
      expect(Math.max(...d.blocks.map(b => b.max[1]))).toBe(d.landmark.top);
      // Every block stands on the ground or on another, inside its street line (a waist's top may hang out over the
      // block it's on, never past the one under that); a span is held at its two ends, aloft over the avenue.
      const lot = (b: RuinBox) => d.lots.some(l => b.min[0] >= l.x0 - 0.01 && b.max[0] <= l.x1 + 0.01 && b.min[2] >= l.z0 - 0.01 && b.max[2] <= l.z1 + 0.01);
      for (const b of d.blocks.filter(b => b.min[1] > 0 && !d.spans.includes(b))) {
        expect(d.blocks.some(u => Math.abs(u.max[1] - b.min[1]) < 0.01 && b.min[0] < u.max[0] && b.max[0] > u.min[0] && b.min[2] < u.max[2] && b.max[2] > u.min[2]), `seed ${seed}`).toBe(true);
        if (b.max[2] < d.avenue.head && b.min[2] > d.avenue.foot) expect(lot(b), `seed ${seed}`).toBe(true);
      }
      for (const sp of d.spans) {
        expect(sp.min[1]).toBeGreaterThan(40);
        for (const x of [sp.min[0] + 1, sp.max[0] - 1]) expect(d.blocks.some(b => b !== sp && x > b.min[0] && x < b.max[0] && sp.min[2] >= b.min[2] && sp.max[2] <= b.max[2] && b.min[1] <= sp.min[1] && b.max[1] >= sp.max[1]), `seed ${seed}: a span held`).toBe(true);
      }
      // Snapped: plans to 2 m, heights to storeys.
      for (const b of d.blocks) { for (const v of [b.min[0], b.max[0], b.min[2], b.max[2]]) expect(Math.abs(v % 2)).toBeLessThan(1e-6); for (const v of [b.min[1], b.max[1]]) expect(Math.abs(v % 4)).toBeLessThan(1e-6); }
      // The gate towers either side of the avenue's foot are one the mirror of the other.
      const gate = d.lots.filter(l => l.kind === 'towers' && l.row === 0 && l.z0 === Math.min(...d.lots.map(q => q.z0)));
      expect(gate.length).toBe(2);
      const of = (l: (typeof gate)[0]) => d.blocks.filter(b => b.min[0] >= l.x0 - 0.01 && b.max[0] <= l.x1 + 0.01 && b.min[2] >= l.z0 - 0.01 && b.max[2] <= l.z1 + 0.01).map(b => [Math.abs(b.min[0] + b.max[0]), b.min[1], b.max[1], b.min[2], b.max[2]].join()).sort();
      expect(of(gate[0])).toEqual(of(gate[1]));
      // Heights rise up the avenue: the front row's tallest at its head above its tallest at its foot.
      const front = (l: (typeof d.lots)[0]) => Math.max(0, ...d.blocks.filter(b => b.min[0] >= l.x0 - 0.01 && b.max[0] <= l.x1 + 0.01 && b.min[2] >= l.z0 - 0.01 && b.max[2] <= l.z1 + 0.01).map(b => b.max[1]));
      const fronts = d.lots.filter(l => l.row === 0).sort((p, q) => p.z0 - q.z0);
      expect(front(fronts.at(-1)!), `seed ${seed}`).toBeGreaterThan(front(fronts[0]));
      // The damage: a few cutters, at least one of them through a tower.
      expect(d.cuts.length).toBeGreaterThanOrEqual(2);
      spans += d.spans.length;
    }
    // (Most districts have a lintel across the avenue.)
    expect(spans).toBeGreaterThan(12);
    // The same seed, the same district; another, another.
    expect(planDistrict(5)).toEqual(planDistrict(5));
    expect(planDistrict(5)).not.toEqual(planDistrict(6));
  });

  it('keeps a stacked block in its tower\'s style, and gives a block the style it asks for', () => {
    const blocks: RuinBox[] = [{ min: [-30, 0, -30], max: [30, 120, 30], style: 'brutalist' }, { min: [-20, 120, -20], max: [20, 240, 20] }, { min: [200, 0, 0], max: [240, 160, 40], style: 'scifi' }];
    for (let seed = 1; seed <= 8; seed++) {
      const { plan } = buildMap({ ...base, seed, blocks, cuts: [] });
      expect(plan.buildings.map(b => b.style)).toEqual(['brutalist', 'scifi']);
      expect(plan.sections.filter(s => s.pos[0] < 100).every(s => plan.kinds[s.kind].style === 'brutalist')).toBe(true);
    }
  });

  it('builds blocks near one another together, and those far apart on their own', () => {
    expect(clusters([box(0, 0, 40, 40, 0, 200), box(80, 0, 40, 40, 0, 200), box(600, 0, 40, 40, 0, 200), box(660, 0, 40, 40, 0, 100)])).toEqual([[0, 1], [2, 3]]);
  });

  it('keeps a far building as it was when another is moved', () => {
    const map: RuinMap = { ...sampleMap(), blocks: [box(0, 0, 44, 40, 0, 300), box(900, 0, 44, 40, 0, 260)], cuts: [] };
    const far = (m: RuinMap) => JSON.stringify(buildMap(m).plan.sections.filter(s => s.pos[0] > 500).map(s => [s.kind, s.pos, s.scale, s.turn]));
    const moved: RuinMap = { ...map, blocks: [box(40, 30, 44, 40, 0, 300), map.blocks[1]] };
    // (Kinds are numbered as they're made, so compare what each section is rather than its index.)
    const what = (m: RuinMap) => { const { plan } = buildMap(m); return JSON.stringify(plan.sections.filter(s => s.pos[0] > 500).map(s => [plan.kinds[s.kind].role, plan.kinds[s.kind].crown, plan.kinds[s.kind].seed, s.pos, s.scale, s.turn])); };
    expect(what(moved)).toBe(what(map));
    expect(far(map).length).toBeGreaterThan(10);
  });

  it('keeps the same design under a cut, even for old maps with kit towers enabled', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const m: RuinMap = { ...base, seed, blocks: [box(0, 0, 44, 40, 0, 300)], cuts: [], kitTowers: true };
      const a = buildMap(m).plan, b = buildMap({ ...m, cuts: [prism(box(18, -14, 40, 34, 200, 270))] }).plan;
      const intact = a.kinds[a.sections[0].kind], broken = b.kinds[b.sections[0].kind];
      expect(intact.role).toBe('block');
      expect(broken.cuts?.length).toBeGreaterThan(0);
      expect(broken.seed).toBe(intact.seed);
      expect(broken.blocks).toEqual(intact.blocks);
    }
  });

  it('keeps the design inside each block with its top at the authored height', () => {
    const blocks = [box(0, 0, 44, 40, 0, 300), box(70, 10, 36, 36, 0, 180), box(400, 0, 90, 80, 0, 240)];
    for (let seed = 1; seed <= 10; seed++) {
      const { plan } = buildMap({ ...base, seed, blocks, cuts: [] });
      for (const s of plan.sections) {
        const k = plan.kinds[s.kind];
        expect(k.role).toBe('block');
        // (Inside the block it was drawn as.)
        const turned = s.turn % 2 === 1, w = k.size[turned ? 2 : 0] * s.scale[turned ? 2 : 0], d = k.size[turned ? 0 : 2] * s.scale[turned ? 0 : 2];
        expect(blocks.some(b => s.pos[0] - w / 2 >= b.min[0] - 0.01 && s.pos[0] + w / 2 <= b.max[0] + 0.01 && s.pos[2] - d / 2 >= b.min[2] - 0.01 && s.pos[2] + d / 2 <= b.max[2] + 0.01), `seed ${seed}: ${k.role} ${k.crown ?? ''}`).toBe(true);
      }
      // (Each block's top is where it was drawn.)
      for (const b of blocks) expect(plan.sections.some(s => { const k = plan.kinds[s.kind]; return Math.abs(s.pos[1] + Math.max(k.roof ?? k.size[1], ...k.decks.map(dk => dk.y)) * s.scale[1] - b.max[1]) < 0.5 && s.pos[0] > b.min[0] && s.pos[0] < b.max[0]; }), `seed ${seed}`).toBe(true);
      // (And nothing to land on is above the highest of them.)
      expect(Math.max(...buildMap({ ...base, seed, blocks, cuts: [] }).blocks.map(b => b.max[1])), `seed ${seed}`).toBeLessThan(300.5);
    }
  });

  it('builds blocks stood on one another, each narrower, as one tower stepping in', () => {
    const blocks = [box(0, 0, 46, 40, 0, 190), box(2, -2, 36, 32, 190, 270), box(4, -4, 24, 22, 270, 330)];
    for (let seed = 1; seed <= 8; seed++) {
      const { plan, blocks: land } = buildMap({ ...base, seed, blocks, cuts: [] });
      expect(plan.buildings.length, `seed ${seed}`).toBe(1);
      // A lower block's top is somewhere to stand, round the foot of the one on it (where the ledge is broad
      // enough), and nothing to stand on is above the top one's.
      expect(land.some(l => Math.abs(l.max[1] - 270) < 0.5 || Math.abs(l.max[1] - 190) < 0.5), `seed ${seed}`).toBe(true);
      expect(Math.max(...land.map(l => l.max[1])), `seed ${seed}`).toBeLessThan(330.5);
      // The tower is as tall as its blocks: three shafts, each from its block's foot.
      for (const b of blocks) expect(plan.sections.some(s => Math.abs(s.pos[1] - b.min[1]) < 0.5), `seed ${seed}: a shaft from ${b.min[1]}`).toBe(true);
      // And every section is inside the block it's of, at its height.
      for (const s of plan.sections) {
        const k = plan.kinds[s.kind], turned = s.turn % 2 === 1, w = k.size[turned ? 2 : 0] * s.scale[turned ? 2 : 0], d = k.size[turned ? 0 : 2] * s.scale[turned ? 0 : 2];
        // A rooftop fitting is supported by the block ending at its
        // foot. A shaft belongs to the block beginning at its foot.
        const fitting = !s.column && k.role === 'block';
        const b = blocks.find(b => fitting ? Math.abs(s.pos[1] - b.max[1]) < 0.5 :
          s.pos[1] >= b.min[1] - 0.5 && s.pos[1] < b.max[1] - 0.5)!;
        expect(s.pos[0] - w / 2 >= b.min[0] - 0.01 && s.pos[0] + w / 2 <= b.max[0] + 0.01 && s.pos[2] - d / 2 >= b.min[2] - 0.01 && s.pos[2] + d / 2 <= b.max[2] + 0.01, `seed ${seed}: ${k.role} at ${s.pos[1]}`).toBe(true);
      }
    }
  });

  it('keeps the notch in seeded corner cuts with only two convex volumes', () => {
    const rect = { x0: -25, x1: 25, z0: -18, z1: 18 };
    for (let seed = 1; seed <= 128; seed++) {
      const bite = topBite(rect, 160, 50, rng(seed));
      expect(bite).toEqual(topBite(rect, 160, 50, rng(seed)));
      expect(bite.poly).toHaveLength(8);
      const parts = convexParts(bite.poly);
      expect(parts).toHaveLength(2);
      expect(area(parts[0]) + area(parts[1])).toBeCloseTo(area(bite.poly), 6);
    }
  });

  it('keeps small corner cuts simple when the grid would merge vertices', () => {
    const snap = (v: number) => 2 * Math.round(v / 2);
    for (const dx of [-3.3, 3.3]) for (const dz of [-4, 4]) for (let seed = 1; seed <= 40; seed++) {
      const poly = cornerBite(1, 1, dx, dz, rng(seed), snap);
      expect(poly.length).toBeGreaterThanOrEqual(4);
      expect(poly.every(([x, z]) => x === snap(x) && z === snap(z))).toBe(true);
      expect(new Set(poly.map(p => p.join())).size).toBe(poly.length);
      expect(convexParts(poly).reduce((s, p) => s + area(p), 0)).toBeCloseTo(area(poly), 6);
    }
  });

  it('splits any polygon into convex pieces that cover it', () => {
    const l: [number, number][] = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]];
    const star: [number, number][] = Array.from({ length: 10 }, (_, i) => { const a = (i / 10) * Math.PI * 2, r = i % 2 ? 8 : 20; return [Math.cos(a) * r, Math.sin(a) * r]; });
    for (const poly of [l, [...l].reverse(), star]) {
      const parts = convexParts(poly);
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.reduce((s, p) => s + area(p), 0)).toBeCloseTo(area(poly), 6);
      for (const p of parts) for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length], c = p[(i + 2) % p.length];
        expect((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).toBeGreaterThanOrEqual(-1e-9);
      }
    }
    expect(convexParts([[0, 0], [10, 0], [10, 10], [0, 10]])).toHaveLength(1);
  });

  it('takes a chunk out wherever a polygon is drawn: through a top, and a concave one', () => {
    const block = box(0, 0, 44, 40, 0, 300), ground = (x: number, z: number, plan: ReturnType<typeof buildMap>) =>
      Math.max(-Infinity, ...plan.blocks.filter(b => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2]).map(b => b.max[1]));
    for (let seed = 1; seed <= 8; seed++) {
      // Force a full-width roof by standing a narrow penthouse at the back.
      // A free-standing tower can have open sky at either of these points.
      const stacked = [block, box(0, 13, 8, 8, 300, 312)];
      const whole = buildMap({ ...base, seed, blocks: stacked, cuts: [] });
      // A bite out of a top corner, up past the roof: the top itself is cut, and there's a floor at the bite's foot.
      const bite = buildMap({ ...base, seed, blocks: stacked, cuts: [{ poly: [[4, -24], [26, -24], [26, 2], [12, 6]], y0: 260, y1: 320 }] });
      // (A top has its own shape, but its highest roof is the block's top.)
      expect(ground(17, -14, whole), `seed ${seed}`).toBeCloseTo(300, 0);
      expect(ground(-12, 10, bite), `seed ${seed}: the roof away from the bite`).toBeCloseTo(300, 0);
      expect(ground(17, -14, bite), `seed ${seed}: the roof in the bite`).toBeLessThan(290);
      // (The floor the bite leaves at its foot, somewhere in it.)
      expect(bite.blocks.some(b => b.max[1] > 240 && b.max[1] < 290 && b.max[0] > 4 && b.min[0] < 26 && b.max[2] > -24 && b.min[2] < 6), `seed ${seed}: the floor the bite leaves`).toBe(true);
      expect(bite.plan.sections.some(s => bite.plan.kinds[s.kind].roofed)).toBe(true);
      // An L drawn round a corner: both its arms cut, the corner it goes round left standing.
      const l = buildMap({ ...base, seed, blocks: [block], cuts: [{ poly: [[-30, -28], [30, -28], [30, -12], [-14, -12], [-14, 28], [-30, 28]], y0: 96, y1: 144 }] });
      const cuts = l.plan.sections.flatMap(s => l.plan.kinds[s.kind].cuts ?? []);
      expect(cuts.length, `seed ${seed}`).toBeGreaterThanOrEqual(2);
      expect(cuts.every(c => c.planes && c.planes.length >= 5)).toBe(true);
    }
  });

  it('reads back what it saved, and refuses what isn\'t a map', () => {
    expect(parseMap(JSON.stringify(sampleMap()))).toEqual(sampleMap());
    // (A map saved when cutters were boxes: each its four corners.)
    const old = parseMap(JSON.stringify({ seed: 3, blocks: [box(0, 0, 40, 40, 0, 200)], cuts: [box(10, 10, 20, 20, 100, 140)] }));
    expect(old?.cuts).toEqual([{ poly: [[0, 0], [20, 0], [20, 20], [0, 20]], y0: 100, y1: 140 }]);
    expect(parseMap('{"seed":1}')).toBeUndefined();
    expect(parseMap('not json')).toBeUndefined();
  });

  it('keeps independently shaped impacts and wall collapse on export', () => {
    const m = sampleMap();
    m.cuts[0].impact = { seed: 3, noise: 0.95 };
    m.destruction = { seed: 5, level: 0.75, edges: 1, rebar: 0.5, debris: 0.25 };
    expect(parseMap(JSON.stringify(m))).toEqual(m);
    m.cuts[0].impact.seed = -2;
    expect(parseMap(JSON.stringify(m))).toBeUndefined();
  });

  it('round-trips destruction controls and bounds values from imported maps', () => {
    const m = { ...sampleMap(), destruction: { seed: 90, edges: 1, rebar: 0, debris: 0.25 } };
    expect(parseMap(JSON.stringify(m))).toEqual(m);
    expect(parseMap(JSON.stringify({ ...m, destruction: { seed: 1.6, edges: 2, rebar: -4 } }))?.destruction)
      .toEqual({ seed: 2, edges: 1, rebar: 0, debris: 0.8 });
    expect(parseMap(JSON.stringify({ ...m, destruction: null }))).toBeUndefined();
  });
});
