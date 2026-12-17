import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import type { Pose } from '../../monet/src/rig';
import type { Flyer } from './flight';
import type { Vec3 } from './world';

const up = new Vector3(0, 1, 0);

/** An additive gait over the walk, run, sprint and sneak clips. Keep the
 * stride on the tangent plane, but balance the torso against gravity. */
export class SlopeGait {
  readonly normal = up.clone();
  private readonly forward = new Vector3();
  readonly bank = new Quaternion();
  private grounded = false;
  private amount = 0;
  private along = 0;
  private across = 0;
  uphill = 0;
  strideScale = 1;
  drop = 0;

  update(f: Flyer, dt: number) {
    const n = !f.busy && !f.attack && !f.jumpKick && f.groundNormal;
    // Smooth triangle seams and retain the last plane during takeoff.
    if (n) {
      this.normal.lerp(new Vector3(...n), this.grounded ? 1 - Math.exp(-16 * dt) : 1).normalize();
      if (this.normal.y > 0.999999) this.normal.copy(up);
    } else if (f.mode === 'ground') this.normal.copy(up);
    this.grounded = !!n;
    const grade = n ? Math.hypot(this.normal.x, this.normal.z) : 0;
    const target = MathUtils.clamp((grade - 0.04) / 0.13, 0, 1);
    this.amount += MathUtils.clamp(target - this.amount, -dt / 0.14, dt / 0.18);
    this.forward.set(Math.sin(f.yaw), 0, Math.cos(f.yaw));
    this.along = -this.normal.dot(this.forward);
    this.across = this.normal.x * this.forward.z - this.normal.z * this.forward.x;
    this.uphill = Math.max(0, this.along);
    this.strideScale = 1 - 0.3 * this.uphill;
    this.drop = 0.18 * Math.hypot(this.along, 0.85 * this.across);
    this.bank.setFromUnitVectors(up, this.normal);
    return MathUtils.smoothstep(this.amount, 0, 1);
  }

  /** Shorter, quicker steps climbing. Rotate the ankle's travel onto
   * the incline and keep the downhill leg within reach of the pelvis. */
  stride(at: Vec3, ankle: Vector3, shift: Vector3, weight: number) {
    const n = this.normal;
    if (!n.x && !n.z) return;
    const x = ankle.x - at[0], z = ankle.z - at[2];
    const travel = x * this.forward.x + z * this.forward.z;
    shift.copy(this.forward).multiplyScalar((this.strideScale - 1) * travel);
    const along = ((x + shift.x) * n.x + (z + shift.z) * n.z) / (1 + n.y);
    shift.addScaledVector(n, -(along + 0.12)).setY(0).multiplyScalar(weight);
  }

  private readonly drive = { L: 0, R: 0 };
  /** Blend an uphill knee drive over the swing part of each clip.
   * Keep both endpoints flat so the heel leaves and returns smoothly. */
  animate(phase: number, run: number, sprint: number, low: number, amount: number) {
    const start = 0.01 - 0.12 * run - 0.05 * sprint + 0.04 * low;
    const end = 0.37 + 0.03 * run + 0.06 * low;
    const arc = (t: number) => {
      const swing = (t - start + 1) % 1 / (end - start);
      return swing < 1 ? Math.sin(swing * Math.PI) ** 2 : 0;
    };
    this.drive.L = arc(phase + 0.5) * this.uphill * amount;
    this.drive.R = arc(phase) * this.uphill * amount;
  }

  lift(side: 'L' | 'R') { return 0.16 * this.drive[side]; }

  lean(out: Pose, index: Map<string, number>, weight: number) {
    // Bend forward on a traverse and shift the shoulders uphill.
    // Let the neck counter the bend to keep her gaze steady.
    const pitch = (0.48 * this.along + 0.24 * Math.abs(this.across)) * weight;
    const roll = 0.32 * this.across * weight;
    const bend = (name: string, amount: number) => {
      const i = index.get(name)! * 4;
      const turn = new Quaternion().setFromEuler(new Euler(amount * pitch, 0, amount * roll, 'YXZ'));
      new Quaternion().fromArray(out.r, i).premultiply(turn).toArray(out.r, i);
    };
    bend('spine', 0.6); bend('chest', 0.4);
    bend('neck', -0.45); bend('head', -0.35);
    // The opposite arm drives forward as the knee comes through.
    const pump = 0.32 * (this.drive.R - this.drive.L) * weight;
    for (const side of ['L', 'R']) {
      const i = index.get('upperArm' + side)! * 4;
      const turn = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), side === 'L' ? -pump : pump);
      new Quaternion().fromArray(out.r, i).premultiply(turn).toArray(out.r, i);
    }
  }
}
