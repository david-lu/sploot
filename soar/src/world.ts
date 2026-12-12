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
/** One cloud's main footprint and height. Its outer folds can reach beyond the box. */
export interface Cloud extends Box {
  shape?: 'heap' | 'streak' | 'sea' | 'bed' | 'ball';
}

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
export interface Line { pts: Vec3[]; flow: Vec3[]; power: number[]; heat: number[]; dy: number; /** The stream's speed at each point (m/s). */ speed: number[] }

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
  clouds: Cloud[];
  updrafts: Updraft[];
  /** Where you start, on top of the tower, and which way you face (radians about y; 0 faces +z). */
  spawn: { pos: Vec3; yaw: number };
  /**
   * With no ground: the height below which she's lost (down in the cloud that lies over the bottom of the world),
   * and back where she last started from. Without it there's ground at y = 0.
   */
  bottom?: number;
  /**
   * What's solid, when it isn't the blocks: the buildings' own walls, in the physics engine (solid.ts). With one,
   * floorBelow and hitBlock ask it, and the blocks are only where things are (which roofs the gunners keep to).
   */
  solid?: Solid;
}

/** What's solid, asked of something other than the blocks. */
export interface Solid {
  /** The height of the highest surface at or under y, straight down from (x, z); null with none. */
  floorBelow(x: number, y: number, z: number): number | null;
  /** Whether a ball of radius r at a point touches anything. */
  touches(x: number, y: number, z: number, r: number): boolean;
  /** How far (x, z) a ball of radius r has to move sideways to be out of the wall it's in; null if it's in none. */
  pushOut(x: number, y: number, z: number, r: number): [number, number] | null;
  /** Whether anything's in the way between two points. */
  blocked(a: Vec3, b: Vec3): boolean;
  /** The physics world it's all in (the engine's own; the ragdoll tumbles in it). */
  readonly rapier?: unknown;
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

  // There were sky platforms to land on here, one beside each updraft and a few on their own; there are none now.
  // (Where they'd have gone is still drawn from the random, so the rest of the world lies as it did.)
  const platform = (..._where: number[]) => {};
  for (const u of updrafts) {
    const a = rnd() * Math.PI * 2, d = u.radius * 1.6 + u.wobble + range(60, 200);
    platform(u.x + Math.cos(a) * d, u.height * range(0.3, 0.9), u.z + Math.sin(a) * d, range(26, 40));
  }
  // The first: straight ahead of the tower, past the first updraft, lower than its top.
  const u0 = updrafts[0];
  platform(u0.x + 40, 520, u0.z + u0.radius * 1.6 + u0.wobble + 200, 40);
  for (let i = 0; i < 45; i++) platform(range(-half, half), range(250, 2800), range(-half, half), range(24, 44));

