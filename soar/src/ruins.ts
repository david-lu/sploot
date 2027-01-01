/**
 * Soar's city plan. A block contains a coherent design all the way up
 * (kitBlocks.ts). Its seed, local dimensions and cuts travel with the mesh
 * through every LOD. Explicit family studies can still use the modular
 * sections in ruinKinds, as can bridges and the launch tower.
 *
 * `RuinCity.add` is the generator: a seed and a few boxes placed together (the massing) make one ruined building
 * or a group of them.
 * `layoutRuins` places a circular capital around the central spire. Beyond it lie clusters of lone towers, bridged pairs, canyons of
 * parallel slabs, podiums with towers on them, piles of blocks, buildings fused into one another, groves of slender
 * towers to fight among, and towers split by a collapse into two halves. Every place she can stand in the open
 * becomes a block (a column from the tower's foot up to that floor), so the gunners, the clouds and everything
 * else that reads `world.blocks` keep working; where one floor is overlapped by a tower standing on it, only the
 * parts left open are kept.
 *
 * Metres, y up. A kind's own space has the middle of its foot at the origin; a section places it with a rotation
 * about y and a scale per axis.
 */
import type { Block, Vec3 } from './world';
import type { PropKind } from './outpost';
import { planDistrict } from './cityPlan';
import { CITY_RADIUS, FIRST_CLIMB, SPIRE_ARMS, WALL_CLEARANCE, citadelShaft, cityRings, lookoutSite, roofSpawn, taperLookout, spireBuildings, westAscent, type Lot } from './capital';
import { designKit, footprint, rng, type KitBlock } from './kitBlocks';
import { supportOf } from './blockDetail';
import { fittingBounds, keepInstallations, roofClearance, roofFeeds, serviceRoof } from './roofLayout';
import { addRoofConcrete, type RoofPart } from './roofConcrete';
import { composeTowers } from './towerProfiles';
import impactSamples from './impactSamples.json';
export { rng };

export type Style = 'brutalist' | 'scifi';
/** Footprints, all of them blocks: a rectangle, a long slab, a broad block, and a block with its corners cut. */
export type Plan = 'rect' | 'slab' | 'wide' | 'chamfer';
/** `breach`: a body with chunks cut out of it (see Cut). */
export type Role = 'body' | 'breach' | 'lobby' | 'cap' | 'crown' | 'broken' | 'bridge' | 'ring' | 'span' | 'buttress' | 'corbel' | 'taper' | 'launch' | 'block';
/**
 * A family: how its towers are massed, all the way up.
 *  - jenga: slabs of three storeys, each pushed out to the next side round from the last, so the ends they leave
 *    uncovered spiral up the tower as ledges.
 *  - monolith: one sheer shaft from foot to top: solid piers at its corners, and between them down every face a
 *    recessed strip of windows, a grid of mullions over dark glass.
 *  - outrigger: a shaft with a block three storeys deep cantilevered off it near the top of every body, off
 *    alternate sides: a roof on each, shelter under it.
 *  - slot: a slab split down the middle by a canyon to fly along, closed only by a bridge every twelve storeys.
 *  - obelisk: a sheer eight-sided shaft, fins up it: its cut corners glazed, two window strips down each face
 *    either side of a fin.
 *  - ringed: a drum, eight-sided: plain walls banded every two storeys, a slit window down each side, landing
 *    rings round it every other body.
 *  - podded: a slender core with blocks hung off it, climbing a side at a time, each one's roof a ledge.
 */
export type System = 'jenga' | 'monolith' | 'outrigger' | 'slot' | 'obelisk' | 'ringed' | 'podded';
/**
 * The intact tops, every one a roof to land on:
 *  - head: a block a little wider than the tower on a recessed neck, its soffit chamfered out to it, its walls the
 *    family's own, windowed, a groove under its roof slab; the stair's housing and cooling plant on its roof.
 *  - frame: the top storeys open right through between two end walls, a portal under the roof.
 *  - bunker: a storey, then walls raked back at 45 degrees to a flat roof with two huts on it.
 *  - stepped: three tiers stepping in, a ledge round each, and a needle.
 *  - louvre: plates standing out round a recessed core, the top one the roof.
 *  - saucer: a plate far wider than the tower (a block with its corners cut), on a neck.
 *  - prongs: the tower forks into two blocks of different heights, a gap to fly through between them.
 *  - halo: a roof, and a frame held up over it on four pylons, to land on.
 *  - spire: battered in two stages to a small pad, a rib up each face.
 *  - wedge: one raked plane across the whole top, up to a ledge along its high side: a slope to slide down.
 */
export type Crown = 'head' | 'frame' | 'bunker' | 'stepped' | 'louvre' | 'saucer' | 'prongs' | 'halo' | 'spire' | 'wedge' | 'crest' | 'mitre' | 'horns' | 'flare';

/** One storey, floor to floor. */
export const FLOOR = 4;
export const BODY_FLOORS = 12;
export const BODY_HEIGHT = FLOOR * BODY_FLOORS;
/** The floor slab at the foot of a broken top. */
export const SLAB = 0.4;
/** How many storeys still stand on the most whole bay of a broken top. */
export const BROKEN_FLOORS = 9;
/** Where a cap's roof is, and the parapet's top. */
export const CAP = { roof: 4, height: 4 };
/**
 * A cap's hat (as the kit's roofs): a heavy plate overhanging the walls on a soffit chamfered out of them, under the
 * roof's own slab. Only on a square plan's cap, and only where it has the room (see column): side by side with
 * another, the two would run into each other. How far out; where its soffit starts, its plate, its top.
 */
export const HAT = { out: 1.8, from: 0.6, plate: 1.6, top: 2.6 };
/** As drawn, a tall tower's plinth: how far its shaft is set in from the plinth's sides. */
export const PLINTH = { inset: 2.5 };
/** Each crown's roof (where the tower's top is) and its top: the same, no roof having a wall round it (she's to
 * run off any edge). */
export const CROWN: Record<Crown, { roof: number; height: number }> = {
  head: { roof: 20, height: 20 },
  frame: { roof: 16.4, height: 16.4 },
  bunker: { roof: 9, height: 9 },
  stepped: { roof: 19, height: 19 },
  louvre: { roof: 16.2, height: 16.2 },
  saucer: { roof: 11.6, height: 11.6 },
  prongs: { roof: 27.2, height: 27.2 },
  halo: { roof: 1.6, height: 1.6 },
  spire: { roof: 40, height: 40 },
  wedge: { roof: 30, height: 30 },
  crest: { roof: 44, height: 44 },
  mitre: { roof: 27, height: 27 },
  horns: { roof: 6, height: 6 },
  flare: { roof: 17, height: 17 },
};
/** Mitred shoulders: a recessed neck, a storey or three of wall, then all four sides raked in to a pad: how far in
 * (a share of the lesser side, and at most). */
export const MITRE = { neck: 3, wall: 12, inset: 0.26, most: 9 };
/** Horns: a pylon on each corner of an open roof, its outer faces plumb, the two at one end taller: how wide each
 * is at its foot and its top, and how tall. (Each one's top is somewhere to land, just.) */
export const HORNS = { size: 4.4, top: 3.3, tall: 20, short: 12 };
/** A flared head: a recessed neck, then the walls flaring out (by this share of the width a side) up to a slab
 * wider than the tower: how tall the neck and the flare are. */
export const FLARE = { neck: 2.5, cone: 9, out: 0.12 };
export const mitreInset = (w: number, d: number) => Math.min(MITRE.inset * Math.min(w, d), MITRE.most);
/** A horned roof's four pylons: each one's foot, its top (the outer corner the same), and how tall it is. */
export function hornsOf(plan: Plan, w: number, d: number): (Rect & { top: Rect; tall: number })[] {
  const r = fitRect(outline(plan, w, d), 0.1);
  if (!r) return [];
  const s = Math.min(HORNS.size, 0.3 * Math.min(r.x1 - r.x0, r.z1 - r.z0)), t = (s * HORNS.top) / HORNS.size;
  return [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([sx, sz]) => {
    const cx = sx < 0 ? r.x0 : r.x1, cz = sz < 0 ? r.z0 : r.z1;
    const at = (e: number): Rect => ({ x0: Math.min(cx, cx - sx * e), x1: Math.max(cx, cx - sx * e), z0: Math.min(cz, cz - sz * e), z1: Math.max(cz, cz - sz * e) });
    return { ...at(s), top: at(t), tall: sx < 0 ? HORNS.tall : HORNS.short };
  });
}
/**
 * A crest: blades standing across the roof, a canyon between each two, every blade's top stepped: a jagged skyline.
 * The slab they stand on; and each blade's two edges (shares of the width), where along it its top steps (a share
 * of the depth), and its top to either side of that.
 */
export const CREST = {
  base: 6,
  blades: [
    { x0: -0.5, x1: -0.3, split: 0.1, near: 44, far: 31 },
    { x0: -0.1, x1: 0.1, split: -0.15, near: 19, far: 29 },
    { x0: 0.3, x1: 0.5, split: 0.2, near: 25, far: 38 },
  ],
};
/** A battered section: a body whose walls rake in as it climbs, to this share of its foot's width and depth; plumb
 * for a plinth at its foot and a collar at its top, ribs standing on the rake. */
export const TAPER = { top: 0.78, plinth: 2.5, collar: 3 };
/** A spire: where its two stages end, and how much of the tower's width each ends at; between them a dark neck. */
export const SPIRE = { stage: 22, neck: 2.4, mid: 0.64, top: 0.38 };
/** A wedge: how high its low side is, and how deep the ledge along its high side (a share of the width). */
export const WEDGE = { low: 5, ledge: 0.24 };
/** How far each crown reaches out past the tower's walls, on each side, as a share of its width. */
export const OVERHANG: Record<Crown, number> = { head: 0.08, frame: 0, bunker: 0, stepped: 0, louvre: 0.07, saucer: 0.45, prongs: 0, halo: 0.13, spire: 0, wedge: 0, crest: 0, mitre: 0, horns: 0, flare: 0.12 };
/** Break a corner along two unequal facets with a tongue of concrete
 * between them. Signed reaches point into the block. Only the exposed
 * edge needs detail, the two outer edges clear the walls by six metres. */
export function cornerBite(x: number, z: number, dx: number, dz: number, rnd: () => number, snap?: (v: number) => number): P[] {
  const w = dx * (0.85 + 0.24 * rnd()), d = dz * (0.86 + 0.24 * rnd());
  const left = 0.16 + 0.17 * rnd(), right = 0.12 + 0.14 * rnd();
  const notch = 0.36 + 0.13 * rnd(), skew = (rnd() - 0.5) * 0.18;
  const u = -6 / Math.abs(w), v = -6 / Math.abs(d);
  // Start at the notch so convexParts can split straight to the outer
  // corner, leaving just two clipping volumes in either winding.
  const ring: P[] = [
    [notch + skew, notch - skew], [0.45 + skew, 0.84 - skew], [right, 1], [u, 0.91],
    [u, v], [0.88, v], [1, left], [0.76 + skew, 0.56 - skew],
  ];
  const poly: P[] = ring.map(([a, b]) => [x + w * a, z + d * b]);
  // On small blocks the grid can fold the notch back on itself. Skip
  // snapped points that stop the edge sweeping round the outer corner.
  if (!snap) return poly;
  const snapped: P[] = poly.map(([px, pz]) => [snap(px), snap(pz)]);
  const [ox, oz] = snapped[4];
  const edge = [snapped[5]];
  for (const i of [6, 7, 0, 1, 2, 3]) {
    const [ax, az] = edge[edge.length - 1], [bx, bz] = snapped[i];
    if (((ax - ox) * (bz - oz) - (az - oz) * (bx - ox)) * dx * dz > 0) edge.push(snapped[i]);
  }
  return edge.length === 7 ? snapped : [snapped[4], ...edge];
}

/** A chunk bitten out of a block's top, at most `deep` down from the roof. */
export function topBite(r: Rect, top: number, deep: number, rnd: () => number): RuinPrism {
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const cx = rnd() < 0.5 ? -1 : 1, cz = rnd() < 0.5 ? -1 : 1, w = r.x1 - r.x0, d = r.z1 - r.z0;
  const x = cx < 0 ? r.x0 : r.x1, z = cz < 0 ? r.z0 : r.z1, ix = w * range(0.4, 0.65), iz = d * range(0.4, 0.65);
  const poly = cornerBite(x, z, -cx * ix, -cz * iz, rnd);
  return { poly, y0: top - deep * range(0.5, 1), y1: top + 12 };
}

/**
 * A cutter's side that would leave only a sliver of a body standing beyond it: a blade along a wall, or a spike
 * at a corner where a raked side runs out through it. Measured as how far the body (a box w by H by d in the
 * kind's own space, from y0 to y1 of it) reaches past the side, in metres (sx, sy, sz: metres to the kind's unit);
 * under SLIVER, the side is moved out past it, so the chunk takes it all.
 */
export function sliver(pl: Plane, w: number, H: number, d: number, y0: number, y1: number, sx: number, sy: number, sz: number): Plane | undefined {
  const [nx, ny, nz] = pl.n, metre = Math.hypot(nx / sx, ny / sy, nz / sz);
  const ya = Math.max(0, y0), yb = Math.min(H, y1);
  if (yb <= ya || Math.hypot(nx, nz) < 0.5) return undefined;
  let far = -Infinity;
  for (const x of [-w / 2, w / 2]) for (const z of [-d / 2, d / 2]) for (const y of [ya, yb]) far = Math.max(far, nx * x + ny * y + nz * z - pl.d);
  const past = far / metre;
  return past > 0 && past < SLIVER ? { n: pl.n, d: pl.d + far + metre } : undefined;
}
/** How thick a piece of a body left beyond a cutter's side may be, at most, before the cutter takes it too (m). */
export const SLIVER = 7;

/** The outriggers' joints: the top storey of each body set back round a dark core, so the tower reads as blocks
 * stacked on one another, a ledge round each. Its height and how far it's set in. (The other sheer families are
 * one shaft, foot to top.) */
export const JOINT: Partial<Record<System, { h: number; inset: number }>> = { outrigger: { h: 4, inset: 2.2 } };
/** The crowns that narrow the tower: stepped or raked in to a roof smaller than it. (As drawn, a block is as wide
 * at its top as at its foot: a tower that narrows is drawn as blocks that do.) */
export const NARROWS: ReadonlySet<Crown> = new Set<Crown>(['stepped', 'spire', 'mitre', 'bunker']);
/** The crowns a block drawn in a map may have: those that are the block's own top, whole: a head on a collar, a
 * raked roof, blades, two prongs. (Not those that narrow it, nor anything standing up off it or reaching out: slabs on
 * posts, a frame, a disc, plates, horns.) */
export const DRAWN_CROWNS: ReadonlySet<Crown> = new Set<Crown>(['head', 'wedge', 'crest', 'prongs']);
/** The families that are one shaft: no wings or pods, nothing reaching out more than a cantilevered block's or a
 * service shaft's few metres (ruinMeshes.ts juts, shafts). */
export const SHEER: ReadonlySet<System> = new Set<System>(['monolith', 'obelisk', 'ringed', 'slot']);
/**
 * The families whose bodies end in a colonnade (as the kit's boxes on stilts): the top two storeys set in to a
 * core, square columns standing round it at the wall's line under a slab, the next block on that. How tall, how far
 * the core's set in, the slab's thickness; the columns' size and the most between them.
 */
export const COLONNADE = { h: 2 * FLOOR, inset: 4, slab: 1.1, column: 2.6, pitch: 12 };
export const COLONNADED: ReadonlySet<System> = new Set<System>(['monolith']);
/**
 * The families whose bodies are chamfered in at top and foot (as the kit's stacked modules), so a notch runs round
 * the tower at every joint: how tall each chamfer is, and how far in it goes.
 */
export const BEVEL = { h: 3, in: 2.2 };
export const BEVELLED: ReadonlySet<System> = new Set<System>(['obelisk']);
/** The families whose bodies have cantilevered blocks (ruinMeshes.ts juts): each body swung round from the last. */
export const JUTTING: ReadonlySet<System> = new Set<System>(['monolith', 'obelisk']);
/** How far each family's bodies reach out past the footprint (its wings, its pods), as a share of its width. */
export const SPREAD: Partial<Record<System, number>> = { outrigger: 0.36, podded: 0.17 };
/** A head: its neck's height, and how much wider than the tower it is. */
export const HEAD = { neck: 4, grow: 1.16, round: 1.14 };
/** A frame: its floor slab's top, the portal's top, and each end wall's thickness as a share of the width. */
export const FRAME = { floor: 1.2, open: 13.2, wall: 0.18 };
/** A bunker: its storey of wall, then how far its roof is raked back (and up). */
export const BUNKER = { wall: 4, slope: 5 };
/** A stepped crown's tiers above its foot slab: each one's share of the tower's width, and its height. */
export const STEPS: [number, number][] = [[0.78, 7], [0.58, 6], [0.4, 5]];
/** A louvre crown: how far its plates stand out, how far its core is set in, and the plates' heights. */
export const LOUVRE = { out: 2, core: 1.2, plates: [[0, 1.6], [4.6, 6.2], [9.2, 10.8], [13.8, 16.2]] as [number, number][] };
/** A saucer: the foot of its underside (on the neck), and of its rim. */
export const SAUCER = { under: 6, rim: 10 };
/** Prongs: half the gap between them (a share of the width), their foot slab, and each one's top. */
export const PRONGS = { gap: 0.16, base: 1.2, tall: 27.2, short: 19.2 };
/** A halo: the pylons' lift, the frame's thickness, and its outer and inner half sizes (shares of the width and depth). */
export const HALO = { lift: 12, thick: 1.2, outer: 0.63, inner: 0.4 };
/** A jenga body: its slabs, how far each is pushed out (a share of the width it's pushed across) and the recessed
 * band under each. */
export const JENGA = { slabs: 4, push: 0.22, gap: 1 };
/** A slot body's canyon, across its middle. */
export const SLOT = 7;
/** A podded body's core (half its size, a share of the narrower side), and its pods: how many, how wide, how far
 * out past the core and how tall. */
export const PODS = { core: 0.3, count: 6, wide: 0.42, out: 0.37, tall: 6.5 };
/** A sky lobby: three storeys open round the core, to fly through. */
export const LOBBY = 12;
export const BRIDGE = { length: 40, width: 7, height: 2, deck: 2 };
/** A megaspan: a beam storeys deep slung between two towers, its roof a deck; and where one's broken, how much of
 * its end is gone (the cut's out past it). */
export const SPAN = { length: 40, width: 20, height: 16, deck: 16, broken: 8 };
/** A buttress: a fin standing out from a wall onto the roof below, its top raked down from the wall to a low toe (its
 * thickness, how far out, how tall, the toe's height); a corbel is one upside down, a bracket under an overhang. */
export const BUTTRESS = { thick: 4, out: 16, tall: 32, toe: 5, wide: 24 };
/** A landing ring round a tower `tower` metres across: its deck's half size, where it goes into the wall, its rim. */
export const RING = { outer: 26, inner: 14, height: 2.2, rim: 1, tower: 30, strip: 17.8 };

/**
 * How a tall box with nothing on it is massed, a few blocks rather than one shaft:
 *  - shaft: one column, straight up.
 *  - setback: stepping in as it rises (or, brutalist, out, each tier overhanging the one below).
 *  - offset: blocks stacked off-centre, each pushed out over the one below a different way: cantilevers, a roof
 *    left at each shift.
 *  - crossed: long slabs stacked across one another, each turned a quarter from the one below, their ends out in
 *    the air.
 *  - twin: two shafts with the sky between them, laddered together by megaspans.
 *  - hammer: a narrow neck, and on it a block far wider than the tower, shelter all round under it.
 *  - gate: two legs and a massive lintel across them, the sky through the middle; a tall one, a gate on a gate.
 *  - stilted: the upper mass lifted clear of the lower on legs at its corners, open right through between them.
 *  - clustered: a core, and big boxes hung off its faces at different heights, each one's roof a deck.
 *  - fins: a shaft between two blades, longer and taller than it is, its roof a canyon between them.
 *  - tapered: one shaft battered in again and again as it climbs, plumb between: an obelisk, its top a fraction of
 *    its foot.
 */
export type Form = 'shaft' | 'setback' | 'offset' | 'crossed' | 'twin' | 'hammer' | 'gate' | 'stilted' | 'clustered' | 'fins' | 'tapered' | 'kit';
export const FORMS: Form[] = ['shaft', 'setback', 'offset', 'crossed', 'twin', 'hammer', 'gate', 'stilted', 'clustered', 'fins', 'tapered', 'kit'];

/** The footprint each plan's sections are modelled at. */
export const NOMINAL: Record<Plan, [number, number]> = { rect: [32, 28], slab: [60, 18], wide: [90, 80], chamfer: [30, 30] };
export const PLANS: Record<Style, Plan[]> = { brutalist: ['rect', 'slab', 'wide'], scifi: ['chamfer'] };
/** Each plan's families. */
export const SYSTEMS: Record<Plan, System[]> = {
  rect: ['jenga', 'monolith', 'outrigger'], slab: ['slot', 'monolith', 'outrigger'], wide: ['monolith'],
  chamfer: ['obelisk', 'ringed', 'podded'],
};
/** Each family's crowns. */
export const CROWNS: Record<System, Crown[]> = {
  jenga: ['head', 'frame', 'wedge', 'horns'], monolith: ['head', 'louvre', 'spire', 'wedge', 'crest', 'mitre', 'horns', 'flare'], outrigger: ['bunker', 'prongs', 'mitre', 'flare'], slot: ['frame', 'bunker'],
  obelisk: ['stepped', 'louvre', 'spire', 'crest', 'mitre', 'horns', 'flare'], ringed: ['saucer', 'halo', 'head', 'spire', 'wedge', 'mitre'], podded: ['louvre', 'prongs', 'horns'],
};

/** A head's footprint, full width and depth, about the middle. */
export function headSize(plan: Plan, w: number, d: number): [number, number] {
  const g = plan === 'chamfer' ? HEAD.round : HEAD.grow;
  return [w * g, d * g];
}
export const saucerRadius = (w: number, d: number) => 0.95 * Math.min(w, d);

/** A block with its corners cut, its flats `r` from the middle (an octagon, sides along the axes). */
export function octagon(r: number, cut = 0.29): [number, number][] {
  const c = r * cut * 2;
  return [[r, -r + c], [r - c, -r], [-r + c, -r], [-r, -r + c], [-r, r - c], [-r + c, r], [r - c, r], [r, r - c]];
}

export type Rect = { x0: number; z0: number; x1: number; z1: number };

/**
 * A chunk taken out of a body: a box in the kind's own space (metres, y from its foot), everything of the body
 * inside it gone. It may reach past the body's walls, and above or below it (a cut placed across several sections).
 * The blocks give a tower its shape; the cuts are laid over them to take pieces out.
 */
export interface Cut {
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
  /** Its outline in plan, if it isn't its box: convex, inside the box. */
  poly?: P[];
  /** Its faces, if it's neither: a convex block with leaning sides (see boulder), its foot flat at y0, the floor
   * it leaves. Its box bounds it. */
  planes?: Plane[];
}
/** A face of a convex block: what's inside it has n.p <= d. */
export interface Plane { n: Vec3; d: number; internal?: boolean }

/** A flat polygon in space cut by a plane: what's inside it. */
export function clip3(poly: Vec3[], pl: Plane): Vec3[] {
  const out: Vec3[] = [], side = (p: Vec3) => p[0] * pl.n[0] + p[1] * pl.n[1] + p[2] * pl.n[2] - pl.d;
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length], sp = side(p), sq = side(q);
    if (sp <= 0) out.push(p);
    if ((sp <= 0) !== (sq <= 0)) { const t = sp / (sp - sq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]); }
  });
  return out;
}
/** A convex block's faces, one polygon to each of its planes (empty where a plane doesn't touch it). */
export function hullFaces(planes: Plane[]): Vec3[][] {
  return planes.map((pl, i) => {
    const l = Math.hypot(...pl.n), n: Vec3 = [pl.n[0] / l, pl.n[1] / l, pl.n[2] / l], o: Vec3 = [n[0] * pl.d / l, n[1] * pl.d / l, n[2] * pl.d / l];
    // (Two axes in the plane, and a square on it far bigger than anything here.)
    const a: Vec3 = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u: Vec3 = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
    const ul = Math.hypot(...u);
    u = [u[0] / ul, u[1] / ul, u[2] / ul];
    const v: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]], R = 4000;
    let poly: Vec3[] = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([s, t]) => [o[0] + R * (s * u[0] + t * v[0]), o[1] + R * (s * u[1] + t * v[1]), o[2] + R * (s * u[2] + t * v[2])] as Vec3);
    for (let j = 0; j < planes.length && poly.length >= 3; j++) if (j !== i) poly = clip3(poly, planes[j]);
    return poly.length >= 3 ? poly : [];
  });
}

/** A jenga body's slab i (0 at the foot), pushed out to -x, +z, +x, -z in turn. */
export function jengaSlab(i: number, w: number, d: number): Rect {
  const px = JENGA.push * w, pz = JENGA.push * d;
  switch (i % 4) {
    case 0: return { x0: -w / 2, x1: w / 2 - px, z0: -d / 2, z1: d / 2 };
    case 1: return { x0: -w / 2, x1: w / 2, z0: -d / 2 + pz, z1: d / 2 };
    case 2: return { x0: -w / 2 + px, x1: w / 2, z0: -d / 2, z1: d / 2 };
    default: return { x0: -w / 2, x1: w / 2, z0: -d / 2, z1: d / 2 - pz };
  }
}

/** An outrigger's wing, in the kind's space: off +x of a rect (off +z of a slab), near the top of the body. */
export function wingOf(plan: Plan, w: number, d: number) {
  const y0 = BODY_HEIGHT - 17, y1 = BODY_HEIGHT - 5;
  if (plan === 'slab') return { x0: -0.2 * w, x1: 0.2 * w, z0: d / 2 - 1, z1: d / 2 + 0.5 * d, y0, y1 };
  return { x0: w / 2 - 1, x1: w / 2 + SPREAD.outrigger! * w, z0: -0.3 * d, z1: 0.3 * d, y0, y1 };
}

/** A podded body's pods, in the kind's space: a side at a time round the core, climbing. */
export function podsOf(w: number, d: number) {
  const m = Math.min(w, d), rc = PODS.core * m, pw = PODS.wide * m / 2, out = rc + PODS.out * m;
  return Array.from({ length: PODS.count }, (_, j) => {
    const y0 = 1 + j * (BODY_HEIGHT / PODS.count), y1 = y0 + PODS.tall;
    switch (j % 4) {
      case 0: return { x0: rc - 1.5, x1: out, z0: -pw, z1: pw, y0, y1, dir: 0 };
      case 1: return { x0: -pw, x1: pw, z0: rc - 1.5, z1: out, y0, y1, dir: 1 };
      case 2: return { x0: -out, x1: -rc + 1.5, z0: -pw, z1: pw, y0, y1, dir: 2 };
      default: return { x0: -pw, x1: pw, z0: -out, z1: -rc + 1.5, y0, y1, dir: 3 };
    }
  });
}

type P = [number, number];

/** Each edge's unit normal into a convex polygon. */
export function inwards(poly: P[]): P[] {
  const cx = poly.reduce((t, p) => t + p[0], 0) / poly.length, cz = poly.reduce((t, p) => t + p[1], 0) / poly.length;
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez) || 1;
    let nx = -ez / l, nz = ex / l;
    if (nx * (cx - a[0]) + nz * (cz - a[1]) < 0) { nx = -nx; nz = -nz; }
    return [nx, nz];
  });
}

