import { GRAVITY } from '../../monet/src/locomotion';
import type { SupportKey } from './support';
import type { Vec3 } from './world';

// Seconds after calling the walrus on foot. Keep the fingers at her lips
// through both notes, including the longer tail of a slower take.
export const WHISTLE = { contact: 0.32, release: 1.14, end: 1.52 };

// The path is in the walrus's frame. Limb targets are in Fey's turning
// frame, in cm from her hips. Positive X is her left, positive Z is forward.
type Foot = [number, number, number, number, number, number];
function key(t: number, path: Vec3, pitch: number, twist: number, lean: number,
  left: Foot, right: Foot, palmL: Vec3, palmR: Vec3, pelvis = pitch * 0.23): SupportKey {
  return [t, path, [pelvis, 0, lean * 0.4], [pitch, twist, lean], [pitch * 0.32, twist * 1.4, lean * 0.32],
    left, right, [...palmL, 0.9, -1, -1], [...palmR, -0.9, -1, -1]];
}

// Knees forward, heels tucked back and insteps against the rounded back.
const footL: Foot = [39, -20, -8, 48, 8, 35], footR: Foot = [-39, -20, -8, 48, -8, -35];
const palmL: Vec3 = [12, -5.3, 36], palmR: Vec3 = [-12, -5.3, 36];
function seated(t: number, pitch: number, look = 2): SupportKey {
  return [t, [0, 0, 0], [5, 0, 0], [pitch, 0, 0], [look, 0, 0], footL, footR,
    [...palmL, 0.9, -1, -1], [...palmR, -0.9, -1, -1]];
}
// Let the pelvis roll with the stroke while the shoulders counterbalance
// and the gaze stays level. The hands and heels have the same four anchors.
function ride(t: number, rock: number, pitch: number, look: number) {
  const frame = seated(t, pitch, look);
  frame[2] = [5 + (pitch - 48) * 0.5, -rock, 0.6 * rock];
  frame[3] = [pitch, rock, -rock];
  frame[4][1] = -0.45 * rock;
  return frame;
}
export const SEATED = [
  ride(0, 0, 44, 2), ride(0.25, 3, 49, 0), ride(0.5, 0, 53, 4), ride(0.75, -3, 48, 5), ride(1, 0, 44, 2),
];

// Keep the support points fixed as she looks into the bend, lowers
// herself over the shoulders on a climb and sits back on the descent.
export const RIDE_TURN = [0, 1].map(t => key(t, [0, 0, 0], 36, 12, -10, footL, footR, palmL, palmR));
export const RIDE_PITCH = [key(0, [0, 0, 0], 19, 0, 0, footL, footR, palmL, palmR), seated(0.5, 31),
  key(1, [0, 0, 0], 46, 0, 0, footL, footR, palmL, palmR)];

const smooth = (t: number) => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);

// All four pushes share a rhythm. A rider already in the air skips
// the crouch. All times except duration are fractions of the clip.
export const BOARD = {
  duration: 1.2, takeoff: 0.12, grip: 0.32, load: 0.37, release: 0.44, apex: 0.64, seat: 0.84,
};
const { takeoff, grip, load, release, apex, seat } = BOARD;
const origin: Vec3 = [0,0,0];
const ramp = (t: number, a: number, b: number) => smooth((t - a) / (b - a));

// The flipper and the wrists rotate about the same shoulder. He dips
// the edge under her hands, then flicks her up as she pushes away.
export const FORE_ROOT: Vec3 = [0.66, -0.93, 0.285];
export const paddleAngle = (t: number) => -0.71 - 0.07 * ramp(t, grip, 0.35) + 0.59 * ramp(t, 0.35, release + 0.04);
function paddle(t: number, sign: number): Vec3 {
  const a = paddleAngle(t), c = Math.cos(a), s = Math.sin(a);
  return [100 * FORE_ROOT[0] + 113 * c - 14 * s,
    100 * FORE_ROOT[1] + 113 * s + 14 * c, 100 * FORE_ROOT[2] + sign * 17];
}

type Hold = {
  wrist: (t: number, sign: number) => Vec3 | undefined;
  slope: number | ((t: number) => number);
  curl?: number;
};

// Cubic with velocities in cm per unit phase. Match the velocity at
// both ends of each support interval, including the instant of release.
function hermite(a: number, b: number, va: number, vb: number, u: number, dt: number) {
  return a + (b - a) * smooth(u) + dt * u * (1 - u) * ((1 - u) * va - u * vb);
}

