import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import type { Joint, Pose } from '../../monet/src/rig';
import { TOE_HEIGHT } from '../../monet/src/sneak';
import type { Flyer } from './flight';
import { movingBelow } from './world';

const up = new Vector3(0, 1, 0);
const turn = (pitch: number, yaw = 0, roll = 0) =>
  new Quaternion().setFromEuler(new Euler(pitch, yaw, roll, 'YXZ'));

// Bend in the direction of the toes. Keep the knee a hinge even when
// the ankles are tilted in different directions.
function legPose(hip: Vector3, ankle: Vector3, heading: number, upper: number, lower: number) {
  const leg = hip.clone().sub(ankle), length = leg.length();
  const aim = new Quaternion().setFromUnitVectors(up, leg.normalize()).multiply(turn(0, heading));
  const angle = (a: number, b: number) =>
    Math.acos(MathUtils.clamp((a * a + length * length - b * b) / (2 * a * length), -1, 1));
  return { thigh: aim.clone().multiply(turn(-angle(upper, lower))), shin: aim.multiply(turn(angle(lower, upper))) };
}

/** Stand against gravity. The floor chooses the ankle positions, the shorter
 * reach limits the pelvis height, and the knees absorb the difference. */
export class SlopeIdle {
  readonly normal = up.clone();
  height = 0;
  private amount = 0;

  constructor(private joints: Joint[], private index: Map<string, number>, private scale: number) {}

  weight(f: Flyer, dt: number, idle: number) {
    const [x, y, z] = f.pos;
    const standing = f.mode === 'ground' && !f.busy && !f.attack && !f.jumpKick && idle > 1e-4;
    const n = standing && (f.rideNormal ?? f.world.solid?.footContact?.(x, y - f.hip, z)?.normal);
    // Ease across triangle seams. On takeoff release the pose from the
    // last support plane, so the feet don't first swivel through level.
    if (n) this.normal.lerp(new Vector3(...n), this.amount ? 1 - Math.exp(-16 * dt) : 1).normalize();
    const grade = n ? Math.hypot(this.normal.x, this.normal.z) : 0;
    const target = MathUtils.clamp((grade - 0.04) / 0.13, 0, 1);
    this.amount += MathUtils.clamp(target - this.amount, -dt / 0.14, dt / 0.18);
    return idle * MathUtils.smoothstep(this.amount, 0, 1);
  }

  /** In her upright heading frame, +X left and +Z forward. Keep the
   * contact points still through a slow transfer of weight and a breath. */
  pose(f: Flyer, time: number, out: Pose) {
    const yaw = turn(0, f.yaw), inverse = yaw.clone().invert();
    const normal = this.normal.clone().applyQuaternion(inverse);
    const slope = new Quaternion().setFromUnitVectors(up, normal);
    const { x: across, z: down } = normal;
    const breath = Math.sin(1.85 * time), shift = Math.sin(1.17 * time + 0.4);
    const joint = (name: string) => this.index.get(name)!;
    const offset = (name: string) => new Vector3(...this.joints[joint(name)].t).multiplyScalar(this.scale);
    const set = (name: string, q: Quaternion, parent?: Quaternion) =>
      (parent ? parent.clone().invert().multiply(q) : q).toArray(out.r, 4 * joint(name));

    const pelvis = turn(0.1 - 0.08 * down, -0.17 + 0.34 * across, -0.12 * across + 0.022 * shift);
    const chest = turn(0.14 - 0.14 * down - 0.024 * breath, 0.07 + 0.16 * across, 0.09 * across - 0.03 * shift);
    const head = turn(0.06 + 0.24 * down, 0.16 * across + 0.06 * shift, 0.01 * breath);
    const spine = pelvis.clone().slerp(chest, 0.5), neck = chest.clone().slerp(head, 0.5);
    set('hips', pelvis);
    set('spine', spine, pelvis); set('chest', chest, spine);
    set('neck', neck, chest); set('head', head, neck);

    const hips = new Vector3(0.016 * shift - 0.025 * across, 0, -0.047 + 0.02 * down);
    // The solved root height carries the breath. Don't add the level
    // idle's vertical hip motion a second time underneath it.
    const root = joint('hips');
    out.t.set([hips.x / this.scale, this.joints[root].t[1], hips.z / this.scale], 3 * root);
    const [x, y, z] = f.pos;
    this.height = Infinity;
    const legs = (['L', 'R'] as const).map(side => {
      const sign = side === 'L' ? 1 : -1;
      const ball = new Vector3(sign * 0.15, 0, 0.04 + sign * (0.05 + 0.13 * Math.abs(down))).applyQuaternion(slope);
      // Probe the same collision surface the flyer is standing on. Keep
      // the tangent estimate at an edge instead of reaching for a lower roof.
      const p = ball.clone().applyQuaternion(yaw).add(new Vector3(x, y - f.hip, z));
      const hit = f.mode !== 'ground' ? null : f.riding ? movingBelow(f.world, p.x, p.y + 0.15, p.z)
        : f.world.solid?.footContact?.(p.x, p.y, p.z);
      const n = normal.clone();
      if (hit && Math.abs(hit.point[1] - p.y) < 0.15) {
        ball.y += hit.point[1] - p.y;
        n.fromArray(hit.normal).applyQuaternion(inverse);
      }
      // Turn across a bank. Facing uphill, let the heel rise about the
      // ball of the foot and flex the toes back against the surface.
      const heading = sign * 0.18 + across * 0.85;
      const local = n.clone().applyQuaternion(turn(0, -heading));
      const pitch = Math.atan2(local.z, local.y), bank = -Math.asin(local.x);
      const heel = MathUtils.clamp(-1.22 * pitch, 0, 1.02);
      // On a steep traverse, limit ankle roll and bear on the uphill
      // edge of a 9 cm wide foot.
      const roll = MathUtils.clamp(bank, -0.37, 0.37);
      const lift = TOE_HEIGHT * Math.cos(bank - roll) + 0.045 * Math.sin(Math.abs(bank - roll));
      const shoe = turn(pitch, heading, roll).multiply(turn(heel));
      const ankle = ball.addScaledVector(n, lift).sub(offset('toe' + side).applyQuaternion(shoe));
      const hip = offset('upperLeg' + side).applyQuaternion(pelvis).add(hips);
      const upper = offset('lowerLeg' + side).length(), lower = offset('foot' + side).length();
      const flat = (hip.x - ankle.x) ** 2 + (hip.z - ankle.z) ** 2;
      const reach = Math.sqrt(Math.max(0, (upper + lower) ** 2 - flat));
      this.height = Math.min(this.height, ankle.y - hip.y + reach);
      return { side, sign, hip, ankle, shoe, heel, heading, upper, lower };
    });
    this.height -= 0.025 + 0.024 * Math.abs(down) - 0.006 * breath;
    for (const { side, sign, hip, ankle, shoe, heel, heading, upper, lower } of legs) {
      hip.y += this.height;
      const { thigh, shin } = legPose(hip, ankle, heading, upper, lower);
      set('upperLeg' + side, thigh, pelvis); set('lowerLeg' + side, shin, thigh);
      set('foot' + side, shoe, shin); set('toe' + side, turn(-heel));

      // Let the downhill arm float farther out. Keep the idle's wrist
      // and finger motion and let the shoulders trail the weight shift.
      const arm = 'upperArm' + side;
      const open = 0.22 + 0.16 * Math.abs(down) + sign * (0.21 * across - 0.05 * shift);
      set(arm, turn(-0.1 + sign * 0.15, 0, sign * open).multiply(new Quaternion().fromArray(out.r, 4 * joint(arm))));
    }
  }
}