/** A convex polygon with each edge moved in by its own distance (out, where negative). Same corners, in order. */
export function inset(poly: P[], by: number | number[]): P[] {
  const n = inwards(poly), d = (i: number) => (typeof by === 'number' ? by : by[i]);
  return poly.map((p, i) => {
    const j = (i + poly.length - 1) % poly.length;
    const a = n[j], b = n[i];
    // n_j · v = n_j · p + d_j and n_i · v = n_i · p + d_i.
    const ca = a[0] * p[0] + a[1] * p[1] + d(j), cb = b[0] * p[0] + b[1] * p[1] + d(i);
    const det = a[0] * b[1] - a[1] * b[0];
    if (Math.abs(det) < 1e-6) return [p[0] + b[0] * d(i), p[1] + b[1] * d(i)];
    return [(ca * b[1] - a[1] * cb) / det, (a[0] * cb - ca * b[0]) / det];
  });
}

const rectP = (r: Rect): P[] => [[r.x1, r.z0], [r.x0, r.z0], [r.x0, r.z1], [r.x1, r.z1]];

/** A body's solid blocks, each a convex prism: what a cut takes out of, and what's left round its faces. */
export function bodySolids(system: System, plan: Plan, w: number, d: number): { poly: P[]; y0: number; y1: number; bare?: boolean; hull?: boolean }[] {
  const H = BODY_HEIGHT;
  switch (system) {
    case 'jenga': {
      const h = H / JENGA.slabs;
      return Array.from({ length: JENGA.slabs }, (_, i) => ({ poly: rectP(jengaSlab(i, w, d)), y0: i * h + JENGA.gap, y1: (i + 1) * h }));
    }
    case 'slot': return [-1, 1].map(s => ({ poly: rectP(s < 0 ? { x0: -w / 2, x1: -SLOT / 2, z0: -d / 2, z1: d / 2 } : { x0: SLOT / 2, x1: w / 2, z0: -d / 2, z1: d / 2 }), y0: 0, y1: H }));
    case 'outrigger': {
      const g = wingOf(plan, w, d), j = JOINT.outrigger!;
      return [{ poly: outline(plan, w, d), y0: 0, y1: H - j.h }, { poly: outline(plan, w - 2 * j.inset, d - 2 * j.inset), y0: H - j.h, y1: H }, { poly: rectP(g), y0: g.y0, y1: g.y1 }];
    }
    case 'podded': {
      const rc = PODS.core * Math.min(w, d);
      return [{ poly: outline('chamfer', rc * 2, rc * 2), y0: 0, y1: H }, ...podsOf(w, d).map(p => ({ poly: rectP(p), y0: p.y0, y1: p.y1 }))];
    }
    default: {
      const j = JOINT[system];
      if (j) return [{ poly: outline(plan, w, d), y0: 0, y1: H - j.h }, { poly: outline(plan, w - 2 * j.inset, d - 2 * j.inset), y0: H - j.h, y1: H }];
      // (The chamfers' own solids are drawn as such, ruinMeshes.ts solidFrustum: these are near enough for the rest.)
      if (BEVELLED.has(system)) {
        const p = bodyOutline(system, plan, w, d), q = inset(p, BEVEL.in), b = BEVEL.h;
        return [{ poly: q, y0: 0, y1: b, hull: true }, { poly: p, y0: b, y1: H - b }, { poly: q, y0: H - b, y1: H, hull: true }];
      }
      const C = COLONNADE;
      // (A colonnade's core and its slab are bare: no panels on them.)
      if (COLONNADED.has(system)) return [{ poly: outline(plan, w, d), y0: 0, y1: H - C.h }, { poly: outline(plan, w - 2 * C.inset, d - 2 * C.inset), y0: H - C.h, y1: H - C.slab, bare: true }, { poly: outline(plan, w, d), y0: H - C.slab, y1: H, bare: true }];
      return [{ poly: bodyOutline(system, plan, w, d), y0: 0, y1: H }];
    }
  }
}

/** A floor she can stand on, as a rectangle in the kind's own space, y above its foot. `next`: only open when the
 * same kind stands next on it (a jenga body's top slab, uncovered by the next one's first). */
/** A floor in the open. (`thick`: it's a slab that deep with nothing under it, not the top of what stands below.) */
export interface Deck { min: [number, number]; max: [number, number]; y: number; next?: boolean; thick?: number }

/** A broken top's bays: a grid over the footprint, how many storeys each keeps, and the ramps of rubble from a lower bay up to the next. */
export interface Bays {
  nx: number; nz: number; floors: number[]; ramps: [lower: number, higher: number][];
  /** How many of each bay's top storeys are bare frame (slabs and columns, the walls blown off). */
  frame: number[];
  /** The core, standing on as a chimney above the bays: its half width and depth (shares of the footprint's) and
   * its top above the section's foot; none where 0. */
  core: { hx: number; hz: number; top: number };
}

/** The finish of an opening is independent of the architecture and the
 * chance of a building being hit. Amounts are fractions from 0 to 1. */
export interface Destruction {
  seed: number;
  /** How far the exposed walls have collapsed, in quarter steps. */
  level?: number;
  edges: number;
  rebar: number;
  debris: number;
}
export const DEFAULT_DESTRUCTION: Readonly<Required<Destruction>> = { seed: 0, level: 0.75, edges: 0.85, rebar: 0.65, debris: 0.8 };

export interface KindSpec {
  /** Names its meshes, b<id>_building_lod<k>. Above the baked pack's numbers so none of its façades are taken. */
  id: number;
  style: Style;
  plan: Plan;
  role: Role;
  system: System;
  /** Its family among the plan's (the index of its system). */
  family: number;
  /** Modelled width, height (to stack the next on) and depth. */
  size: Vec3;
  seed: number;
  /** A cap's or crown's roof: the tower's top is here. */
  roof?: number;
  decks: Deck[];
  crown?: Crown;
  bays?: Bays;
  /** A breach's chunks taken out. */
  cuts?: Cut[];
  destruction?: Destruction;
  /** A cut body that was a tower's top: it has a roof. */
  roofed?: boolean;
  /** A broken ring: which of its eight sides (a flat, as octagon() numbers them) is lost, with the corners beside it. */
  gap?: number;
  /** A part of the launch tower (role 'launch'): see LAUNCH. */
  part?: LaunchPart;
  /** The camps' equipment on its roof (see roofPlant): drawn and collided with as the camps' is (roofProps.ts). */
  props?: RoofProp[];
  /** A cap with a hat (see HAT). */
  hat?: boolean;
  /**
   * A body with nothing reaching out of its footprint (its family's juts, fins, pipes, shafts): for a column side by
   * side with others (see column), where they'd run into the next one's.
   */
  flush?: boolean;
  /** The solid masses of a generated building or a section of the launch spire. */
  blocks?: KitBlock[];
  /** Roof furniture with a solid full-width plinth, in kit metres. */
  plinthCorner?: number;
  /** A cut one: the one it was cut from. */
  uncut?: number;
}

export type LaunchPart = 'foot' | 'podium' | 'shaft' | 'head';
/**
 * The legacy launch tower used for the lineup. Every plan is a chamfered square
 * (eight-sided). Widths are in units of the tower's size (`S`), heights in metres.
 *  - foot: out of the floor to the podium, plain, in the cloud.
 *  - podium: broad, glazed channels down its faces, its roof a terrace round the shaft; then a raked skirt in to
 *    the shaft (`skirt`: its foot's width, and how high it rakes).
 *  - shaft: slimmer, in segments, each on a recessed collar (`collar`: how tall, how far in), two glazed channels
 *    down each face and one down each corner, the panels between punched with windows.
 *  - head: a glazed neck, raked brackets out from it under a chamfered soffit, then the broad head, its panels in
 *    two tiers parted by a reveal, a groove under its roof slab; the roof open all round, where she starts. In
 *    its middle a dais with raked sides (`dais`: its top's width in S, its
 *    height, how far its sides rake out), and on that a landing pad (`pad`). And what a roof like that has: the
 *    housing of the stair and lifts up to it, a door in its face toward the pad, a mast for the radio on it
 *    (`lift`: its rectangle in S, height, and mast); cooling plant along one side, a row of units with a fan
 *    in a shroud on each (`plant`); and a dish on a pedestal, tilted up and out (`dish`: where, in S, its
 *    pedestal's height, its radius, depth and tilt, and the way it faces).
 *  - deck: the roof's slab bevelled off round its edge (`bevel`), and on it the deck, one slab a `margin` in from
 *    the bevel, standing `sink` proud, its top edge chamfered (`chamfer`): a groove round the edge, nothing else.
 */
export const LAUNCH = {
  foot: 2.6, podium: 0.46, skirt: { w: 2.1, h: 12 }, shaft: 1.7, segment: 100, collar: { h: 4, inset: 2.6 },
  neck: { w: 1.3, h: 18 }, soffit: { w: 1.8, h: 6 }, head: { w: 2.4, h: 44 }, groove: { h: 0.8, inset: 0.8 }, slab: 1.2,
  dais: { w: 1, h: 2.4, rake: 2.4 }, pad: { w: 0.66, h: 0.4, ring: 0.5 },
  deck: { bevel: 0.45, margin: 0.5, sink: 0.14, chamfer: 0.07 },
};

/** A piece of the enemy camps' equipment (outpost.ts) on a roof, in a kind's own space: its foot, and which way its
 * front (+z as modelled) faces. */
export interface RoofProp { kind: PropKind; x: number; y: number; z: number; yaw: number; group?: number }

/** The older modular crowns also use complete installations. Only
 * keep groups supported by the polygon and outside the central dais. */
export function roofPlant(w: number, d: number, roof: number, seed: number, o: { corner?: number; poly?: readonly (readonly [number, number])[]; clear?: number } = {}): RoofProp[] {
  if (Math.min(w, d) < 16) return [];
  const site = serviceRoof([0, roof, 0], w, d, 0, seed, false);
  const poly = o.poly ?? outline(o.corner ? 'chamfer' : 'rect', w, d);
  const clear = (o.clear ?? 0) / 2;
  keepInstallations(site, p => {
    const [x, , z] = p.foot;
    const { halfWidth: a, halfDepth: b } = fittingBounds(p, 0);
    if (Math.abs(x) < clear + a && Math.abs(z) < clear + b) return false;
    return [-a, a].every(u => [-b, b].every(v => inPoly(poly, x + u, z + v)));
  });
  // Legacy crowns place the machines directly on their own deck.
  return site.props.map(({ kind, foot: [x, , z], yaw, group }) => ({ kind, x, y: roof, z, yaw, group }));
}

/** How tall the launch tower's head part is, neck to roof. */
export const launchHead = () => LAUNCH.neck.h + LAUNCH.soffit.h + LAUNCH.head.h;
/** The rectangles of a chamfered square `w` wide that its floor is made of: across the middle, and either end. */
export function octagonDecks(w: number, y: number, thick?: number): Deck[] {
  const h = w / 2, c = h - CHAMFER * w;
  const t = thick === undefined ? {} : { thick };
  return [{ min: [-h, -c], max: [h, c], y, ...t }, { min: [-c, c], max: [c, h], y, ...t }, { min: [-c, -h], max: [c, -c], y, ...t }];
}

/** The height of a broken bay's floor, from the foot of its section. */
export const bayTop = (floors: number) => (floors > 0 ? floors * FLOOR + 0.9 : SLAB);

/** The chamfer cut from each corner of a chamfered plan, as a share of its narrower side. */
export const CHAMFER = 0.2;

/** A plan's outline at the given size, a convex polygon round the origin. */
/** The families whose bodies are drums (see bodyOutline). */
export const ROUND: ReadonlySet<System> = new Set<System>(['ringed']);
/** How many sides a drum (a ringed tower's body) has: eight, its flats square to the axes. Blocky, as everything
 * is: nothing round is faked with many facets. */
export const DRUM_SIDES = 8;
/**
 * A body's outline: its plan's, but a ringed tower's is a drum (as the kit's round towers: a cylinder, its flats
 * square to the axes), inside its octagon, so its caps and crowns sit over it like the kit's hats.
 */
export function bodyOutline(system: System, plan: Plan, w: number, d: number): [number, number][] {
  if (!ROUND.has(system)) return outline(plan, w, d);
  // (Turning the same way round as outline's.)
  const r = 1 / Math.cos(Math.PI / DRUM_SIDES);
  return Array.from({ length: DRUM_SIDES }, (_, i) => {
    const a = -((i + 0.5) * 2 * Math.PI) / DRUM_SIDES;
    return [(w / 2) * r * Math.cos(a), (d / 2) * r * Math.sin(a)] as [number, number];
  });
}
export function outline(plan: Plan, w: number, d: number): [number, number][] {
  const x = w / 2, z = d / 2;
  if (plan === 'chamfer') {
    const c = CHAMFER * Math.min(w, d);
    return [[x, -z + c], [x - c, -z], [-x + c, -z], [-x, -z + c], [-x, z - c], [-x + c, z], [x - c, z], [x, z - c]];
  }
  return [[x, -z], [-x, -z], [-x, z], [x, z]];
}

/** Clip a polygon against one axis in plan. */
export function cutBy(poly: P[], axis: 0 | 1, v: number, above: boolean): P[] {
  const out: P[] = [], side = (p: P) => (above ? p[axis] - v : v - p[axis]);
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length], sp = side(p), sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  });
  return out;
}
/** A convex polygon cut to a rectangle. */
export const clipRect = (poly: P[], r: Rect) => cutBy(cutBy(cutBy(cutBy(poly, 0, r.x0, true), 0, r.x1, false), 1, r.z0, true), 1, r.z1, false);
/** Whether a point's at least `m` inside a convex polygon. */
function within(poly: P[], x: number, z: number, m: number) {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  return poly.every((a, i) => {
    const b = poly[(i + 1) % poly.length], ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez);
    if (l < 1e-6) return true;
    let nx = -ez / l, nz = ex / l;
    if (nx * (cx - a[0]) + nz * (cz - a[1]) < 0) { nx = -nx; nz = -nz; }
    return nx * (x - a[0]) + nz * (z - a[1]) >= m;
  });
}
/** The largest rectangle (of the polygon's proportions, about its middle) at least `m` inside a convex polygon. */
function fitRect(poly: P[], m = 0.15): Rect | undefined {
  if (poly.length < 3) return undefined;
  const xs = poly.map(p => p[0]), zs = poly.map(p => p[1]);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cz = (Math.max(...zs) + Math.min(...zs)) / 2;
  const hw = (Math.max(...xs) - Math.min(...xs)) / 2, hd = (Math.max(...zs) - Math.min(...zs)) / 2;
  const ok = (s: number) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([a, b]) => within(poly, cx + a * hw * s, cz + b * hd * s, m));
  let lo = 0, hi = 1;
  if (ok(1)) lo = 1;
  else for (let i = 0; i < 14; i++) { const s = (lo + hi) / 2; if (ok(s)) lo = s; else hi = s; }
  return lo > 0.05 ? { x0: cx - hw * lo, z0: cz - hd * lo, x1: cx + hw * lo, z1: cz + hd * lo } : undefined;
}
const deckOf = (r: Rect | undefined, y: number): Deck[] => (r ? [{ min: [r.x0, r.z0], max: [r.x1, r.z1], y }] : []);
const roomy = (dk: Deck) => dk.max[0] - dk.min[0] > 2 && dk.max[1] - dk.min[1] > 2;
/** The rectangle she can use on a whole roof: out to its edges, and inside a chamfered plan's corners. */
const roofDeck = (plan: Plan, w: number, d: number, y: number) => deckOf(fitRect(outline(plan, w, d)), y);
const holed = (decks: Deck[], holes: Rect[]): Deck[] => decks.flatMap(dk => subtractRects({ x0: dk.min[0], z0: dk.min[1], x1: dk.max[0], z1: dk.max[1] }, holes)
  .map(r => ({ ...dk, min: [r.x0, r.z0], max: [r.x1, r.z1] }) as Deck));

/** A crown's floors in the open. */
function crownDecks(crown: Crown, plan: Plan, w: number, d: number): Deck[] {
  const { roof } = CROWN[crown];
  let decks: Deck[] = [];
  const poly = outline(plan, w, d);
  switch (crown) {
    case 'head': {
      const [hw, hd] = headSize(plan, w, d);
      decks.push({ min: [-hw / 2 + 0.15, -hd / 2 + 0.15], max: [hw / 2 - 0.15, hd / 2 - 0.15], y: roof });
      break;
    }
    case 'spire': decks = roofDeck(plan, w * SPIRE.top, d * SPIRE.top, roof); break;
    case 'wedge': decks.push({ min: [w / 2 - w * WEDGE.ledge + 0.3, -d / 2 + 0.15], max: [w / 2 - 0.15, d / 2 - 0.15], y: roof }); break;
    case 'crest': {
      // Each blade's two tops, and the canyons between them.
      const strip = (x0: number, x1: number) => cutBy(cutBy(poly, 0, x0 * w, true), 0, x1 * w, false);
      CREST.blades.forEach((b, i) => {
        const piece = strip(b.x0, b.x1), next = CREST.blades[i + 1];
        decks.push(...deckOf(fitRect(cutBy(piece, 1, b.split * d, false), 0.3), b.near), ...deckOf(fitRect(cutBy(piece, 1, b.split * d, true), 0.3), b.far));
        if (next) decks.push(...deckOf(fitRect(strip(b.x1, next.x0), 0.3), CREST.base));
      });
      break;
    }
    case 'mitre': { const m = mitreInset(w, d); decks = roofDeck(plan, w - 2 * m, d - 2 * m, roof); break; }
    case 'flare': decks = roofDeck(plan, w * (1 + 2 * FLARE.out), d * (1 + 2 * FLARE.out), roof); break;
    case 'horns': {
      const horns = hornsOf(plan, w, d);
      decks = holed(roofDeck(plan, w, d, roof), horns);
      for (const h of horns) decks.push({ min: [h.top.x0, h.top.z0], max: [h.top.x1, h.top.z1], y: roof + h.tall, thick: h.tall });
      break;
    }
    case 'bunker': {
      const s = BUNKER.slope + 0.15;
      decks.push({ min: [-w / 2 + s, -d / 2 + s], max: [w / 2 - s, d / 2 - s], y: roof });
      break;
    }
    case 'stepped': {
      const f = STEPS[STEPS.length - 1][0];
      decks = roofDeck(plan, w * f, d * f, roof);
      break;
    }
    case 'louvre': decks = roofDeck(plan, w + 2 * LOUVRE.out, d + 2 * LOUVRE.out, roof); break;
    case 'saucer': {
      const s = saucerRadius(w, d) * 0.68;
      decks.push({ min: [-s, -s], max: [s, s], y: roof });
      break;
    }
    case 'prongs': {
      const g = PRONGS.gap * w;
      decks.push(...deckOf(fitRect(cutBy(poly, 0, g, true)), PRONGS.tall), ...deckOf(fitRect(cutBy(poly, 0, -g, false)), PRONGS.short),
        ...deckOf(fitRect(cutBy(cutBy(poly, 0, -g, true), 0, g, false), 0.3), PRONGS.base));
      break;
    }
    case 'halo': {
      decks = roofDeck(plan, w, d, roof);
      // (The frame's four sides.)
      const ox = HALO.outer * w, oz = HALO.outer * d, ix = HALO.inner * w, iz = HALO.inner * d, y = roof + HALO.lift + HALO.thick, e = 0.4;
      decks.push({ min: [ix + e, -iz], max: [ox - e, iz], y }, { min: [-ox + e, -iz], max: [-ix - e, iz], y });
      decks.push({ min: [-ix, iz + e], max: [ix, oz - e], y }, { min: [-ix, -oz + e], max: [ix, -iz - e], y });
      break;
    }
    default: decks = roofDeck(plan, w, d, roof);
  }
  return decks.filter(roomy);
}

/** A body's ledges: what each jenga slab's top keeps clear of the next; each wing's roof; each pod's. */
function bodyDecks(system: System, plan: Plan, w: number, d: number): Deck[] {
  const decks: Deck[] = [];
  if (system === 'jenga') {
    const h = BODY_HEIGHT / JENGA.slabs;
    for (let i = 0; i < JENGA.slabs; i++) {
      const top = i === JENGA.slabs - 1;
      // (The slab over the top one is the next body's first, whole.)
      for (const r of subtractRects(jengaSlab(i, w, d), [jengaSlab(i + 1, w, d)])) {
        const e = 0.4;
        if (r.x1 - r.x0 > 3 && r.z1 - r.z0 > 3) decks.push({ min: [r.x0 + e, r.z0 + e], max: [r.x1 - e, r.z1 - e], y: (i + 1) * h, ...(top ? { next: true } : {}) });
      }
    }
  }
  if (system === 'outrigger') {
    const g = wingOf(plan, w, d), e = 0.6;
    // (Clear of the tower's own wall.)
    if (plan === 'slab') decks.push({ min: [g.x0 + e, d / 2 + e], max: [g.x1 - e, g.z1 - e], y: g.y1 });
    else decks.push({ min: [w / 2 + e, g.z0 + e], max: [g.x1 - e, g.z1 - e], y: g.y1 });
  }
  if (system === 'podded') {
    const rc = PODS.core * Math.min(w, d) + 0.6, e = 0.5;
    for (const p of podsOf(w, d)) {
      const r = p.dir === 0 ? { x0: rc, x1: p.x1 - e, z0: p.z0 + e, z1: p.z1 - e } : p.dir === 1 ? { x0: p.x0 + e, x1: p.x1 - e, z0: rc, z1: p.z1 - e }
        : p.dir === 2 ? { x0: p.x0 + e, x1: -rc, z0: p.z0 + e, z1: p.z1 - e } : { x0: p.x0 + e, x1: p.x1 - e, z0: p.z0 + e, z1: -rc };
      decks.push({ min: [r.x0, r.z0], max: [r.x1, r.z1], y: p.y1 });
    }
  }
  return decks;
}

/**
 * A body's floors with chunks cut out of it: its own ledges, less those the cuts took the floor from under, and
 * the floor each cut leaves at its foot, on every block of the body standing up to there.
 */
export function cutDecks(system: System, plan: Plan, w: number, d: number, cuts: Cut[]): Deck[] {
  return decksLeft(bodyDecks(system, plan, w, d), bodySolids(system, plan, w, d), BODY_HEIGHT, cuts);
}
/** A span's solid: one block. */
export const spanSolids = () => [{ poly: rectP({ x0: -SPAN.length / 2, x1: SPAN.length / 2, z0: -SPAN.width / 2, z1: SPAN.width / 2 }), y0: 0, y1: SPAN.height }];
/** A broken span's cuts: its end gone, the break stepping back along one side and up through its deck. */
export function spanBreak(r: () => number): Cut[] {
  const L = SPAN.length / 2, W = SPAN.width, H = SPAN.height, e = L - SPAN.broken, q = (v: number) => Math.round(v * 2) / 2;
  const side = r() < 0.5 ? 1 : -1;
  return [
    { x0: e, x1: L + 4, y0: -1, y1: H + 1, z0: -W, z1: W },
    side > 0 ? { x0: q(e - 3 - 3 * r()), x1: L, y0: -1, y1: H + 1, z0: q(W * (0.05 + 0.2 * r())), z1: W } : { x0: q(e - 3 - 3 * r()), x1: L, y0: -1, y1: H + 1, z0: -W, z1: q(-W * (0.05 + 0.2 * r())) },
    { x0: q(e - 2 - 3 * r()), x1: L, y0: FLOOR * (2 + Math.floor(r() * 2)), y1: H + 1, z0: -W, z1: W },
    side > 0 ? { x0: q(e - 6 - 4 * r()), x1: L, y0: FLOOR * 3, y1: H + 1, z0: -W, z1: q(-W * (0.1 + 0.2 * r())) } : { x0: q(e - 6 - 4 * r()), x1: L, y0: FLOOR * 3, y1: H + 1, z0: q(W * (0.1 + 0.2 * r())), z1: W },
  ];
}
/** A cutter's outline in plan: its own, or its box's. */
export const cutPoly = (c: Cut): P[] => c.poly ?? [[c.x0, c.z0], [c.x1, c.z0], [c.x1, c.z1], [c.x0, c.z1]];
/** Whether a point's inside a cutter's outline, by at least `m` (negative: or within that of it). */
export const inCut = (c: Cut, x: number, z: number, m = 0) => (c.poly ? within(c.poly, x, z, m) : x >= c.x0 + m && x <= c.x1 - m && z >= c.z0 + m && z <= c.z1 - m);
/** Whether a point in space is inside a cutter: by at least `m` of its sides (of every face of a leaning block). */
export const inCut3 = (c: Cut, x: number, y: number, z: number, m = 0) => (c.planes ? c.planes.every(p => p.n[0] * x + p.n[1] * y + p.n[2] * z - p.d <= -m) : y >= c.y0 && y <= c.y1 && inCut(c, x, z, m));

type Box3 = { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number };
/**
 * A box as a chunk actually breaks off: its foot flat (the floor it leaves), every other face tipped. Each side
 * inside the building leans in or out as it climbs and is skewed in plan, the top is raked, and a corner or two is
 * struck off, upright ones and one along the top: so where it meets a wall the break runs at a slant, a different
 * slant on every face. `open`: its sides out past the building (-x, +x, -z, +z), left square.
 */
function boulder(b: Box3, r: () => number, open: boolean[], w: number, d: number, o: { flat?: boolean; back?: number } = {}): Cut {
  const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2, ym = (b.y0 + b.y1) / 2, hx = (b.x1 - b.x0) / 2, hz = (b.z1 - b.z0) / 2, hy = (b.y1 - b.y0) / 2;
  // (What of it's inside the building, each way.)
  const ex = Math.min(b.x1, w / 2) - Math.max(b.x0, -w / 2), ez = Math.min(b.z1, d / 2) - Math.max(b.z0, -d / 2);
  // (And the middle of that: what its faces turn about, however far out past the walls the box goes.)
  const mx = (Math.min(b.x1, w / 2) + Math.max(b.x0, -w / 2)) / 2, mz = (Math.min(b.z1, d / 2) + Math.max(b.z0, -d / 2)) / 2;
  const q3 = (v: number) => Math.round(v * 1000) / 1000;
  const plane = (n: Vec3, p: Vec3): Plane => {
    const l = Math.hypot(...n), m: Vec3 = [q3(n[0] / l), q3(n[1] / l), q3(n[2] / l)];
    return { n: m, d: Math.round((m[0] * p[0] + m[1] * p[1] + m[2] * p[2]) * 100) / 100 };
  };
  // (`flat`: another stands on it, so its top's level, up in that one: a raked top would leave a sliver between.)
  const planes: Plane[] = [{ n: [0, -1, 0], d: -b.y0 }, o.flat ? { n: [0, 1, 0], d: b.y1 } : plane([(r() - 0.5) * 0.6, 1, (r() - 0.5) * 0.6], [mx, b.y1, mz])];
  // Each side inside the building turns about its foot (the floor it leaves is the box's own), leaning back as it
  // climbs, so the hole opens upward, or over it: never so far over that it closes more than a third of the hole.
  // (`back`: how far back at most, for a tall one.)
  const lean = (across: number) => { const v = r() - 0.5; return v < 0 ? v * 2 * (o.back ?? 0.55) : v * 2 * Math.min(0.5, (0.33 * across) / (2 * hy)); };
  const sides: [number, number, boolean, number][] = [[-1, 0, open[0], ex], [1, 0, open[1], ex], [0, -1, open[2], ez], [0, 1, open[3], ez]];
  for (const [sx, sz, isOpen, across] of sides) {
    if (isOpen) { planes.push(plane([sx, 0, sz], [cx + sx * hx, ym, cz + sz * hz])); continue; }
    const k = (r() - 0.5) * 0.5;
    planes.push(plane([sx || k, lean(across), sz || k], [sx ? cx + sx * hx : mx, b.y0, sz ? cz + sz * hz : mz]));
  }
  // Its upright corners inside the building, struck off on the diagonal: a different length each way.
  if (ex >= 8 && ez >= 8) for (const [sx, sz, a, c] of [[-1, -1, 0, 2], [1, -1, 1, 2], [1, 1, 1, 3], [-1, 1, 0, 3]]) {
    if (open[a] || open[c] || r() < 0.25) continue;
    const lx = (0.2 + 0.45 * r()) * ex, lz = (0.2 + 0.45 * r()) * ez, x = cx + sx * hx, z = cz + sz * hz;
    // (Through the two points it leaves on the sides, its normal out towards the corner.)
    planes.push(plane([sx * lz, lean(Math.min(ex, ez)) * Math.hypot(lx, lz), sz * lx], [x - sx * lx, b.y0 + hy * 0.5, z]));
  }
  const ta = r() * Math.PI * 2;
  if (!o.flat) planes.push(plane([Math.cos(ta), 0.6 + 0.6 * r(), Math.sin(ta)], [mx + Math.cos(ta) * ex * 0.28, b.y1 - hy * 0.4, mz + Math.sin(ta) * ez * 0.28]));
  // (No blade or spike of wall left beyond a side: it takes them.)
  for (let i = 2; i < planes.length; i++) { const s = sliver(planes[i], w, Infinity, d, b.y0, b.y1, 1, 1, 1); if (s) planes[i] = { n: s.n, d: Math.round(s.d * 100) / 100 }; }
  const pts = hullFaces(planes).flat();
  if (pts.length < 4) return { ...b };
  const q = (v: number) => Math.round(v * 100) / 100, of = (i: number) => pts.map(p => p[i]);
  return { x0: q(Math.min(...of(0))), x1: q(Math.max(...of(0))), y0: b.y0, y1: q(Math.max(...of(1))), z0: q(Math.min(...of(2))), z1: q(Math.max(...of(2))), planes };
}

