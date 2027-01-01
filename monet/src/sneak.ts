import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { supportBaker, type SupportKey } from './support';
import { SNEAK_SPEED, STEALTH_SPRINT_SPEED } from './locomotion';
import { SlidePose, slideClip } from './slide';
import { smooth01 } from './runningJump';
import { blendPoses, sampleClip, type Joint, type Pose } from './rig';
import type { Hands } from './hands';

/** Metres per full cycle. The sprint covers more ground in 0.60 s. */
export const SNEAK_STRIDE = 1.4;
const SPRINT_STRIDE = 1.8;
/** Distance from the toe hinge to the underside of Fey's foot, in metres. */
export const TOE_HEIGHT = 0.064;
// A single step, from the left foot touching down to just before the right one does.
// Catch the weight, push the hips through and fold farther forward over the passing knee.
// The shoulders follow the pelvis a beat late, turning the other way.
const STEP = [
  // hips x, y,   z,    pelvis pitch, yaw,   chest pitch, yaw,   hand lead
  [ -0.6, 66,   -8.5,    47, -13,             68,  8,          5],
  [  0.4, 65,   -8,      46, -12,             67, 10,          6],
  [  1.5, 64.8, -8,      46, -10,             66, 10,          6],
  [  2.5, 65.5, -8.4,    47,  -7,             67,  9,          5],
  [  3.2, 66.7, -9.3,    49,  -3,             69,  7,          4],
  [  3.5, 68,  -10.3,    51,   2,             71,  5,          2],
  [  3.4, 68.8,-11,      52,   6,             73,  2,          0],
  [  3,   68.9,-11.3,    52,   9,             73, -1,         -1.5],
  [  2.4, 68.3,-10.6,    51,  12,             72, -4,         -3],
  [  1.5, 67.2, -9.4,    49,  13,             70, -6,         -4],
];

// Ball of the foot in floor space. During support, subtract exactly the
// distance travelled. After release the heel folds up, the knee leads and
// the foot slips through close to the other ankle before reaching forward.
const ROLL = [3, 0, 0, 0, 2, 6, 13, 22, 31, 40];
const SWING = [
  // travel (fraction of stride), lift (cm), pitch, toe bend, width
  [0,     0,   48, -48,  10],
  [0.005, 0.7, 55, -48,  10],
  [0.052, 4,   58, -32,  10],
  [0.15,  8,   56, -15,   9],
  [0.30,  9,   46,  -6,   8],
  [0.48,  8,   30,   0,   8],
  [0.66,  6,   14,   0,   9],
  [0.82,  4,    2,   0,  10],
  [0.93,  3,   -5,   0,  10],
  [0.99,  1,   -1,   0,  10],
];

// Catch the sprint on the forefoot. Sink into the loaded knee while the
// heel folds up behind her, then pitch the chest over the push-off to
// keep her gaze level. The arm on the opposite side leads just after contact.
const SPRINT_STEP = [
  // hips x, y, z,   pelvis pitch, yaw,   chest pitch, yaw,   hand lead
  [ 0,   70,   -7,     50, -12,              72,  15,         0.96],
  [ 1,   68,   -6,     48, -10,              70,  16,         1],
  [ 2,   66,   -5,     46,  -7,              68,  15,         0.92],
  [ 2.7, 64.5, -4.5,   45,  -3,              66,  12,         0.75],
  [ 3,   64,   -4.5,   45,   1,              65,   8,         0.49],
  [ 3,   65,   -5,     46,   5,              66,   3,         0.16],
  [ 2.8, 67,   -6,     48,   8,              68,  -2,        -0.19],
  [ 2.3, 69,   -7,     50,  11,              70,  -7,        -0.49],
  [ 1.6, 70.5, -7.5,   51,  13,              72, -11,        -0.71],
  [ 0.8, 71,   -7.5,   51,  13,              73, -14,        -0.86],
];
const SPRINT_ROLL = [12, 6, 3, 4, 8, 15, 24, 35, 46, 55];
const SPRINT_SWING = [
  [0,     0,   60, -60, 9],
  [0.012, 3,   68, -46, 9],
  [0.064, 9,   73, -22, 9],
  [0.16,  15,  72,  -8, 9],
  [0.31,  17,  62,   0, 8],
  [0.47,  15,  48,   0, 8],
  [0.64,  12,  34,   0, 8],
  [0.81,  9,   21,   0, 9],
  [0.94,  5,   13,  -3, 9],
  [0.995, 2,   13,  -9, 9],
];

