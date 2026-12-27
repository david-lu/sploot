/**
 * soar: the rogues' gallery. A high platform, where she starts, and in front of it and below it a broad one that
 * starts empty: a row of buttons along the top (and the number keys) puts one more of any kind of enemy on it, and
 * one takes every enemy away (SPAWNS, and main.ts). A ramp runs down from her platform to it.
 * Her platform stands high enough that from its middle nothing on the one below sees her: she walks to its front
 * edge to pick a fight. The game is the city's own (main.ts), with this world in place of the city's and only the
 * enemies asked for.
 *
 * The enemies' platform is a deck with walls for cover, on a body as broad as the deck that runs all the way down:
 * soldiers and mechs stand on the deck, and spider tanks go up, over and round the body's walls.
 *
 * The platforms are built for it, not ruins: flat decks on columns. A ruin's top is broken unevenly and its crew
 * camps on it, so what can see what from where is a matter of luck there.
 */
import { keepRuins } from './ruins';
import type { MechSpot } from './mech';
import type { Kind, Post } from './npcs';
import type { SpiderSpot } from './spider';
import { BOTTOM, cloudsOver, makeWorld, type Block, type Vec3, type World } from './world';

/** Her platform: this broad, and this much higher than the enemies'. */
export const HUB = 14, RISE = 12;
/** The enemies' platform: this broad, its top this high, across this much air in front of hers. */
export const ARENA = 40, TOP = 160, GAP = 15;
/** How thick a deck is (m). Thin, so the city has no building to draw in its box (see city.ts). */
export const SLAB = 3;
/** Where the columns stand on: well under the cloud floor. */
const FOOT = BOTTOM - 200;
/** The city's own towers are kept past this, as a skyline. */
const SKYLINE = 1500;
/** Where she starts: the middle of her platform, facing the enemies'. */
export const START: { pos: Vec3; yaw: number } = { pos: [0, TOP + RISE, 0], yaw: 0 };

// (She faces +z, and +x is on her left.)
/** The middle of the enemies' platform, straight ahead of her. */
const AHEAD = HUB / 2 + GAP + ARENA / 2;

function box(kind: Block['kind'], x: number, z: number, broad: number, top: number): Block {
  return { kind, min: [x - broad / 2, top - SLAB, z - broad / 2], max: [x + broad / 2, top, z + broad / 2] };
}

/** Her platform. */
export const hub = (): Block => box('tower', 0, 0, HUB, TOP + RISE);
/** The enemies' deck: the roof its soldiers and mechs are posted to. */
export const DECK: Block = box('rock', 0, AHEAD, ARENA, TOP);
/** The whole of the enemies' platform, deck and body, top to foot: the building its spider tanks climb. */
export const BODY: Block = { kind: 'rock', min: [DECK.min[0], FOOT, DECK.min[2]], max: [...DECK.max] };

/**
 * One solid box of the gallery, to draw and to stand on: its middle, its size, how it's turned about y, and (a
 * ramp) how far its far end is tipped down.
 */
export interface Slab { part: 'deck' | 'hub' | 'column' | 'body' | 'cover' | 'ramp' | 'post'; centre: Vec3; size: Vec3; yaw: number; pitch?: number; roof?: Block }
/** A ramp from her platform down to the enemies': this wide and this thick. */
export const RAMP = 8, RAMP_THICK = 0.8;
const POST: Vec3 = [0.5, 2.4, 0.5];
/** A cover wall: this long, this high, this thick. Taller than her, and too thin to stand a soldier on. */
const COVER: Vec3 = [5, 2.6, 0.9];
/** Where the cover walls stand on the deck, from its middle: (along, toward its far side; across). */
export const WALLS: readonly [number, number][] = [[-9, -11], [-9, 11], [7, -11], [7, 11]];