/**
 * A cutter as it actually breaks a building: not a clean box but leaning blocks (see boulder). A tall one is two or
 * three stood on one another, each reaching its own distance in from the open side (a crater, deepest at its
 * middle; or sheared, deepest at its top or at its foot), so there's a terrace of floor where one gives way to
 * the next. `w` and `d` are the block's, so it knows which sides are open (out past the building's).
 */
export function shatter(c: Cut, w: number, d: number, r: () => number): Cut[] {
  const n = Math.round((c.y1 - c.y0) / FLOOR);
  if (n < 2) return [c];
  const open = [c.x0 < -w / 2 + 0.5, c.x1 > w / 2 - 0.5, c.z0 < -d / 2 + 0.5, c.z1 > d / 2 - 0.5];
  const parts = n >= 7 ? 3 : n >= 4 ? 2 : 1, u = r();
  const reach = parts === 1 ? [1] : u < 0.4 ? (parts === 3 ? [0.6, 1, 0.66] : [0.68, 1]) : u < 0.7 ? (parts === 3 ? [0.5, 0.76, 1] : [0.6, 1]) : parts === 3 ? [1, 0.76, 0.5] : [1, 0.6];
  // (Along one axis: all of it if it's open both ways or neither, else back towards its open side.)
  const span = (a0: number, a1: number, o0: boolean, o1: boolean, half: number, f: number): [number, number] => {
    const b0 = Math.max(a0, -half), b1 = Math.min(a1, half), keep = Math.max((b1 - b0) * f, Math.min(b1 - b0, 5));
    // (A shallow bite keeps all of what little floor it leaves.)
    if (b1 - b0 < 12) return [a0, a1];
    if (o0 === o1) return o0 ? [a0, a1] : [(a0 + a1) / 2 - ((a1 - a0) / 2) * f, (a0 + a1) / 2 + ((a1 - a0) / 2) * f];
    return o1 ? [b1 - keep, a1] : [a0, b0 + keep];
  };
  const out: Cut[] = [];
  let from = 0;
  for (let j = 0; j < parts; j++) {
    const to = j === parts - 1 ? n : Math.max(from + 2, Math.round((n * (j + 1)) / parts + (r() - 0.5) * 1.6));
    const f = Math.min(1, reach[j] + (r() - 0.5) * 0.12);
    const [x0, x1] = span(c.x0, c.x1, open[0], open[1], w / 2, f), [z0, z1] = span(c.z0, c.z1, open[2], open[3], d / 2, f);
    // (A storey up into the next, so the two are one hole.)
    out.push(boulder({ x0, x1, z0, z1, y0: c.y0 + from * FLOOR, y1: j === parts - 1 ? c.y1 : c.y0 + Math.min(n, to + 1) * FLOOR }, r, open, w, d, { flat: j < parts - 1 }));
    from = Math.min(n - 1, to);
  }
  return out;
}

/**
 * A tower sheared off on the diagonal, two bodies tall: the lower loses its top corner and the upper all but a
 * sliver, one break running up through both. Terraces of floor every three storeys step back across the width
 * (out of +x), each one's edge leaning and skewed, a notch on in from each over part of the depth, so the break is
 * jagged in plan too. `stage`: 0 the lower body's cuts, 1 the upper's; `seed`: which of the shapes it is.
 */
export function shear(stage: 0 | 1, w: number, d: number, seed: number): Cut[] {
  const r = rng(seed * 7919 + stage * 104729 + 3), out: Cut[] = [], steps = 4, rise = BODY_HEIGHT / steps;
  for (let j = 0; j < steps; j++) {
    const last = stage === 1 && j === steps - 1;
    // (The lower body keeps its first storey whole: the tower under it isn't touched.)
    // (Every one of them up through the top: what's over a terrace is gone whichever took it.)
    const y0 = stage === 0 && j === 0 ? FLOOR : j * rise, y1 = BODY_HEIGHT + 2 * FLOOR;
    const xe = last ? -w : w / 2 - (j + 1 + steps * stage) * (w / (2 * steps)) + (r() - 0.5) * (w / 12);
    out.push(boulder({ x0: xe, x1: w, y0, y1, z0: -d, z1: d }, r, [last, true, true, true], w, d, { flat: true, back: 0.22 }));
    if (last) continue;
    // A notch on in, over one end of the depth.
    const zs = (r() - 0.5) * d * 0.5, low = r() < 0.5;
    out.push(boulder({ x0: xe - w * (0.06 + 0.1 * r()), x1: w, y0, y1, z0: low ? -d : zs, z1: low ? zs : d }, r, [false, true, low, !low], w, d, { flat: true, back: 0.22 }));
  }
  return out;
}

/**
 * The floors left of a block with chunks cut out of it: its own, less those the cuts took the floor from under,
 * and at every level a cut starts from, what's left to stand on: where there's a cut above and none below. Worked
 * out a metre square at a time (the cuts' outlines are at any angle), then gathered into a few rectangles, each
 * well inside what's really there.
 */
export function decksLeft(own: Deck[], solids: { poly: P[]; y0: number; y1: number; at?: (y: number) => P[] }[], H: number, cuts: Cut[], foot = false): Deck[] {
  // Intersect each volume with the actual roof before boxing the hole.
  // The bounding box of a leaning cut may sweep across the entire roof.
  const decks = own.flatMap(dk => {
    const [x0, z0] = dk.min, [x1, z1] = dk.max, y = dk.y;
    const holes: Rect[] = [];
    for (const c of cuts) {
      if (y <= c.y0 + 1e-5 || y > c.y1 + 1e-5) continue;
      if (!c.planes) { holes.push(c); continue; }
      let poly: Vec3[] = [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]];
      for (const plane of c.planes) poly = clip3(poly, plane);
      if (poly.length < 3) continue;
      const xs = poly.map(p => p[0]), zs = poly.map(p => p[2]);
      holes.push({ x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) });
    }
    return holes.length ? holed([dk], holes) : [dk];
  });
  // (`foot`: a cut from the block's very foot leaves the top of what it stands on.)
  const levels = [...new Set(cuts.map(c => c.y0))].filter(y => (foot ? y > -0.05 : y > 0.05) && y < H - 0.05);
  for (const Y of levels) {
    const above = cuts.filter(c => c.y0 <= Y + 0.1 && c.y1 > Y + 0.1), below = cuts.filter(c => c.y0 < Y - 0.1 && c.y1 > Y - 0.1);
    for (const s of solids) {
      if ((Y > 0.05 ? s.y0 > Y - 0.5 : s.y0 > 0.05) || s.y1 < Y) continue;
      const section = s.at?.(Y) ?? s.poly;
      const xs = section.map(p => p[0]), zs = section.map(p => p[1]);
      const gx0 = Math.max(Math.floor(Math.min(...xs)), Math.floor(Math.min(...above.map(c => c.x0)))), gx1 = Math.min(Math.ceil(Math.max(...xs)), Math.ceil(Math.max(...above.map(c => c.x1))));
      const gz0 = Math.max(Math.floor(Math.min(...zs)), Math.floor(Math.min(...above.map(c => c.z0)))), gz1 = Math.min(Math.ceil(Math.max(...zs)), Math.ceil(Math.max(...above.map(c => c.z1))));
      const nx = gx1 - gx0, nz = gz1 - gz0;
      if (nx < 3 || nz < 3) continue;
      // A cell's floor if all of it is: inside the block, under a cut, and nothing cut from under it.
      const grid = new Uint8Array(nx * nz);
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const x = gx0 + i + 0.5, z = gz0 + j + 0.5;
        const pts: P[] = [[x, z], [x - 0.5, z - 0.5], [x + 0.5, z - 0.5], [x + 0.5, z + 0.5], [x - 0.5, z + 0.5]];
        // (Clear above it for her to stand in, under the leaning sides too; nothing gone from under its slab.)
        const ok = within(section, x, z, 0.9) && pts.every(([px, pz]) => above.some(c => inCut3(c, px, Y + 0.3, pz))) && above.some(c => inCut3(c, x, Y + 2.2, z))
          && !pts.some(([px, pz]) => below.some(c => inCut3(c, px, Y - 0.6, pz, -0.4)));
        grid[i * nz + j] = ok ? 1 : 0;
      }
      // The biggest rectangle of floor, then the biggest of what's left: a few, none smaller than three metres.
      for (let k = 0; k < 4; k++) {
        const heights = new Int32Array(nz);
        let best = 0, bi0 = 0, bi1 = 0, bj0 = 0, bj1 = 0;
        for (let i = 0; i < nx; i++) {
          for (let j = 0; j < nz; j++) heights[j] = grid[i * nz + j] ? heights[j] + 1 : 0;
          for (let j0 = 0; j0 < nz; j0++) {
            let h = heights[j0];
            for (let j1 = j0; j1 < nz && h > 0; j1++) {
              h = Math.min(h, heights[j1]);
              const area_ = h * (j1 - j0 + 1);
              if (h >= 3 && j1 - j0 + 1 >= 3 && area_ > best) { best = area_; bi0 = i - h + 1; bi1 = i + 1; bj0 = j0; bj1 = j1 + 1; }
            }
          }
        }
        if (best < 12) break;
        for (let i = bi0; i < bi1; i++) for (let j = bj0; j < bj1; j++) grid[i * nz + j] = 0;
        decks.push({ min: [gx0 + bi0, gz0 + bj0], max: [gx0 + bi1, gz0 + bj1], y: Y });
      }
    }
  }
  return decks.filter(roomy);
}


/** A ring's deck: four strips out from the tower, those clear of its lost side. */
function ringDecks(gap?: number): Deck[] {
  const hw = 9, r0 = RING.strip, r1 = RING.outer - 0.4, out: Deck[] = [];
  for (let q = 0; q < 4; q++) {
    // (Its eight sides as octagon() has them: the flats along +x, +z, -x, -z are 7, 5, 3, 1.)
    if (gap !== undefined && [7, 5, 3, 1][q] === gap) continue;
    const c = [1, 0, -1, 0][q], s = [0, 1, 0, -1][q];
    if (c) out.push({ min: [c > 0 ? r0 : -r1, -hw], max: [c > 0 ? r1 : -r0, hw], y: RING.height });
    else out.push({ min: [-hw, s > 0 ? r0 : -r1], max: [hw, s > 0 ? r1 : -r0], y: RING.height });
  }
  return out;
}

/** Each bay's cell in the kind's space. */
export function bayCell(b: Bays, w: number, d: number, i: number) {
  const cx = i % b.nx, cz = Math.floor(i / b.nx);
  const x0 = -w / 2 + (w * cx) / b.nx, z0 = -d / 2 + (d * cz) / b.nz;
  return { x0, z0, x1: x0 + w / b.nx, z1: z0 + d / b.nz };
}

/**
 * A broken top: which way it fell (the bays on that side lowest), with a little noise, the most whole bay kept to
 * the full BROKEN_FLOORS and some bay down to its floor; no two neighbours more than three storeys apart, and some of
 * the neighbours one storey apart joined by a ramp of rubble. The tallest bays have lost their walls from their
 * top few storeys, leaving the slabs on their columns; and most keep their core standing above it all.
 */
function breakBays(plan: Plan, seed: number): Bays {
  const r = rng(seed);
  const [nx, nz] = plan === 'slab' ? [4, 2] : plan === 'wide' ? [4, 4] : [3, 3];
  const a = r() * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
  const floors: number[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const u = (i + 0.5) / nx - 0.5, v = (j + 0.5) / nz - 0.5;
    const p = u * ca + v * sa;
    floors.push(Math.round(BROKEN_FLOORS * (0.5 - 1.1 * p) + (r() - 0.5) * 2.4));
  }
  floors.forEach((f, i) => { floors[i] = Math.max(0, Math.min(BROKEN_FLOORS, f)); });
  const top = floors.indexOf(Math.max(...floors)), low = floors.indexOf(Math.min(...floors));
  floors[top] = BROKEN_FLOORS;
  if (low !== top) floors[low] = Math.min(floors[low], 1);
  const neighbours = (i: number) => {
    const cx = i % nx, cz = Math.floor(i / nx), out: number[] = [];
    if (cx > 0) out.push(i - 1);
    if (cx < nx - 1) out.push(i + 1);
    if (cz > 0) out.push(i - nx);
    if (cz < nz - 1) out.push(i + nx);
    return out;
  };
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    for (let i = 0; i < floors.length; i++) for (const j of neighbours(i)) {
      if (floors[i] - floors[j] > 3) { floors[j] = floors[i] - 3; changed = true; }
    }
    if (!changed) break;
  }
  const ramps: [number, number][] = [];
  for (let i = 0; i < floors.length; i++) for (const j of neighbours(i)) {
    if (floors[j] - floors[i] === 1 && (r() < 0.55 || !ramps.length)) ramps.push([i, j]);
  }
  const frame = floors.map(f => (f >= 4 ? Math.min(f - 1, 1 + Math.floor(r() * 3)) : 0));
  const core = r() < 0.7 ? { hx: 0.14, hz: 0.14, top: bayTop(BROKEN_FLOORS) + 6 + 14 * r() } : { hx: 0, hz: 0, top: 0 };
  return { nx, nz, floors, ramps, frame, core };
}

/**
 * A chunk the seed takes out of a body, drawn from r, as a cluster of cutters laid over one another so its edges
 * step and break: a corner bitten off, a bite out of the middle of a face, or a hole blown right through; out of a
 * jenga stack, the end of one of its slabs. Several storeys tall, above the foot.
 */
function blast(type: 'corner' | 'slice' | 'bite' | 'tunnel' | 'slab', system: System, w: number, d: number, r: () => number): Cut[] {
  const q = (v: number) => Math.round(v * 2) / 2, F = (n: number) => Math.max(1, Math.min(BODY_FLOORS - 1, n)) * FLOOR;
  if (type === 'slab') {
    // (The slabs pushed across x lose their +z end, the others their +x end; off the far side either way.)
    const i = 1 + Math.floor(r() * 2), h = BODY_HEIGHT / JENGA.slabs, s = jengaSlab(i, w, d), keep = 0.35 + 0.2 * r();
    const y0 = i * h, y1 = (i + 1) * h;
    const main: Cut = i % 2 === 0 ? { x0: -w, x1: w, z0: q(s.z0 + (s.z1 - s.z0) * keep), z1: d, y0, y1 } : { x0: q(s.x0 + (s.x1 - s.x0) * keep), x1: w, z0: -d, z1: d, y0, y1 };
    // (And a bite into the slab under it, where the end came down on it.)
    const under: Cut = i % 2 === 0 ? { x0: q(-w * 0.1), x1: w, z0: q(main.z0 + 0.12 * d), z1: d, y0: y0 - FLOOR, y1: y0 }
      : { x0: q(main.x0 + 0.12 * w), x1: w, z0: q(-d * 0.1), z1: d, y0: y0 - FLOOR, y1: y0 };
    return [main, under];
  }
  const from = 1 + Math.floor(r() * 3), to = Math.min(BODY_FLOORS - 1, from + 6 + Math.floor(r() * 4));
  const side = Math.floor(r() * 4), swap = side % 2 === 1, sign = side < 2 ? 1 : -1;
  // Worked out across x (u) and in from the +z face (v) as shares, in storeys, then turned to the side it's on.
  const boxes: [number, number, number, number, number, number][] = [];
  if (type === 'slice') {
    // A whole end of the tower gone, across its depth, the break stepping back where it went deeper.
    const cv = 0.05 + 0.15 * r();
    boxes.push([-1, 1, cv, 1, from, to]);
    boxes.push([-1, -0.1 + 0.3 * r(), cv - 0.12 - 0.08 * r(), 1, from + 1, to - 1 - Math.floor(r() * 2)]);
    boxes.push([0.05 + 0.3 * r(), 1, cv + 0.1, 1, to, to + 1 + Math.floor(r() * 2)]);
  } else if (type === 'corner') {
    // (Its storeys break back raggedly on their own: see ragged. A notch on deeper along one wall.)
    const cu = -0.35 + 0.3 * r(), cv = -0.35 + 0.3 * r();
    boxes.push([cu, 1, cv, 1, from, to]);
    if (r() < 0.5) boxes.push([cu - 0.15 - 0.1 * r(), 1, cv + 0.2 + 0.1 * r(), 1, from + 1, to - 2]);
    else boxes.push([cu + 0.2 + 0.1 * r(), 1, cv - 0.15 - 0.1 * r(), 1, from + 1, to - 2]);
  } else if (type === 'bite') {
    const m = -0.1 + 0.2 * r(), hw = 0.26 + 0.1 * r(), depth = 0.55 + 0.25 * r();
    boxes.push([m - hw, m + hw, 0.5 - depth, 1, from, to]);
    // A narrower core on in.
    boxes.push([m - hw * 0.5, m + hw * 0.4, 0.5 - depth - 0.15 - 0.1 * r(), 1, from + 2, to - 2]);
  } else {
    const m = -0.1 + 0.2 * r(), hw = 0.13 + 0.07 * r();
    boxes.push([m - hw, m + hw, -1, 1, from, Math.min(to, from + 4)]);
    // Blown wider at the side it was hit from, and through its middle a storey taller.
    boxes.push([m - hw - 0.12, m + hw + 0.1, 0.5 - 0.22, 1, from - 1, Math.min(to, from + 4) + 1]);
    boxes.push([m - hw * 0.6, m + hw * 0.7, -0.2, 0.2, from + 1, Math.min(to, from + 4) + 1]);
  }
  return boxes.map(([u0, u1, v0, v1, f0, f1]) => {
    // (Off the slot's canyon, its two halves cut alike.)
    if (system === 'slot' && type === 'tunnel') { u0 = Math.max(u0, 0.5 * SLOT / w + 0.02); u1 = Math.max(u1, u0 + 0.1); }
    const flip = (a: number, b: number): [number, number] => (sign > 0 ? [a, b] : [-b, -a]);
    [u0, u1] = flip(u0, u1); [v0, v1] = flip(v0, v1);
    const [x0, x1, z0, z1] = swap ? [v0, v1, u0, u1] : [u0, u1, v0, v1];
    return { x0: q(x0 * w), x1: q(x1 * w), z0: q(z0 * d), z1: q(z1 * d), y0: F(f0), y1: F(f1) };
  }).filter(c => c.y1 > c.y0 && c.x1 > c.x0 && c.z1 > c.z0);
}

/** How many blasted bodies the kit has of each body: the chunks the seed takes out are drawn from these. Each is
 * a kind of its own (its meshes and its shelter, some 3 MB), so few. */
export const BLASTS = 1;

/** Every section the city is built from. Deterministic: the same list every time. */
export function ruinKinds(): KindSpec[] {
  const kinds: KindSpec[] = [];
  let id = 100;
  const add = (k: Omit<KindSpec, 'id' | 'seed'> & { seed?: number }) => { kinds.push({ seed: id * 7919 + 17, ...k, id: id++ }); };
  for (const style of ['brutalist', 'scifi'] as Style[]) for (const plan of PLANS[style]) SYSTEMS[plan].forEach((system, family) => {
    const [w, d] = NOMINAL[plan];
    const base = { style, plan, system, family };
    add({ ...base, role: 'body', size: [w, BODY_HEIGHT, d], decks: bodyDecks(system, plan, w, d) });
    if (JUTTING.has(system)) add({ ...base, role: 'body', flush: true, size: [w, BODY_HEIGHT, d], decks: bodyDecks(system, plan, w, d) });
    // Blasted bodies: chunks out of each, different kinds of chunk.
    const r = rng(id * 31 + 7);
    // (A corner bitten off always: it breaks the tower's outline. And one of the others.)
    const types = system === 'jenga' ? ['slab', 'corner'] as const : ['corner', (['slice', 'bite', 'tunnel'] as const)[Math.floor(r() * 3)]] as const;
    // (Both chunks out of one body, so a blasted body is badly blasted: a kind of its own costs memory.)
    // (The second, the chunks the first hasn't: an end gone, a bite, a hole through.)
    const rest = (['slice', 'bite', 'tunnel'] as const).filter(t => t !== types[1]);
    for (let i = 0; i < BLASTS; i++) {
      // (Each chunk where the body, a tower over it, still stands: see bearable.)
      const body: Mass3[] = [{ x0: -w / 2, x1: w / 2, z0: -d / 2, z1: d / 2, y0: 0, y1: BODY_HEIGHT }];
      const chunks = bearable(body, (i === 0 || system === 'jenga' ? types : rest).map(type => blast(type, system, w, d, r)), cs => {
        const all = cs.map(c => takenOf({ min: [c.x0, c.y0, c.z0], max: [c.x1, c.y1, c.z1] }));
        return { y0: Math.min(...all.map(a => a.y0)), y1: Math.max(...all.map(a => a.y1)), inside: (x, y, z) => all.some(a => a.inside(x, y, z)),
          box: { x0: Math.min(...cs.map(c => c.x0)), z0: Math.min(...cs.map(c => c.z0)), x1: Math.max(...cs.map(c => c.x1)), z1: Math.max(...cs.map(c => c.z1)) } };
      }, (cs, dx, dz) => cs.map(c => ({ ...c, x0: c.x0 + dx, x1: c.x1 + dx, z0: c.z0 + dz, z1: c.z1 + dz })), Infinity);
      const cuts = chunks.flat().flatMap(c => shatter(c, w, d, r));
      add({ ...base, role: 'breach', size: [w, BODY_HEIGHT, d], decks: cutDecks(system, plan, w, d, cuts), cuts });
    }
    add({ ...base, role: 'lobby', size: [w, LOBBY, d], decks: [] });
    // (One battered section for the plan, whichever family's tower it's in.)
    // (And the drum's own, round: see bodyOutline.)
    if (family === 0 || system === 'ringed') add({ ...base, role: 'taper', size: [w, BODY_HEIGHT, d], decks: [] });
    const cap = () => ({ ...base, role: 'cap' as const, size: [w, CAP.height, d] as Vec3, roof: CAP.roof, decks: roofDeck(plan, w, d, CAP.roof), props: roofPlant(w, d, CAP.roof, id, { poly: outline(plan, w, d) }) });
    // (Flush first: the one taken where nothing says otherwise.)
    add(cap());
    if (plan !== 'chamfer') add({ ...cap(), hat: true });
    for (const crown of CROWNS[system]) {
      // (A head's broad flat roof has its equipment too.)
      const [hw, hd] = headSize(plan, w, d);
      add({ ...base, role: 'crown', crown, size: [w, CROWN[crown].height, d], roof: CROWN[crown].roof, decks: crownDecks(crown, plan, w, d), ...(crown === 'head' ? { props: roofPlant(hw, hd, CROWN.head.roof, id) } : {}) });
    }
    const seed = id * 104729 + 5;
    const bays = breakBays(plan, seed), poly = outline(plan, w, d);
    const { hx, hz } = bays.core, chimney = { x0: -w * hx - 0.4, z0: -d * hz - 0.4, x1: w * hx + 0.4, z1: d * hz + 0.4 };
    const decks = holed(bays.floors.flatMap((f, i) => deckOf(fitRect(clipRect(poly, bayCell(bays, w, d, i)), 0.3), bayTop(f))), hx ? [chimney] : []).filter(roomy);
    add({ ...base, role: 'broken', size: [w, bayTop(BROKEN_FLOORS), d], roof: bayTop(BROKEN_FLOORS), decks, bays, seed });
  });
  const inner = BRIDGE.width / 2 - 0.1;
  for (const [style, system] of [['brutalist', 'monolith'], ['scifi', 'ringed']] as [Style, System][]) {
    add({ style, plan: 'rect', system, family: 0, role: 'bridge', size: [BRIDGE.length, BRIDGE.height, BRIDGE.width], decks: [{ min: [-BRIDGE.length / 2, -inner], max: [BRIDGE.length / 2, inner], y: BRIDGE.deck }] });
  }
  // Buttresses and corbels: the fins the blocks are braced with, on a roof or under an overhang.
  for (const style of ['brutalist', 'scifi'] as Style[]) for (const role of ['buttress', 'corbel'] as Role[]) {
    // (A fin, and an apron: the same, wide, a sloped slab leant against the wall.)
    for (const thick of [BUTTRESS.thick, BUTTRESS.wide]) add({ style, plan: 'rect', system: style === 'brutalist' ? 'monolith' : 'obelisk', family: 0, role, size: [thick, BUTTRESS.tall, BUTTRESS.out], decks: [] });
  }
  // Megaspans: whole, and broken off (each end of a broken one is one of these, turned to face the other).
  for (const style of ['brutalist', 'scifi'] as Style[]) {
    const base = { style, plan: 'rect' as Plan, system: (style === 'brutalist' ? 'monolith' : 'obelisk') as System, family: 0, role: 'span' as Role, size: [SPAN.length, SPAN.height, SPAN.width] as Vec3 };
    const deck: Deck = { min: [-SPAN.length / 2, -SPAN.width / 2 + 0.1], max: [SPAN.length / 2, SPAN.width / 2 - 0.1], y: SPAN.deck };
    add({ ...base, decks: [deck] });
    const cuts = spanBreak(rng(id * 13 + 5));
    add({ ...base, decks: decksLeft([deck], spanSolids(), SPAN.height, cuts).filter(roomy), cuts });
  }
  for (const gap of [undefined, 3]) add({ style: 'scifi', plan: 'chamfer', system: 'ringed', family: 1, role: 'ring', size: [RING.outer * 2, RING.height, RING.outer * 2], decks: ringDecks(gap), gap });
  return kinds;
}

