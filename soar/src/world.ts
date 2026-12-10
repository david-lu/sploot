/**
 * soar's world as plain data, with no renderer in it: the ground (y = 0),
 * blocks you can stand on and crash into, clouds (blocks you fly through)
 * and updrafts (columns of rising air). The renderer draws it; flight.ts
 * flies in it. Metres, y up.
 */

export type Vec3 = [number, number, number];

/** An axis-aligned box. */
export interface Box { min: Vec3; max: Vec3 }

export interface Block extends Box { kind: 'rock' | 'tower' | 'platform' }

/**
 * A corkscrew of rising air. Its middle isn't straight up: it spirals round
 * its base (`wobble` out, once every `pitch` metres up), and the air swirls
 * round that middle as it rises (`swirl`, m/s at its edge; + one way, - the
 * other). Its edge is soft: the lift fades out past `radius`, gone by 1.6
 * times it. And it's stronger in places, by its kind's `profile` across it
 * and its hot `bands` up it and `lobes` round it (ribbons of stronger air
 * that wind up with the corkscrew).
 */
export type UpdraftKind = 'thermal' | 'twister' | 'column' | 'pulse' | 'ribbon' | 'jet' | 'rail' | 'staircase';

export interface Updraft {
  kind: UpdraftKind;
  /** Centre of its base, on the ground. */
  x: number; z: number;
  radius: number;
  /** Its top, above the ground: the air stops rising there. */
  height: number;
  /** How fast the air rises at its strongest (m/s), before bands and lobes. */
  strength: number;
  /** Across it: 'bell' strongest in the middle, 'ring' strongest in a ring near its wall (a twister's eye calmer), 'flat' even to a soft edge. */
  profile: 'bell' | 'ring' | 'flat';
  /** How fast the air swirls round its middle at its edge (m/s); the sign is which way. */
  swirl: number;
  /** Its middle's spiral: how far out (m), how many metres up per turn, and where it starts. */
  wobble: number; pitch: number; turn: number;
  /** Hot bands up it: how much stronger (0-1) and how far apart (m). */
  bands: number; bandGap: number;
  /** Hot ribbons round it, winding up with it: how many (0 none) and how much stronger (0-1). */
  lobes: number; lobeAmp: number;
  /** A rail's slant: how far its middle moves sideways per metre up (x, z); the air flows along it. */
  tilt: [number, number];
  /** Where in it (radii from its middle) it's best ridden. */
  ride: number;
  /**
   * Its lines: the air's paths up it (corkscrewing round its middle), the
   * only places its air moves. Each a point every LINE_STEP metres up, the
   * air's velocity along the line there, and how hard it rises there (0-1).
   */
  lines: Line[];
}

/**
 * One line of an updraft: the points along it, the air's velocity along it at
 * each (its stream, m/s), how much of a stream there is there (power, 0 to 1:
 * it eases in at the line's foot and away to nothing at its top), how hot it's
 * drawn, and the height between points.
 */
export interface Line { pts: Vec3[]; flow: Vec3[]; power: number[]; heat: number[]; dy: number }

/** Lines are traced a point every this many metres up. */
export const LINE_STEP = 12;
/** How far from a line its air reaches (m): the push along it fades as exp(-(distance / width)²). */
export const lineWidth = (u: Updraft) => Math.max(16, 0.11 * u.radius);

/** Each kind's name, for the HUD. */
export const UPDRAFT_NAMES: Record<UpdraftKind, string> = {
  thermal: 'Thermal', twister: 'Twister', column: 'Column', pulse: 'Pulse', ribbon: 'Ribbons', jet: 'Jet', rail: 'Rail', staircase: 'Staircase',
};

export interface World {
  size: number;
  blocks: Block[];
  clouds: Box[];
  updrafts: Updraft[];
  /** Where you start, on top of the tower, and which way you face (radians about y; 0 faces +z). */
  spawn: { pos: Vec3; yaw: number };
  /**
   * With no ground: the height below which she's lost (down in the cloud that lies over the bottom of the world),
   * and back where she last started from. Without it there's ground at y = 0.
   */
  bottom?: number;
}

