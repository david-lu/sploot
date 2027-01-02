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
  // Sample the fall speed as the knees start braking. The longer drop
  // from the flipper carries more weight into the seat than a side vault.
  const fall = (launch[1] + lift * (1 - 2 * cushion / flight)) / (100 * BOARD.duration * flight);
  const seatSpeed = 0.39 * fall;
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
    const sink = 100 * seatSpeed * BOARD.duration * (seat - t) * Math.max(0, 1 - (seat - t) / (2 * cushion)) ** 2;
    return [launch[0] * w, (launch[1] + lift * (1 - w)) * w + sink, launch[2] * w];
  };
  return { path, incoming, seatSpeed };
}

// Key the pelvis and gaze independently so the eyes can find the seat
// while the hips are still unwinding from the push.
function pose(t: number, pitch: number, twist: number, lean: number,
  left: Foot, right: Foot, palmL: Vec3, palmR: Vec3, pelvis?: Vec3, gaze?: Vec3) {
  const frame = key(t, origin, pitch, twist, lean, left, right, palmL, palmR);
  if (pelvis) frame[2] = pelvis;
  if (gaze) frame[4] = gaze;
  return frame;
}

// The near knee closes on the ribs first. The other heel is still
// swinging out as she takes the seat, curls back and finally draws in.
// Keep the planted palm still through the roll.
const outside: Foot = [-46,-22,1,29,-10,-17];
const trailing: Foot = [-42,-25,-11,51,-10,-29];
function settle(t: number, hips: Vec3, chest: Vec3, gaze: Vec3, boot = footR, hand = palmR) {
  return pose(t, ...chest, footL, boot, palmL, hand, hips, gaze);
}