// ----------------------------------------------------------------------------------------------------------------
// The generator: a seed and some boxes placed together in, a ruined building out.

export interface RuinSection {
  /** Index into the plan's kinds. */
  kind: number;
  /** The middle of its foot. */
  pos: Vec3;
  /** Of the kind's own size, per axis of the kind's own space. */
  scale: Vec3;
  /** Quarter turns about y (+x towards -z). Circular streets add a
   * fractional turn after cutting and fitting the local decks. */
  turn: number;
  building: number;
  /** The blocks whose tops are this section's floors. */
  roofs?: Block[];
  /** The section stood directly on this one, in the same column. */
  above?: number;
  /** Part of a tower's own column (not a bridge or a ring): copied into the distant skyline. */
  column: boolean;
}

export interface RuinBuilding { style: Style; x: number; z: number; base: number; top: number }

export interface RuinPlan {
  kinds: KindSpec[];
  sections: RuinSection[];
  buildings: RuinBuilding[];
  roofSites?: RoofSite[];
  /** Unplaced facade stacks beyond the playable map. */
  horizon?: RuinSection[][];
}
/** A roof's equipment in the world: where the roof is, and each piece's foot and heading. */
export interface RoofSite { section?: number; centre: Vec3; props: { kind: PropKind; foot: Vec3; yaw: number; group?: number }[] }

/** A block of a building's massing: its two corners; and, if it's to be one, its style (else the seed's choice). */
export interface RuinBox { min: Vec3; max: Vec3; style?: Style }
/** A cutter drawn by hand: any simple polygon in plan (world x and z), taken out between two heights just as drawn. */
export interface RuinPrism {
  poly: [number, number][];
  y0: number;
  y1: number;
  /** An impact uses the polygon's bounds as an ellipsoid cage. */
  impact?: { seed: number; noise: number };
  /** Horizontal translation of the upper ring relative to the lower. */
  offset?: [number, number];
}
/** What's taken out of a building: a box (broken raggedly inside it, see shatter), or a polygon (exactly). */
export type RuinCutter = RuinBox | RuinPrism;
const isPrism = (c: RuinCutter): c is RuinPrism => 'poly' in c;
/** A block of building, for the statics of what's cut from it (see standing). */
type Mass3 = Rect & { y0: number; y1: number };
/** A cutter as the statics sees it: whether a point's inside, its height, its box. */
interface Taken { inside: (x: number, y: number, z: number) => boolean; y0: number; y1: number; box: Rect }
function inPoly(poly: readonly (readonly [number, number])[], x: number, z: number) {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) r = !r;
  }
  return r;
}
/** Cycle through the spheres evaluated in Blender, including for signed map seeds. */
export function impactIndex(seed: number) {
  const count = impactSamples.length;
  return (Math.trunc(seed) % count + count) % count;
}

/** A faceted sphere with its support distances sampled from the add-on's
 * noise modifier. Keep the bounding planes fixed as the noise changes.
 * The top and bottom are the same horizontal blades as for a prism. */
export function impactSides(c: RuinPrism): Plane[] {
  if (!c.impact) return [];
  const { min, max } = cutterBox({ ...c, offset: undefined });
  const [x, y, z] = min.map((v, i) => (v + max[i]) / 2);
  const [rx, ry, rz] = max.map((v, i) => Math.max(0.001, (v - min[i]) / 2));
  const [dx, dz] = c.offset ?? [0, 0];
  const { seed, noise } = c.impact;
  return impactSamples[impactIndex(seed)].map(([u, v, w, displacement]) => {
    const nx = u / rx, nz = w / rz, lean = (nx * dx + nz * dz) / (2 * ry);
    const ny = v / ry - lean, l = Math.hypot(nx, ny, nz);
    // The bottom plane represents the last surviving floor. Keep a
    // shoulder around it even for the deepest negative noise sample,
    // so debris has a real surface to fall onto in a round breach.
    const radius = v < 0 ? 1.158 + noise * Math.max(-0.105, Math.min(0.15, displacement))
      : Math.abs(u) === 1 || Math.abs(w) === 1 ? 1
      : 1 + noise * Math.max(-0.18, Math.min(0.2, displacement));
    const d = radius + nx * x + nz * z + v * y / ry - lean * min[1];
    return { n: [nx / l, ny / l, nz / l], d: d / l };
  });
}

const takenOf = (c: RuinCutter): Taken => {
  const b = cutterBox(c), box = { x0: b.min[0], z0: b.min[2], x1: b.max[0], z1: b.max[2] };
  if (isPrism(c) && c.impact) {
    const sides = impactSides(c);
    return { y0: b.min[1], y1: b.max[1], box, inside: (x, y, z) =>
      y >= b.min[1] && y <= b.max[1] && sides.every(({ n, d }) => x * n[0] + y * n[1] + z * n[2] <= d) };
  }
  return isPrism(c)
    ? { y0: b.min[1], y1: b.max[1], box, inside: (x, y, z) => {
        const t = (y - b.min[1]) / (b.max[1] - b.min[1]);
        return t >= 0 && t <= 1 && inPoly(c.poly, x - t * (c.offset?.[0] ?? 0), z - t * (c.offset?.[1] ?? 0));
      } }
    : { y0: b.min[1], y1: b.max[1], box, inside: (x, y, z) => y >= b.min[1] && y <= b.max[1] && x >= box.x0 && x <= box.x1 && z >= box.z0 && z <= box.z1 };
};
/** Where a storey's floor is sampled, a cell this wide. */
const STATICS_CELL = 1.5;

/**
 * Whether a building still stands with these chunks out of it. Wherever one's taken out of a block and building
 * still stands over it (above the chunk's top: a top bitten off carries nothing), each storey keeps at least half
 * its floor, and the middle of what's left is inside the middle third of the floor, its kern: the weight from
 * above comes down through the middle of the plan, and lands on what's left. (`above`: how high the building over
 * each block goes, if not just the blocks given: a kit's body has a tower over it.)
 */
export function standing(masses: Mass3[], taken: Taken[], above?: number) {
  for (const m of masses) {
    const hits = taken.filter(t => t.y1 > m.y0 && t.y0 < m.y1 && overlaps(m, t.box));
    if (!hits.length) continue;
    const top = above ?? Math.max(...masses.filter(o => o.y1 > m.y0 && overlaps(o, m)).map(o => o.y1));
    const w = m.x1 - m.x0, d = m.z1 - m.z0, nx = Math.max(2, Math.round(w / STATICS_CELL)), nz = Math.max(2, Math.round(d / STATICS_CELL));
    const y0 = Math.max(m.y0, Math.min(...hits.map(t => t.y0))), y1 = Math.min(m.y1, Math.max(...hits.map(t => t.y1)));
    // A thin bearing plate or the end of a taper can be shorter than
    // a storey. Still test its midpoint before accepting the cut.
    for (let y = y0 + Math.min(FLOOR, y1 - y0) / 2; y < y1; y += FLOOR) {
      const here = hits.filter(t => y >= t.y0 && y <= t.y1);
      // (Nothing over this storey but what's cut: carried by nothing, it carries nothing.)
      if (!here.length || top <= Math.max(...here.map(t => t.y1)) + FLOOR / 2) continue;
      let kept = 0, sx = 0, sz = 0;
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const x = m.x0 + ((i + 0.5) * w) / nx, z = m.z0 + ((j + 0.5) * d) / nz;
        if (here.some(t => t.inside(x, y, z))) continue;
        kept++; sx += x; sz += z;
      }
      if (kept < (nx * nz) / 2) return false;
      if (Math.abs(sx / kept - (m.x0 + m.x1) / 2) > w / 6 || Math.abs(sz / kept - (m.z0 + m.z1) / 2) > d / 6) return false;
    }
  }
  return true;
}

/**
 * The chunks, each in turn, kept where the building still stands with it and those before it out (see standing);
 * where it wouldn't, moved out from the building's middle, a couple of metres at a time, its shape kept, till it
 * would; one that wouldn't anywhere it still bites, left out.
 */
export function bearable<C>(masses: Mass3[], cutters: C[], taken: (c: C) => Taken, move: (c: C, dx: number, dz: number) => C, above?: number): C[] {
  const kept: C[] = [];
  const lo = { x: Math.min(...masses.map(m => m.x0)), z: Math.min(...masses.map(m => m.z0)) }, hi = { x: Math.max(...masses.map(m => m.x1)), z: Math.max(...masses.map(m => m.z1)) };
  const mx = (lo.x + hi.x) / 2, mz = (lo.z + hi.z) / 2;
  for (const c of cutters) {
    const t = taken(c), cx = (t.box.x0 + t.box.x1) / 2 - mx, cz = (t.box.z0 + t.box.z1) / 2 - mz, l = Math.hypot(cx, cz) || 1;
    const ux = l > 1e-3 ? cx / l : 1, uz = l > 1e-3 ? cz / l : 0;
    for (let s = 0; s < 200; s += 2) {
      const moved = s ? move(c, ux * s, uz * s) : c, mt = taken(moved);
      // (Gone clear of the building: nothing left of it to take.)
      if (!masses.some(m => overlaps(m, mt.box) && mt.y1 > m.y0 && mt.y0 < m.y1)) break;
      if (standing(masses, [...kept.map(taken), mt], above)) { kept.push(moved); break; }
    }
  }
  return kept;
}
const moveCutter = (c: RuinCutter, dx: number, dz: number): RuinCutter => (isPrism(c)
  ? { ...c, poly: c.poly.map(([x, z]) => [x + dx, z + dz] as [number, number]) }
  : { min: [c.min[0] + dx, c.min[1], c.min[2] + dz], max: [c.max[0] + dx, c.max[1], c.max[2] + dz] });

/** The box round a cutter. */
export function cutterBox(c: RuinCutter): RuinBox {
  if (!isPrism(c)) return c;
  const [dx, dz] = c.offset ?? [0, 0];
  const xs = c.poly.map(p => p[0]), zs = c.poly.map(p => p[1]);
  return {
    min: [Math.min(...xs) + Math.min(0, dx), Math.min(c.y0, c.y1), Math.min(...zs) + Math.min(0, dz)],
    max: [Math.max(...xs) + Math.max(0, dx), Math.max(c.y0, c.y1), Math.max(...zs) + Math.max(0, dz)],
  };
}

/**
 * A simple polygon as convex pieces: its ears cut off one at a time, then pieces joined back wherever two make a
 * convex one. (One that crosses itself: the convex polygon round it.)
 */
export function convexParts(input: readonly [number, number][]): [number, number][][] {
  let p = input.filter((q, i) => { const n = input[(i + 1) % input.length]; return Math.hypot(q[0] - n[0], q[1] - n[1]) > 1e-6; });
  if (p.length < 3) return [];
  const cross = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) < 0) p = [...p].reverse();
  const convex = (q: number[][]) => q.every((a, i) => cross(a, q[(i + 1) % q.length], q[(i + 2) % q.length]) >= -1e-9);
  if (convex(p)) return [p];
  const left = p.map((_, i) => i), parts: number[][] = [];
  const holds = (a: number[], b: number[], c: number[], q: number[]) => cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0;
  for (let guard = 0; left.length > 3 && guard < 2000; guard++) {
    const n = left.length, ear = left.findIndex((ib, i) => {
      const ia = left[(i + n - 1) % n], ic = left[(i + 1) % n];
      return cross(p[ia], p[ib], p[ic]) > 1e-9 && !left.some(j => j !== ia && j !== ib && j !== ic && holds(p[ia], p[ib], p[ic], p[j]));
    });
    if (ear < 0) break;
    parts.push([left[(ear + n - 1) % n], left[ear], left[(ear + 1) % n]]);
    left.splice(ear, 1);
  }
  if (left.length !== 3) {
    // (It crosses itself: the hull, by the monotone chain.)
    const s = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (pts: [number, number][]) => {
      const h: [number, number][] = [];
      for (const q of pts) { while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); }
      return h.slice(0, -1);
    };
    return [[...half(s), ...half([...s].reverse())]];
  }
  parts.push(left);
  for (let joined = true; joined;) {
    joined = false;
    outer: for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
      const A = parts[i], B = parts[j];
      for (let a = 0; a < A.length; a++) {
        const u = A[a], v = A[(a + 1) % A.length], b = B.findIndex((w, k) => w === v && B[(k + 1) % B.length] === u);
        if (b < 0) continue;
        // (Round A from v back to u, then round B from u's far side to just short of v.)
        const loop = [...Array.from({ length: A.length }, (_, k) => A[(a + 1 + k) % A.length]), ...Array.from({ length: B.length - 2 }, (_, k) => B[(b + 2 + k) % B.length])];
        if (!convex(loop.map(k => p[k]))) continue;
        parts[i] = loop;
        parts.splice(j, 1);
        joined = true;
        break outer;
      }
    }
  }
  return parts.map(loop => loop.map(k => p[k]));
}

const overlaps = (a: Rect, b: Rect, pad = 0) => a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.z0 < b.z1 + pad && a.z1 > b.z0 - pad;
const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.z1 - r.z0);
const meet = (a: Rect, b: Rect): Rect => ({ x0: Math.max(a.x0, b.x0), z0: Math.max(a.z0, b.z0), x1: Math.min(a.x1, b.x1), z1: Math.min(a.z1, b.z1) });

/** A rectangle less the holes in it, as a few rectangles (cut along the holes' edges, then merged greedily). */
export function subtractRects(r: Rect, holes: Rect[]): Rect[] {
  const hs = holes.filter(h => overlaps(r, h));
  if (!hs.length) return [r];
  const xs = [...new Set([r.x0, r.x1, ...hs.flatMap(h => [h.x0, h.x1]).filter(x => x > r.x0 && x < r.x1)])].sort((a, b) => a - b);
  const zs = [...new Set([r.z0, r.z1, ...hs.flatMap(h => [h.z0, h.z1]).filter(z => z > r.z0 && z < r.z1)])].sort((a, b) => a - b);
  const nx = xs.length - 1, nz = zs.length - 1;
  const free = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const cx = (xs[i] + xs[i + 1]) / 2, cz = (zs[j] + zs[j + 1]) / 2;
    free[i + j * nx] = hs.some(h => cx > h.x0 && cx < h.x1 && cz > h.z0 && cz < h.z1) ? 0 : 1;
  }
  const out: Rect[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    if (!free[i + j * nx]) continue;
    let i1 = i;
    while (i1 + 1 < nx && free[i1 + 1 + j * nx]) i1++;
    let j1 = j;
    for (;;) {
      if (j1 + 1 >= nz) break;
      let row = true;
      for (let k = i; k <= i1; k++) if (!free[k + (j1 + 1) * nx]) { row = false; break; }
      if (!row) break;
      j1++;
    }
    for (let jj = j; jj <= j1; jj++) for (let k = i; k <= i1; k++) free[k + jj * nx] = 0;
    out.push({ x0: xs[i], z0: zs[j], x1: xs[i1 + 1], z1: zs[j1 + 1] });
  }
  return out;
}

/** The quarter turn that lines a plan's model up with a footprint, and the footprint in the model's own axes. */
function fit(plan: Plan, w: number, d: number, flip: boolean) {
  const [nw, nd] = NOMINAL[plan];
  // (Turned when the long sides don't match the model's; a half turn more half the time.)
  const across = nw !== nd && (w >= d) !== (nw >= nd);
  const turn = (across ? 1 : 0) + (flip ? 2 : 0);
  const kw = across ? d : w, kd = across ? w : d;
  return { turn, kw, kd, sx: kw / nw, sz: kd / nd };
}

/** A kind-space rectangle placed by a quarter turn and scale, as a world rectangle about (x, z). */
function placeRect(min: [number, number], max: [number, number], sx: number, sz: number, turn: number, x: number, z: number): Rect {
  const c = Math.round(Math.cos(turn * Math.PI / 2)), s = Math.round(Math.sin(turn * Math.PI / 2));
  const xs: number[] = [], zs: number[] = [];
  for (const [u, v] of [[min[0], min[1]], [max[0], max[1]], [min[0], max[1]], [max[0], min[1]]]) {
    const a = u * sx, b = v * sz;
    // (THREE's turn about y: x' = x cos + z sin, z' = -x sin + z cos.)
    xs.push(x + a * c + b * s);
    zs.push(z - a * s + b * c);
  }
  return { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs) };
}

/** Check a random side bite against each concrete pier it crosses. A
 * single enclosing box can appear to be mostly intact with an entire
 * pylon missing. Sample the sloped parts at their actual storey heights. */
function supportedBite(cut: RuinPrism, blocks: KitBlock[], section: RuinSection, roof: number) {
  if (cut.y1 >= roof) return [cut];
  const { pos: [x, y, z], scale: [sx, sy, sz], turn } = section;
  const piers: Mass3[] = [];
  for (const b of blocks) {
    if (b.face === 'plant' || b.face === 'spine' || b.face === 'bridge') continue;
    const bottom = Math.max(cut.y0, y + b.y0 * sy), top = Math.min(cut.y1, y + b.y1 * sy);
    if (bottom >= top) continue;
    const support = supportOf(b);
    const core = support.at ? undefined : fitRect(support.poly, 0);
    for (let low = bottom; low < top; low += FLOOR) {
      const high = Math.min(low + FLOOR, top), level = (low + high) / 2;
      const r = support.at ? fitRect(support.at((level - y) / sy), 0) : core;
      if (!r) continue;
      const rect = placeRect([r.x0, r.z0], [r.x1, r.z1], sx, sz, turn, x, z);
      piers.push({ ...rect, y0: low, y1: high });
    }
  }
  if (!piers.length) return [];
  return bearable(piers, [cut], takenOf, moveCutter, roof);
}

export interface RuinCityOptions {
  /** A full game world instances a seed-specific palette of similar proportions.
   * Small plans and the editor use individual seeds and exact dimensions. */
  paletteSeed?: number;
  /** The cloud lies over everything below this: no section starts lower. */
  cloud: number;
  /** Where the blocks of a tower standing up out of the cloud start: below where she's lost. */
  floor: number;
}

export interface RuinBuildOptions {
  /** Let a tall box with nothing on it step in as it rises, or take one of the other forms (default true). */
  setbacks?: boolean;
  /** Choose its form rather than leave it to the seed (see FORMS). */
  form?: Form;
  /** Probability of the procedural block design for a free-form city. */
  kit?: number;
  /** How many bridges at most between each pair of towers close enough (default: 0-3, by chance). */
  bridges?: number;
  /** The chance of a megaspan between each pair of towers close enough, and of one being broken off. */
  spans?: number;
  broken?: number;
  /** The chance of a broken top being sheared off on the diagonal, two bodies tall, in place of the jagged bays
   * (default 0.65). */
  sheared?: number;
  /** The chance of a column's walls being battered: flared out at its foot where it stands on a roof broad enough,
   * necked in under its top (default 0.4). */
  batter?: number;
  /** Choose rather than leave to the seed: the towers' style, their family (see SYSTEMS), their top. */
  style?: Style;
  plan?: Plan;
  family?: number;
  top?: Crown | 'broken';
  /** A sky lobby in each tall enough column, or none; the chance of each body being blasted open. */
  lobby?: boolean;
  breaches?: number;
  /**
   * The same volume cuts across every block it reaches. Authored prisms keep
   * both heights and the offset of their top ring. Boxes shatter into facets.
   */
  cuts?: readonly RuinCutter[];
  /** Keep the older modular families inside their authored boxes, too.
   * Procedural designs always follow the block envelope. */
  asDrawn?: boolean;
  /** The chance of a top being a broken one (default: by the block's height, more where it's fused to another). */
  ruined?: number;
}

/** A box of the input, as the generator reads it. */
interface Mass {
  rect: Rect; y0: number; y1: number;
  /** Where its floors' blocks reach down to. */
  floor: number;
  /** The mass it stands on, and those that stand on it. */
  on?: Mass; carries: Mass[];
  style: Style;
  /** The style its box asks for, if any. */
  want?: Style;
  /** Which of its plan's families (see SYSTEMS) it's dressed in. */
  family: number;
  building: number;
}

interface Tier extends Rect {
  building: number; y0: number; y1: number; mass: Mass;
  /** Extra reach for a bridge to meet a recessed wall. */
  recess?: number;
  /** Where its walls are plumb, at its rectangle: above a flared foot, below a necked shoulder. */
  plumb0?: number; plumb1?: number;
  /** A flared foot's rectangle, on the roof it stands on. */
  foot?: Rect;
}
/** A floor of a section, placed: where it is, the section and tier it's part of, where its block reaches down to. */
type Placed = { rect: Rect; y: number; section: number; tier: Tier; floor: number };

// Immutable stock sections can be shared. Rebuilding a map only adds
// its own designs to a private array.
let stockKinds: KindSpec[] | undefined;
const other = (s: Style): Style => (s === 'brutalist' ? 'scifi' : 'brutalist');

/**
 * Build the city one group of boxes at a time. Each box supplies one
 * envelope. A box that carries another gets a broad walkable roof and the
 * upper box inherits its style unless the map specifies one. Neighbouring
 * towers can share bridges. Cuts are applied after the design is fixed.
 *
 * The launch tower and explicit family studies still use stock sections.
 */
export class RuinCity {
  readonly kinds = [...(stockKinds ??= ruinKinds())];
  /** Designs and cut sections are appended after the stock kinds. */
  private readonly stock = this.kinds.length;
  private readonly designs = new Map<string, number>();
  readonly sections: RuinSection[] = [];
  readonly buildings: RuinBuilding[] = [];
  readonly blocks: Block[] = [];
  constructor(readonly options: RuinCityOptions) {}

  get plan(): RuinPlan {
    const parts: { building: number; part: RoofPart }[] = [];
    const roofSites = this.roofSites(parts);
    const plan = { kinds: this.kinds.slice(), sections: this.sections.slice(), buildings: this.buildings, roofSites };
    addRoofConcrete(plan, parts);
    return plan;
  }

