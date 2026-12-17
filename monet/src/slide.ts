import { MathUtils, Quaternion, Vector3 } from 'three';
import { SNEAK_SPEED } from './locomotion';
import { smooth01 } from './runningJump';
import { supportCurve, type supportBaker, type SupportKey } from './support';

// Seconds and centimetres relative to the ground moving under the hips.
// Left heel leads. Fold the right leg onto the outside of the shin and
// catch the weight with the palm. Mirror the whole move on a right lead.
const keys: SupportKey[] = [
  [0, [0, 87, 0], [24, -5, 1], [32, 8, 2], [6, 4, 0],
    [9, 26, 10, 42, 5, 0, 0], [-9, 16, -20, 17, -5, 0, 0],
    [26, 74, -12, 1, -1, -3], [-19, 104, 51, -1, -2, -2]],
  [0.08, [-1, 79, -3], [24, -11, 6], [41, 3, 8], [10, -4, 2],
    [9, 28, 22, 15, 6, 0, 0], [-10, 18, -26, 30, -6, 4, -30],
    [35, 77, -3, 1, -1, -3], [-25, 83, 43, -2, -1, -3]],
  [0.15, [-3, 63, -7], [13, -23, 12], [36, -16, 20], [9, -7, 7],
    [16, 20, 46, -18, 9, 0, 0], [-14, 23, -23, 42, -10, 19, -24],
    [42, 77, 22, 1, -2, -2], [-43, 55, 11, -1, 0, -2]],
  [0.22, [-4, 40, -11], [-6, -31, 17], [16, -32, 32], [0, -9, 12],
    [28, 14.6, 58, -43, 19, 0, 0], [-15, 18, -5, 28, -16, 45, 0],
    [41, 71, 25, 1, -1, -2], [-51, 24, -11, -1, 0, -2]],
  [0.29, [-4, 23, -12], [-18, -32, 21], [-4, -39, 39], [-3, -6, 14],
    [37, 13.6, 59, -55, 25, -6, 0], [-9, 11, 11, 3, -4, 69, 0],
    [42, 69, 25, 1, -1, -2], [-43, 6, -24, -1, 0, -2]],
  [0.38, [-2, 15.5, -11], [-23, -29, 26], [-15, -42, 45], [4, -5, 16],
    [43, 13, 60, -61, 30, -8, 0], [0, 8, 21, -16, 0, 82, 0],
    [41, 65, 20, 1, -1, -2], [-49, 4, -34, -1, 0, -2]],
  [0.51, [0, 16, -9], [-19, -28, 23], [-12, -39, 39], [4, -3, 13],
    [44, 13.4, 61, -57, 30, -6, 0], [2, 8, 23, -16, 0, 82, 0],
    [42, 61, 25, 1, -1, -2], [-47, 4, -32, -1, 0, -2]],
  [0.7, [1, 16, -8], [-14, -26, 22], [-4, -33, 34], [1, 3, 9],
    [42, 13.6, 63, -55, 28, -6, 0], [3, 8, 24, -18, 0, 82, 0],
    [45, 56, 29, 1, -1, -2], [-46, 4, -29, -1, 0, -2]],
  // Draw the heel in. Turn the trailing knee down, roll onto the
  // ball of the foot and carry the shoulders over the lead knee.
  [0.84, [2, 16, -7], [-5, -25, 21], [9, -27, 31], [6, 3, 7],
    [34, 14, 62, -47, 21, -5, 0], [2, 8, 23, -17, 0, 81, 0],
    [42, 45, 36, 1, -1, -2], [-44, 4, -24, -1, 0, -2]],
  [0.95, [3, 21, -6], [10, -22, 18], [32, -16, 26], [10, -3, 6],
    [19, 14, 48, -18, 13, -3, 0], [-3, 13, 12, -14, -13, 64, 0],
    [36, 36, 49, 1, -1, -2], [-38, 5, -4, -1, 0, -2]],
  [1.04, [4, 36, -3], [30, -17, 11], [54, -3, 16], [14, -6, 5],
    [16, 13.9, 25, 0, 13, 0, 0], [-10, 20, -9, 19, -42, 28, -21],
    [37, 46, 45, 1, -1, -2], [-25, 16, 17, -2, -1, -2]],
  [1.13, [5, 57, 0], [42, -9, 3], [59, 10, 8], [12, 0, 2],
    [12, 13.9, 4, 0, 9, 0, 0], [-12, 24, -30, 58, -24, 13, -24],
    [37, 57, 21, 1, 0, -2], [-19, 48, 40, -1, -1, -2]],
  [1.22, [3, 75, 1], [33, 0, -3], [46, 16, -3], [8, 3, -3],
    [9, 16, -19, 17, 5, 0, -17], [-9, 33, -24, 66, -4, 3, 0],
    [32, 75, -7, 1, 0, -2], [-13, 87, 56, -1, -2, -1]],
  [1.32, [0, 87, 1], [22, 5, -4], [30, 9, -6], [5, 5, -2],
    [7, 23, -33, 47, 0, 0, 0], [-9, 32, 9, 36, -4, 0, 0],
    [24, 90, -20, 1, 0, -2], [-11, 108, 52, -1, -2, -1]],
];
const duration = keys[keys.length - 1][0];
const hips = supportCurve(keys, 1);

export function slideClip(bake: ReturnType<typeof supportBaker>) {
  const normalised = keys.map(([time, ...points]): SupportKey => [time / duration, ...points]);
  const palm = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -0.38);
  return bake('slide', normalised, duration, {
    softReach: (phase, side) => side === 'L' ? 1 : 1 - handContact(phase * duration),
    poseHand(phase, side, forearm) {
      const free = new Quaternion().setFromUnitVectors(new Vector3(side === 'L' ? 1 : -1, 0, 0), forearm);
      return side === 'L' ? free : free.slerp(palm, handContact(phase * duration));
    },
  });
}

function handContact(time: number) {
  return smooth01((time - 0.16) / 0.13) * (1 - smooth01((time - 0.98) / 0.13));
}

export class SlidePose {
  time = 0;
  weight = 0;
  entering = false;
  private age = 0;
  private blend = 0;
  private fading = false;
  get palm() { return handContact(this.time); }
  get height() { return hips(this.time)[1] / 100; }

  update(sliding: boolean, dt: number, speed: number, action: boolean, blocked: boolean) {
    this.entering = sliding && !this.weight;
    if (sliding) {
      this.fading = false;
      this.age += dt;
      // Keep the catch and recoil at their natural speed. On a long
      // descent let the shoulders breathe until the slide loses speed.
      const coast = this.age < 0.62 ? this.age : 0.62 + 0.1 * Math.sin((this.age - 0.62) * 6);
      const gather = smooth01((SNEAK_SPEED + 0.8 - speed) / 0.8) * smooth01((this.age - 0.4) / 0.3);
      this.time = Math.max(this.time - dt * 1.5, MathUtils.lerp(coast, 0.91, gather));
      this.blend = Math.min(1, this.blend + dt / 0.14);
    } else if (this.weight) {
      // An action or low ceiling interrupts the push. Finish that transition
      // even if she clears the beam before the blend is through.
      this.fading ||= this.time < 0.31 || action || blocked;
      if (this.fading) {
        this.blend = Math.max(0, this.blend - dt / (action ? 0.18 : 0.23));
      } else {
        this.time += dt * (1 + 2 * smooth01((0.95 - this.time) / 0.3));
        this.blend = MathUtils.clamp((duration - this.time) / (duration - 1.12), 0, 1);
      }
      if (!this.blend) this.age = this.time = 0;
    }
    this.weight = smooth01(this.blend);
  }
}
