import { MathUtils } from 'three';
import { supportCurve, type SupportKey } from './support';
import { gripBelow, onWall, type WallClimb, type WallFace } from './wallClimb';
import { fixedBelow, fixedFooting, type Vec3, type World } from './world';

// Centimetres from the lip. Pull the shoulders over the hands, shift onto
// the right palm, then step the left foot through and drive off it.
export const CLIMB_TIME = 1.12;
export const LOWER_TIME = 0.65;
export const climbKeys: SupportKey[] = [
  [0, [0, -85, -35], [5, 0, 0], [12, 0, 0], [-20, 0, 0],
    [14, -161, -40, 8, 8, 0], [-13, -166, -42, 9, -6, 0], [23, -10, -7, 1, -1, -3], [-23, -13, -8, -1, -1, -3]],
  [0.12, [0, -63, -32], [3, 1, 0], [17, -2, 0], [-9, 0, 0],
    [16, -127, -39, 26, 18, 0], [-13, -142, -48, 24, -7, 0], [23, 4, 5, 2, -2, -4], [-23, 4, 5, -2, -2, -4]],
  [0.23, [0, -41, -28], [9, -2, 0], [25, 3, -2], [4, 2, 0],
    [19, -92, -41, 33, 28, 0], [-14, -119, -47, 30, -10, 0], [23, 4, 5, 2, -1, -4], [-23, 4, 5, -2, -1, -4]],
  [0.34, [-2, -12, -25], [24, -7, 2], [50, 5, 3], [18, 3, 0],
    [21, -53, -49, 37, 42, 2], [-16, -86, -49, 41, -10, 0], [23, 4, 5, 3, 1, -4], [-23, 4, 5, -3, 1, -4]],
  [0.45, [-4, 16, -22], [43, -14, 4], [72, 5, 7], [32, 0, 1],
    [23, -17, -46, 30, 53, 6], [-16, -47, -59, 37, -14, 0], [28, 17, 10, 2, 1, -4], [-23, 4, 5, -3, 1, -4]],
  [0.54, [-6, 31, -14], [53, -21, 2], [78, 3, 6], [35, 1, 2],
    [23, 12, -17, 7, 44, 2], [-19, -32, -58, 48, -18, 0], [38, 49, 26, 1, 2, -4], [-23, 4, 5, -3, 1, -3]],
  [0.64, [-2, 40, 2], [50, -19, -4], [71, 1, 0], [26, 1, -2],
    [13, 7, 31, -12, 14, 0], [-20, -16, -51, 56, -15, 0], [42, 58, 37, 1, 2, -4], [-25, 21, 16, -2, 0, -4]],
  [0.74, [5, 54, 17], [34, -12, -6], [54, 6, -5], [15, 2, -3],
    [13, 7, 31, -12, 14, 0], [-14, 14, -34, 40, -6, 0], [36, 51, 33, 2, 0, -3], [-30, 38, 43, -1, -1, -3]],
  [0.87, [4, 78, 33], [18, 8, -3], [27, -8, 0], [5, -3, 0],
    [13, 7, 31, -12, 14, 0], [-12, 14, 33, 1, -6, 0], [28, 74, 58, 1, 0, -3], [-29, 68, 45, -1, 0, -3]],
  [1, [0, 89, 39], [2, 0, 0], [5, 0, 0], [0, 0, 0],
    [12, 7, 36, -12, 7, 0], [-11, 7, 42, -12, -6, 0], [22, 81, 55, 1, 0, -3], [-23, 81, 48, -1, 0, -3]],
];