export function sneakKeys(toe: number[]) {
  // Rotate about the ball rather than the ankle. Uncurl the toes against
  // the floor as the heel rises, then release them on the way through.
  function foot(x: number, z: number, lift: number, pitch: number, yaw: number, bend = -pitch): SupportKey[5] {
    const a = pitch * MathUtils.DEG2RAD, b = yaw * MathUtils.DEG2RAD;
    const reach = toe[1] * Math.sin(a) + toe[2] * Math.cos(a);
    const drop = toe[2] * Math.sin(a) - toe[1] * Math.cos(a);
    return [x - reach * Math.sin(b), TOE_HEIGHT * 100 + lift + drop, z - reach * Math.cos(b), pitch, yaw, 0, bend];
  }

  function cycle(step: number[][], roll: number[], swing: number[][], stride: number,
    hand: (side: number, x: number, lead: number) => SupportKey[7]) {
    const count = 2 * step.length, plantWidth = swing[0][4];
    return Array.from({ length: count + 1 }, (_, i): SupportKey => {
      const k = i % step.length, side = i % count < step.length ? 1 : -1;
      const [shift, height, depth, tilt, twist, lean, turn, lead] = step[k];
      const [travel, lift, pitch, bend, width] = swing[k];
      // Both gaits pass the planted toe 6 cm behind the root at mid-stance.
      const z = (0.25 - k / count) * stride - 6;
      const support = foot(side * plantWidth, z, 0, roll[k], side * 7);
      const free = foot(-side * width, z + stride * (travel - 0.5), lift, pitch, -side * 7, bend);
      const x = side * shift;
      return [
        i / count,
        [x, height, depth], [tilt, side * twist, x], [lean, 0.5 * side * turn, 0.7 * x], [5, 0.1 * side * turn, -0.25 * x],
        side > 0 ? support : free, side > 0 ? free : support,
        hand(1, x, -side * lead), hand(-1, x, side * lead),
      ];
    });
  }

  // Keep the elbows tucked and the wrists just outside the knees. Even
  // at a sprint the hands only trace a small arc below the ribs.
  const sneak = cycle(STEP, ROLL, SWING, SNEAK_STRIDE * 100, (side, x, lead) => {
    const swing = lead * 0.25;
    return [side * 25 + 0.35 * x, (side > 0 ? 58 : 55) + 0.35 * swing, (side > 0 ? 16 : 11) + swing, side * 1.15, -1, -2.5];
  });
  const stealthSprint = cycle(SPRINT_STEP, SPRINT_ROLL, SPRINT_SWING, SPRINT_STRIDE * 100, (side, x, lead) => {
    const height = 60 + 2.5 * lead + 3 * lead * lead;
    return [side * (25 - lead) + 0.4 * x, height, 17 + 8 * lead, side * 1.35, -0.8, -2.5];
  });

  // Start on the left foot. Reach back with the right, then carry the
  // other foot forward over the last part of the descent. On the way up
  // the feet retrace the same arcs, even if the player changes direction.
  const forward = foot(14, 26, 0, 0, 13), back = foot(-15, -17, 0, 42, -16);
  const plant = foot(9.5, 6.5, 0, 0, -4);
  const lower: SupportKey[] = [
    [0, [0, 93, 0], [0, 0, 0], [4, 0, 0], [1, 0, 0],
      plant, foot(-9.5, 6.5, 0, 0, 4), [24, 88, 10, 0, -1, -3], [-24, 88, -3, 0, -1, -3]],
    [0.16, [2.5, 90, -1], [6, -2, 2], [13, 3, -3], [5, 0, -1],
      plant, foot(-10, 6, 0, 12, 2), [26, 86, 12, 1, -1, -3], [-24, 85, 1, -1, -1, -3]],
    [0.32, [3.5, 82, -4], [14, -6, 3], [26, 8, -5], [7, 2, -2],
      plant, foot(-13, -6, 4, 32, -8, -14), [30, 80, 17, 1, -1, -3], [-24, 81, 10, -1, -1, -3]],
    [0.49, [0, 72, -9], [23, -11, 1], [40, 14, -3], [6, 3, -2],
      plant, back, [31, 72, 22, 1, -1, -3], [-27, 76, 20, -1, -1, -3]],
    [0.65, [-2, 61, -12], [29, -15, 0], [51, 16, -1], [4, 4, -1],
      foot(12, 17, 4, 4, 6), back, [31, 62, 21, 1, -1, -3], [-30, 67, 24, -1, -1, -3]],
    [0.82, [0, 53, -11], [32, -16, 1], [56, 15, -2], [3, 4, -2],
      forward, back, [30, 51, 14, 1, -1, -2.5], [-28, 55, 20, -1, -1, -2.5]],
    [1, [1, 51, -10], [31, -15, 2], [54, 13, -3], [4, 3, -2],
      forward, back, [28, 47, 10, 1, -1, -2.5], [-26, 49, 15, -1, -1, -2.5]],
  ];

  // The chest opens on the inhale. The hands settle a beat later.
  const crouch = [0, 0.35, 1, 0.65, 0, -0.4, -0.6, -0.25, 0].map((breath, i): SupportKey => [
    i / 8, [1 + 0.6 * breath, 51 + 0.6 * breath, -10],
    [31, -15, 2], [54 - 2 * breath, 13, -3], [4 - breath, 3 + 5 * breath, -2],
    forward, back,
    [28, 47 + breath, 10 + 0.6 * Math.sin(i * Math.PI / 4 - 0.6), 1, -1, -2.5],
    [-26, 49 + breath, 15 - 0.8 * Math.sin(i * Math.PI / 4 - 0.9), -1, -1, -2.5],
  ]);
  return { lower, crouch, sneak, stealthSprint };
}

