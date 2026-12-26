/**
 * Towers built of blocks, after the kit's own (the "Sci-Fi Skyscrapers Kit II" towers, KIT_TOWERS).
 *
 * A tower is a stack of tiers, each of a few blocks; a block is one of three plans (a rectangle, a rectangle with its
 * corners chamfered, a drum) standing plumb, or changing size and place from foot to top (a frustum: a battered foot,
 * a flare, a raked roof or shoulder, the slope off one side only where its middle moves), or a storey of columns
 * round a recessed core. Its faces are panelled, plain, or (a frustum) stepped in terraces. That's enough to build
 * most of the kit's thirteen towers out of blocks: KIT_RECIPES are them, measured off the models (sliced every half
 * metre, scripts in the session that made them). `designKit` builds a tower in a box from them: one of them fitted
 * to the box (its shafts stretched, the rest kept to scale), or the foot of one, the shaft of another and the top of
 * a third, each tier a little different in size, bands set into a long shaft, the plan now and then another.
 *
 * Everything in a recipe is in metres as modelled; x across the model's width (W), z across its depth (D).
 */

export type BlockShape = 'rect' | 'chamfer' | 'drum';
/** Panelled (the city's walls, ruinMeshes.ts walls), plain, columns round a recessed core, or stepped in terraces. */
export type BlockFace = 'panels' | 'plain' | 'columns' | 'steps';
/** A footprint: its middle and size. */
export interface Foot { x: number; z: number; w: number; d: number }

/** A block of a tower, placed: its plan, face and chamfer (the corner's leg, a share of its lesser side), its foot
 * and top (the same where it's plumb), from y0 to y1. Metres, about the middle of the tower's foot. */
export interface KitBlock { shape: BlockShape; face: BlockFace; corner: number; foot: Foot; top: Foot; y0: number; y1: number }

export type TierRole = 'base' | 'shaft' | 'band' | 'head' | 'crown';
interface Part { shape?: BlockShape; face?: BlockFace; corner?: number; foot: Foot; top?: Foot; y0?: number; y1?: number }
interface Tier { role: TierRole; h: number; stretch?: boolean; parts: Part[] }
export interface KitRecipe { name: string; W: number; D: number; shape: BlockShape; corner: number; tiers: Tier[] }

const F = (w: number, d = w, x = 0, z = 0): Foot => ({ x, z, w, d });
const P = (foot: Foot, o: Omit<Part, 'foot'> = {}): Part => ({ foot, ...o });
const T = (role: TierRole, h: number, parts: Part | Part[], stretch = false): Tier => ({ role, h, stretch, parts: Array.isArray(parts) ? parts : [parts] });
/** Four of a part, one at each corner (x, z mirrored). */
const four = (f: (sx: number, sz: number) => Part): Part[] => [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sz]) => f(sx, sz));
const rect = 'rect' as const, chamfer = 'chamfer' as const, drum = 'drum' as const;

