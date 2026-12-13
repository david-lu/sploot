import { CubicInterpolant, Euler, MathUtils, Quaternion, ZeroSlopeEnding } from 'three';
import type { Clip, Track } from '../../monet/src/rig';

// Seconds relative to contact. Author in the frame of the approach, then mirror
// the finished pose for the other side. All angles here are in degrees.
type Trunk = [pitch: number, yaw: number, lean: number];
type Leg = [lift: number, spread: number, twist: number, knee: number, ankle: number];
type Arm = [swing: number, spread: number, roll: number, elbow: number];
type Keys<T extends number[]> = [time: number, ...T][];
interface Kick {
  body: Keys<[...Trunk, ...Trunk]>; // pelvis and rib cage
  right: Keys<Leg>;
  left: Keys<Leg>;
  arms: Keys<[...Arm, ...Arm]>; // right and left, relative to the rib cage
}

// The far arm comes in to guard as the near shoulder drives back. Release
// the arms a little after the leg, opening them to balance on the way down.
const sweep: Kick['arms'] = [
  [-0.23,  30, 36, 19,  73,  -24, 36,  8,  49],
  [-0.13,  47, 27, 22,  94,   11, 24, 17,  87],
  [-0.05,   9, 29, 13,  92,   39, 18, 22, 103],
  [ 0.04, -56, 41,  2,  31,   39, 19, 21, 105],
  [ 0.13, -28, 47,  8,  46,   33, 23, 20,  96],
  [ 0.29,  20, 30, 11,  69,    4, 42,  5,  51],
];

// Lift the thigh first. Keep the heel tucked through the hip turn, then
// unroll the shin in the last tenth of a second. Fold it back before landing.
const risingKick: Kick = {
  body: [
    [-0.24,  14, -17,  -3,  22,   9,   2],
    [-0.15,  -4, -14, -10,  11,  18,  -6],
    [-0.07, -29,   9, -16, -10,   4, -15],
    [ 0,    -41,  31, -12, -23, -19, -23],
    [ 0.05, -37,  37,  -8, -17, -24, -18],
    [ 0.15, -15,  20,  -5,   9,  -9,  -7],
    [ 0.3,   10,  -6,   0,  20,   8,   4],
  ],
  right: [
    [-0.24,  38, -13, -7,  85, 28],
    [-0.15,  91, -24, -9, 123, 25],
    [-0.09, 119, -28,  0, 114, 22],
    [-0.05, 127, -21,  6,  68, 16],
    [ 0,    123,  -6,  9,   9,  4],
    [ 0.04, 119,   1, 12,  15,  6],
    [ 0.13, 102,  -7,  6,  92, 19],
    [ 0.22,  69, -18, -5, 110, 26],
    [ 0.32,  40, -12, -4,  73, 16],
  ],
  left: [
    [-0.23,  5, 13,   6, 71, 23],
    [-0.12,  9, 18,  13, 97, 31],
    [-0.04, -9, 25,  19, 80, 33],
    [ 0.04,-24, 28,  17, 45, 32],
    [ 0.15,  6, 19,  10, 73, 28],
    [ 0.29, 26, 10,   4, 54, 19],
  ],
  arms: sweep,
};

// A compact forward thrust, with the heel under the seat until the pelvis
// comes through. The free leg scissors underneath instead of following it.
const front: Kick = {
  body: [
    [-0.24,  11, -13,  0,  23,  14,  4],
    [-0.13,  -8,  -9, -7,  12,  22, -1],
    [-0.05, -28,  15, -4,  -7,  -4, -8],
    [ 0.02, -34,  31,  1, -16, -19, -9],
    [ 0.14, -14,  13,  4,   5,  -6, -2],
    [ 0.29,   8,  -9,  0,  20,   7,  2],
  ],
  right: [
    [-0.23,  44, -8,  1,  93, 24],
    [-0.14, 104,-12, -6, 129, 26],
    [-0.08, 120, -7, -5, 104, 15],
    [-0.04, 112, -1, -4,  53,  6],
    [ 0,    100,  4,  0,  10,  1],
    [ 0.04,  96,  5,  3,  15,  3],
    [ 0.14,  93, -4,  0, 110, 20],
    [ 0.28,  48,-11, -6,  88, 21],
  ],
  left: [
    [-0.23,   3, 10,  7, 67, 24],
    [-0.12, -12, 13, 11, 64, 32],
    [ 0,     15, 17,  9, 91, 27],
    [ 0.09,  35, 11,  7, 98, 24],
    [ 0.27,   3,  7,  3, 47, 18],
  ],
  arms: sweep,
};

