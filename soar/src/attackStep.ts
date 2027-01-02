import { MathUtils, Matrix4, Quaternion, Vector3, type Bone, type Group } from 'three';
import type { Pose } from '../../monet/src/rig';
import { legPose } from './footPlacement';
import { ATTACKS, type Flyer } from './flight';

const ease = MathUtils.smoothstep;
const up = new Vector3(0, 1, 0);
const across = new Vector3(1, 0, 0);
type Attack = NonNullable<Flyer['attack']>;

/** A step from guard. The simulation owns travel and hit timing.
 * Anchor each foot in world space for its share of the strike. */
export class AttackStep {
  private attack?: Attack;
  private start = new Vector3();
  private boots = { L: new Vector3(), R: new Vector3() };
  private plant?: Vector3;
  private running = false;

  constructor(private index: Map<string, number>, private scale: number, private hips: number) {}

  apply(f: Flyer, root: Group, bones: Map<string, Bone>, pose: Pose, world: Float32Array, runningStart: boolean) {
    const a = f.attack;
    if (!a || !a.advancing || a.sneak || f.mode !== 'ground' || f.riding) {
      this.attack = undefined;
      return false;
    }
    const move = ATTACKS[a.move];
    if (move.clip !== 'punch1' && move.clip !== 'punch2' && move.clip !== 'elbow') return false;
    const approach = a.aim ?? a.step;
    const t = approach?.elapsed ?? a.time;
    const lead = approach?.lead ?? (a.leftLead ? 'R' : 'L');
    const plantAt = approach?.plantAt ?? move.hits - 0.075;
    const at = f.renderPos ?? f.pos, floor = at[1] - f.hip;
    if (a !== this.attack) {
      this.attack = a;
      this.plant = undefined;
      this.running = !approach && runningStart;
      this.start.set(f.prevPos[0], floor, f.prevPos[2]);
      for (const s of ['L', 'R'] as const) {
        const toe = this.boots[s];
        toe.setFromMatrixPosition(bones.get('toe' + s)!.matrixWorld);
        if (toe.distanceTo(this.start) > 1.3) {
          toe.set(s === 'L' ? 0.12 : -0.12, 0.04, 0.07).applyAxisAngle(up, f.yaw).add(this.start);
        }
      }
    }
    // A running start already has a loaded foot. A targeted strike has
    // its own split stance at contact, including the pivot on the back toe.
    if (this.running || (approach ? t >= plantAt : t >= move.hits + 0.15)) return false;
    // Hand a long pursuit back to its running strides after push-off.
    const long = approach ? ease(approach.gap, 1.05, 1.65) : 0;
    const distance = approach?.travel ?? Math.hypot(at[0] - this.start.x, at[2] - this.start.z);
    const load = ease(t, 0, 0.09);
    const drive = ease(t, 0.09, plantAt);
    const hit = ease(t, plantAt, move.hits);
    const release = approach ? ease(t, plantAt - 0.055, plantAt) : ease(t, move.hits + 0.045, move.hits + 0.15);
    const weight = (1 - release) * (1 - long * ease(distance, 0.34, 0.84)) * (a.previous ? ease(t, 0, 0.04) : 1);
    if (!weight) return false;
    const facing = new Quaternion().setFromAxisAngle(up, f.yaw);
    const speed = Math.hypot(f.vel[0], f.vel[2]);
    const through = approach ? 0 : ease(speed, 1, 3);
    // Keep recoil inside the rig. Root displacement measures actual
    // travel for the gait underneath this attack.
    const carry = approach ? 0 : 1 - (1 - through) * hit;
    const recoil = 0.085 * (carry * drive - Math.sin(Math.PI * load)) * weight;
    const lean = new Vector3(0, 0, recoil).applyQuaternion(root.quaternion);
    const point = (name: string) => {
      const v = new Vector3().fromArray(world, this.index.get(name)! * 16 + 12);
      v.y -= this.hips;
      return v.multiplyScalar(this.scale).applyQuaternion(root.quaternion).add(root.position).add(lean);
    };
    const pelvis = point('hips');
    // Sink into the push, then catch the advancing hip on a flexed
    // knee. Release the hips a little ahead of the supporting foot.
    const dip = 0.75 + (a.previous ? 0.04 : 0.14) * (1 - load)
      - 0.055 * drive + (0.015 + 0.045 * through) * hit;
    root.position.y += (floor + dip - pelvis.y) * weight;
    pose.t[3 * this.index.get('hips')! + 2] += recoil / this.scale;
    const hipTurn = new Quaternion().setFromRotationMatrix(
      new Matrix4().fromArray(world, 16 * this.index.get('hips')!)).premultiply(root.quaternion);

    for (const s of ['L', 'R'] as const) {
      const front = s === lead, sign = s === 'L' ? 1 : -1;
      const toe = this.boots[s].clone();
      let pitch = -0.18, strength = weight;
      if (front) {
        // The shin opens after the knee comes through. Pick the mark
        // from the remaining travel, then keep it through the blow.
        if (this.plant) toe.copy(this.plant);
        else {
          const reach = approach ? 0.71 : 0.68 - 0.17 * through;
          const ahead = approach ? Math.min(0.6, approach.remaining) : speed * (plantAt - t);
          const mark = new Vector3(sign * (0.26 - 0.09 * through), 0, reach + ahead)
            .applyQuaternion(facing).add(new Vector3(at[0], floor, at[2]));
          toe.lerp(mark, ease(t, 0.012, plantAt));
          if (t >= plantAt) this.plant = mark;
        }
        const swing = Math.sin(Math.PI * Math.min(1, t / plantAt));
        toe.y = floor + 0.02 + (0.15 + 0.045 * through) * swing ** 2;
        if (a.previous) toe.y = MathUtils.lerp(this.boots[s].y, toe.y, load);
        pitch += 0.65 * swing * (1 - drive);
      } else {
        // In a combination the back leg may already be extended.
        const behind = a.previous ? this.start.clone().sub(toe).dot(new Vector3(0, 0, 1).applyQuaternion(facing)) : 0;
        const extension = distance + Math.max(0, behind);
        const roll = ease(extension, 0.06, 0.42);
        const pushOff = ease(extension, 0.34, 0.84);
        toe.y = floor + 0.02 + (approach ? 0.43 : 0.25) * pushOff;
        pitch += 1.04 * roll;
        // Roll over the ball before picking up the trailing knee. On
        // a short tap the toe stays where it started through the hit.
        strength *= 1 - pushOff;
      }
      if (!strength) continue;
      const hip = point('upperLeg' + s), knee = point('lowerLeg' + s), ankle = point('foot' + s);
      const heading = f.yaw + sign * 0.14;
      const shoe = new Quaternion().setFromAxisAngle(up, heading)
        .multiply(new Quaternion().setFromAxisAngle(across, pitch));
      const target = toe.sub(new Vector3().fromArray(pose.t, 3 * this.index.get('toe' + s)!)
        .multiplyScalar(this.scale).applyQuaternion(shoe));
      const { thigh, shin } = legPose(hip, target, heading, hip.distanceTo(knee), knee.distanceTo(ankle));
      const turn = (bone: string, parent: Quaternion, goal: Quaternion) => {
        const i = this.index.get(bone + s)! * 4;
        const local = parent.clone().invert().multiply(goal);
        new Quaternion().fromArray(pose.r, i).slerp(local, strength).toArray(pose.r, i);
      };
      turn('upperLeg', hipTurn, thigh);
      turn('lowerLeg', thigh, shin);
      turn('foot', shin, shoe);
      turn('toe', shoe, facing);
    }
    return true;
  }
}
