import { MathUtils, Quaternion, Vector3 } from 'three';
import type { Hands } from '../../monet/src/hands';
import type { Quat } from '../../monet/src/rig';
import { LANDING_TIME, type Flyer } from './flight';
import type { SupportKey as Key, supportBaker } from './support';

const finish: Key = [1, [0, 88, 0], [2, 0, 0], [5, -4, 0], [0, 2, 0],
  [11, 7, -3, -12, 4, 0], [-11, 7, -2, -12, -5, 0], [23, 81, 8, 1, 0, -3], [-24, 81, 0, -1, 0, -3]];

// Rock off the back, tucking both heels under the knees while the arms
// swing forward. Land in a staggered squat and follow the momentum up.
const back: Key[] = [
  [0, [0, 13, 0], [-90, 0, 0], [-90, 0, 0], [-80, 0, 0],
    [15, 8, 80, -88, 8, 0], [-17, 8, 78, -87, -9, 0], [31, 5, 14, 1, 0, -2], [-29, 5, 14, -1, 0, -2]],
  [0.21, [0, 13, -8], [-69, 3, 0], [-44, -3, -3], [-9, 4, 0],
    [18, 28, 44, -63, 13, 0], [-16, 22, 48, -48, -18, 0], [33, 28, 1, 1, -1, -2], [-30, 34, 0, -1, -1, -2]],
  [0.34, [0, 13, -17], [-39, -2, 1], [-2, -6, 1], [24, 0, -1],
    [15, 17, 14, -41, 17, 0], [-16, 12, 10, -29, -16, 0], [32, 48, 15, 1, -1, -2], [-30, 55, 10, -1, -1, -2]],
  [0.46, [0, 24, -17], [7, -4, 1], [47, -2, 2], [28, 3, 0],
    [14, 7, 7, -12, 14, 0], [-14, 7, -5, -12, -15, 0], [29, 62, 65, 1, -2, -1], [-27, 67, 63, -1, -2, -1]],
  [0.61, [0, 41, -7], [35, -4, 1], [61, 4, 1], [22, 5, -1],
    [14, 7, 7, -12, 14, 0], [-14, 7, -5, -12, -15, 0], [31, 45, 71, 1, -2, -2], [-36, 57, 72, -1, -2, -2]],
  [0.81, [1, 79, 0], [16, 2, 0], [28, 5, -1], [6, -2, 0],
    [14, 7, 7, -12, 14, 0], [-14, 7, -5, -12, -15, 0], [32, 66, 15, 1, 0, -3], [-33, 70, 24, -1, 0, -3]],
  finish,
];

// Press up through both palms. Bring the right knee outside the elbow
// and drive the trailing foot through as the hands leave the floor.
const front: Key[] = [
  [0, [0, 13, 0], [90, 0, 0], [90, 0, 0], [83, 13, 0],
    [15, 18, -81, 73, 6, 0], [-15, 18, -81, 73, -6, 0], [30, 4, 37, 2, 1, -2], [-30, 4, 37, -2, 1, -2]],
  [0.21, [0, 20, 0], [79, 0, 0], [62, 0, 1], [32, 0, 0],
    [15, 14, -80, 60, 7, 0], [-18, 14, -79, 58, -30, -39], [30, 4, 37, 2, 1, -2], [-30, 4, 37, -2, 1, -2]],
  [0.33, [1, 31, -2], [69, -4, -3], [68, -4, 2], [29, 0, -2],
    [15, 14, -80, 60, 7, 0], [-29, 16, -45, 32, -53, -65], [30, 4, 37, 2, 0, -2], [-30, 4, 37, -2, 0, -2]],
  [0.48, [0, 43, -6], [54, -12, -4], [71, -8, 7], [32, 1, -3],
    [15, 14, -73, 58, 8, 0], [-21, 7, 10, -12, -17, 0], [30, 16, 37, 2, 0, -2], [-40, 19, 48, -2, 0, -2]],
  [0.62, [-7, 53, 0], [35, -9, -1], [57, 5, 4], [21, 4, -1],
    [16, 19, -51, 53, 11, 0], [-21, 7, 10, -12, -17, 0], [27, 38, 54, 1, -2, -2], [-42, 41, 18, -2, 0, -2]],
  [0.81, [-6, 77, 5], [17, -2, 2], [30, 7, 1], [5, -3, 0],
    [13, 16, -12, 16, 6, 0], [-21, 7, 10, -12, -17, 0], [22, 77, 43, 1, -2, -2], [-36, 66, -6, -2, 0, -2]],
  finish,
];

