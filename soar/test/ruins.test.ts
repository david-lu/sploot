import { describe, expect, it } from 'vitest';
import { BOTTOM, makeWorld } from '../src/world';
import { ROUND_MODELS, RuinCity, inCut, inCut3, keepRuins, layoutRuins, ruinKinds, subtractRects, type RuinBox } from '../src/ruins';
import { kindGeometry } from '../src/ruinMeshes';

const CITY = { half: 2400, cloud: BOTTOM - 60, floor: BOTTOM - 200, launch: { size: 20, top: 600 } };
const box = (x: number, z: number, w: number, d: number, y0: number, y1: number): RuinBox =>
  ({ min: [x - w / 2, y0, z - d / 2], max: [x + w / 2, y1, z + d / 2] });

describe('ruin generator', () => {
  it('gives the same building for the same seed and boxes, and another for another seed', () => {
    const make = (seed: number) => {
      const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
      c.add(seed, [box(0, 0, 40, 30, CITY.floor, 260), box(0, 0, 24, 20, 260, 340), box(70, 0, 30, 30, CITY.floor, 220)]);
      return JSON.stringify({ s: c.sections, b: c.blocks });
    };
    expect(make(5)).toBe(make(5));
    expect(make(5)).not.toBe(make(6));
  });

  it('caps a box that another stands on, so its roof round the upper one is somewhere to stand', () => {
    const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
    const roofs = c.add(3, [box(0, 0, 60, 60, CITY.floor, 200), box(0, 0, 24, 24, 200, 320)], { setbacks: false });
    const podium = roofs.filter((b) => Math.abs(b.max[1] - 200) < 8);
    expect(podium.length).toBeGreaterThan(0);
    // The upper tower's own footprint is carved out of the podium's deck.
    for (const p of podium) expect(p.max[0] <= -12 || p.min[0] >= 12 || p.max[2] <= -12 || p.min[2] >= 12).toBe(true);
    // The upper one has a top of its own, whole or broken into steps.
    expect(roofs.some((b) => b.max[1] > 290)).toBe(true);
  });

  it('spirals ledges up a stack of slabs, each body a storey of them, open only where the next slab leaves it', () => {
    const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
    const roofs = c.add(9, [box(0, 0, 32, 28, CITY.floor, 330)], { style: 'brutalist', plan: 'rect', family: 0, top: 'head', setbacks: false, lobby: false });
    // Below the head, a ledge every slab (12 m), turning to a new side each time.
    const ledges = roofs.filter((b) => b.max[1] < 300).sort((a, b) => a.max[1] - b.max[1]);
    expect(ledges.length).toBeGreaterThan(20);
    const middles = ledges.slice(0, 4).map((b) => [Math.sign(Math.round((b.min[0] + b.max[0]) / 2)), Math.sign(Math.round((b.min[2] + b.max[2]) / 2))].join());
    expect(new Set(middles).size).toBe(4);
    // None under the head: its foot covers the top slab.
    const head = c.sections.find((s) => c.kinds[s.kind].crown === 'head')!;
    expect(ledges.every((b) => b.max[1] < head.pos[1] - 0.5)).toBe(true);
  });

  it('only reaches a crown out where the neighbours leave room for it', () => {
    // Pairs of sleek towers 6 m apart: no saucers or halos between them.
    const crowns = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((seed) => {
      const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
      c.add(seed, [box(-18, 0, 30, 30, CITY.floor, 300), box(18, 0, 30, 30, CITY.floor, 300)], { style: 'scifi', plan: 'chamfer', bridges: 0 });
      return c.sections.map((s) => c.kinds[s.kind].crown).filter(Boolean);
    });
    expect(crowns.length).toBeGreaterThan(0);
    expect(crowns.every((k) => k !== 'saucer' && k !== 'halo')).toBe(true);
  });

  it('subtracts holes from a rect without overlap or loss', () => {
    const parts = subtractRects({ x0: 0, z0: 0, x1: 10, z1: 10 }, [{ x0: 3, z0: 3, x1: 6, z1: 6 }]);
    const area = parts.reduce((a, r) => a + (r.x1 - r.x0) * (r.z1 - r.z0), 0);
    expect(area).toBeCloseTo(100 - 9);
  });
});

