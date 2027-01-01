import type { Gaits } from './gait';
import type { Hands } from './hands';
import { Quaternion } from 'three';
import { Pose, blendPoses, euler, qmul, sampleClip, type Clip, type Joint, type Quat } from './rig';

/** Seconds in the CMU take. Start with the knee driving up and land as the lead foot sweeps back. */
const LEAP_DRIVE = 0.09, LEAP_TOUCH = 0.6;
/** Time to pass the weight from the landing stride to her run (s). */
const LEAP_RECOVER = 0.16;

const clamp = (v: number) => Math.min(1, Math.max(0, v));
export function smooth01(v: number) {
  const t = clamp(v);
  return t * t * (3 - 2 * t);
}

/** Pin the sole through landing compression, then let the run lift it. */
export function leapContact(time: number, weight: number, landingStride: number, groundedTime: number) {
  return landingStride ? landingStride * (1 - smooth01((groundedTime - 0.06) / 0.07))
    : weight * smooth01((time - 0.49) / (LEAP_TOUCH - 0.49));
}

/** Slow the initial knee drive into a split. Reach only on descent, and
 * never rewind the take if the ground suddenly falls away under her. */
function leapTime(previous: number, dt: number, fast: number, airTime: number, rise: number, clearance: number, landed: number | null) {
  const hang = 0.42 + 0.05 * fast;
  const stride = LEAP_DRIVE + (hang - LEAP_DRIVE) * (1 - Math.exp(-2 * airTime));
  const near = rise < 0 ? clamp(1 - clearance / 1.2) : 0;
  const reach = smooth01(-rise / 2) * near * near * (1.5 - 0.5 * near);
  const target = landed === null ? stride + (LEAP_TOUCH - stride) * reach : LEAP_TOUCH + landed;
  return previous + Math.min(1.5 * dt, Math.max(0, target - previous));
}

/** Carry the captured stride through the arc and catch her weight on the lead leg. */
function poseLeap(pose: Pose, clip: Clip, joints: Joint[], index: Map<string, number>, lead: 'L' | 'R', t: number, fast: number, speed: number, hands: Hands) {
  sampleClip(clip, t, joints, pose, false);
  // Keep the heel tucked under the driving knee before the shin swings
  // out. The shoulders carry on forward as the foot comes back under her.
  const lift = smooth01((t - 0.1) / 0.13) * (1 - smooth01((t - 0.24) / 0.21));
  const planted = Math.max(0, t - LEAP_TOUCH);
  const bend = 0.31 * (1 - Math.max(0, 1 - planted / 0.085) ** 2);
  // The captured foot moves back at about 2.5 m/s. Sweep it farther
  // under the hip at game speed, counter-rotating the ankle to stay flat.
  const sweep = Math.min(0.44, Math.max(0, speed - 2.5) * planted / 0.72);
  const pitch = (name: string, angle: number) => turnInBody(pose, joints, index, name, euler(angle, 0, 0));
  pitch('upperLeg' + lead, -0.36 * lift - bend + sweep);
  pitch('lowerLeg' + lead, 0.7 * lift + 2 * bend);
  const point = smooth01((t - 0.13) / 0.18) * (1 - smooth01((t - 0.39) / 0.15));
  pitch('foot' + lead, 0.14 * lift + 0.52 * point - bend - sweep);
  pitch('lowerLeg' + (lead === 'L' ? 'R' : 'L'), 0.41 * point);
  const lean = 0.12 + 0.21 * fast + 0.4 * smooth01((t - 0.3) / 0.31);
  pitch('spine', lean * 0.55);
  pitch('chest', lean * 0.45);
  pitch('neck', -0.6 * lean);
  // The capture has no fingers. Relax the running fists as the arms open for balance.
  const open = smooth01((t - 0.14) / 0.25);
  for (const s of ['L', 'R']) hands.fingers(pose, s, s === 'L' ? 1 : -1,
    { curl: 0.55 - 0.39 * open, spread: 0.09 * open, flutter: 0, time: 0 });
}

