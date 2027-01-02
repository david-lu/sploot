/**
 * soar's world as plain data, with no renderer in it: the ground (y = 0),
 * blocks you can stand on and crash into, clouds (blocks you fly through)
 * and updrafts (columns of rising air). The renderer draws it; flight.ts
 * flies in it. Metres, y up.
 */

import type RAPIER from '@dimforge/rapier3d-compat';
import { layoutLineup, layoutRuins, type RuinPlan } from './ruins';
import { FIRST_CLIMB, avenues } from './capital';
import { placeCurrents } from './updraftLayout';

export type Vec3 = [number, number, number];

/** 45 degrees from level. Allow for float32 mesh normals at the boundary. */
export const WALKABLE_Y = Math.SQRT1_2;
export const NORMAL_EPS = 1e-4;
export const walkable = (normal: Vec3) => normal[1] >= WALKABLE_Y - NORMAL_EPS;

/** An axis-aligned box. */
export interface Box { min: Vec3; max: Vec3 }

export interface Block extends Box { kind: 'rock' | 'tower' | 'platform' }
/** One cloud's main footprint and height. Its outer folds can reach beyond the box. */
export interface Cloud extends Box {
  /** Reproduce this silhouette independently of neighbouring clouds. */
  seed?: number;
  shape?: 'heap' | 'streak' | 'sea' | 'bed' | 'ball';
  /** High cumulus can build a single column or a pair of staggered crowns. */
  profile?: 'tower' | 'bank';
}

export type UpdraftKind = 'thermal' | 'twister' | 'column' | 'pulse' | 'ribbon' | 'jet' | 'rail' | 'staircase';

/** One centreline, in order from the foot to the top. */
export interface Updraft {
  kind: UpdraftKind;
  points: UpdraftPoint[];
  /** Broad, sustained lift on the cross-map routes. */
  crossing?: boolean;
  /** The original radius before narrowing the rideable air. */
  capRadius?: number;
}

export interface UpdraftPoint {
  pos: Vec3;
  /** Air speed along the tangent (m/s). */
  directionIntensity: number;
  /** Distance from the axis to the soft edge (m). */
  width: number;
  /** Signed tangential speed at full width (m/s), positive about the tangent by the right-hand rule. */
  rotationIntensity: number;
}

/** Each kind's name, for the HUD. */
export const UPDRAFT_NAMES: Record<UpdraftKind, string> = {
  thermal: 'Thermal', twister: 'Twister', column: 'Column', pulse: 'Pulse', ribbon: 'Ribbons', jet: 'Jet', rail: 'Rail', staircase: 'Staircase',
};

export interface World {
  size: number;
  blocks: Block[];
  clouds: Cloud[];
  updrafts: Updraft[];
  /** Starting position and heading (radians about y, 0 faces +z). */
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
  /**
   * The generated ruins (ruins.ts): the sections city.ts draws and the physics hits. Their floors are among the
   * blocks. Without them, the city fits the baked pack of buildings to the blocks instead.
   */
  ruins?: RuinPlan;
  /** A moving surface, sampled at the physics clock or ahead for landing. */
  movingFloor?: { minHeight: number; sample(x: number, z: number, ahead?: number): Footing | null };
}

/** A spot fixed to the skin. at() follows that same spot through a turn or bend. */
export interface Footing {
  point: Vec3;
  normal: Vec3;
  at(ahead: number): Vec3;
  /** Change in the support's heading since this contact was sampled, in radians. */
  turn?(ahead: number): number;
}

/** First contact along a move. The normal points back towards the moving shape. */
export interface SurfaceHit {
  fraction: number; point: Vec3; normal: Vec3; moving?: boolean;
  /** Signed overlap at contact, measured when refining a ball's normal. */
  depth?: number;
}

/** A box's dimensions, an upright drum, or the points of a convex hull in local metres. */
export type RoofShape = Vec3 | { radius: number; height: number } | { vertices: Float32Array };