// Roll onto the side as the heel comes around. The upper body keeps
// turning through contact, then the legs gather under the shoulders.
const sideKick: Kick = {
  body: [
    [-0.26,   8,   4, -4,  15, -20,  -3],
    [-0.15, -13,  36, -6,   2,   2, -13],
    [-0.07, -31,  59, -8, -16,  21, -16],
    [ 0,    -43,  73, -7, -33,  39, -17],
    [ 0.06, -39,  75, -4, -37,  47, -12],
    [ 0.16, -17,  41,  2,  -6,  25,   4],
    [ 0.31,   5,   8,  0,  17,  -6,   5],
  ],
  right: [
    [-0.25,  64,-22, -7, 105, 29],
    [-0.15, 104,-38, 10, 128, 24],
    [-0.09, 108,-26, 36, 101, 13],
    [-0.05, 101,-10, 55,  59,  6],
    [ 0,     97,  4, 68,   8,  0],
    [ 0.05,  93,  7, 66,  13,  3],
    [ 0.15,  91,-15, 35,  93, 16],
    [ 0.29,  42,-15,  3,  84, 24],
  ],
  left: [
    [-0.23, -13, 14, 10, 58, 28],
    [-0.12,  10, 25, 28, 85, 29],
    [ 0,     30, 33, 41,112, 28],
    [ 0.09,  17, 26, 34,104, 24],
    [ 0.27,   6, 12,  8, 61, 19],
  ],
  arms: [
    [-0.24,  13, 44, 11,  58,  27, 32, 24,  86],
    [-0.14,  44, 30, 19,  93,  31, 23, 17, 101],
    [-0.06,  38, 18, 26, 109,  -6, 32, 12,  73],
    [ 0.04,  38, 21, 21, 105, -67, 64,  6,  16],
    [ 0.15,  34, 34, 21,  82, -23, 47, 11,  41],
    [ 0.3,    7, 36,  8,  51,  22, 31, 16,  72],
  ],
};

// At speed the second foot catches up just before impact. Stagger the
// heels in height and pull the leading leg back first on the rebound.
const dropkick: Kick = {
  body: [
    [-0.24,    7, -11, -2,  14,  12,  3],
    [-0.14,  -36,  -8, -4,  -4,   9, -4],
    [-0.07,  -58,   3, -1, -26,   0, -6],
    [ 0.025, -76,   7,  3, -54,  -9, -2],
    [ 0.12,  -49,   3,  4, -20,  -7,  5],
    [ 0.27,    4,  -8,  0,  19,   8,  3],
  ],
  right: [
    [-0.23,  64, -9, -3, 102, 28],
    [-0.12, 133,-12, -4, 123, 20],
    [-0.06, 129, -8, -1,  70,  7],
    [ 0,    104, -2,  0,   8,  0],
    [ 0.04, 104, -3,  1,  16,  2],
    [ 0.15, 107,-12, -4, 113, 17],
    [ 0.29,  56,-15, -3,  82, 24],
  ],
  left: [
    [-0.24,  25, 12,  6,  64, 28],
    [-0.12, 105, 16,  9, 119, 24],
    [-0.06, 114,  8,  5,  91, 11],
    [ 0,     92,  3,  2,  11,  1],
    [ 0.06,  88,  2,  3,  15,  3],
    [ 0.17,  82, 13,  7, 110, 23],
    [ 0.3,   18, 14,  6,  60, 21],
  ],
  arms: [
    [-0.22,   4, 44, 10,  61,  24, 38, 15,  75],
    [-0.12,  39, 24, 20,  95,  44, 28, 21, 102],
    [-0.05,   3, 31, 18,  68,  17, 38, 10,  69],
    [ 0.05, -59, 44,  4,  22, -46, 51,  6,  29],
    [ 0.15,  -9, 32, 10,  59,   6, 38,  8,  43],
    [ 0.28,  30, 23, 21,  83,  21, 32, 16,  62],
  ],
};