// Head to the left. Push from elbow to palm, draw the upper knee across, then
// bring the trailing leg under her as she presses off the right foot.
const side: Key[] = [
  [0, [0, 17, 0], [0, 0, -90], [6, 0, -94], [9, 5, -84],
    [-80, 8, 5, 9, 0, -90], [-65, 23, 33, 5, -8, -78], [37, 4, 42, 1, 0.1, -1], [12, 23, 36, -2, 1, -2]],
  [0.18, [0, 18, 0], [5, 0, -84], [18, 16, -66], [19, 2, -39],
    [-73, 8, -4, 25, 0, -85], [-48, 16, 42, -2, -18, -53], [35, 4, 34, 2, 0, -2], [11, 3, 32, -2, 1, -1]],
  [0.30, [1, 23, -5], [12, -9, -55], [28, 12, -40], [18, 0, -21],
    [-42, 8, -3, 40, 0, -88], [-32, 8, 23, -9, -32, -12], [33, 4, 26, 2, 0, -3], [11, 3, 32, -2, 1, -1]],
  [0.45, [5, 38, -9], [39, -12, -22], [81, 9, -32], [26, 2, -12],
    [3, 13, -14, 40, 24, -4], [-15, 7, 5, -12, -23, 0], [33, 4, 26, 2, 0, -3], [-15, 28, 53, -2, 0, -2]],
  [0.58, [1, 48, -8], [41, -5, -8], [69, 6, -14], [24, -6, -6],
    [16, 13, -27, 47, 18, 0], [-15, 7, 5, -12, -23, 0], [40, 18, 29, 2, 0, -3], [-32, 47, 48, -2, -1, -3]],
  [0.72, [-4, 65, -5], [25, 1, 2], [44, 3, 4], [12, -4, 2],
    [19, 17, -16, 15, 13, 0], [-15, 7, 5, -12, -23, 0], [38, 39, 34, 2, 0, -3], [-43, 61, 27, -3, 0, -3]],
  [0.86, [-2, 83, 1], [10, 3, 4], [19, -7, 1], [2, -3, -2],
    [11, 7, -3, -12, 6, 0], [-15, 7, 5, -12, -22, 0], [32, 72, 22, 1, 0, -3], [-37, 76, 5, -1, 0, -3]],
  finish,
];

// Brace behind, pull both heels in and throw the arms forward for balance.
const seated: Key[] = [
  [0, [0, 13, 0], [-44, 3, 0], [-17, -6, -4], [19, -8, 1],
    [23, 7, 74, -66, 18, 0], [-19, 7, 63, -52, -16, 0], [24, 2, -35, 1, 0, -2], [-26, 2, -31, -1, 0, -2]],
  [0.17, [0, 14, -6], [-36, 5, 1], [-3, 2, -2], [29, 8, 2],
    [22, 7, 53, -39, 20, 0], [-21, 7, 28, -12, -25, 0], [24, 4, -35, 1, 0, -2], [-26, 4, -31, -1, 0, -2]],
  [0.33, [0, 19, -18], [-22, 2, 0], [13, 3, -2], [36, 2, 0],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [24, 4, -35, 1, 0, -2], [-26, 4, -31, -1, 0, -2]],
  [0.47, [0, 30, -18], [14, 0, 0], [57, 4, -2], [35, 4, 1],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [43, 26, 14, 1, 0, -2], [-41, 29, 17, -1, 0, -2]],
  [0.6, [0, 49, -10], [32, -1, 1], [61, -3, 2], [19, -3, 0],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [32, 64, 64, 1, -2, -1], [-35, 67, 61, -1, -2, -1]],
  [0.77, [0, 76, -1], [17, 0, 0], [31, -5, 0], [7, 3, 0],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [36, 74, 45, 1, 0, -2], [-40, 79, 39, -1, 0, -2]],
  [0.90, [0, 87, 1], [5, 0, -1], [7, -3, 0], [-5, 5, 2],
    [14, 7, 3, -12, 16, 0], [-14, 7, -2, -12, -14, 0], [29, 80, 11, 1, 0, -2], [-32, 82, 5, -1, 0, -2]],
  finish,
];

