/**
 * soar: the rogues' gallery. One high platform in the middle, where she starts, and a platform of enemies
 * right beside it on each of its four sides, a different kind on each: the mech straight ahead, the marksmen,
 * the regular soldiers with every weapon they carry, and the pair with a jetpack. A ramp runs down to each.
 * Between the mech's side and the jetpack pair's stands a tower with nothing leading to it: the spider tank's,
 * which has no need of a deck. It starts on the tower's wall, and has the wall, the roof, and a block on the roof
 * to go up, over and round.
 * The middle stands high enough that from its middle none of them sees her: she walks to an edge to pick a
 * fight with that side. The game is the city's own (main.ts), with this world in place of the city's and these
 * crews in place of the scattered ones.
 *
 * Any of them can be had again, or had alone: a row of buttons under the legend (and the number keys) puts one
 * more of a kind on its own platform, and one takes every enemy away (SPAWNS, and main.ts).
 *
 * The platforms are built for it, not ruins: flat decks on columns, with two walls for cover on each. A ruin's
 * top is broken unevenly and its crew camps on it, so what can see what from where is a matter of luck there.
 */
import { keepRuins } from './ruins';
import type { MechSpot } from './mech';
import type { Kind, Post } from './npcs';
import type { SpiderSpot } from './spider';
import { BOTTOM, cloudsOver, makeWorld, type Block, type Vec3, type World } from './world';

export interface Station {
  name: string;
  /** Which side of her it's on as she starts. */
  side: 'Ahead' | 'Right' | 'Behind' | 'Left';
  kinds: readonly Kind[];
  jetpack?: boolean;
  mech?: boolean;
  /** The platform its enemies hold. */
  roof: Block;
  /** The way to it from the middle (x, z), and that as a heading. */
  out: [number, number];
  yaw: number;
}

/** The middle platform: this broad, and this much higher than the others. */
export const HUB = 14, RISE = 7;
/** An enemy platform: this broad, its top this high, across this much air from the middle. */
export const ROOF = 30, TOP = 160, GAP = 10;
/** How thick a deck is (m). Thin, so the city has no building to draw in its box (see city.ts). */
export const SLAB = 3;
/** The city's own towers are kept past this, as a skyline. */
const SKYLINE = 1500;
/** Where she starts: the middle of the middle, facing the mech. */
export const START: { pos: Vec3; yaw: number } = { pos: [0, TOP + RISE, 0], yaw: 0 };

// (She faces +z, and +x is on her left.)
const CAST: { name: string; side: Station['side']; out: [number, number]; kinds: Kind[]; jetpack?: boolean; mech?: boolean }[] = [
  { name: 'Mech', side: 'Ahead', out: [0, 1], kinds: [], mech: true },
  { name: 'Marksmen', side: 'Right', out: [-1, 0], kinds: ['marksman', 'marksman'] },
  { name: 'Soldiers', side: 'Behind', out: [0, -1], kinds: ['rifle', 'shotgun', 'grenadier', 'rocket', 'blade'] },
  { name: 'Jetpack pair', side: 'Left', out: [1, 0], kinds: ['rifle', 'rifle'], jetpack: true },
];

function box(kind: Block['kind'], x: number, z: number, broad: number, top: number): Block {
  return { kind, min: [x - broad / 2, top - SLAB, z - broad / 2], max: [x + broad / 2, top, z + broad / 2] };
}

/**
 * The spider tank's tower: out on the diagonal between two of the platforms, too far from either for a soldier to
 * jump to, and SPIRE_DROP lower than they are. That's low enough that the middle platform's deck hides her from
 * anywhere on it while she's in the middle, and near enough the diagonal that from the middle's corner she looks
 * down on all of it between the two platforms. On its far corner stands a block as high as a wall, its outer
 * faces flush with the tower's: a corner to turn up into from the roof, and a wall that runs on over the roof's edge.
 */
export const SPIRE_DROP = 9;
export const SPIRE: Block = { kind: 'rock', min: [23, BOTTOM - 200, 23], max: [37, TOP - SPIRE_DROP, 37] };
export const KEEP: Block = { kind: 'rock', min: [31, TOP - SPIRE_DROP, 31], max: [37, TOP - SPIRE_DROP + 4.5, 37] };
/** What the legend calls it, and where it is from where she starts. */
export const SPIDER = { name: 'Spider tank', side: 'Ahead left' };

/** The middle platform. */
export const hub = (): Block => box('tower', 0, 0, HUB, TOP + RISE);

/** The four enemy platforms. */
export function stations(): Station[] {
  const far = HUB / 2 + GAP + ROOF / 2;
  return CAST.map(c => ({ ...c, roof: box('rock', c.out[0] * far, c.out[1] * far, ROOF, TOP), yaw: Math.atan2(c.out[0], c.out[1]) }));
}

/**
 * One solid box of the gallery, to draw and to stand on: its middle, its size, how it's turned about y, and (a
 * ramp) how far its far end is tipped down.
 */