/** Both games bake the same foot targets on Fey, at her physical height. */
export function sneakClips(joints: Joint[], scale: number, bake = supportBaker(joints, scale)) {
  const toe = joints.find(j => j.name === 'toeL')!.t.map(v => v * scale * 100);
  const { lower, crouch, sneak, stealthSprint } = sneakKeys(toe);
  return {
    lower: bake('lower', lower, 0.3),
    crouch: bake('crouch', crouch, 3.6, { loop: true }),
    sneak: bake('sneak', sneak, SNEAK_STRIDE / SNEAK_SPEED, { loop: true }),
    stealthSprint: bake('stealthSprint', stealthSprint, SPRINT_STRIDE / STEALTH_SPRINT_SPEED, {
      loop: true,
      // Carry the thumb up the arc and keep the palm facing her ribs.
      poseHand(_, side, forearm) {
        const sign = side === 'L' ? 1 : -1;
        const along = forearm.clone().multiplyScalar(sign);
        const out = new Vector3(sign, 0, 0).projectOnPlane(along).normalize();
        return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(along, out, along.clone().cross(out)));
      },
    }),
    slide: slideClip(bake),
  };
}

function curlHands(hands: Hands, pose: Pose, curl: number, spread: number) {
  const fingers = { curl, spread, time: 0, flutter: 0 };
  hands.fingers(pose, 'L', 1, fingers);
  hands.fingers(pose, 'R', -1, fingers);
}

/** Crouch and sneak share the leading leg with each other and the standing gaits. */
export class SneakPose {
  private amount = 0;
  private rate = 0;
  private moving = 0;
  private sprint = 0;
  private rightFootForward = false;
  private low = 0;
  private transfer = 0;
  private wasSliding = false;
  private skid = new SlidePose();
  get slide() { return this.skid.weight; }
  get weight() { return this.low; }
  /** The lowering step is already keyed about the toe, even near standing. */
  get toeSupport() { return MathUtils.lerp(this.low, 1, this.transfer); }

  /** Crouch on the toes. On a slide the weight transfers from the foot
   * to the hip, palm and back, following the height used to solve them. */
  support(ground: number, hip: number, toe: number) {
    const standing = MathUtils.lerp(ground, toe - TOE_HEIGHT, this.slide ? smooth01(this.amount) : this.toeSupport);
    if (!this.slide) return standing;
    const support = MathUtils.lerp(standing, hip - this.skid.height, this.slide);
    // Blending bent legs can push the toes below either of the source poses.
    return Math.min(support, toe - TOE_HEIGHT);
  }

  lower(crouch: number, dt: number, sliding: boolean, speed: number, action: boolean) {
    // The collider can still be fully lowered on the last tick of a slide.
    const blocked = !sliding && !this.wasSliding && crouch === 1;
    this.skid.update(sliding, dt, speed, action, blocked);
    this.wasSliding = sliding;
    const target = sliding || (this.slide && !blocked && !this.amount) ? 0 : crouch;
    // The collider can expand in a single tick. Give the body time to
    // uncoil, and brake before reversing a step that's still in motion.
    const gap = target - this.amount;
    const rate = gap > 0 ? 1 / 0.27 : -1 / (action ? 0.21 : 0.25);
    if (!gap) this.rate = 0;
    else if (dt > 0) {
      const accel = 125; // About 60 ms to change direction at full speed.
      const start = this.rate || rate;
      const next = start + MathUtils.clamp(rate - start, -accel * dt, accel * dt);
      const brake = Math.abs(next - start) / accel;
      const step = next * dt + (start - next) * brake * 0.5;
      this.amount = MathUtils.clamp(gap > 0 ? Math.min(target, this.amount + step) : Math.max(target, this.amount + step), 0, 1);
      this.rate = this.amount === target || !this.amount || this.amount === 1 ? 0 : next;
    }
    return this.low = MathUtils.lerp(smooth01(this.amount), 1, this.slide);
  }