/** The kit's thirteen towers, in KIT_TOWERS's order, as blocks. */
export const KIT_RECIPES: KitRecipe[] = [
  // 1: a chamfered shaft on a broader foot, a flared collar a little over halfway, a crown of four posts round a
  // core, a roof slab, and four horns leaning in off its corners.
  { name: 'horns', W: 28.2, D: 28.2, shape: chamfer, corner: 0.085, tiers: [
    T('base', 25, P(F(27.5), { corner: 0.12 })),
    T('shaft', 54.5, P(F(25.25)), true),
    T('band', 9.5, [P(F(25.25), { top: F(28.2), y1: 5.5 }), P(F(28.2), { y0: 5.5, corner: 0.18 })]),
    T('shaft', 44.5, P(F(25.25)), true),
    T('head', 7, [P(F(19.5)), ...four((sx, sz) => P(F(4.75, 4.75, sx * 10.3, sz * 10.3), { shape: rect }))]),
    T('crown', 6.5, [P(F(25.75), { y1: 1 }), P(F(7.75), { top: F(5.5), y0: 1, y1: 2.5 }),
      ...four((sx, sz) => P(F(4.75, 4.75, sx * 9.7, sz * 9.7), { shape: rect, top: F(3.5, 3.5, sx * 7.2, sz * 7.2), y0: 1 }))]),
  ] },
  // 2: a broad chamfered slab, set back once two thirds up, a slot through it near the top, stepped in to a box.
  { name: 'setback', W: 40.5, D: 47.6, shape: chamfer, corner: 0.235, tiers: [
    T('base', 20.5, P(F(40.75, 47.75))),
    T('shaft', 116, P(F(39.25, 46.75)), true),
    T('shaft', 40.5, P(F(34, 42, -0.5, 0.4)), true),
    T('band', 11.5, [P(F(34, 16, -0.5, 13.6), { corner: 0.1 }), P(F(21, 5.5, 5.9, -17.8), { corner: 0.1 })]),
    T('shaft', 56, P(F(34.4, 42.4, -0.5, 0.4)), true),
    T('head', 10, [P(F(31, 39, -0.5, 0), { y1: 4.5 }), P(F(28.75, 36.75, -0.4, 0.1), { y0: 4.5 })]),
    T('crown', 6, [P(F(23.5, 31, -0.5, 0), { y1: 1 }), P(F(23, 14.75, -0.5, 8.3), { shape: rect, y0: 1 })]),
  ] },
  // 3: slabs side by side, each to its own height, a hat plate over the tallest.
  { name: 'slabs', W: 29.1, D: 20, shape: rect, corner: 0, tiers: [
    T('shaft', 76, [P(F(25.5, 5, 0, -2.5)), P(F(18.75, 5, -0.7, 4)), P(F(16.75, 2.5, 0, -7.35)), P(F(7.75, 2.75, 2.8, 8.4))], true),
    T('head', 11, [P(F(25.5, 5, 0, -2.5)), P(F(18.75, 5, -0.7, 4), { y1: 3 }), P(F(16.75, 2.5, 0, -7.35), { y1: 7 }), P(F(7.75, 2.75, 2.8, 8.4))]),
    T('head', 7, P(F(25.5, 5, 0, -2.5))),
    T('crown', 2, P(F(29.25, 8.5, 0, -2.5))),
  ] },
  // 4: a plain shaft on a foot, a stepped roof flared out of a neck, a spire.
  { name: 'stepped', W: 19, D: 21.2, shape: rect, corner: 0.06, tiers: [
    T('base', 11, P(F(19, 21.25))),
    T('shaft', 66, P(F(17.5, 19.5)), true),
    T('head', 5.5, [P(F(10, 12.5), { top: F(14.5, 17.5), y1: 3.5 }), P(F(13, 15.5), { top: F(11, 13.75), y0: 3.5 })]),
    T('crown', 6, P(F(3.5, 4.25), { top: F(2, 2.5) })),
  ] },
  // 5: a battered foot, two plates stepping in, blades standing across the roof.
  { name: 'blades', W: 15.7, D: 18.7, shape: rect, corner: 0, tiers: [
    T('base', 16.5, P(F(15.75, 18.75), { top: F(15.75, 17.25) })),
    T('shaft', 16.5, P(F(15.25, 15.5), { shape: chamfer, corner: 0.17 }), true),
    T('shaft', 22.5, P(F(13.25, 14.5), { corner: 0.05 }), true),
    T('crown', 3, [P(F(13.25, 13.5), { y1: 1 }), P(F(3.25, 12.5), { y0: 1, y1: 2.5 }), P(F(2.5, 13.9, 5.4, 0), { y0: 1 }), P(F(2.5, 13.9, -5.4, 0), { y0: 1 })]),
  ] },
  // 6: a slab, a band out of one face, a shoulder raked in off one side to a narrower slab, a gabled top.
  { name: 'raked', W: 16.1, D: 27.8, shape: rect, corner: 0.06, tiers: [
    T('base', 40.5, [P(F(16.25, 26.75, 0, 0.7)), P(F(16.65, 1.4, 0, -13.2), { y0: 13, y1: 17.5 })], true),
    T('band', 3, P(F(16.25, 26.75, 0, 0.7), { top: F(16.25, 17.75, 0, -3.8) })),
    T('shaft', 18.5, P(F(16.25, 17.75, 0, -3.8)), true),
    T('crown', 3, P(F(16.25, 17.75, 0, -3.8), { top: F(7.25, 17.75, 0, -3.8) })),
  ] },
  // 7: hourglass modules: a shaft flaring out to a chamfered band, necking in to a slender shaft, flaring out again
  // to a broad head (a control tower's).
  { name: 'hourglass', W: 20.9, D: 20.9, shape: rect, corner: 0, tiers: [
    T('base', 8, P(F(19.25))),
    T('shaft', 12.5, P(F(17.5)), true),
    T('band', 1, P(F(16.75))),
    T('band', 8.5, P(F(17.25), { top: F(19.75), corner: 0.12, shape: chamfer })),
    T('band', 9, P(F(20.25), { shape: chamfer, corner: 0.18 })),
    T('shaft', 11.5, P(F(17.75)), true),
    T('band', 5.5, P(F(17.25), { top: F(14) })),
    T('shaft', 20, P(F(13)), true),
    T('head', 11.5, P(F(13.5), { top: F(16.5) })),
    T('head', 4, P(F(21), { shape: chamfer, corner: 0.09 })),
    T('crown', 3, [P(F(7.25, 3.25, -3.8, 6.2), { y1: 1 }), P(F(2.75, 4.25, -5.3, -4.8)), P(F(3.5, 3.5, 4.3, -3.4), { y1: 1 })]),
  ] },
  // 8: a long slab on two legs, stepping in twice on raked shoulders, its ends raked in at the top, a spire.
  { name: 'shoulders', W: 20.6, D: 50.2, shape: rect, corner: 0.03, tiers: [
    T('base', 7, [P(F(7.75, 50.25, 6.3, 0), { top: F(9.25, 50.25, 5.55, 0) }), P(F(7.25, 50.25, -6.4, 0), { top: F(9, 50.25, -5.8, 0) })]),
    T('shaft', 21, P(F(20.5, 50.25)), true),
    T('band', 2.5, P(F(20.5, 50.25), { top: F(15.75, 45.75) })),
    T('shaft', 50.5, P(F(16.25, 46)), true),
    T('band', 2, P(F(16.25, 46), { top: F(12.5, 42) })),
    T('shaft', 26, P(F(12.5, 40.5)), true),
    T('crown', 4.5, P(F(12.5, 40.5), { top: F(12.5, 25.5) })),
    T('crown', 5, [P(F(10.5, 10.25), { y1: 1.5 }), P(F(5, 5), { top: F(3, 3.25), y0: 1.5 })]),
  ] },
  // 9: a drum on a bell-bottomed foot, necking in, a saucer for its cap, a dome.
  { name: 'saucer', W: 26.5, D: 26.5, shape: drum, corner: 0, tiers: [
    T('base', 8.5, P(F(26.25))),
    T('base', 12.5, P(F(26), { top: F(19.5) })),
    T('shaft', 7, P(F(19)), true),
    T('band', 1, P(F(17.5))),
    T('shaft', 23, P(F(19.25)), true),
    T('shaft', 14.5, P(F(17.5)), true),
    T('band', 3, P(F(20))),
    T('band', 3.5, P(F(17.75))),
    T('head', 6, [P(F(20), { top: F(26), y1: 1 }), P(F(26.25), { y0: 1, y1: 3.5 }), P(F(26), { top: F(17.5), y0: 3.5 })]),
    T('crown', 5, P(F(10.5, 12.75, 0, 1.1), { top: F(3.25) })),
  ] },
  // 10: a thin slab, battered at its foot off one side, a taller blade cantilevered off its other side on a raked
  // soffit, tied to it by two bands, its top raked.
  { name: 'blade', W: 29.9, D: 19.4, shape: chamfer, corner: 0.19, tiers: [
    T('base', 5.5, P(F(18, 19.5, -2, 0))),
    T('base', 19.5, P(F(17, 19.5, -1.2, 0), { top: F(14.5, 19.5, -0.2, 0) })),
    T('shaft', 28.5, P(F(12.25, 18.25, 0.4, 0)), true),
    T('band', 4, [P(F(12.25, 18.25, 0.4, 0)), P(F(3.75, 14, 12.9, 0.3), { shape: rect, top: F(6.75, 15, 11.7, 0.3) })]),
    T('head', 9.5, [P(F(12.25, 18.25, 0.4, 0)), P(F(6.75, 15, 11.7, 0.3), { shape: rect }),
      P(F(2.2, 16, 7.4, 0.15), { shape: rect, y1: 3 }), P(F(2.2, 16, 7.4, 0.15), { shape: rect, y0: 6.5, y1: 8 })]),
    T('crown', 14, [P(F(6.75, 15, 11.7, 0.3), { shape: rect, top: F(1.75, 13.5, 9.9, 0.3) }), P(F(6, 16, -1.7, 0), { y1: 2.5 })]),
  ] },
  // 11: a battered square in terraces, three storeys of columns round a recessed core between them, a chamfered
  // head flared out of the last, stepped in to its roof.
  { name: 'terraced', W: 42.6, D: 42.6, shape: rect, corner: 0, tiers: [
    T('base', 37.5, P(F(42.75), { top: F(40.75), face: 'steps' }), true),
    T('band', 3.5, P(F(40.75), { face: 'columns' })),
    T('shaft', 33, P(F(40), { top: F(37), face: 'steps' }), true),
    T('band', 3.5, P(F(37), { face: 'columns' })),
    T('shaft', 42.5, P(F(36.25), { top: F(32.75), face: 'steps' }), true),
    T('band', 1.5, P(F(32))),
    T('band', 3.5, P(F(32), { face: 'columns' })),
    T('head', 2, P(F(31.5))),
    T('head', 3, P(F(31.5), { top: F(35.75), shape: chamfer, corner: 0.14 })),
    T('head', 7, P(F(35.75), { shape: chamfer, corner: 0.14 })),
    T('crown', 3.5, [P(F(32.75), { y1: 0.5 }), P(F(30), { y0: 0.5, y1: 2 }), P(F(27.75), { y0: 2 })]),
  ] },
  // 12: a broad chamfered podium battered in, carrying two drums of different heights, each necked at its foot.
  { name: 'drums', W: 60.4, D: 44.7, shape: chamfer, corner: 0.27, tiers: [
    T('base', 15, P(F(60.5, 44.75))),
    T('base', 23.5, P(F(60.5, 44.75), { top: F(57.5, 34.75) })),
    T('shaft', 18.5, [P(F(27, 26.75, -11.9, 0), { shape: drum, top: F(23.5, 23.25, -11.9, 0) }), P(F(20, 20, 15.8, 0), { shape: drum, top: F(13.25, 13.25, 15.8, 0) })], true),
    T('shaft', 12.5, [P(F(31.75, 31.5, -11.9, 0), { shape: drum }), P(F(13.25, 13.25, 15.8, 0), { shape: drum, y1: 2 }), P(F(20, 19.75, 15.8, 0), { shape: drum, y0: 2 })], true),
    T('band', 3, [P(F(23.25, 23.25, -11.9, 0), { shape: drum, y1: 2 }), P(F(30.75, 30.75, -11.9, 0), { shape: drum, y0: 2 }), P(F(16.5, 16.5, 15.8, 0), { shape: drum })]),
    T('head', 10, [P(F(31.5, 31.5, -11.9, 0), { shape: drum }), P(F(3.75, 3.75, 15.8, 0), { shape: drum, top: F(2.5, 2.5, 15.8, 0), y1: 6.5 })]),
    T('crown', 5.5, P(F(27, 27, -11.9, 0), { shape: drum, top: F(21.75, 21.75, -11.9, 0) })),
  ] },
  // 13: boxes stacked on storeys of columns round recessed cores, the top one's roof raked up to one side.
  { name: 'stacked', W: 31, D: 26.4, shape: rect, corner: 0, tiers: [
    T('base', 35.5, P(F(30, 25.75)), true),
    T('band', 7, P(F(27.5, 25.35, -1.2, 0), { shape: chamfer, corner: 0.13 })),
    T('band', 10, P(F(25, 21.25), { face: 'columns', shape: chamfer, corner: 0.33 })),
    T('shaft', 31.5, P(F(30.5, 24.75)), true),
    T('band', 5, P(F(24.75, 21.25), { face: 'columns', shape: chamfer, corner: 0.33 })),
    T('head', 3, P(F(30.5, 24.75))),
    T('head', 8.5, [P(F(31, 26.5), { y1: 4 }), P(F(30, 26.5, -0.5, 0), { top: F(25.25, 26.5, -2.9, 0), y0: 4 })]),
    T('crown', 11.5, P(F(25.25, 26.5, -2.9, 0), { top: F(8.75, 22.75, -9.6, 0) })),
    T('crown', 4, P(F(2.5, 2.75, -11, -8.1))),
  ] },
];