export interface Slab { part: 'deck' | 'hub' | 'column' | 'cover' | 'ramp' | 'post' | 'spire' | 'keep'; centre: Vec3; size: Vec3; yaw: number; pitch?: number; roof?: Block }
/** A ramp from the middle down to a platform: this wide and this thick. */
export const RAMP = 8, RAMP_THICK = 0.8;
const POST: Vec3 = [0.5, 2.4, 0.5];
/** A cover wall: this long, this high, this thick. Taller than her, and too thin to stand a soldier on. */
const COVER: Vec3 = [5, 2.6, 0.9];

/** Everything solid in the gallery: the middle and each platform on its column, the ramps, the cover, and the spider tank's tower. */
export function slabs(at: readonly Station[], middle: Block = hub()): Slab[] {
  const all: Slab[] = [];
  const deck = (part: 'deck' | 'hub', b: Block, roof?: Block) => {
    const x = (b.min[0] + b.max[0]) / 2, z = (b.min[2] + b.max[2]) / 2, broad = b.max[0] - b.min[0], foot = BOTTOM - 200;
    all.push({ part, centre: [x, b.max[1] - SLAB / 2, z], size: [broad, SLAB, broad], yaw: 0, roof });
    all.push({ part: 'column', centre: [x, (b.min[1] + foot) / 2, z], size: [broad / 3, b.min[1] - foot, broad / 3], yaw: 0 });
  };
  deck('hub', middle);
  for (const s of at) {
    deck('deck', s.roof, s.roof);
    const x = (s.roof.min[0] + s.roof.max[0]) / 2, z = (s.roof.min[2] + s.roof.max[2]) / 2, [sx, sz] = s.out;
    // The way down: a ramp from the middle's edge to the platform's, its top meeting both, and run on a little
    // into the platform so there's no seam to trip on.
    const drop = middle.max[1] - s.roof.max[1], pitch = Math.atan2(drop, GAP), long = Math.hypot(GAP, drop) + 0.6;
    const from = ROOF / 2 + GAP, mid = from - (long / 2) * Math.cos(pitch) + (RAMP_THICK / 2) * Math.sin(pitch);
    all.push({
      part: 'ramp', yaw: s.yaw, pitch, size: [RAMP, RAMP_THICK, long],
      centre: [x - sx * mid, middle.max[1] - (long / 2) * Math.sin(pitch) - (RAMP_THICK / 2) * Math.cos(pitch), z - sz * mid],
    });
    // (A post either side of its head, on the middle: from where she starts the ramp itself is below the edge.)
    for (const side of [-1, 1]) {
      const along = -(from + POST[2] / 2), across = side * (RAMP / 2 + POST[0] / 2);
      all.push({ part: 'post', centre: [x + sx * along + sz * across, middle.max[1] + POST[1] / 2, z + sz * along - sx * across], size: POST, yaw: s.yaw });
    }
    // Two walls across the way in, either side of it and a little nearer than the crew: she can break a line of
    // sight behind one, and they have something to come round.
    for (const side of [-1, 1]) {
      const along = -9, across = side * 11;
      all.push({ part: 'cover', centre: [x + sx * along + sz * across, s.roof.max[1] + COVER[1] / 2, z + sz * along - sx * across], size: COVER, yaw: s.yaw });
    }
  }
  // The spider tank's tower, all the way down, and the block on its roof.
  const whole = (part: 'spire' | 'keep', b: Block, roof?: Block) => all.push({
    part, roof, yaw: 0, size: [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]],
    centre: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2],
  });
  whole('spire', SPIRE, SPIRE);
  whole('keep', KEEP);
  return all;
}

/** A slab as triangles, for the physics. */
export function slabMesh({ centre: [cx, cy, cz], size: [w, h, d], yaw, pitch = 0 }: Slab): { vertices: Float32Array; indices: Uint32Array } {
  const s = Math.sin(yaw), c = Math.cos(yaw), ps = Math.sin(pitch), pc = Math.cos(pitch), vertices = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    const x = (i & 1 ? 0.5 : -0.5) * w, v = (i & 2 ? 0.5 : -0.5) * h, u = (i & 4 ? 0.5 : -0.5) * d;
    // (Tipped about its own x first, as three.js does for an Euler in 'YXZ' order: its +z end goes down.)
    const y = v * pc - u * ps, z = v * ps + u * pc;
    vertices.set([cx + x * c + z * s, cy + y, cz - x * s + z * c], i * 3);
  }
  // (Each face wound to look outward.)
  return { vertices, indices: Uint32Array.from([0, 1, 5, 0, 5, 4, 2, 7, 3, 2, 6, 7, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5]) };
}