/** What's solid, asked of something other than the blocks. */
export interface Solid {
  /** Is the entire ball inside the region with all its walls loaded? */
  loadedAround?(point: Vec3, radius: number): boolean;
  /** Recheck an approach as soon as the rooftop equipment changes. */
  readonly propRevision?: number;
  /** Ignore rooftop props when looking for the building's own top slab. */
  floorBelow(x: number, y: number, z: number, buildingsOnly?: boolean): number | null;
  /** Nearby fixed surface at a foot's expected height, including the triangle's orientation. */
  footContact?(x: number, y: number, z: number, reach?: number): { point: Vec3; normal: Vec3 } | null;
  /** First fixed surface in a unit direction, including steep faces. */
  fixedHit?(from: Vec3, direction: Vec3, reach: number): { point: Vec3; normal: Vec3 } | null;
  /** The actual top storey is loaded before the rest of this building. */
  roofReady?(block: Block): boolean;
  /** One fixed piece of equipment. Release it when its roof streams out. */
  addRoofProp?(foot: Vec3, shape: RoofShape, yaw: number, scale?: number): () => void;
  /** Raise the floor under a body spanning a gap between rooftop props. */
  propGapFloor?(x: number, y: number, z: number, radius: number, floor: number): number;
  /** Whether a ball of radius r at a point touches anything. */
  touches(x: number, y: number, z: number, r: number): boolean;
  /** Sweep a ball, or an upright capsule of the given total height, between two centres.
   * For a bouncing ball, refine the normal against the struck surface. */
  sweep(from: Vec3, to: Vec3, radius: number, height?: number, refineNormal?: boolean): SurfaceHit | null;
  /** Room for an upright capsule. Ignore equipment when restoring a rooftop crew. */
  canStand(x: number, floor: number, z: number, height: number, radius: number, buildingsOnly?: boolean): boolean;
  /** How far (x, z) a ball of radius r has to move sideways to be out of the wall it's in; null if it's in none. */
  pushOut(x: number, y: number, z: number, r: number): [number, number] | null;
  /** Whether anything's in the way, optionally recording the first face hit. */
  blocked(a: Vec3, b: Vec3, first?: Pick<SurfaceHit, 'fraction' | 'normal'>): boolean;
  /** Upward faces of fixed shapes under a point, highest first, as pairs of height and 1 where level enough
   * to stand on. Stops once a face leaves less than `headroom` above the bottom. */
  surfaces?(x: number, z: number, top: number, bottom: number, out: number[], headroom?: number): void;
  /** Room among fixed shapes for an upright drum standing on a flat base. */
  roomFor?(x: number, bottom: number, z: number, height: number, radius: number): boolean;
  /** Whether any fixed shape reaches into a box. */
  anythingIn?(min: Vec3, max: Vec3): boolean;
  /** Told the bounds of whatever fixed collision arrives or leaves. */
  onChange?: (min: Vec3, max: Vec3) => void;
  /** The physics world it's all in (the engine's own; the ragdoll tumbles in it). */
  readonly rapier?: RAPIER.World;
}

/** How far down the world goes (m): below it, in the cloud, she's lost. */
export const BOTTOM = -90;

const DISTRICT_SIZE = 8000;
const WORLD_SIZE = 2 * DISTRICT_SIZE;
/** The banks overlap the city limits by 600 m on each side. */
export const SEA_SIZE = WORLD_SIZE + 1200;
export const SEA_BASE = BOTTOM - 85;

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

/** The playable map surrounds the launch point. Keep the old 8 km
 * district as the seed for the capital, its landmarks and its currents. */