// Same pull, but on a wall tuck the leading foot under her and bring
// the trailing foot alongside it before standing up.
export const wallKeys: SupportKey[] = [
  ...climbKeys.slice(0, 6),
  [0.64, [-2, 40, -6], [50, -19, -4], [71, 1, 0], [26, 1, -2],
    [13, 7, 9, -12, 14, 0], [-20, -16, -54, 56, -15, 0], [42, 58, 29, 1, 2, -4], [-25, 21, 12, -2, 0, -4]],
  [0.74, [5, 54, 4], [34, -12, -6], [54, 6, -5], [15, 2, -3],
    [13, 7, 9, -12, 14, 0], [-14, 14, -43, 40, -6, 0], [36, 51, 20, 2, 0, -3], [-30, 38, 30, -1, -1, -3]],
  [0.87, [4, 78, 10], [18, 8, -3], [27, -8, 0], [5, -3, 0],
    [13, 7, 9, -12, 14, 0], [-12, 14, 7, 1, -6, 0], [28, 74, 35, 1, 0, -3], [-29, 68, 22, -1, 0, -3]],
  [1, [0, 89, 12], [2, 0, 0], [5, 0, 0], [0, 0, 0],
    [12, 7, 9, -12, 7, 0], [-11, 7, 12, -12, -6, 0], [22, 81, 28, 1, 0, -3], [-23, 81, 21, -1, 0, -3]],
];

const hips = supportCurve(climbKeys, 1), wallHips = supportCurve(wallKeys, 1);
const depth = climbKeys.at(-1)![1][2] / 100;
const wallDepth = wallKeys.at(-1)![1][2] / 100;

export interface Climb {
  /** A crouched exit uses the pull-up in reverse, ending on this grip. */
  lower?: { wall: WallClimb; top: Vec3; turn: number };
  from: Vec3;
  edge: Vec3;
  yaw: number;
  tilt: number;
  /** Walkable surface under the palms and the final step. */
  normal: Vec3;
  narrow: boolean;
  floor: number;
  /** Vertical speed carried into the reach, in metres per second. */
  rise: number;
  /** Normalized clip times, including the entry point for this height. */
  start: number;
  time: number;
  previous: number;
}

export function lowerOverEdge(world: World, pos: Vec3, hip: number, yaw: number, velocity: Vec3) {
  const grip = gripBelow(world, pos, hip, velocity);
  if (!grip) return null;
  const { from, wall } = grip;
  const c = findLedge(world, from, hip, wall.face.yaw, 0, wall.face);
  if (!c || Math.abs(c.edge[1] - (pos[1] - hip)) > 0.2) return null;
  const delta = yaw - c.yaw;
  c.lower = { wall, top: [...pos], turn: Math.atan2(Math.sin(delta), Math.cos(delta)) };
  c.time = c.previous = 1;
  return c;
}

/** A local plane gives a height for every hand and foot, even when the
 * rim runs uphill from one hand to the other. */
function tread(world: World, [x, y, z]: Vec3, reach: number) {
  const hit = fixedFooting(world, x, y, z, reach);
  if (!hit) return null;
  const [nx, ny, nz] = hit.normal;
  const height = (a: number, b: number) => hit.point[1] - (nx * (a - x) + nz * (b - z)) / ny;
  return { normal: hit.normal, height };
}

/** When attached we know the climbing plane. Solve for where it meets
 * the top, measuring reach along the wall instead of straight up. */
function wallLip(world: World, pos: Vec3, face: WallFace) {
  const { yaw, tilt, distance } = face, x = Math.sin(yaw), z = Math.cos(yaw);
  const p = onWall(pos, face, 0, 1, distance);
  const top = tread(world, [p[0] + x * 0.04, p[1], p[2] + z * 0.04], 0.58);
  if (!top) return null;
  const [nx, ny, nz] = top.normal;
  const cross = Math.cos(tilt) * ny + Math.sin(tilt) * (nx * x + nz * z);
  if (cross < 0.001) return null;
  const reach = 1 + (top.height(p[0], p[2]) - p[1]) * ny / cross;
  const across = -(nx * z - nz * x) / cross;
  if (reach < 0.5 || reach > Math.min(1, 0.83 + 0.23 * Math.abs(across))) return null;
  // The seam itself can run diagonally across a slanted wall. Step
  // perpendicular to its projection so both feet end up inside the lip.
  const facing = yaw - Math.atan(across * Math.sin(tilt));
  return { edge: onWall(pos, face, 0, reach, distance), yaw: facing, top };
}