// Keep yielding with the swimmer after control returns to the player.
export const RIDE_LOAD = [settle(0, [10,0,0], [58,0,0], [8,0,0]), settle(1, [20,0,0], [78,0,0], [32,0,0])];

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
    // Load the far arm behind the hip. Start reaching with the near
    // hand as the knee rises, ahead of the drive from the other boot.
    pose(0.065, 35, -5, 3, [12,-62,-9,2,6,0], [-12,-62,10,0,-6,0], [30,-4,5], [-38,3,-12], [23,4,-2]),
    pose(0.109, 53, -10, 6, [13,-52,-10,4,7,0], [-12,-52,12,1,-6,0], [32,10,19], [-45,6,-7], [33,6,-4]),
    pose(0.17, 32, -15, -10, [16,-40,12,20,8,1], [-12,-75,-15,34,-6,0], [25,34,51], [-48,4,14], [17,9,4], [-4,-11,0]),
    ...stroke,
    // Catch on the near palm, bring the other down as the hips roll
    // through, and let the head finish nodding after the elbows bend.
    settle(seat, [15,7,-7], [55,-12,3], [15,-8,-3], outside),
    settle(0.882, [26,-2,4], [71,-3,-8], [12,4,1], trailing),
    settle(0.923, [23,-6,6], [86,10,-9], [32,14,-5]),
    settle(0.961, [10,-2,2], [72,9,-2], [41,9,-7]),
    settle(1, [5,2,-1], [51,-1,4], [11,-4,0]),
  ];

  const weight = (t: number) => ramp(t, grip - 0.09, grip) * (1 - ramp(t, release, release + 0.07));
  const nearPlant = seat - 0.02;
  // Bake the handholds in Fey's turning frame. Leave an unplanted arm
  // entirely under the control of the authored swing.
  const poses = followThrough(keys, BOARD.duration, seat);
  const turn = spin(poses, heading, turnStart, turnEnd);
  for (const frame of poses) {
    const t = frame[0], held = Math.max(grip, Math.min(t, release)), yaw = turn(held), s = Math.sin(yaw), c = Math.cos(yaw);
    // Sit back over the pushing leg before driving the other knee up.
    // The soles stay where they are. The arms swing back with the hips.
    if (t < 0.2) {
      const coil = ramp(t, 0, 0.094) * (1 - ramp(t, 0.094, 0.2));
      frame[1] = [-6.5 * coil, 0, -8.5 * coil];
      for (const hand of [frame[7], frame[8]]) {
        hand[0] += frame[1][0];
        hand[2] += frame[1][2];
      }
    }
    // Roll off the ball of the trailing foot and uncurl as it leaves.
    frame[5][6] = -frame[5][3] * (1 - ramp(t, 0.11, 0.19));
    frame[6][6] = -frame[6][3] * (1 - ramp(t, 0.15, 0.235));
    // Look up for the handhold, then spot the seat ahead of the turn.
    const lookUp = ramp(t, 0, 0.11) * (1 - ramp(t, 0.17, grip));
    frame[4][0] -= 17 * lookUp;
    frame[4][1] += (turn(Math.min(1, t + 0.056)) - turn(t)) * 180 / Math.PI;
    const [x, y, z] = push.path(held);
    // Line up the palm first, then take up the last centimetres of hip
    // travel. Compensating too early straightens the elbow in midair.
    if (t < seat && t > nearPlant - 0.055) {
      const hips = push.path(t), plant = ramp(t, nearPlant - 0.055, nearPlant);
      for (let i = 0; i < 3; i++) frame[7][i] += plant * (palmL[i] - frame[7][i] - plant * hips[i]);
    }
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
    const land = side === 'L' ? nearPlant : seat;
    const free = (1 - plant) * (1 - ramp(t, land - 0.06, land));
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
    pose(0.231, 36, -21, -14, [19,-38,-9,30,11,2], [-14,-64,-43,58,-8,0], [18,39,63], [-56,10,-4], [17,13,0], [6,-14,6]),
    pose(grip, 70, 3, -14, [23,-43,-39,46,13,-2], [-30,-48,-55,65,-23,-8], [19,-8,65], [-61,18,-4], [50,9,-10], [24,-2,-2]),
    pose(load, 85, 10, -22, [24,-40,-47,56,16,-5], [-52,-24,-43,61,-36,-23], [22,-2,55], [-56,48,2], [62,-2,-19], [31,14,-8]),
    pose(release, 71, 17, -33, [22,-39,-55,67,13,-5], [-68,0,-25,48,-57,-33], [25,-28,46], [-35,92,21], [60,-13,-27], [12,21,-15]),
    pose(0.514, 52, 28, -39, [25,-34,-56,65,14,-2], [-73,18,2,31,-62,-41], [40,-11,28], [-23,82,48], [37,-18,-31], [0,26,-21]),
    pose(0.589, 25, 23, -27, [28,-29,-43,55,17,0], [-59,13,37,15,-46,-25], [48,9,13], [-27,60,57], [12,-17,-13], [1,12,-11]),
    pose(0.654, 8, 4, -6, [34,-26,-33,45,22,5], [-41,-3,42,3,-29,-13], [34,22,37], [-48,47,38], [-5,-5,7], [20,-16,1]),
    pose(0.72, 24, -15, 12, [43,-25,-21,35,19,14], [-41,-13,29,8,-20,-12], [23,14,49], [-54,29,19], [6,12,8], [33,-24,4]),
    pose(0.78, 45, -18, 8, [42,-23,-11,44,12,29], [-49,-17,15,17,-19,-17], [16,-2,40], [-39,13,35], [12,11,-3], [26,-16,1]),
  ], 0.39, 0.73),

  // Two palms above the brow. Rise clear of the tusks, gather the
  // arms across her chest for the half-turn and open into the landing.
  head: move(-Math.PI, { wrist: (_, s) => [-s * 16,-14,88], slope: 0.14 },
    pushOff([0,-4,155], [0,-10,149], [0,8,138], 71), [
    pose(0.227, 31, -11, -6, [19,-39,-25,34,13,0], [-17,-63,-46,58,-12,0], [23,47,55], [-38,24,56], [14,8,3], [4,-11,1]),
    pose(grip, 74, -2, -2, [22,-38,-47,54,13,-3], [-21,-49,-54,61,-12,3], [16,-10,67], [-16,-10,67], [54,4,1], [14,4,-3]),
    pose(load, 84, 5, -6, [24,-29,-53,64,14,-4], [-25,-41,-59,66,-14,4], [16,-4,61], [-16,-4,61], [61,-6,3], [27,16,-4]),
    pose(release, 74, 13, -10, [26,-26,-40,51,17,-5], [-28,-36,-66,71,-14,5], [16,-22,50], [-16,-22,50], [61,-11,6], [10,21,-6]),
    pose(0.518, 43, 32, -18, [25,-23,-13,32,12,-4], [-18,-41,-59,60,-17,0], [47,3,35], [-31,23,51], [29,-20,11], [-4,23,-8]),
    pose(0.593, 14, 26, -20, [15,-22,11,20,7,-2], [-15,-38,-30,47,-7,0], [26,38,32], [-9,48,33], [1,-18,8], [8,16,4]),
    pose(0.666, 4, 5, -8, [20,-24,13,18,9,3], [-24,-39,-17,43,-11,-3], [17,58,28], [-25,26,40], [-6,-4,-3], [21,-9,7]),
    pose(0.733, 29, -15, 9, [36,-28,2,25,12,9], [-44,-27,8,24,-19,-12], [34,21,42], [-43,20,38], [6,8,5], [29,-23,3]),
    pose(0.786, 47, -15, 7, [42,-24,-6,41,10,28], [-51,-20,10,18,-21,-18], [20,0,40], [-33,11,40], [13,11,-2], [23,-17,1]),
  ], 0.413, 0.805),

  // Spring forward off the tail kick. Reach over the rump, draw
  // both heels up under her and send the hands out ahead of the knees.
  tail: move(0, { wrist: (_, s) => [s * 16,-74,-143], slope: 0.65, curl: 0.6 },
    pushOff([0,-68,-208], [0,-75,-201], [0,-50,-190], 74), [
    pose(0.222, 43, -9, -8, [18,-42,-21,34,8,1], [-14,-66,-40,54,-10,0], [21,37,64], [-33,17,55], [21,9,-3], [7,-8,2]),
    pose(grip, 74, 2, -4, [20,-44,-24,38,14,-3], [-17,-55,-53,61,-11,0], [16,-6,65], [-16,-6,65], [54,5,-3], [19,7,0]),
    pose(load, 84, 6, -8, [22,-37,-34,51,17,-5], [-20,-45,-60,66,-13,0], [16,2,58], [-16,2,58], [64,-3,2], [31,12,-6]),
    pose(release, 72, -1, -3, [21,-32,-47,56,14,-3], [-18,-32,-70,68,-14,0], [16,-24,47], [-16,-24,47], [63,-9,5], [13,-9,2]),
    pose(0.521, 57, -15, 12, [20,-30,-43,57,13,-3], [-22,-24,-68,69,-16,-1], [32,14,41], [-46,-10,25], [40,6,0], [-1,-18,6]),
    pose(0.596, 43, -20, 14, [24,-28,-18,34,14,-1], [-24,-24,-46,51,-17,-3], [27,42,56], [-49,10,26], [24,16,-9], [8,-16,8]),
    pose(apex, 31, -10, 5, [31,-27,-4,24,13,4], [-31,-22,-27,41,-16,-6], [17,52,61], [-46,30,32], [11,9,-6], [22,0,3]),
    pose(0.718, 25, 8, -8, [42,-24,3,32,14,16], [-41,-23,3,26,-20,-11], [19,19,48], [-39,37,36], [3,-4,4], [29,10,-6]),
    pose(0.782, 50, -6, 3, [41,-23,-7,44,9,31], [-49,-21,8,18,-23,-17], [17,-2,42], [-32,11,38], [16,7,-2], [24,-7,0]),
  ]),

  // Catch the lowered web from underneath, swing out with its upstroke
  // and kick one knee high as the leading arm reaches over the shoulder.
  flipper: move(-Math.PI / 2, { wrist: paddle, slope: t => -paddleAngle(t), curl: 1 },
    pushOff([212,-195,29], [214,-196,29], [220,-115,29], 72), [
    pose(0.226, -18, 14, -11, [22,-40,16,16,11,2], [-14,-72,-28,50,-8,0], [26,72,33], [-42,38,36], [5,-8,4], [-25,6,3]),
    pose(grip, 24, 0, 0, [20,-45,-2,32,11,0], [-17,-62,-41,54,-8,0], [17,39,58], [-17,39,58], [8,4,-3], [-17,-4,2]),
    pose(load, 35, -5, 4, [23,-44,-1,30,12,-3], [-17,-55,-51,59,-9,0], [17,35,59], [-17,35,59], [21,7,-5], [1,7,-3]),
    pose(release, 73, 4, -5, [39,-32,-25,26,27,-6], [-23,-39,-64,68,-15,0], [17,-3,44], [-17,-3,44], [55,2,-7], [8,18,-3]),
    pose(0.532, 42, 21, -15, [26,-26,15,15,13,-4], [-17,-54,-60,62,-13,0], [39,48,45], [-41,7,25], [18,-12,-8], [-10,21,-7]),
    pose(0.612, 0, 19, -24, [21,-27,28,5,13,1], [-26,-65,-37,58,-12,0], [24,87,27], [-51,15,2], [-13,-16,-9], [-8,16,-12]),
    pose(0.677, 4, 8, -14, [32,-28,16,12,16,5], [-39,-52,-12,39,-20,-6], [38,70,44], [-46,21,15], [-4,1,8], [19,-4,-5]),
    pose(0.747, 34, -15, 9, [43,-24,-1,32,13,23], [-48,-29,6,20,-23,-13], [26,14,43], [-37,18,36], [8,12,4], [33,-21,4]),
    pose(0.785, 51, -14, 4, [41,-23,-7,43,9,28], [-51,-21,9,19,-24,-17], [18,0,39], [-30,10,39], [15,10,-3], [23,-15,2]),
  ], 0.51, 0.79),
};