/** Everything solid in the gallery: her platform on its column, the enemies' deck on its body, the ramp, and the cover. */
export function slabs(): Slab[] {
  const all: Slab[] = [];
  const middle = hub(), whole = (part: Slab['part'], b: Block, roof?: Block) => all.push({
    part, roof, yaw: 0, size: [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]],
    centre: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2],
  });
  // Hers: a deck on a column a third as broad.
  whole('hub', middle);
  all.push({ part: 'column', centre: [0, (middle.min[1] + FOOT) / 2, 0], size: [HUB / 3, middle.min[1] - FOOT, HUB / 3], yaw: 0 });
  // Theirs: the deck, and under it the body, as broad and flush with it, all the way down.
  whole('deck', DECK, DECK);
  whole('body', { kind: 'rock', min: BODY.min, max: [BODY.max[0], DECK.min[1], BODY.max[2]] }, BODY);
  // The way down: a ramp from her platform's front edge to theirs, its top meeting both, and run on a little into
  // the deck so there's no seam to trip on.
  const drop = middle.max[1] - DECK.max[1], pitch = Math.atan2(drop, GAP), long = Math.hypot(GAP, drop) + 0.6;
  const mid = HUB / 2 + (long / 2) * Math.cos(pitch) - (RAMP_THICK / 2) * Math.sin(pitch);
  all.push({ part: 'ramp', yaw: 0, pitch, size: [RAMP, RAMP_THICK, long], centre: [0, middle.max[1] - (long / 2) * Math.sin(pitch) - (RAMP_THICK / 2) * Math.cos(pitch), mid] });
  // (A post either side of its head: from where she starts the ramp itself is below the edge.)
  for (const side of [-1, 1]) all.push({ part: 'post', centre: [side * (RAMP / 2 + POST[0] / 2), middle.max[1] + POST[1] / 2, HUB / 2 - POST[2] / 2], size: POST, yaw: 0 });
  // Walls on the deck, clear of the way in: she can break a line of sight behind one, and they have something to
  // come round.
  for (const [along, across] of WALLS) all.push({ part: 'cover', centre: [across, DECK.max[1] + COVER[1] / 2, AHEAD + along], size: COVER, yaw: 0 });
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
export function galleryWorld(ruins: boolean | 'lineup' = false): World {
  const city = makeWorld(7, { ruins });
  const far = (x: number, z: number) => Math.hypot(x, z) > SKYLINE;
  const updrafts = city.updrafts.filter(u => far(u.points[0].pos[0], u.points[0].pos[2]));
  if (city.ruins) {
    const kept = keepRuins(city.ruins, b => far(b.x, b.z));
    return { ...city, ruins: kept.plan, blocks: [hub(), DECK, ...kept.blocks], updrafts, clouds: cloudsOver(7, city.size, updrafts), spawn: START };
  }
  const blocks: Block[] = [hub(), DECK, ...city.blocks.filter(b => b.kind === 'rock' && far((b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2))];
  return { ...city, blocks, updrafts, clouds: cloudsOver(7, city.size, updrafts), spawn: START };
}

/** What can be asked for, in the order of the number keys (1 to 9): its name on its button, and what it is. */
export interface Spawn { name: string; kind?: Kind; jetpack?: boolean; mech?: boolean; spider?: boolean }
export const SPAWNS: readonly Spawn[] = [
  { name: 'Mech', mech: true },
  { name: 'Spider tank', spider: true },
  { name: 'Marksman', kind: 'marksman' },
  { name: 'Rifle', kind: 'rifle' },
  { name: 'Shotgun', kind: 'shotgun' },
  { name: 'Grenadier', kind: 'grenadier' },
  { name: 'Rocket', kind: 'rocket' },
  { name: 'Blade', kind: 'blade' },
  { name: 'Jetpack', kind: 'rifle', jetpack: true },
];
/** How many of each there can be at once, the wrecked and the dead counted: what's drawn of them is made for this many. */
export const ROOM = { soldiers: 40, mechs: 4, spiders: 6 };

/**
 * Where a mech can be stood: in a row across the back of the deck, facing her, behind the soldiers (who are posted
 * from its middle out) and clear of the cover.
 */
export function mechSpots(): MechSpot[] {
  return [-4, 4, -13, 13].slice(0, ROOM.mechs).map(across => ({ block: DECK, yaw: Math.PI, pos: [across, DECK.max[1], AHEAD + 14] }));
}

/**
 * Where a spider tank can be set on the platform's body: on the front wall, the one facing her, a little under the
 * deck and headed up, so the first she sees of it is it coming over the edge either side of the ramp. Then the
 * side walls, the back, and lower on the front.
 */
export function spiderSpots(): SpiderSpot[] {
  const top = BODY.max[1], [x0, , z0] = BODY.min, [x1, , z1] = BODY.max, z = (z0 + z1) / 2;
  const spots: SpiderSpot[] = [
    { block: BODY, pos: [-10, top - 5, z0], up: [0, 0, -1], fwd: [0, 1, 0] },
    { block: BODY, pos: [10, top - 5, z0], up: [0, 0, -1], fwd: [0, 1, 0] },
    { block: BODY, pos: [x1, top - 5, z], up: [1, 0, 0], fwd: [0, 1, 0] },
    { block: BODY, pos: [x0, top - 5, z], up: [-1, 0, 0], fwd: [0, 1, 0] },
    { block: BODY, pos: [0, top - 5, z1], up: [0, 0, 1], fwd: [0, 1, 0] },
    { block: BODY, pos: [0, top - 13, z0], up: [0, 0, -1], fwd: [0, 1, 0] },
  ];
  return spots.slice(0, ROOM.spiders);
}

/**
 * The posts: the deck, with nobody on it yet, and the body. (A post's floor is kept solid at a distance, and the
 * body has to be for a spider tank to find its walls.)
 */
export const POSTS: readonly Post[] = [{ block: DECK, kinds: [] }, { block: BODY, kinds: [] }];