  advance(phase: number, rate: number, target: number, dt: number, sprinting: boolean, strideScale = 1) {
    // Speed alone can be left over from entering a crouch or a slide.
    // Lengthen the stride only while sprint is engaged and she gains speed.
    const sprint = sprinting ? MathUtils.smoothstep(target, SNEAK_SPEED, STEALTH_SPRINT_SPEED) : 0;
    const change = MathUtils.clamp(sprint - this.sprint, -dt / 0.16, dt / 0.16);
    this.sprint += change;
    const stride = MathUtils.lerp(SNEAK_STRIDE, SPRINT_STRIDE, this.sprint);
    // Cancel the shift of the supporting toe as the stride changes around mid-stance.
    const shift = (0.25 - phase % 0.5) * change * (SPRINT_STRIDE - SNEAK_STRIDE);
    const travel = Math.max(0, target * dt / strideScale + shift);
    const step = MathUtils.lerp(rate * dt / strideScale, travel / stride, this.low - this.slide);
    return (phase + step * (1 - this.slide)) % 1;
  }

  stand(speed: number) {
    this.transfer = 0;
    this.moving = MathUtils.clamp(speed / 0.7, 0, 1);
  }

  blend(dt: number, target: number, phase: number, idleTime: number, joints: Joint[],
    p: { idle: Pose; walk: Pose; run: Pose; ground: Pose; tmp: Pose; key: Pose },
    { lower, crouch, sneak, stealthSprint, slide }: ReturnType<typeof sneakClips>,
    hands: Hands, mirror: (pose: Pose) => void, keepPhase = false) {
    const moving = MathUtils.clamp((target - 0.04) / 0.31, 0, 1);
    this.moving += MathUtils.clamp(moving - this.moving, -dt / 0.21, dt / 0.2);
    const step = smooth01(this.moving);
    // Pick the swinging leg once, looking ahead to the heel strike.
    if (this.skid.entering) this.rightFootForward = phase > 0.08 && phase < 0.58;
    else if (!this.slide && step === 1) this.rightFootForward = phase > 0.25 && phase < 0.75;
    if (!step && !keepPhase) phase = this.rightFootForward ? 0.5 : 0;
    const sneakWeight = this.low - this.slide;
    // Only step apart at rest. A moving change of height keeps both gaits
    // on their common stride, with the same foot carrying the weight.
    const transfer = this.slide ? 0 : smooth01(this.amount / 0.32) * smooth01((1 - this.amount) / 0.22);
    const shift = transfer * (1 - step);
    this.transfer = shift;
    const idleWeight = sneakWeight * (1 - step) * (1 - transfer);
    const walkWeight = sneakWeight * step * (1 - this.sprint), sprintWeight = sneakWeight * step * this.sprint;
    if (idleWeight) {
      sampleClip(crouch, idleTime, joints, p.idle);
      if (this.rightFootForward) mirror(p.idle);
      curlHands(hands, p.idle, 0.43, 0.06);
    }
    if (walkWeight) {
      sampleClip(sneak, phase * sneak.duration, joints, p.walk);
      curlHands(hands, p.walk, 0.51, 0.05);
    }
    if (sprintWeight) {
      sampleClip(stealthSprint, phase * stealthSprint.duration, joints, p.run);
      curlHands(hands, p.run, 0.65, 0.03);
    }
    if (shift) {
      sampleClip(lower, this.amount * lower.duration, joints, p.key, false);
      curlHands(hands, p.key, 0.31 + 0.12 * this.amount, 0.1 - 0.04 * this.amount);
      if (this.rightFootForward) mirror(p.key);
    } else if (this.slide) {
      sampleClip(slide, this.skid.time, joints, p.key, false);
      hands.fingers(p.key, 'L', 1, { curl: 0.32, spread: 0.1, time: 0, flutter: 0 });
      hands.fingers(p.key, 'R', -1, { curl: 0.24 - 0.21 * this.skid.palm, plant: this.skid.palm, spread: 0.14, time: 0, flutter: 0 });
      if (this.rightFootForward) mirror(p.key);
      // Start the recovery stride with the extended leg in front.
      if (this.slide === 1) phase = this.rightFootForward ? 0.52 : 0.02;
    }
    blendPoses(p.tmp, [[p.ground, (1 - this.low) * (1 - shift)], [p.idle, idleWeight],
      [p.walk, walkWeight], [p.run, sprintWeight], [p.key, this.slide + shift]]);
    p.ground.copy(p.tmp);
    return phase;
  }
}