/** How far down the world goes (m): below it, in the cloud, she's lost. */
export const BOTTOM = -90;

/** Mulberry32: a small seeded random, so the world is the same every time. */
export function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeWorld(seed = 7): World {
  const rnd = random(seed);
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const size = 8000;
  const half = size / 2 - 300;

  const blocks: Block[] = [];
  // The launch tower: 20 m square, 600 m tall, at the origin.
  const towerH = 600;
  // (No ground: the tower and the rocks stand up out of the cloud that lies over the bottom of the world.)
  blocks.push({ kind: 'tower', min: [-10, BOTTOM - 200, -10], max: [10, towerH, 10] });
  // A ledge to run off, sticking out the +z side.
  blocks.push({ kind: 'tower', min: [-4, towerH - 2, 10], max: [4, towerH, 22] });

  const clear = (x: number, z: number, r: number) => Math.hypot(x, z) > r;

  // Mesas and pillars: blocks of rock to fly round (and land on).
  for (let i = 0; i < 260; i++) {
    const x = range(-half, half), z = range(-half, half);
    if (!clear(x, z, 260)) continue;
    const w = range(20, 140), d = range(20, 140);
    const tall = rnd() < 0.3;
    const h = tall ? range(150, 1000) : range(15, 120);
    blocks.push({ kind: 'rock', min: [x - w / 2, BOTTOM - 200, z - d / 2], max: [x + w / 2, h, z + d / 2] });
    // Some get a step on top.
    if (rnd() < 0.35) {
      const w2 = w * range(0.3, 0.7), d2 = d * range(0.3, 0.7);
      const ox = range(-0.2, 0.2) * w, oz = range(-0.2, 0.2) * d;
      blocks.push({ kind: 'rock', min: [x + ox - w2 / 2, h, z + oz - d2 / 2], max: [x + ox + w2 / 2, h + range(15, 60), z + oz + d2 / 2] });
    }
  }

  // Updrafts: the first few in a line out from the tower, so you meet one
  // straight away, then scattered; each a kind of corkscrew.
  const updrafts: Updraft[] = [];
  const kinds: UpdraftKind[] = ['thermal', 'twister', 'column', 'pulse', 'ribbon', 'jet', 'jet', 'rail', 'rail', 'staircase', 'staircase'];
  const updraft = (kind: UpdraftKind, x: number, z: number, big = false): Updraft => {
    const spin = rnd() < 0.5 ? 1 : -1;
    const base = { kind, x, z, turn: rnd() * Math.PI * 2, bands: 0, bandGap: 150, lobes: 0, lobeAmp: 0, tilt: [0, 0] as [number, number], ride: 0.45, lines: [] as Line[] };
    const height = big ? range(1600, 2200) : range(900, 3200);
    switch (kind) {
      // A broad, gentle corkscrew, strongest in the middle, a little banded.
      case 'thermal': return { ...base, height, radius: range(140, 200), strength: range(60, 72), profile: 'bell', swirl: spin * range(8, 14), wobble: range(40, 90), pitch: range(500, 800), bands: 0.25, bandGap: range(180, 260) };
      // Narrow and fast-spinning, a wide spiral; strongest in a ring round a calmer eye.
      // (Wide enough to fly round inside, fierce as it is.)
      case 'twister': return { ...base, height, radius: range(190, 260), strength: range(80, 95), profile: 'ring', swirl: spin * range(22, 32), wobble: range(150, 240), pitch: range(420, 640), ride: 0.62 };
      // Wide and steady, nearly straight, even across to a soft edge.
      case 'column': return { ...base, height, radius: range(160, 230), strength: range(55, 65), profile: 'flat', swirl: spin * range(3, 7), wobble: range(15, 35), pitch: range(700, 1000), bands: 0.1, bandGap: 300 };
      // Strong bands one above another: surge, lull, surge.
      case 'pulse': return { ...base, height, radius: range(130, 180), strength: range(60, 75), profile: 'bell', swirl: spin * range(10, 16), wobble: range(40, 80), pitch: range(450, 650), bands: 0.65, bandGap: range(110, 170) };
      // Hot ribbons winding up it, the air between them weaker.
      case 'ribbon': return { ...base, height, radius: range(140, 190), strength: range(65, 78), profile: 'bell', swirl: spin * range(12, 20), wobble: range(50, 100), pitch: range(350, 550), lobes: 2 + Math.floor(rnd() * 2), lobeAmp: 0.6 };
      // Narrow and fierce: it shoots you up (150 m/s at its core), held tight in its middle.
      case 'jet': return { ...base, height: range(1500, 3400), radius: range(95, 140), strength: range(130, 170), profile: 'bell', swirl: spin * range(6, 12), wobble: range(5, 20), pitch: range(800, 1200), ride: 0.35 };
      // A slanted column: the air runs up it like a rail, carrying you along as you climb.
      case 'rail': {
        const a = rnd() * Math.PI * 2, k = range(0.6, 1.3);
        return { ...base, height: range(800, 1700), radius: range(80, 120), strength: range(55, 70), profile: 'flat', swirl: spin * range(2, 5), wobble: 0, pitch: 1000, tilt: [Math.cos(a) * k, Math.sin(a) * k], ride: 0.15 };
      }
      // A wide, slow corkscrew to spiral up, a staircase round the sky.
      case 'staircase': return { ...base, height, radius: range(170, 230), strength: range(72, 86), profile: 'bell', swirl: spin * range(14, 22), wobble: range(220, 360), pitch: range(500, 800), bands: 0.2, bandGap: 200 };
    }
  };
  const first: [number, number, UpdraftKind][] = [[0, 700, 'thermal'], [260, 1900, 'twister'], [-320, 3200, 'ribbon']];
  for (const [x, z, k] of first) updrafts.push(updraft(k, x, z, true));
  for (let i = 0; i < 260; i++) {
    const x = range(-half, half), z = range(-half, half);
    if (!clear(x, z, 300)) continue;
    if (updrafts.some((u) => Math.hypot(u.x - x, u.z - z) < u.radius * 1.6 + u.wobble + 130)) continue;
    updrafts.push(updraft(kinds[Math.floor(rnd() * kinds.length)], x, z));
  }

  // Sky platforms to land on: one beside each updraft, high up (ride it up,
  // then glide across), and a few more out on their own. Landing on one makes
  // it where you start again.
  const platform = (x: number, y: number, z: number, w: number) => {
    // (Not in an updraft's column, nor over a rock that reaches it.)
    if (updrafts.some((u) => Math.hypot(u.x - x, u.z - z) < u.radius * 1.6 + u.wobble + w)) return;
    if (blocks.some((r) => x + w > r.min[0] && x - w < r.max[0] && z + w > r.min[2] && z - w < r.max[2] && r.max[1] > y - 60)) return;
    blocks.push({ kind: 'platform', min: [x - w / 2, y - 6, z - w / 2], max: [x + w / 2, y, z + w / 2] });
  };
  for (const u of updrafts) {
    const a = rnd() * Math.PI * 2, d = u.radius * 1.6 + u.wobble + range(60, 200);
    platform(u.x + Math.cos(a) * d, u.height * range(0.3, 0.9), u.z + Math.sin(a) * d, range(26, 40));
  }
  // The first: straight ahead of the tower, past the first updraft, lower than its top.
  const u0 = updrafts[0];
  platform(u0.x + 40, 520, u0.z + u0.radius * 1.6 + u0.wobble + 200, 40);
  for (let i = 0; i < 45; i++) platform(range(-half, half), range(250, 2800), range(-half, half), range(24, 44));

  // Clouds: a cumulus of blocks capping each updraft, and more scattered.
  const clouds: Box[] = [];
  const puff = (cx: number, cy: number, cz: number, spread: number, n: number) => {
    for (let k = 0; k < n; k++) {
      const w = range(0.35, 0.8) * spread, d = range(0.35, 0.8) * spread, h = range(0.15, 0.4) * spread;
      const x = cx + range(-0.5, 0.5) * spread, z = cz + range(-0.5, 0.5) * spread, y = cy + range(0, 0.35) * spread;
      clouds.push({ min: [x - w / 2, y, z - d / 2], max: [x + w / 2, y + h, z + d / 2] });
    }
  };
  for (const u of updrafts) { const [cx, cz] = updraftCentre(u, u.height); puff(cx, u.height + 10, cz, u.radius * 2.6, 5 + Math.floor(rnd() * 5)); }
  for (let i = 0; i < 110; i++) puff(range(-half, half), range(500, 3600), range(-half, half), range(80, 320), 3 + Math.floor(rnd() * 5));

  // And a sea of it over the bottom of the world, where the ground would be: puffs shoulder to shoulder, from below
  // where she's lost up to a little over where the rocks' feet were.
  for (let x = -size / 2 - 600; x <= size / 2 + 600; x += 240) for (let z = -size / 2 - 600; z <= size / 2 + 600; z += 240) {
    // (Low and wide: its tops stay under where the rocks' feet were, with the odd one heaped higher.)
    for (let k = 0; k < 3; k++) {
      const w = range(200, 420), d = range(200, 420), h = range(30, 90) * (rnd() < 0.1 ? 2 : 1);
      const cx = x + range(-140, 140), cz = z + range(-140, 140), y = BOTTOM - 50 + range(0, 60);
      clouds.push({ min: [cx - w / 2, y, cz - d / 2], max: [cx + w / 2, y + h, cz + d / 2] });
    }
  }

  // (Each updraft's lines, from a random of its own, so the rest of the world's layout doesn't depend on them.)
  for (const u of updrafts) u.lines = traceLines(u, random(Math.floor(u.x * 13 + u.z * 7) >>> 0));

  return { size, blocks, clouds, updrafts, spawn: { pos: [0, towerH, 0], yaw: 0 }, bottom: BOTTOM };
}