describe('ruined city layout', () => {
  const { plan, blocks } = layoutRuins(7, CITY);
  // (The same city with none built of blocks: every family's whole repertoire, as before the kit's blocks.)
  const families = layoutRuins(7, { ...CITY, kit: 0 }).plan;

  it('is half brutalist, half sci-fi', () => {
    const brutal = plan.buildings.filter((b) => b.style === 'brutalist').length;
    expect(plan.buildings.length).toBeGreaterThan(100);
    expect(brutal / plan.buildings.length).toBeGreaterThan(0.38);
    expect(brutal / plan.buildings.length).toBeLessThan(0.62);
  });

  it('has plenty of roofs to stand on, some buildings with several', () => {
    const big = blocks.filter((b) => b.max[0] - b.min[0] >= 8 && b.max[2] - b.min[2] >= 8);
    expect(big.length).toBeGreaterThan(300);
    for (const b of blocks) {
      expect(b.min[1]).toBeLessThan(b.max[1]);
      for (const v of [...b.min, ...b.max]) expect(Number.isFinite(v)).toBe(true);
    }
    const broken = plan.sections.filter((s) => plan.kinds[s.kind].role === 'broken' && (s.roofs?.length ?? 0) > 1);
    expect(broken.length).toBeGreaterThan(20);
  });

  it('uses every role of the kit, and every crown', () => {
    const roles = new Set(families.sections.map((s) => families.kinds[s.kind].role));
    for (const r of ['body', 'breach', 'lobby', 'cap', 'crown', 'broken', 'bridge', 'ring']) expect(roles).toContain(r);
    const crowns = new Set(families.sections.map((s) => families.kinds[s.kind].crown));
    for (const c of ['head', 'frame', 'bunker', 'stepped', 'louvre', 'saucer', 'prongs', 'halo', 'spire', 'wedge', 'crest', 'mitre', 'horns', 'flare']) expect(crowns).toContain(c);
    const systems = new Set(families.sections.map((s) => families.kinds[s.kind].system));
    for (const f of ['jenga', 'monolith', 'outrigger', 'slot', 'obelisk', 'ringed', 'podded']) expect(systems).toContain(f);
  });

  it('stands the kit\'s own towers whole among the generated ones, every one but the round ones, each with floors of its own', () => {
    const towers = plan.sections.filter((s) => plan.kinds[s.kind].role === 'model');
    expect(towers.length).toBeGreaterThan(plan.buildings.length * 0.2);
    expect(towers.length).toBeLessThan(plan.buildings.length * 0.6);
    const stood = new Set(towers.map((s) => plan.kinds[s.kind].model));
    expect(stood.size).toBe(13 - ROUND_MODELS.size);
    for (const i of ROUND_MODELS) expect(stood.has(i)).toBe(false);
    for (const s of towers) {
      expect(s.roofs?.length).toBeGreaterThan(0);
      // (As modelled, or stretched a little: never squashed flat or pulled thin.)
      const [sx, sy, sz] = s.scale;
      expect(sy / Math.min(sx, sz)).toBeGreaterThan(0.7);
      expect(sy / Math.min(sx, sz)).toBeLessThan(1.4);
    }
  });

  it('gives landing rings decks of their own', () => {
    const rings = families.sections.filter((s) => families.kinds[s.kind].role === 'ring');
    expect(rings.length).toBeGreaterThan(4);
    expect(rings.filter((s) => s.roofs?.length).length).toBeGreaterThan(rings.length / 2);
  });

  it('stands the launch spire whole at the middle, its head\'s roof the first tower block, at the top', () => {
    const parts = plan.sections.filter((s) => plan.kinds[s.kind].role === 'launch');
    expect(new Set(parts.map((s) => plan.kinds[s.kind].part))).toEqual(new Set(['foot', 'podium', 'shaft', 'head']));
    expect(parts.every((s) => s.pos[0] === 0 && s.pos[2] === 0 && !plan.kinds[s.kind].cuts)).toBe(true);
    const top = blocks.find((b) => b.kind === 'tower')!;
    expect(top.max[1]).toBe(600);
    expect(top.min[0] < 0 && top.max[0] > 0 && top.min[2] < 0 && top.max[2] > 0).toBe(true);
    // (Each part stood on the last, foot to roof.)
    const ys = parts.map((s) => s.pos[1]);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
  });

  it('can be cut down to some buildings, keeping only their blocks', () => {
    const kept = keepRuins(plan, (b) => Math.hypot(b.x, b.z) > 1500);
    expect(kept.plan.buildings.length).toBeGreaterThan(0);
    expect(kept.plan.buildings.length).toBeLessThan(plan.buildings.length);
    expect(kept.plan.sections.every((s) => kept.plan.buildings[s.building])).toBe(true);
  });

  it('is what makeWorld gives with ruins on, and the old city stays the default', () => {
    expect(makeWorld(7, { ruins: true }).ruins).toBeDefined();
    expect(makeWorld(7).ruins).toBeUndefined();
  });
});