/** The city's sky and far skyline, with the gallery where its middle was. */
export function galleryWorld(at: readonly Station[] = stations(), ruins: boolean | 'lineup' = false): World {
  const city = makeWorld(7, { ruins });
  const far = (x: number, z: number) => Math.hypot(x, z) > SKYLINE;
  if (city.ruins) {
    const kept = keepRuins(city.ruins, b => far(b.x, b.z));
    const updrafts = city.updrafts.filter(u => far(u.points[0].pos[0], u.points[0].pos[2]));
    return { ...city, ruins: kept.plan, blocks: [hub(), ...at.map(s => s.roof), ...kept.blocks], updrafts, clouds: cloudsOver(7, city.size, updrafts), spawn: START };
  }
  const blocks: Block[] = [
    hub(), ...at.map(s => s.roof),
    ...city.blocks.filter(b => b.kind === 'rock' && far((b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2)),
  ];
  const updrafts = city.updrafts.filter(u => far(u.points[0].pos[0], u.points[0].pos[2]));
  return { ...city, blocks, updrafts, clouds: cloudsOver(7, city.size, updrafts), spawn: START };
}

/**
 * What can be asked for one at a time, in the order of the number keys (1 to 9): its name on its button, whose
 * platform a soldier of that kind is posted to, and which of the two machines it is if it's one.
 */
export interface Spawn { name: string; kind?: Kind; jetpack?: boolean; station?: string; mech?: boolean; spider?: boolean }
export const SPAWNS: readonly Spawn[] = [
  { name: 'Mech', mech: true },
  { name: 'Spider tank', spider: true },
  { name: 'Marksman', kind: 'marksman', station: 'Marksmen' },
  { name: 'Rifle', kind: 'rifle', station: 'Soldiers' },
  { name: 'Shotgun', kind: 'shotgun', station: 'Soldiers' },
  { name: 'Grenadier', kind: 'grenadier', station: 'Soldiers' },
  { name: 'Rocket', kind: 'rocket', station: 'Soldiers' },
  { name: 'Blade', kind: 'blade', station: 'Soldiers' },
  { name: 'Jetpack', kind: 'rifle', jetpack: true, station: 'Jetpack pair' },
];
/** How many of each there can be at once, the wrecked and the dead counted: what's drawn of them is made for this many. */
export const ROOM = { soldiers: 40, mechs: 4, spiders: 6 };

/**
 * Where a mech can be stood on its platform, the first of them where the one it starts with stands: facing the
 * middle from a little nearer it than the platform's own middle (or from behind its crew, where it has one), then
 * to either side of that and behind it, clear of the cover.
 */
export function mechSpots(s: Station): MechSpot[] {
  const x = (s.roof.min[0] + s.roof.max[0]) / 2, z = (s.roof.min[2] + s.roof.max[2]) / 2, [sx, sz] = s.out;
  const first = s.kinds.length ? 11 : -7;
  return [[first, 0], [-2, 8], [-2, -8], [first < 0 ? 6 : 4, 0]].slice(0, ROOM.mechs).map(([along, across]) => ({
    block: s.roof, yaw: s.yaw + Math.PI, pos: [x + sx * along + sz * across, s.roof.max[1], z + sz * along - sx * across],
  }));
}

/**
 * Where a spider tank can be set on its tower, the first of them where the one it starts with clings: on the
 * wall that faces the jetpack pair's side, a little under the roof and headed up, so the first she sees of it is
 * it coming over the edge. Then the wall that faces the mech's side, the roof, and lower on both walls.
 */
export function spiderSpots(): SpiderSpot[] {
  const x = (SPIRE.min[0] + SPIRE.max[0]) / 2, z = (SPIRE.min[2] + SPIRE.max[2]) / 2, top = SPIRE.max[1];
  const spots: SpiderSpot[] = [
    { block: SPIRE, pos: [x, top - 5, SPIRE.min[2]], up: [0, 0, -1], fwd: [0, 1, 0] },
    { block: SPIRE, pos: [SPIRE.min[0], top - 5, z], up: [-1, 0, 0], fwd: [0, 1, 0] },
    { block: SPIRE, pos: [SPIRE.min[0] + 4, top, SPIRE.min[2] + 4], up: [0, 1, 0], fwd: [-Math.SQRT1_2, 0, -Math.SQRT1_2] },
    { block: SPIRE, pos: [x, top - 13, SPIRE.min[2]], up: [0, 0, -1], fwd: [0, 1, 0] },
    { block: SPIRE, pos: [SPIRE.min[0], top - 13, z], up: [-1, 0, 0], fwd: [0, 1, 0] },
    { block: SPIRE, pos: [x, top - 21, SPIRE.min[2]], up: [0, 0, -1], fwd: [0, 1, 0] },
  ];
  return spots.slice(0, ROOM.spiders);
}

/** The crews to post, where each mech stands, and where the spider tank clings. */
export function galleryCast(at: readonly Station[]): { posts: Post[]; mechs: MechSpot[]; spiders: SpiderSpot[] } {
  return {
    // (A platform the mech holds alone is still a post, with nobody on it: the roofs with posts are the ones
    // whose floors are kept solid at a distance. The spider tank's tower is one for the same reason.)
    posts: [...at.map(s => ({ block: s.roof, kinds: s.kinds, jetpack: s.jetpack })), { block: SPIRE, kinds: [] }],
    spiders: [spiderSpots()[0]],
    // (The deck is flat and its top is the box's, so a mech is stood where it's put outright.)
    mechs: at.filter(s => s.mech).map(s => mechSpots(s)[0]),
  };
}
