/**
 * soar: the rogues' gallery. The movement park's idea (course.ts) for enemies: one station to a kind of
 * hostile, each on a roof of its own, far enough from the next that only the one she's at is awake. She
 * starts a station on a perch that looks down on its roof from across a gap, so she can watch what it does,
 * shoot from there, or run down the ramp between them and fight (and they can come up it for her). The game is the city's own (main.ts), with this world in place
 * of the city's and these crews in place of the scattered ones.
 *
 * The stations are built for it, not ruins: a flat deck on a column, with two walls for cover. A ruin's top is
 * broken unevenly and its crew camps on it, so what can see what from where is a matter of luck there, and a
 * station is for seeing one enemy do what it does every time.
 */
import type { MechSpot } from './mech';
import type { Kind, Post } from './npcs';
import { BOTTOM, cloudsOver, makeWorld, type Block, type Vec3, type World } from './world';

export interface Station {
  name: string;
  /** What to look for here, for the banner when she arrives. */
  note: string;
  kinds: readonly Kind[];
  jetpack?: boolean;
  mech?: boolean;
  /** The roof its enemies hold, and the perch she starts on. */
  roof: Block;
  perch: Block;
  /** The middle of the perch's top, looking at the roof: main.ts finds the clear floor nearest it. */
  start: { pos: Vec3; yaw: number };
}

/** The stations sit on a ring this far out (m), each roof this broad and this high. */
export const RING = 700, ROOF = 36, TOP = 160;
/** The perch: this broad, this much higher than the roof, across this much air from it. */
export const PERCH = 12, RISE = 2.5, GAP = 6;
/** How thick a deck is (m). Thin, so the city has no building to draw in its box (see city.ts). */
export const SLAB = 3;
/** The city's own towers are kept past this, as a skyline. */
const SKYLINE = 1500;

const CAST: { name: string; note: string; kinds: Kind[]; jetpack?: boolean; mech?: boolean }[] = [
  { name: 'Rifles', note: 'Bursts walked in; a jab if you stand next to one', kinds: ['rifle', 'rifle', 'rifle'] },
  { name: 'Shotguns', note: 'They close with you: worst point-blank, nothing past 50 m', kinds: ['shotgun', 'shotgun'] },
  { name: 'Marksmen', note: 'Five seconds of laser, then one heavy bolt. Break the line and the charge drains', kinds: ['marksman', 'marksman'] },
  { name: 'Grenadiers', note: 'Shells lobbed at where you will be', kinds: ['grenadier', 'grenadier'] },
  { name: 'Rockets', note: 'A lock, then a seeker: turn inside it or shoot it down', kinds: ['rocket', 'rocket'] },
  { name: 'Blades', note: 'No gun: they run you down', kinds: ['blade', 'blade', 'blade'] },
  { name: 'Jetpack', note: 'One of the two follows you into the air', kinds: ['rifle', 'rifle'], jetpack: true },
  { name: 'Mech', note: 'Slow to come about. Cannon, rack, legs, then the core', kinds: [], mech: true },
  { name: 'All of them', note: 'A full crew and its mech', kinds: ['rifle', 'shotgun', 'marksman', 'grenadier', 'rocket', 'blade', 'rifle'], jetpack: true, mech: true },
];

function box(kind: Block['kind'], x: number, z: number, broad: number, top: number): Block {
  return { kind, min: [x - broad / 2, top - SLAB, z - broad / 2], max: [x + broad / 2, top, z + broad / 2] };
}

/**
 * One solid box of a station, to draw and to stand on: its middle, its size, how it's turned about y, and (a
 * ramp) how far its far end is tipped down.
 */
export interface Slab { part: 'deck' | 'perch' | 'column' | 'cover' | 'ramp' | 'post'; centre: Vec3; size: Vec3; yaw: number; pitch?: number; roof?: Block }
/** The ramp from a perch down to its deck: this wide and this thick. */
export const RAMP = 8, RAMP_THICK = 0.8;

