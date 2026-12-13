import { MathUtils } from 'three';
import { supportCurve, type SupportKey } from './support';
import { floorBelow, type Vec3, type World } from './world';

// Centimetres from the lip. Pull the shoulders over the hands, shift onto
// the right palm, then step the left foot through and drive off it.
export const CLIMB_TIME = 1.12;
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
  from: Vec3;
  edge: Vec3;
  yaw: number;
  narrow: boolean;
  floor: number;
  /** Vertical speed carried into the reach, in metres per second. */
  rise: number;
  /** Normalized clip times, including the entry point for this height. */
  start: number;
  time: number;
  previous: number;
}

/** Find the edge under each hand. Two short searches also give the facing
 * on oblique approaches and work on open meshes with no vertical face. */
export function findLedge(world: World, pos: Vec3, hip: number, aim: number, speedY: number): Climb | null {
  const feet = pos[1] - hip, x = Math.sin(aim), z = Math.cos(aim);
  const reach = feet + 1.75;
  // Scan from near to far. A thin wall can start and end between her
  // chest and the spot where she'd normally finish a step onto a roof.
  const top = (forward: number, left: number) => floorBelow(world,
    pos[0] + x * forward + z * left, reach, pos[2] + z * forward - x * left);
  const stride = 0.2; // shorter than the 22 cm of support needed underfoot
  let y = top(stride, 0);
  for (let i = 2; i <= 4 && y < feet + 0.45; i++) y = top(i * stride, 0);
  if (y < feet + 0.45 || y > reach) return null;
  const near = (h: number) => Math.abs(h - y) < 0.3;
  const lip = (side: number) => {
    let hi = stride;
    while (!near(top(hi, side))) {
      if (hi >= 1) return Infinity;
      hi += stride;
    }
    let lo = hi - stride;
    for (let i = 0; i < 6; i++) {
      const d = (lo + hi) / 2;
      if (near(top(d, side))) hi = d;
      else lo = d;
    }
    return hi;
  };
  const l = lip(0.16), r = lip(-0.16);
  if (!Number.isFinite(l + r) || Math.abs(l - r) > 0.32) return null;
  const turn = Math.atan2(r - l, 0.32), yaw = aim + turn;
  const d = (l + r) * 0.5 * Math.cos(turn);
  if (d < 0.15 || d > 0.54) return null;
  const dx = Math.sin(yaw), dz = Math.cos(yaw);
  const edge: Vec3 = [pos[0] + dx * d, y, pos[2] + dz * d];
  // The top of the broken concrete often slopes away from the lip.
  // Clear its high point, then settle onto the floor under her feet.
  const height = (f: number, s: number) => floorBelow(world,
    edge[0] + dx * f + dz * s, reach + 0.3, edge[2] + dz * f - dx * s);
  if (height(-0.04, 0) > y - 0.4) return null;
  let high = -Infinity, low = Infinity;
  for (const f of [0.01, wallDepth, 0.22]) for (const s of [-0.23, 0, 0.23]) {
    const h = height(f, s);
    high = Math.max(high, h);
    low = Math.min(low, h);
  }
  if (!near(high) || high > reach || high - low > 0.3) return null;
  const narrow = ![0.31, depth, depth + 0.16].every(f =>
    [-0.23, 0, 0.23].every(s => Math.abs(height(f, s) - high) < 0.075));
  const floor = height(narrow ? wallDepth : depth, 0);
  edge[1] = Math.max(high, floor);
  // Join at her current height, skipping the hanging part on low ledges.
  const start = MathUtils.clamp((pos[1] - edge[1] + 0.85) * 0.45, 0, 0.39);
  const rise = MathUtils.clamp(speedY, 0, 2.5);
  return { from: [...pos], edge, yaw, narrow, floor, rise, start, time: start, previous: start };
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

export function climbPosition(c: Climb, hip: number, t = c.time): Vec3 {
  const [left, up, forward] = (c.narrow ? wallHips : hips)(t), dx = Math.sin(c.yaw), dz = Math.cos(c.yaw);
  const reach = MathUtils.smoothstep(climbReach(c, t), 0, 1);
  const rising = c.from[1] + c.rise * (t - c.start) * CLIMB_TIME;
  const height = MathUtils.lerp(c.edge[1] + up / 100, c.floor + hip, MathUtils.smoothstep(t, 0.87, 1));
  return [
    MathUtils.lerp(c.from[0], c.edge[0] + (dx * forward + dz * left) / 100, reach),
    MathUtils.lerp(rising, height, reach),
    MathUtils.lerp(c.from[2], c.edge[2] + (dz * forward - dx * left) / 100, reach),
  ];
}