const rad = MathUtils.DEG2RAD;
const turn = (x: number, y: number, z: number) => new Quaternion().setFromEuler(new Euler(x * rad, y * rad, z * rad));
const local = (parent: Quaternion, child: Quaternion) => parent.clone().invert().multiply(child);

function curve<T extends number[]>(keys: Keys<T>) {
  const times = new Float32Array(keys.map(k => k[0]));
  const values = new Float32Array(keys.flatMap(k => k.slice(1)));
  const spline = new CubicInterpolant(times, values, keys[0].length - 1);
  spline.settings = { endingStart: ZeroSlopeEnding, endingEnd: ZeroSlopeEnding };
  return (t: number) => spline.evaluate(t);
}

export const KICK_CONTACT = 0.3;

/** Bake local joint rotations once. The normal clip player then samples both
 * sides of a combo blend, including slow motion and mirrored attacks. */
export function airKickClips(index: ReadonlyMap<string, number>) {
  function bake(name: string, motion: Kick): Clip {
    const body = curve(motion.body), arms = curve(motion.arms);
    const right = curve(motion.right), left = curve(motion.left);
    const times = Float32Array.from({ length: 85 }, (_, i) => i / 120);
    const tracks = new Map<string, Track>();
    for (let i = 0; i < times.length; i++) {
      const t = times[i] - KICK_CONTACT;
      const write = (bone: string, q: Quaternion) => {
        let track = tracks.get(bone);
        if (!track) {
          track = { joint: index.get(bone)!, path: 'rotation', times, values: new Float32Array(4 * times.length), interp: 'LINEAR' };
          tracks.set(bone, track);
        }
        q.toArray(track.values, i * 4);
      };
      const [px, py, pz, cx, cy, cz] = body(t);
      const hips = turn(px, py, pz), chest = turn(cx, cy, cz);
      const waist = new Quaternion().slerp(local(hips, chest), 0.5);
      write('hips', hips);
      write('spine', waist);
      write('chest', waist);
      // Keep her eyes on the robot as the chest turns and leans away.
      const gaze = local(chest, turn(10 + 0.19 * cx, 0.14 * cy, 0.27 * cz));
      const neck = new Quaternion().slerp(gaze, 0.62);
      write('neck', neck);
      write('head', local(neck, gaze));

      const upper = arms(t);
      for (const side of ['L', 'R']) {
        const s = side === 'L' ? 1 : -1;
        // Twist at the hip. The knee only bends about one local axis.
        const [lift, spread, twist, knee, ankle] = s > 0 ? left(t) : right(t);
        const thigh = turn(-lift, 0, spread).multiply(turn(0, twist, 0));
        write('upperLeg' + side, local(hips, thigh));
        write('lowerLeg' + side, turn(Math.max(4, knee), 0, 0));
        write('foot' + side, turn(ankle, 0, 0));

        const [swing, out, roll, bend] = upper.subarray(s > 0 ? 4 : 0);
        write('shoulder' + side, turn(0, -s * swing * 0.16, s * out * 0.1));
        write('upperArm' + side, turn(-swing, 0, s * (out - 90)).multiply(turn(roll, 0, 0)));
        write('lowerArm' + side, turn(0, -s * bend, 0));
        write('hand' + side, turn(0, -s * 5, -s * 7));
      }
    }
    return { name, duration: times[times.length - 1], tracks: [...tracks.values()] };
  }
  return { kick1: bake('airFront', front), risingKick: bake('risingKick', risingKick),
    sideKick: bake('sideKick', sideKick), dropkick: bake('dropkick', dropkick) };
}