// Stop at reversals and carry through a key when both slopes agree.
// Clamping a spline after sampling would introduce stops between poses.
function poseCurve(keys: SupportKey[], channel: number) {
  const values = keys.map(k => k[channel] as number[]);
  const slopes = values.map((v, i) => v.map((x, j) => {
    if (!i || i === keys.length - 1) return 0;
    const a = (x - values[i - 1][j]) / (keys[i][0] - keys[i - 1][0]);
    const b = (values[i + 1][j] - x) / (keys[i + 1][0] - keys[i][0]);
    return a * b > 0 ? 2 * a * b / (a + b) : 0;
  }));
  return (t: number) => {
    let i = 0;
    while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
    const dt = keys[i + 1][0] - keys[i][0], u = (Math.min(1, t) - keys[i][0]) / dt;
    return values[i].map((a, j) => hermite(a, values[i + 1][j], slopes[i][j], slopes[i + 1][j], u, dt));
  };
}

// m/s remaining when the knees finish braking. Transfer that velocity
// to the walrus at the instant the hips reach the seat.
const vaultSeatSpeed = 1.18;
const cushion = 0.04, flight = seat - cushion - release;
function flightRemaining(t: number) {
  const left = Math.max(0, seat - t);
  return (left < 2 * cushion ? left ** 2 / (4 * cushion) : left - cushion) / flight;
}

// A fixed beat and the height needed to clear the animal determine
// launch speed and effective gravity. Coast horizontally in free flight.
// Over the last few frames the knees take the speed out of the descent.
function pushOff(catchAt: Vec3, low: Vec3, launch: Vec3, clearance: number) {
  const peak = (apex - release) / flight;
  const lift = (clearance - (1 - peak) * launch[1]) / (peak * (1 - peak));
  const incoming = low.map((v, i) => 1.4 * (v - catchAt[i]) / (load - grip));
  const transfer = launch.map((v, i) => i === 1 ? 0 : (v - catchAt[i]) / (release - grip));
  const impulse = launch.map((v, i) => ((i === 1 ? lift : 0) - v) / flight);
  const path = (t: number): Vec3 => {
    if (t >= seat) return [0,0,0];
    if (t < load) return catchAt.map((v, i) => hermite(v, low[i], incoming[i], transfer[i],
      (t - grip) / (load - grip), load - grip)) as Vec3;
    if (t < release) return low.map((v, i) => hermite(v, launch[i], transfer[i], impulse[i],
      (t - load) / (release - load), release - load)) as Vec3;
    const w = flightRemaining(t);
    const sink = 100 * vaultSeatSpeed * BOARD.duration * (seat - t) * Math.max(0, 1 - (seat - t) / (2 * cushion)) ** 2;
    return [launch[0] * w, (launch[1] + lift * (1 - w)) * w + sink, launch[2] * w];
  };
  return { path, incoming };
}

function pose(t: number, pitch: number, twist: number, lean: number,
  left: Foot, right: Foot, palmL: Vec3, palmR: Vec3, pelvis?: number | Vec3) {
  const frame = key(t, origin, pitch, twist, lean, left, right, palmL, palmR,
    typeof pelvis === 'number' ? pelvis : undefined);
  if (Array.isArray(pelvis)) frame[2] = pelvis;
  return frame;
}

// The leading hip takes the seat first. The elbows yield as her weight
// arrives, then the chest rises ahead of the chin. Keep all contacts fixed.
function absorb(t: number, pitch: number, tilt: number, look: number) {
  const frame = seated(t, pitch, look);
  frame[2] = [5 + (pitch - 46) * 0.46, -0.45 * tilt, tilt * 0.35];
  frame[3] = [pitch, tilt, -0.7 * tilt];
  frame[4][2] = -0.4 * tilt;
  return frame;
}

// Keep yielding with the swimmer after control returns to the player.
export const RIDE_LOAD = [absorb(0, 58, 0, 8), absorb(1, 76, 0, 26)];

// Solve independent damped followers in seconds during the bake. The
// pelvis initiates the motion, the chest follows and the extremities
// trail the swing. Constrain the supports afterwards so they never drift.
function followThrough(keys: SupportKey[], duration: number, seatAt: number) {
  const frames = Math.ceil(duration * 60);
  const steps = 4, dt = duration / (frames * steps);
  // Natural frequency (rad/s), anticipation (s).
  const settings = [[55,0.032], [42,0.022], [33,0.012], [43,0.025], [42,0.014], [41,0.021], [37,0.006]];
  const channels = settings.map(([frequency, lead], i) => {
    const sample = poseCurve(keys, 2 + i);
    const value = sample(0), speed = value.map(() => 0);
    return (frame: number) => {
      for (let k = 1; frame > 0 && k <= steps; k++) {
        const target = sample((frame - 1 + k / steps) / frames + lead / duration);
        for (let j = 0; j < value.length; j++) {
          const acceleration = frequency ** 2 * (target[j] - value[j]) - 1.44 * frequency * speed[j];
          speed[j] += acceleration * dt;
          value[j] += speed[j] * dt;
        }
      }
      const t = frame / frames;
      const lock = i >= 3 ? Math.max(1 - ramp(t, takeoff, 0.23), ramp(t, seatAt - 0.085, seatAt)) : 0;
      return lock ? sample(t).map((v, j) => value[j] + lock * (v - value[j])) : [...value];
    };
  });
  return Array.from({ length: frames + 1 }, (_, i) =>
    [i / frames, origin, ...channels.map(sample => sample(i))] as SupportKey);
}

