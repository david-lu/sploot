/**
 * soar: a map of ruins, as it's authored. Blocks (boxes) say where the buildings stand and how big they are: each
 * defines the envelope of one seed-designed structure. Cutters (polygons in plan, between two heights) take a chunk
 * out of whatever of the buildings is inside them; a seed chooses everything else. The same map and seed always
 * build the same city. The map maker (maker/) edits one of these; `buildMap` turns it into the sections the city
 * draws and the blocks she lands on, with the ruin generator (ruins.ts).
 */
import { planDistrict, type DistrictOptions } from './cityPlan';
import { DEFAULT_DESTRUCTION, RuinCity, cutterBox, type Destruction, type RuinBox, type RuinPlan, type RuinPrism, type Style } from './ruins';
import type { Block } from './world';

export interface RuinMap {
  seed: number;
  /** Where the buildings are: a box each, or several touching or stacked to mass one building. */
  blocks: RuinBox[];
  /** The destruction laid over them: a chunk comes out of the buildings where each of these polygons is. */
  cuts: RuinPrism[];
  /** Pre-procedural maps may carry this flag. It no longer selects a model. */
  kitTowers?: boolean;
  /** How ruined the towers are besides the cutters (0 to 1): the chance of each body being blasted open, and of a
   * top being a broken one. None: whole towers, cut only where the cutters are. */
  damage: number;
  /** Shared by automatic and drawn openings. Omitted in older maps. */
  destruction?: Destruction;
  /** Bridges between towers close enough to one another. */
  bridges: boolean;
  style: 'mixed' | Style;
}

/** A map's ground: the cloud lies at 0, and a block that reaches down to it stands on the ground below. */
export const MAP_GROUND = { cloud: 0, floor: -40 };
/** Blocks this close (m, in plan) are built together, so they can be bridged. */
export const REACH = 70;

const gap = (a: RuinBox, b: RuinBox) => Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0], a.min[2] - b.max[2], b.min[2] - a.max[2]);

/** The blocks in groups, each built as one: those within reach of one another, by index (each group's lowest first). */
export function clusters(blocks: readonly RuinBox[], reach = REACH): number[][] {
  const parent = blocks.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
    if (gap(blocks[i], blocks[j]) <= reach) parent[Math.max(find(i), find(j))] = Math.min(find(i), find(j));
  }
  const groups = new Map<number, number[]>();
  blocks.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  return [...groups.values()];
}

const sound = (b: RuinBox) => b.max[0] - b.min[0] >= 6 && b.max[2] - b.min[2] >= 6 && b.max[1] - b.min[1] >= 6;
const cutting = (c: RuinPrism) => c.poly.length >= 3 && Math.abs(c.y1 - c.y0) >= 4 && (() => { const b = cutterBox(c); return b.max[0] - b.min[0] >= 2 && b.max[2] - b.min[2] >= 2; })();

/** The city a map makes: its sections (and their kinds), and the blocks she collides with and lands on. */
export function buildMap(map: RuinMap): { plan: RuinPlan; blocks: Block[] } {
  const city = new RuinCity(MAP_GROUND), blocks = map.blocks.filter(sound);
  for (const group of clusters(blocks)) {
    // (Each group has a seed of its own, by its first block: moving one building doesn't reshuffle the rest.)
    city.add(map.seed * 131 + group[0] * 17 + 1, group.map(i => blocks[i]), {
      asDrawn: true,
      cuts: map.cuts.filter(cutting),
      breaches: map.damage, ruined: map.damage * 0.8,
      spans: 0, ...(map.bridges ? {} : { bridges: 0 }),
      ...(map.style === 'mixed' ? {} : { style: map.style }),
    });
  }
  const plan = city.plan;
  if (map.destruction) for (const k of plan.kinds) {
    if (k.role === 'block' && k.cuts?.length) k.destruction = { ...map.destruction };
  }
  return { plan, blocks: city.blocks };
}

/** A map of a district laid out on purpose (see cityPlan.ts): its blocks and cutters, from a seed. */
export function districtMap(seed: number, o: DistrictOptions = {}): RuinMap {
  const d = planDistrict(seed, o);
  return { seed, blocks: d.blocks, cuts: d.cuts, damage: 0.12, style: 'mixed', bridges: false };
}

/** A block `w` by `d` about (x, z), from y0 to y1. */
const block = (x: number, z: number, w: number, d: number, y0: number, y1: number): RuinBox => ({ min: [x - w / 2, y0, z - d / 2], max: [x + w / 2, y1, z + d / 2] });

/**
 * A row of single towers to look at one by one: a plain shaft, a slab with a lower
 * block against it, one stepping back three times, twin slabs on a base, a tall tower wrapped at its foot, one
 * standing on the corner of a podium, a square one. A chunk bitten out of a few.
 */