/** On an approach from a jump or a low step, locate the break under
 * each hand. This also works on open meshes with no front face. */
function freeLip(world: World, pos: Vec3, hip: number, aim: number, face?: WallFace) {
  const feet = pos[1] - hip, x = Math.sin(aim), z = Math.cos(aim);
  const reach = feet + 1.75;
  const at = (f: number, s: number, h: number): Vec3 => [pos[0] + x * f + z * s, h, pos[2] + z * f - x * s];
  // Shorter than the minimum depth needed underfoot, so thin walls count.
  const stride = 0.2;
  for (let i = 1; i <= (face ? 6 : 4); i++) {
    const p = at(i * stride, 0, reach);
    const y = fixedBelow(world, ...p);
    if (y < feet + 0.45) continue;
    const top = tread(world, [p[0], y, p[2]], 0.02);
    // A downward probe can find the steep face before the walkable
    // crown. Keep looking past it and locate the rim by its support.
    if (!top) continue;
    const near = (f: number, s: number) => {
      const [a, , b] = at(f, s, 0);
      const h = top.height(a, b);
      return fixedFooting(world, a, h, b, 0.08);
    };
    const lip = (side: number) => {
      let hi = stride;
      while (!near(hi, side)) {
        if (hi >= (face ? 1.4 : 1)) return Infinity;
        hi += stride;
      }
      let lo = hi - stride;
      for (let j = 0; j < 6; j++) {
        const d = (lo + hi) / 2;
        if (near(d, side)) hi = d;
        else lo = d;
      }
      return hi;
    };
    const l = lip(0.16), r = lip(-0.16);
    if (!Number.isFinite(l + r) || Math.abs(l - r) > 0.32) return null;
    const turn = Math.atan2(r - l, 0.32), yaw = aim + turn;
    const d = (l + r) * 0.5 * Math.cos(turn);
    if (d < 0.15 || d > (face ? 1.1 : 0.64)) return null;
    const dx = Math.sin(yaw), dz = Math.cos(yaw);
    const a = pos[0] + dx * d, b = pos[2] + dz * d, h = top.height(a, b);
    if (face) {
      const up = d * Math.sin(face.tilt) + (h - pos[1]) * Math.cos(face.tilt);
      const into = d * Math.cos(face.tilt) - (h - pos[1]) * Math.sin(face.tilt);
      if (up < 0.35 || up > 1 || Math.abs(into - face.distance) > 0.2) return null;
    }
    if (h > reach || h < feet + 0.4 || fixedFooting(world, a - dx * 0.04, h, b - dz * 0.04, 0.4)) return null;
    return { edge: [a, h, b] as Vec3, yaw, top };
  }
  return null;
}

export function findLedge(world: World, pos: Vec3, hip: number, aim: number, speedY: number, face?: WallFace): Climb | null {
  // A rounded crest may have no intersection between the plane at the
  // hips and the plane at the hands. Look for the walkable boundary itself.
  const lip = (face && wallLip(world, pos, face)) ?? freeLip(world, pos, hip, aim, face);
  if (!lip) return null;
  const { edge, yaw, top } = lip, dx = Math.sin(yaw), dz = Math.cos(yaw);
  const supported = (forward: number) => [-0.23, 0, 0.23].every(side => {
    const x = edge[0] + dx * forward + dz * side, z = edge[2] + dz * forward - dx * side;
    return fixedFooting(world, x, top.height(x, z), z, 0.08);
  });
  if (![wallDepth, 0.22].every(supported)) return null;
  if (!supported(0.02) && !supported(0.065)) return null;
  const narrow = ![0.31, depth, depth + 0.16].every(supported);
  const d = narrow ? wallDepth : depth;
  const x = edge[0] + dx * d, z = edge[2] + dz * d;
  const floor = fixedBelow(world, x, top.height(x, z) + 0.08, z);
  const start = face ? 0 : MathUtils.clamp((pos[1] - edge[1] + 0.85) * 0.45, 0, 0.39);
  const rise = face ? 0 : MathUtils.clamp(speedY, 0, 2.5);
  return { from: [...pos], edge, yaw, tilt: face?.tilt ?? 0, normal: top.normal, narrow, floor,
    rise, start, time: start, previous: start };
}

