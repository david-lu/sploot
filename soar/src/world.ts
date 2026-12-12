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
/** A cloud: a heap (a cumulus, flat-based and rounded up over its box: the usual), or a lens (flat above and below: lenticulars, anvils' tops). */
export interface Cloud extends Box {
  /** (A ball: one round puff exactly the box's size: what the sculpted formations are built of.) */
  shape?: 'heap' | 'lens' | 'ball';
  /** The whole formation it's part of, if it's one sculpted form: its middle and half extents (it's shaded as that one form, its sunward side lit, its far side and base one shadow). */
  form?: { centre: [number, number, number]; extent: [number, number, number] };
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

  // Clouds: a cumulus of blocks capping each updraft, and more scattered (each up to twice as big as they first were).
  const clouds: Cloud[] = [];
  const puff = (cx: number, cy: number, cz: number, spread: number, n: number) => {
    for (let k = 0; k < n; k++) {
      const w = range(0.35, 0.8) * spread, d = range(0.35, 0.8) * spread, h = range(0.15, 0.4) * spread;
      const x = cx + range(-0.5, 0.5) * spread, z = cz + range(-0.5, 0.5) * spread, y = cy + range(0, 0.35) * spread;
      clouds.push({ min: [x - w / 2, y, z - d / 2], max: [x + w / 2, y + h, z + d / 2] });
    }
  };
  for (const u of updrafts) { const [cx, cz] = updraftCentre(u, u.height); puff(cx, u.height + 10, cz, u.radius * range(2.6, 5.2), 5 + Math.floor(rnd() * 5)); }
  for (let i = 0; i < 110; i++) puff(range(-half, half), range(500, 3600), range(-half, half), range(80, 640) * (rnd() < 0.2 ? 2 : 1), 3 + Math.floor(rnd() * 5));
  clouds.push(...formations(random(seed * 31 + 5), half));

