import { CubicInterpolant, Euler, MathUtils, Quaternion, Vector3, ZeroSlopeEnding } from 'three';
import type { Clip, Joint, Track } from '../../monet/src/rig';

// Seconds relative to contact. Author in the frame of the approach, then mirror
// the finished pose for the other side. All angles here are in degrees.
type Trunk = [pitch: number, yaw: number, lean: number];
type Leg = [lift: number, spread: number, twist: number, knee: number, ankle: number];
type Arm = [swing: number, spread: number, roll: number, elbow: number];
type Keys<T extends number[]> = [time: number, ...T][];
interface StrikeMotion {
  spin?: Keys<[heading: number, gaze: number]>; // continuous yaw about the vertical, eyes relative to that turn
  body: Keys<[...Trunk, ...Trunk]>; // pelvis and rib cage
  right: Keys<Leg>;
  left: Keys<Leg>;
  arms: Keys<[...Arm, ...Arm]>; // right and left, relative to the rib cage except for the ground openers
}
// A grounded strike solves the support leg from the trajectory of the pelvis.
type Step = Keys<[side: number, height: number, forward: number, pivot: number]>;
type GroundMotion = Omit<StrikeMotion, 'left' | 'right'> & { step: Step; right?: Keys<Leg> };

// The far arm comes in to guard as the near shoulder drives back. Release
// the arms a little after the leg, opening them to balance on the way down.
const sweep: StrikeMotion['arms'] = [
  [-0.23,  30, 36, 19,  73,  -24, 36,  8,  49],
  [-0.13,  47, 27, 22,  94,   11, 24, 17,  87],
  [-0.05,   9, 29, 13,  92,   39, 18, 22, 103],
  [ 0.04, -56, 41,  2,  31,   39, 19, 21, 105],
  [ 0.13, -28, 47,  8,  46,   33, 23, 20,  96],
  [ 0.29,  20, 30, 11,  69,    4, 42,  5,  51],
];

