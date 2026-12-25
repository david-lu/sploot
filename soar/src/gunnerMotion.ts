/** Robot choreography in metres in the soldier's facing frame (+Z forward, +X its left).
 * Drive the plates from the pelvis outwards. Solve the four chains last so the boots
 * can stay put and the wrists share one moving frame even when the chest twists. */
import { Bone, Euler, Group, MathUtils, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { JET_SPEED } from './jetpack';
import { LEAP_WINDUP } from './nav';
import { BURST_GAP, DOWN, MUZZLE, REEL, RUN, backingUp, facingYaw, meleeOf, reloadTime, striding, type Gunner } from './npcs';

const { clamp, lerp, smoothstep } = MathUtils;
const { sin, cos, PI } = Math;
const TAU = 2 * PI;
const angle = (a: number) => Math.atan2(sin(a), cos(a));
const pulse = (t: number, start: number, peak: number, end: number) =>
  smoothstep(t, start, peak) * (1 - smoothstep(t, peak, end));
const axes = new Euler();
const rotation = (pitch: number, yaw = 0, roll = 0) =>
  new Quaternion().setFromEuler(axes.set(pitch, yaw, roll, 'YXZ'));

/** Parent-first forward kinematics, independent of the camera and the pool root's world transform. */
class Joint {
  readonly p = new Vector3();
  readonly q = new Quaternion();
  readonly offset: Vector3;
  /** As the body was modelled: which way this bone was turned, in the body's own frame, and how far it was tipped forward (rad). The skin is undisturbed when it's back there. */
  readonly made: Quaternion;
  readonly rest: number;
  constructor(readonly bone: Bone, readonly parent: Joint | undefined, scale: number) {
    this.offset = bone.position.clone().multiplyScalar(scale);
    this.q.copy(bone.quaternion);
    if (parent) this.q.premultiply(parent.q);
    this.made = this.q.clone();
    this.rest = axes.setFromQuaternion(this.q, 'YXZ').x;
  }

  place() {
    return this.p.copy(this.offset).applyQuaternion(this.parent!.q).add(this.parent!.p);
  }

  orient(q: Quaternion) {
    this.q.copy(q);
    this.bone.quaternion.copy(this.parent!.q).invert().multiply(q);
  }

  turn(pitch: number, yaw = 0, roll = 0) {
    this.place();
    this.orient(rotation(pitch, yaw, roll));
  }

  /** Tip it `pitch` further forward than it was modelled (or, lying down, to `lying` outright), and turn and bank it. */
  bend(pitch: number, yaw = 0, roll = 0, lying = 0, down = 0) {
    this.turn(lerp(this.rest + pitch, lying, down), yaw, roll);
  }
}

type Rig = Record<string, Joint>;
const along = new Vector3(), across = new Vector3(), bend = new Vector3();
const direction = new Vector3(), normal = new Vector3(), basis = new Matrix4(), segment = new Quaternion();

/** On this rig every limb points along local Y and bends about local X. Keeping the
 * same hinge for both segments prevents the knee guards and elbows from corkscrewing. */
function solve(upper: Joint, lower: Joint, end: Joint, target: Vector3, pole: Vector3, orientation: Quaternion) {
  along.subVectors(target, upper.place());
  const a = lower.offset.length(), b = end.offset.length();
  const d = clamp(along.length(), Math.abs(a - b) + 0.001, a + b - 0.001);
  along.normalize();
  across.crossVectors(pole, along).normalize();
  bend.crossVectors(along, across);
  const reach = (a * a - b * b + d * d) / (2 * d);
  const height = Math.sqrt(Math.max(0, a * a - reach * reach));
  for (const joint of [upper, lower]) {
    direction.copy(along).multiplyScalar(joint === upper ? reach : d - reach)
      .addScaledVector(bend, joint === upper ? height : -height).normalize();
    normal.crossVectors(across, direction);
    joint.orient(segment.setFromRotationMatrix(basis.makeBasis(across, direction, normal)));
  }
  end.orient(orientation);
}

// The body catches up with the head on the way down, then the helmet lifts first.
// Keys are seconds after impact or seconds before recovery. Hold the same resting
// pose in between, including when this soldier has just regained a rig.
const fall = [
  // time, hip height, depth, pelvis, lower spine, mid spine, chest, helmet pitch
  [0,    1.08, -0.05,  0.15,  0.12,  0.02,  0.11,  0.04],
  [0.16, 0.98, -0.10, -0.15, -0.36, -0.56, -0.65, -0.78],
  [0.36, 0.65, -0.15, -0.72, -0.94, -1.05, -1.12, -0.76],
  [0.56, 0.18, -0.14, -1.34, -1.13, -1.29, -1.72, -1.50],
  [0.66, 0.24, -0.14, -1.14, -1.10, -1.36, -1.52, -1.16],
  [0.85, 0.20, -0.14, -1.32, -1.12, -1.34, -1.77, -1.34],
];
const rise = [
  [-1.55, ...fall[fall.length - 1].slice(1)],
  [-1.30, 0.19, -0.16, -1.36, -1.10, -1.27, -1.22, -0.52],
  [-1.03, 0.20, -0.20, -1.18, -0.68, -0.31,  0.05,  0.25],
  [-0.76, 0.33, -0.26, -0.35,  0.44,  0.71,  0.83,  0.34],
  [-0.55, 0.56, -0.17,  0.38,  0.67,  0.68,  0.59,  0.11],
  [-0.20, 1.02, -0.06,  0.23,  0.28,  0.21,  0.23,  0.03],
  [0,     1.09, -0.05,  0.14,  0.12,  0.02,  0.08,  0.04],
];

function sample(keys: number[][], t: number) {
  const i = keys.findIndex(k => k[0] >= t);
  if (i < 0) return keys[keys.length - 1];
  if (!i) return keys[0];
  const a = keys[i - 1], b = keys[i], u = (t - a[0]) / (b[0] - a[0]);
  // Continuous velocity between keys, braking at each reversal.
  const before = keys[i - 2] ?? a, after = keys[i + 1] ?? b;
  return a.map((v, j) => {
    const delta = b[j] - v;
    const m0 = (v - before[j]) * delta > 0 ? (b[j] - before[j]) * (b[0] - a[0]) / (b[0] - before[0]) : 0;
    const m1 = (after[j] - b[j]) * delta > 0 ? (after[j] - v) * (b[0] - a[0]) / (after[0] - a[0]) : 0;
    return lerp(v, b[j], u * u * (3 - 2 * u)) + u * (1 - u) * ((1 - u) * m0 - u * m1);
  });
}

const sides = ['l', 'r'] as const;
type Side = typeof sides[number];
const support = new Quaternion(0.095, 0.16, 0.654, 0.733).normalize();

/** How high the ankle joint is over the sole of the boot, and how far the armour on its back and sides stands off the body lying down (m). */
const ANKLE = 0.152, ARMOUR = 0.02;

/**
 * How it stands and steps, for a soldier's build: legs 1.05 m from hip to ankle, which stand nearly straight.
 * (These were first set for a heavier machine, which sat low on bent knees with its feet wide.)
 * HIPS is how high the hips ride standing (m), STANCE how far each boot is out from the middle, STAGGER how far
 * the left is ahead and the right behind, and TOES how far each is turned out (rad, left then right). Walking,
 * the hips drop WALK_DROP and the boots come in to WALK_WIDE, a pair of steps covering WALK_STRIDE (m) and at
 * a run RUN_STRIDE; they rise and fall BOUNCE either side of that, lowest as the weight comes onto a boot
 * (a walk) or passes over it (a run: RUN_LATE of a turn later), and at a run they drop RUN_DROP more and each
 * boot lands RUN_UNDER nearer under the body than it leaves. RUN_LEAN is how far the back goes into a run (rad).
 */
const HIPS = 1.145, STANCE = 0.21, STAGGER = 0.1, TOES = [0.14, -0.22] as const;
const WALK_DROP = 0.015, WALK_WIDE = 0.14, WALK_STRIDE = 1.42, RUN_STRIDE = 2.8, BOUNCE = 0.025;
const RUN_DROP = 0.025, RUN_LATE = 1.2, RUN_UNDER = 0.12;
const RUN_LEAN = 0.28;
/**
 * How it carries itself: how far each part of the back is tipped forward (rad) from the way the body was modelled,
 * which is standing straight. A little, and more the higher up, with the helmet level on top: a soldier on its
 * feet with a weapon in front of it, not at attention. (These were once whole angles, set for a machine that
 * stood hunched: on this body they tucked the hips under, rounded the back and pushed the neck out ahead.)
 */
const POSTURE = { hips: 0.01, low: 0.02, mid: 0.035, chest: 0.05, neck: 0.035, head: 0 };
/**
 * The collar bones, from where they were modelled: how far each shoulder is brought forward and up (as a share of
 * the bone's length) with the weapon carried, and how much more, or less, with it raised. The left reaches for
 * the fore-end. The right stays back behind the stock.
 */
const COLLAR = { l: { ahead: 0.16, up: 0.02, aimAhead: 0.2, aimUp: 0.06 }, r: { ahead: 0.1, up: 0.02, aimAhead: -0.07, aimUp: 0.05 } };

/**
 * A standing turn. Anything past TURN_START (rad) off where the body faces is a turn made on purpose: the head and
 * shoulders go first, the near foot is put out toward the new heading, and the hips come round over it, slowly
 * to begin and to finish. It takes TURN_SHORT seconds for a small one, up to TURN_LONG for a full about-face,
 * and half as long again for a soldier with nothing to hurry for (looking round, or turning back to its post).
 * Each foot is picked up TURN_LIFT (m) and put down within TURN_REACH (rad) of the hips. Less than TURN_START
 * and the body just eases round on its feet.
 */
const TURN_START = 0.42, TURN_SHORT = 0.36, TURN_LONG = 0.78, TURN_REACH = 0.85, TURN_LIFT = 0.12, TURN_FOOT = 0.2;

/** A marksman sighting: where the grip goes from the chest (right, up, ahead), how the rifle is turned, and what the head does. */
const SIGHT_GRIP: [number, number, number] = [-0.1, 0.085, 0.2], SIGHT_YAW = 0, SIGHT_ROLL = 0, SIGHT_NOD = 0.1, SIGHT_TILT = -0.12;

export class GunnerMotion {
  private rig: Rig = {};
  /** Each collar bone as modelled, in the chest's frame: the way it runs, and how it's turned. */
  private collars!: Record<Side, { along: Vector3; turned: Quaternion }>;
  private wrist: Quaternion;
  private fingers: { bone: Bone; flat: Quaternion; closed: Quaternion; left: boolean }[] = [];
  private clock = 0;
  private lead = 0;
  private planted = { l: 0, r: 0 };
  private pivot: { side: Side; from: number; to: number; time: number } | null = null;
  /** A turn under way: the heading it began at, how far round it's going, how far through (0..1) and how long it takes (s). */
  private swing: { from: number; by: number; time: number; span: number } | null = null;
  private yaw = 0;
  private pitch = 0;
  private aim = 0;
  private attention = 0;
  private phase = 0;
  private stopTime = Infinity;
  private stopYaw = 0;
  private firstStep: Side = 'l';
  private landing: Record<Side, { x: number; y: number; z: number; roll: number; yaw: number }> = {
    l: { x: 0, y: 0, z: 0, roll: 0, yaw: 0 },
    r: { x: 0, y: 0, z: 0, roll: 0, yaw: 0 },
  };
  private moving = 0;
  private running = 0;
  private reverse = 0;

  constructor(private root: Group, skeleton: Bone[], private scale: number, prop: Mesh) {
    this.wrist = prop.quaternion.clone().invert();
    for (const bone of skeleton) {
      this.rig[bone.name] = new Joint(bone, this.rig[bone.parent!.name], scale);
      // Curl the two gauntlets around the shared grip, keeping the support hand looser.
      const finger = /^(index|middle|ring|pinky)_0([123])_([lr])$/.exec(bone.name);
      if (finger) {
        const left = finger[3] === 'l';
        const bend = (left ? 0.63 : 1.12) * (finger[1] === 'index' ? 0.7 : 1);
        const flat = bone.quaternion.clone();
        this.fingers.push({ bone, left, flat, closed: flat.clone().multiply(rotation(bend)) });
      }
    }
    const chest = this.rig.spine_03.made.clone().invert();
    const collar = (side: Side) => {
      const turned = chest.clone().multiply(this.rig['clavicle_' + side].made);
      return { along: new Vector3(0, 1, 0).applyQuaternion(turned), turned };
    };
    this.collars = { l: collar('l'), r: collar('r') };
  }

  /** Ease the empty hands out of their grip after the physics handoff. Straighten
   * the wrists along the forearms while preserving their twist. */
  releasedHands() {
    const relaxed = new Map<Bone, Quaternion>();
    for (const { bone, flat, closed } of this.fingers) relaxed.set(bone, flat.clone().slerp(closed, 0.24));
    for (const side of sides) {
      const hand = this.rig['hand_' + side].bone;
      const alongArm = new Vector3(0, 1, 0);
      const wrist = alongArm.clone().applyQuaternion(hand.quaternion);
      const straight = new Quaternion().setFromUnitVectors(wrist, alongArm).multiply(hand.quaternion);
      relaxed.set(hand, hand.quaternion.clone().slerp(straight, 0.75));
    }
    return relaxed;
  }

  reset(g: Gunner) {
    // The patrol phase belongs to the post. A rig can arrive straight from a ragdoll.
    this.root.position.set(...g.pos);
    this.clock = (g.roofStart[0] * 0.37 + g.roofStart[2] * 0.61) % 12;
    this.yaw = this.planted.l = this.planted.r = facingYaw(g);
    this.lead = 0;
    this.stopTime = Infinity;
    this.pivot = null;
    this.swing = null;
    this.pitch = this.aim = this.attention = this.phase = 0;
    this.moving = this.running = this.reverse = 0;
  }

  /** Turn in place by lifting one foot at a time. The planted foot keeps its world
   * bearing until the hips have swung far enough to need a new point of support. */
  private pivotFeet(g: Gunner, dt: number) {
    if (g.jet || striding(g) || g.down || g.reel > 0) {
      this.planted.l = this.planted.r = this.yaw;
      this.pivot = null;
      return;
    }
    if (this.stopTime < 0.32) {
      // If the halt includes a turn, take it on those same two steps.
      const to = this.yaw + clamp(angle(facingYaw(g) - this.yaw), -0.4, 0.4);
      for (const side of sides) {
        const u = this.stopStep(side);
        if (u < 1) this.planted[side] = lerp(this.stopYaw, to, u);
      }
      return;
    }
    if (!this.pivot) {
      const l = Math.abs(angle(this.yaw - this.planted.l));
      const r = Math.abs(angle(this.yaw - this.planted.r));
      const side = l >= r ? 'l' : 'r';
      if (Math.max(l, r) < 0.32) return;
      const from = this.planted[side];
      // (In a turn, it's put down as far toward where the turn ends as the leg will go.)
      const reach = this.swing ? TURN_REACH : 0.55;
      const to = this.yaw + clamp(angle((this.swing ? this.swing.from + this.swing.by : facingYaw(g)) - this.yaw), -reach, reach);
      this.pivot = { side, from, to, time: 0 };
    }
    const step = this.pivot;
    step.time = Math.min(1, step.time + dt / (this.swing ? TURN_FOOT : 0.15));
    this.planted[step.side] = lerp(step.from, step.to, smoothstep(step.time, 0, 1));
    if (step.time === 1) this.pivot = null;
  }

  private stopStep(side: Side) {
    const start = side === this.firstStep ? 0 : 0.15;
    return smoothstep(this.stopTime, start, start + 0.17);
  }

  draw(g: Gunner, dt: number) {
    this.clock += dt;
    const follow = 1 - Math.exp(-12 * dt);
    const turn = angle(facingYaw(g) - this.yaw);
    if (striding(g) || g.jet || g.down || g.reel > 0) {
      // On the move the stride carries it round.
      const maxTurn = (striding(g) ? 10 : 6) * dt;
      this.yaw += clamp(turn * follow, -maxTurn, maxTurn);
      this.swing = null;
    } else {
      // (Wherever she goes meanwhile, a turn ends on her. But sent off a new way altogether, it's a new turn from here.)
      const aside = this.swing ? angle(facingYaw(g) - (this.swing.from + this.swing.by)) : 0;
      if (this.swing && Math.abs(aside) <= TURN_START) this.swing.by += aside;
      else if (this.swing || Math.abs(turn) > TURN_START) {
        const hurry = g.sees || g.hostile ? 1 : 1.5;
        // (Turning to face the way it's about to go, it's round when the sim lets it go.)
        this.swing = { from: this.yaw, by: turn, time: 0, span: g.turn > 0 ? Math.max(0.18, g.turn) : hurry * lerp(TURN_SHORT, TURN_LONG, Math.abs(turn) / PI) };
        // The foot on the side it's turning to goes first: out toward the new heading, for the hips to follow.
        const side = turn > 0 ? 'l' : 'r';
        if (!this.pivot && this.stopTime >= 0.32) this.pivot = { side, from: this.planted[side], to: this.yaw + clamp(turn, -TURN_REACH, TURN_REACH), time: 0 };
      }
      const swing = this.swing;
      if (swing) {
        swing.time = Math.min(1, swing.time + dt / swing.span);
        // The hips wait a moment for the head and the first foot, then come round and settle.
        const u = smoothstep(swing.time, 0.1, 1);
        this.yaw = swing.from + swing.by * u * u * (3 - 2 * u);
        if (swing.time === 1) this.swing = null;
      } else this.yaw += clamp(turn * (1 - Math.exp(-7 * dt)), -3 * dt, 3 * dt);
    }
    this.lead += (clamp(angle(facingYaw(g) - this.yaw), -0.72, 0.72) - this.lead) * (1 - Math.exp(-18 * dt));
    if (striding(g)) {
      this.stopTime = 0;
      this.stopYaw = this.yaw;
    } else if (g.down || g.reel > 0) {
      this.stopTime = Infinity;
    } else {
      if (this.stopTime === 0) {
        const { l, r } = this.landing;
        this.firstStep = l.y + 0.13 * Math.abs(l.roll) > r.y + 0.13 * Math.abs(r.roll) ? 'l' : 'r';
      }
      this.stopTime += dt;
    }
    this.pivotFeet(g, dt);
    const travel = Math.hypot(g.pos[0] - this.root.position.x, g.pos[2] - this.root.position.z);
    this.root.position.set(...g.pos);
    this.root.rotation.set(0, this.yaw, 0);
    const impact = g.knockback;
    if (impact) {
      const u = Math.min(1, impact.elapsed / (impact.time * (g.down ? 0.78 : 0.88)));
      this.root.position.y += 4 * impact.peak * u * (1 - u);
    }

    const heavy = g.kind === 'rocket' || g.kind === 'grenadier';
    const blade = g.kind === 'blade';
    const active = g.sees && !g.down && g.reel <= 0;
    // (A marksman's charge is long: the rifle is up and sighted in its first half second, and held there.)
    const marksman = g.kind === 'marksman';
    const ready = active && !blade ? (g.burst || g.since < 0.26 ? 1 : smoothstep(g.aim, 0, marksman ? 0.1 : 0.5)) : 0;
    // A blow at arm's length: the wind-up, then the stroke. The blade goes up and back over the right shoulder
    // in both hands and down through her. A gun is drawn back to the hip and driven forward.
    const stroke = g.swing ?? -1, hand = meleeOf(g.kind);
    const raise = stroke < 0 ? 0 : smoothstep(stroke, 0, hand.hit - 0.1) * (1 - smoothstep(stroke, hand.hit - 0.07, hand.hit + 0.05));
    const chop = stroke < 0 ? 0 : smoothstep(stroke, hand.hit - 0.07, hand.hit + 0.05) * (1 - smoothstep(stroke, hand.hit + 0.14, hand.time));
    this.aim += (ready - this.aim) * follow;
    this.attention += ((active ? 1 : g.lastSeen ? 0.65 : 0) - this.attention) * follow;
    const distance = Math.hypot(g.at[0] - g.pos[0], g.at[2] - g.pos[2]);
    const pitch = Math.atan2(g.at[1] - g.pos[1] - MUZZLE, Math.max(1, distance));
    this.pitch += (clamp(pitch, -0.92, 1.08) - this.pitch) * follow;

    // Stride is the distance between two contacts of the same boot. A retreat has a
    // shorter, wider step and keeps the body low. The clock always runs forwards.
    this.moving += ((striding(g) > 0 ? 1 : 0) - this.moving) * follow;
    this.running += ((striding(g) >= RUN ? 1 : 0) - this.running) * follow;
    this.reverse += ((backingUp(g) && striding(g) ? 1 : 0) - this.reverse) * follow;
    const { moving, running, reverse, clock, attention } = this;
    const stride = WALK_STRIDE + (RUN_STRIDE - WALK_STRIDE) * running - 0.12 * reverse;
    // The simulation steps at 120 Hz. Use its displacement so a planted foot stays
    // still even on render frames that straddle an extra step. Exclude knockback.
    if (striding(g) && dt > 0) this.phase = (this.phase + Math.min(travel, (dt + 1 / 120) * RUN) / stride) % 1;
    const cycle = TAU * this.phase;
    const weight = sin(cycle - 0.18) * moving;
    const drive = cos(cycle - 0.32) * moving * (1 - 2 * reverse);
    const bounce = cos(2 * cycle - 0.94 - RUN_LATE * this.running) * moving;
    const idle = 1 - moving;
    const shift = sin(clock * 1.61), settle = sin(clock * 2.38);
    const lead = this.lead;
    const scan = (1 - attention) * (1 - 0.8 * moving) * (
      0.46 * Math.tanh(3.4 * sin(clock * 1.13 + 0.37 * sin(clock * 0.86))) + 0.09 * sin(clock * 2.5));

    // A short impulse per game event, followed by a slower return. The heavier
    // variant stays tucked in longer while the support arm sweeps down and back.
    const kickTime = heavy ? 0.38 : BURST_GAP;
    const recoil = blade ? 0 : pulse(g.since, 0, kickTime * 0.24, kickTime);
    const load = g.burst > 0 || blade ? 0 : (g.since - kickTime) / (reloadTime(g.kind) - kickTime);
    const reload = smoothstep(load, 0, 0.23) * (1 - smoothstep(load, 0.68, 1));
    const release = smoothstep(load, 0.1, 0.31) * (1 - smoothstep(load, 0.64, 0.85));
    const elapsed = DOWN - g.down;
    const down = smoothstep(elapsed, 0, 0.18) * smoothstep(g.down, 0, 0.34);
    const t = REEL - g.reel;
    const flinch = pulse(t, 0, 0.095, 0.36);
    const catchStep = pulse(t, 0.08, 0.29, REEL);
    const hit = flinch * (g.blow === 'uppercut' ? 1.4 : g.blow === 'kick' ? 1.15 : 1);
    const twist = (g.hp % 2 ? -1 : 1) * (0.37 * flinch - 0.16 * catchStep);
    const upright = 1 - down;
    const aim = this.aim * (1 - reload) * upright;
    const look = this.pitch * aim;
    const kick = recoil * (heavy ? 1.8 : 1) * upright;
    const brace = 0.05 * attention + 0.055 * aim + 0.09 * running;
    const pose = !down ? fall[0] : g.down < 2 ? sample(rise, -g.down) : sample(fall, elapsed);
    const hips = this.rig.pelvis;
    // Sink into the pivot so the trailing leg can reach its planted boot.
    const swivel = Math.max(Math.abs(angle(this.planted.l - this.yaw)), Math.abs(angle(this.planted.r - this.yaw)));
    const brake = this.stopTime < 0.32 ? sin(PI * this.stopTime / 0.32) : 0;
    // A hop: sink to spring, fold the legs through the air, reach for the floor and sink again on it.
    const hop = g.leap;
    const spring = hop && hop.t < 0 ? smoothstep(hop.t, -LEAP_WINDUP, -0.04) : 0;
    const air = hop && hop.t >= 0 ? Math.min(smoothstep(hop.t, 0, 0.14), 1 - smoothstep(hop.t, hop.arc.time - 0.24, hop.arc.time - 0.03)) : 0;
    const landed = g.land > 0 && g.landFor > 0 ? 1 - g.land / g.landFor : 1;
    const absorb = smoothstep(landed, 0, 0.22) * (1 - smoothstep(landed, 0.3, 1));
    const height = HIPS - 0.06 * smoothstep(swivel, 0.1, 1.2) - WALK_DROP * moving - 0.055 * brake - 0.2 * spring - 0.3 * absorb
      - BOUNCE * bounce - RUN_DROP * running - 0.042 * reverse
      - 0.037 * aim + 0.008 * idle * settle - 0.013 * kick - 0.14 * catchStep + (blade ? 0.03 : -0.05) * raise - 0.12 * chop;
    hips.p.set((0.032 * shift * idle + 0.055 * weight - 0.13 * twist) * upright,
      lerp(height, pose[1] + ARMOUR, down), lerp(-0.055 - 0.045 * brace - 0.06 * catchStep, pose[2], down));
    const pelvisYaw = (-0.1 - 0.13 * aim - 0.16 * drive + 0.28 * twist) * upright;
    hips.orient(rotation(lerp(hips.rest + POSTURE.hips + brace - 0.085 * hit, pose[3], down), pelvisYaw, -0.04 * weight * upright));
    hips.bone.position.copy(hips.p).applyQuaternion(hips.parent!.q.clone().invert()).divideScalar(this.scale);
    // Lean into travel. Fold the boots after lift-off and extend them
    // again over the last metre before touching down.
    const vx = g.jet?.vel[0] ?? 0, vz = g.jet?.vel[2] ?? 0;
    const forward = (vx * sin(this.yaw) + vz * cos(this.yaw)) / JET_SPEED + 0.22 * air + 0.3 * spring + 0.25 * absorb;
    const across = (vx * cos(this.yaw) - vz * sin(this.yaw)) / JET_SPEED;
    const tuck = !g.jet ? 0.75 * air : g.jet.phase === 'land' ? smoothstep(g.pos[1] - g.roofStart[1], 0, 1)
      : smoothstep(g.jet.age, 0, 0.4);
    for (const side of sides) this.leg(side, stride, g.down, down, flinch, catchStep, tuck, forward, across);

    // Let the shoulders oppose the pelvis while the visor holds its sight line.
    const lean = RUN_LEAN * running + brace - 0.44 * look - 0.42 * hit + 0.29 * catchStep - 0.076 * kick + 0.36 * forward - (blade ? 0.22 : 0.08) * raise + (blade ? 0.5 : 0.34) * chop;
    const yaw = -0.13 - 0.42 * aim + 0.16 * drive + 0.2 * scan + 0.45 * lead + twist + 0.2 * reload - (blade ? 0.5 : 0.75) * raise + (blade ? 0.45 : 0.5) * chop;
    const bank = (0.04 * weight - 0.12 * lead + 0.33 * twist + 0.06 * reload - 0.3 * across) * upright;
    const { spine_01, spine_02, spine_03, neck_01, Head } = this.rig;
    spine_01.bend(POSTURE.low + 0.42 * lean, lerp(pelvisYaw, yaw * upright, 0.38), 0.3 * bank, pose[4], down);
    spine_02.bend(POSTURE.mid + 0.78 * lean, lerp(pelvisYaw, yaw * upright, 0.72), 0.72 * bank, pose[5], down);
    spine_03.bend(POSTURE.chest + lean + 0.018 * settle, yaw * upright, bank, pose[6], down);
    const gaze = (scan + 0.9 * lead - 0.2 * reload + 0.38 * twist) * upright - 0.19 * down;
    const nod = 0.03 * idle * sin(clock * 1.4) + 0.17 * reload - look - 0.64 * hit + 0.24 * catchStep;
    // The neck goes half the way with the chest and half with the head, so neither shows as a kink in it.
    neck_01.bend(POSTURE.neck + 0.5 * lean + 0.4 * nod, gaze * 0.5, 0.6 * bank, pose[6] - 0.04, down);
    // (Sighting, the head goes down and over onto the stock, the visor behind the scope.)
    const sight = marksman ? aim : 0;
    Head.bend(POSTURE.head + nod + SIGHT_NOD * sight, gaze, 0.24 * bank - 0.065 * scan * upright + SIGHT_TILT * sight, pose[7], down);
    this.arms({ heavy, aim, sight, look, kick, reload: reload * upright, release: release * upright, load,
      hit, catchStep, down, remaining: g.down, blade, raise: raise * upright, chop: chop * upright });
  }

  private leg(side: Side, stride: number, remaining: number, down: number, hit: number, catchStep: number,
    tuck: number, forward: number, across: number) {
    const { moving, running, reverse, rig } = this;
    const sign = side === 'l' ? 1 : -1;
    const phase = (this.phase + (side === 'l' ? 0 : 0.5)) % 1;
    const stance = 0.6 - 0.255 * running - 0.05 * reverse;
    const swing = clamp((phase - stance) / (1 - stance), 0, 1);
    const lift = sin(PI * swing) ** 2;
    // During contact the boot moves backwards exactly as fast as the root moves
    // forwards. Match that speed at both ends of the free swing.
    const travel = stride * (0.5 * stance - phase + smoothstep(swing, 0, 1));
    const passing = lift * sin(TAU * swing);
    const step = travel * (1 - 2 * reverse) - 0.08 * running * passing;
    const restingYaw = TOES[side === 'l' ? 0 : 1];
    let turnOut = lerp(restingYaw, sign * (0.08 + 0.12 * reverse), moving);
    const toeOff = smoothstep(phase, stance * 0.64, stance + 0.05 * running) * (1 - smoothstep(swing, 0.22, 0.85));
    const heel = 1 - smoothstep(phase, 0, 0.12) + smoothstep(swing, 0.56, 0.9);
    let roll = moving * ((0.46 + 0.34 * running) * toeOff - 0.17 * heel) * (1 - 1.62 * reverse);
    let x = sign * lerp(STANCE, WALK_WIDE + 0.059 * reverse + 0.035 * lift, moving);
    let y = moving * (lift * (0.11 + 0.19 * running) + 0.07 * running * passing);
    const rest = STAGGER * sign - 0.04;
    let z = lerp(rest, step - 0.05 - RUN_UNDER * running, moving);
    // On an abrupt halt, finish the airborne step first and then bring the
    // weight-bearing boot in. Blending both straight to idle makes them skate.
    const from = this.landing[side];
    if (this.stopTime === 0) {
      from.x = x; from.y = y; from.z = z; from.roll = roll; from.yaw = turnOut;
    } else if (this.stopTime < 0.32) {
      const u = this.stopStep(side);
      x = lerp(from.x, sign * STANCE, u);
      // A sprint can end with both boots airborne. Land the lower one first.
      const land = side === this.firstStep ? u : smoothstep(this.stopTime, 0, 0.075);
      y = from.y * (1 - land) + 0.083 * sin(PI * u);
      z = lerp(from.z, rest, u);
      turnOut = lerp(from.yaw, restingYaw, u);
      roll = from.roll * (1 - u);
    }
    if (side === 'r') {
      z -= 0.24 * catchStep;
      y += 0.12 * hit;
      roll += hit * 0.4;
    } else {
      x += 0.07 * catchStep;
      roll -= 0.23 * hit;
    }
    if (down > 0) {
      const time = DOWN - remaining;
      const flying = pulse(time, 0.04, side === 'l' ? 0.4 : 0.5, 0.83);
      const fold = 1 - smoothstep(remaining, side === 'l' ? 0.8 : 0.48, side === 'l' ? 1.42 : 0.99);
      const lying = side === 'l' ? 0.39 : 0.87;
      z = lerp(z, lerp(lying, rest, fold) + 0.13 * flying, down);
      y = lerp(y, (side === 'l' ? 0.55 : 0.34) * flying + 0.105 * sin(PI * fold), down);
      roll = lerp(roll, (-0.32 + sign * 0.27) * (1 - fold) + 0.28 * flying, down);
      x += sign * down * (0.113 * flying + 0.064 * sin(PI * fold));
    }
    // Roll the rigid boot about the toe or heel instead of rotating through the roof.
    const pivot = roll > 0 ? 0.247 : -0.158;
    y += ANKLE * cos(roll) + pivot * sin(roll);
    z += ANKLE * sin(roll) + pivot * (1 - cos(roll));
    const swivel = angle(this.planted[side] - this.yaw);
    if (this.pivot?.side === side) y += (this.swing ? TURN_LIFT : 0.09) * sin(this.pivot.time * PI);
    const target = new Vector3(x * cos(swivel) + z * sin(swivel), y, z * cos(swivel) - x * sin(swivel));
    const pole = new Vector3(sign * (0.18 + 0.42 * down) + 0.55 * sin(swivel), down, 1);
    const boot = rotation(2.107 + roll, turnOut + swivel);
    if (tuck) {
      const knee = sign * (0.11 + 0.025 * sin(this.clock * 1.6));
      target.lerp(new Vector3(sign * 0.21 - 0.29 * across, 0.47 + knee, -0.18 - 0.34 * forward + knee), tuck);
      boot.slerp(rotation(2.74 + 0.24 * forward, 0.17 * sign, 0.22 * across), tuck);
    }
    solve(rig['thigh_' + side], rig['calf_' + side], rig['foot_' + side], target, pole, boot);
  }

  private arms(action: {
    heavy: boolean; aim: number; sight: number; look: number; kick: number; reload: number; release: number;
    load: number; hit: number; catchStep: number; down: number; remaining: number;
    blade: boolean; raise: number; chop: number;
  }) {
    const { heavy, aim, sight, look, kick, reload, release, load, hit, catchStep, down, remaining, blade, raise, chop } = action;
    const { rig, phase, moving, running, clock, lead } = this;
    const chest = rig.spine_03;
    const swing = sin(TAU * phase - 1) * moving;
    const sway = 0.021 * sin(clock * 2.38 - 0.6) + (0.03 + 0.045 * running) * swing;
    const carry = 1 - aim;
    const tuck = 0.055 * running + (heavy ? 0.028 : 0);
    const frame = rotation(
      0.34 - 0.22 * running + sway - 0.54 * reload - 0.27 * hit - 0.06 * catchStep,
      1.06 + 0.12 * swing - 0.39 * reload,
      -0.09 - 0.38 * reload + 0.09 * swing);
    const grip = new Vector3(-0.33, -0.072 + tuck + 0.045 * swing + 0.13 * reload,
      0.35 + 0.046 * swing + 0.045 * hit);
    // Follow the armour through a stagger or fall, stabilise against the stride
    // when raised. The arms take the rest of the pitch after the spine bends.
    frame.premultiply(chest.q).slerp(rotation(-look - 0.12 * kick, 0.42 * lead, -0.025 * kick), aim);
    grip.applyQuaternion(chest.q).lerp(new Vector3(-0.227, 0.105, 0.285 - 0.075 * kick)
      .applyQuaternion(rotation(-look * 0.8, 0.42 * lead)), aim).add(chest.p);
    if (sight > 0) {
      // Down the sights: the rifle comes up off the hip and in to the centreline, its scope level with the visor,
      // and lies along the line to her, not across the body as a carried gun does.
      frame.slerp(rotation(-look - 0.05 * kick, SIGHT_YAW + 0.2 * lead, SIGHT_ROLL), sight);
      grip.lerp(new Vector3(...SIGHT_GRIP).setZ(SIGHT_GRIP[2] - 0.05 * kick).applyQuaternion(rotation(-look, 0.2 * lead)).add(chest.p), sight);
    }
    if (blade) {
      // Carried point-up at the right shoulder, away from the legs.
      const rest = 1 - Math.max(raise, chop);
      frame.slerp(rotation(-1.15 - 0.12 * running + sway, 0.3, 0.1).premultiply(chest.q), rest);
      grip.lerp(new Vector3(-0.2, -0.16 + 0.03 * swing, 0.3).applyQuaternion(chest.q).add(chest.p), rest);
      frame.slerp(rotation(-2.35, -0.25, 0.2).premultiply(chest.q), raise);
      grip.lerp(new Vector3(-0.2, 0.36, 0.1).applyQuaternion(chest.q).add(chest.p), raise);
      frame.slerp(rotation(0.0, 0.3, -0.15).premultiply(chest.q), chop);
      grip.lerp(new Vector3(-0.02, -0.2, 0.5).applyQuaternion(chest.q).add(chest.p), chop);
    }
    if (!blade && (raise > 0 || chop > 0)) {
      // The weapon stays level and pointing at her: back beside the right hip, then out to the length of both arms.
      const level = rotation(-0.05, 0.18, 0.2).premultiply(chest.q);
      frame.slerp(level, Math.max(raise, chop));
      grip.lerp(new Vector3(-0.34, -0.2, 0.02).applyQuaternion(chest.q).add(chest.p), raise);
      grip.lerp(new Vector3(-0.16, -0.02, 0.58).applyQuaternion(chest.q).add(chest.p), chop);
    }
    // On the way down the arms fly up, then the prop settles across the
    // abdomen. Keep it clear of the knees as the torso folds over the boots.
    const loose = down * smoothstep(remaining, 0.71, 1.26);
    const thrown = pulse(DOWN - remaining, 0, 0.34, 0.72);
    const curl = pulse(remaining, 0.27, 0.77, 1.3);
    if (down) {
      frame.slerp(rotation(-0.08 - 0.48 * thrown, 1.37 - 0.61 * thrown, -0.16).premultiply(chest.q), loose);
      grip.lerp(new Vector3(-0.36, -0.225 + 0.37 * thrown, 0.24 + 0.26 * thrown)
        .applyQuaternion(chest.q).add(chest.p), loose);
      grip.lerp(new Vector3(-0.29, 0.13, 0.51).add(chest.p), curl);
      frame.slerp(rotation(0.21, 1.05), curl);
    }
    // (A hilt is held fist over fist. A gun by its fore-end.)
    const left = (blade ? new Vector3(0.03, 0.02, -0.13) : new Vector3(0.182, 0.003, 0.488)).applyQuaternion(frame).add(grip);
    const palm = frame.clone().multiply(support);
    const open = loose * smoothstep(DOWN - remaining, 0.18, 0.62);
    if (open > 0) {
      left.lerp(new Vector3(0.74, -0.14, -0.24).applyQuaternion(chest.q).add(chest.p), open);
      left.addScaledVector(new Vector3(0.14, -0.28, 0.26).applyQuaternion(chest.q), sin(PI * open));
      palm.slerp(rotation(-0.45, 0.38, -1.27), open);
    }
    if (release > 0) {
      const reach = pulse(load, 0.15, 0.39, 0.61);
      const tap = pulse(load, 0.42, 0.57, 0.72);
      left.lerp(new Vector3(0.065 + 0.24 * reach, -0.21 - 0.34 * reach + 0.1 * tap, 0.44 - 0.29 * reach)
        .applyQuaternion(chest.q).add(chest.p), release);
      palm.slerp(rotation(0.3, 0.73, 0.34).multiply(support), release);
    }

    for (const { bone, flat, closed, left } of this.fingers) {
      const relax = left ? Math.max(open * 0.8, release * 0.63) : 0;
      bone.quaternion.slerpQuaternions(closed, flat, relax);
    }
    for (const side of sides) {
      const l = side === 'l', sign = l ? 1 : -1;
      const collar = rig['clavicle_' + side], { along, turned } = this.collars[side], c = COLLAR[side];
      // Bring each shoulder forward and up a little from where it was modelled as the arms come across: swung
      // from that, so the collar keeps the twist it was made with (the skin over the shoulder is hung on it).
      const to = new Vector3(along.x, along.y + c.up + c.aimUp * aim, along.z + c.ahead + c.aimAhead * aim).normalize();
      collar.place();
      collar.orient(new Quaternion().setFromUnitVectors(along, to).multiply(turned).premultiply(chest.q));
      const elbow = new Vector3(sign * (0.5 + 0.2 * carry + 0.32 * hit),
        -0.86 - 0.21 * aim, -0.68 * carry - 0.16 + 0.14 * down).applyQuaternion(chest.q);
      if (l && open) elbow.lerp(new Vector3(0.07, -1, -0.12).applyQuaternion(chest.q), open);
      solve(rig['upperarm_' + side], rig['lowerarm_' + side], rig['hand_' + side],
        l ? left : grip, elbow, l ? palm : frame.clone().multiply(this.wrist));
    }
  }
}