// During a turn the extended limbs carry more of the moment of inertia.
// Integrate angular speed over the actual tuck, then scale to the required
// heading so opening out brakes the turn just ahead of the landing.
function spin(poses: SupportKey[], heading: number, start: number, end: number) {
  const radius2 = ([x,,z]: number[]) => x * x + z * z;
  const frames = poses.length - 1;
  const angle = [0];
  for (let i = 1; i <= frames; i++) {
    const [,,,,, left, right, wristL, wristR] = poses[i];
    const inertia = 1500 + 0.15 * (radius2(left) + radius2(right)) + 0.07 * (radius2(wristL) + radius2(wristR));
    const u = ((i - 0.5) / frames - start) / (end - start);
    const speed = ramp(u, 0, 0.31) * (1 - ramp(u, 0.66, 1)) / inertia;
    angle.push(angle[i - 1] + speed);
  }
  return (t: number) => {
    const f = Math.min(1, t) * frames, i = Math.min(frames - 1, Math.floor(f));
    const a = angle[i] + (angle[i + 1] - angle[i]) * (f - i);
    return heading * (1 - a / angle[frames]);
  };
}

function move(heading: number, hold: Hold, push: ReturnType<typeof pushOff>, stroke: SupportKey[],
  turnStart = release, turnEnd = 0.78) {
  const keys = [
    pose(0, 9, 0, 0, [11,-81,-7,0,5,0], [-11,-81,8,0,-5,0], [25,-10,15], [-25,-9,12]),
    pose(0.102, 49, -9, 5, [13,-54,-10,4,7,0], [-12,-54,12,1,-6,0], [35,-1,6], [-42,5,2], [29,5,-3]),
    pose(0.163, 35, -5, -5, [16,-53,-6,21,8,0], [-12,-74,-1,20,-6,0], [35,18,43], [-43,5,23], [18,6,1]),
    ...stroke, absorb(seat, 56, -5, 13), absorb(0.924, 76, 4, 26), absorb(1, 64, 2, 18),
  ];

  const weight = (t: number) => ramp(t, grip - 0.09, grip) * (1 - ramp(t, release, release + 0.07));
  // Bake the handholds in Fey's turning frame. Leave an unplanted arm
  // entirely under the control of the authored swing.
  const poses = followThrough(keys, BOARD.duration, seat);
  const turn = spin(poses, heading, turnStart, turnEnd);
  for (const frame of poses) {
    const t = frame[0], held = Math.max(grip, Math.min(t, release)), yaw = turn(held), s = Math.sin(yaw), c = Math.cos(yaw);
    // Roll off the ball of the trailing foot and uncurl as it leaves.
    frame[5][6] = -frame[5][3] * (1 - ramp(t, 0.11, 0.19));
    frame[6][6] = -frame[6][3] * (1 - ramp(t, 0.15, 0.235));
    // Look up for the handhold, then spot the seat ahead of the turn.
    const lookUp = ramp(t, 0, 0.11) * (1 - ramp(t, 0.17, grip));
    frame[4][0] -= 17 * lookUp;
    frame[4][1] += (turn(Math.min(1, t + 0.056)) - turn(t)) * 180 / Math.PI;
    const [x, y, z] = push.path(held);
    for (const sign of [1, -1]) {
      const mark = hold.wrist(held, sign);
      if (!mark) continue;
      const [px, py, pz] = mark, wrist = frame[sign > 0 ? 7 : 8];
      wrist[0] += ((px - x) * c - (pz - z) * s - wrist[0]) * weight(t);
      wrist[1] += (py - y - wrist[1]) * weight(t);
      wrist[2] += ((px - x) * s + (pz - z) * c - wrist[2]) * weight(t);
    }
  }
  const hand = (t: number, side: 'L' | 'R') => {
    const sign: 1 | -1 = side === 'L' ? 1 : -1;
    const plant = hold.wrist(t, sign) ? weight(t) : 0;
    const a = (typeof hold.slope === 'number' ? hold.slope : hold.slope(t)) * plant;
    const along: Vec3 = [sign * 0.14, Math.sin(a), Math.cos(a)];
    const normal: Vec3 = [0, -Math.cos(a), Math.sin(a)];
    const free = (1 - plant) * (1 - ramp(t, seat - 0.12, seat));
    return { sign, along, normal, free, grip: (hold.curl ?? 0) * plant };
  };
  // One hand or the midpoint of the pair, before fitting the move.
  const left = hold.wrist(grip, 1)!, right = hold.wrist(grip, -1) ?? left;
  const contact = left.map((v, i) => (v + right[i]) / 2);
  return { turn, ...push, poses, hand, contact, seat, duration: BOARD.duration };
}