/** Apply a rotation in the character’s frame through the joint’s parent transforms. */
export function turnInBody(out: Pose, joints: Joint[], index: Map<string, number>, name: string, q: Quat) {
  const j = index.get(name);
  if (j === undefined) return;
  let fp: Quat = [0, 0, 0, 1];
  const chain: number[] = [];
  for (let p = joints[j].parent; p >= 0; p = joints[p].parent) chain.unshift(p);
  for (const p of chain) fp = qmul(fp, [out.r[p * 4], out.r[p * 4 + 1], out.r[p * 4 + 2], out.r[p * 4 + 3]]);
  const local: Quat = [out.r[j * 4], out.r[j * 4 + 1], out.r[j * 4 + 2], out.r[j * 4 + 3]];
  const inv: Quat = [-fp[0], -fp[1], -fp[2], fp[3]];
  const result = qmul(qmul(qmul(inv, q), fp), local);
  const length = Math.hypot(...result) || 1;
  for (let k = 0; k < 4; k++) out.r[j * 4 + k] = result[k] / length;
}

type JumpMarks = { rise: number; top: number; touch: number };
type JumpLayers = { idle: Pose; jump: Pose; fall: Pose; air: Pose; tmp: Pose; key: Pose };
type JumpClips = { fall?: Clip | null; leapL?: Clip | null; leapR?: Clip | null; airIdle?: Clip | null };

/** The same takeoff, jump, long fall and recovery on either renderer. Speeds in m/s. */
export class JumpPose {
  airTime = 0;
  leapLead: 'L' | 'R' = 'R';
  leapAmount = 0;
  leap = 0;
  leapT = 0;
  falling = 0;
  private fast = 0;
  private weight = 0;
  private from = 0;
  private compression = 0;
  private clock = 0;
  private life = 0;
  private riseSpeed = 0;
  private jumpTime = 0;
  private joints: Joint[];
  private index: Map<string, number>;
  private hands: Hands;
  private first: Pose | null;

  constructor(joints: Joint[], index: Map<string, number>, hands: Hands, loop: Clip | null) {
    this.joints = joints;
    this.index = index;
    this.hands = hands;
    this.first = loop && sampleClip(loop, 0, joints, new Pose(joints.length));
  }

  launch(speed: number, pace: Gaits, leftHigher: boolean, enabled: boolean, crouch: number) {
    this.leapLead = leftHigher ? 'L' : 'R';
    this.leap = this.leapAmount = enabled ? smooth01((speed - pace.walk) / (pace.run - pace.walk)) : 0;
    this.fast = clamp((speed - pace.run) / (pace.sprint - pace.run));
    this.leapT = LEAP_DRIVE;
    this.riseSpeed = 0;
    this.compression = crouch * (1 - this.leap);
  }

  /** Let the legs push against the ground before the toes leave it.
   * Release the remaining offset well before the apex, even off an edge. */
  pushOff(clearance: number) {
    if (!this.compression || !this.airTime || this.airTime >= 0.31) return 0;
    const rise = this.riseSpeed * this.airTime;
    const lag = Math.min(Math.max(0, clearance), 0.32 * Math.tanh(rise / 0.32));
    return lag * this.compression * (1 - smooth01((this.airTime - 0.08) / 0.23));
  }

  /** First grounded frame. Match the run to the foot that caught the landing. */
  landingPhase(speed: number, groundedTime: number, stride: number) {
    const contact = this.leapLead === 'R' ? 0.46 : 0.96;
    return (contact + speed * groundedTime / stride) % 1;
  }

  /** Limit the hip drop to 12% of her height. A leap absorbs it through the lead knee. */
  landingDepth(dip: number, speed: number, walk: number, drop: number, kind: number, landingStride: number) {
    const moving = Math.min(1, speed / walk), hard = Math.min(1, 0.35 + drop / 12);
    return Math.min(this.airTime / 0.6, 1) * Math.min(1, 0.12 / Math.max(dip, 1e-3))
      * (1 - 0.4 * moving) * kind * hard * (1 - landingStride);
  }

  advance(dt: number, inAir: boolean, rise: number, groundedTime: number, landingStride: number, flightLanding = false, flying = false) {
    // Capture the current mix on both edges, including short drops and
    // jumps interrupted by another landing. Ease through the push and
    // catch on one clock, independent of how many frames sample the arc.
    if (inAir !== (this.airTime > 0)) this.from = this.weight;
    this.airTime = inAir ? this.airTime + dt : 0;
    if (inAir) {
      this.riseSpeed = Math.max(this.riseSpeed, Math.min(rise, 8));
      this.clock += dt;
      const launch = smooth01(this.airTime / (0.265 - 0.085 * this.leapAmount));
      this.weight = this.from + (1 - this.from) * launch;
    } else {
      const duration = 0.19 + (LEAP_RECOVER - 0.19) * landingStride;
      if (flightLanding || groundedTime >= duration) this.from = 0;
      this.weight = this.from * (1 - smooth01(groundedTime / duration));
    }
    this.falling = inAir ? clamp((-rise - 6) / 6) : 0;
    if (inAir && !flying) this.leap = this.leapAmount * (1 - this.falling);
    else if (!inAir && this.weight < 1e-3) this.leap = 0;
    return this.weight;
  }