// ----------------------------------------------------------------------------------------------------------------
// Designing a tower.

/** A tier in shares: x and w of the recipe's width, z and d of its depth, heights in its widths. */
interface ShareTier { role: TierRole; h: number; stretch: boolean; parts: Part[]; from: number }
const share = (r: KitRecipe, i: number): ShareTier[] => r.tiers.map(t => {
  const f = (o: Foot): Foot => ({ x: o.x / r.W, z: o.z / r.D, w: o.w / r.W, d: o.d / r.D });
  return { role: t.role, h: t.h / r.W, stretch: !!t.stretch, from: i, parts: t.parts.map(p => ({ ...p, foot: f(p.foot), top: p.top && f(p.top), y0: p.y0 !== undefined ? p.y0 / r.W : undefined, y1: p.y1 !== undefined ? p.y1 / r.W : undefined })) };
});
/** The same, turned a quarter (its width across z): x and z, w and d swapped. */
const across = (ts: ShareTier[]): ShareTier[] => ts.map(t => {
  const f = (o: Foot): Foot => ({ x: o.z, z: o.x, w: o.d, d: o.w });
  return { ...t, parts: t.parts.map(p => ({ ...p, foot: f(p.foot), top: p.top && f(p.top) })) };
});

export interface KitDesignOptions {
  /** Brutalist towers keep to rectangles more often; sleek ones to chamfers and drums. */
  style?: 'brutalist' | 'scifi';
  /** Build this one of KIT_RECIPES, as modelled (no tier mixed in from another, nothing jittered). */
  recipe?: number;
}