// Folded forward. Rock back on the knees, step the left foot past the hand,
// and drive up through that foot with a counter-swing of the right arm.
const folded: Key[] = [
  [0, [0, 38, 0], [101, 0, 0], [118, 0, 1], [93, 11, 3],
    [15, 10, -30, 95, 9, 0], [-15, 10, -30, 95, -9, 0], [22, 3, 39, 2, 1, -1], [-22, 3, 39, -2, 1, -1]],
  [0.21, [0, 38, -3], [75, 0, 0], [83, 0, 0], [49, -6, 0],
    [15, 10, -30, 95, 9, 0], [-15, 10, -30, 95, -9, 0], [22, 1, 39, 2, 1, -1], [-22, 1, 39, -2, 1, -1]],
  [0.29, [-2, 38, -15], [34, 4, 3], [57, 4, 5], [32, 9, -2],
    [17, 12, -29, 69, 17, 1], [-15, 10, -28, 87, -9, 0], [31, 27, 38, 2, 0, -2], [-22, 15, 39, -2, 1, -1]],
  [0.41, [-5, 43, -12], [25, 1, 6], [41, 14, 9], [26, 12, 0],
    [35, 19, 6, 15, 27, 0], [-15, 12, -34, 72, -8, 0], [42, 55, 23, 2, 0, -2], [-29, 31, 47, -2, 0, -2]],
  [0.51, [-2, 47, -9], [16, -6, 2], [28, 7, 3], [10, 3, 0],
    [14, 7, 6, -12, 11, 0], [-15, 13, -38, 51, -8, 0], [29, 56, 30, 2, 0, -2], [-35, 57, 47, -2, 0, -2]],
  [0.64, [4, 57, 2], [26, -2, -4], [48, 7, -8], [18, -2, -3],
    [14, 7, 6, -12, 11, 0], [-15, 13, -38, 51, -8, 0], [39, 53, 11, 1, 0, -2], [-28, 72, 54, -1, 0, -2]],
  [0.81, [4, 78, 6], [16, 5, -4], [27, -4, -4], [2, -5, 0],
    [14, 7, 6, -12, 11, 0], [-14, 18, -20, 16, -5, 0], [34, 71, -8, 1, 0, -2], [-29, 83, 38, -1, 0, -2]],
  finish,
];

// Already on her knees. Shift over the right knee and step through.
const kneeling: Key[] = [
  [0, [0, 48, 0], [8, 0, 0], [21, -6, 0], [42, -7, 3],
    [14, 10, -32, 94, 7, 0], [-14, 10, -32, 94, -7, 0], [25, 36, 9, 1, 0, -2], [-22, 37, 12, -1, 0, -2]],
  [0.15, [-2, 45, -8], [14, -3, 1], [27, -5, 4], [33, 2, -4],
    [14, 10, -27, 94, 7, 0], [-14, 10, -27, 94, -7, 0], [21, 26, 17, 1, 0, -2], [-23, 27, 19, -1, 0, -2]],
  [0.26, [-4, 43, -12], [25, -1, 5], [47, 3, 8], [21, 12, 0],
    [29, 16, -23, 56, 23, 4], [-16, 10, -29, 92, -9, 0], [34, 34, 31, 2, 0, -2], [-29, 23, 34, -2, 0, -2]],
  ...folded.slice(3),
];

