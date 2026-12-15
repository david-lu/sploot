import { Euler, MathUtils, Object3D, Quaternion, Vector3 } from 'three';
import { supportArm } from './support';

export interface BowPose {
  yaw: number;
  pitch: number;
  weight: number;
  /** The hips turn into and out of flight over a longer arc than the arms. */
  turn: number;
  draw: number;
  release: number;
  /** Blend into the airborne stance, independent of raising the bow. */
  air: number;
  /** Seconds since starting to aim, on the same clock as the draw. */
  time: number;
}

// In metres from the grip, along the same edge of the bow as the arrow.
export const STRING = new Vector3(-0.032, 0.078, -0.155);
const PULL = 0.35;

/** A contact point on the animated hand. Its axes follow the bow when
 * the fingers are closed. Use the same transform in reverse to pose the arm. */
export class BowHand extends Object3D {
  private readonly offset = new Vector3();

  constructor(readonly side: 'L' | 'R') { super(); }

  attachTo(wrist: Object3D, handRotation: Quaternion, scale: number) {
    // Measured in the palm frame, with the fingers pointing along +Z.
    if (this.side === 'L') this.offset.set(-0.032, -0.008, 0.094);
    else this.offset.set(0.033, 0.014, 0.112);
    this.position.copy(this.offset).applyQuaternion(handRotation.clone().invert()).divideScalar(scale);
    // Let the wrist continue the line of the forearm as it wraps the grip.
    const bend = new Quaternion().setFromEuler(this.side === 'L' ? new Euler(-0.16, -0.22, 0) : new Euler(-0.05, 0.26, 0));
    this.offset.applyQuaternion(bend);
    this.quaternion.copy(bend).multiply(handRotation).invert();
    wrist.add(this);
  }

  reach(target: Vector3, frame: Quaternion, shoulder: Vector3, upper: Vector3, lower: Vector3, chest: Quaternion) {
    const left = this.side === 'L';
    const wrist = target.clone().sub(this.offset).applyQuaternion(frame);
    const pole = left ? new Vector3(0.55, -1, 0) : new Vector3(-0.4, 0.19, -1.25);
    const { arm, fore } = supportArm(shoulder, wrist, pole.applyQuaternion(frame), upper.clone(), lower.clone(), chest);
    const hand = frame.clone().multiply(this.quaternion.clone().invert());
    // Keep the elbow and wrist positions but roll the forearm with the
    // palm. Otherwise the folded arm can put a half turn into the wrist.
    const align = (axis: Vector3, from: Quaternion, to: Quaternion) =>
      new Quaternion().setFromUnitVectors(axis.clone().applyQuaternion(from), axis.clone().applyQuaternion(to)).multiply(from);
    fore.copy(align(lower.normalize(), hand, fore));
    arm.slerp(align(upper.normalize(), fore, arm), 0.55);
    return { arm, fore, hand };
  }
}

export function bowTargets({ draw, release, air }: BowPose) {
  const follow = Math.sin(Math.PI * release);
  const back = draw + MathUtils.smoothstep(release, 0, 0.8);
  const grip = new Vector3(-0.063, 0.039 - 0.05 * (1 - back), 0.555 + 0.044 * back);
  // In the air, gather the bow across her chest before pushing it out.
  grip.z -= air * (0.018 + 0.055 * (1 - back));
  const pinch = grip.clone().add(STRING);
  pinch.z -= PULL * back + 0.04 * follow;
  // The empty hand opens and sweeps out below the arrow on the return.
  pinch.x -= 0.058 * follow;
  pinch.y -= 0.066 * follow;
  return { grip, pinch, follow };
}