/** A small seeded generator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How far a recipe's shape is from a box's: its plan's proportions, and how slender it is. */
function misfit(r: KitRecipe, w: number, d: number, h: number) {
  const natural = r.tiers.reduce((a, t) => a + t.h, 0);
  const plan = Math.abs(Math.log(Math.max(r.W, r.D) / Math.min(r.W, r.D)) - Math.log(Math.max(w, d) / Math.min(w, d)));
  return plan + 0.5 * Math.abs(Math.log(natural / Math.max(r.W, r.D) / (h / Math.max(w, d))));
}

/**
 * A tower of blocks filling a box w wide (x), d deep (z), h tall: see the file's comment. Blocks are in metres about
 * the middle of the box's foot.
 */
export function designKit(seed: number, w: number, d: number, h: number, o: KitDesignOptions = {}): KitBlock[] {
  const rnd = rng(seed * 7919 + 13), exact = o.recipe !== undefined;
  const ranked = KIT_RECIPES.map((r, i) => ({ i, score: misfit(r, w, d, h) + rnd() * 0.7 })).sort((a, b) => a.score - b.score);
  // (Any of the six that suit it best: the kit's variety, not only its nearest.)
  const pick = () => ranked[Math.floor(rnd() * Math.min(6, ranked.length))].i;
  let shapeOf: number;
  let tiers: ShareTier[];
  if (exact) {
    tiers = share(KIT_RECIPES[o.recipe!], o.recipe!);
    shapeOf = o.recipe!;
  } else if (rnd() < 0.45) {
    // One of them, fitted.
    shapeOf = pick();
    tiers = share(KIT_RECIPES[shapeOf], shapeOf);
  } else {
    // The foot of one, the shaft and its bands of another, the head and crown of a third.
    const a = pick(), b = pick(), c = pick();
    const of = (i: number, roles: TierRole[]) => share(KIT_RECIPES[i], i).filter(t => roles.includes(t.role));
    const shaft = of(b, ['shaft', 'band']);
    // (Its bands from where its shafts start to where they end: the shaft's first and last tiers its shafts.)
    const first = shaft.findIndex(t => t.role === 'shaft'), last = shaft.length - 1 - [...shaft].reverse().findIndex(t => t.role === 'shaft');
    tiers = [...of(a, ['base']), ...(first >= 0 ? shaft.slice(first, last + 1) : shaft), ...of(c, ['head', 'crown'])];
    if (!tiers.some(t => t.stretch)) tiers = share(KIT_RECIPES[b], b);
    shapeOf = b;
  }
  const recipe = KIT_RECIPES[shapeOf];
  // Turned a quarter where its plan runs the other way from the box's.
  const long = recipe.D > recipe.W * 1.15 ? 'd' : recipe.W > recipe.D * 1.15 ? 'w' : '';
  const turned = (long === 'd' && w > d * 1.15) || (long === 'w' && d > w * 1.15);
  if (turned) tiers = across(tiers);
  // The tower's own plan and chamfer (a part with its own keeps it), now and then another for the style.
  let shape = recipe.shape, corner = recipe.corner;
  if (!exact) {
    const u = rnd();
    if (o.style === 'brutalist' && shape !== 'rect' && u < 0.35) { shape = 'rect'; corner = 0; }
    else if (o.style === 'scifi' && shape === 'rect' && u < 0.3) { shape = 'chamfer'; corner = 0.12 + rnd() * 0.12; }
    else if (o.style === 'scifi' && shape === 'chamfer' && u < 0.12 && Math.max(w, d) < Math.min(w, d) * 1.2) shape = 'drum';
    // Each tier a little broader or narrower than modelled (kept inside the box).
    tiers = tiers.map(t => {
      const j = t.role === 'band' || t.role === 'crown' ? 1 : 0.95 + rnd() * 0.08;
      return { ...t, parts: t.parts.map(p => ({ ...p, foot: grow(p.foot, j), top: p.top && grow(p.top, j) })) };
    });
  }
  // Stretching: what isn't a shaft keeps to scale (its height in the recipe's widths, the box's extent that way);
  // the shafts take the rest.
  const unit = turned ? d : w;
  const metres = (t: ShareTier) => t.h * unit;
  const fixed = () => tiers.filter(t => !t.stretch).reduce((a, t) => a + metres(t), 0);
  const stretchy = () => tiers.filter(t => t.stretch).reduce((a, t) => a + metres(t), 0);
  // A long shaft broken by bands at a rhythm: one of the kit's groups of bands (BAND_GROUPS) set into the longest
  // shaft, again and again, while the shafts would each be stretched past 1.35 times their height.
  if (!exact) {
    const group = BAND_GROUPS[Math.floor(rnd() * BAND_GROUPS.length)];
    for (let n = 0; n < 6 && stretchy() > 0 && (h - fixed()) / stretchy() > 1.35; n++) {
      const longest = tiers.reduce((best, t, i) => (t.stretch && (best < 0 || metres(t) > metres(tiers[best])) ? i : best), -1);
      const t = tiers[longest];
      tiers.splice(longest, 1, { ...t, h: t.h / 2 }, ...fitTo(group, t), { ...t, h: t.h / 2 });
    }
  }
  const F0 = fixed(), S0 = stretchy();
  const k = S0 > 0 && h > F0 + 0.3 * S0 ? (h - F0) / S0 : 0;
  const squash = k ? 1 : h / Math.max(1e-6, F0 + S0);
  const blocks: KitBlock[] = [];
  let y = 0;
  for (const t of tiers) {
    const th = metres(t) * (k ? (t.stretch ? k : 1) : squash);
    const scaleY = th / Math.max(1e-6, t.h);
    for (const p of t.parts) {
      const place = (f: Foot): Foot => ({ x: f.x * w, z: f.z * d, w: f.w * w, d: f.d * d });
      const foot = place(p.foot), top = p.top ? place(p.top) : foot;
      const ps = p.shape ?? shape;
      const face: BlockFace = p.face ?? (p.top || ps === 'drum' || t.role === 'crown' || Math.min(foot.w, foot.d) < 8 || th < 6 ? 'plain' : t.role === 'band' ? 'plain' : 'panels');
      blocks.push({
        shape: ps, face, corner: ps === 'chamfer' ? (p.corner ?? (p.shape ? 0.15 : corner || 0.12)) : 0, foot, top,
        y0: y + (p.y0 ?? 0) * scaleY, y1: y + (p.y1 ?? t.h) * scaleY,
      });
    }
    y += th;
  }
  return closeGaps(blocks.filter(b => b.y1 - b.y0 > 0.3 && b.foot.w > 0.5 && b.foot.d > 0.5));
}