/** Everything solid at the stations: each deck and perch on its column, and the cover on each deck. */
export function slabs(at: readonly Station[]): Slab[] {
  const out: Slab[] = [];
  const deck = (part: 'deck' | 'perch', b: Block, roof?: Block) => {
    const x = (b.min[0] + b.max[0]) / 2, z = (b.min[2] + b.max[2]) / 2, broad = b.max[0] - b.min[0], foot = BOTTOM - 200;
    out.push({ part, centre: [x, b.max[1] - SLAB / 2, z], size: [broad, SLAB, broad], yaw: 0, roof });
    out.push({ part: 'column', centre: [x, (b.min[1] + foot) / 2, z], size: [broad / 3, b.min[1] - foot, broad / 3], yaw: 0 });
  };
  for (const s of at) {
    deck('perch', s.perch);
    deck('deck', s.roof, s.roof);
    // Two walls across the line from the perch, either side of it and a little nearer than the crew: she can
    // break a line of sight behind one, and they have something to come round.
    const x = (s.roof.min[0] + s.roof.max[0]) / 2, z = (s.roof.min[2] + s.roof.max[2]) / 2, sx = Math.sin(s.start.yaw), sz = Math.cos(s.start.yaw);
    // The way across: a ramp from the perch's edge down to the deck's, its top meeting both, and run on a little
    // into the deck so there's no seam to trip on.
    const run = GAP, drop = s.perch.max[1] - s.roof.max[1], pitch = Math.atan2(drop, run), long = Math.hypot(run, drop) + 0.6;
    const from = ROOF / 2 + GAP, mid = from - (long / 2) * Math.cos(pitch) + (RAMP_THICK / 2) * Math.sin(pitch);
    out.push({
      part: 'ramp', yaw: s.start.yaw, pitch, size: [RAMP, RAMP_THICK, long],
      centre: [x - sx * mid, s.perch.max[1] - (long / 2) * Math.sin(pitch) - (RAMP_THICK / 2) * Math.cos(pitch), z - sz * mid],
    });
    // (A post either side of its head, on the perch: from where she starts the ramp itself is below the edge.)
    for (const side of [-1, 1]) {
      const along = -(from + POST[2] / 2), across = side * (RAMP / 2 + POST[0] / 2);
      out.push({ part: 'post', centre: [x + sx * along + sz * across, s.perch.max[1] + POST[1] / 2, z + sz * along - sx * across], size: POST, yaw: s.start.yaw });
    }
    for (const side of [-1, 1]) {
      const along = -9, across = side * 12.5;
      out.push({ part: 'cover', centre: [x + sx * along + sz * across, s.roof.max[1] + COVER[1] / 2, z + sz * along - sx * across], size: COVER, yaw: s.start.yaw });
    }
  }
  return out;
}
const POST: Vec3 = [0.5, 2.4, 0.5];
/** A cover wall: this long, this high, this thick. Taller than her, and too thin to stand a soldier on. */
const COVER: Vec3 = [8, 2.6, 0.9];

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

/** The stations in order, clockwise from straight ahead (+z). */
export function stations(): Station[] {
  return CAST.map((c, i) => {
    const a = (i / CAST.length) * Math.PI * 2, sx = Math.sin(a), sz = Math.cos(a);
    const x = Math.round(sx * RING), z = Math.round(sz * RING);
    // (The boxes are square to the axes, so the perch stands square to its deck: back toward the ring's middle
    // along whichever axis the spoke runs nearer. The ramp between them and the cover are then square to both.)
    const back = ROOF / 2 + GAP + PERCH / 2, alongX = Math.abs(sx) > Math.abs(sz);
    const px = alongX ? x - Math.sign(sx) * back : x, pz = alongX ? z : z - Math.sign(sz) * back;
    return {
      ...c,
      roof: box('rock', x, z, ROOF, TOP),
      perch: box('tower', px, pz, PERCH, TOP + RISE),
      start: { pos: [px, TOP + RISE, pz], yaw: Math.atan2(x - px, z - pz) },
    };
  });
}

/** The city's sky and far skyline, with the stations where its middle was. */
export function galleryWorld(at: readonly Station[] = stations()): World {
  const city = makeWorld();
  const far = (x: number, z: number) => Math.hypot(x, z) > SKYLINE;
  const blocks: Block[] = [
    ...at.flatMap(s => [s.perch, s.roof]),
    ...city.blocks.filter(b => b.kind === 'rock' && far((b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2)),
  ];
  const updrafts = city.updrafts.filter(u => far(u.points[0].pos[0], u.points[0].pos[2]));
  return { ...city, blocks, updrafts, clouds: cloudsOver(7, city.size, updrafts), spawn: at[0].start };
}

/** The crews to post, and the roofs that get a mech. */
export function galleryCast(at: readonly Station[]): { posts: Post[]; mechs: MechSpot[] } {
  return {
    // (A roof the mech holds alone is still a post, with nobody on it: the roofs with posts are the ones whose
    // floors are kept solid at a distance.)
    posts: at.map(s => ({ block: s.roof, kinds: s.kinds, jetpack: s.jetpack })),
    // The mech faces the perch from the deck's middle, or from behind its crew where it has one. The deck is flat
    // and its top is the box's, so it's stood there outright.
    mechs: at.filter(s => s.mech).map(s => {
      const back = s.kinds.length ? 11 : 0;
      return {
        block: s.roof, yaw: s.start.yaw + Math.PI,
        pos: [(s.roof.min[0] + s.roof.max[0]) / 2 + Math.sin(s.start.yaw) * back, s.roof.max[1], (s.roof.min[2] + s.roof.max[2]) / 2 + Math.cos(s.start.yaw) * back],
      };
    }),
  };
}
