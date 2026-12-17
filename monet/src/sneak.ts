import { MathUtils } from 'three';
import { supportBaker, type SupportKey } from './support';
import { SNEAK_SPEED } from './locomotion';
import { SlidePose, slideClip } from './slide';
import { smooth01 } from './runningJump';
import { blendPoses, sampleClip, type Clip, type Joint, type Pose } from './rig';
import type { Hands } from './hands';

/** Metres per full cycle. At full speed the feet change over every 0.35 s. */
export const SNEAK_STRIDE = 1.4;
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

export function sneakKeys(toe: number[]) {
  // Rotate about the ball rather than the ankle. Uncurl the toes against
  // the floor as the heel rises, then release them on the way through.
  function foot(x: number, z: number, lift: number, pitch: number, yaw: number, bend = -pitch): SupportKey[5] {
    const a = pitch * MathUtils.DEG2RAD, b = yaw * MathUtils.DEG2RAD;
    const reach = toe[1] * Math.sin(a) + toe[2] * Math.cos(a);
    const drop = toe[2] * Math.sin(a) - toe[1] * Math.cos(a);
    return [x - reach * Math.sin(b), TOE_HEIGHT * 100 + lift + drop, z - reach * Math.cos(b), pitch, yaw, 0, bend];
  }

  const stride = SNEAK_STRIDE * 100;
  const sneak = Array.from({ length: 2 * STEP.length + 1 }, (_, i): SupportKey => {
    const k = i % STEP.length, side = i >= STEP.length && i < 2 * STEP.length ? -1 : 1;
    const [shift, height, depth, tilt, twist, lean, turn, lead] = STEP[k];
    const [travel, lift, pitch, bend, width] = SWING[k];
    const z = 29 - stride * k / (2 * STEP.length);
    const support = foot(side * 10, z, 0, ROLL[k], side * 7);
    const free = foot(-side * width, z + stride * (travel - 0.5), lift, pitch, -side * 7, bend);
    const x = side * shift;
    // Elbows trail the ribs. The wrists stay outside the knees, with just
    // enough counter-swing to absorb the turn of the shoulders.
    const swing = side * lead * 0.55;
    return [
      i / (2 * STEP.length),
      [x, height, depth], [tilt, side * twist, x], [lean, side * turn, 1.1 * x], [5, 0.15 * side * turn, -0.25 * x],
      side > 0 ? support : free, side > 0 ? free : support,
      [25 + 0.55 * x, 58 - 0.35 * swing, 16 - swing, 1.15, -1, -2.5],
      [-25 + 0.55 * x, 55 + 0.35 * swing, 11 + swing, -1.15, -1, -2.5],
    ];
  });

  // Wait in a deeper stagger with the back heel free. The soles stay put
  // through the breath and the small look to one side.
  const crouch = [0, 0.35, 1, 0.65, 0, -0.4, -0.6, -0.25, 0].map((breath, i): SupportKey => [
    i / 8, [1 + 0.6 * breath, 51 + 0.6 * breath, -10],
    [31, -15, 2], [54 - 2 * breath, 13, -3], [4 - breath, 3 + 5 * breath, -2],
    foot(14, 26, 0, 0, 13), foot(-15, -17, 0, 42, -16),
    [28, 47 + breath, 10, 1, -1, -2.5], [-26, 49 + breath, 15, -1, -1, -2.5],
  ]);
  return { crouch, sneak };
}

/** Both games bake the same foot targets on Fey, at her physical height. */
export function sneakClips(joints: Joint[], scale: number, bake = supportBaker(joints, scale)) {
  const toe = joints.find(j => j.name === 'toeL')!.t.map(v => v * scale * 100);
  const { crouch, sneak } = sneakKeys(toe);
  return {
    crouch: bake('crouch', crouch, 3.6, { loop: true }),
    sneak: bake('sneak', sneak, SNEAK_STRIDE / SNEAK_SPEED, { loop: true }),
    slide: slideClip(bake),
  };
}

/** Crouch and sneak share the leading leg with each other and the standing gaits. */
export class SneakPose {
  private amount = 0;
  private moving = 0;
  private rightFootForward = false;
  private low = 0;
  private wasSliding = false;
  private skid = new SlidePose();
  get slide() { return this.skid.weight; }

  /** Crouch on the toes. On a slide the weight transfers from the foot
   * to the hip, palm and back, following the height used to solve them. */
  support(ground: number, hip: number, toe: number) {
    const standing = MathUtils.lerp(ground, toe - TOE_HEIGHT, smooth01(this.amount));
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
    const sneak = sliding || (this.slide && !blocked && !this.amount) ? 0 : crouch;
    this.amount = Math.max(sneak, this.amount - dt / 0.12);
    return this.low = MathUtils.lerp(smooth01(this.amount), 1, this.slide);
  }

  advance(phase: number, rate: number, target: number, dt: number) {
    const step = MathUtils.lerp(rate, target / SNEAK_STRIDE, this.low - this.slide);
    return (phase + step * (1 - this.slide) * dt) % 1;
  }

  stand(speed: number) {
    this.moving = MathUtils.clamp(speed / 0.7, 0, 1);
  }

  blend(dt: number, target: number, phase: number, idleTime: number, joints: Joint[],
    p: { idle: Pose; walk: Pose; ground: Pose; tmp: Pose; key: Pose }, crouch: Clip, sneak: Clip, slide: Clip,
    hands: Hands, mirror: (pose: Pose) => void, keepPhase = false) {
    const moving = MathUtils.clamp((target - 0.04) / 0.31, 0, 1);
    this.moving += MathUtils.clamp(moving - this.moving, -dt / 0.21, dt / 0.2);
    const step = smooth01(this.moving);
    // Pick the swinging leg once, looking ahead to the heel strike.
    if (this.skid.entering) this.rightFootForward = phase > 0.08 && phase < 0.58;
    else if (!this.slide && step === 1) this.rightFootForward = phase > 0.25 && phase < 0.75;
    if (!step && !keepPhase) phase = this.rightFootForward ? 0.5 : 0;
    const sneakWeight = this.low - this.slide;
    if (sneakWeight) {
      sampleClip(crouch, idleTime, joints, p.idle);
      if (this.rightFootForward) mirror(p.idle);
      sampleClip(sneak, phase * sneak.duration, joints, p.walk);
      for (const side of ['L', 'R']) {
        const sign = side === 'L' ? 1 : -1;
        hands.fingers(p.idle, side, sign, { curl: 0.43, spread: 0.06, time: 0, flutter: 0 });
        hands.fingers(p.walk, side, sign, { curl: 0.51, spread: 0.05, time: 0, flutter: 0 });
      }
    }
    if (this.slide) {
      sampleClip(slide, this.skid.time, joints, p.key, false);
      hands.fingers(p.key, 'L', 1, { curl: 0.32, spread: 0.1, time: 0, flutter: 0 });
      hands.fingers(p.key, 'R', -1, { curl: 0.24 - 0.21 * this.skid.palm, plant: this.skid.palm, spread: 0.14, time: 0, flutter: 0 });
      if (this.rightFootForward) mirror(p.key);
      // Start the recovery stride with the extended leg in front.
      if (this.slide === 1) phase = this.rightFootForward ? 0.52 : 0.02;
    }
    blendPoses(p.tmp, [[p.ground, 1 - this.low], [p.idle, sneakWeight * (1 - step)],
      [p.walk, sneakWeight * step], [p.key, this.slide]]);
    p.ground.copy(p.tmp);
    return phase;
  }
}