/** Where an updraft's middle is at a height (its corkscrew round its base). */
export function updraftCentre(u: Updraft, y: number): [number, number] {
  const a = (y / u.pitch) * Math.PI * 2 + u.turn;
  return [u.x + u.wobble * Math.cos(a) + u.tilt[0] * y, u.z + u.wobble * Math.sin(a) + u.tilt[1] * y];
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** How strong an updraft's lift is across it, at r radii from its middle (0-1, soft past its edge). */
function across(u: Updraft, r: number) {
  switch (u.profile) {
    case 'bell': return Math.exp(-r * r * 1.8);
    case 'flat': return 1 - smooth(0.65, 1.45, r);
    case 'ring': return Math.exp(-(((r - 0.62) / 0.32) ** 2)) * (1 - smooth(1.1, 1.6, r)) + 0.3 * Math.exp(-r * r * 5);
  }
}

/** The most the air in an updraft rises (m/s), bands and lobes and all. */
export function peakLift(u: Updraft) { return u.strength * (1 + u.bands) * (1 + u.lobeAmp); }

/** What the updraft lines do to a body at a point, moving at a velocity. */
export interface Stream {
  /** Its acceleration (m/s²): dragged toward moving with the lines' streams, and drawn toward their cores. */
  accel: Vec3;
  /** The bend the streams here are carrying a body round (m/s², toward the inside of the curve): what a rider leans into. */
  bend: Vec3;
  /** The updraft whose lines these are (the nearest), how strong its lift is there (0-1 of its peak), how near a line (0-1), and how fast the streams there rise (m/s). */
  updraft: Updraft | null;
  share: number;
  line: number;
  lift: number;
}

/**
 * The updrafts' lines as forces: each line is a stream, air running along
 * it (up it and round its corkscrew) at its speed. A body near one is
 * dragged toward moving with the stream (LINE_GRIP per second times the
 * difference) and drawn toward its core (LINE_PULL), both fading away from
 * the line as exp(-(distance / width)²). The air everywhere else is still.
 * Nothing here knows which way the body faces: what it does to her, her
 * velocity and so her heading and pitch, follows from these forces.
 */
/** A grid over the world (cells CELL metres square) of which updrafts could reach each cell, per world. */
const CELL = 250, NONE: Updraft[] = [];
const grids = new WeakMap<Updraft[], Map<number, Updraft[]>>();
function near(world: World, x: number, z: number): Updraft[] {
  let grid = grids.get(world.updrafts);
  if (!grid) {
    grids.set(world.updrafts, (grid = new Map()));
    for (const u of world.updrafts) {
      // (Everywhere its lines' reach could be, at any height: its middle leans and wobbles as it climbs.)
      const r = u.radius * 1.3 + lineWidth(u) * 3 + Math.abs(u.wobble), tx = u.tilt[0] * u.height, tz = u.tilt[1] * u.height;
      const x0 = Math.floor((u.x + Math.min(0, tx) - r) / CELL), x1 = Math.floor((u.x + Math.max(0, tx) + r) / CELL);
      const z0 = Math.floor((u.z + Math.min(0, tz) - r) / CELL), z1 = Math.floor((u.z + Math.max(0, tz) + r) / CELL);
      for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
        const k = i * 100003 + j, cell = grid.get(k);
        if (cell) cell.push(u); else grid.set(k, [u]);
      }
    }
  }
  return grid.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? NONE;
}