/** A slot narrower than this between two blocks side by side (m) reads as a crack, not a slot: they're closed up. */
export const KIT_SLOT = 2;
/**
 * Blocks side by side at the same height with less than KIT_SLOT between them (as the slices measured the kit's
 * slabs, joined in the model by what the slices don't see) are drawn together until they meet, each the same way
 * in at its foot and its top, on one plane between them: no crack, and nothing of one inside the other to
 * z-fight. Slots as wide as that and wider (the kit's slots, the gaps between horns) are kept.
 */
function closeGaps(blocks: KitBlock[]): KitBlock[] {
  for (let i = 0; i < blocks.length; i++) for (let j = 0; j < blocks.length; j++) {
    const a = blocks[i], b = blocks[j];
    if (i === j || Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) < 0.5) continue;
    for (const k of ['foot', 'top'] as const) {
      const A = a[k], B = b[k];
      for (const [p, s] of [['x', 'w'], ['z', 'd']] as const) {
        const q = p === 'x' ? 'z' : 'x', t = p === 'x' ? 'd' : 'w';
        // (b beyond a along this axis, by a gap under a slot's width, and alongside it across the other.)
        const gap = (B[p] - B[s] / 2) - (A[p] + A[s] / 2), along = Math.min(A[q] + A[t] / 2, B[q] + B[t] / 2) - Math.max(A[q] - A[t] / 2, B[q] - B[t] / 2);
        if (gap <= 1e-3 || gap >= KIT_SLOT || along <= 0) continue;
        const mid = (A[p] + A[s] / 2 + B[p] - B[s] / 2) / 2, a0 = A[p] - A[s] / 2, b1 = B[p] + B[s] / 2;
        a[k] = { ...A, [p]: (a0 + mid) / 2, [s]: mid - a0 };
        b[k] = { ...B, [p]: (mid + b1) / 2, [s]: b1 - mid };
      }
    }
  }
  return blocks;
}