  pose(p: JumpLayers, jump: Clip, marks: JumpMarks | null, clips: JumpClips, {
    dt, time, rise, speed, clearance, landed, skipLeap = false, fallback = 0,
  }: { dt: number; time: number; rise: number; speed: number; clearance: number; landed: number | null; skipLeap?: boolean; fallback?: number }) {
    const J = this.joints;
    if (marks && this.airTime > 0) {
      const s = Math.max(-1, Math.min(rise / Math.max(this.riseSpeed, 3), 1));
      const want = s > 0 ? marks.top + (marks.rise - marks.top) * s : marks.top + (marks.touch - marks.top) * Math.min(-s * 1.4, 1);
      this.jumpTime = this.airTime <= dt ? want : this.jumpTime + (want - this.jumpTime) * (1 - Math.exp(-dt * 14));
    }
    sampleClip(jump, marks ? this.jumpTime : fallback || this.airTime, J, p.jump, !marks);
    // Ease her arms down after the apex, before she reaches for the ground.
    if (marks && this.weight * (1 - this.falling) > 1e-3 && this.jumpTime > marks.top) {
      const lower = 0.58 * smooth01((this.jumpTime - marks.top) / (marks.touch - marks.top));
      const q = new Quaternion(), rest = new Quaternion();
      for (const name of ['shoulderL', 'shoulderR', 'upperArmL', 'upperArmR']) {
        const i = this.index.get(name);
        if (i !== undefined) q.fromArray(p.jump.r, i * 4).slerp(rest.fromArray(p.idle.r, i * 4), lower).toArray(p.jump.r, i * 4);
      }
    }
    if (clips.fall && this.falling) {
      sampleClip(clips.fall, time, J, p.fall);
      blendPoses(p.air, [[p.jump, 1 - this.falling], [p.fall, this.falling]]);
    } else p.air.copy(p.jump);
    const clip = clips[`leap${this.leapLead}`];
    if (clip && this.leap * this.weight > 1e-3 && !skipLeap) {
      this.leapT = leapTime(this.leapT, dt, this.fast, this.airTime, rise, clearance, landed);
      poseLeap(p.key, clip, J, this.index, this.leapLead, this.leapT, this.fast, speed, this.hands);
      blendPoses(p.tmp, [[p.air, 1 - this.leap], [p.key, this.leap]]);
      p.air.copy(p.tmp);
    }
    if (this.airTime > 0) this.life = smooth01((this.airTime - 0.08) / 0.4) * (1 - this.falling)
      * (1 - this.leap * (0.5 + 0.5 * smooth01((this.leapT - 0.4) / 0.18)));
    if (this.life > 1e-3 && this.weight > 1e-3 && this.first && clips.airIdle && marks) {
      sampleClip(clips.airIdle, this.clock * 1.25, J, p.tmp);
      addAirMotion(p.air, p.tmp, this.first, 1.7 * this.life);
    }
  }
}

/** Add only the change since the first frame of the air loop, preserving the jump pose. */
function addAirMotion(pose: Pose, loop: Pose, first: Pose, amount: number) {
  const k = pose.r, l = loop.r, r = first.r;
  const delta = new Quaternion(), frame = new Quaternion(), rotation = new Quaternion();
  for (let i = 0; i < k.length; i += 4) {
    delta.fromArray(r, i).conjugate().multiply(frame.fromArray(l, i));
    const sign = delta.w < 0 ? -1 : 1, length = Math.hypot(delta.x, delta.y, delta.z);
    if (length < 1e-6) continue;
    const half = Math.atan2(length, delta.w * sign) * amount, factor = Math.sin(half) / length * sign;
    delta.set(delta.x * factor, delta.y * factor, delta.z * factor, Math.cos(half));
    rotation.fromArray(k, i).multiply(delta).normalize().toArray(k, i);
  }
}