export function streamAt(world: World, x: number, y: number, z: number, vel: Vec3): Stream {
  const accel: Vec3 = [0, 0, 0], bend: Vec3 = [0, 0, 0];
  let best: Updraft | null = null, share = 0, line = 0, lift = 0;
  // (Only the updrafts that could reach here: looked up from a grid over the world, built once.)
  for (const u of near(world, x, z)) {
    if (y < -10 || y > u.height + 40) continue;
    const width = lineWidth(u), cy = Math.max(0, Math.min(y, u.height)), a = (cy / u.pitch) * Math.PI * 2 + u.turn;
    const dx = x - (u.x + u.wobble * Math.cos(a) + u.tilt[0] * cy), dz = z - (u.z + u.wobble * Math.sin(a) + u.tilt[1] * cy), reach = u.radius * 1.3 + width * 3;
    if (dx * dx + dz * dz > reach * reach) continue;
    let sum = 0, heat = 0, rise = 0;
    const got: Vec3 = [0, 0, 0], round: Vec3 = [0, 0, 0];
    for (const l of u.lines) {
      // The nearest point on the line, among the segments near this height
      // (and nothing past either end of it: a line is not a point to hang from).
      const i0 = Math.round((y - l.pts[0][1]) / l.dy), last = l.pts.length - 2;
      let bestD = Infinity, bi = -1, bt = 0;
      for (let i = Math.max(0, i0 - 3); i <= Math.min(last, i0 + 3); i++) {
        const a = l.pts[i], b = l.pts[i + 1];
        const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
        const raw = ((x - a[0]) * ex + (y - a[1]) * ey + (z - a[2]) * ez) / (ex * ex + ey * ey + ez * ez);
        // (Beyond the line's last point, or before its first: out of it altogether.)
        if ((i === 0 && raw < 0) || (i === last && raw > 1)) { bi = -1; break; }
        const t = Math.min(1, Math.max(0, raw));
        const d = Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t, z - a[2] - ez * t);
        if (d < bestD) { bestD = d; bi = i; bt = t; }
      }
      if (bi < 0) continue;
      // How much of a stream reaches here: all of it on the line, fading away from it, and by how much there is at this point along it.
      const f = Math.exp(-((bestD / width) ** 2)) * (l.power[bi] + (l.power[bi + 1] - l.power[bi]) * bt);
      if (f < 1e-3) continue;
      const a = l.pts[bi], b = l.pts[bi + 1];
      const q: Vec3 = [a[0] + (b[0] - a[0]) * bt, a[1] + (b[1] - a[1]) * bt, a[2] + (b[2] - a[2]) * bt];
      const fa = l.flow[bi], fb = l.flow[bi + 1];
      const stream: Vec3 = [fa[0] + (fb[0] - fa[0]) * bt, fa[1] + (fb[1] - fa[1]) * bt, fa[2] + (fb[2] - fa[2]) * bt];
      // Dragged toward the stream's velocity, and drawn in toward its core:
      // across the stream only (never along it), strongest a little off the
      // core and easing to nothing on it.
      const sl = Math.hypot(stream[0], stream[1], stream[2]) || 1;
      const off: Vec3 = [x - q[0], y - q[1], z - q[2]], along = (off[0] * stream[0] + off[1] * stream[1] + off[2] * stream[2]) / sl;
      for (let c = 0; c < 3; c++) off[c] -= (stream[c] / sl) * along;
      const od = Math.hypot(off[0], off[1], off[2]);
      const k = od > 1e-3 ? (-LINE_PULL * Math.min(1, od / 3)) / od : 0;
      for (let c = 0; c < 3; c++) got[c] += f * (LINE_GRIP * (stream[c] - vel[c]) + off[c] * k);
      // (And the bend it's carrying her round: how fast its current turns here, speed² over the bend's radius, toward the inside.)
      {
        const la = Math.hypot(fa[0], fa[1], fa[2]) || 1, lb = Math.hypot(fb[0], fb[1], fb[2]) || 1, seg = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
        for (let c = 0; c < 3; c++) round[c] += f * ((fb[c] / lb - fa[c] / la) / seg) * sl * sl;
      }
      heat = Math.max(heat, f * (l.heat[bi] + (l.heat[bi + 1] - l.heat[bi]) * bt));
      rise += f * stream[1];
      sum += f;
    }
    if (sum < 1e-3) continue;
    // (Where lines overlap, their pulls are averaged, not stacked.)
    const n = Math.max(1, sum);
    for (let c = 0; c < 3; c++) { accel[c] += got[c] / n; bend[c] += round[c] / n; }
    if (Math.min(1, sum) > line) { line = Math.min(1, sum); best = u; share = heat; lift = rise / n; }
  }
  return { accel, bend, updraft: best, share, line, lift };
}