const vaults = {
  // One palm on the ribs. Throw the free arm up as the outside leg
  // scissors across the spine, then bring the other knee through.
  flank: move(-Math.PI / 2, { wrist: (_, s) => s > 0 ? [36,-31,0] : undefined, slope: 0.72 },
    pushOff([101,-23,-19], [91,-28,-22], [81,-3,-25], 63), [
    pose(0.23, 40, -17, -8, [20,-44,-14,31,12,0], [-15,-71,-35,56,-7,0], [24,37,61], [-57,16,4], [16,9,-2]),
    pose(grip, 72, 6, -12, [22,-53,-34,43,12,-3], [-31,-57,-44,57,-21,-7], [20,-8,65], [-62,26,-1], [53,4,-7]),
    pose(load, 81, 9, -18, [26,-48,-36,53,17,-5], [-49,-33,-42,56,-34,-20], [22,-2,55], [-57,51,5], [57,-4,-12]),
    pose(release, 75, 14, -25, [29,-42,-40,52,18,-7], [-63,-9,-23,44,-50,-32], [25,-28,46], [-38,82,27], [64,-9,-19]),
    pose(0.535, 57, 25, -32, [27,-38,-32,45,15,-5], [-72,11,15,25,-61,-39], [35,-14,36], [-35,79,42], [46,-15,-21]),
    pose(0.605, 32, 21, -22, [30,-34,-17,29,14,-4], [-59,1,34,20,-48,-25], [33,-2,35], [-44,68,37], [25,-15,-10]),
    pose(0.705, 24, -2, 4, [42,-30,-3,23,12,5], [-46,-19,19,26,-26,-11], [26,1,40], [-43,36,39], [7,6,8]),
    pose(0.79, 41, -9, 9, [40,-24,-8,42,10,28], [-42,-23,-3,38,-11,-21], [16,-5,40], [-33,10,44], [5,4,6]),
  ], 0.39, 0.73),

  // Two palms above the brow. Rise clear of the tusks, gather the
  // arms across her chest for the half-turn and open into the landing.
  head: move(-Math.PI, { wrist: (_, s) => [-s * 16,-14,88], slope: 0.14 },
    pushOff([0,-4,155], [0,-10,149], [0,8,138], 71), [
    pose(0.225, 34, -7, -3, [18,-48,-30,43,10,0], [-16,-68,-36,52,-10,0], [29,38,64], [-35,26,54], [17,5,-1]),
    pose(grip, 74, 0, 0, [22,-43,-44,52,12,-3], [-21,-54,-42,56,-12,3], [16,-10,67], [-16,-10,67], 56),
    pose(load, 82, 3, -3, [22,-35,-52,58,14,-4], [-23,-45,-49,54,-14,4], [16,-4,61], [-16,-4,61], [60,-4,1]),
    pose(release, 75, 10, -5, [25,-32,-47,48,17,-4], [-25,-42,-59,65,-14,4], [16,-22,50], [-16,-22,50], [63,-9,4]),
    pose(0.525, 48, 28, -13, [24,-29,-18,36,11,-3], [-19,-45,-51,56,-16,0], [43,5,42], [-29,19,49], [35,-16,7]),
    pose(0.605, 17, 26, -16, [16,-23,11,20,6,0], [-15,-37,-20,38,-6,0], [14,43,36], [-9,30,35], [7,-15,5]),
    pose(0.69, 14, 4, -4, [25,-28,7,18,10,3], [-30,-34,-7,32,-12,-5], [38,52,35], [-33,22,39], [2,4,-5]),
    pose(0.76, 32, -13, 8, [40,-33,-2,28,13,12], [-41,-30,-10,37,-13,-14], [38,32,45], [-19,3,43], [7,8,-3]),
    pose(0.812, 48, -8, 6, [41,-23,-6,42,9,29], [-41,-22,-8,44,-10,-30], [23,2,41], [-13,-6,37], [8,6,2]),
  ], 0.413, 0.805),

  // Spring forward off the tail kick. Reach over the rump, draw
  // both heels up under her and send the hands out ahead of the knees.
  tail: move(0, { wrist: (_, s) => [s * 16,-74,-143], slope: 0.65, curl: 0.6 },
    pushOff([0,-68,-208], [0,-75,-201], [0,-50,-190], 74), [
    pose(0.22, 47, -3, -6, [16,-49,-25,37,5,0], [-14,-70,-32,46,-6,0], [22,27,66], [-32,17,56], [25,6,-2]),
    pose(grip, 74, 2, -3, [18,-52,-28,34,12,-3], [-17,-60,-48,54,-9,0], [16,-6,65], [-16,-6,65], 56),
    pose(load, 82, 5, -6, [20,-43,-32,42,16,-5], [-19,-50,-54,61,-11,0], [16,2,58], [-16,2,58], [61,-3,1]),
    pose(release, 74, 1, -4, [19,-42,-49,51,12,-3], [-16,-39,-65,61,-11,0], [16,-24,47], [-16,-24,47], [65,-5,2]),
    pose(0.525, 58, -8, 4, [17,-34,-60,66,9,0], [-18,-28,-65,60,-10,0], [31,5,28], [-33,-5,39], [38,4,-3]),
    pose(0.596, 54, -10, 6, [23,-23,-19,41,12,-4], [-20,-22,-40,50,-12,3], [26,26,53], [-34,10,28], [32,8,-6]),
    pose(apex, 52, -5, 4, [26,-19,0,27,11,-4], [-24,-20,-15,39,-10,4], [20,32,66], [-35,17,43], [27,6,-3]),
    pose(0.727, 31, 8, -3, [40,-30,-6,32,13,8], [-35,-26,-11,34,-12,-7], [25,9,45], [-37,28,48], [7,-5,3]),
    pose(0.8, 43, 3, 1, [41,-23,-8,44,9,30], [-41,-24,-9,42,-9,-25], [13,-3,40], [-20,3,43], 6),
  ]),

  // Catch the lowered web from underneath, swing out with its upstroke
  // and kick one knee high as the leading arm reaches over the shoulder.
  flipper: move(-Math.PI / 2, { wrist: paddle, slope: t => -paddleAngle(t), curl: 1 },
    pushOff([212,-195,29], [214,-196,29], [220,-115,29], 72), [
    pose(0.223, -16, 9, -7, [18,-44,12,23,8,0], [-13,-72,-19,43,-8,0], [30,61,36], [-42,44,31], [5,-7,1]),
    pose(grip, 24, 0, 0, [17,-50,-7,38,7,0], [-15,-65,-33,49,-7,0], [17,39,58], [-17,39,58]),
    pose(load, 34, -4, 3, [21,-49,-4,36,10,-3], [-17,-60,-39,53,-7,0], [17,35,59], [-17,35,59], [17,5,-4]),
    pose(release, 71, 3, -4, [27,-40,-12,29,17,-5], [-22,-47,-56,55,-14,0], [17,-3,44], [-17,-3,44], [54,4,-6]),
    pose(0.545, 34, 17, -12, [25,-34,16,19,12,-4], [-19,-56,-50,58,-10,0], [35,45,56], [-35,8,14], [16,-9,-6]),
    pose(0.628, 4, 17, -17, [21,-31,24,11,12,0], [-21,-65,-24,48,-8,0], [26,81,33], [-33,13,0], [-6,-12,4]),
    pose(0.698, 18, 3, -7, [32,-29,11,17,14,4], [-35,-51,-16,38,-15,-4], [37,64,47], [-34,8,30], [5,4,6]),
    pose(0.785, 37, -9, 7, [42,-25,-3,37,11,19], [-42,-25,-12,43,-11,-22], [35,17,43], [-17,-3,41], [7,6,-2]),
  ], 0.51, 0.79),
};