export function climbTilt(c: Climb, t: number) {
  return c.tilt * (1 - MathUtils.smoothstep(t, 0.21, 0.55));
}

// Roll the wrist off the heel of the palm before the fingertips let go.
export function climbRelease(t: number, side: 'L' | 'R') {
  return side === 'L' ? MathUtils.smoothstep(t, 0.36, 0.54) : MathUtils.smoothstep(t, 0.54, 0.74);
}

/** The full reach takes longer overhead than on a low step. */
export function climbReach(c: Climb, time: number) {
  const duration = 0.215 - 0.055 * MathUtils.smoothstep(c.start, 0, 0.39);
  return MathUtils.clamp((time - c.start) / duration, 0, 1);
}

function stepHeight(c: Climb, t: number) {
  const rise = c.floor - c.edge[1];
  // Step up before crossing the lip. On a descending slope, keep the
  // pelvis high until it has cleared the edge.
  return rise * (rise > 0 ? MathUtils.smoothstep(t, 0.45, 0.72) : MathUtils.smoothstep(t, 0.6, 0.92));
}

/** Retarget the support points, in cm, before solving the limb rotations.
 * Each palm stays on its part of the incline until its own release. */
export function slopedKeys(c: Climb) {
  const dx = Math.sin(c.yaw), dz = Math.cos(c.yaw);
  const [x, y, z] = c.normal;
  const along = -(x * dx + z * dz) / y, across = -(x * dz - z * dx) / y;
  const keys = structuredClone(c.narrow ? wallKeys : climbKeys);
  for (const [t, hip, , chest, , footL, footR, handL, handR] of keys) {
    const height = (p: number[]) => along * p[2] + across * p[0];
    const shift = stepHeight(c, t) * 100;
    hip[1] += shift;
    chest[0] -= 24 * along * Math.sin(Math.PI * t);
    for (const hand of [handL, handR]) {
      const release = climbRelease(t, hand === handL ? 'L' : 'R');
      hand[1] += MathUtils.lerp(height(hand), shift, release);
    }
    for (const foot of [footL, footR]) {
      const plant = MathUtils.smoothstep(foot[2], -20, 6);
      foot[1] += height(foot) * plant;
      foot[3] -= MathUtils.radToDeg(Math.atan(along)) * plant;
      foot[5] += MathUtils.radToDeg(Math.atan(across)) * plant;
    }
  }
  return keys;
}

export function climbPosition(c: Climb, hip: number, t = c.time): Vec3 {
  const [left, y, z] = (c.narrow ? wallHips : hips)(t), dx = Math.sin(c.yaw), dz = Math.cos(c.yaw);
  const tilt = climbTilt(c, t);
  const up = y * Math.cos(tilt) - z * Math.sin(tilt), forward = z * Math.cos(tilt) + y * Math.sin(tilt);
  const reach = MathUtils.smoothstep(climbReach(c, t), 0, 1);
  const rising = c.from[1] + c.rise * (t - c.start) * CLIMB_TIME;
  const step = stepHeight(c, t);
  const height = MathUtils.lerp(c.edge[1] + up / 100 + step, c.floor + hip, MathUtils.smoothstep(t, 0.87, 1));
  const result: Vec3 = [
    MathUtils.lerp(c.from[0], c.edge[0] + (dx * forward + dz * left) / 100, reach),
    MathUtils.lerp(rising, height, reach),
    MathUtils.lerp(c.from[2], c.edge[2] + (dz * forward - dx * left) / 100, reach),
  ];
  if (c.lower) {
    const entry = MathUtils.smoothstep(t, 0.57, 1);
    for (let i = 0; i < 3; i++) result[i] = MathUtils.lerp(result[i], c.lower.top[i], entry);
  }
  return result;
}