// Both approach angles use the same supports and clock from the seat
// onward. The airborne silhouette can change without moving the grips.
const dropSeat = [
  settle(0.48, [12,6,-7], [51,-11,6], [12,-2,0], outside, [-30,8,39]),
  settle(0.557, [22,-2,1], [67,-4,-5], [9,6,-3], trailing),
  settle(0.635, [21,-9,6], [81,9,-11], [30,16,-6]),
  settle(0.713, [10,-4,3], [74,12,-5], [43,9,-8]),
  settle(0.829, [1,4,-2], [44,-3,5], [12,-7,-3]),
  settle(0.916, [3,2,-1], [37,-6,4], [-5,-8,2]), seated(1, 45),
];
const glideSeat = [
  settle(0.54, [15,9,-7], [56,-15,7], [11,-2,0], outside, [-28,6,41]),
  settle(0.607, [25,-3,2], [74,-2,-6], [15,9,-1], trailing),
  settle(0.66, [22,-11,6], [85,11,-13], [33,21,-6]),
  settle(0.732, [8,-5,4], [72,14,-6], [45,11,-9]),
  settle(0.84, [0,3,-3], [42,-6,7], [9,-7,-2]),
  settle(0.922, [4,3,-2], [37,-8,5], [-6,-8,3]), seated(1, 45),
];
function landing(kind: 'glide' | 'drop', approach: SupportKey[]) {
  const finish = kind === 'glide' ? glideSeat : dropSeat;
  const duration = kind === 'glide' ? 0.84 : 0.72, seat = finish[0][0];
  const hand = (t: number, side: 'L' | 'R') => {
    const sign: 1 | -1 = side === 'L' ? 1 : -1;
    const along: Vec3 = [sign * 0.14, 0, 1], normal: Vec3 = [0,-1,0];
    const plant = side === 'L' ? seat : seat + 0.08;
    return { sign, along, normal, free: 1 - ramp(t, plant - 0.25, plant), grip: 0 };
  };
  return { duration, seat, poses: followThrough([...approach, ...finish], duration, seat), hand };
}