// The hips arrive first. Hands support the chest as the walrus gives
// under her weight, then the shoulders and head recover in succession.
function landing(duration: number, seat: number, poses: SupportKey[]) {
  const hand = (t: number, side: 'L' | 'R') => {
    const sign: 1 | -1 = side === 'L' ? 1 : -1;
    const along: Vec3 = [sign * 0.14, 0, 1], normal: Vec3 = [0,-1,0];
    return { sign, along, normal, free: 1 - ramp(t, seat - 0.25, seat), grip: 0 };
  };
  return { duration, seat, poses: followThrough(poses, duration, seat), hand };
}

export const BOARDING = {
  ...vaults,
  // Drop feet first. Part the knees underneath the chest and sink
  // between them, keeping both arms wide until the heels clear.
  drop: landing(0.72, 0.48, [
    pose(0, 13, -8, -5, [20,-59,13,29,10,0], [-17,-74,-18,43,-9,0], [33,28,38], [-40,61,6], [7,5,3]),
    pose(0.135, 13, -15, -11, [33,-37,12,21,15,1], [-32,-53,-20,42,-16,-2], [35,43,38], [-37,74,11], [3,10,6]),
    pose(0.265, 26, -11, -9, [42,-31,0,25,16,9], [-41,-35,-17,37,-13,-9], [32,14,43], [-47,48,26], [6,7,4]),
    pose(0.395, 39, -7, -5, [41,-24,-7,40,9,28], [-41,-26,-11,42,-9,-27], [19,-2,40], [-44,19,37], [8,4,2]),
    pose(0.48, 53, -5, -3, footL, footR, palmL, [-27,4,42], 12),
    absorb(0.56, 69, 3, 20), absorb(0.665, 77, 5, 32), absorb(0.83, 58, 0, 14), seated(1, 43),
  ]),
  // Flare from prone. Let the boots trail, lead with the near knee and
  // catch the forward rotation on one palm before the other comes down.
  glide: landing(0.84, 0.54, [
    pose(0, -5, 3, -3, [23,-68,-28,39,10,0], [-16,-73,-22,34,-7,0], [42,39,34], [-55,18,11], -5),
    pose(0.12, 27, -8, -6, [27,-51,-45,52,11,0], [-23,-65,-36,56,-13,0], [33,32,52], [-53,50,12], [20,5,0]),
    pose(0.247, 57, -19, -15, [39,-39,-19,36,15,3], [-30,-47,-47,54,-11,-4], [29,9,54], [-55,49,9], [31,10,2]),
    pose(0.37, 46, -15, -11, [43,-28,-6,33,16,15], [-42,-37,-25,47,-12,-14], [20,-2,47], [-48,27,30], [14,9,4]),
    pose(0.47, 51, -7, -5, [40,-22,-8,46,9,31], [-41,-26,-13,44,-9,-25], [13,-8,37], [-34,8,42], [8,5,2]),
    absorb(0.54, 61, -7, 14), absorb(0.685, 81, 6, 32), absorb(0.86, 53, 0, 12), seated(1, 43),
  ]),
};