/** A footprint grown about its middle (kept within the box: a share of 1). */
const grow = (f: Foot, j: number): Foot => {
  const w = Math.min(1.02, f.w * j), d = Math.min(1.02, f.d * j);
  return { x: f.x * j, z: f.z * j, w, d };
};
/** Bands sized to the tier they're set into: as broad as its broadest part, a share of it. */
function fitTo(group: ShareTier[], t: ShareTier): ShareTier[] {
  const tw = Math.max(...t.parts.map(p => p.foot.w)), td = Math.max(...t.parts.map(p => p.foot.d));
  const bw = Math.max(...group.flatMap(b => b.parts.map(p => p.foot.w))), bd = Math.max(...group.flatMap(b => b.parts.map(p => p.foot.d)));
  const sx = tw / bw, sz = td / bd;
  const f = (o: Foot): Foot => ({ x: o.x * sx, z: o.z * sz, w: o.w * sx, d: o.d * sz });
  return group.map(band => ({ ...band, stretch: false, h: band.h * Math.min(sx, 1.4), parts: band.parts.map(p => ({ ...p, foot: f(p.foot), top: p.top && f(p.top) })) }));
}

/**
 * The kit's bands, each run of them as a recipe has it (a collar flared out to a ring; a groove, a flare and a
 * chamfered band; a storey of columns, a chamfered band over it): those about the tower's middle, so they can go
 * into any shaft.
 */