  const clouds = cloudsOver(seed, size, updrafts);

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
      // The nearest point on the line: the line as one smooth curve through its points (lineCurve), found
      // among the stretches near this height by sliding along each to where it's square to the line
      // (and nothing past either end of it: a line is not a point to hang from).
      const i0 = Math.round((y - l.pts[0][1]) / l.dy), last = l.pts.length - 2, ctrl = lineCtrl(l);
      let bestD = Infinity, bi = -1, bt = 0;
      for (let i = Math.max(0, i0 - 3); i <= Math.min(last, i0 + 3); i++) {
        const a = l.pts[i], b = l.pts[i + 1];
        const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
        const raw = ((x - a[0]) * ex + (y - a[1]) * ey + (z - a[2]) * ez) / (ex * ex + ey * ey + ez * ez);
        // (Beyond the line's last point, or before its first: out of it altogether.)
        if ((i === 0 && raw < 0) || (i === last && raw > 1)) { bi = -1; break; }
        let t = Math.min(1, Math.max(0, raw));
        for (let it = 0; it < 3; it++) {
          lineCurve(ctrl, i, t, CP);
          const ox = CP.p[0] - x, oy = CP.p[1] - y, oz = CP.p[2] - z;
          const g = ox * CP.d[0] + oy * CP.d[1] + oz * CP.d[2];
          const gg = CP.d[0] ** 2 + CP.d[1] ** 2 + CP.d[2] ** 2 + ox * CP.dd[0] + oy * CP.dd[1] + oz * CP.dd[2];
          if (gg <= 1e-9) break;
          t = Math.min(1, Math.max(0, t - g / gg));
        }
        lineCurve(ctrl, i, t, CP);
        const d = Math.hypot(x - CP.p[0], y - CP.p[1], z - CP.p[2]);
        if (d < bestD) { bestD = d; bi = i; bt = t; }
      }
      if (bi < 0) continue;
      // How much of a stream reaches here: all of it on the line, fading away from it, and by how much there is at this point along it.
      const f = Math.exp(-((bestD / width) ** 2)) * Math.max(0, lineValue(l.power, bi, bt));
      if (f < 1e-3) continue;
      // The point on it, the stream there (along the curve, at its speed there) and how sharply it bends.
      lineCurve(ctrl, bi, bt, CP);
      const q: Vec3 = [CP.p[0], CP.p[1], CP.p[2]];
      const dl = Math.hypot(CP.d[0], CP.d[1], CP.d[2]) || 1;
      const sl = Math.max(1e-3, lineValue(l.speed, bi, bt));
      const dir: Vec3 = [CP.d[0] / dl, CP.d[1] / dl, CP.d[2] / dl];
      const stream: Vec3 = [dir[0] * sl, dir[1] * sl, dir[2] * sl];
      // Dragged toward the stream's velocity, and drawn in toward its core:
      // across the stream only (never along it), strongest a little off the
      // core and easing to nothing on it.
      const off: Vec3 = [x - q[0], y - q[1], z - q[2]], along = off[0] * dir[0] + off[1] * dir[1] + off[2] * dir[2];
      for (let c = 0; c < 3; c++) off[c] -= dir[c] * along;
      const od = Math.hypot(off[0], off[1], off[2]);
      const k = od > 1e-3 ? (-LINE_PULL * Math.min(1, od / 3)) / od : 0;
      for (let c = 0; c < 3; c++) got[c] += f * (LINE_GRIP * (stream[c] - vel[c]) + off[c] * k);
      // (And the bend it's carrying her round: the curve's own curvature there, speed² times it, toward the inside.
      // Continuous along the line, as its direction and its stream are: nothing steps from one point to the next.)
      {
        const dd = CP.dd, td = dd[0] * dir[0] + dd[1] * dir[1] + dd[2] * dir[2];
        for (let c = 0; c < 3; c++) round[c] += f * ((dd[c] - dir[c] * td) / (dl * dl)) * sl * sl;
      }
      heat = Math.max(heat, f * Math.min(1, Math.max(0, lineValue(l.heat, bi, bt))));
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

/**
 * A line as one smooth curve: a cubic B-spline through its points (over the
 * control points lineCtrl solves for, each end held by a mirrored one past it).
 * Its place, direction and bend all change smoothly along it, with no corner
 * at any point. Stretch i (from point i to i + 1) at t (0-1) of control points pts: its point, and
 * its first and second derivatives (per unit of t), into out.
 */
export interface CurvePoint { p: Vec3; d: Vec3; dd: Vec3 }
const CP: CurvePoint = { p: [0, 0, 0], d: [0, 0, 0], dd: [0, 0, 0] };
export function lineCurve(pts: readonly Vec3[], i: number, t: number, out: CurvePoint): CurvePoint {
  const n = pts.length;
  const at = (j: number, c: number) => (j < 0 ? 2 * pts[0][c] - pts[Math.min(n - 1, -j)][c] : j >= n ? 2 * pts[n - 1][c] - pts[Math.max(0, 2 * (n - 1) - j)][c] : pts[j][c]);
  const u = 1 - t, t2 = t * t, t3 = t2 * t;
  const b0 = (u * u * u) / 6, b1 = (3 * t3 - 6 * t2 + 4) / 6, b2 = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6, b3 = t3 / 6;
  const d0 = -(u * u) / 2, d1 = (3 * t2 - 4 * t) / 2, d2 = (-3 * t2 + 2 * t + 1) / 2, d3 = t2 / 2;
  const e0 = u, e1 = 3 * t - 2, e2 = -3 * t + 1, e3 = t;
  for (let c = 0; c < 3; c++) {
    const p0 = at(i - 1, c), p1 = at(i, c), p2 = at(i + 1, c), p3 = at(i + 2, c);
    out.p[c] = b0 * p0 + b1 * p1 + b2 * p2 + b3 * p3;
    out.d[c] = d0 * p0 + d1 * p1 + d2 * p2 + d3 * p3;
    out.dd[c] = e0 * p0 + e1 * p1 + e2 * p2 + e3 * p3;
  }
  return out;
}
/**
 * The control points that make a line's curve pass exactly through its
 * points (so it is the line, not a curve near it): solved once per line, for
 * (c[i-1] + 4c[i] + c[i+1]) / 6 = p[i], each end held on its point.
 */
const ctrls = new WeakMap<Line, Vec3[]>();
export function lineCtrl(l: Line): Vec3[] {
  let c = ctrls.get(l);
  if (c) return c;
  const p = l.pts, n = p.length;
  c = p.map((q) => [q[0], q[1], q[2]] as Vec3);
  if (n > 2) {
    // (Tridiagonal, ends fixed: Thomas's algorithm, over the inner points.)
    const m = n - 2, cp = new Float64Array(m);
    const d = Array.from({ length: m }, () => [0, 0, 0]);
    for (let k = 0; k < m; k++) {
      const i = k + 1;
      for (let ax = 0; ax < 3; ax++) {
        let r = 6 * p[i][ax];
        if (k === 0) r -= p[0][ax];
        if (k === m - 1) r -= p[n - 1][ax];
        d[k][ax] = r;
      }
    }
    let b = 4;
    cp[0] = 1 / b;
    for (let ax = 0; ax < 3; ax++) d[0][ax] /= b;
    for (let k = 1; k < m; k++) {
      b = 4 - cp[k - 1];
      cp[k] = 1 / b;
      for (let ax = 0; ax < 3; ax++) d[k][ax] = (d[k][ax] - d[k - 1][ax]) / b;
    }
    for (let k = m - 2; k >= 0; k--) for (let ax = 0; ax < 3; ax++) d[k][ax] -= cp[k] * d[k + 1][ax];
    for (let k = 0; k < m; k++) c[k + 1] = [d[k][0], d[k][1], d[k][2]];
  }
  ctrls.set(l, c);
  return c;
}
/** A value along a line (its power, heat, speed), smoothly as the curve is: the same B-spline over its values at the points. */
export function lineValue(v: readonly number[], i: number, t: number): number {
  const n = v.length;
  const at = (j: number) => (j < 0 ? 2 * v[0] - v[Math.min(n - 1, -j)] : j >= n ? 2 * v[n - 1] - v[Math.max(0, 2 * (n - 1) - j)] : v[j]);
  const u = 1 - t, t2 = t * t, t3 = t2 * t;
  return ((u * u * u) * at(i - 1) + (3 * t3 - 6 * t2 + 4) * at(i) + (-3 * t3 + 3 * t2 + 3 * t + 1) * at(i + 1) + t3 * at(i + 2)) / 6;
}
/** A line's curve sampled `sub` times a stretch (its points, and its values at them), for drawing it. */
export function sampleLine(l: Line, sub: number): { pts: Vec3[]; heat: number[] } {
  const ctrl = lineCtrl(l), pts: Vec3[] = [], heat: number[] = [], out: CurvePoint = { p: [0, 0, 0], d: [0, 0, 0], dd: [0, 0, 0] };
  for (let i = 0; i < l.pts.length - 1; i++) for (let k = 0; k < sub; k++) {
    lineCurve(ctrl, i, k / sub, out);
    pts.push([out.p[0], out.p[1], out.p[2]]);
    heat.push(Math.min(1, Math.max(0, lineValue(l.heat, i, k / sub))));
  }
  pts.push([...l.pts[l.pts.length - 1]] as Vec3);
  heat.push(l.heat[l.heat.length - 1]);
  return { pts, heat };
}

/** Lay out whole clouds independently of flight and city placement. */
function cloudsOver(seed: number, size: number, updrafts: readonly Updraft[]): Cloud[] {
  const rnd = random(seed * 31 + 5), half = size / 2;
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const clouds: Cloud[] = [];
  const cloud = (x: number, base: number, z: number, w: number, h: number, d: number, shape: Cloud['shape'] = 'heap') => {
    clouds.push({ min: [x - w / 2, base, z - d / 2], max: [x + w / 2, base + h, z + d / 2], shape });
  };

  // A shared condensation level across each cap, just above the end of the current.
  for (const u of updrafts) {
    const [x, z] = updraftCentre(u, u.height), span = u.radius * range(3.4, 6.7);
    const depth = span * range(0.5, 0.89), across = rnd() < 0.35;
    cloud(x, u.height + 20, z, across ? depth : span, span * range(0.19, 0.51), across ? span : depth);
  }

  // Leave air between the taller cumulus. Some build up from the sea, others
  // rise above the flight paths. Keep the view out from the launch district.
  const towers: { x: number; z: number; span: number }[] = [];
  for (let attempt = 0; attempt < 160 && towers.length < 15; attempt++) {
    const x = range(-half, half), z = range(-half, half), span = range(1000, 1750);
    if (Math.hypot(x, z) < 1300 + span * 0.65) continue;
    if (towers.some((t) => Math.hypot(x - t.x, z - t.z) < (span + t.span) * 0.58)) continue;
    const low = towers.length % 3 === 0 && (x < -1500 || Math.abs(z) > 1700);
    const base = low ? BOTTOM - 55 : range(1300, 2250);
    cloud(x, base, z, span * 1.45, span * range(0.69, 1.25), span * range(0.85, 1.27));
    towers.push({ x, z, span });
  }

  // Lower banks have long, wind-drawn skirts. The high streaks are much
  // thinner and share the prevailing wind direction across the whole sky.
  for (let i = 0; i < 38; i++) {
    const x = range(-half, half), z = range(-half, half), w = range(580, 1270);
    if (Math.hypot(x, z) < 950 + w / 2) continue;
    const base = i % 4 === 0 ? BOTTOM - 55 : range(480, 1350);
    cloud(x, base, z, w, w * range(0.12, 0.35), w * range(0.44, 0.8));
  }
  for (let i = 0; i < 26; i++) {
    const w = range(850, 1900);
    cloud(range(-half, half), range(3300, 4000), range(-half, half), w, w * range(0.065, 0.16), w * range(0.32, 0.57), 'streak');
  }

  // A continuous deep layer under interlocking banks. The same undulating
  // ridges drive their width and height, so peaks gather and valleys wind.
  const edge = half + 600;
  for (let x = -edge; x <= edge; x += 420) for (let z = -edge; z <= edge; z += 420) {
    cloud(x, BOTTOM - 210, z, 1200, range(175, 205), 1080, 'bed');
  }
  for (let x = -edge; x <= edge; x += 180) for (let z = -edge; z <= edge; z += 180) {
    const cx = x + range(-65, 65), cz = z + range(-65, 65);
    const bend = 145 * Math.sin(cx * 0.004 + cz * 0.002) + 75 * Math.sin(cz * 0.008 - cx * 0.004);
    const swell = Math.sin((cz + 0.48 * cx + bend) * 0.007) + 0.7 * Math.cos(cx * 0.006 - cz * 0.003 + 1.4);
    const ridge = smooth(-0.85, 1.5, swell);
    const w = range(325, 465) + ridge * 120, d = range(245, 350) + ridge * 85;
    const h = range(85, 135) + ridge * range(135, 320);
    cloud(cx, BOTTOM - 85, cz, w, h, d, 'sea');
  }
  return clouds;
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
    lines.push({ pts, flow, power, heat: lift.map((w) => Math.min(1, w / top)), dy: LINE_STEP, speed: flow.map((v) => Math.hypot(v[0], v[1], v[2])) });
  }
  return lines;
}