export type Boarding = keyof typeof vaults | 'back';

// Project the incoming velocity onto the approach to the seat. A fast
// pass can carry speed into the swim but can't overshoot the seat.
export function landingPath(from: Vec3, velocity: Vec3, flying: boolean, impact = 0) {
  const name = flying ? 'glide' : 'drop';
  const { seat, duration } = BOARDING[name];
  const [x, y, z] = from, distance = Math.hypot(x, z);
  const approach = distance ? -(x * velocity[0] + z * velocity[2]) / distance : 0;
  const fall = Math.max(0, -velocity[1]);
  const freeFall = (Math.sqrt(fall ** 2 + 2 * GRAVITY * Math.abs(y) / 100) - fall) / GRAVITY;
  const time = Math.min(seat * duration, Math.max(flying ? 0.36 : 0.29, freeFall, distance / 630));
  const speed = distance ? Math.max(0, Math.min(2, 100 * approach * time / distance)) : 0;
  const sink = Math.min(1.35 * Math.max(0, y), 100 * fall * time);
  // Continue falling until the legs begin taking the load. Leave enough
  // room for the knees to brake even on a fast or very low approach.
  const gravity = 100 * GRAVITY * time ** 2;
  const brace = y > 0 ? Math.min(0.5, (y - 0.45 * sink) / (y + gravity)) : 0;
  const height = y - brace * (sink + 0.5 * gravity * brace);
  const down = sink + gravity * brace;
  const seatSpeed = 1.7 + 1.3 * impact;
  const residual = Math.min(Math.max(0, y), 100 * seatSpeed * time);
  const path = (t: number): Vec3 => {
    if (t >= seat) return [0,0,0];
    const u = t / seat;
    const w = hermite(1, 0, -speed, 0, u, 1);
    const up = u < brace ? y - u * (sink + 0.5 * gravity * u)
      : hermite(height, 0, -down, -residual, (u - brace) / (1 - brace), 1 - brace);
    return [x * w, up, z * w];
  };
  return { name, start: 0, duration: time / seat, seat, seatSpeed, path, turn: () => 0, contact: origin };
}