const BAND_GROUPS: ShareTier[][] = KIT_RECIPES.flatMap((r, i) => {
  const groups: ShareTier[][] = [];
  let run: ShareTier[] = [];
  for (const t of share(r, i)) {
    if (t.role === 'band' && t.parts.every(p => Math.abs(p.foot.x) < 0.03 && Math.abs(p.foot.z) < 0.03 && (!p.top || (Math.abs(p.top.x) < 0.03 && Math.abs(p.top.z) < 0.03)))) run.push(t);
    else { if (run.length) groups.push(run); run = []; }
  }
  if (run.length) groups.push(run);
  return groups;
});

// ----------------------------------------------------------------------------------------------------------------
// A block's plan and solids (shared by the layout and the meshes).

type P2 = [number, number];
/** How many sides a drum has: eight, its flats square to the axes (blocky: nothing round is faked with many facets). */
export const BLOCK_DRUM = 8;

/** A block's plan at a footprint, wound as ruins.ts outline is (negative area). */
export function blockOutline(shape: BlockShape, f: Foot, corner: number): P2[] {
  const { x, z, w, d } = f, hw = w / 2, hd = d / 2;
  let pts: P2[];
  if (shape === 'drum') {
    const n = BLOCK_DRUM, k = 1 / Math.cos(Math.PI / n);
    pts = Array.from({ length: n }, (_, i) => { const a = -(i + 0.5) * 2 * Math.PI / n; return [Math.cos(a) * hw * k, Math.sin(a) * hd * k] as P2; });
  } else if (shape === 'chamfer' && corner > 0) {
    const c = Math.min(hw, hd) * 0.98 > 0 ? Math.min(corner * Math.min(w, d), Math.min(hw, hd) * 0.98) : 0;
    pts = [[-hw + c, -hd], [hw - c, -hd], [hw, -hd + c], [hw, hd - c], [hw - c, hd], [-hw + c, hd], [-hw, hd - c], [-hw, -hd + c]];
  } else pts = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
  pts = pts.map(([px, pz]) => [px + x, pz + z] as P2);
  const area2 = pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0);
  return area2 > 0 ? pts.reverse() : pts;
}