  /** Fit the equipment after scaling the building. Physical dimensions,
   * collisions and spacing stay the same across all instances of a kind. */
  private roofSites(parts: { building: number; part: RoofPart }[]): RoofSite[] {
    const out: RoofSite[] = [];
    const clear = roofClearance(this.sections, this.kinds);
    const feeds = new Map<KindSpec, ReturnType<typeof roofFeeds>>();
    const install = (section: number, site: ReturnType<typeof serviceRoof>) => {
      const s = this.sections[section];
      if (site.props.length) out.push({ section, centre: site.centre, props: site.props });
      for (const part of site.concrete) parts.push({ building: s.building, part });
    };
    for (const [section, s] of this.sections.entries()) {
      const k = this.kinds[s.kind];
      if (k.role !== 'block' && !k.props?.length) continue;
      const a = s.turn * Math.PI / 2, c = Math.cos(a), t = Math.sin(a);
      const [sx, sy, sz] = s.scale;
      const at = (x: number, y: number, z: number): Vec3 =>
        [s.pos[0] + x * sx * c + z * sz * t, s.pos[1] + y * sy, s.pos[2] - x * sx * t + z * sz * c];
      if (k.props?.length) {
        const site = { centre: at(0, k.props[0].y, 0), props: k.props.map(p =>
          ({ kind: p.kind, foot: at(p.x, p.y, p.z), yaw: p.yaw + a, group: p.group })) };
        keepInstallations(site, clear(s, site.centre));
        if (site.props.length) out.push({ section, ...site });
        continue;
      }

      const whole = k.uncut === undefined ? k : this.kinds[k.uncut];
      const top = this.buildings[s.building].top;
      const seed = k.seed ^ Math.imul(Math.round(s.pos[0]), 73856093) ^ Math.round(s.pos[2]);
      // Use the intact pad as the reference, so a new cut only removes
      // pieces it actually reaches. Each foot must still fit on solid roof.
      for (const dk of whole.decks) {
        if (dk.y !== whole.roof || Math.abs(s.pos[1] + dk.y * sy - top) > 0.01) continue;
        const [l, b] = dk.min, [r, f] = dk.max;
        const centre = at((l + r) / 2, dk.y, (b + f) / 2);
        const drum = whole.blocks?.some(part => part.round && part.y1 === dk.y &&
          part.x >= l && part.x <= r && part.z >= b && part.z <= f);
        if (!feeds.has(whole)) feeds.set(whole, roofFeeds(whole));
        const ports = feeds.get(whole)!.filter(({ point: [x, y, z] }) =>
          y <= dk.y && x >= l - (r - l) * 0.35 && x <= r + (r - l) * 0.35 &&
          z >= b - (f - b) * 0.35 && z <= f + (f - b) * 0.35);
        const site = serviceRoof(centre, (r - l) * sx, (f - b) * sz, a, seed, false, undefined, {
          round: drum, clear: clear(s, centre),
          feeds: ports.map(({ point, normal: [u, v], machine }) =>
            ({ point: at(...point), normal: [c * u + t * v, c * v - t * u], machine })),
        });
        if (k.cuts) keepInstallations(site, p => {
          const x = p.foot[0] - s.pos[0], z = p.foot[2] - s.pos[2];
          const u = (c * x - t * z) / sx, v = (t * x + c * z) / sz;
          const { halfWidth, halfDepth } = fittingBounds(p, a);
          const dx = halfWidth / sx, dz = halfDepth / sz;
          // A single foot can straddle two adjoining deck rectangles.
          // Test the solid against the actual cut, including its rake.
          return !k.cuts!.some(cut => {
            if (cut.y1 < dk.y) return false;
            if (!cut.planes) return overlaps(cut, { x0: u - dx, x1: u + dx, z0: v - dz, z1: v + dz });
            return !cut.planes.some(({ n, d }) =>
              n[0] * u + n[1] * dk.y + n[2] * v - Math.abs(n[0]) * dx - Math.abs(n[2]) * dz > d);
          });
        });
        install(section, site);
      }

      // One smaller group on the largest exposed setback. Use the floor
      // left after subtracting the next tier, skipping floors inside cuts.
      let area = 160, ledge: Block | undefined;
      for (const b of s.roofs ?? []) {
        const y = b.max[1];
        if (y >= top - 0.01 || y < 0 || !whole.decks.some(dk => Math.abs(s.pos[1] + dk.y * sy - y) < 0.01)) continue;
        const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2];
        if (Math.min(w, d) < 7 || w * d <= area) continue;
        ledge = b;
        area = w * d;
      }
      if (ledge) {
        const { min, max } = ledge;
        const centre: Vec3 = [(min[0] + max[0]) / 2, max[1], (min[2] + max[2]) / 2];
        const w = max[0] - min[0], d = max[2] - min[2];
        const angle = a - Math.round(s.turn) * Math.PI / 2;
        const u = Math.abs(Math.cos(angle)), v = Math.abs(Math.sin(angle));
        const fit = Math.min(w / (u * w + v * d), d / (v * w + u * d));
        const site = serviceRoof(centre, w * fit, d * fit, angle, seed ^ 113, true, s.pos, { clear: clear(s, centre) });
        install(section, site);
      }
    }
    return out;
  }

  /** A section of the kit: of this style, plan and role, in this family where the plan has more than one. */
  private find(style: Style, plan: Plan, role: Role, family = 0, pick = 0) {
    const all = this.all(style, plan, role, family);
    if (!all.length) throw new Error(`No ${style} ${plan} ${role} section`);
    return all[Math.floor(pick * all.length) % all.length];
  }

  /** The kinds made for cuts, by what they are (a body and its chunks). */
  private cutKinds = new Map<string, number>();
  /** One coherent design per box. Keep the placement transform separate so a
   * cutter can be transformed into any instance without altering its design. */
  private towerKind(seed: number, style: Style, w: number, d: number, h: number, podium: boolean, neighbours: Set<number>) {
    const palette = this.options.paletteSeed;
    let arrangement: number | undefined;
    if (palette !== undefined) {
      const ratio = w / d;
      h = podium ? 40 : h / d < 4.5 ? 112 : 256;
      d = 36;
      w = ratio > 1.8 ? 88 : 42;
      // Eight variants of each silhouette. Give adjacent shafts in a
      // single lot different load-bearing forms, even on matching boxes.
      let slot = seed % (podium ? 8 : 48);
      if (!podium) {
        while (neighbours.size < 6 && neighbours.has(slot % 6)) slot = (slot + 1) % 48;
        arrangement = slot % 6;
        neighbours.add(arrangement);
      }
      seed = (Math.imul(palette, 7919) + slot * 104729) >>> 0;
    }
    const key = [seed, style, w, d, h, podium].join('/');
    const found = this.designs.get(key);
    if (found !== undefined) return found;
    const blocks = designKit(seed, w, d, h, style, podium, arrangement);
    const decks = blocks.flatMap(b => {
      if (b.face === 'plant' || b.face === 'stilts') return [];
      const on = blocks.filter(o => o !== b && o.y0 <= b.y1 + 0.01 && o.y1 > b.y1 + 0.01)
        .map(o => ({ x0: o.x - o.w / 2, z0: o.z - o.d / 2, x1: o.x + o.w / 2, z1: o.z + o.d / 2 }));
      return holed(deckOf(fitRect(footprint(b.pad ?? b, b.corner)), b.y1), on).filter(roomy);
    });
    const i = this.kinds.length;
    this.kinds.push({ id: 100 + i, seed, style, family: 0, role: 'block', system: 'monolith', plan: 'rect',
      size: [w, h, d], roof: h, blocks, decks });
    this.designs.set(key, i);
    return i;
  }

  /** The body `kind` with these chunks out of it (and any it already had): a kind of the kit, made if it's new. */
  private cutKind(kind: number, cuts: Cut[], roof = false, foot = false) {
    const k = this.kinds[kind], roofed = roof || !!k.roofed;
    // (A flush one's cut from the flush body.)
    // (A block's cut from the block it was.)
    const body = k.role === 'body' ? kind : k.role === 'block' ? k.uncut ?? kind : (k.flush ? this.all(k.style, k.plan, 'body', k.family).find(i => this.kinds[i].flush) : undefined) ?? this.find(k.style, k.plan, 'body', k.family);
    const all = [...(k.cuts ?? []), ...cuts];
    const key = `${body}:${roofed ? 'roofed' : ''}${foot ? 'foot' : ''}:${all.map(c => [c.x0, c.x1, c.y0, c.y1, c.z0, c.z1, ...(c.poly ?? []).flat(), ...(c.planes ?? []).flatMap(p => [...p.n, p.d, p.internal ? 1 : 0])].join(',')).join(';')}`;
    let i = this.cutKinds.get(key);
    if (i === undefined) {
      const b = this.kinds[body], [w, , d] = b.size;
      i = this.kinds.length;
      const id = Math.max(...this.kinds.map(q => q.id)) + 1;
      if (b.role === 'block') {
        const solids = b.blocks!.filter(o => o.face !== 'plant').map(supportOf);
        const roofHit = all.some(c => c.y1 >= b.size[1]);
        this.kinds.push({ ...b, id, cuts: all, uncut: body, roofed: roofHit,
          decks: decksLeft(b.decks, solids, b.size[1], all) });
      } else {
        const own = [...bodyDecks(b.system, b.plan, w, d), ...(roofed ? roofDeck(b.plan, w, d, BODY_HEIGHT) : [])];
        this.kinds.push({ ...b, id, role: 'breach', cuts: all, ...(roofed ? { roofed } : {}), decks: decksLeft(own, bodySolids(b.system, b.plan, w, d), BODY_HEIGHT, all, foot) });
      }
      this.cutKinds.set(key, i);
    }
    return i;
  }

  /**
   * Transform world-space cutters into each column and rebuild its landing
   * surfaces. Procedural designs retain their original solids and seed.
   * Modular caps and lobbies use their family’s cuttable body.
   */
  private cut(cutters: readonly RuinCutter[], first: number, decks: Placed[], tierOf: Map<number, Tier>, drawn = false) {
    const q = (v: number) => Math.round(v * 2) / 2, q3 = (v: number) => Math.round(v * 1000) / 1000;
    const storey = (v: number) => Math.round(v / FLOOR) * FLOOR;
    // Convex parts have the same shear. Their shared planes split the
    // calculation, but must never produce concrete across the opening.
    const pieces = cutters.map(b => {
      if (!isPrism(b)) return [];
      const [dx, dz] = b.offset ?? [0, 0], h = Math.abs(b.y1 - b.y0);
      const poly = b.poly.filter((p, i) => {
        const next = b.poly[(i + 1) % b.poly.length];
        return Math.hypot(p[0] - next[0], p[1] - next[1]) > 1e-6;
      });
      if (h < 1e-6) return [];
      if (b.impact) return [{ poly, sides: impactSides(b) }];
      return convexParts(poly).map(part => {
        const sides: Plane[] = [];
        part.forEach((p, i) => {
          const e = part[(i + 1) % part.length], ex = e[0] - p[0], ez = e[1] - p[1], l = Math.hypot(ex, ez);
          if (l < 1e-6) return;
          const nx = ez / l, nz = -ex / l, lean = (nx * dx + nz * dz) / h;
          const diff = Math.abs(poly.indexOf(p) - poly.indexOf(e));
          sides.push({ n: [nx, -lean, nz], d: nx * p[0] + nz * p[1] - lean * Math.min(b.y0, b.y1),
            internal: diff !== 1 && diff !== poly.length - 1 });
        });
        return { poly: part, sides };
      }).filter(piece => piece.sides.length >= 3);
    });
    for (let si = first; si < this.sections.length; si++) {
      const sec = this.sections[si];
      let k = this.kinds[sec.kind], kind = sec.kind, scale = sec.scale, roofed = false;
      if (!sec.column) continue;
      if (k.role !== 'body' && k.role !== 'breach' && k.role !== 'block') {
        const top = k.role === 'cap' || k.role === 'crown' || k.role === 'broken';
        if (!top && k.role !== 'lobby' && k.role !== 'taper') continue;
        // (As a body of its family, as tall as it was.)
        // (As drawn, a top's roof is its highest floor, the block's own top: see column.)
        const tall = (top ? Math.max(k.roof ?? k.size[1], ...(drawn ? k.decks.map(dk => dk.y) : [])) : k.size[1]) * sec.scale[1];
        kind = this.find(k.style, k.plan, 'body', k.family);
        k = this.kinds[kind];
        scale = [sec.scale[0], tall / BODY_HEIGHT, sec.scale[2]];
        roofed = top;
      }
      const [w, H, d] = k.size, c = Math.round(Math.cos(sec.turn * Math.PI / 2)), s = Math.round(Math.sin(sec.turn * Math.PI / 2));
      const [sx, sy, sz] = scale, [x, y, z] = sec.pos, reach = 0.5 + (SPREAD[k.system] ?? 0);
      // Into the kind's own space: the turn undone (placeRect's, inverted) and the scale.
      const local = (wx: number, wz: number): P => { const dx = wx - x, dz = wz - z; return [(dx * c - dz * s) / sx, (dx * s + dz * c) / sz]; };
      const cuts: Cut[] = [];
      cutters.forEach((b, bi) => {
        const at = (v: number) => k.blocks ? (v - y) / sy : storey((v - y) / sy);
        const bb = cutterBox(b), y0 = at(bb.min[1]), y1 = at(bb.max[1]);
        if (y1 <= 0 || y0 >= H || y1 <= y0) return;
        if (isPrism(b)) {
          for (const piece of pieces[bi]) {
            // (Only what reaches the body.)
            const bounds = b.offset || b.impact ? [[bb.min[0], bb.min[2]], [bb.min[0], bb.max[2]], [bb.max[0], bb.max[2]], [bb.max[0], bb.min[2]]] : piece.poly;
            let inside = bounds.map(([wx, wz]) => local(wx, wz));
            for (const [axis, v, above] of [[0, -w * reach, true], [0, w * reach, false], [1, -d * reach, true], [1, d * reach, false]] as [0 | 1, number, boolean][]) inside = cutBy(inside, axis, v, above);
            if (inside.length < 3) continue;
            // Transform each plane, accounting for nonuniform instance scale.
            const planes: Plane[] = [{ n: [0, -1, 0], d: -y0 }, { n: [0, 1, 0], d: y1 }];
            for (const pl of piece.sides) {
              const nu = sx * (pl.n[0] * c - pl.n[2] * s), ny = sy * pl.n[1], nv = sz * (pl.n[0] * s + pl.n[2] * c), l = Math.hypot(nu, ny, nv);
              const distance = (pl.d - pl.n[0] * x - pl.n[1] * y - pl.n[2] * z) / l;
              planes.push(k.blocks ? { n: [nu / l, ny / l, nv / l], d: distance, internal: pl.internal }
                : { n: [q3(nu / l), q3(ny / l), q3(nv / l)], d: Math.round(distance * 100) / 100 });
            }
            // (No blade or spike of wall left where a side runs nearly along it.)
            if (!k.blocks) for (let i = 2; i < planes.length; i++) planes[i] = sliver(planes[i], w, H, d, y0, y1, sx, sy, sz) ?? planes[i];
            const pts = hullFaces(planes).flat();
            if (pts.length < 4) continue;
            const of = (i: number) => pts.map(p => p[i]);
            cuts.push({ x0: Math.min(...of(0)), x1: Math.max(...of(0)), z0: Math.min(...of(2)), z1: Math.max(...of(2)), y0, y1, planes });
          }
          return;
        }
        const corners = [[b.min[0], b.min[2]], [b.max[0], b.min[2]], [b.min[0], b.max[2]], [b.max[0], b.max[2]]].map(([wx, wz]) => local(wx, wz));
        const us = corners.map(p => p[0]), vs = corners.map(p => p[1]);
        const cut: Cut = { x0: q(Math.min(...us)), x1: q(Math.max(...us)), z0: q(Math.min(...vs)), z1: q(Math.max(...vs)), y0, y1 };
        if (cut.x1 <= -w * (reach + 0.5) || cut.x0 >= w * (reach + 0.5) || cut.z1 <= -d * (reach + 0.5) || cut.z0 >= d * (reach + 0.5)) return;
        // Broken raggedly, a storey at a time: its own way for each box (so the same in each section it crosses).
        const seed = Math.round(b.min[0] * 7 + b.min[1] * 13 + b.min[2] * 17 + b.max[0] * 19 + b.max[1] * 23 + b.max[2] * 29);
        // (Going on below its foot or above its top, it's left open there: the next section's cut too.)
        for (const sl of shatter(cut, w, d, rng(seed))) if (sl.y1 > -FLOOR + 0.1 && sl.y0 < H + FLOOR - 0.1) cuts.push(sl.planes ? sl : { ...sl, y0: Math.max(sl.y0, -FLOOR), y1: Math.min(sl.y1, H + FLOOR) });
      });
      if (!cuts.length) continue;
      sec.kind = this.cutKind(kind, cuts, roofed, true);
      sec.scale = scale;
      for (let i = decks.length - 1; i >= 0; i--) if (decks[i].section === si) decks.splice(i, 1);
      const tier = tierOf.get(si);
      if (!tier) continue;
      const above = sec.above !== undefined ? this.kinds[this.sections[sec.above].kind] : undefined;
      for (const dk of this.kinds[sec.kind].decks) {
        if (dk.next && !(above && above.system === k.system && (above.role === 'body' || above.role === 'breach'))) continue;
        // (A floor at its very foot is the top of the section under it: none, for one that stands on the ground.)
        if (dk.y < 0.05 && y - tier.mass.floor < 1) continue;
        decks.push({ rect: placeRect(dk.min, dk.max, sx, sz, sec.turn, x, z), y: y + dk.y * sy, section: si, tier, floor: tier.mass.floor });
      }
    }
  }

  /** Every section of the kit of this style, plan and role, in this family (or in any, given -1). */
  private all(style: Style, plan: Plan, role: Role, family = 0) {
    const f = family % SYSTEMS[plan].length;
    return this.kinds.flatMap((k, i) => (k.style === style && k.plan === plan && k.role === role && (role === 'bridge' || role === 'ring' || family < 0 || k.family === f) ? [i] : []));
  }

  /**
   * The launch tower (see LAUNCH), `S` its size, standing at the origin with its roof at `top`: its parts, each a kind
   * of its own, stacked whole. The first block is the summit. In the capital the lookout is built separately.
   */
  launchTower(S: number, top: number, citadel = false): Block[] {
    const { cloud, floor } = this.options, L = LAUNCH;
    const building = this.buildings.length;
    this.buildings.push({ style: 'scifi', x: 0, z: 0, base: floor, top });
    const kindOf = (part: LaunchPart, size: Vec3, decks: Deck[], props?: RoofProp[]) => {
      const at = this.kinds.findIndex(k => k.role === 'launch' && k.part === part && k.size.every((v, i) => Math.abs(v - size[i]) < 1e-6));
      if (at >= 0) return at;
      this.kinds.push({ id: Math.max(...this.kinds.map(q => q.id)) + 1, style: 'scifi', plan: 'chamfer', role: 'launch', system: 'monolith', family: 0, size, seed: 1, decks, part, ...(props ? { props } : {}) });
      return this.kinds.length - 1;
    };
    const made: Block[] = [];
    let last = -1;
    const place = (kind: number, y: number) => {
      if (last >= 0) this.sections[last].above = this.sections.length;
      last = this.sections.length;
      const sec: RuinSection = { kind, pos: [0, y, 0], scale: [1, 1, 1], turn: 0, building, column: true };
      for (const dk of this.kinds[kind].decks) {
        const b: Block = { kind: 'tower', min: [dk.min[0], dk.thick === undefined ? floor : y + dk.y - dk.thick, dk.min[1]], max: [dk.max[0], y + dk.y, dk.max[1]] };
        (sec.roofs ??= []).push(b);
        made.push(b);
      }
      this.sections.push(sec);
    };
    const base = citadel ? floor : Math.round((cloud + 40) / FLOOR) * FLOOR;
    const terrace = Math.round((cloud + (top - cloud) * (citadel ? 0.19 : L.podium)) / FLOOR) * FLOOR;
    const headAt = top - launchHead(), fw = L.foot * S;
    // (The terrace: the podium's roof round the skirt.)
    const ring = (outer: number, inner: number, y: number): Deck[] => {
      const o = outer / 2, i = inner / 2;
      return [{ min: [i, -o * 0.6], max: [o, o * 0.6], y }, { min: [-o, -o * 0.6], max: [-i, o * 0.6], y }, { min: [-o * 0.6, i], max: [o * 0.6, o], y }, { min: [-o * 0.6, -o], max: [o * 0.6, -i], y }];
    };
    if (citadel) {
      const height = terrace - base, rise = headAt - terrace, unit = S * 0.76;
      const path = westAscent(S, base, terrace, headAt, top);
      const { core, wing } = citadelShaft(unit, rise, height);
      const foot = kindOf('foot', [core[0].w, height, core[0].d], []);
      this.kinds[foot].blocks = [{ ...core[0], face: 'plates', y1: height }];
      place(foot, base);
      const podium = kindOf('podium', [23 * S, height, 3.2 * S], path.podium.decks);
      this.kinds[podium].blocks = path.podium.blocks;
      place(podium, base);
      // Scale each arm from its own foundation to its crown.
      const crowns = wing.filter(b => b.face === 'riser').map(b => ({
        min: [-b.w * 0.29, b.z - b.d * 0.29] as P, max: [b.w * 0.29, b.z + b.d * 0.29] as P, y: b.y1,
      }));
      const arm = kindOf('shaft', [3.8 * unit, height + rise, 16.4 * unit], crowns);
      this.kinds[arm].blocks = wing;
      for (const { angle, height: fraction } of SPIRE_ARMS) {
        const scale = (height + rise * fraction) / (height + rise);
        const roofs = crowns.map(dk => {
          const b: Block = { kind: 'tower', min: [dk.min[0], floor, dk.min[1]], max: [dk.max[0], base + scale * dk.y, dk.max[1]] };
          turnDeck(b, angle, 0);
          return b;
        });
        made.push(...roofs);
        this.sections.push({ kind: arm, pos: [0, base, 0], scale: [1, scale, 1], turn: angle * 2 / Math.PI, building, column: true, roofs });
      }
      const shaft = kindOf('shaft', [15.6 * S, rise, 6.2 * unit], path.shaft.decks);
      this.kinds[shaft].blocks = [...core, ...path.shaft.blocks];
      place(shaft, terrace);
      const head = kindOf('head', [1.28 * S, launchHead(), 0.4 * S], path.head.decks);
      this.kinds[head].blocks = path.head.blocks;
      place(head, headAt);
    } else {
      place(kindOf('foot', [fw, base - floor, fw], []), floor);
      const sw = L.shaft * S, shaftAt = terrace + L.skirt.h, n = Math.max(1, Math.round((headAt - shaftAt) / L.segment)), seg = (headAt - shaftAt) / n;
      place(kindOf('podium', [fw, terrace - base, fw], ring(fw, L.skirt.w * S, terrace - base)), base);
      for (let i = 0; i < n; i++) place(kindOf('shaft', [sw, seg, sw], []), shaftAt + i * seg);
      const R = launchHead(), D = L.dais, hw = L.head.w * S;
      place(kindOf('head', [hw, R, hw], [...octagonDecks(hw, R), ...octagonDecks(D.w * S, R + D.h, D.h), ...octagonDecks(L.pad.w * S, R + D.h + L.pad.h, L.pad.h)],
        roofPlant(hw, hw, R, 5, { corner: CHAMFER * hw, poly: outline('chamfer', hw, hw), clear: D.w * S + 2 * D.rake + 2 })), headAt);
    }
    // (The head's roof first, the middle of it: where she starts.)
    const first = made.findIndex(b => b.max[1] === top && b.min[0] < 0 && b.max[0] > 0 && b.min[2] < 0 && b.max[2] > 0);
    if (first > 0) made.unshift(...made.splice(first, 1));
    this.blocks.push(...made);
    if (citadel) for (const lot of spireBuildings(this.options.paletteSeed ?? 1, S, floor, top)) {
      made.push(...placeLot(this, lot));
    }
    return made;
  }

  /** Make a ruined building of these boxes. Returns the blocks of the floors she can stand on (also in `blocks`). */
  add(seed: number, boxes: readonly RuinBox[], options: RuinBuildOptions = {}): Block[] {
    const rnd = rng(seed * 2654435761 + 97);
    const range = (a: number, b: number) => a + (b - a) * rnd();
    const { cloud, floor } = this.options;
    const sections = this.sections, kinds = this.kinds;
    const generated = options.form === 'kit' || (!options.form && options.plan === undefined && options.family === undefined
      && options.top === undefined && options.setbacks !== false && (options.kit === undefined || rnd() < options.kit));
    const drawn = generated || !!options.asDrawn;
    /** As drawn, the chunks bitten out of tops that came down. */
    const bites: RuinCutter[] = [];

    const masses: Mass[] = boxes.map((b): Mass => ({
      rect: { x0: Math.min(b.min[0], b.max[0]), z0: Math.min(b.min[2], b.max[2]), x1: Math.max(b.min[0], b.max[0]), z1: Math.max(b.min[2], b.max[2]) },
      y0: Math.max(b.min[1], cloud), y1: b.max[1], floor: b.min[1] <= cloud ? floor : b.min[1],
      carries: [], style: 'brutalist' as Style, family: 0, building: -1, ...(b.style ? { want: b.style } : {}),
    })).filter(m => m.y1 > m.y0 + 1 && area(m.rect) > 4).sort((a, b) => a.y0 - b.y0);
    if (!masses.length) return [];
    // Which stand on which: a foot within a metre and a half of a top, and mostly over it.
    for (const m of masses) {
      let best: Mass | undefined, most = 0;
      for (const s of masses) {
        if (s === m || Math.abs(m.y0 - s.y1) > 1.5) continue;
        const share = area(meet(m.rect, s.rect)) / area(m.rect);
        if (share > 0.5 && share > most) { best = s; most = share; }
      }
      if (best) { m.on = best; best.carries.push(m); m.y0 = best.y1; m.floor = best.floor; }
    }
    // Styles: the group leans one way; a fused or neighbouring tower is the other a third of the time.
    const lean: Style = rnd() < 0.5 ? 'brutalist' : 'scifi';
    const touching = (m: Mass) => masses.some(o => o !== m && o.on !== m && m.on !== o && overlaps(m.rect, o.rect, 0.5) && m.y0 < o.y1 && o.y0 < m.y1);
    for (const m of masses) {
      // (Half of them the plan's sheer shaft or drum, its second family: the others for relief.)
      const fu = rnd();
      m.family = options.family ?? (fu < 0.3 ? 0 : fu < 0.8 ? 1 : 2);
      if (m.on) {
        // (As drawn, a block stood on another is more of the same tower: its style and its family, unless it asks.)
        m.style = drawn ? m.want ?? m.on.style : m.on.style === 'brutalist' && rnd() < 0.3 ? 'scifi' : m.on.style;
        if (m.style === m.on.style) m.family = m.on.family;
        m.building = m.on.building;
        const b = this.buildings[m.building];
        b.top = Math.max(b.top, m.y1);
      } else {
        m.style = m.want ?? options.style ?? (rnd() < 0.68 ? lean : other(lean));
        m.building = this.buildings.length;
        this.buildings.push({ style: m.style, x: (m.rect.x0 + m.rect.x1) / 2, z: (m.rect.z0 + m.rect.z1) / 2, base: m.y0, top: m.y1 });
      }
    }

    const tiers: Tier[] = [];
    const first = sections.length, tierOf = new Map<number, Tier>();
    const decks: Placed[] = [];
    const rings = new Map<number, number[]>();
    /** What's solid of the battered sections (no floors: only to fly into). */
    const shells: Block[] = [];
    /** Twin shafts, to be laddered together by megaspans. */
    const ladders: [Tier, Tier][] = [];

    const planOf = (style: Style, w: number, d: number): Plan => {
      const long = Math.max(w, d), short = Math.min(w, d);
      if (style === 'brutalist') return long / short >= 2 ? 'slab' : short >= 62 ? 'wide' : 'rect';
      return 'chamfer';
    };

    /** How close the nearest other box comes to this one, at heights from ya to yb (room for a crown to reach out). */
    const gapTo = (a: Rect, b: Rect) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.z0 - b.z1, b.z0 - a.z1));
    const roomAt = (m: Mass, ya: number, yb: number) => masses.reduce((best, o) => (o === m || o.y1 < ya || o.y0 > yb ? best : Math.min(best, gapTo(m.rect, o.rect))), Infinity);
    /** Whether something reaching `over` of the larger side out past a footprint fits in the room there is (half of it, the other's to share). */
    const fits = (over: number, w: number, d: number, room: number) => over === 0 || over * Math.max(w, d) + 1.5 < room / 2;

    /**
     * One column of sections filling a rectangle from y0 to y1, with the top it's given: bodies, now and then one
     * blasted open or a sky lobby between two, landing rings round the sleek ones. `room`: how far out its crown
     * and rings may reach before they'd run into a neighbour.
     */
    const column = (m: Mass, r: Rect, y0: number, y1: number, style: Style, plan: Plan, family: number, role: Role, rings_: boolean, room: number, spire = false, tiled = false) => {
      const x = (r.x0 + r.x1) / 2, z = (r.z0 + r.z1) / 2;
      let w = r.x1 - r.x0, d = r.z1 - r.z0;
      const systems = SYSTEMS[plan];
      if (drawn) {
        // (As drawn: a sheer family, a top that keeps inside the block, no ring.)
        const sheer = systems.flatMap((s, i) => (SHEER.has(s) ? [i] : []));
        if (sheer.length) family = sheer[family % sheer.length];
        room = 0;
        rings_ = false;
      }
      // A family whose bodies reach out (wings, pods) needs room for them all the way up, or it's another.
      const spread = (f: number) => SPREAD[systems[f % systems.length]] ?? 0;
      if (spread(family) && !(room > 0 && fits(spread(family), w, d, roomAt(m, y0 + 1, y1)))) {
        const plain = systems.flatMap((s, i) => (SPREAD[s] ? [] : [i]));
        if (plain.length) family = plain[family % plain.length];
      }
      family %= systems.length;
      // (Side by side with others, not a drum: drums don't tile, and what stands out of them meets in the gaps.)
      if (tiled && ROUND.has(systems[family])) family = Math.max(0, systems.findIndex(s => !ROUND.has(s) && !SPREAD[s]));
      const system = systems[family];
      let topKind: number;
      if (role === 'crown') {
        // Its family's crowns, those with room to reach out; failing that, any of the plan's that fit, or the one that
        // reaches out least.
        const crownOf = (i: number) => kinds[i].crown!, crowns = (f: number) => this.all(style, plan, 'crown', f);
        const own = crowns(family);
        const forced = options.top && options.top !== 'broken' ? options.top : undefined;
        // (As drawn: none that narrows it, nor a ring of pylons standing up off a roof well below the block's top, nor a flared tray; one
        // that reaches out only on a block stood on another, the top of a tower that steps back, and that one
        // reaching no further than the block, its shaft set back under it: see below.)
        const asDrawn = (c: Crown) => DRAWN_CROWNS.has(c) && (OVERHANG[c] === 0 || (!!m.on && OVERHANG[c] <= 0.16));
        const room_ = (i: number) => (drawn ? asDrawn(crownOf(i)) : fits(OVERHANG[crownOf(i)], w, d, room));
        let pool = forced ? own.filter(i => crownOf(i) === forced) : own.filter(room_);
        if (!pool.length) pool = crowns(-1).filter(room_);
        if (!pool.length) { const any = crowns(-1).filter(i => !drawn || asDrawn(crownOf(i))); pool = [any.reduce((a, i) => (OVERHANG[crownOf(i)] < OVERHANG[crownOf(a)] ? i : a))]; }
        topKind = pool[Math.floor(rnd() * pool.length) % pool.length];
      } else if (role === 'cap') {
        // Its family's caps; one with a hat only with the room for it to reach out (see HAT).
        const caps = this.all(style, plan, 'cap', family), roomy = (i: number) => room > 0 && fits(HAT.out / Math.max(kinds[i].size[0], kinds[i].size[2]), w, d, room);
        const pool = caps.filter(i => !kinds[i].hat || roomy(i));
        topKind = pool[Math.floor(rnd() * pool.length) % pool.length];
      } else topKind = this.find(style, plan, role, family, rnd());
      // A broken top, sheared off instead: its last two bodies one diagonal break (see shear), nothing over them.
      // (Side by side with others, the family's body with nothing reaching out of it.)
      const plainBody = this.find(style, plan, 'body', family), [nw_, nd_] = NOMINAL[plan];
      const body = tiled ? this.all(style, plan, 'body', family).find(i => kinds[i].flush) ?? plainBody : plainBody;
      const sheared = role === 'broken' && y1 - y0 > 2.6 * BODY_HEIGHT && rnd() < (options.sheared ?? 0.65) ? 1 : 0;
      const shearLow = sheared ? this.cutKind(body, shear(0, nw_, nd_, sheared)) : -1;
      if (sheared) topKind = this.cutKind(body, shear(1, nw_, nd_, sheared));
      const spec = kinds[topKind];
      // The top section's floor is the column's top: a crown's or cap's roof, a broken top's highest bay.
      // (As drawn: whatever of it stands highest to land on, a pylon's top say, so nothing's above the block's top.)
      const roofY = Math.max(spec.roof ?? spec.size[1], ...(drawn ? spec.decks.map(dk => dk.y) : []));
      // (As drawn, a top that reaches out is flush with the block: the column under it set back to make room.)
      const over = drawn && kinds[topKind].crown ? OVERHANG[kinds[topKind].crown!] : 0;
      if (over) { w /= 1 + 2 * over; d /= 1 + 2 * over; }
      const { turn, kw, kd, sx, sz } = fit(plan, w, d, rnd() < 0.5);
      let foot = y1 - roofY, topScale = 1;
      // (Too low for a body: the top alone, squeezed to fit.)
      if (foot < y0 + 6) { foot = y0; topScale = Math.max(0.3, (y1 - y0) / roofY); }
      const tier: Tier = { building: m.building, y0, y1: foot + spec.size[1] * topScale, mass: m, ...r };
      tiers.push(tier);
      const rem = foot - y0;
      const n = rem >= 6 ? Math.max(1, Math.round(rem / BODY_HEIGHT)) : 0;
      // A sky lobby between two bodies of a tall column.
      // (Above the cloud, where she can find it.)
      const lobbies = Array.from({ length: Math.max(0, n - 2) }, (_, i) => i + 1).filter(k2 => y0 + k2 * (rem - LOBBY) / n > 40);
      // (Not as drawn: a storey open right through reads as the block broken in two, on stilts.)
      const lobbyAt = !drawn && n >= 3 && lobbies.length && rem - LOBBY > n * BODY_HEIGHT * 0.7 && (options.lobby ?? rnd() < 0.6) ? lobbies[Math.floor(rnd() * lobbies.length)] : -1;
      // As drawn, a tall tower standing on the ground has a plinth: its first body the whole block wide, capped with
      // a cornice, the shaft set in on it all round (the kit's towers' foot).
      const plinth = drawn && !m.on && y0 <= m.y0 + 0.5 && role !== 'cap' && n >= 4 && Math.min(w, d) >= 20;
      const shaft = plinth ? Math.max(0.8, 1 - (2 * PLINTH.inset) / Math.min(w, d)) : 1;
      const stretch = n ? (rem - (lobbyAt >= 0 ? LOBBY : 0) - (plinth ? CAP.height : 0)) / (n * BODY_HEIGHT) : 1;
      // (The blasted bodies of the kit: not those cut to order, which are breaches too.)
      // (Side by side with others, none whose body reaches out: blasted to order instead, see cutKind.)
      const breaches = body !== plainBody ? [] : this.all(style, plan, 'breach', family).filter(i => i < this.stock);
      const lobby = this.find(style, plan, 'lobby', family);
      // The sleek towers taper, each section a little narrower than the one below.
      const taper = 1;
      // The wings and pods go off alternate sides, body by body.
      const swing = system === 'outrigger' || system === 'podded';
      // Battered: its foot flared out over the roof it stands on, where that's broad enough; its last body or two
      // necked in under its top.
      const batter = swing || drawn || options.setbacks === false ? 0 : options.batter ?? 0.4, grow = 1 / TAPER.top;
      const under = y0 > m.y0 + 1 && n >= 2 ? tiers.find(t => t !== tier && t.mass === m && Math.abs(y0 - t.y1) < 2.5
        && t.x0 + 1.5 <= x - (w / 2) * grow && t.x1 - 1.5 >= x + (w / 2) * grow && t.z0 + 1.5 <= z - (d / 2) * grow && t.z1 - 1.5 >= z + (d / 2) * grow) : undefined;
      const flare = under && rnd() < batter * 1.6 ? 1 : 0;
      const rake: boolean[] = Array.from({ length: n }, (_, k) => k < flare);
      if (spire && !swing && !drawn && n - flare >= 3) {
        // Battered in every second or third body from where it clears the cloud: four times at most.
        const each = rem / n, k0 = Math.max(flare, Math.ceil((30 - y0) / each)), every = n - k0 >= 8 ? 3 : 2;
        for (let k = k0 + every - 1, c = 0; k < n && c < 4; k += every, c++) rake[k] = true;
      } else if (role !== 'cap' && !sheared && n - flare >= 3 && rnd() < batter) {
        rake[n - 1] = true;
        if (n - flare >= 6 && rnd() < 0.4) rake[n - 2] = true;
      }
      const battered = !rake.some(Boolean) ? -1 : this.all(style, plan, 'taper', family)[0] ?? this.find(style, plan, 'taper', -1);
      if (flare) tier.foot = { x0: x - (w / 2) * grow, x1: x + (w / 2) * grow, z0: z - (d / 2) * grow, z1: z + (d / 2) * grow };
      let last = -1, y = y0, blasted = -2, girth = flare ? grow : 1;
      const boundaries: { y: number; girth: number }[] = [];
      // Each section's floors in the open; those open only if the same kind comes next wait for it.
      let waiting: { kind: number; at: number; foot: number; sy: number } | undefined;
      const open = (kind: number, at: number, foot_: number, sy: number, f: number, t = turn) => {
        if (waiting && waiting.kind === kind) for (const dk of kinds[kind].decks) if (dk.next) {
          decks.push({ rect: placeRect(dk.min, dk.max, sx * f, sz * f, t, x, z), y: waiting.foot + dk.y * waiting.sy, section: waiting.at, tier, floor: m.floor });
        }
        waiting = undefined;
        for (const dk of kinds[kind].decks) {
          if (dk.next) { waiting = { kind, at, foot: foot_, sy }; continue; }
          decks.push({ rect: placeRect(dk.min, dk.max, sx * f, sz * f, t, x, z), y: foot_ + dk.y * sy, section: at, tier, floor: dk.thick ? foot_ + (dk.y - dk.thick) * sy : m.floor });
        }
      };
      let pushed = 0;
      const push = (kind: number, sy: number, h: number, fixed = false) => {
        if (last >= 0) sections[last].above = sections.length;
        last = sections.length;
        // (The wings and pods swing to the other side every other body; a blasted body's turned either way, so its
        // chunk isn't always out of the same side.)
        const t = fixed ? turn : (swing || JUTTING.has(system)) && kinds[kind].role === 'body' && pushed++ % 2 ? (turn + 2) % 4
          : !swing && kinds[kind].role === 'breach' && rnd() < 0.5 ? (turn + 2) % 4 : turn;
        tierOf.set(sections.length, tier);
        sections.push({ kind, pos: [x, y, z], scale: [sx * girth, sy, sz * girth], turn: t, building: m.building, column: true });
        open(kind, last, y, sy, girth, t);
        y += h;
        girth *= kinds[kind].role === 'taper' ? TAPER.top : taper;
      };
      for (let k = 0; k < n; k++) {
        const raked = rake[k];
        if (raked && k >= flare && tier.plumb1 === undefined) tier.plumb1 = y;
        if (k === lobbyAt) push(lobby, 1, LOBBY);
        // (A ring goes round a joint between two plumb bodies.)
        else if (k && !raked && !rake[k - 1]) boundaries.push({ y, girth: girth / taper });
        // What she'd hit of a battered body, and of all that's under it (broader than the top her floor's block is
        // drawn down from): its foot's rectangle up to its plinth, and one halfway in up to its middle.
        if (raked) for (const [f, top] of [[1, TAPER.plinth * stretch], [(1 + TAPER.top) / 2, BODY_HEIGHT * stretch / 2]]) {
          const hw = (w / 2) * girth * f, hd = (d / 2) * girth * f;
          shells.push({ kind: 'rock', min: [x - hw, k < flare ? y0 - 1 : m.floor, z - hd], max: [x + hw, y + top, z + hd] });
        }
        // Blasted open: above the cloud, never two together or beside the lobby (nor, as drawn, just under the top,
        // leaving it hanging).
        const blast = breaches.length > 0 && k > 0 && y > 20 && k - blasted > 1 && k !== lobbyAt && k !== lobbyAt - 1 && !(drawn && k >= n - 2) && rnd() < (options.breaches ?? 0.6) && !raked;
        if (blast) blasted = k;
        // (The body under a sheared top is the foot of the break: nothing's slung from there up.)
        if (sheared && k === n - 1) { tier.plumb1 ??= y; push(shearLow, stretch, BODY_HEIGHT * stretch, true); continue; }
        push(raked ? battered : blast ? breaches[Math.floor(rnd() * breaches.length) % breaches.length] : body, stretch, BODY_HEIGHT * stretch);
        if (k === flare - 1) tier.plumb0 = y;
        if (plinth && k === 0) { push(this.find(style, plan, 'cap', family), 1, CAP.height, true); girth = shaft; }
      }
      if (last >= 0) sections[last].above = sections.length;
      const at = sections.length;
      tierOf.set(at, tier);
      sections.push({ kind: topKind, pos: [x, foot, z], scale: [sx * girth, topScale, sz * girth], turn, building: m.building, column: true });
      open(topKind, at, foot, topScale, girth);
      // Landing rings round the sleek towers: every other body on a ringed one, now and then on the rest (not round pods).
      if (style === 'scifi' && rings_ && !swing) {
        const every = system === 'ringed' ? 2 : 3, chance = system === 'ringed' ? 0.85 : 0.5;
        const over = (RING.outer - RING.tower / 2) / RING.tower;
        for (let k = system === 'ringed' ? 0 : 1; k < boundaries.length; k += every) {
          if (rnd() > chance || boundaries[k].y < 30) continue;
          // (Its top at the joint; on a chamfered body, over the notch, on the next one's face.)
          const ry = boundaries[k].y + (BEVELLED.has(system) ? BEVEL.h : -RING.height), s = ((kw + kd) / 2 / RING.tower) * boundaries[k].girth;
          if (!fits(over, w, d, roomAt(m, ry - 2, ry + 4))) continue;
          (rings.get(m.building) ?? rings.set(m.building, []).get(m.building)!).push(ry);
          const kind = this.find('scifi', 'chamfer', 'ring', 0, rnd() < 0.6 ? 0 : 0.99), turn_ = Math.floor(rnd() * 4);
          const ri = sections.length;
          sections.push({ kind, pos: [x, ry, z], scale: [s, 1, s], turn: turn_, building: m.building, column: false });
          for (const dk of kinds[kind].decks) decks.push({ rect: placeRect(dk.min, dk.max, s, s, turn_, x, z), y: ry + dk.y, section: ri, tier, floor: m.floor });
        }
      }
      return foot + roofY * topScale;
    };

    const neighbours = new Set<number>();
    for (const [index, m] of masses.entries()) {
      const w = m.rect.x1 - m.rect.x0, d = m.rect.z1 - m.rect.z0;
      if (generated) {
        const height = m.y1 - m.y0, x = (m.rect.x0 + m.rect.x1) / 2, z = (m.rect.z0 + m.rect.z1) / 2;
        // Architectural choices and destruction consume separate streams.
        const design = Math.floor(rng(Math.imul(seed, 65537) + index * 104729)() * 0x100000000);
        const damage = rng(design ^ 0x3be74541);
        const turn = (w < d ? 1 : 0) + (design & 2);
        const wide = Math.max(w, d), depth = Math.min(w, d);
        const podium = !!m.carries.length || height < depth * 1.12;
        const kind = this.towerKind(design, m.style, wide, depth, height, podium, neighbours);
        const k = kinds[kind], scale: Vec3 = [wide / k.size[0], height / k.size[1], depth / k.size[2]];
        const tier: Tier = { ...m.rect, y0: m.y0, y1: m.y1, mass: m, building: m.building, recess: 0.35 * depth };
        tiers.push(tier);
        const at = sections.length;
        tierOf.set(at, tier);
        sections.push({ kind, pos: [x, m.y0, z], scale, turn, building: m.building, column: true });
        for (const dk of k.decks) decks.push({ rect: placeRect(dk.min, dk.max, scale[0], scale[2], turn, x, z),
          y: m.y0 + dk.y * scale[1], section: at, tier, floor: m.floor });
        if (!podium && height >= 30) {
          const top = damage() < (options.ruined ?? 0.11), side = damage() < (options.breaches ?? 0.13);
          if (top || side) {
            // Bias wall damage toward the exposed part above the cloud.
            const low = Math.max(m.y0, Math.min(0, m.y1 - 50));
            const city = this.options.paletteSeed !== undefined;
            const bite = (level: number, deep: number) => {
              const cut = topBite(m.rect, level, deep, damage);
              cut.offset = [(damage() - 0.5) * depth * 0.45, (damage() - 0.5) * depth * 0.45];
              bites.push(...supportedBite(cut, k.blocks!, sections[at], m.y1));
              return cut.y0;
            };
            const level = top ? m.y1 : low + (m.y1 - low) * (0.44 + damage() * 0.32);
            const bottom = bite(level, city ? Math.min(68, height * 0.38) : Math.min(55, height * 0.32));
            // A broken crown needn't cancel a hit on the shaft. Leave a
            // belt of intact floors between the two independent fractures.
            if (city && top && side && bottom - low > 110) {
              bite(low + (bottom - low) * (0.48 + damage() * 0.22), Math.min(54, (bottom - low) * 0.3));
            }
          }
        }
        continue;
      }
      const plan = options.plan && PLANS[m.style].includes(options.plan) ? options.plan : planOf(m.style, w, d);
      // Fused to a tower of another height, a top is likelier to have come down.
      const ruinChance = options.ruined ?? (m.y1 < 100 ? 0.7 : 0.55) + (touching(m) ? 0.2 : 0);
      const capped = m.carries.length > 0;
      /**
       * A block of the building from y0 to its top: one column, or, far bigger than the kit's footprint, several side
       * by side (on top, not all reaching as high, some broken). Gives back where the next block stands.
       */
      const place = (r: Rect, y0: number, top: number, style: Style, p: Plan, family: number, role: Role, rings_: boolean, room: number, spire = false) => {
        const rw = r.x1 - r.x0, rd = r.z1 - r.z0, { kw, kd } = fit(p, rw, rd, false), [nw, nd] = NOMINAL[p], across = kw !== rw;
        // (Up to a little over twice the kit's size as one column, its panels that much bigger: beyond, several.)
        const tx = Math.max(1, Math.ceil((across ? kd / nd : kw / nw) / 2.15)), tz = Math.max(1, Math.ceil((across ? kw / nw : kd / nd) / 2.15));
        if (tx * tz === 1) return column(m, r, y0, top, style, p, family, role, rings_, room, spire);
        const last = role !== 'cap' || capped;
        for (let i = 0; i < tx; i++) for (let j = 0; j < tz; j++) {
          const sub: Rect = { x0: r.x0 + (rw * i) / tx, x1: r.x0 + (rw * (i + 1)) / tx, z0: r.z0 + (rd * j) / tz, z1: r.z0 + (rd * (j + 1)) / tz };
          let role_: Role = !last ? 'cap' : capped ? 'cap' : rnd() < ruinChance ? 'broken' : 'crown';
          if (drawn && role_ === 'broken') { bites.push(topBite(sub, top, Math.min(40, (top - y0) * 0.5), rnd)); role_ = 'crown'; }
          const top_ = !last || capped || drawn ? top : top - rnd() * Math.min(role_ === 'broken' ? 40 : 24, (top - y0) * 0.3);
          // (Side by side, no room for a crown or a ring to reach out over its neighbours.)
          column(m, sub, y0, top_, style, planOf(style, sub.x1 - sub.x0, sub.z1 - sub.z0), family, role_, false, 0, false, true);
        }
        return top;
      };
      // One column, or (tall, nothing standing on it) a few blocks: see FORMS.
      const height = m.y1 - m.y0, cx = (m.rect.x0 + m.rect.x1) / 2, cz = (m.rect.z0 + m.rect.z1) / 2;
      // (As drawn, a low building is a podium or a deck: a flat roof to land on, whole.)
      let root = m;
      while (root.on) root = root.on;
      let finalRole: Role = capped || (drawn && m.y1 - root.y0 < 72) ? 'cap' : options.top ? (options.top === 'broken' ? 'broken' : 'crown') : rnd() < ruinChance ? 'broken' : 'crown';
      // (As drawn, a top that's come down is a chunk bitten out of the block, not a top of its own: no bare floors
      // left standing on their columns.)
      if (drawn && finalRole === 'broken' && !options.top) { bites.push(topBite(m.rect, m.y1, Math.min(48, (m.y1 - m.y0) * 0.6), rnd)); finalRole = 'crown'; }
      const free = !capped && options.setbacks !== false;
      // (How far a block may reach out past the box: half the way to the nearest neighbour, less a margin.)
      const reach = Math.max(0, roomAt(m, m.y0, m.y1) / 2 - 3);
      const pick = (): Form => {
        if (!free) return 'shaft';
        if (options.form) return options.form;
        if (drawn) return 'shaft';
        if (height < 150) { const u = rnd(); return u < 0.35 ? 'shaft' : u < 0.7 ? 'hammer' : 'stilted'; }
        const weights: [Form, number][] = [
          // (Mostly shafts with a top worth looking at, stepping or tapering in: the stranger ones for relief.)
          ['shaft', 0.2], ['setback', 0.22], ['offset', 0.06], ['crossed', m.style === 'brutalist' ? 0.05 : 0.02], ['twin', 0.1], ['hammer', 0.06],
          ['gate', 0.05], ['stilted', 0.05], ['clustered', 0.06], ['fins', 0.1], ['tapered', 0.12],
        ];
        let u = rnd() * weights.reduce((a, [, wt]) => a + wt, 0);
        for (const [f, wt] of weights) if ((u -= wt) < 0) return f;
        return 'shaft';
      };
      let form = pick();
      // (Too narrow to split in two with a gap worth flying through: stacked off-centre instead.)
      if ((form === 'twin' || form === 'gate') && Math.max(w, d) < 44 && !options.form) form = 'offset';
      const out = (r: Rect) => Math.max(0, m.rect.x0 - r.x0, r.x1 - m.rect.x1, m.rect.z0 - r.z0, r.z1 - m.rect.z1);
      const rectAt = (x: number, z: number, w_: number, d_: number): Rect => ({ x0: x - w_ / 2, x1: x + w_ / 2, z0: z - d_ / 2, z1: z + d_ / 2 });
      /** Blocks stood one on the next, each to its top; the last one has the box's top. */
      const stack = (blocks: { r: Rect; top: number; style?: Style; plan?: Plan; family?: number; spire?: boolean }[]) => {
        let y = m.y0;
        blocks.forEach((b, i) => {
          const last = i === blocks.length - 1, st = b.style ?? m.style, e = out(b.r);
          const p = b.plan ?? (options.plan && PLANS[st].includes(options.plan) ? options.plan : planOf(st, b.r.x1 - b.r.x0, b.r.z1 - b.r.z0));
          const top = last ? m.y1 : b.top;
          y = place(b.r, y, top, st, p, b.family ?? m.family, last ? finalRole : 'cap', !capped && e < 2, roomAt(m, top - 30, top + 25) - 2 * e, b.spire);
        });
      };
      /** Splits from y0 to the top into n, each a share of it between lo and hi of an even split. */
      const splits = (n: number, lo = 0.7, hi = 1.3) => {
        const parts = Array.from({ length: n }, () => range(lo, hi)), sum = parts.reduce((a, b) => a + b, 0);
        let acc = 0;
        return parts.map(p => m.y0 + height * (acc += p / sum));
      };
      if (form === 'offset') {
        // Each block a little different in size, pushed off the middle the other way from the one below, a different
        // axis now and then: never so far it isn't mostly on the one below.
        const n = Math.max(3, Math.round(height / range(65, 95))), tops = splits(n, 0.6, 1.4);
        let sx = rnd() < 0.5 ? 1 : -1, sz = rnd() < 0.5 ? 1 : -1, px = 0, pz = 0;
        stack(tops.map((top, i) => {
          const bw = w * range(0.75, 1.1), bd = d * range(0.75, 1.1);
          if (i) { if (rnd() < 0.6) sx = -sx; else sz = -sz; }
          const ox = i ? sx * Math.min(bw * range(0.25, 0.42), reach + (w - bw) / 2) : 0, oz = i ? sz * Math.min(bd * range(0.15, 0.35), reach + (d - bd) / 2) : 0;
          // (Its shift from the block below kept under 45% of it, so it stands on it.)
          const x = px + Math.max(-bw * 0.45, Math.min(bw * 0.45, ox - px)), z = pz + Math.max(-bd * 0.45, Math.min(bd * 0.45, oz - pz));
          px = i ? x : 0; pz = i ? z : 0;
          // (The last one an obelisk, now and then.)
          return { r: rectAt(cx + x, cz + z, bw, bd), top, spire: i === n - 1 && rnd() < 0.35 };
        }));
      } else if (form === 'tapered') {
        stack([{ r: m.rect, top: m.y1, spire: true }]);
      } else if (form === 'crossed') {
        // Slabs, each long across the one below, out past the box as far as there's room.
        const n = Math.max(3, Math.round(height / range(55, 80))), tops = splits(n, 0.7, 1.3), s0 = Math.min(w, d), l0 = Math.max(w, d);
        const long = Math.min(l0 * range(1.6, 2.1), l0 + 2 * reach), thin = Math.max(16, s0 * range(0.45, 0.58));
        const along0 = w >= d;
        stack(tops.map((top, i) => {
          const along = i % 2 ? !along0 : along0, shift = (rnd() - 0.5) * thin * 0.5;
          return { r: along ? rectAt(cx, cz + shift, long, thin) : rectAt(cx + shift, cz, thin, long), top };
        }));
      } else if (form === 'twin' && Math.max(w, d) >= 44) {
        // Split along its length: two shafts, the sky between, of different heights; megaspans across.
        const along = w >= d, l0 = along ? w : d, gap = Math.min(32, Math.max(17, l0 * range(0.26, 0.36))), s = (l0 - gap) / 2;
        const a: Rect = along ? { ...m.rect, x1: m.rect.x0 + s } : { ...m.rect, z1: m.rect.z0 + s };
        const b: Rect = along ? { ...m.rect, x0: m.rect.x1 - s } : { ...m.rect, z0: m.rect.z1 - s };
        const tall_ = rnd() < 0.5, ta = tiers.length;
        place(a, m.y0, tall_ ? m.y1 : m.y1 - height * range(0.08, 0.25), m.style, planOf(m.style, a.x1 - a.x0, a.z1 - a.z0), m.family, finalRole, false, 0);
        const tb = tiers.length;
        place(b, m.y0, tall_ ? m.y1 - height * range(0.08, 0.25) : m.y1, m.style, planOf(m.style, b.x1 - b.x0, b.z1 - b.z0), m.family, rnd() < ruinChance ? 'broken' : finalRole, false, 0);
        ladders.push([tiers[ta], tiers[tb]]);
      } else if (form === 'hammer') {
        // A base, a neck, and the head: far wider than the base, as wide as there's room for.
        const grow = Math.min(range(1.35, 1.7), 1 + (2 * reach) / Math.max(w, d)), neck = range(0.5, 0.65);
        const headH = Math.min(height * 0.3, BODY_HEIGHT * range(1.2, 2.2));
        const baseTop = m.y0 + (height - headH) * range(0.35, 0.6), neckTop = m.y1 - headH;
        if (grow < 1.2 || neckTop - baseTop < 30) stack([{ r: m.rect, top: m.y1 }]);
        else stack([
          { r: m.rect, top: baseTop },
          { r: rectAt(cx, cz, w * neck, d * neck), top: neckTop },
          { r: rectAt(cx, cz, w * grow, d * grow), top: m.y1 },
        ]);
      } else if (form === 'gate' && Math.max(w, d) >= 40) {
        // Legs at the two ends, and a lintel right across them; twice over if it's tall enough.
        const along = w >= d, l0 = along ? w : d, gap = Math.max(18, l0 * range(0.36, 0.5)), leg = (l0 - gap) / 2;
        const a: Rect = along ? { ...m.rect, x1: m.rect.x0 + leg } : { ...m.rect, z1: m.rect.z0 + leg };
        const b: Rect = along ? { ...m.rect, x0: m.rect.x1 - leg } : { ...m.rect, z0: m.rect.z1 - leg };
        // (The lintel out past the legs a little, where there's room.)
        const e = Math.min(reach, l0 * 0.08), lintel: Rect = along ? { ...m.rect, x0: m.rect.x0 - e, x1: m.rect.x1 + e } : { ...m.rect, z0: m.rect.z0 - e, z1: m.rect.z1 + e };
        const gates = height > 430 ? 2 : 1, each = height / gates;
        let y = m.y0;
        for (let i = 0; i < gates; i++) {
          const last = i === gates - 1, top = last ? m.y1 : m.y0 + each * (i + 1);
          const lintelH = Math.min(each * 0.4, BODY_HEIGHT * range(1, 1.8)), legTop = top - lintelH;
          for (const r of [a, b]) place(r, y, legTop, m.style, planOf(m.style, r.x1 - r.x0, r.z1 - r.z0), m.family, 'cap', false, 0);
          y = place(lintel, legTop, top, m.style, planOf(m.style, lintel.x1 - lintel.x0, lintel.z1 - lintel.z0), m.family, last ? finalRole : 'cap', false, roomAt(m, top - 30, top + 25) - 2 * e);
        }
      } else if (form === 'stilted') {
        // A base; legs at its corners (a slab's, at its two ends), nothing between them; and the rest on those.
        const lifts = height > 380 && rnd() < 0.5 ? 2 : 1, slabby = Math.max(w, d) / Math.min(w, d) >= 1.8;
        const legs = (y0: number, y1: number) => {
          const lw = slabby && w >= d ? w * 0.2 : w * range(0.26, 0.32), ld = slabby && d > w ? d * 0.2 : d * range(0.26, 0.32);
          const xs = slabby && d > w ? [cx] : [m.rect.x0 + lw / 2, m.rect.x1 - lw / 2], zs = slabby && w >= d ? [cz] : [m.rect.z0 + ld / 2, m.rect.z1 - ld / 2];
          for (const x of xs) for (const z of zs) {
            const r = rectAt(x, z, slabby && d > w ? w : lw, slabby && w >= d ? d : ld);
            place(r, y0, y1, m.style, planOf(m.style, r.x1 - r.x0, r.z1 - r.z0), m.family, 'cap', false, 0);
          }
        };
        let y = m.y0;
        for (let i = 0; i < lifts; i++) {
          const massTop = m.y0 + (height * (i + range(0.42, 0.6))) / lifts, legH = Math.min(range(30, 52), (height / lifts) * 0.3);
          y = place(m.rect, y, massTop, m.style, plan, m.family, 'cap', false, 0);
          legs(y, y + legH);
          y += legH;
        }
        // (The top mass a little bigger than what's under it, where there's room.)
        const g = 1 + Math.min(0.16, (2 * reach) / Math.max(w, d));
        place(rectAt(cx, cz, w * g, d * g), y, m.y1, m.style, plan, m.family, finalRole, false, roomAt(m, m.y1 - 30, m.y1 + 25) - (g - 1) * Math.max(w, d), rnd() < 0.4);
      } else if (form === 'clustered') {
        // A core up the middle, and boxes hung off its faces: each as far out as there's room, none through another.
        const k = range(0.56, 0.7), cw = w * k, cd = d * k, core = rectAt(cx, cz, cw, cd);
        const far = (side: number) => (side % 2 ? (d - cd) / 2 : (w - cw) / 2) + reach;
        stack([{ r: core, top: m.y1 }]);
        const hung: { r: Rect; y0: number; y1: number }[] = [];
        const want = Math.max(3, Math.round(height / 55));
        for (let i = 0, tries = 0; i < want && tries < want * 6; tries++) {
          const side = Math.floor(rnd() * 4), across = side % 2 ? cw : cd, depth = Math.min(far(side), Math.max(cw, cd) * range(0.4, 0.75));
          if (depth < 8) continue;
          const wide = Math.max(14, across * range(0.55, 1.15)), shift = (rnd() - 0.5) * across * 0.4, h = BODY_HEIGHT * range(1, 2.3);
          const y0 = Math.max(m.y0, cloud) + 30 + rnd() * Math.max(0, height - h - 80), y1 = y0 + h;
          if (y1 > m.y1 - 24) continue;
          // (A metre into the core, so they're one building.)
          const r: Rect = side === 0 ? { x0: core.x1 - 1, x1: core.x1 + depth, z0: cz + shift - wide / 2, z1: cz + shift + wide / 2 }
            : side === 2 ? { x0: core.x0 - depth, x1: core.x0 + 1, z0: cz + shift - wide / 2, z1: cz + shift + wide / 2 }
              : side === 1 ? { x0: cx + shift - wide / 2, x1: cx + shift + wide / 2, z0: core.z1 - 1, z1: core.z1 + depth }
                : { x0: cx + shift - wide / 2, x1: cx + shift + wide / 2, z0: core.z0 - depth, z1: core.z0 + 1 };
          if (hung.some(o => overlaps(o.r, r, 2) && y0 < o.y1 + 8 && y1 > o.y0 - 8)) continue;
          hung.push({ r, y0, y1 });
          place(r, y0, y1, m.style, planOf(m.style, r.x1 - r.x0, r.z1 - r.z0), m.family, rnd() < 0.45 ? 'crown' : 'cap', false, 0);
          i++;
        }
      } else if (form === 'fins') {
        // The shaft narrowed, a blade down each long side of it: longer than it, and taller, one more than the other.
        const along = w >= d, thick = Math.max(9, Math.min(w, d) * range(0.2, 0.26)), over = Math.min(reach, Math.max(w, d) * range(0.12, 0.3));
        const coreTop = m.y1 - Math.min(height * 0.25, range(40, 90));
        const core: Rect = along ? { ...m.rect, z0: m.rect.z0 + thick - 1, z1: m.rect.z1 - thick + 1 } : { ...m.rect, x0: m.rect.x0 + thick - 1, x1: m.rect.x1 - thick + 1 };
        place(core, m.y0, coreTop, m.style, planOf(m.style, core.x1 - core.x0, core.z1 - core.z0), m.family, finalRole, false, 0);
        const tallFirst = rnd() < 0.5;
        [0, 1].forEach(i => {
          const r: Rect = along
            ? { x0: m.rect.x0 - over, x1: m.rect.x1 + over, z0: i ? m.rect.z1 - thick : m.rect.z0, z1: i ? m.rect.z1 : m.rect.z0 + thick }
            : { z0: m.rect.z0 - over, z1: m.rect.z1 + over, x0: i ? m.rect.x1 - thick : m.rect.x0, x1: i ? m.rect.x1 : m.rect.x0 + thick };
          const top = (i === 0) === tallFirst ? m.y1 : m.y1 - (m.y1 - coreTop) * range(0.3, 0.7);
          // (Its top broken, or a crown that keeps within its walls: a rake, a crest; or flat.)
          place(r, m.y0, top, m.style, planOf(m.style, r.x1 - r.x0, r.z1 - r.z0), m.family, rnd() < ruinChance ? 'broken' : rnd() < 0.6 ? 'crown' : 'cap', false, 0);
        });
      } else if (form === 'setback' || form === 'twin' || form === 'gate') {
        // Stepping in as it rises: or, brutalist, out, each tier overhanging the one below.
        // (Many steps on a tall one: a spire.)
        const ziggurat = m.style === 'brutalist' && plan === 'rect' && rnd() < 0.25;
        const steps = ziggurat ? 1 + (height > 400 ? 1 : 0) : Math.max(1, Math.min(5, Math.round(height / range(90, 150))));
        // (As often as not, sheer for more than half its height and all its steps close under the top, each a
        // little in from the last and nearly square on it: a deco spire.)
        const deco = !ziggurat && form === 'setback' && steps >= 2 && rnd() < 0.6, first = range(0.5, 0.64);
        const cuts = deco ? Array.from({ length: steps }, (_, i) => first + ((0.95 - first) * i) / steps)
          : Array.from({ length: steps }, (_, i) => (i + range(0.6, 1.1)) / (steps + 0.6)).sort((a, b) => a - b);
        let r = m.rect, style = m.style, family = m.family, p: Plan | undefined;
        const blocks: { r: Rect; top: number; style?: Style; plan?: Plan; family?: number }[] = [];
        for (let i = 0; i <= steps; i++) {
          blocks.push({ r, top: i < steps ? m.y0 + height * cuts[i] : m.y1, style, plan: p, family });
          const cw = r.x1 - r.x0, cd = r.z1 - r.z0, f = ziggurat ? range(1.1, 1.25) : deco ? range(0.72, 0.84) : steps > 2 ? range(0.64, 0.82) : range(0.6, 0.8);
          const nw2 = Math.max(16, cw * f), nd2 = Math.max(16, cd * f);
          const off = deco ? 0.12 : 0.45, x = (r.x0 + r.x1) / 2 + (rnd() - 0.5) * Math.abs(cw - nw2) * off, z = (r.z0 + r.z1) / 2 + (rnd() - 0.5) * Math.abs(cd - nd2) * off;
          r = rectAt(x, z, nw2, nd2);
          // A sleek top on a brutalist base now and then: the later city built onto the old.
          if (style === 'brutalist' && !ziggurat && rnd() < 0.3) { style = 'scifi'; p = PLANS.scifi[Math.floor(rnd() * PLANS.scifi.length)]; family = rnd() < 0.7 ? Math.floor(rnd() * 2) : 2; }
        }
        stack(blocks);
      } else stack([{ r: m.rect, top: m.y1, family: m.family, plan }]);
    }

    // Authored volumes must stay where drawn. The old modular families
    // still balance their automatically broken sections with bearable().
    const requested = [...(options.cuts ?? []), ...bites];
    const cutters = generated || !tiers.length ? requested : bearable(tiers, requested, takenOf, moveCutter);
    if (cutters.length) this.cut(cutters, first, decks, tierOf, drawn);

    const made: Block[] = [];
    /** Where a tier's walls stand plumb at its rectangle, for whatever's slung from them. */
    const within = (t: Tier, y: number) => y > Math.max(t.y0 + 4, t.plumb0 ?? -Infinity) && y < Math.min(t.y1 - 5, (t.plumb1 ?? Infinity) - 1);
    const tierAt = (m: Mass, y: number) => tiers.find(t => t.mass === m && within(t, y));
    /** Two tiers' walls facing each other across a gap: which way, the gap's two sides, and the stretch of wall they share. */
    const facing = (ta: Tier, tb: Tier, min: number) => {
      const o = meet(ta, tb);
      if (o.x1 - o.x0 >= min && (ta.z1 < tb.z0 || tb.z1 < ta.z0)) return { along: 'z' as const, lo: Math.min(ta.z1, tb.z1), hi: Math.max(ta.z0, tb.z0), mid: (o.x0 + o.x1) / 2, room: o.x1 - o.x0 };
      if (o.z1 - o.z0 >= min && (ta.x1 < tb.x0 || tb.x1 < ta.x0)) return { along: 'x' as const, lo: Math.min(ta.x1, tb.x1), hi: Math.max(ta.x0, tb.x0), mid: (o.z0 + o.z1) / 2, room: o.z1 - o.z0 };
      return undefined;
    };
    const ringed = (a: Mass, b: Mass, y0: number, y1: number) => [...(rings.get(a.building) ?? []), ...(rings.get(b.building) ?? [])].some(h => h > y0 - 8 && h < y1 + 8);
    /** Whatever else is slung across in this stretch (megaspans, then bridges keep clear of them). */
    const slung: { rect: Rect; y0: number; y1: number }[] = [];
    // Optional links need two solid anchors. Keep them away from the
    // removed volumes, including the portions embedded in each tower.
    const voids = generated ? cutters.map(takenOf) : [];
    const clear = (r: Rect, y0: number, y1: number, a: Mass, b: Mass) => !tiers.some(t => t.mass !== a && t.mass !== b && y1 > t.y0 && y0 < t.y1 && overlaps(t, r))
      && !voids.some(o => y1 > o.y0 && y0 < o.y1 && overlaps(o.box, r, 3))
      && !slung.some(o => y1 > o.y0 - 3 && y0 < o.y1 + 3 && overlaps(o.rect, r, 2));

    // Buttresses and corbels: where a block stands on a broader roof, fins brace it down onto the roof; where it
    // hangs out over the block below, brackets come up under it from that block's wall.
    const braced = options.setbacks !== false && !drawn;
    if (braced) for (const lower of [...tiers]) for (const upper of [...tiers]) {
      // (The upper standing on the lower: a cap's tier ends at its parapet's top, a metre over its roof.)
      // (A flared foot braces itself.)
      if (lower === upper || upper.foot || lower.mass !== upper.mass || Math.abs(upper.y0 - lower.y1) > 2.5 || !overlaps(lower, upper, -2)) continue;
      const hU = upper.y1 - upper.y0, hL = lower.y1 - lower.y0;
      // Each of the upper block's four faces: +x, +z, -x, -z (the kind's +z turned to face out).
      for (let f = 0; f < 4; f++) {
        const alongX = f % 2 === 1, sign = f < 2 ? 1 : -1;
        const faceU = f === 0 ? upper.x1 : f === 1 ? upper.z1 : f === 2 ? upper.x0 : upper.z0, faceL = f === 0 ? lower.x1 : f === 1 ? lower.z1 : f === 2 ? lower.x0 : lower.z0;
        const ledge = (faceL - faceU) * sign;
        // The stretch of wall the two share, along the face.
        const a0 = Math.max(alongX ? upper.x0 : upper.z0, alongX ? lower.x0 : lower.z0), a1 = Math.min(alongX ? upper.x1 : upper.z1, alongX ? lower.x1 : lower.z1);
        if (a1 - a0 < 10 || Math.abs(ledge) < 6) continue;
        const up = ledge > 0, wall = up ? faceU : faceL, tallMax = (up ? hU : hL) * 0.6, len = a1 - a0;
        // Fins; or one broad apron leant against the wall; or a pair of slabs.
        const u = rnd(), how = u < 0.34 ? 'fins' : u < 0.72 ? 'apron' : 'slabs';
        const out = Math.min(Math.abs(ledge) - 1, how === 'fins' ? 22 : 30, len * 0.6);
        const tall = Math.min(tallMax, out * (how === 'apron' ? range(1.2, 2) : range(1.7, 2.6)));
        if (out < 5 || tall < 10) continue;
        const thick = how === 'fins' ? Math.max(2.4, Math.min(5, len * 0.09)) : how === 'apron' ? len * range(0.5, 0.8) : len * range(0.22, 0.3);
        const n = how === 'apron' ? 1 : how === 'slabs' ? 2 : len > 44 ? 3 : 2;
        const y = up ? upper.y0 : upper.y0 - tall;
        // (Clear of anything else there: another block of the building, a neighbour.)
        const strip: Rect = alongX
          ? { x0: a0, x1: a1, z0: Math.min(wall, wall + sign * out) + 0.5, z1: Math.max(wall, wall + sign * out) - 0.5 }
          : { z0: a0, z1: a1, x0: Math.min(wall, wall + sign * out) + 0.5, x1: Math.max(wall, wall + sign * out) - 0.5 };
        if (tiers.some(t => t !== lower && t !== upper && t.y0 < y + tall - 1 && t.y1 > y + 1 && overlaps(t, strip))) continue;
        if (!up && masses.some(o => o !== upper.mass && o.y0 < y + tall && o.y1 > y && overlaps(o.rect, strip, 2))) continue;
        const kind = this.find(upper.mass.style, 'rect', up ? 'buttress' : 'corbel', 0, how === 'fins' ? 0 : 0.99);
        const nominal = kinds[kind].size[0], shift = how === 'apron' ? (rnd() - 0.5) * (len - thick) * 0.6 : 0;
        for (let i = 0; i < n; i++) {
          const at = a0 + (len * (i + 0.5)) / n + (n === 2 ? (i ? 1 : -1) * len * 0.08 : 0) + shift;
          const pos: Vec3 = alongX ? [at, y, wall - sign * 0.3] : [wall - sign * 0.3, y, at];
          // (A pair of slabs, not quite alike.)
          const t = tall * (how === 'slabs' && i ? range(0.7, 0.95) : 1);
          sections.push({ kind, pos: up ? pos : [pos[0], upper.y0 - t, pos[2]], scale: [thick / nominal, t / BUTTRESS.tall, (out + 0.3) / BUTTRESS.out], turn: f === 0 ? 1 : f === 1 ? 0 : f === 2 ? 3 : 2, building: upper.building, column: false });
        }
      }
    }

    // Megaspans: girders storeys deep slung between towers facing each other, roofs to land on; some broken off
    // short of the far side, one side or both, ledges over the drop.
    const megaspan = (a: Mass, b: Mass, y: number) => {
      const foot = y - SPAN.deck, ta = tierAt(a, foot + 1), tb = tierAt(b, foot + 1);
      if (!ta || !tb || ta !== tierAt(a, y) || tb !== tierAt(b, y)) return false;
      return sling(ta, tb, y, options.broken ?? 0.5);
    };
    const sling = (ta: Tier, tb: Tier, y: number, brokenChance: number) => {
      const a = ta.mass, b = tb.mass, foot = y - SPAN.deck;
      if (!within(ta, foot + 1) || !within(tb, foot + 1) || !within(ta, y) || !within(tb, y) || ringed(a, b, foot - 4, y)) return false;
      const f = facing(ta, tb, 15);
      if (!f || f.hi - f.lo < 16 || f.hi - f.lo > 90 || f.room < 18) return false;
      const { along, lo, hi, room } = f, gap = hi - lo, width = Math.min(room - 2, range(16, 24));
      const mid = f.mid + (rnd() - 0.5) * (room - width - 1) * 0.5;
      const rectOf = (a0: number, a1: number): Rect => (along === 'x' ? { x0: a0, x1: a1, z0: mid - width / 2, z1: mid + width / 2 } : { x0: mid - width / 2, x1: mid + width / 2, z0: a0, z1: a1 });
      if (!clear(rectOf(lo + 1, hi - 1), foot - 3.5, y + 1, a, b)) return false;
      const style = rnd() < 0.5 ? a.style : b.style;
      // Whole, or a stub from one side or from both, its broken end facing the other.
      const pieces: [number, number, boolean][] = [];
      const broken = rnd() < brokenChance;
      if (!broken) pieces.push([lo - 2, hi + 2, false]);
      else {
        const both = gap > 34 && rnd() < 0.5, keep = () => gap * (both ? range(0.25, 0.38) : range(0.4, 0.62));
        if (both || rnd() < 0.5) pieces.push([lo - 2, lo + keep(), true]);
        if (both || !pieces.length) pieces.push([hi - keep(), hi + 2, true]);
      }
      for (const [a0, a1, cut] of pieces) {
        if (a1 - a0 < 12) continue;
        const kind = this.find(style, 'rect', 'span', 0) + (cut ? 1 : 0);
        // (The broken end's +x in the kind: turned to face the far side.)
        const out = a0 < lo ? 1 : -1, turn = along === 'x' ? (out > 0 ? 0 : 2) : out > 0 ? 3 : 1;
        const c = (a0 + a1) / 2, pos: Vec3 = along === 'x' ? [c, foot, mid] : [mid, foot, c];
        const scale: Vec3 = [(a1 - a0) / SPAN.length, 1, width / SPAN.width];
        const roofs: Block[] = [];
        sections.push({ kind, pos, scale, turn, building: a.building, column: false, roofs });
        for (const dk of kinds[kind].decks) {
          const rr = placeRect(dk.min, dk.max, scale[0], scale[2], turn, pos[0], pos[2]);
          for (const r of subtractRects(rr, tiers.filter(t => t.y0 <= foot + dk.y && t.y1 > foot + dk.y))) {
            if (r.x1 - r.x0 < 3 || r.z1 - r.z0 < 3) continue;
            const block: Block = { kind: 'rock', min: [r.x0, foot, r.z0], max: [r.x1, foot + dk.y, r.z1] };
            roofs.push(block);
            made.push(block);
          }
        }
      }
      slung.push({ rect: rectOf(lo, hi), y0: foot - 3.5, y1: y + 1 });
      return true;
    };
    // Twin shafts laddered together: a megaspan every so often up them, the odd one broken.
    for (const [ta, tb] of ladders) {
      const top = Math.min(ta.y1, tb.y1) - 20;
      for (let y = Math.max(ta.y0, 60) + range(30, 70); y < top; y += range(70, 130)) sling(ta, tb, Math.round(y / FLOOR) * FLOOR + 1.4, 0.25);
    }
    for (let i = 0; i < masses.length; i++) for (let j = i + 1; j < masses.length; j++) {
      const a = masses[i], b = masses[j];
      if (a.building === b.building || overlaps(a.rect, b.rect, 1) || rnd() >= (options.spans ?? 0.4)) continue;
      // (High as they'll go, more often than not: up where she flies, not down in the haze.)
      const top = Math.min(a.y1, b.y1) - 24, bottom = Math.max(110, a.y0 + 24, b.y0 + 24);
      for (let k = 0; k < 6 && top > bottom; k++) if (megaspan(a, b, Math.round((bottom + (top - bottom) * Math.sqrt(rnd())) / FLOOR) * FLOOR + 1.4)) break;
    }

    // Bridges between towers with walls facing across a gap.
    const bridge = (a: Mass, b: Mass, y: number) => {
      const ta = tierAt(a, y), tb = tierAt(b, y);
      if (!ta || !tb || ringed(a, b, y, y)) return false;
      const f = facing(ta, tb, 10);
      if (!f) return false;
      const { along, lo, hi, room } = f;
      let mid = f.mid;
      const gap = hi - lo;
      if (gap < 8 || gap > 110) return false;
      const width = Math.min(room - 3, range(6, 9));
      mid += (rnd() - 0.5) * (room - width - 2) * 0.6;
      // A broken bridge: only a stub out from one side, a ledge over the drop.
      const left = (along === 'x' ? ta.x1 : ta.z1) === lo ? ta : tb;
      const right = left === ta ? tb : ta;
      let a0 = lo - (left.recess ?? 1.5), a1 = hi + (right.recess ?? 1.5);
      if (rnd() < 0.28 && !drawn) {
        const keep = gap * range(0.3, 0.6);
        if (rnd() < 0.5) a1 = lo + keep; else a0 = hi - keep;
      }
      const len = a1 - a0, c = (a0 + a1) / 2;
      const span: Rect = along === 'x' ? { x0: a0 + 2, x1: a1 - 2, z0: mid - width / 2, z1: mid + width / 2 } : { x0: mid - width / 2, x1: mid + width / 2, z0: a0 + 2, z1: a1 - 2 };
      if (!clear(span, y - BRIDGE.height - 1, y + 1, a, b)) return false;
      const kind = this.find(rnd() < 0.5 ? a.style : b.style, 'rect', 'bridge', 0);
      const foot = y - BRIDGE.deck, turn = along === 'x' ? 0 : 1;
      const pos: Vec3 = along === 'x' ? [c, foot, mid] : [mid, foot, c];
      const scale: Vec3 = [len / BRIDGE.length, 1, width / BRIDGE.width];
      const dk = kinds[kind].decks[0], rr = placeRect(dk.min, dk.max, scale[0], scale[2], turn, pos[0], pos[2]);
      const block: Block = { kind: 'rock', min: [rr.x0, foot - 0.5, rr.z0], max: [rr.x1, y, rr.z1] };
      sections.push({ kind, pos, scale, turn, building: a.building, column: false, roofs: [block] });
      made.push(block);
      slung.push({ rect: span, y0: foot - 0.5, y1: y + 1 });
      return true;
    };
    for (let i = 0; i < masses.length; i++) for (let j = i + 1; j < masses.length; j++) {
      const a = masses[i], b = masses[j];
      if (a.building === b.building || overlaps(a.rect, b.rect, 1)) continue;
      const want = options.bridges ?? (rnd() < 0.7 ? 1 + Math.floor(rnd() * 3) : 0);
      const top = Math.min(a.y1, b.y1) - 30, bottom = Math.max(30, a.y0 + 20, b.y0 + 20);
      const heights: number[] = [];
      for (let k = 0; k < want * 4 && heights.length < want && top > bottom; k++) {
        const y = range(bottom, top);
        if (heights.some(h => Math.abs(h - y) < 36)) continue;
        if (bridge(a, b, y)) heights.push(y);
      }
    }

    // Each floor less whatever stands on it.
    for (const dk of decks) {
      const holes = tiers.filter(t => t !== dk.tier && t.y0 <= dk.y + 0.5 && t.y1 > dk.y + 1).map(t => (t.foot && dk.y < t.y0 + 4 ? t.foot : t));
      for (const r of subtractRects(dk.rect, holes)) {
        if (r.x1 - r.x0 < 3 || r.z1 - r.z0 < 3) continue;
        // (A hair inside, so neighbouring bays' blocks don't read as standing on one another.)
        const e = 0.05;
        const block: Block = { kind: 'rock', min: [r.x0 + e, dk.floor, r.z0 + e], max: [r.x1 - e, dk.y, r.z1 - e] };
        (sections[dk.section].roofs ??= []).push(block);
        made.unshift(block);
      }
    }
    made.push(...shells);
    this.blocks.push(...made);
    return made;
  }
}