// Fit a clip to the actual approach in the walrus's frame (cm). Rotate
// around the rounded ends, slide along the ribs or move with the web.
// The same transform carries the hips and wrists through the push.
export function boardingPath(kind: keyof typeof vaults, from: Vec3, grounded: boolean, velocity: Vec3 = origin) {
  const [x, y, z] = from, clip = BOARDING[kind];
  let yaw = 0, pivot = 0, dy = 0, dz = 0, reach = 0;
  switch (kind) {
    case 'head':
      pivot = 68;
      yaw = 0.76 * Math.atan2(x, z);
      break;
    case 'tail':
      pivot = -88;
      yaw = -0.37 * Math.atan2(x, -z);
      dy = -6 * yaw;
      break;
    case 'flank': {
      // The crown narrows toward the head and drops away at the rump.
      const angle = Math.atan2(z, x);
      dz = angle * (angle < 0 ? 113 : 72);
      dy = 6 * smooth(dz / 38) + 3.5 * smooth(-dz / 38) - 16 * smooth((-dz - 54) / 48);
      break;
    }
    case 'flipper':
      dz = 13 * Math.tanh((z - 29) / 90);
      reach = 10 * Math.tanh((x - 65 - (y + 250)) / 90);
      break;
  }
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const offset = (t: number): Vec3 => {
    const a = reach ? paddleAngle(t) : 0;
    return [reach * Math.cos(a) - s * pivot, dy + reach * Math.sin(a), dz + (1 - c) * pivot];
  };
  // Carry the fitted offset and its velocity at release into the same
  // parabola. The paddle can stroke back without dragging her along.
  const bias = offset(release), prior = offset(release - 0.0001);
  const drift = bias.map((v, i) => (v - prior[i]) * flight / 0.0001);
  const place = ([px, py, pz]: number[], t: number): Vec3 => {
    const w = flightRemaining(t);
    const [dx, dy, dz] = t <= release ? offset(t) : bias.map((v, i) => w * (v + (1 - w) * (v + drift[i])));
    return [px * c + pz * s + dx, py + dy, pz * c - px * s + dz];
  };
  const target = place(clip.path(grip), grip);
  const [vx, vy, vz] = clip.incoming;
  const arrival = [vx * c + vz * s, vy, vz * c - vx * s];
  const start = grounded ? 0 : takeoff;
  const crouch = grounded ? 22 : 0;
  const launch = [x, y - crouch, z];
  const incoming = velocity.map(v => grounded ? 0 : 100 * BOARD.duration * Math.max(-9, Math.min(9, v)));
  if (grounded) incoming[1] = Math.min(390, Math.max(0, target[1] - launch[1]) * 3);
  const path = (t: number): Vec3 => {
    if (t >= grip) return place(clip.path(t), t);
    if (t <= takeoff) return [x, y - crouch * ramp(t, 0, takeoff), z];
    const dt = grip - takeoff, u = (t - takeoff) / dt;
    const p = launch.map((v, i) => hermite(v, target[i], incoming[i], arrival[i], u, dt)) as Vec3;
    // Drive the knee up early over the tusks. Underneath, clear the
    // belly sideways before swinging up to meet the paddle.
    const lift = kind === 'head' ? 0.26 : kind === 'flipper' ? -0.12 : 0.07;
    p[1] += Math.max(0, target[1] - launch[1]) * lift * 16 * u ** 2 * (1 - u) ** 2;
    return p;
  };
  const turn = (t: number) => clip.turn(t) + yaw * (1 - ramp(t, release, 0.78));
  return { name: kind, start, duration: BOARD.duration, seat, seatSpeed: vaultSeatSpeed, path, turn, contact: place(clip.contact, grip) };
}