export function makeWorld(seed?: number, { ruins = false as boolean | 'lineup' } = {}): World {
  seed ??= ruins === true ? 107 : 7;
  const rnd = random(seed);
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const size = ruins === true ? WORLD_SIZE : DISTRICT_SIZE;
  const half = DISTRICT_SIZE / 2 - 300;

  const blocks: Block[] = [];
  // The capital's keep rises above its inner ring. The lineup and
  // legacy mesas keep their original launch platform.
  const towerH = ruins === true ? 1280 : 600;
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
  const specs: PathSpec[] = [];
  const kinds: UpdraftKind[] = ['thermal', 'twister', 'column', 'pulse', 'ribbon', 'jet', 'jet', 'rail', 'rail', 'staircase', 'staircase'];
  // Keep the full rise and fall of each band within the strong 80–95 m/s range.
  const flow = (amplitude = 0) => ({ strength: range(80 + amplitude, 95 - amplitude), amplitude });
  const updraft = (kind: UpdraftKind, x: number, z: number, big = false): PathSpec => {
    const spin = rnd() < 0.5 ? 1 : -1;
    const base = { kind, x, z, turn: rnd() * Math.PI * 2, bandGap: 150, tilt: [0, 0] as [number, number] };
    const height = big ? range(1600, 2200) : range(900, 3200);
    switch (kind) {
      // A broad corkscrew with a little banding.
      case 'thermal': return { ...base, height, radius: range(140, 200), ...flow(4), swirl: spin * range(22, 32), wobble: range(40, 90), pitch: range(500, 800), bandGap: range(180, 260) };
      // A wide spiral with fast-spinning outer air.
      case 'twister': return { ...base, height, radius: range(190, 260), ...flow(), swirl: spin * range(58, 78), wobble: range(150, 240), pitch: range(420, 640) };
      // Wide and steady, nearly straight.
      case 'column': return { ...base, height, radius: range(160, 230), ...flow(1.5), swirl: spin * range(10, 16), wobble: range(15, 35), pitch: range(700, 1000), bandGap: 300 };
      // The largest swings in speed from band to band.
      case 'pulse': return { ...base, height, radius: range(130, 180), ...flow(7), swirl: spin * range(26, 36), wobble: range(40, 80), pitch: range(450, 650), bandGap: range(110, 170) };
      // Width and rotation change most along a ribbon.
      case 'ribbon': return { ...base, height, radius: range(140, 190), ...flow(3.5), swirl: spin * range(33, 47), wobble: range(50, 100), pitch: range(350, 550), bandGap: range(210, 320) };
      // Narrow, steep and steady.
      case 'jet': return { ...base, height: range(1500, 3400), radius: range(95, 140), ...flow(), swirl: spin * range(18, 30), wobble: range(5, 20), pitch: range(800, 1200) };
      // A slanted column: the air runs up it like a rail, carrying you along as you climb.
      case 'rail': {
        const a = rnd() * Math.PI * 2, k = range(0.6, 1.3);
        return { ...base, height: range(800, 1700), radius: range(80, 120), ...flow(), swirl: spin * range(2, 5), wobble: 0, pitch: 1000, tilt: [Math.cos(a) * k, Math.sin(a) * k] };
      }
      // A wide corkscrew to spiral up, a staircase round the sky.
      case 'staircase': return { ...base, height, radius: range(170, 230), ...flow(3), swirl: spin * range(25, 40), wobble: range(220, 360), pitch: range(500, 800), bandGap: 200 };
    }
  };
  const first: [number, number, UpdraftKind][] = [[0, 700, 'thermal'], [260, 1900, 'twister'], [-320, 3200, 'ribbon']];
  for (const [x, z, k] of first) specs.push(updraft(k, x, z, true));
  for (let i = 0; i < 260; i++) {
    const x = range(-half, half), z = range(-half, half);
    if (!clear(x, z, 300)) continue;
    if (specs.some((u) => Math.hypot(u.x - x, u.z - z) < u.radius * 1.6 + u.wobble + 130)) continue;
    specs.push(updraft(kinds[Math.floor(rnd() * kinds.length)], x, z));
  }

  const options = { half, cloud: BOTTOM - 60, floor: BOTTOM - 200, launch: { size: ruins === true ? 28 : 14, top: towerH } };
  const edge = size / 2 - 300;
  const city: { plan: RuinPlan; blocks: Block[]; spawn?: World['spawn'] } | undefined =
    ruins === true ? layoutRuins(seed, { ...options, playHalf: edge })
    : ruins === 'lineup' ? layoutLineup(seed, options) : undefined;
  let fixed = 0;
  if (city?.spawn) {
    // Keep the original thermal lined up with the two city gates. Spread
    // additional currents across the open country beyond the old district.
    const centre = city.plan.buildings[0];
    for (const u of specs) { u.x += centre.x; u.z += centre.z; }
    for (let i = 0; i < 360; i++) {
      const x = range(-edge, edge), z = range(-edge, edge);
      if (Math.max(Math.abs(x - centre.x), Math.abs(z - centre.z)) < half) continue;
      if (specs.some(u => Math.hypot(u.x - x, u.z - z) < u.radius * 1.6 + u.wobble + 270)) continue;
      specs.push(updraft(kinds[Math.floor(rnd() * kinds.length)], x, z));
    }
    // A low catch off the right corner, a taller spiral beyond it
    // and a slanting climb on the left.
    const yaw = city.spawn.yaw, c = Math.cos(yaw), s = Math.sin(yaw);
    const local = (side: number, ahead: number): [number, number] => [side * c + ahead * s, ahead * c - side * s];
    const bearing = yaw + FIRST_CLIMB;
    const climb = (r: number): [number, number] => [r * Math.sin(bearing), r * Math.cos(bearing)];
    const routes: PathSpec[] = [
      { ...specs[0], radius: 102, wobble: 19 },
      { ...updraft('ribbon', ...climb(120)), radius: 114, height: 2150, swirl: 7, strength: 91,
        turn: Math.PI - bearing, pitch: 1140, wobble: 6, tilt: climb(0.69), crossing: true },
      { ...updraft('twister', ...local(-592, 1050)), radius: 182, height: 1860, swirl: 63,
        turn: -yaw - 1.2, wobble: 119, tilt: local(-0.16, 0.12) },
      { ...updraft('rail', ...local(544, 1080)), radius: 128, height: 1250, tilt: local(0.72, 0.48) },
    ];
    // Alternate tall and low spirals on the circuit beyond the city wall.
    // Leave room for the player to bank across the open end of each avenue.
    for (const [i, angle] of avenues(seed).entries()) {
      const r = range(1680, 1940);
      const kind = (['column', 'ribbon', 'thermal', 'pulse'] as const)[i % 4];
      const path = updraft(kind, centre.x + r * Math.sin(angle), centre.z + r * Math.cos(angle));
      routes.push({ ...path, radius: range(110, 157), wobble: range(32, 62),
        height: i % 2 ? range(980, 1450) : range(1710, 2160) });
    }
    // Reuse the wind budget so the number of cloud caps stays stable.
    fixed = routes.length;
    specs.splice(0, fixed, ...routes);
    // Keep the winding and slanted currents between the longer rides.
    // These broad columns rise well above even the tallest ordinary roofs.
    const count = Math.min(154, specs.length - fixed);
    for (let i = fixed; i < fixed + count; i++) {
      specs[i] = { ...specs[i], kind: 'column', crossing: true, height: range(2150, 2650),
        radius: range(255, 280), wobble: range(12, 23), pitch: range(1250, 1970),
        strength: range(88, 93), amplitude: 1.5, tilt: [0, 0], swirl: range(9, 15) * Math.sign(specs[i].swirl) };
    }
  }
  const paths = specs.map(makeUpdraft);
  const updrafts = city?.spawn ? placeCurrents(paths, fixed, city.plan, edge, rnd, city.spawn) : paths;
  const clouds = cloudsOver(seed, size, updrafts);
  const spawn: World['spawn'] = city?.spawn ?? { pos: [0, towerH, 0], yaw: 0 };
  if (city?.spawn) {
    // Keep the horizon open from the launch. Lift low, free-floating
    // clouds out of the sightline without moving the caps or the sea.
    const s = Math.sin(spawn.yaw), c = Math.cos(spawn.yaw);
    for (const cloud of clouds.slice(updrafts.length)) {
      if (cloud.shape !== 'heap') continue;
      const { min, max } = cloud;
      const x = (min[0] + max[0]) / 2, z = (min[2] + max[2]) / 2;
      const ahead = x * s + z * c, side = x * c - z * s;
      const radius = Math.max(max[0] - min[0], max[2] - min[2]) / 2;
      if (ahead < 0 || ahead > 3900 + radius || Math.abs(side) > 0.8 * ahead + radius) continue;
      // Keep the lower shoulders rooted when even their outer folds
      // sit below the skyline. Lifting them breaks the bank in two.
      if (min[1] < 0 && max[1] + 0.35 * radius < spawn.pos[1]) continue;
      const rise = Math.max(0, spawn.pos[1] + 0.22 * ahead + 0.45 * radius - min[1]);
      min[1] += rise; max[1] += rise;
    }
  }
  return { size, blocks: city?.blocks ?? blocks, clouds, updrafts, spawn, bottom: BOTTOM, ruins: city?.plan };
}