// Lift the thigh first. Keep the heel tucked through the hip turn, then
// unroll the shin in the last tenth of a second. Fold it back before landing.
const risingKick: StrikeMotion = {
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

// On foot she gathers over the ball of the support foot. Pull the heel
// tight under the thigh first, then send it straight out as the hips drive
// through. Fold at the knee before putting the foot back down for the spin.
const frontLeg: Keys<Leg> = [
  [-0.27,    4, -13,  -8,  58,  29],
  [-0.20,   28, -16,  -9,  91,  32],
  [-0.15,   83, -13,  -6, 136,  24],
  [-0.105, 128,  -9,  -4, 144,  14],
  [-0.072, 135,  -8,  -3, 121,   4],
  [-0.042, 132,  -7,  -2,  70,  -3],
  [-0.012, 123,  -6,  -1,  17,   0],
  [ 0.01,  119,  -6,   0,   6,   4],
  [ 0.043, 119,  -6,   2,  12,   3],
  [ 0.081, 124,  -9,   0,  64,   1],
  [ 0.123, 116, -12,  -3, 119,  17],
  [ 0.16,   86, -15,  -6, 128,  30],
  [ 0.216,  39, -16,  -8,  84,  24],
  [ 0.28,    6, -12, -10,  39,  13],
  [ 0.38,   12, -10,  -9,  25,   3],
];

// Bring the near hand up first. The other fist takes over the guard as
// the near arm sweeps back, then both return ahead of the descending boot.
const frontArms: StrikeMotion['arms'] = [
  [-0.27,  10, 27, 26,  87,  42,  29, 19,  72],
  [-0.17,  48, 51, 19,  62,  33,  24, 24,  90],
  [-0.11,  28, 61, 14,  44,  34,  27, 23,  93],
  [-0.06, -14, 58, 10,  40,  43,  23, 25, 102],
  [ 0,    -51, 52,  9,  32,  48,  20, 26, 101],
  [ 0.05, -61, 49,  7,  29,  45,  21, 25,  98],
  [ 0.12, -14, 41, 16,  56,  49,  26, 26,  86],
  [ 0.21,  40, 24, 26, 101,  12,  23, 17,  83],
  [ 0.34,  24, 21, 19,  79,  29,  23, 17,  86],
];

const groundFront: GroundMotion = {
  body: [
    [-0.27,   6, -18, -4,  14, -17,  -8],
    [-0.18,   8, -13, -5,  16,  19,  -4],
    [-0.11,  -7,   4, -6,   8,  18,   3],
    [-0.06, -16,  21, -4,  -7,   8,  -2],
    [ 0,    -24,  36, -1, -25, -11,  -9],
    [ 0.05, -22,  39,  2, -28, -20, -11],
    [ 0.13, -10,  17, -3,   0,   2,  -6],
    [ 0.21,  10,  -8, -6,  22,  21,   2],
    [ 0.29,  12, -20, -3,  16,  12,   4],
    [ 0.38,   3,  -9,  0,   7,  -3,   0],
  ],
  right: frontLeg, arms: frontArms,
  step: [
    [-0.27, 0,    0.69, 0.11,  6], [-0.19, 0.09, 0.71, 0.19,  8],
    [-0.12, 0.14, 0.79, 0.30, 13], [-0.07, 0.16, 0.83, 0.39, 20],
    [-0.01, 0.16, 0.85, 0.56, 33], [ 0.03, 0.15, 0.85, 0.58, 36],
    [ 0.11, 0.12, 0.80, 0.39, 27], [ 0.19, 0.07, 0.74, 0.22, 14],
    [ 0.285,0,    0.71, 0.10,  5], [ 0.35,-0.035, 0.79, 0.03,  7],
    [ 0.40,-0.01, 0.86, 0,     6],
  ],
};

// In flight the hip is already at chest height. Keep the line of the
// heel level, with the free leg sweeping back to balance the extension.
const airFront: StrikeMotion = {
  body: [
    [-0.26,  14, -16, -4,  24,  11,  -3],
    [-0.17,   4, -10, -9,  18,  24,   1],
    [-0.105,-11,   1, -8,   9,  18,   3],
    [-0.055,-13,  21, -5, -12,   6,  -5],
    [ 0,    -14,  37, -2, -33, -12, -10],
    [ 0.05, -17,  42,  4, -36, -22, -12],
    [ 0.13, -17,  17,  2,  -6,   0,  -5],
    [ 0.22,   4,  -9, -5,  19,  21,   2],
    [ 0.34,  10,  -6, -3,  22,   7,   4],
  ],
  right: [
    [-0.25,  33, -12, -6,  83, 32],
    [-0.17,  91, -15, -7, 124, 30],
    [-0.11, 132, -12, -5, 143, 16],
    [-0.074,135,  -8, -3, 127,  6],
    [-0.045,122,  -2, -3,  77, -4],
    [-0.012,107,   4, -1,  17,-10],
    [ 0.01, 103,   5,  0,   6, -9],
    [ 0.045,104,   5,  1,  12, -9],
    [ 0.09, 117,   0,  1,  67,  3],
    [ 0.14, 112, -10, -3, 123, 20],
    [ 0.21,  62, -13, -6, 113, 34],
    [ 0.33,  14, -12, -4,  68, 36],
  ],
  left: [
    [-0.26,   4, 11, 11,  69, 24],
    [-0.15,   8, 15, 13, 102, 32],
    [-0.08, -17, 19, 16,  87, 39],
    [-0.01, -32, 24, 15,  54, 42],
    [ 0.05, -28, 23, 12,  65, 40],
    [ 0.12,  13, 14, 11, 102, 36],
    [ 0.21,  51, 12,  8, 108, 23],
    [ 0.32,  16,  9,  3,  71, 20],
  ],
  arms: frontArms,
};

// Jumping spin kick. Lead with a look over the right shoulder, pull both
// elbows in through the fast part of the turn, then open into a heel sweep.
// The turning frame faces the target at contact. Keep turning through the
// hit as the knee folds and the free leg reaches down to catch her.
const jumpKick: StrikeMotion = {
  spin: [
    [-0.30,    0,   0], [-0.26,    2, -17], [-0.23,  -16, -49],
    [-0.19,  -66, -64], [-0.15, -139, -52], [-0.11, -214, -42],
    [-0.075,-274, -32], [-0.045,-317, -23], [-0.02, -345, -12],
    [ 0,    -360,   0], [ 0.04, -382,  20], [ 0.09, -393,  32],
    [ 0.16, -381,  21], [ 0.24, -363,   4], [ 0.32, -360,   0],
  ],
  body: [
    [-0.30,   8,   5,  1,  14,  12,  2],
    [-0.25,  14,   8, -4,  22,  -6, -4],
    [-0.21,   9,  12, -6,  14, -17, -7],
    [-0.15,   1,  35, -7,  10,  -6, -7],
    [-0.10,  -6,  62, -5,   3,  12, -9],
    [-0.05, -17,  83, -3, -14,  33,-10],
    [ 0,    -23,  92,  1, -25,  42,-12],
    [ 0.05, -19,  85,  3, -20,  48, -9],
    [ 0.11, -10,  62,  5,  -2,  35, -4],
    [ 0.18,   3,  28,  2,  14,  11,  2],
    [ 0.29,   6,  16,  1,  11,   5,  3],
  ],
  right: [
    [-0.30,  13, -10, -7,  33, -4],
    [-0.25,  29, -14, -6,  57,  5],
    [-0.21,  33, -18,  8,  87, 22],
    [-0.16,  51, -15, 31, 113, 30],
    [-0.115, 75,  -4, 58, 110, 17],
    [-0.08,  87,   8, 74,  74,  6],
    [-0.045, 94,  12, 83,  34, -2],
    [-0.012, 93,   6, 85,  10, -6],
    [ 0.01,  90,   1, 84,   7, -6],
    [ 0.045, 87,  -5, 78,  25,  4],
    [ 0.093, 82,  -9, 57,  81, 18],
    [ 0.15,  78, -12, 34, 114, 25],
    [ 0.23,  74, -14, 14, 100, 21],
    [ 0.32,  53, -12,  8,  68, 10],
  ],
  left: [
    [-0.30,  20,  8,  9,  32,-24],
    [-0.25,  34,  9, 12,  59,-32],
    [-0.215, 10,  8, 18,  17, 13],
    [-0.17,  14, 12, 22,  52, 30],
    [-0.11,  34, 21, 32, 103, 31],
    [-0.04,  39, 26, 41, 118, 27],
    [ 0.04,  32, 25, 40, 111, 26],
    [ 0.13,  14, 17, 23,  81, 27],
    [ 0.22,   2, 11, 13,  47, 23],
    [ 0.30,   2,  7,  6,  25,  5],
  ],
  arms: [
    [-0.30,  22, 21, 12,  68,   3, 28, 15,  64],
    [-0.25, -17, 44,  8,  54,  34, 27, 18,  76],
    [-0.21, -22, 62, 10,  49,  58, 17, 28,  94],
    [-0.15,  26, 25, 14, 103,  52, 12, 23, 110],
    [-0.09,  46, 18, 21, 108,  18, 23, 14,  92],
    [-0.04,  44, 19, 24, 106, -27, 47,  9,  57],
    [ 0.02,  33, 23, 19,  98, -56, 63,  6,  25],
    [ 0.09,  13, 45, 12,  68, -31, 66,  8,  29],
    [ 0.16,   1, 54,  8,  48,   5, 50, 12,  53],
    [ 0.26,  15, 41, 11,  57,  30, 36, 18,  76],
  ],
};

// Roll onto the side as the heel comes around. The upper body keeps
// turning through contact, then the legs gather under the shoulders.
const sideKick: StrikeMotion = {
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
const dropkick: StrikeMotion = {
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

// Both new strikes are keyed on the right. The opposite side reflects the
// entire pose, including the weight transfer over the supporting ankle.
const elbow: StrikeMotion = {
  body: [
    [-0.24,  6,  -8,   1,  13,   2,   0],
    [-0.15, 12, -26,  -5,  19, -43,  -7],
    [-0.09,  8,   2,  -2,  14, -21,  -6],
    [-0.04,  4,  28,   3,   8,  24,   1],
    [ 0,     7,  40,   6,   6,  56,   6],
    [ 0.05, 12,  47,   8,  14,  74,  10],
    [ 0.15,  8,  22,   3,  12,  38,   4],
    [ 0.32,  4,  -6,   0,   9,  -5,   0],
  ],
  // Fold the fist back by her collar and drive the elbow across. The other
  // forearm covers the ribs, opening as she follows through.
  arms: [
    [-0.23,  23, 20, 16, 103,  36, 24, 19,  95],
    [-0.14,  -8, 56, 38, 112,  47, 14, 24,  82],
    [-0.07,  57, 66, 63, 131,  43, 16, 30, 101],
    [ 0,     85, 53, 79, 132,  12, 33, 16, 110],
    [ 0.05,  98, 40, 89, 121, -16, 41,  7,  76],
    [ 0.16,  54, 18, 39, 112,  14, 27, 14,  90],
    [ 0.31,  18, 28, 15,  69,  35, 17, 12,  96],
  ],
  right: [
    [-0.24,  56, -19, 0, 112, 31], [-0.1, 94, -16, 0, 126, 39],
    [ 0.04,  61, -12, 0,  99, 23], [ 0.25, 36, -13, 0, 82, 28],
  ],
  left: [
    [-0.24,  23, 17, 0,  95, 26], [-0.09, -6, 16, 0, 76, 34],
    [ 0.04, -22, 21, 0,  42, 47], [ 0.25, 32, 12, 0, 81, 25],
  ],
};

// Draw an outside-in arc with the heel. Lead the boot with the hip, let
// the knee straighten at the top of the arc, then gather on the far side.
const crescent: StrikeMotion = {
  body: [
    [-0.29,   8, -11,   3,  14,  10,  4],
    [-0.18,   2, -31,  -3,   3,  15, -3],
    [-0.1,  -13,  -9, -11, -17,  20, -9],
    [-0.04, -19,  17,  -7, -23,   6, -3],
    [ 0.03, -12,  47,   4, -16, -30,  7],
    [ 0.13,   5,  48,   7,   8, -11, 11],
    [ 0.23,  10,  19,   4,  16,  12,  4],
    [ 0.38,   3,   1,   0,   7,   0,  0],
  ],
  right: [
    [-0.29,  26, -12,  -7,  53,  3],
    [-0.2,   60, -26, -13, 102, 23],
    [-0.13, 108, -54, -26,  92, 31],
    [-0.07, 128, -42, -18,  44, 20],
    [ 0,    133,  -4,   0,   8, 19],
    [ 0.06, 118,  39,  19,  25, 24],
    [ 0.14,  79,  14,   6,  97, 35],
    [ 0.23,  28, -10,  -2,  55, 14],
    [ 0.34,  14, -10,   0,  31,  0],
  ],
  left: [
    [-0.26,  37,  12,  8, 97, 29], [-0.1,   1, 24, 12, 78, 42],
    [ 0.03, -24,  14,  4, 52, 39], [ 0.17,   7, 18,  7, 86, 32],
    [ 0.34,  52,  17,  5, 96, 23],
  ],
  arms: [
    [-0.28,  41, 23, 16,  98,  17, 23, 15,  78],
    [-0.16,  61, 30, 35,  84, -34, 53, 20,  39],
    [-0.08,  39, 24, 20, 106, -44, 62,  7,  32],
    [ 0,    -16, 46,  6,  50,  31, 38, 19,  89],
    [ 0.09, -47, 54, -7,  22,  51, 16, 24, 102],
    [ 0.21,  18, 29,  7,  71,  41, 17, 20,  98],
    [ 0.35,  33, 21, 21,  89,  20, 30,  5,  76],
  ],
};

// Between hits, let the striking leg fold back while the opposite knee
// floats through. The arms follow the turn a beat later. The last keys
// reach for the roof with one boot, then absorb the landing.
export const REBOUND_TOUCH = 0.76;
const rebound: StrikeMotion = {
  body: [
    [0.09,  -8,   9,  2,   3,  -7,  1],
    [0.22,   9,  -4, -4,  18,  10,  4],
    [0.34,  17, -23, -8,  30,  21,  6],
    [0.49,   7, -29, -6,  18,  12,  6],
    [0.63,   1, -21, -2,   7,  -5,  1],
    [0.76,   4, -12,  1,  12, -13, -4],
    [0.85,  13,  -6,  4,  28,   0, -5],
    [1.02,   4,  -5,  0,  12,  10,  1],
  ],
  right: [
    [0.09,  86, -14,  -9, 108, 24],
    [0.21,  46, -23, -12, 117, 30],
    [0.34,  26, -24, -13, 122, 39],
    [0.49,   3, -17, -10,  89, 31],
    [0.62,   2, -11,  -7,  45, 22],
    [0.725, -2,  -6,  -4,  15, -1],
    [0.76,   5,  -6,  -4,  19,-19],
    [0.80,  29,  -7,  -5,  49,-29],
    [0.84,  46,  -8,  -6,  69,-34],
    [0.88,  65, -11,  -8,  94,-18],
    [0.927, 49, -12,  -8, 108,  9],
    [1.02,  20,  -6,  -5,  30,-19],
  ],
  left: [
    [0.09,  28, 17,   7,  97, 26],
    [0.23,  74, 16,   8, 119, 31],
    [0.37, 103, 16,   6, 134, 24],
    [0.51,  84, 17,   8,  99, 18],
    [0.65,  60, 14,   7,  80, 16],
    [0.76,  37,  9,   5,  43,  4],
    [0.86,  46,  9,   6,  76,-27],
    [0.94,  39,  8,   5,  66,-32],
    [1.02,  19,  7,   5,  46,-23],
  ],
  arms: [
    [0.09, -21, 39, 10,  61,  50, 22, 25,  89],
    [0.23,  23, 29, 14,  85,   6, 44, 14,  62],
    [0.36,  54, 19, 24, 105, -34, 49,  9,  44],
    [0.49,  48, 24, 26, 101, -47, 54,  8,  37],
    [0.62,  35, 39, 19,  82, -19, 62, 10,  42],
    [0.75,   7, 56,  9,  46,  24, 52, 12,  57],
    [0.87, -23, 45,  6,  32,  46, 26, 22,  74],
    [1.02,   9, 24,  8,  56,  35, 19, 20,  82],
  ],
};

// Drop before the catch, then drive up through the lead knee. The shoulders
// finish the reach while the rear leg stays extended through the hit.
const lungeStep: Step = [
  [-0.26, 0,    0.86, 0,     4], [-0.18,-0.04, 0.73, 0.03,  4],
  [-0.12,-0.03, 0.66, 0.08,  4], [-0.08, 0.01, 0.61, 0.16,  6],
  [-0.04, 0.05, 0.64, 0.26,  8], [ 0,    0.08, 0.69, 0.33, 12],
  [ 0.04, 0.09, 0.68, 0.34, 13], [ 0.12, 0.05, 0.67, 0.25, 10],
  [ 0.2,  0.01, 0.73, 0.16,  6], [ 0.31,-0.03, 0.8,  0.06,  5],
  [ 0.41, 0,    0.87, 0,     4],
];

// Wind the elbow behind the ribs, sweep the fist over the outside of the
// shoulder, then let it carry across the opposite hip before folding back.
// Both feet and both hands mirror as a unit for the second haymaker.
const haymaker: StrikeMotion['arms'] = [
  [-0.26,   5, 14, 10,  56,  14, 14, 13,  67],
  [-0.20, -14, 28,-12,  91,  39, 14, 10, 102],
  [-0.16, -57, 48,-63, 111,  52, 14, 11, 111],
  [-0.13, -31, 74,-43, 117,  49, 16, 10, 114],
  [-0.108, 20, 93,  5,  86,  45, 18,  9, 119],
  [-0.09,  76, 92, 44,  56,  41, 20,  6, 121],
  [-0.073,110, 82, 66,  37,  38, 21,   0, 120],
  [-0.052,115, 66, 82,  31,  35, 23,  -7, 122],
  [-0.034,110, 49, 99,  33,  32, 25, -13, 123],
  [-0.01,  95, 30, 97,  39,  31, 27, -19, 124],
  [ 0.004, 91, 26, 92,  40,  31, 28, -21, 124],
  [ 0.033, 92, 26, 91,  41,  30, 28, -22, 123],
  [ 0.065, 79, -7, 85,  51,  29, 28, -20, 121],
  [ 0.095, 52,-15, 62,  82,  32, 25, -12, 119],
  [ 0.15,  12,  7, 15, 122,  43, 18,  8, 105],
  [ 0.24,  25, 16, 10, 118,  38, 15, 11, 102],
  [ 0.34,  20, 15, 14,  91,  27, 14, 12,  86],
  [ 0.44,  11, 14,  8,  40,  16, 15, 11,  51],
];

// Gather the fist during the step. Bring the elbow behind it before
// extending straight through the target, then draw back into guard.
const lungingPunch: GroundMotion = {
  step: lungeStep,
  body: [
    [-0.26,  5,  -6,  0,  10,  -7,  0],
    [-0.17,  8, -22, -4,  11, -42,  2],
    [-0.12,  8, -12, -3,   9, -51, -4],
    [-0.08,  5,   7, -1,   4, -23,-12],
    [-0.04,  4,  28,  2,   6,  24,-17],
    [ 0,     6,  34,  3,  12,  53,-12],
    [ 0.045, 8,  37,  4,  16,  67, -5],
    [ 0.09,  9,  30,  3,  21,  69,  4],
    [ 0.155, 9,  10,  1,  16,  22,  6],
    [ 0.24,  6,  -6, -1,  10, -14,  1],
    [ 0.35,  3, -11,  0,   7, -19,  0],
    [ 0.44,  2,  -4,  0,   5,  -6,  0],
  ],
  arms: [
    [-0.26,   5, 14, 10,  56,  14, 14, 13,  67],
    [-0.20, -16, 22,-37, 121,  39, 14, 10, 102],
    [-0.16, -25, 37,-59, 113,  52, 14, 11, 111],
    [-0.13, -27, 58,-61,  78,  49, 16, 10, 114],
    [-0.108,-33, 56,-62,  86,  45, 18,  9, 119],
    [-0.09, -40, 54,-59, 105,  41, 20,  6, 121],
    [-0.073,-22, 58,-36, 117,  38, 21,  0, 120],
    [-0.052, 29, 59, 17, 103,  35, 23, -7, 122],
    [-0.034, 68, 46, 56,  73,  32, 25,-13, 123],
    [-0.01,  85, 29, 76,  45,  31, 27,-19, 124],
    [ 0.004, 89, 26, 84,  40,  31, 28,-21, 124],
    [ 0.033, 89, 26, 83,  40,  30, 28,-22, 123],
    [ 0.065, 63, 47, 47,  80,  29, 28,-20, 121],
    [ 0.095, 22, 40, -4, 115,  32, 25,-12, 119],
    [ 0.15,   5, 23,-15, 131,  43, 18,  8, 105],
    [ 0.24,   4, 24,-14, 128,  38, 15, 11, 102],
    [ 0.34,  20, 15, 14,  91,  27, 14, 12,  86],
    [ 0.44,  11, 14,  8,  40,  16, 15, 11,  51],
  ],
};

const standingPunch: GroundMotion = {
  step: [
    [-0.26, 0,    0.86,  0,     4], [-0.17,-0.10, 0.75, -0.10,  6],
    [-0.12,-0.14, 0.69, -0.15,  8], [-0.08,-0.10, 0.70, -0.045, 9],
    [-0.04, 0.01, 0.76,  0.26, 13], [ 0,    0.09, 0.81,  0.53, 16],
    [ 0.04, 0.11, 0.80,  0.56, 17], [ 0.09, 0.09, 0.75,  0.46, 15],
    [ 0.16, 0.02, 0.74,  0.22, 10], [ 0.24,-0.04, 0.79,  0.05,  6],
    [ 0.32,-0.03, 0.83,  0,     5], [ 0.42, 0,    0.87,  0,     4],
  ],
  body: [
    [-0.26,  5,  -6,  0,  10,  -7,  0],
    [-0.18, 10, -35, -5,  13, -45,  4],
    [-0.13, 11, -28, -4,  14, -60, -1],
    [-0.09,  7,  -2, -1,   6, -41,-11],
    [-0.05,  4,  25,  2,   2,   2,-16],
    [-0.02,  4,  39,  3,   5,  40,-14],
    [ 0.005, 7,  44,  3,  10,  59,-11],
    [ 0.04,  8,  46,  4,  14,  71, -6],
    [ 0.085,11,  40,  4,  21,  76,  3],
    [ 0.155,11,  13,  1,  20,  33,  7],
    [ 0.24,  6, -10, -1,  11, -16,  1],
    [ 0.35,  3, -11,  0,   7, -19,  0],
    [ 0.44,  2,  -4,  0,   5,  -6,  0],
  ],
  arms: haymaker,
};

// The other lead steps inside. Keep the forearm folded close through
// contact and unwind the shoulders a beat after the hips.
const groundElbow: GroundMotion = {
  step: [
    [-0.23, 0,    0.85, 0,     4], [-0.14,-0.03, 0.76, 0.08,  5],
    [-0.07, 0,    0.75, 0.23,  9], [ 0,    0.05, 0.79, 0.415,15],
    [ 0.04, 0.06, 0.79, 0.43, 16], [ 0.14, 0.02, 0.77, 0.23, 10],
    [ 0.24,-0.04, 0.81, 0.07,  6], [ 0.34, 0,    0.86, 0,     4],
  ],
  body: [
    [-0.23,  5,  -8,  0,  10, -11,  0],
    [-0.14, 10, -20, -2,  18, -35, -6],
    [-0.08,  8,   4, -3,  13, -14, -9],
    [-0.04,  6,  23, -2,   9,  23,-10],
    [ 0,     5,  37,  1,  12,  55, -9],
    [ 0.04,  7,  42,  3,  16,  67, -4],
    [ 0.12,  9,  21,  1,  14,  38, -2],
    [ 0.23,  6,  -7, -1,   9, -13,  1],
    [ 0.34,  4,  -5,  0,   8,  -6,  0],
  ],
  arms: [
    [-0.23,   6, 16, 14,  65,  22, 14, 14,  73],
    [-0.14,  20, 37, 29, 126,  44, 15, 16,  96],
    [-0.08,  79, 54, 53, 135,  39, 14, 15, 110],
    [-0.04, 105, 38, 69, 139,  23, 28,  6, 126],
    [ 0,    118,  6, 77, 140,  12, 32,  6, 132],
    [ 0.04, 117,-16, 82, 137,  10, 31,  7, 135],
    [ 0.11,  77,  2, 57, 132,  25, 24,  9, 118],
    [ 0.19,  29, 16, 21, 122,  37, 13, 13, 102],
    [ 0.28,  21, 15, 14,  89,  30, 14, 15,  92],
    [ 0.36,  10, 15,  9,  53,  20, 14, 11,  57],
  ],
};

const crescentStep: Step = [
  [-0.29, 0,    0.76, 0.04,   7], [-0.2,  0.08, 0.72, 0.16,  10],
  [-0.1,  0.14, 0.81, 0.31,  33], [ 0,    0.13, 0.85, 0.43,  59],
  [ 0.08, 0.11, 0.81, 0.42,  65], [ 0.2,  0.06, 0.72, 0.25,  26],
  [ 0.36, 0,    0.79, 0.07,   8],
];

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

export const STRIKE_CONTACT = 0.3;

/** Bake local joint rotations once. The normal clip player then samples both
 * sides of a combo blend, including slow motion and mirrored attacks. */
export function strikeClips(index: ReadonlyMap<string, number>, joints: Joint[], scale: number) {
  const joint = (name: string) => new Vector3(...joints[index.get(name)!].t);
  const leg = (joint('lowerLegL').length() + joint('footL').length()) * scale;
  function bake(name: string, motion: StrikeMotion | GroundMotion, contact = STRIKE_CONTACT, planted = false): Clip {
    const lunging = 'step' in motion && motion.step === lungeStep;
    const front = motion === groundFront, boxing = lunging || motion === standingPunch || motion === groundElbow;
    const body = curve(motion.body), arms = curve(motion.arms);
    const spin = motion.spin && curve(motion.spin);
    const right = motion.right && curve(motion.right);
    const left = 'step' in motion ? null : curve(motion.left);
    const recovery = Math.max(front ? 0.47 : 0.4, motion.body.at(-1)![0]);
    const times = Float32Array.from({ length: Math.ceil((contact + recovery) * 120) + 1 }, (_, i) => i / 120);
    const tracks = new Map<string, Track>();
    const stance = 'step' in motion ? curve(motion.step) : undefined;
    const translation = new Float32Array(times.length * 3);
    if (stance) tracks.set('travel', { joint: index.get('hips')!, path: 'translation', times, values: translation, interp: 'SMOOTH' });
    for (let i = 0; i < times.length; i++) {
      const t = times[i] - contact;
      const write = (bone: string, q: Quaternion) => {
        let track = tracks.get(bone);
        if (!track) {
          track = { joint: index.get(bone)!, path: 'rotation', times, values: new Float32Array(4 * times.length), interp: 'SMOOTH' };
          tracks.set(bone, track);
        }
        q.toArray(track.values, i * 4);
      };
      const [px, py, pz, cx, cy, cz] = body(t);
      // With both feet under her, coil over the back hip and let the
      // shoulder finish the reach. The advancing version drives off a stride.
      const press = planted && boxing ? MathUtils.smoothstep(t, -0.15, 0)
        * (1 - MathUtils.smoothstep(t, 0.035, 0.19)) : 0;
      const drive = lunging ? MathUtils.smoothstep(t, -0.25, -0.145)
        * (1 - MathUtils.smoothstep(t, 0.055, 0.25)) : 0;
      const hips = turn(px + 8 * press + 18 * drive, py, pz), chest = turn(cx + 15 * press + 25 * drive, cy, cz);
      const plant = stance?.(t);
      if (plant) {
        if (planted) {
          plant[0] *= 0.7;
          plant[2] *= boxing ? 0.44 : front ? 0.64 : 0.83;
        } else if (motion === lungingPunch) {
          // Finish the reach from the hip so the elbow can stay bent.
          plant[2] += 0.025 * MathUtils.smoothstep(t, -0.085, -0.005) * (1 - MathUtils.smoothstep(t, 0.03, 0.14));
        }
        const [x, , z] = plant;
        joint('hips').add(new Vector3(x / scale, 0, z / scale)).toArray(translation, i * 3);
      }
      const waist = new Quaternion().slerp(local(hips, chest), 0.5);
      // Carry the entire rig through the unwrapped turn. Solve the
      // waist and legs in that rotating frame so the knees track the hips.
      const rotation = spin?.(t);
      write('hips', rotation ? turn(0, rotation[0], 0).multiply(hips) : hips);
      write('spine', waist);
      write('chest', waist);
      // Keep her eyes on the robot as the chest turns and leans away.
      const gaze = local(chest, turn(10 + 0.19 * cx, rotation?.[1] ?? 0.14 * cy, 0.27 * cz));
      const neck = new Quaternion().slerp(gaze, 0.62);
      write('neck', neck);
      write('head', local(neck, gaze));

      const upper = arms(t);
      for (const side of ['L', 'R']) {
        const s = side === 'L' ? 1 : -1;
        // Twist at the hip. The knee only bends about one local axis.
        const free = side === 'L' ? left : right;
        let thigh = new Quaternion(), shin = new Quaternion(), foot = new Quaternion();
        if (free) {
          const [lift, spread, twist, knee, ankle] = free(t);
          thigh = turn(-lift, 0, spread).multiply(turn(0, twist, 0));
          shin = turn(Math.max(4, knee), 0, 0);
          foot = turn(ankle, 0, 0);
        }
        // Set the kicking foot back down toe first, easing its weight onto
        // the heel before the guard relaxes or the next turn takes over.
        const plantWeight = !free ? 1 : front ? MathUtils.smoothstep(t, 0.16, 0.23) : 0;
        if (plant && plantWeight > 0) {
          // Solve the two equal leg segments to the ankle. The front boot
          // pivots in place and the back heel rolls up as her weight passes.
          const [x, y, z, pivot] = plant;
          const socket = joint('upperLeg' + side).multiplyScalar(scale).applyQuaternion(hips).add(new Vector3(x, y, z));
          const roll = side === 'L' ? 0 : front ? 0.55 * (1 - MathUtils.smoothstep(t, 0.215, 0.31))
            : planted ? MathUtils.smoothstep(z, 0.04, 0.24) : lunging ? drive : MathUtils.smoothstep(z, 0.1, 0.38);
          const yaw = side === 'L' ? pivot : -13 + 28 * roll;
          const sole = turn(0, yaw, 0).multiply(turn(-12 + 59 * roll, 0, 0));
          const delta = side === 'L' ? new Vector3(0.22, 0.07, 0.28) : new Vector3(-0.2, 0.07 + 0.1 * roll, -0.14 + 0.09 * roll);
          if (planted) {
            // Rotate over the ball of the foot. A kicking leg comes back
            // to the same spot, with no step out or extra shuffle on reset.
            const toe = joint('toe' + side).multiplyScalar(scale).applyQuaternion(sole);
            if (motion === standingPunch) {
              // Brace the rear toe before the hips turn. Keep the lead foot
              // under her and release the back foot as the arm folds.
              const brace = side === 'R' ? MathUtils.smoothstep(t, -0.24, -0.13)
                * (1 - MathUtils.smoothstep(t, 0.12, 0.25)) : 0;
              delta.set(s * 0.16, 0.015 + 0.03 * Math.sin(Math.PI * brace), 0.115 - 0.21 * brace);
            } else delta.set(s * 0.12, 0.015, 0.08 + s * 0.045);
            delta.sub(toe);
          } else if (boxing) {
            // Keep both toes on their marks through impact. Gather the
            // rear boot first so the lead knee can straighten on recovery.
            const toe = joint('toe' + side).multiplyScalar(scale).applyQuaternion(sole);
            if (side === 'L') {
              const step = MathUtils.smoothstep(t, -0.21, -0.068)
                * (1 - MathUtils.smoothstep(t, 0.18, motion === lungingPunch ? 0.39 : 0.33));
              delta.set(0.1 + 0.18 * step, 0.015 + 0.16 * Math.sin(Math.PI * step), 0.075 + 0.64 * step);
            } else {
              const trail = MathUtils.smoothstep(t, -0.24, -0.12) * (1 - MathUtils.smoothstep(t, 0.07, 0.21));
              delta.set(-0.12 - 0.085 * trail, 0.015 + 0.07 * Math.sin(Math.PI * trail), 0.075 - 0.245 * trail);
            }
            delta.sub(toe);
          } else if (front) {
            // Pivot around a fixed toe. Once the kicking foot has landed,
            // pick up the support foot and step it back into the idle stance.
            const toe = joint('toe' + side).multiplyScalar(scale).applyQuaternion(sole);
            if (side === 'L') {
              const step = MathUtils.smoothstep(t, 0.30, 0.425);
              delta.set(0.23 - 0.13 * step, 0.015 + 0.105 * Math.sin(Math.PI * step), 0.38 - 0.30 * step);
            } else delta.set(-0.11, 0.015, 0.065);
            delta.sub(toe);
          }
          delta.sub(socket);
          const bend = Math.acos(Math.min(0.999, delta.length() / leg)) / rad;
          const aim = new Quaternion().setFromUnitVectors(new Vector3(0, -1, 0), delta.normalize()).multiply(turn(0, yaw, 0));
          thigh.slerp(aim.clone().multiply(turn(-bend, 0, 0)), plantWeight);
          shin.slerp(turn(2 * bend, 0, 0), plantWeight);
          foot.slerp(local(aim.multiply(turn(bend, 0, 0)), sole), plantWeight);
        }
        write('upperLeg' + side, local(hips, thigh));
        write('lowerLeg' + side, shin);
        write('foot' + side, foot);

        const [swing, out, roll, bend] = upper.subarray(s > 0 ? 4 : 0);
        // Roll the shoulder under her chin. The punch is already keyed
        // level in the approach frame. Only the elbow needs the lift.
        const punching = (motion === lungingPunch || motion === standingPunch) && side === 'R';
        const shrug = punching ? 18 * (press + drive) : 0;
        const shoulder = turn(0, -s * swing * 0.16, s * out * 0.1 - shrug);
        const lift = side === 'R' && !punching ? 16 * drive * MathUtils.smoothstep(t, -0.085, 0) : 0;
        const arm = turn(-swing - lift, 0, s * (out - 90)).multiply(turn(roll, 0, 0));
        // Ground punches and elbows are keyed in the approach frame as the chest turns underneath.
        write('shoulder' + side, shoulder);
        write('upperArm' + side, boxing ? local(chest.clone().multiply(shoulder), arm) : arm);
        write('lowerArm' + side, turn(0, -s * bend, 0));
        write('hand' + side, punching ? turn(0, 2, 0) : turn(0, -s * 5, -s * 7));
      }
    }
    return { name, duration: times[times.length - 1], tracks: [...tracks.values()] };
  }
  const ground = (planted: boolean) => ({
    kick1: bake('groundFront', groundFront, STRIKE_CONTACT, planted),
    cross: bake('cross', planted ? standingPunch : lungingPunch, STRIKE_CONTACT, planted),
    elbow: bake('groundElbow', planted ? groundElbow : { ...groundElbow, step: lungeStep }, STRIKE_CONTACT, planted),
    crescent: bake('groundCrescent', { ...crescent, step: crescentStep }, STRIKE_CONTACT, planted),
  });
  return {
    air: {
      kick1: bake('airFront', airFront), risingKick: bake('risingKick', risingKick), jumpKick: bake('jumpKick', jumpKick),
      sideKick: bake('sideKick', sideKick), elbow: bake('elbow', elbow), crescent: bake('crescent', crescent),
    },
    ground: ground(false), planted: ground(true),
    dropkick: bake('dropkick', dropkick),
    rebound: bake('rebound', rebound, 0),
  };
}