  // The sea rolls in winding banks. Bend the ridges and break them up across the wind
  // so that the hollows join up without turning into parallel stripes.
  for (let x = -size / 2 - 600; x <= size / 2 + 600; x += 240) for (let z = -size / 2 - 600; z <= size / 2 + 600; z += 240) {
    const cx = x + range(-140, 140), cz = z + range(-140, 140);
    const bend = 110 * Math.sin(cx * 0.005 + cz * 0.002) + 60 * Math.sin(cz * 0.009 - cx * 0.004);
    const swell = Math.sin((cz + 0.48 * cx + bend) * 0.007 + 0.85) + 0.7 * Math.cos(cx * 0.007 - cz * 0.003 + 1.4);
    const bank = smooth(-0.7, 1.3, swell);
    const y = BOTTOM - range(25, 50);
    const w = range(300, 440) * (0.78 + 0.45 * bank), d = range(230, 350) * (0.65 + 0.6 * bank);
    const h = range(38, 83) + bank * range(135, 255);

    // A broad body, a low shoulder and a crest, shaded together as one cloud.
    const form: Cloud['form'] = { centre: [cx, y + 0.32 * h, cz], extent: [0.6 * w, 0.75 * h, 0.6 * d] };
    clouds.push({ min: [cx - w / 2, y, cz - d / 2], max: [cx + w / 2, y + h, cz + d / 2], shape: 'ball', form });
    for (let k = 0; k < 2; k++) {
      const px = cx + w * range(-0.48, 0.48), pz = cz + d * range(-0.38, 0.38);
      const a = w * range(0.2, 0.45), b = d * range(0.2, 0.5);
      const base = y + h * (k === 0 ? range(0.15, 0.35) : range(0.45, 0.73));
      const top = base + h * range(0.45, 0.8) + range(-8, 8);
      clouds.push({ min: [px - a, base, pz - b], max: [px + a, top, pz + b], shape: 'ball', form });
    }
  }
  // And under those, so there's no seeing down between them: broad flat ones, edge over edge.
  for (let x = -size / 2 - 600; x <= size / 2 + 600; x += 480) for (let z = -size / 2 - 600; z <= size / 2 + 600; z += 480) {
    const cx = x + range(-80, 80), cz = z + range(-80, 80), w = range(860, 1000), h = range(110, 150), top = BOTTOM - 45 + range(-15, 15);
    clouds.push({ min: [cx - w / 2, top - h, cz - w / 2], max: [cx + w / 2, top, cz + w / 2], shape: 'ball' });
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

/**
 * The big clouds, in shapes of their own (from a random of their own, so the rest of the world's layout
 * doesn't depend on them), none over the tower where she starts:
 * - towering cumulus: heaps of puffs stacked up, leaning and bulging as they climb, a few rising straight
 *   out of the sea of cloud at the bottom, a couple of kilometres tall;
 * - anvils: towers whose tops spread out flat and wide;
 * - banks: broad, lumpy heaps billowing up off the sea, among the rocks' feet;
 * - rolls: long low ropes of cloud lying just over the sea;
 * - lenticulars: smooth lenses, high up.
 */
function formations(rnd: () => number, half: number): Cloud[] {
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const out: Cloud[] = [];
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, shape?: Cloud['shape']) =>
    out.push({ min: [x - w / 2, y, z - d / 2], max: [x + w / 2, y + h, z + d / 2], shape: shape ?? 'heap' });
  // (Somewhere clear of the tower and the way off it.)
  const spot = (clear: number): [number, number] => {
    for (;;) { const x = range(-half, half), z = range(-half, half); if (Math.hypot(x, z - 600) > clear) return [x, z]; }
  };
  // The sculpted formations: built of balls, big, middling and small, each formation shaded as one form.
  type Form = NonNullable<Cloud['form']>;
  const formAt = (x: number, base: number, z: number, a: number, H: number, c: number): Form => ({ centre: [x, base + 0.35 * H, z], extent: [a, 0.65 * H, c] });
  const ball = (x: number, y: number, z: number, r: number, form?: Form, squash = 1) =>
    out.push({ min: [x - r, y - r * squash, z - r], max: [x + r, y + r * squash, z + r], shape: 'ball', form });
  // A cumulonimbus, the summer giant: a trunk of great bulges swelling and narrowing as it climbs kilometres, knobbed
  // all over, turrets boiling up off its shoulders to their own heights, and its top spread into an anvil with a dome
  // punched up through the middle.
  const giant = (x: number, z: number, w: number, h: number) => {
    const base = BOTTOM - 60, F = formAt(x, base, z, w * 0.8, h * 0.85, w * 0.8);
    const lx = range(-0.15, 0.15) * w, lz = range(-0.15, 0.15) * w, phase = range(0, 6), levels = 8;
    for (let k = 0; k < levels; k++) {
      const f = k / (levels - 1), y = base + f * h * 0.7;
      const R = w * 0.5 * (1 - 0.42 * f + 0.16 * Math.sin(f * 8 + phase)), cx = x + lx * f, cz = z + lz * f;
      ball(cx, y + R * 0.5, cz, R * 0.85, F);
      const n = 6 + Math.floor(rnd() * 3);
      for (let j = 0; j < n; j++) {
        const a = (j / n) * Math.PI * 2 + range(-0.3, 0.3), rb = R * range(0.48, 0.66);
        ball(cx + Math.cos(a) * R * 0.62, y + R * range(0.3, 0.7), cz + Math.sin(a) * R * 0.62, rb, F);
        // (Knobs on its outside, and smaller ones on those.)
        const a2 = a + range(-0.25, 0.25), rk = rb * range(0.4, 0.6);
        ball(cx + Math.cos(a2) * (R * 0.62 + rb * 0.85), y + R * range(0.4, 0.95), cz + Math.sin(a2) * (R * 0.62 + rb * 0.85), rk, F);
        if (rnd() < 0.6) ball(cx + Math.cos(a2 + 0.2) * (R * 0.62 + rb + rk * 0.7), y + R * range(0.6, 1.1), cz + Math.sin(a2 + 0.2) * (R * 0.62 + rb + rk * 0.7), rk * 0.55, F);
      }
    }
    // Turrets.
    for (let t = 0; t < 5; t++) {
      const a = (t / 5) * Math.PI * 2 + range(-0.4, 0.4);
      let r = w * range(0.16, 0.24), y = base + h * range(0.3, 0.58), o = w * range(0.3, 0.42);
      for (let k = 0; k < 4; k++) {
        ball(x + Math.cos(a) * o, y, z + Math.sin(a) * o, r, F);
        for (let j = 0; j < 3; j++) { const b2 = a + range(-1.4, 1.4); ball(x + Math.cos(a) * o + Math.cos(b2) * r * 0.8, y + r * range(0, 0.6), z + Math.sin(a) * o + Math.sin(b2) * r * 0.8, r * range(0.4, 0.55), F); }
        y += r * 1.05; o += r * 0.12; r *= 0.8;
      }
    }
    // The anvil: flattened, spread wide of the trunk one way more than the other, ragged-edged; a dome through it.
    const top = base + h * 0.78, thick = h * 0.07, ax = x + lx + range(-0.3, 0.3) * w, az = z + lz + range(-0.3, 0.3) * w;
    const FA: Form = { centre: [ax, top, az], extent: [w * 1.4, thick * 1.6, w * 1.1] };
    ball(ax, top, az, w * 0.8, FA, thick / (w * 0.8));
    for (let j = 0; j < 12; j++) {
      const a = (j / 12) * Math.PI * 2 + range(-0.2, 0.2), r = w * range(0.36, 0.52), o = range(0.75, 1.05);
      ball(ax + Math.cos(a) * w * 0.9 * o, top + range(-0.2, 0.2) * thick, az + Math.sin(a) * w * 0.68 * o, r, FA, thick * range(0.7, 1) / r);
    }
    ball(x + lx, top + thick * 0.6, z + lz, w * 0.26, F);
    ball(x + lx + w * 0.12, top + thick * 0.4, z + lz - w * 0.1, w * 0.17, F);
  };
  // Three of them, far off and apart: one each way round the tower's horizon.
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + range(-0.5, 0.5), o = range(0.62, 0.86) * half;
    giant(Math.cos(a) * o, Math.sin(a) * o + 600, range(1050, 1450), range(2400, 3000));
  }
  // The spiral: a storm's wall wound in on itself round a clear eye, a kilometre high at the eye and falling away
  // along its arm as it unwinds.
  {
    const [sx, sz] = spot(3000), turn = range(0, 6), F = formAt(sx, BOTTOM - 60, sz, 2400, 1250, 2400);
    for (let t = 0.8; t < 13.5;) {
      const R = 240 + 155 * t, r = (115 + 13 * t) * range(0.85, 1.15), wall = 260 + 950 * Math.exp(-t / 5);
      const x = sx + Math.cos(t + turn) * R, z = sz + Math.sin(t + turn) * R;
      for (let y = BOTTOM - 40 + r * 0.5; y < BOTTOM + wall; y += r * 1.05)
        ball(x + range(-0.25, 0.25) * r, y, z + range(-0.25, 0.25) * r, r * (y > BOTTOM + wall - r * 1.2 ? 0.75 : 1), F);
      t += (r * 1.15) / R;
    }
  }
  // Gates: rings of cloud standing on edge, to fly through.
  for (let i = 0; i < 9; i++) {
    const [x, z] = spot(500), y = range(650, 2300), R = range(190, 300), r = R * range(0.2, 0.27), yaw = range(0, Math.PI);
    const F: Form = { centre: [x, y, z], extent: [R + r, R + r, R + r] };
    const n = Math.round((2 * Math.PI * R) / (r * 1.05));
    for (let j = 0; j < n; j++) {
      const a = (j / n) * Math.PI * 2, u = Math.cos(a) * R, rr = r * range(0.85, 1.2);
      ball(x + u * Math.cos(yaw), y + Math.sin(a) * R, z + u * Math.sin(yaw), rr, F);
      if (rnd() < 0.5) ball(x + u * Math.cos(yaw) + range(-0.6, 0.6) * r, y + Math.sin(a) * R + range(-0.6, 0.6) * r, z + u * Math.sin(yaw) + range(-0.6, 0.6) * r, rr * 0.55, F);
    }
  }
  // Arches: great bows of cloud springing from the sea and back to it.
  for (let i = 0; i < 4; i++) {
    const [x, z] = spot(1400), span = range(1300, 2300), apex = span * range(0.38, 0.55), yaw = range(0, Math.PI);
    const F = formAt(x, BOTTOM - 40, z, span * 0.55, apex * 1.15, span * 0.2);
    for (let f = 0; f <= 1.0001;) {
      const u = (f - 0.5) * span, y = BOTTOM - 20 + apex * Math.sin(f * Math.PI), r = (95 + 90 * Math.pow(Math.abs(2 * f - 1), 1.5)) * range(0.9, 1.15);
      ball(x + u * Math.cos(yaw), y, z + u * Math.sin(yaw), r, F);
      for (let j = 0; j < 2; j++) ball(x + u * Math.cos(yaw) + range(-0.7, 0.7) * r, y + range(-0.3, 0.8) * r, z + u * Math.sin(yaw) + range(-0.7, 0.7) * r, r * range(0.45, 0.65), F);
      f += (r * 0.95) / (span * 1.5);
    }
  }
  // Mackerel skies: high fields of little clouds in rippled rows, each row's puffs nearly touching, the rows apart.
  for (let i = 0; i < 3; i++) {
    const [x, z] = spot(800), y = range(3300, 3900), yaw = range(0, Math.PI), rows = 12 + Math.floor(rnd() * 6), len = range(2200, 3400), gap = range(210, 260);
    for (let k = 0; k < rows; k++) {
      const v = (k - rows / 2) * gap, ripple = range(0, 6);
      for (let u = -len / 2; u < len / 2;) {
        const r = range(58, 92) * (1 - 0.5 * Math.abs(u / (len / 2)) ** 3);
        const w = v + Math.sin(u / 380 + ripple) * 55 + range(-14, 14);
        if (rnd() < 0.88) ball(x + u * Math.cos(yaw) - w * Math.sin(yaw), y + range(-12, 12), z + u * Math.sin(yaw) + w * Math.cos(yaw), r, undefined, 0.55);
        u += r * range(1.5, 2.1);
      }
    }
  }
  // A towering cumulus: broad and flat-based, heaped up into rounded domes as it climbs, narrowing to a
  // cauliflower top: layer on layer of overlapping domes round a middle that leans a little.
  const tower = (x: number, z: number, base: number, width: number, height: number, top = 0.4) => {
    const layers = Math.max(3, Math.round(height / (width * 0.22)));
    const lean = [range(-0.12, 0.12) * width, range(-0.12, 0.12) * width];
    const from = out.length;
    for (let k = 0; k < layers; k++) {
      const f = k / (layers - 1), y = base + f * height * 0.8;
      // (Broadest at its base, narrowing smoothly up it.)
      const r = width * 0.5 * (1 - (1 - top) * f ** 1.2) * range(0.92, 1.06);
      const cx = x + lean[0] * f, cz = z + lean[1] * f;
      box(cx, y, cz, r * 1.6, r * 0.7, r * 1.6);
      // (Domes round its rim, overlapping each other, most of them within its outline.)
      const domes = 5 + Math.floor(rnd() * 3);
      for (let j = 0; j < domes; j++) {
        const a = (j / domes) * Math.PI * 2 + range(-0.3, 0.3), o = r * range(0.35, 0.55), s = r * range(0.7, 0.95);
        box(cx + Math.cos(a) * o, y + range(0, 0.18) * r, cz + Math.sin(a) * o, s, s * 0.7, s);
      }
    }
    // (The whole of it one form.)
    const F = formAt(x + lean[0] * 0.5, base, z + lean[1] * 0.5, width * 0.62, height, width * 0.62);
    for (let k = from; k < out.length; k++) out[k].form = F;
    return { x: x + lean[0], z: z + lean[1], y: base + height * 0.8 };
  };
  // Towering cumulus: five from the sea, the rest from the middle heights.
  for (let i = 0; i < 7; i++) {
    const [x, z] = spot(1300), fromSea = i < 4, w = range(1000, 1800);
    tower(x, z, fromSea ? BOTTOM - 40 : range(400, 1300), w, w * range(0.8, 1.25));
  }
  // Anvils: a tower, then its top spread out flat (a wide lens, and puffs under its edge).
  for (let i = 0; i < 2; i++) {
    const [x, z] = spot(1500), w = range(1000, 1400), t = tower(x, z, rnd() < 0.5 ? BOTTOM - 40 : range(200, 600), w, w * range(1.3, 1.7), 0.6);
    const sw = w * range(1.8, 2.4), sd = w * range(1.3, 1.7), drift = [range(-0.4, 0.4) * w, range(-0.4, 0.4) * w];
    box(t.x + drift[0], t.y, t.z + drift[1], sw, range(150, 220), sd, 'lens');
    for (let j = 0; j < 6; j++) {
      const a = (j / 6) * Math.PI * 2, s = w * range(0.5, 0.8);
      box(t.x + drift[0] + Math.cos(a) * sw * 0.32, t.y - s * 0.25, t.z + drift[1] + Math.sin(a) * sd * 0.32, s, s * 0.45, s);
    }
  }
  // Banks: broad, lumpy heaps billowing up off the sea.
  for (let i = 0; i < 9; i++) {
    const [x, z] = spot(1000), w = range(900, 1700), d = w * range(0.5, 0.9), a = range(0, Math.PI);
    const n = 8 + Math.floor(rnd() * 6);
    for (let j = 0; j < n; j++) {
      const u = range(-0.5, 0.5) * w, v = range(-0.5, 0.5) * d, s = range(250, 520) * (1 - Math.abs(u / w));
      const h = range(200, 650) * (1.2 - Math.hypot(u / w, v / d));
      box(x + u * Math.cos(a) - v * Math.sin(a), BOTTOM - 30, z + u * Math.sin(a) + v * Math.cos(a), s + 150, Math.max(260, h), s + 150);
    }
  }
  // Rolls: long ropes of cloud just over the sea, each a chain of puffs, swelling and thinning along it.
  for (let i = 0; i < 7; i++) {
    const [x, z] = spot(800), len = range(1500, 3200), a = range(0, Math.PI), y = range(80, 180);
    const n = Math.round(len / 110);
    for (let j = 0; j <= n; j++) {
      const f = j / n, s = range(150, 220) * (0.55 + 0.45 * Math.sin(f * Math.PI)) * (1 + 0.25 * Math.sin(f * 11 + i));
      const bend = Math.sin(f * Math.PI * range(0.8, 1.6)) * 180, u = (f - 0.5) * len;
      box(x + u * Math.cos(a) - bend * Math.sin(a), y + range(-15, 15), z + u * Math.sin(a) + bend * Math.cos(a), s, s * 0.75, s);
    }
  }
  // Lenticulars: smooth lenses, high up.
  for (let i = 0; i < 6; i++) {
    const [x, z] = spot(1200), w = range(600, 1200), d = w * range(0.45, 0.7);
    // (One smooth lens, or now and then a smaller one resting just on it: not a stack of plates.)
    const y = range(2300, 3100);
    box(x, y, z, w, range(160, 220), d, 'lens');
    if (rnd() < 0.35) box(x + range(-80, 80), y + range(110, 150), z + range(-60, 60), w * 0.6, range(120, 160), d * 0.6, 'lens');
  }
  return out;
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