// The impulse belongs to the simulation. Key only the push, flight and
// release here so she can open her wings during any of these jumps.
export const DISMOUNT = {
  // Keep the trailing hand low as the first arm scoops forward. Reverse
  // the swing to counter the leading knee on the way down.
  hop: [
    seated(0, 37),
    key(0.09, origin, 52, 4, -3, footL, footR, palmL, palmR),
    key(0.19, origin, 64, 12, -7, [43,-30,3,5,14,-6], [-43,-28,0,8,-12,5], [28,-10,37], [-21,-15,34], 33),
    key(0.32, origin, 57, 15, -9, [40,-24,7,13,17,-5], [-42,-20,-13,18,-15,6], [36,14,48], [-33,-9,23], 29),
    key(0.47, origin, 38, 6, -7, [33,-24,11,13,12,-3], [-32,-22,-9,16,-9,3], [32,35,46], [-37,0,5]),
    key(0.6, origin, 22, -4, -2, [23,-32,18,9,8,0], [-24,-28,-11,18,-8,1], [27,33,40], [-39,7,24]),
    key(0.77, origin, 12, -7, 4, [15,-57,22,8,7,0], [-16,-50,-26,31,-6,1], [33,11,19], [-31,32,46]),
    key(1, origin, 15, 0, 0, [12,-79,11,4,4,0], [-13,-71,-17,19,-5,1], [31,0,10], [-24,12,41]),
  ],
  // At speed she pushes through both hands and reaches out into a dive.
  leap: [
    seated(0, 37),
    key(0.12, origin, 56, 0, 0, footL, footR, palmL, palmR),
    key(0.21, origin, 69, 0, 0, [43,-38,-4,4,12,-5], [-43,-38,-4,4,-12,5], [17,-13,33], [-16,-15,29]),
    key(0.34, origin, 63, -7, 4, [31,-48,-28,36,9,-2], [-28,-38,-25,32,-9,2], [24,9,67], [-27,-6,41]),
    key(0.54, origin, 55, -11, 8, [14,-49,-60,53,5,0], [-15,-34,-47,43,-7,2], [21,47,74], [-33,14,53]),
    key(0.75, origin, 33, -4, 3, [13,-63,-43,40,4,0], [-13,-45,-26,32,-4,0], [33,51,56], [-39,26,31]),
    key(1, origin, 16, 0, 0, [16,-75,-29,27,6,0], [-16,-75,-29,27,-6,0], [32,24,46], [-34,12,14]),
  ],
  // Forward diagonal. Reach past the ear and drive the same knee through
  // while the other hand finishes the push. Positive X leads on the left.
  reach: [
    seated(0, 37),
    key(0.12, origin, 53, 9, -6, footL, footR, [26,6,52], palmR),
    key(0.22, origin, 60, 20, -12, [44,-36,9,3,14,-5], [-45,-32,-6,8,-11,4], [43,35,56], [-26,-12,36]),
    key(0.37, origin, 43, 3, -14, [32,-40,22,10,15,-4], [-29,-48,-30,43,-9,2], [40,65,49], [-31,5,6]),
    key(0.58, origin, 29, -9, -7, [17,-37,13,19,8,-2], [-15,-57,-54,51,-5,0], [24,66,55], [-32,14,0]),
    key(0.78, origin, 21, -12, 3, [15,-50,22,15,6,0], [-16,-63,-40,41,-5,0], [33,35,44], [-39,12,13]),
    key(1, origin, 12, 0, 0, [12,-74,16,8,4,0], [-13,-73,-26,29,-4,0], [30,7,24], [-35,21,36]),
  ],
  // Drive the outer hand up and forward as the leading knee clears the flank.
  side: [
    seated(0, 37),
    key(0.12, origin, 48, 13, -11, footL, footR, [32,11,45], palmR),
    key(0.22, origin, 44, 29, -21, [45,-36,11,1,16,-4], [-45,-31,6,2,-14,4], [55,51,29], [-30,-12,40]),
    key(0.35, origin, 24, 14, -24, [41,-40,28,9,19,-3], [-37,-36,10,9,-12,5], [54,68,30], [-36,1,19]),
    key(0.53, origin, 10, 0, -11, [25,-37,24,12,14,-2], [-20,-52,-18,35,-8,2], [38,66,36], [-32,12,2]),
    key(0.74, origin, 9, -10, 6, [18,-50,22,7,10,-2], [-18,-63,-36,31,-8,2], [38,35,43], [-35,17,21]),
    key(1, origin, 9, 6, 0, [20,-76,27,-3,6,0], [-18,-68,-29,32,-7,4], [31,10,18], [-31,22,35]),
  ],
  // Rear diagonal. Look over the shoulder, lead with the hip and sweep
  // the free arm behind her as the trailing leg folds under the pelvis.
  twist: [
    seated(0, 37),
    key(0.12, origin, 39, 18, -7, footL, footR, [36,17,26], palmR),
    key(0.21, origin, 28, 37, -14, [43,-38,4,4,15,-5], [-45,-31,9,4,-13,4], [49,39,-22], [-24,-8,48]),
    key(0.36, origin, -6, 31, -13, [36,-49,19,8,13,-4], [-31,-37,21,10,-12,5], [41,61,-25], [-18,31,51]),
    key(0.55, origin, 12, 2, -9, [19,-51,-22,39,8,0], [-20,-36,15,20,-11,3], [37,30,-5], [-17,55,47]),
    key(0.75, origin, 24, 7, 5, [17,-61,-42,47,5,0], [-18,-46,13,12,-8,2], [30,13,12], [-31,45,41]),
    key(1, origin, 14, -5, 0, [13,-72,-24,27,5,0], [-15,-70,22,8,-6,0], [31,8,26], [-33,27,37]),
  ],
  // Look over one shoulder and draw the elbows in through the half-turn.
  back: [
    seated(0, 37),
    key(0.14, origin, 44, 17, -4, footL, footR, [28,4,40], palmR),
    key(0.28, origin, 4, 39, -11, [40,-39,8,4,12,-4], [-42,-34,9,3,-12,4], [47,54,-9], [-15,21,53]),
    key(0.43, origin, -9, 21, -7, [21,-52,22,16,7,0], [-22,-45,29,13,-7,0], [30,61,22], [-23,28,41]),
    key(0.56, origin, 6, 1, 0, [17,-49,7,24,6,0], [-18,-40,24,14,-6,0], [16,48,37], [-31,14,28]),
    key(0.71, origin, 15, -5, 3, [16,-61,-17,26,4,0], [-17,-45,19,12,-4,0], [23,31,46], [-40,6,7]),
    key(1, origin, 16, 0, 0, [15,-75,1,7,4,0], [-15,-71,14,7,-4,0], [30,21,39], [-32,9,15]),
  ],
};
export const JUMP_OFF_TIME = 0.72;
export type Dismount = keyof typeof DISMOUNT;