// ----------------------------------------------------------------------------------------------------------------
// The city: clusters of boxes, each handed to the generator.

export interface RuinLayoutOptions extends RuinCityOptions {
  /** How far out from the middle the towers go (m). */
  half: number;
  /** In play, extend the scatter to this distance around the lookout. */
  playHalf?: number;
  /** Chance to use a procedural design. Defaults to 1. Set to 0 for the older modular families. */
  kit?: number;
  /** The landmark tower at the origin. */
  launch: { size: number; top: number };
  /** How many clusters of towers to scatter round the districts (default 210). */
  clusters?: number;
  /** How many stumps near the cloud tops between them (default 90). */
  stubs?: number;
  /** How many cutters to lay across pairs of towers as battle damage (default 6). */
  blasts?: number;
  /**
   * Districts laid out on purpose (cityPlan.ts) round the launch tower, one off each side of it, each with its
   * landmark nearest the tower and its avenue running away from it, before the clusters are scattered round them
   * (default 0).
   */
  districts?: number;
  /** How much taller than planned a district is built (default 1.5: so its landmark is up near the launch tower's top). */
  districtScale?: number;
}

/** A box from a footprint's middle and size and its foot and top. */
const box = (x: number, z: number, w: number, d: number, y0: number, y1: number): RuinBox => ({ min: [x - w / 2, y0, z - d / 2], max: [x + w / 2, y1, z + d / 2] });
const rectOf = (b: RuinBox): Rect => ({ x0: b.min[0], z0: b.min[2], x1: b.max[0], z1: b.max[2] });