// The wrist leaves the floor before the fingertips. Time that roll independently
// of the elbow, then let the fingers gather and open again on the counter-swing.
type Gesture = [phase: number, curl: number, wristDegrees: number, inward: number];
type Hand = {
  // Degrees out from straight ahead, then the phases of unloading and clearing the floor.
  press?: [yaw: number, lift: number, clear: number];
  swing: Gesture[];
};
type Pair = { L: Hand; R: Hand };
const rest: Gesture = [0.94, 0.21, 4, 0.94];
const rock: Pair = {
  // Cup the hands by her thighs, reach past the knees and ease them back to her sides.
  L: { swing: [[0.2, 0.27, 12, 0.81], [0.48, 0.06, -9, 0.36], [0.73, 0.36, 14, 0.68], rest] },
  R: { swing: [[0.2, 0.31, 9, 0.86], [0.53, 0.08, -6, 0.43], [0.78, 0.32, 11, 0.75], rest] },
};
const push: Pair = {
  L: { press: [22, 0.35, 0.55], swing: [[0.52, 0.27, 10, 0.6], [0.71, 0.07, -8, 0.35], rest] },
  R: { press: [19, 0.36, 0.53], swing: [[0.5, 0.18, 4, 0.49], [0.72, 0.39, 13, 0.91], rest] },
};
const prop: Pair = {
  // The upper hand is a brief catch. The lower arm takes the weight until the foot lands.
  L: { press: [0, 0.45, 0.66], swing: [[0.63, 0.33, 12, 0.63], [0.78, 0.14, -4, 0.74], rest] },
  R: { press: [21, 0.26, 0.48], swing: [[0.45, 0.18, 7, 0.43], [0.61, 0.06, -10, 0.27], rest] },
};
const brace: Pair = {
  // Turn the fingers out to brace behind her, then swing wide of the shins.
  L: { press: [72, 0.32, 0.51], swing: [[0.49, 0.29, 14, 0.56], [0.64, 0.05, -9, 0.32], rest] },
  R: { press: [78, 0.31, 0.5], swing: [[0.47, 0.24, 11, 0.61], [0.61, 0.08, -6, 0.4], rest] },
};
const step: Pair = {
  L: { swing: [[0.15, 0.3, 9, 0.8], [0.41, 0.08, -7, 0.36], [0.69, 0.38, 12, 0.89], rest] },
  R: { swing: [[0.18, 0.21, 7, 0.7], [0.39, 0.31, 13, 0.57], [0.65, 0.08, -8, 0.36], rest] },
};
const unfold: Pair = {
  L: { press: [-5, 0.21, 0.38], swing: step.L.swing },
  R: { press: [-3, 0.23, 0.42], swing: step.R.swing },
};

type XYZ = [number, number, number];
export function getUpClips(make: ReturnType<typeof supportBaker>, hands: Hands,
  handTurn: (side: string, along: XYZ, down: XYZ) => Quat) {
  const bake = (name: Flyer['getUpClip'], keys: Key[], pair: Pair, mirror = false) => make(name, keys, LANDING_TIME.getup, {
    mirror,
    poseHand(t, s, direction, finger) {
      const sign = s === 'L' ? 1 : -1;
      const { press, swing } = pair[s];
      let i = 0;
      while (i < swing.length - 2 && t > swing[i + 1][0]) i++;
      const a = swing[i], b = swing[i + 1];
      const mix = MathUtils.smoothstep(t, a[0], b[0]);
      const curl = MathUtils.lerp(a[1], b[1], mix);
      const flex = MathUtils.degToRad(MathUtils.lerp(a[2], b[2], mix));
      const inward = MathUtils.lerp(a[3], b[3], mix);
      const free = press ? MathUtils.smoothstep(t, press[1], press[2]) : 1;
      const gather = press ? MathUtils.smoothstep(t, press[1] + 0.06, press[2] + 0.04) : 1;
      hands.turnFingers(s, sign, {
        curl: MathUtils.lerp(0.02, curl, gather), curlStep: 0.24 * curl * gather,
        spread: MathUtils.lerp(0.18, 0.14 - 0.31 * curl, gather), plant: 1 - gather, time: 0, flutter: 0,
      }, finger);

      // Free hands follow the forearm. Roll from palm down for balance to palm
      // inward by the hip, with a little flex as the arm changes direction.
      const normal = new Vector3(-sign * inward, inward - 1, 0).projectOnPlane(direction).normalize();
      const along = direction.clone().addScaledVector(normal, Math.tan(flex)).normalize();
      const loose = new Quaternion(...handTurn(s, along.toArray(), normal.toArray()));
      if (!press || free === 1) return loose;
      // Fey's thumb sits lower than her knuckles. Tip the fingers and roll
      // toward the little finger so the heel and all four pads meet the floor.
      const flat = new Quaternion(...handTurn(s, new Vector3(0, -0.17, 1).normalize().toArray(), [-sign * 0.11, -1, 0]));
      const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sign * MathUtils.degToRad(press[0]));
      return yaw.multiply(flat).slerp(loose, free);
    },
  });
  return [bake('standUp', back, rock), bake('standUpFront', front, push),
    bake('standUpLeft', side, prop), bake('standUpRight', side, prop, true),
    bake('standUpSeated', seated, brace), bake('standUpFolded', folded, unfold), bake('standUpKneeling', kneeling, step)];
}