/** How fast a line's stream drags a body toward moving with it (per second, right by it). */
export const LINE_GRIP = 1;
/** How hard a line draws a body toward its core (m/s², right by it). */
export const LINE_PULL = 22;

/** One updraft's air as its lines are traced through it: how fast it rises and swirls round its middle at a point. */
function profile(u: Updraft, x: number, y: number, z: number): { w: number; swirl: number } {
  const [cx, cz] = updraftCentre(u, y);
  const dx = x - cx, dz = z - cz, r = Math.hypot(dx, dz) / u.radius;
  const top = smooth(0, u.height * 0.15, u.height - y), bottom = Math.min(1, 0.6 + y / 60);
  const fade = top * bottom;
  const band = 1 + u.bands * Math.sin((y / u.bandGap) * Math.PI * 2 + u.turn * 3);
  const theta = Math.atan2(dz, dx);
  const lobe = u.lobes ? 1 + u.lobeAmp * Math.cos(u.lobes * (theta - Math.sign(u.swirl) * (y / u.pitch) * Math.PI * 2 - u.turn)) : 1;
  const w = Math.max(0, u.strength * across(u, r) * band * lobe * fade);
  const swirl = (u.swirl * 2 * r) / (1 + r * r) * fade;
  return { w, swirl };
}