/** Parameters used only to lay out the seeded paths. Flight and drawing use the points alone. */
interface PathSpec {
  kind: UpdraftKind;
  crossing?: boolean;
  x: number; z: number; height: number; radius: number;
  strength: number; swirl: number;
  wobble: number; pitch: number; turn: number;
  amplitude: number; bandGap: number;
  tilt: [number, number];
}

/** Limit the curvature both for the rider and so the inside of a wide bend cannot fold over itself. */
export const TURN_LOAD = 40;

function makeUpdraft(s: PathSpec): Updraft {
  // Keep at least a 60 m spiral radius on steep columns and jets so the rider can hold a bank.
  const wobble = s.wobble + (s.crossing ? 0 : s.kind === 'column' ? 45 : s.kind === 'jet' ? 55 : 0);
  const speed = s.strength + s.amplitude;
  // Halve only the extra radius above 75 m. Scale rim speed with it so
  // narrowing a broad current keeps the same angular speed and wisp pitch.
  const baseWidth = 0.45 * s.radius;
  const width = baseWidth - 0.5 * Math.max(0, baseWidth - 75);
  const swirl = s.swirl * (width / baseWidth);
  // A helix of radius r has curvature radius r + (pitch / 2π)² / r.
  const bend = Math.max(1.5 * s.radius, 1.1 * speed * speed / TURN_LOAD);
  const pitch = Math.max(s.pitch, 2.5 * s.radius, 2 * Math.PI * Math.sqrt(wobble * Math.max(0, bend - wobble)));
  const count = Math.ceil(s.height / 12);
  const points: UpdraftPoint[] = [];
  for (let i = 0; i <= count; i++) {
    const y = s.height * (i / count), a = (y / pitch) * Math.PI * 2 + s.turn;
    const band = Math.sin((y / s.bandGap) * Math.PI * 2 + s.turn * 3);
    const wave = Math.sin(a * 1.5);
    // The first ribbon meets the dive on a slant, then bends gently
    // upright. Flare above its foot, clear of the low rooftops.
    const approach = s.crossing && s.kind === 'ribbon';
    const run = approach && y > 370 ? 370 + 300 * (1 - Math.exp((370 - y) / 300)) : y;
    const breadth = approach ? width * (1 + 1.42 * smooth(78, 170, y)) : width;
    points.push({
      pos: [s.x + wobble * Math.cos(a) + s.tilt[0] * run, y, s.z + wobble * Math.sin(a) + s.tilt[1] * run],
      directionIntensity: s.strength + s.amplitude * band,
      width: breadth * (1 + (s.kind === 'ribbon' ? 0.18 : 0.07) * wave),
      rotationIntensity: swirl * (1 + (s.kind === 'ribbon' ? 0.45 : 0.15) * wave),
    });
  }
  return { kind: s.kind, points, capRadius: s.radius, ...(s.crossing ? { crossing: true } : {}) };
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Local tangent, curvature vector (1/m) and end fade shared by flight and drawing. */
export interface UpdraftSample extends UpdraftPoint {
  tangent: Vec3;
  curvature: Vec3;
  power: number;
}

/** Approximate arc lengths and the interpolating spline, built once for a static path. */
interface Path { ctrl: Vec3[]; lengths: number[]; peak: number }
const paths = new WeakMap<Updraft, Path>();
function pathFor(u: Updraft): Path {
  let path = paths.get(u);
  if (path) return path;
  const pts = u.points.map(p => p.pos), lengths = [0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  path = { ctrl: lineCtrl(pts), lengths, peak: Math.max(1, ...u.points.map(p => p.directionIntensity)) };
  paths.set(u, path);
  return path;
}

/** Fractional point index along the path. Keep the speed through the ends and fade the coupling instead. */
export function sampleUpdraft(u: Updraft, at: number): UpdraftSample {
  const { ctrl, lengths } = pathFor(u);
  const i = Math.min(Math.floor(at), u.points.length - 2), t = at - i;
  const a = u.points[i], b = u.points[i + 1];
  const { p: pos, d: tangent, dd: curvature } = lineCurve(ctrl, i, t, { p: [0, 0, 0], d: [0, 0, 0], dd: [0, 0, 0] });
  const len = Math.hypot(...tangent) || 1;
  for (let k = 0; k < 3; k++) tangent[k] /= len;
  const dot = tangent[0] * curvature[0] + tangent[1] * curvature[1] + tangent[2] * curvature[2];
  for (let k = 0; k < 3; k++) curvature[k] = (curvature[k] - tangent[k] * dot) / (len * len);
  const mix = (x: number, y: number) => x + t * (y - x);
  const s = mix(lengths[i], lengths[i + 1]), total = lengths[lengths.length - 1];
  return {
    pos, tangent, curvature,
    directionIntensity: mix(a.directionIntensity, b.directionIntensity),
    width: mix(a.width, b.width),
    rotationIntensity: mix(a.rotationIntensity, b.rotationIntensity),
    power: smooth(0, Math.min(50, total / 4), s) * smooth(0, Math.min(total / 4, Math.max(80, total / 8)), total - s),
  };
}

/** Angular speed in radians/s. Even the angular rate dies away at the axis, so tangential speed drops quadratically. */
export function rotationRate(p: UpdraftPoint, fraction: number) {
  return p.width > 0 ? p.rotationIntensity * fraction / p.width : 0;
}

/** Strength of the current at a distance from its axis. */
export function updraftWeights(width: number, power: number, distance: number) {
  const f = width > 0 ? power * (1 - smooth(0.72, 1, distance / width)) : 0;
  // Give one crossing about the push of one old line. Keep a little lift out to the wisps.
  const core = Math.max(17, 0.28 * width);
  const axial = f * (0.1 + 0.9 * Math.exp(-((distance / core) ** 2)));
  // Spin still reaches the rim, where the air should let the rider bank away easily.
  return { f, axial, sideways: (f + axial) * 0.5 };
}

export interface Stream {
  accel: Vec3;
  /** Inward acceleration of the moving air, for the rider's lean. */
  bend: Vec3;
  updraft: Updraft | null;
  /** Local fraction of peak speed, coupling to the current, and vertical wind speed (m/s). */
  share: number;
  line: number;
  lift: number;
}

// Index short stretches of the *3D* curve. On a sloping rail the nearest
// cross section can be far above or below the flyer.
interface Span { u: Updraft; from: number; to: number }
const CELL = 250, NONE: Span[] = [];
const grids = new WeakMap<Updraft[], Map<number, Span[]>>();
const cellKey = (x: number, y: number, z: number) => (x * 1009 + y) * 1009 + z;
function near(world: World, x: number, y: number, z: number): Span[] {
  let grid = grids.get(world.updrafts);
  if (!grid) {
    grids.set(world.updrafts, (grid = new Map()));
    for (const u of world.updrafts) {
      const { ctrl } = pathFor(u);
      for (let i = 0; i < ctrl.length - 1; i++) {
        const r = Math.max(u.points[i].width, u.points[i + 1].width);
        // The spline stays inside the hull of these four control points.
        const a = ctrl[Math.max(0, i - 1)], b = ctrl[i], c = ctrl[i + 1], d = ctrl[Math.min(ctrl.length - 1, i + 2)];
        const lo = (k: number) => Math.floor((Math.min(a[k], b[k], c[k], d[k]) - r) / CELL);
        const hi = (k: number) => Math.floor((Math.max(a[k], b[k], c[k], d[k]) + r) / CELL);
        for (let ix = lo(0); ix <= hi(0); ix++) for (let iy = lo(1); iy <= hi(1); iy++) for (let iz = lo(2); iz <= hi(2); iz++) {
          const key = cellKey(ix, iy, iz), cell = grid.get(key);
          const last = cell?.[cell.length - 1];
          if (last?.u === u) last.to = i;
          else {
            const span = { u, from: i, to: i };
            if (cell) cell.push(span); else grid.set(key, [span]);
          }
        }
      }
    }
  }
  return grid.get(cellKey(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL))) ?? NONE;
}

/** Project onto the nearest chord, then slide along the spline to where the offset is perpendicular. */
function closest({ u, from, to }: Span, x: number, y: number, z: number): number {
  let best = Infinity, at = 0;
  for (let i = from; i <= to; i++) {
    const a = u.points[i].pos, b = u.points[i + 1].pos;
    const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
    const dx = x - a[0], dy = y - a[1], dz = z - a[2];
    const t = Math.max(0, Math.min(1, (dx * ex + dy * ey + dz * ez) / (ex * ex + ey * ey + ez * ez)));
    const dist = (dx - t * ex) ** 2 + (dy - t * ey) ** 2 + (dz - t * ez) ** 2;
    if (dist < best) { best = dist; at = i + t; }
  }
  const { ctrl } = pathFor(u), end = ctrl.length - 1;
  for (let it = 0; it < 4; it++) {
    const i = Math.min(Math.floor(at), end - 1);
    const { p, d, dd } = lineCurve(ctrl, i, at - i, CP);
    const dx = p[0] - x, dy = p[1] - y, dz = p[2] - z;
    const g = dx * d[0] + dy * d[1] + dz * d[2];
    const gg = d[0] ** 2 + d[1] ** 2 + d[2] ** 2 + dx * dd[0] + dy * dd[1] + dz * dd[2];
    if (gg <= 1e-9 || Math.abs(g) < 1e-8) break;
    at = Math.max(0, Math.min(end, at - g / gg));
  }
  return at;
}

/** Axial coupling on the centreline (/s) and inward acceleration scale (m/s²). */
export const LINE_GRIP = 0.75;
export const LINE_PULL = 5;

export function streamAt(world: World, x: number, y: number, z: number, vel: Vec3): Stream {
  const accel: Vec3 = [0, 0, 0], bend: Vec3 = [0, 0, 0];
  let best: Updraft | null = null, share = 0, line = 0, lift = 0, total = 0;
  for (const span of near(world, x, y, z)) {
    const u = span.u, at = closest(span, x, y, z);
    if (at <= 0 || at >= u.points.length - 1) continue;
    const p = sampleUpdraft(u, at), t = p.tangent;
    const off: Vec3 = [x - p.pos[0], y - p.pos[1], z - p.pos[2]];
    if (p.width <= 0) continue;
    const distance = Math.hypot(...off), r = distance / p.width;
    if (r >= 1) continue;
    const { f, axial, sideways } = updraftWeights(p.width, p.power, distance);
    if (f < 1e-5) continue;
    const omega = rotationRate(p, r);
    const swirl: Vec3 = [
      omega * (t[1] * off[2] - t[2] * off[1]),
      omega * (t[2] * off[0] - t[0] * off[2]),
      omega * (t[0] * off[1] - t[1] * off[0]),
    ];
    const along = vel[0] * t[0] + vel[1] * t[1] + vel[2] * t[2];
    const push = LINE_GRIP * (p.directionIntensity - along);
    for (let k = 0; k < 3; k++) {
      const slip = vel[k] - along * t[k];
      accel[k] += axial * (push * t[k] - LINE_PULL * off[k] / p.width) + sideways * 0.55 * (swirl[k] - slip);
      // Ease the automatic bank too, so the rider doesn't turn inside the weaker current.
      bend[k] += 0.4 * axial * p.curvature[k] * p.directionIntensity ** 2 - f * omega ** 2 * off[k];
    }
    total += f;
    if (axial > line) {
      line = axial; best = u;
      share = axial * p.directionIntensity / pathFor(u).peak;
      lift = axial * t[1] * p.directionIntensity + sideways * swirl[1];
    }
  }
  // Blend overlapping currents without multiplying the grip.
  if (total > 1) for (let k = 0; k < 3; k++) { accel[k] /= total; bend[k] /= total; }
  return { accel, bend, updraft: best, share, line, lift };
}

/**
 * A line as one smooth curve: a cubic B-spline through its points (over the
 * control points lineCtrl solves for, each end held by a mirrored one past it).
 * Its place, direction and bend all change smoothly along it, with no corner
 * at any point. Stretch i (from point i to i + 1) at t (0-1) of control points pts: its point, and
 * its first and second derivatives (per unit of t), into out.
 */
interface CurvePoint { p: Vec3; d: Vec3; dd: Vec3 }
const CP: CurvePoint = { p: [0, 0, 0], d: [0, 0, 0], dd: [0, 0, 0] };
function lineCurve(pts: readonly Vec3[], i: number, t: number, out: CurvePoint): CurvePoint {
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
function lineCtrl(p: Vec3[]): Vec3[] {
  const n = p.length, c = p.slice();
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
  return c;
}
/** Lay out whole clouds independently of flight and city placement. */
export function cloudsOver(seed: number, size: number, updrafts: readonly Updraft[]): Cloud[] {
  const rnd = random(seed * 31 + 5), half = size / 2;
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const clouds: Cloud[] = [];
  const cloud = (x: number, base: number, z: number, w: number, h: number, d: number, shape: Cloud['shape'] = 'heap') => {
    const bank: Cloud = { min: [x - w / 2, base, z - d / 2], max: [x + w / 2, base + h, z + d / 2], shape };
    // Only build up a head where there's already vertical room. Leave
    // the low layers, shallow heaps and gaps in the flight path alone.
    if (shape === 'heap' && base > 900 && Math.min(w, d) > 570) {
      const aspect = h / Math.sqrt(w * d);
      if (aspect > 0.32) bank.profile = aspect > 0.53 ? 'tower' : 'bank';
    }
    clouds.push(bank);
  };

  // Leave room for the rounded billows below each cap so the current
  // still carries the rider to the cloud's edge.
  for (const u of updrafts) {
    const { pos: [x, y, z], width: rim } = u.points.at(-1)!;
    const radius = u.capRadius ?? rim;
    const span = radius * range(3.4, 6.7);
    const depth = span * range(0.72, 0.91), width = span * range(0.81, 0.96);
    const height = span * range(0.22, 0.51);
    const clearance = 20 + 0.38 * Math.max(height, depth / 2);
    cloud(x, y + clearance, z, width, height, depth);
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
    const height = span * range(0.69, 1.25), depth = span * range(1, 1.3);
    if (low && size === WORLD_SIZE) {
      // Step down from the distant summit to the cloud sea. Stagger the
      // nearer shoulders so their lit edges overlap at different depths.
      const distance = Math.hypot(x, z), run = Math.min(distance - 1250, span * 1.4);
      const rise = Math.min(1240, height * 0.76);
      const side = towers.length % 2 ? -1 : 1;
      cloud(x, base, z, span, rise, depth * 0.8);
      for (const [t, offset, scale] of [[0.39, -0.38, 0.82], [0.7, 0.32, 0.57], [1, 0.18, 0.4]]) {
        const along = 1 - t * run / distance, across = side * offset * span / distance;
        cloud(x * along + z * across, base, z * along - x * across,
          span * scale, rise * scale, depth * scale * 0.85);
      }
    } else {
      cloud(x, base, z, span * 1.32, height, depth);
    }
    towers.push({ x, z, span });
  }

  // Leave room for broad, rounded shoulders even on the high, lighter
  // banks. The placement of the billows gives each cloud its direction.
  for (let i = 0; i < 38; i++) {
    const x = range(-half, half), z = range(-half, half), w = range(580, 1270);
    if (Math.hypot(x, z) < 950 + w / 2) continue;
    const base = i % 4 === 0 ? BOTTOM - 55 : range(480, 1350);
    cloud(x, base, z, w * 0.86, w * range(0.19, 0.36), w * range(0.65, 0.86));
  }
  for (let i = 0; i < 26; i++) {
    const w = 420 + 960 * rnd() ** 1.7;
    cloud(range(-half, half), range(3300, 4000), range(-half, half), w, w * range(0.19, 0.36), w * range(0.75, 0.96), 'streak');
  }

  // A continuous deep layer under the visible banks.
  const edge = SEA_SIZE / 2;
  for (let x = -edge; x <= edge; x += 420) for (let z = -edge; z <= edge; z += 420) {
    cloud(x, BOTTOM - 210, z, 1200, range(175, 205), 1080, 'bed');
  }

  // Bend long fronts through the sea. A second, slower swell gathers high
  // crowns into groups and leaves stretches of low, wind-combed cloud between
  // them. Whole cycles across the tile keep the fronts going at the horizon.
  // Keep the original bank spacing in metres. Stretching the same
  // bank over more area turns its forked head into a low roll in puffsOf.
  const cells = Math.round(SEA_SIZE / 177), step = SEA_SIZE / cells, phase = range(0, 2 * Math.PI);
  // Anchor the large banks to the world seed independently of how
  // many updrafts and floating clouds were generated above them.
  const swellPhase = random(seed)() * 2 * Math.PI;
  for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) {
    const cx = (i + range(0.08, 0.92)) * step - edge, cz = (j + range(0.08, 0.92)) * step - edge;
    const u = 2 * Math.PI * cx / SEA_SIZE, v = 2 * Math.PI * cz / SEA_SIZE;
    const bend = 1.3 * Math.sin(7 * u + 4 * v) + 0.55 * Math.sin(13 * v - 9 * u + phase);
    const front = 11 * v + 4 * u + bend;
    // Keep the slower swell on the scale of the whole map. Several
    // successive fronts can crest together, with clear air in between.
    const swell = Math.cos(3 * u - 2 * v + swellPhase) + 0.55 * Math.sin(5 * u + 4 * v);
    const ridge = smooth(-0.45, 1.45, Math.sin(front) + 0.75 * swell);
    const ripple = smooth(-1, 1, Math.cos(3 * front - 9 * u));
    const stretch = (1 - ridge) * smooth(-0.8, 0.65, Math.sin(6 * v - 9 * u));
    const w = range(270, 465) + 225 * stretch + 125 * ridge;
    const d = range(240, 385) - 55 * stretch + 95 * ridge;
    const h = range(105, 145) + 48 * ripple + ridge * range(90, 280);
    cloud(cx, SEA_BASE, cz, w, h, d, 'sea');
  }
  return clouds;
}

/** Reject the nearly vertical sides when looking for a foothold. */
export function movingBelow(world: World, x: number, y: number, z: number, ahead = 0) {
  if (!world.movingFloor || y < world.movingFloor.minHeight) return null;
  const spot = world.movingFloor.sample(x, z, ahead);
  return spot && spot.point[1] <= y + 0.01 && walkable(spot.normal) ? spot : null;
}

/** Fixed footing within reach of a contact target. Feet, palms on a lip
 * and the final step onto a roof all require the same support. */
export function fixedFooting(world: World, x: number, y: number, z: number, reach: number) {
  const hit = world.solid?.footContact
    ? world.solid.footContact(x, y, z, reach)
    : { point: [x, fixedBelow(world, x, y + reach, z), z] as Vec3, normal: [0, 1, 0] as Vec3 };
  return hit && walkable(hit.normal) && Math.abs(hit.point[1] - y) <= reach + 0.001 ? hit : null;
}

export function floorBelow(world: World, x: number, y: number, z: number, r = 0): number {
  const floor = fixedBelow(world, x, y, z, r);
  const spot = movingBelow(world, x, y, z);
  return spot ? Math.max(floor, spot.point[1]) : floor;
}

/** The height of the ground or a block top under a point (0 for the ground; where there's none, far below the world's bottom), looking down from y. */
export function fixedBelow(world: World, x: number, y: number, z: number, r = 0): number {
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
