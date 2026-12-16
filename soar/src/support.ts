import { Quaternion, type Vector3 } from 'three';
import { supportArm } from '../../monet/src/support';

export * from '../../monet/src/support';

/** Reach with a specified palm orientation. Roll the forearm with the
 * hand so a folded elbow doesn't put a half turn into the wrist. */
export function reachHand(shoulder: Vector3, wrist: Vector3, pole: Vector3, upper: Vector3, lower: Vector3,
  parent: Quaternion, hand: Quaternion) {
  const { arm, fore } = supportArm(shoulder, wrist, pole, upper, lower, parent);
  const align = (axis: Vector3, from: Quaternion, to: Quaternion) =>
    new Quaternion().setFromUnitVectors(axis.clone().applyQuaternion(from), axis.applyQuaternion(to)).multiply(from);
  fore.copy(align(lower.clone().normalize(), hand, fore));
  arm.slerp(align(upper.clone().normalize(), fore, arm), 0.55);
  return { arm, fore, hand };
}