/**
 * Its lines: corkscrews you can fly along. Each winds round the updraft's
 * middle at a radius of its own, the way its air swirls, climbing at its
 * kind's angle (gentle round a thermal, steep up a jet) and carried with the
 * middle's corkscrew (or along a rail's slant). Its stream runs along it.
 */
/** How fast each kind's streams run along their lines (m/s). */
const STREAM_SPEED: Record<UpdraftKind, number> = {
  thermal: 70, column: 75, pulse: 75, ribbon: 75, staircase: 70, twister: 90, jet: 140, rail: 80,
};
/** The sideways load (m/s²) a line may ask of a flyer carried along it at its stream's speed: its bends are no tighter than that. */
export const TURN_LOAD = 40;
/** The steepest a line climbs (radians), bar a jet's. */
const STEEPEST = 0.5;
/** The radius of the circle through three points (how tight the bend at the middle one is). */
export function bendRadius(a: Vec3, b: Vec3, c: Vec3): number {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), bc = Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]), ca = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
  const s = (ab + bc + ca) / 2, area = Math.sqrt(Math.max(0, s * (s - ab) * (s - bc) * (s - ca)));
  return area > 1e-9 ? (ab * bc * ca) / (4 * area) : Infinity;
}
function traceLines(u: Updraft, rnd: () => number): Line[] {
  const count = u.kind === 'twister' ? 8 : u.kind === 'jet' ? 5 : 6;
  const sign = u.swirl >= 0 ? 1 : -1;
  const lines: Line[] = [];
  // No tight corners: nothing on a line turns tighter than a flyer carried at its stream's speed can follow
  // (TURN_LOAD across her path). A corkscrew winding w radians a metre of climb bends at most w/2, whatever
  // its radius: so it winds no faster than 2 over the tightest radius allowed.
  const tightest = STREAM_SPEED[u.kind] ** 2 / TURN_LOAD;
  const wind = (1.9 / tightest) * (0.75 + 0.25 * rnd());
  for (let k = 0; k < count; k++) {
    // Each a strand of the same corkscrew: all the lines of an updraft wind at one rate (so they never cross
    // each other), at their own distances out; the ones further out climb more gently.
    // (Not so near the middle that it'd be too steep to fly up, where the updraft has the room.)
    const inmost = Math.min(u.radius * 0.9, 1 / (wind * Math.tan(u.kind === 'jet' ? 1.1 : STEEPEST)));
    const rho = Math.max(inmost, u.radius * (u.profile === 'ring' ? 0.5 + 0.3 * rnd() : 0.3 + 0.6 * rnd()));
    const dTheta = sign * wind * LINE_STEP;
    let theta = (k / count) * Math.PI * 2 + rnd() * 0.5;
    const pts: Vec3[] = [], lift: number[] = [];
    for (let y = 2; y <= u.height - 4; y += LINE_STEP) {
      const [cx, cz] = updraftCentre(u, y);
      const p: Vec3 = u.kind === 'rail' ? [cx + rho * 0.3 * Math.cos(theta), y, cz + rho * 0.3 * Math.sin(theta)] : [cx + rho * Math.cos(theta), y, cz + rho * Math.sin(theta)];
      pts.push(p);
      lift.push(profile(u, p[0], y, p[2]).w);
      if (u.kind !== 'rail') theta += dTheta;
    }
    if (pts.length < 4) continue;
    // (And where the corkscrew and the wander of the updraft's own middle add up to a corner all the same, the
    // line's drawn in toward the middle there: how far out it is averaged along it, over the shortest stretch
    // that leaves no bend too tight. So it stays inside its updraft, and at worst follows the middle.)
    const tight = (q: Vec3[]) => { for (let i = 1; i + 1 < q.length; i++) if (bendRadius(q[i - 1], q[i], q[i + 1]) < tightest) return true; return false; };
    if (u.kind !== 'rail' && tight(pts)) {
      const n = pts.length, mid = pts.map((p) => updraftCentre(u, p[1]));
      const raw = pts.map((p, i) => [p[0] - mid[i][0], p[2] - mid[i][1]] as [number, number]);
      const blur = (src: [number, number][], w: number): [number, number][] => {
        // (A running mean over w points either side, the ends held.)
        const sx = [0], sz = [0];
        for (let i = -w; i < n + w; i++) { const p = src[Math.min(n - 1, Math.max(0, i))]; sx.push(sx[sx.length - 1] + p[0]); sz.push(sz[sz.length - 1] + p[1]); }
        return src.map((_, i) => [(sx[i + 2 * w + 1] - sx[i]) / (2 * w + 1), (sz[i + 2 * w + 1] - sz[i]) / (2 * w + 1)]);
      };
      for (let w = 1; w <= n; w = Math.ceil(w * 1.5)) {
        const o = blur(blur(blur(raw, w), w), w);
        for (let i = 0; i < n; i++) pts[i] = [mid[i][0] + o[i][0], pts[i][1], mid[i][1] + o[i][1]];
        if (!tight(pts)) break;
      }
    }
    for (let i = 0; i < pts.length; i++) lift[i] = profile(u, pts[i][0], pts[i][1], pts[i][2]).w;
    // Its stream: air running along it at its kind's speed (faster where the
    // updraft's own lift is, varied by its bands and lobes). How much of it
    // there is eases in at its foot and away to nothing at its top: the
    // stream doesn't slow there, it thins out, so what it carried leaves at
    // speed and nothing is held where it ends.
    // (Eased, both ends: smoothly from nothing at its first point, over 50 m, and smoothly to nothing at its last, over the top eighth of it or 80 m.)
    const y0 = pts[0][1], y1 = pts[pts.length - 1][1], out = Math.max(80, (y1 - y0) * 0.125);
    const power = pts.map((p) => smooth(0, 50, p[1] - y0) * smooth(0, out, y1 - p[1]));
    const flow = pts.map((_, i) => {
      const q = pts[Math.min(i + 1, pts.length - 1)], o = pts[Math.max(i - 1, 0)];
      const tx = q[0] - o[0], ty = q[1] - o[1], tz = q[2] - o[2], tl = Math.hypot(tx, ty, tz) || 1;
      const prof = lift[i] / Math.max(u.strength, 1);
      const speed = STREAM_SPEED[u.kind] * (0.8 + 0.4 * Math.min(1.5, prof));
      lift[i] = speed * (ty / tl) * power[i];
      return [(tx / tl) * speed, (ty / tl) * speed, (tz / tl) * speed] as Vec3;
    });
    const top = Math.max(...lift, 1);
    lines.push({ pts, flow, power, heat: lift.map((w) => Math.min(1, w / top)), dy: LINE_STEP });
  }
  return lines;
}