/** The height of the ground or a block top under a point (0 for the ground; where there's none, far below the world's bottom), looking down from y. */
export function floorBelow(world: World, x: number, y: number, z: number, r = 0): number {
  // (With no ground, nothing under her but a block is a floor: far below where she's lost.)
  if (world.solid) return world.solid.floorBelow(x, y, z) ?? (world.bottom ?? 0) - 1000;
  let best = world.bottom === undefined ? 0 : world.bottom - 1000;
  for (const b of world.blocks) {
    if (x < b.min[0] - r || x > b.max[0] + r || z < b.min[2] - r || z > b.max[2] + r) continue;
    if (b.max[1] <= y + 0.01 && b.max[1] > best) best = b.max[1];
  }
  return best;
}

/** The block a sphere at p of radius r is inside, if any. */
export function hitBlock(world: World, x: number, y: number, z: number, r: number): Block | null {
  // (A building's wall: no block of its own to name, so a rock where it is.)
  if (world.solid) return world.solid.touches(x, y, z, r) ? { kind: 'rock', min: [x - r, y - r, z - r], max: [x + r, y + r, z + r] } : null;
  for (const b of world.blocks) {
    if (x > b.min[0] - r && x < b.max[0] + r && y > b.min[1] - r && y < b.max[1] + r && z > b.min[2] - r && z < b.max[2] + r) return b;
  }
  return null;
}

/** The block whose top is the floor under a point (null: the ground). */
export function blockBelow(world: World, x: number, y: number, z: number): Block | null {
  if (world.solid) return null;
  let best: Block | null = null;
  for (const b of world.blocks) {
    if (x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2]) continue;
    if (b.max[1] <= y + 0.01 && (!best || b.max[1] > best.max[1])) best = b;
  }
  return best;
}