export function towersMap(seed = 3): RuinMap {
  const at = (i: number) => (i - 3.5) * 130;
  const blocks: RuinBox[] = [
    block(at(0), 0, 30, 32, 0, 180),
    block(at(1), 0, 28, 44, 0, 130), block(at(1) - 2, -30, 32, 22, 0, 70),
    block(at(2), 0, 40, 64, 0, 90), block(at(2) + 4, 6, 30, 46, 90, 150), block(at(2) + 6, 10, 20, 26, 150, 200),
    block(at(3), 0, 38, 40, 0, 40), block(at(3) - 10, 0, 14, 36, 40, 130), block(at(3) + 10, 0, 14, 36, 40, 108),
    block(at(4), 0, 60, 66, 0, 80), block(at(4), 4, 44, 52, 80, 260),
    block(at(5), 0, 80, 60, 0, 30), block(at(5) - 20, -10, 32, 32, 30, 200),
    block(at(6), 0, 40, 40, 0, 230),
    block(at(7), 0, 34, 50, 0, 120), block(at(7), 0, 24, 36, 120, 170),
  ];
  const prism = (poly: [number, number][], y0: number, y1: number): RuinPrism => ({ poly, y0, y1 });
  // Chunks taken out that leave each tower standing (see `standing` in ruins.ts): corners and ends bitten off, half
  // the floor or less, with the tower going on over them; and a bite out of one's top.
  const cuts = [
    prism([[at(2) + 22, -20], [at(2) + 6, -20], [at(2) + 2, -8], [at(2) + 12, 2], [at(2) + 22, -2]], 104, 140),
    prism([[at(1) - 16, 10], [at(1) + 2, 8], [at(1) + 8, 16], [at(1) + 4, 24], [at(1) - 16, 24]], 84, 104),
    prism([[at(4) + 28, 34], [at(4) + 2, 34], [at(4) - 6, 14], [at(4) + 6, -6], [at(4) + 28, -10]], 216, 272),
    prism([[at(6) + 22, -22], [at(6) + 2, -22], [at(6) - 2, -10], [at(6) + 8, -2], [at(6) + 22, -6]], 120, 152),
    prism([[at(0) - 17, 2], [at(0) - 4, 4], [at(0) - 1, 12], [at(0) - 6, 18], [at(0) - 17, 18]], 60, 84),
  ];
  cuts[2].offset = [-10, 8];
  cuts[4].offset = [8, -6];
  return { seed, blocks, cuts, damage: 0.1, style: 'mixed', bridges: false };
}

/** A short street to inspect from the front. Keep a clear sightline to a
 * sheared corner and a passage running through the opposite tower. */
export function sampleMap(): RuinMap {
  return {
    seed: 6, style: 'mixed', bridges: false, damage: 0,
    blocks: [
      block(-135, -14, 58, 52, 0, 144),
      block(-51, -26, 66, 54, 0, 198),
      block(43, 6, 62, 46, 0, 42), block(45, 5, 46, 40, 42, 162),
      block(126, -17, 52, 54, 0, 182),
    ],
    cuts: [
      { poly: [[-67, -10], [-63, -17], [-53, -9], [-48, 10], [-90, 11], [-91, -16], [-78, -22], [-71, -19]],
        y0: 94, y1: 137, offset: [-11, 7] },
      { poly: [[118, -16], [125, -4], [119, 6], [121, 20], [101, 20], [105, -8], [99, -34], [102, -56], [122, -56], [124, -30]],
        y0: 55, y1: 83, offset: [8, 10] },
    ],
  };
}

/** A map read back from what the map maker saved (JSON): undefined if it isn't one. */
export function parseMap(text: string): RuinMap | undefined {
  try {
    const m = JSON.parse(text) as Partial<RuinMap>;
    const isBox = (b: any): b is RuinBox => [b?.min, b?.max].every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));
    const isPrism = (c: any): c is RuinPrism => Array.isArray(c?.poly) && c.poly.length >= 3 && c.poly.every((q: unknown) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite)) && Number.isFinite(c.y0) && Number.isFinite(c.y1)
      && (c.impact === undefined || (Number.isSafeInteger(c.impact?.seed) && c.impact.seed >= 0 && Number.isFinite(c.impact.noise)))
      && (c.offset === undefined || (Array.isArray(c.offset) && c.offset.length === 2 && c.offset.every(Number.isFinite)));
    if (!Number.isFinite(m.seed) || !Array.isArray(m.blocks) || !m.blocks.every(isBox) || !Array.isArray(m.cuts) || !(m.cuts as unknown[]).every(c => isBox(c) || isPrism(c))) return undefined;
    // (A cutter saved as a box, as they were at first: its four corners.)
    const cuts = (m.cuts as (RuinPrism | RuinBox)[]).map((c): RuinPrism => {
      if (isBox(c)) {
        const { min: a, max: b } = c;
        return { poly: [[a[0], a[2]], [b[0], a[2]], [b[0], b[2]], [a[0], b[2]]], y0: a[1], y1: b[1] };
      }
      const impact = c.impact && { seed: c.impact.seed, noise: Math.max(0, Math.min(1, c.impact.noise)) };
      return { poly: c.poly, ...(impact ? { impact } : {}), y0: Math.min(c.y0, c.y1), y1: Math.max(c.y0, c.y1), ...(c.offset ? { offset: c.offset } : {}) };
    });
    const finish = m.destruction;
    if (finish !== undefined && (!finish || typeof finish !== 'object' || Array.isArray(finish))) return undefined;
    const amount = (key: keyof Destruction, max = 1) => {
      const value = finish?.[key];
      return value !== undefined && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : DEFAULT_DESTRUCTION[key];
    };
    return {
      seed: m.seed!, blocks: m.blocks.map(b => ({ min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]], ...(b.style === 'brutalist' || b.style === 'scifi' ? { style: b.style } : {}) })), cuts, bridges: m.bridges === true,
      ...(finish ? { destruction: { seed: Math.round(amount('seed', 999)),
        ...(finish.level === undefined ? {} : { level: Math.round(amount('level') * 4) / 4 }),
        edges: amount('edges'), rebar: amount('rebar'), debris: amount('debris') } } : {}),
      damage: Number.isFinite(m.damage) ? Math.min(1, Math.max(0, m.damage!)) : 0.3,
      style: m.style === 'brutalist' || m.style === 'scifi' ? m.style : 'mixed',
    };
  } catch { return undefined; }
}