/** Finish the whole lot before turning it. This keeps cuts and
 * their anchors in the same space. The physics uses the turned
 * triangles. The simpler roof rectangles must stay inside those decks. */
function placeLot(city: RuinCity, lot: Lot) {
  const first = city.sections.length, start = city.buildings.length;
  const floors = city.add(lot.seed, lot.boxes, {
    form: 'kit', style: lot.style, bridges: 0, spans: 0,
    breaches: lot.damage, ruined: lot.damage * 0.7,
  });
  const c = Math.cos(lot.angle), s = Math.sin(lot.angle);
  const turn = (x: number, z: number): P => [c * x + s * (z + lot.radius), c * (z + lot.radius) - s * x];
  for (const b of city.buildings.slice(start)) [b.x, b.z] = turn(b.x, b.z);
  for (const section of city.sections.slice(first)) {
    [section.pos[0], section.pos[2]] = turn(section.pos[0], section.pos[2]);
    section.turn += lot.angle * 2 / Math.PI;
  }
  for (const b of floors) turnDeck(b, lot.angle, lot.radius);
  return floors;
}

/** Project the bounds back onto the deck's own axes and shrink until
 * even the corners of a long, narrow walkway fit inside. */
function turnDeck(b: Block, angle: number, radius: number) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const a = (b.min[0] + b.max[0]) / 2, t = radius + (b.min[2] + b.max[2]) / 2;
  const x = c * a + s * t, z = c * t - s * a;
  const w = (b.max[0] - b.min[0]) / 2, d = (b.max[2] - b.min[2]) / 2;
  const u = Math.abs(c), v = Math.abs(s), dx = u * w + v * d, dz = v * w + u * d;
  const fit = Math.min(w / (u * dx + v * dz), d / (v * dx + u * dz));
  b.min[0] = x - dx * fit; b.min[2] = z - dz * fit;
  b.max[0] = x + dx * fit; b.max[2] = z + dz * fit;
}

interface OutlyingLot { first: number; count: number; x: number; z: number; r: number }

/** Thin entire lots, including their landing decks. Count a
 * damaged building once even if several storeys have separate fractures. */