export const BOARDING = {
  ...vaults,
  // Drop feet first. Part the knees underneath the chest and sink
  // between them, keeping both arms wide until the heels clear.
  drop: landing('drop', [
    pose(0, 12, -14, -8, [19,-56,17,25,9,0], [-16,-73,-27,52,-8,0], [26,35,42], [-47,49,1], [5,7,5], [26,-8,-2]),
    pose(0.138, 4, -19, -15, [30,-32,18,16,12,2], [-28,-57,-32,50,-10,-3], [37,28,49], [-32,81,18], [-7,14,8], [31,-18,-3]),
    pose(0.249, 15, -22, -12, [37,-27,7,21,14,7], [-36,-42,-24,42,-9,-7], [28,10,54], [-45,69,34], [4,12,3], [35,-19,1]),
    pose(0.359, 33, -16, 0, [41,-26,-4,37,11,24], [-42,-29,-6,30,-10,-13], [17,-5,45], [-55,37,22], [13,4,-4], [25,-10,5]),
    pose(0.435, 41, -12, 8, [40,-22,-8,46,9,32], [-45,-24,0,24,-10,-16], [12,-8,37], [-42,19,35], [10,7,-8], [18,-6,1]),
  ]),
  // Fold the leading leg up to the chest while the other heel swings
  // back and out to clear the ribs. The low palm takes the first load
  // as the other arm is still out for balance.
  dropAbove: landing('drop', [
    pose(0, 23, 8, -5, [16,-47,19,23,8,1], [-14,-76,-14,37,-5,0], [41,60,16], [-44,72,-5], [9,-5,4], [51,-3,-4]),
    pose(0.135, 34, 12, -12, [24,-31,25,21,8,2], [-21,-57,-30,50,-6,-1], [26,73,39], [-40,85,3], [16,-12,8], [58,4,-8]),
    pose(0.234, 24, 3, -4, [32,-26,17,24,8,9], [-36,-35,-32,51,-8,-5], [38,41,40], [-44,72,17], [7,-4,-2], [53,-7,-4]),
    pose(0.342, 17, -12, 6, [38,-22,2,32,10,22], [-45,-21,-17,40,-2,-12], [30,6,45], [-49,47,21], [-5,8,-7], [35,-15,1]),
    pose(0.431, 38, -16, 11, [40,-21,-6,44,9,32], [-48,-20,-1,26,-7,-15], [13,-10,37], [-41,21,34], [5,10,-9], [23,-8,4]),
  ]),
  // Flare from prone. Let the boots trail, lead with the near knee and
  // catch the forward rotation on one palm before the other comes down.
  glide: landing('glide', [
    pose(0, -7, 5, -6, [21,-66,-36,46,8,0], [-18,-74,-21,34,-9,0], [45,43,22], [-55,9,14], [-9,-3,7], [-12,9,-2]),
    pose(0.115, 23, -11, -14, [28,-47,-48,57,13,2], [-21,-62,-46,62,-13,0], [27,39,56], [-55,49,1], [28,6,2], [5,-7,-3]),
    pose(0.232, 62, -24, -22, [35,-36,-27,42,17,4], [-29,-44,-50,62,-14,-5], [20,2,62], [-43,68,23], [38,13,-4], [22,-28,-13]),
    pose(0.35, 39, -19, -12, [40,-26,-3,29,18,13], [-38,-35,-26,46,-18,-10], [20,6,52], [-43,47,47], [13,15,4], [32,-26,-2]),
    pose(0.435, 34, -6, 7, [42,-24,-4,38,13,24], [-46,-27,-9,32,-18,-15], [17,-2,45], [-51,24,27], [5,1,-5], [25,-5,7]),
    pose(0.493, 42, -11, 11, [40,-21,-8,45,9,32], [-48,-21,0,25,-14,-18], [12,-9,37], [-39,13,38], [9,7,-9], [16,-6,4]),
  ]),
  // In a dive, reach through one wing and trail the other. Pull one
  // knee forward as the opposite boot arcs around the turning hips.
  // Reach the hide a beat before the pelvis finishes descending.
  glideAbove: landing('glide', [
    pose(0, -24, 9, -9, [22,-65,-30,48,10,0], [-17,-68,-41,49,-8,0], [44,23,31], [-57,40,-4], [-13,-8,3], [-36,5,-5]),
    pose(0.125, -13, 16, -15, [27,-49,-38,55,11,2], [-21,-49,-58,64,-12,0], [32,47,47], [-52,56,1], [7,-15,6], [-19,7,-3]),
    pose(0.233, 6, 9, -10, [32,-35,-8,36,9,5], [-31,-32,-55,63,-12,-4], [30,54,48], [-43,76,11], [18,-12,4], [13,-5,2]),
    pose(0.337, 22, -9, 2, [36,-25,9,28,10,12], [-42,-21,-38,53,-7,-9], [34,29,48], [-46,61,19], [8,5,-6], [38,-14,1]),
    pose(0.429, 31, -17, 11, [42,-21,-1,38,12,24], [-46,-19,-14,40,-1,-14], [20,0,45], [-51,36,25], [2,10,-8], [31,-11,4]),
    pose(0.497, 45, -19, 13, [40,-21,-7,45,9,32], [-48,-20,-1,28,-8,-17], [12,-10,36], [-38,16,38], [10,12,-9], [21,-7,5]),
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
  const incoming = velocity.map(v => 100 * BOARD.duration * Math.max(-9, Math.min(9, v)));
  const launch: Vec3 = [...from];
  const dt = grip - takeoff;
  // Carry the end of a stride into the squat. Start extending the
  // pushing leg on the roof so her hips are moving at toe-off.
  const coil = 0.09, push = takeoff - coil;
  const low = [x, y - 28, z], stride = [...incoming];
  if (grounded) {
    stride[1] = 0;
    for (const i of [0, 2]) {
      low[i] += 0.5 * coil * stride[i];
      incoming[i] = (target[i] - low[i]) / (dt + push / 2);
      launch[i] = low[i] + 0.5 * push * incoming[i];
    }
    const rise = target[1] - low[1];
    incoming[1] = Math.min(1120, Math.max(280, 1.35 * rise / dt - 0.5 * arrival[1]));
    launch[1] = low[1] + incoming[1] * push / 4;
  }
  const path = (t: number): Vec3 => {
    if (t >= grip) return place(clip.path(t), t);
    if (grounded && t < coil) return from.map((v, i) => hermite(v, low[i], stride[i], 0, t / coil, coil)) as Vec3;
    if (grounded && t < takeoff) {
      const u = (t - coil) / push;
      return low.map((v, i) => v + (launch[i] - v) * (i === 1 ? u ** 4 : u * u)) as Vec3;
    }
    if (t <= takeoff) return launch;
    const u = (t - takeoff) / dt;
    const p = launch.map((v, i) => hermite(v, target[i], incoming[i], arrival[i], u, dt)) as Vec3;
    // Drive the knee up early over the tusks. Underneath, clear the
    // belly sideways before swinging up to meet the paddle.
    const lift = kind === 'head' ? (grounded ? 0.06 : 0.26) : kind === 'flipper' ? -0.12 : grounded ? 0 : 0.07;
    p[1] += Math.max(0, target[1] - launch[1]) * lift * 16 * u ** 2 * (1 - u) ** 2;
    return p;
  };
  const turn = (t: number) => clip.turn(t) + yaw * (1 - ramp(t, release, 0.78));
  return { name: kind, start, duration: BOARD.duration, seat, seatSpeed: clip.seatSpeed, path, turn, contact: place(clip.contact, grip) };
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