describe('ruin cutters', () => {
  const tower = (seed: number, cuts: RuinBox[]) => {
    const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
    const blocks = c.add(seed, [box(0, 0, 32, 28, CITY.floor, 300), box(60, 0, 32, 28, CITY.floor, 300)], { style: 'brutalist', plan: 'rect', family: 1, top: 'head', breaches: 0, lobby: false, bridges: 0, spans: 0, form: 'shaft', cuts });
    return { c, blocks };
  };

  it('takes what a cutter overlaps out of every tower it crosses, leaving a floor at its foot', () => {
    // A cutter through the gap between two towers, biting into both, from 150 up to 190.
    const { c, blocks } = tower(4, [box(30, 0, 40, 12, 150, 190)]);
    const cut = c.sections.filter((s) => c.kinds[s.kind].role === 'breach');
    expect(new Set(cut.map((s) => s.pos[0])).size).toBe(2);
    for (const s of cut) expect(c.kinds[s.kind].cuts!.length).toBeGreaterThan(0);
    // Somewhere to stand where each bite bottoms out (snapped to a storey of the body it's in).
    const floors = blocks.filter((b) => Math.abs(b.max[1] - 150) < 3 && b.max[0] - b.min[0] > 2);
    expect(floors.some((b) => b.max[0] < 30)).toBe(true);
    expect(floors.some((b) => b.min[0] > 30)).toBe(true);
  });

  it('makes one kind for the same cut, and leaves the uncut alone', () => {
    const a = tower(4, [box(30, 0, 40, 12, 150, 190)]), b = tower(4, []);
    expect(a.c.kinds.length).toBeGreaterThan(b.c.kinds.length);
    expect(b.c.sections.some((s) => b.c.kinds[s.kind].role === 'breach')).toBe(false);
    expect(JSON.stringify(a.c.sections)).toBe(JSON.stringify(tower(4, [box(30, 0, 40, 12, 150, 190)]).c.sections));
  });

  it('leaves no wall inside a cut', () => {
    for (const k of ruinKinds().filter((k) => k.cuts)) for (let lod = 0; lod < 3; lod++) {
      const pos = kindGeometry(k, lod).building.getAttribute('position').array as Float32Array;
      for (let i = 0; i < pos.length; i += 9) {
        const x = (pos[i] + pos[i + 3] + pos[i + 6]) / 3, y = (pos[i + 1] + pos[i + 4] + pos[i + 7]) / 3, z = (pos[i + 2] + pos[i + 5] + pos[i + 8]) / 3;
        // (Shelves of floor, the slabs hanging off them, piers and rubble stand off its walls: allow them a margin in from each.)
        const deep = k.cuts!.some((c) => (c.planes ? inCut3(c, x, y, z, 9) : inCut(c, x, z, 11) && y > c.y0 + 0.3 && y < c.y1 - 0.3));
        expect(deep).toBe(false);
      }
    }
  });
});

describe('ruin kit', () => {
  it('builds every kind at every LOD, finite and getting lighter', () => {
    for (const k of ruinKinds()) {
      let last = Infinity;
      for (let lod = 0; lod < 3; lod++) {
        const { building } = kindGeometry(k, lod);
        const pos = building.getAttribute('position').array as Float32Array;
        expect(pos.length).toBeGreaterThan(0);
        expect(pos.every(Number.isFinite)).toBe(true);
        const tris = (building.index?.count ?? pos.length / 3) / 3;
        expect(tris).toBeLessThanOrEqual(last * 1.05);
        last = tris;
      }
    }
  });
});