/** The height of the ground or a block top under a point (0 for the ground; where there's none, far below the world's bottom), looking down from y. */
export function floorBelow(world: World, x: number, y: number, z: number, r = 0): number {
  // (With no ground, nothing under her but a block is a floor: far below where she's lost.)
  let best = world.bottom === undefined ? 0 : world.bottom - 1000;
  for (const b of world.blocks) {
    if (x < b.min[0] - r || x > b.max[0] + r || z < b.min[2] - r || z > b.max[2] + r) continue;
    if (b.max[1] <= y + 0.01 && b.max[1] > best) best = b.max[1];
  }
  return best;
}

/** The block a sphere at p of radius r is inside, if any. */
export function hitBlock(world: World, x: number, y: number, z: number, r: number): Block | null {
  for (const b of world.blocks) {
    if (x > b.min[0] - r && x < b.max[0] + r && y > b.min[1] - r && y < b.max[1] + r && z > b.min[2] - r && z < b.max[2] + r) return b;
  }
  return null;
}

/** The block whose top is the floor under a point (null: the ground). */
export function blockBelow(world: World, x: number, y: number, z: number): Block | null {
  let best: Block | null = null;
  for (const b of world.blocks) {
    if (x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2]) continue;
    if (b.max[1] <= y + 0.01 && (!best || b.max[1] > best.max[1])) best = b;
  }
  return best;
}