function spaceOutskirts(city: RuinCity, lots: OutlyingLot[], site: ReturnType<typeof lookoutSite>, seed: number, edge: number) {
  const { buildings, sections, kinds } = city;
  const damaged = new Set<number>(), designs = new Map<number, number>();
  for (const s of sections) {
    const k = kinds[s.kind];
    if (!s.column || k.role !== 'block') continue;
    if (k.cuts?.length) damaged.add(s.building);
    designs.set(s.building, k.seed);
  }
  const jitter = rng(seed ^ 0xfab7);
  const ranked = lots.map(lot => {
    const ids = Array.from({ length: lot.count }, (_, i) => lot.first + i);
    return { ...lot, ids, hits: ids.filter(id => damaged.has(id)).length, score: jitter() * 180 };
  });
  // Give close repetitions first priority for removal. Keep the launch
  // roof and the whole capital, whose avenues and stairs depend on it.
  for (const [i, a] of ranked.entries()) {
    for (let j = 0; j < i; j++) {
      const b = ranked[j];
      const d2 = (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
      if (d2 > 1400 ** 2) continue;
      const gap = Math.sqrt(d2) - a.r - b.r;
      const repeated = a.ids.some(id => b.ids.some(other => designs.get(id) === designs.get(other)));
      a.score += Math.max(0, 260 - gap);
      if (repeated) a.score += Math.max(0, 1200 - gap);
    }
  }
  const target = Math.round(buildings.length * 0.7);
  let remove = buildings.length - target, hits = damaged.size - Math.round(target * 0.6);
  const omit = new Set<RuinBuilding>();
  for (const lot of ranked.sort((a, b) => b.score - a.score)) {
    if (lot.ids.includes(site.building) || lot.count > remove) continue;
    if (lot.hits > Math.max(0, hits) || lot.count - lot.hits > Math.max(0, remove - hits)) continue;
    for (const i of lot.ids) omit.add(buildings[i]);
    remove -= lot.count;
    hits -= lot.hits;
    if (!remove) break;
  }
  // Relieve local crowds in the surviving scatter. Visibility above the
  // clouds matters: a patch of short roofs still needs taller landmarks.
  // Compare continuous distances, never snap a lot to a cell or grid.
  const active = ranked.filter(lot => !omit.has(buildings[lot.first]));
  const heights = active.map(t => Math.max(...t.ids.map(i => buildings[i].top)));
  const layouts = buildings.map(() => [] as RuinSection[]);
  for (const p of sections) layouts[p.building].push(p);
  const random = rng(seed ^ 0x34eb1), bearing = site.yaw + FIRST_CLIMB;
  const s = Math.sin(bearing), c = Math.cos(bearing);
  function pressure(i: number, x: number, z: number) {
    const lot = active[i], a = x - site.x, b = z - site.z;
    if (Math.hypot(x, z) < CITY_RADIUS + WALL_CLEARANCE + lot.r) return Infinity;
    // Keep the low bend of the first ribbon clear of the scatter.
    const forward = a * s + b * c, across = a * c - b * s;
    if (forward > -lot.r && forward < 610 + lot.r && Math.abs(across) < 185 + lot.r) return Infinity;
    let value = 0;
    for (let j = 0; j < active.length; j++) {
      const other = active[j];
      if (j === i || Math.abs(x - other.x) > 1100 || Math.abs(z - other.z) > 1100) continue;
      const d2 = (x - other.x) ** 2 + (z - other.z) ** 2;
      if (d2 > 1100 ** 2) continue;
      const d = Math.sqrt(d2);
      if (d < lot.r + other.r + 90) return Infinity;
      const same = (heights[i] > 180) === (heights[j] > 180);
      const close = Math.max(0, 1 - d / 560);
      value += (0.7 + 0.3 * other.count) * (close * close * 6 + (same ? 2.5 : 0.7) * (1 - d / 1100) ** 2);
      if (lot.ids.some(id => other.ids.some(k => designs.get(id) === designs.get(k)))) value += 6 * (1 - d / 1100);
    }
    return value;
  }
  for (const [i, lot] of active.entries()) {
    if (lot.ids.includes(site.building)) continue;
    let best = pressure(i, lot.x, lot.z), tx = lot.x, tz = lot.z;
    // Leave the surrounding vista in place except where a building
    // intersects the approach. Elsewhere only move for a clear gain.
    if (Number.isFinite(best) && Math.hypot(lot.x - site.x, lot.z - site.z) < 1200) continue;
    const limit = edge - lot.r;
    best *= 0.79;
    for (let k = 0; k < 14; k++) {
      const x = site.x + (random() * 2 - 1) * limit, z = site.z + (random() * 2 - 1) * limit;
      if (Math.hypot(x - site.x, z - site.z) < 900) continue;
      const score = pressure(i, x, z);
      if (score < best) { best = score; tx = x; tz = z; }
    }
    if (tx === lot.x && tz === lot.z) continue;
    const dx = tx - lot.x, dz = tz - lot.z;
    lot.x = tx; lot.z = tz;
    const shift = (v: Vec3) => { v[0] += dx; v[2] += dz; };
    for (const id of lot.ids) {
      buildings[id].x += dx;
      buildings[id].z += dz;
      for (const p of layouts[id]) {
        shift(p.pos);
        for (const floor of p.roofs ?? []) { shift(floor.min); shift(floor.max); }
      }
    }
  }
  const host = buildings[site.building];
  const kept = keepRuins({ buildings, sections, kinds }, b => !omit.has(b));
  buildings.splice(0, buildings.length, ...kept.plan.buildings);
  sections.splice(0, sections.length, ...kept.plan.sections);
  city.blocks.splice(0, city.blocks.length, ...kept.blocks);
  site.building = buildings.indexOf(host);
}

export function layoutRuins(seed: number, o: RuinLayoutOptions) {
  const rnd = rng(seed * 977 + 13);
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const city = new RuinCity({ ...o, paletteSeed: seed });
  const F = o.floor;

  // The optional avenue studies and the old modular lineup keep their
  // own centres. In play, leave a clear circuit outside the last wall.
  const limit = Math.min(CITY_RADIUS, o.half * 0.6);
  const radius = o.districts || o.kit === 0 || o.clusters === 0 || limit < 48 * o.launch.size ? 0 : limit;
  city.launchTower(o.launch.size, o.launch.top, radius > 0);
  if (radius) for (const lot of cityRings(seed, radius, o)) placeLot(city, lot);
  const inside = (x: number, z: number, reach: number) => radius > 0 && Math.hypot(x, z) < radius + WALL_CLEARANCE + reach;
  const placed: { x: number; z: number; r: number }[] = [];

  // The districts: one off each side of the launch tower, its landmark's end 400 m out, its avenue running on away.
  for (let i = 0; i < Math.min(4, o.districts ?? 0); i++) {
    const d = planDistrict(seed * 31 + i + 1, { blocks: 3 + (i % 2), rows: i % 2 ? 2 : 1 }), k = o.districtScale ?? 1.5;
    const end = Math.max(...d.blocks.map(b => b.max[2]));
    // (Outward from the tower: +z, +x, -z, -x. Its head, +z in its own plan, turned to face the tower.)
    const [ux, uz] = [[0, 1], [1, 0], [0, -1], [-1, 0]][i];
    const turn = (x: number, z: number): [number, number] => {
      const dz = z - end, wx = i === 0 ? -x : i === 1 ? -dz : i === 2 ? x : dz, wz = i === 0 ? -dz : i === 1 ? x : i === 2 ? dz : -x;
      return [wx + ux * 400, wz + uz * 400];
    };
    const y = (v: number) => o.cloud + Math.round(v * k / FLOOR) * FLOOR;
    const blocks = d.blocks.map((b): RuinBox => {
      const [ax, az] = turn(b.min[0], b.min[2]), [bx, bz] = turn(b.max[0], b.max[2]);
      return { min: [Math.min(ax, bx), b.min[1] > 0 ? y(b.min[1]) : F, Math.min(az, bz)], max: [Math.max(ax, bx), y(b.max[1]), Math.max(az, bz)], ...(b.style ? { style: b.style } : {}) };
    });
    const cuts = d.cuts.map((c): RuinPrism => ({ poly: c.poly.map(([x, z]) => turn(x, z)), y0: y(c.y0), y1: y(c.y1) }));
    city.add(seed * 7000 + i + 1, blocks, { asDrawn: true, cuts, breaches: 0.12, ruined: 0.1, spans: 0, bridges: 0 });
    const xs = blocks.flatMap(b => [b.min[0], b.max[0]]), zs = blocks.flatMap(b => [b.min[2], b.max[2]]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    placed.push({ x: cx, z: cz, r: Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2 });
  }

  const lead = () => {
    const u = rnd();
    return u < 0.32 ? 260 + 640 * rnd() ** 1.6 : u < 0.68 ? 110 + 150 * rnd() : 25 + 85 * rnd();
  };
  /** How much broader than a low tower a tower of this height is: the tallest are megastructures, not needles. */
  const girth = (top: number) => 1 + 1.3 * Math.min(1, Math.max(0, (top - 120) / 650));
  let tall = 0;
  /** A footprint for a tower about `tall` high: mostly squarish, sometimes a long slab. */
  const foot = (k = 1): [number, number] => {
    const g = girth(tall) * k;
    // (Broad: megastructures a fifth to a tenth as wide as they're tall, not needles.)
    if (rnd() < 0.2) return rnd() < 0.5 ? [range(64, 100) * Math.sqrt(g), range(22, 32) * g] : [range(22, 32) * g, range(64, 100) * Math.sqrt(g)];
    const a = range(32, 60) * g;
    return [a, a * range(0.8, 1.25)];
  };

  type Draft = { boxes: RuinBox[]; bridges?: number; cuts?: RuinBox[] };
  /**
   * Battle damage: a cutter laid across two towers of a cluster facing each other, biting a chunk out of each a few
   * storeys tall (a fight that blew through both). Each one cut makes kinds of its own, so only a few in a city.
   */
  let blasts = o.blasts ?? 6;
  const scar = (boxes: RuinBox[]): RuinBox[] | undefined => {
    if (blasts <= 0 || boxes.length < 2 || rnd() > 0.5) return undefined;
    const [a, b] = boxes, ra = rectOf(a), rb = rectOf(b);
    const top = Math.min(a.max[1], b.max[1]) - 36, bottom = Math.max(o.cloud + 40, a.min[1] + 20, b.min[1] + 20);
    if (top - bottom < 30) return undefined;
    const ax = Math.abs((ra.x0 + ra.x1) - (rb.x0 + rb.x1)) > Math.abs((ra.z0 + ra.z1) - (rb.z0 + rb.z1));
    // (Across the gap along the axis they're apart on, reaching a third of the way into each.)
    const lo = ax ? Math.min(ra.x1, rb.x1) : Math.min(ra.z1, rb.z1), hi = ax ? Math.max(ra.x0, rb.x0) : Math.max(ra.z0, rb.z0);
    const ia = ax ? (ra.x1 - ra.x0) : (ra.z1 - ra.z0), ib = ax ? (rb.x1 - rb.x0) : (rb.z1 - rb.z0);
    const from = Math.min(lo, hi) - Math.min(ia, ib) * range(0.25, 0.45), to = Math.max(lo, hi) + Math.min(ia, ib) * range(0.25, 0.45);
    const m = ax ? meet({ ...ra, x0: -1e9, x1: 1e9 }, { ...rb, x0: -1e9, x1: 1e9 }) : meet({ ...ra, z0: -1e9, z1: 1e9 }, { ...rb, z0: -1e9, z1: 1e9 });
    const c0 = ax ? m.z0 : m.x0, c1 = ax ? m.z1 : m.x1;
    if (c1 - c0 < 14) return undefined;
    const wide = Math.min(c1 - c0 - 4, range(12, 22)), mid = c0 + 2 + wide / 2 + rnd() * (c1 - c0 - 4 - wide), y = range(bottom, top), tall = range(12, 26);
    blasts--;
    return [ax ? { min: [from, y, mid - wide / 2], max: [to, y + tall, mid + wide / 2] } : { min: [mid - wide / 2, y, from], max: [mid + wide / 2, y + tall, to] }];
  };
  function draft(kind: string, cx: number, cz: number): Draft {
    const L = lead(), boxes: RuinBox[] = [];
    tall = L;
    const ax = rnd() < 0.5;
    // (Along the cluster's axis: x, or z.)
    const at = (t: number, s = 0): [number, number] => (ax ? [cx + t, cz + s] : [cx + s, cz + t]);
    const wd = (along: number, across: number): [number, number] => (ax ? [along, across] : [across, along]);
    switch (kind) {
      case 'twins': {
        const [wa, da] = foot(), [wb, db] = foot();
        const sa = ax ? wa : da, sb = ax ? wb : db, gap = range(24, 62);
        boxes.push(box(...at(-(sb + gap) / 2), wa, da, F, L), box(...at((sa + gap) / 2), wb, db, F, L * range(0.55, 1)));
        return { boxes, cuts: scar(boxes) };
      }
      case 'canyon': {
        // Long slabs side by side across their long sides.
        const n = 2 + (rnd() < 0.4 ? 1 : 0), sizes = Array.from({ length: n }, () => [range(62, 94), range(20, 30)]);
        const gaps = Array.from({ length: n - 1 }, () => range(26, 46));
        let t = -(sizes.reduce((s, [, sh]) => s + sh, 0) + gaps.reduce((s, g) => s + g, 0)) / 2;
        sizes.forEach(([long, short], i) => {
          boxes.push(box(...at(0, t + short / 2), ...wd(long, short), F, L * range(0.55, 1)));
          t += short + (gaps[i] ?? 0);
        });
        return { boxes, cuts: scar(boxes) };
      }
      case 'podium': {
        // A broad, low block with towers standing on it: its roof an arena between them.
        const P = Math.max(25, Math.min(130, L * 0.22)), W = range(76, 116), D = range(70, 100);
        boxes.push(box(cx, cz, W, D, F, P));
        const placed: Rect[] = [];
        for (let tries = 0; tries < 40 && placed.length < 3; tries++) {
          const [w, d] = foot(0.8);
          if (Math.max(w, d) > 0.6 * Math.min(W, D) + 20) continue;
          const b = box(cx + (rnd() - 0.5) * (W - w - 8), cz + (rnd() - 0.5) * (D - d - 8), w, d, P, P + (L - P) * range(0.45, 1));
          if (placed.some(p => overlaps(p, rectOf(b), 16))) continue;
          placed.push(rectOf(b));
          boxes.push(b);
        }
        break;
      }
      case 'stack': {
        // Blocks piled up, each on the last, some hanging out over the one below.
        if (L < 150) { boxes.push(box(cx, cz, ...foot(), F, L)); break; }
        let [w, d] = foot(1.1), x = cx, z = cz, y = F;
        const n = 2 + Math.floor(rnd() * 2);
        const tops = Array.from({ length: n - 1 }, () => range(0.3, 0.85)).sort((a, b) => a - b).map(f => o.cloud + (L - o.cloud) * f);
        tops.push(L);
        for (const top of tops) {
          if (top - y < 20) continue;
          boxes.push(box(x, z, w, d, y, top));
          y = top;
          const nw = Math.max(16, w * range(0.55, 1.05)), nd = Math.max(16, d * range(0.55, 1.05));
          x += (rnd() - 0.5) * Math.min(w, nw) * 0.5; z += (rnd() - 0.5) * Math.min(d, nd) * 0.5;
          w = nw; d = nd;
        }
        break;
      }
      case 'fused': {
        // Driven into one another: a fifth to a half of the smaller inside the larger, and off to one side.
        const [wa, da] = foot(), [wb, db] = foot();
        const sa = ax ? wa : da, sb = ax ? wb : db;
        boxes.push(box(cx, cz, wa, da, F, L));
        boxes.push(box(...at(sa / 2 + sb / 2 - Math.min(sa, sb) * range(0.2, 0.5), (rnd() - 0.5) * (ax ? da : wa) * 0.5), wb, db, F, L * range(0.35, 1.15)));
        if (rnd() < 0.4) {
          const [wc, dc] = foot(0.8), sc = ax ? wc : dc;
          boxes.push(box(...at(-(sa / 2 + sc / 2) + Math.min(sa, sc) * range(0.2, 0.4)), wc, dc, F, L * range(0.3, 0.7)));
        }
        break;
      }
      case 'grove': {
        // Slender towers close together: somewhere to fight among.
        const placed: Rect[] = [], n = 3 + Math.floor(rnd() * 3);
        for (let tries = 0; tries < 60 && placed.length < n; tries++) {
          const a = rnd() * Math.PI * 2, r = range(10, 62), s = range(20, 34) * Math.sqrt(girth(L));
          const b = box(cx + Math.cos(a) * r, cz + Math.sin(a) * r, s, s * range(0.85, 1.2), F, L * range(0.5, 1.1));
          if (placed.some(p => overlaps(p, rectOf(b), 18))) continue;
          placed.push(rectOf(b));
          boxes.push(b);
        }
        return { boxes, bridges: rnd() < 0.5 ? 1 : 0, cuts: scar(boxes) };
      }
      case 'split': {
        // One tower broken down one side by a collapse: two halves at very different heights.
        const [w, d] = foot(1.15), half = (ax ? w : d) / 2;
        const [hw, hd] = wd(half + 0.4, ax ? d : w);
        boxes.push(box(...at(-half / 2), hw, hd, F, L), box(...at(half / 2), hw, hd, F, L * range(0.35, 0.72)));
        break;
      }
      default: {
        const [w, d] = foot();
        boxes.push(box(cx, cz, w, d, F, L));
      }
    }
    return { boxes };
  }

  const reach = (boxes: RuinBox[], cx: number, cz: number) => boxes.reduce((r, b) => Math.max(r, Math.hypot(Math.max(Math.abs(b.min[0] - cx), Math.abs(b.max[0] - cx)), Math.max(Math.abs(b.min[2] - cz), Math.abs(b.max[2] - cz)))), 0);
  const KINDS: [string, number][] = [['solo', 0.24], ['twins', 0.17], ['canyon', 0.1], ['podium', 0.12], ['stack', 0.1], ['fused', 0.12], ['grove', 0.08], ['split', 0.07]];
  const pick = () => { let u = rnd(); for (const [k, w] of KINDS) { if ((u -= w) < 0) return k; } return 'solo'; };
  // Keep each group together, including cuts and landing decks.
  // The outer reaches instance the same meshes with fresh neighbours and
  // rooftop equipment, without generating a second set of unique models.
  const lots: OutlyingLot[] = [];
  const groups: { x: number; z: number; r: number; place: (x: number, z: number) => void }[] = [];
  function scatter(key: number, cx: number, cz: number, r: number, boxes: RuinBox[], options: RuinBuildOptions) {
    const first = city.buildings.length, start = city.sections.length;
    const blocks = city.add(key, boxes, o.playHalf ? { ...options, bridges: 0, spans: 0 } : options);
    if (!o.playHalf || city.sections.length === start) return;
    const buildings = city.buildings.slice(first), sections = city.sections.slice(start);
    lots.push({ first, count: buildings.length, x: cx, z: cz, r });
    groups.push({ x: cx, z: cz, r, place(x, z) {
      lots.push({ first: city.buildings.length, count: buildings.length, x, z, r });
      const dx = x - cx, dz = z - cz;
      const shift = ([a, h, b]: Vec3): Vec3 => [a + dx, h, b + dz];
      const offset = city.buildings.length - first, index = city.sections.length - start;
      const floors = new Map<Block, Block>();
      for (const b of blocks) {
        const copy = { ...b, min: shift(b.min), max: shift(b.max) };
        floors.set(b, copy);
        city.blocks.push(copy);
      }
      for (const b of buildings) city.buildings.push({ ...b, x: b.x + dx, z: b.z + dz });
      for (const s of sections) city.sections.push({
        ...s, pos: shift(s.pos), building: s.building + offset,
        above: s.above === undefined ? undefined : s.above + index,
        roofs: s.roofs?.map(b => floors.get(b)!),
      });
    } });
  }
  // The same spacing and mix of clusters and low stumps apply on both
  // sides of the original district boundary.
  const gap = 110, stumpGap = 90;
  const want = o.clusters ?? 210;
  for (let attempt = 0, n = 0; attempt < 6000 && n < want; attempt++) {
    const cx = range(-o.half, o.half), cz = range(-o.half, o.half);
    const d = draft(pick(), cx, cz);
    const r = reach(d.boxes, cx, cz);
    if (!d.boxes.length || Math.hypot(cx, cz) < 340 + r) continue;
    // (Open air between the clusters: enough to fly through at speed, not so much the city thins out.)
    if (placed.some(p => Math.hypot(p.x - cx, p.z - cz) < p.r + r + gap)) continue;
    placed.push({ x: cx, z: cz, r });
    // Consume the same scatter slots, including their seeds, so the
    // countryside beyond the new city keeps its existing landmarks.
    if (inside(cx, cz, r)) { n++; continue; }
    scatter(seed * 1000 + n + 1, cx, cz, r, d.boxes, { ...(radius ? { breaches: 0.46, ruined: 0.3 } : {}), ...(d.bridges !== undefined ? { bridges: d.bridges } : {}), ...(d.cuts ? { cuts: d.cuts } : {}), ...(o.kit !== undefined ? { kit: o.kit } : {}) });
    n++;
  }
  // Stumps near the cloud tops between the clusters: somewhere low to land.
  const stubs = o.stubs ?? 90, clusterEnd = groups.length;
  for (let attempt = 0, n = 0; attempt < 3000 && n < stubs; attempt++) {
    const cx = range(-o.half, o.half), cz = range(-o.half, o.half);
    const s = range(18, 34), b = box(cx, cz, s, s * range(0.8, 1.25), F, range(18, 85));
    const r = reach([b], cx, cz);
    if (Math.hypot(cx, cz) < 380 + r || placed.some(q => Math.hypot(q.x - cx, q.z - cz) < q.r + r + stumpGap)) continue;
    placed.push({ x: cx, z: cz, r });
    if (inside(cx, cz, r)) { n++; continue; }
    scatter(seed * 5000 + n + 1, cx, cz, r, [b], { ...(o.playHalf ? { breaches: 0.38, ruined: 0.29 } : {}), ...(o.kit !== undefined ? { kit: o.kit } : {}) });
    n++;
  }
  const edge = o.playHalf;
  if (!edge) return { plan: city.plan, blocks: city.blocks };

  const site = lookoutSite(city);
  const extraArea = (edge / o.half) ** 2 - 1;
  const extend = (pool: typeof groups, density: number, spacing: number) => {
    if (!pool.length) return;
    const count = Math.round(density * extraArea);
    for (let attempt = 0, n = 0; attempt < count * 30 && n < count; attempt++) {
      const group = pool[Math.floor(rnd() * pool.length)], r = group.r;
      const x = site.x + range(r - edge, edge - r), z = site.z + range(r - edge, edge - r);
      if (Math.max(Math.abs(x), Math.abs(z)) < o.half || Math.hypot(x - group.x, z - group.z) < 2200) continue;
      if (placed.some(p => (x - p.x) ** 2 + (z - p.z) ** 2 < (r + p.r + spacing) ** 2)) continue;
      group.place(x, z);
      placed.push({ x, z, r });
      n++;
    }
  };
  extend(groups.slice(0, clusterEnd), want, gap);
  extend(groups.slice(clusterEnd), stubs, stumpGap);
  spaceOutskirts(city, lots, site, seed, edge);
  taperLookout(city, site);
  const horizon = composeTowers(city, seed, site.building, CITY_RADIUS);

  const { plan, blocks } = city;
  plan.horizon = horizon;
  const spawn = roofSpawn(plan, site);
  // Move the whole layout together. Section roofs reference these same
  // blocks, and model geometry and deck definitions stay in local space.
  const [x, , z] = spawn.pos;
  const move = (p: Vec3) => { p[0] -= x; p[2] -= z; };
  for (const b of plan.buildings) { b.x -= x; b.z -= z; }
  for (const s of plan.sections) move(s.pos);
  for (const b of blocks) { move(b.min); move(b.max); }
  for (const roof of plan.roofSites!) {
    move(roof.centre);
    for (const p of roof.props) move(p.foot);
  }
  move(spawn.pos);
  return { plan, blocks, spawn };
}

/** Every family in a row, each with each of its tops, near the launch tower: to see the kit at a glance. */
export function layoutLineup(seed: number, o: RuinLayoutOptions): { plan: RuinPlan; blocks: Block[] } {
  const city = new RuinCity(o);
  city.launchTower(o.launch.size, o.launch.top);
  let x = -620, n = 1;
  for (const style of ['brutalist', 'scifi'] as Style[]) for (const plan of PLANS[style]) SYSTEMS[plan].forEach((system, family) => {
    const [w, d] = NOMINAL[plan];
    [...CROWNS[system], 'broken' as const].forEach((top, row) => {
      const z = 330 + row * 120;
      city.add(seed + n++, [box(x, z, w * 1.1, d * 1.1, o.floor, 330 - row * 40)], { style, plan, family, top, setbacks: false, lobby: true, breaches: 0.3 });
    });
    // And one blasted wherever it can be.
    city.add(seed + n++, [box(x, 330 + CROWNS[system].length * 120 + 120, w * 1.1, d * 1.1, o.floor, 300)], { style, plan, family, top: 'broken', setbacks: false, lobby: false, breaches: 1 });
    x += plan === 'wide' ? 150 : plan === 'slab' ? 110 : 80;
  });
  // Cutters laid over plain towers, to see what they take out: a corner chunk, a hole right through, a slice off a
  // face, and one across a pair of towers.
  const demo: [Style, Plan, number, (x: number, z: number) => RuinBox[]][] = [
    ['brutalist', 'rect', 1, (x, z) => [box(x + 14, z + 12, 22, 20, 200, 232), box(x, z, 12, 60, 120, 140)]],
    ['brutalist', 'slab', 1, (x, z) => [box(x - 18, z + 10, 22, 18, 180, 220), box(x + 20, z, 14, 40, 110, 126)]],
    ['scifi', 'chamfer', 0, (x, z) => [box(x - 14, z, 16, 50, 170, 210), box(x + 12, z - 12, 18, 16, 120, 150)]],
  ];
  demo.forEach(([style, plan, family, cutters], i) => {
    const [w, d] = NOMINAL[plan], z = 330 + i * 120;
    city.add(seed + n++, [box(x, z, w * 1.1, d * 1.1, o.floor, 300)], { style, plan, family, top: 'broken', setbacks: false, lobby: false, breaches: 0, cuts: cutters(x, z) });
  });
  city.add(seed + n++, [box(x, 330 + 3 * 120, 34, 30, o.floor, 300), box(x + 60, 330 + 3 * 120, 34, 30, o.floor, 280)],
    { style: 'brutalist', plan: 'rect', family: 1, setbacks: false, lobby: false, breaches: 0, bridges: 0, cuts: [box(x + 30, 330 + 3 * 120, 60, 14, 150, 176)] });
  // Battle damage, big: a corner chunk, a bite out of a face and a hole right through, on towers of each family.
  const wrecks: [Style, Plan, number][] = [['brutalist', 'rect', 1], ['brutalist', 'rect', 0], ['scifi', 'chamfer', 0], ['scifi', 'chamfer', 1], ['brutalist', 'slab', 1], ['scifi', 'chamfer', 2]];
  wrecks.forEach(([style, plan, family], i) => {
    const wx = -450 + i * 170, wz = -1000, [w, d] = plan === 'slab' ? [96, 34] : [60, 52];
    city.add(seed + n++, [box(wx, wz, w, d, o.floor, 400)], { style, plan, family, form: 'shaft', lobby: false, breaches: 0, spans: 0, cuts: [
      box(wx - w * 0.37, wz - d * 0.38, w * 0.6, d * 0.65, 250, 322),
      box(wx + w * 0.1, wz - d * 0.46, w * 0.5, d * 0.54, 146, 206),
      ...(i % 2 ? [box(wx + w * 0.16, wz, w * 0.36, d * 1.6, 80, 112)] : []),
    ] });
  });
  // Sheared tops: one of each family, behind the wrecks.
  let si = 0;
  for (const style of ['brutalist', 'scifi'] as Style[]) for (const plan of PLANS[style]) SYSTEMS[plan].forEach((_, family) => {
    const [w, d] = NOMINAL[plan];
    city.add(seed + n++, [box(-560 + si++ * 150, -1250, w * 1.4, d * 1.4, o.floor, 300 + (si % 3) * 40)], { style, plan, family, form: 'shaft', top: 'broken', sheared: 1, lobby: false, breaches: 0.3, spans: 0, bridges: 0 });
  });
  // The same authored envelope, eight seeds.
  for (let i = 0; i < 8; i++) {
    city.add(seed + n++, [box(-490 + i * 140, -1500, 62, 48, o.floor, 280)], { form: 'kit', breaches: 0, ruined: 0 });
  }
  // Each form, a row of brutalist and a row of sleek, south of the launch tower.
  (['brutalist', 'scifi'] as Style[]).forEach((style, row) => FORMS.forEach((form, i) => {
    city.add(seed + n++, [box(-520 + i * 190, -420 - row * 220, 46, 40, o.floor, 480)], { style, form, breaches: 0.25, batter: 1 });
  }));
  return { plan: city.plan, blocks: city.blocks };
}

/** Only the buildings kept, with their sections and blocks (the rogues' gallery clears its middle). */
export function keepRuins(plan: RuinPlan, keep: (b: RuinBuilding) => boolean): { plan: RuinPlan; blocks: Block[] } {
  const map = new Map<number, number>(), buildings: RuinBuilding[] = [];
  plan.buildings.forEach((b, i) => { if (keep(b)) { map.set(i, buildings.length); buildings.push(b); } });
  const kept = plan.sections.map((s, i) => [s, i] as const).filter(([s]) => map.has(s.building));
  const index = new Map(kept.map(([, i], j) => [i, j]));
  const sections = kept.map(([s]) => ({ ...s, building: map.get(s.building)!, above: s.above !== undefined ? index.get(s.above) : undefined }));
  return { plan: { kinds: plan.kinds, sections, buildings }, blocks: sections.flatMap(s => s.roofs ?? []) };
}
