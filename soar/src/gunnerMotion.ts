/** Robot choreography in metres in the soldier's facing frame (+Z forward, +X its left).
 * Drive the plates from the pelvis outwards. Solve the four chains last so the boots
 * can stay put and the wrists share one moving frame even when the chest twists. */
import { Bone, Euler, Group, MathUtils, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { JET_SPEED } from './jetpack';
import { LEAP_WINDUP } from './nav';
import { BURST_GAP, DOWN, MUZZLE, REEL, RUN, backingUp, facingYaw, meantYaw, meleeOf, reloadTime, striding, turnRate, type Gunner } from './npcs';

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
 * (a walk) or passes over it (a run: RUN_LATE of a turn later).
 *
 * A run is its own gait, not a fast walk. The whole body tips forward RUN_TIP (rad) from the hips up, in a line,
 * with the chest curled RUN_LEAN further and the helmet kept level. The hips ride RUN_DROP lower and bounce
 * RUN_BOUNCE more, and turn RUN_TWIST (rad) with each stride. A boot is on the roof for RUN_CONTACT of a stride,
 * so both are in the air between steps; it lands RUN_UNDER nearer under the body than it leaves, RUN_WIDE out from
 * the middle. Behind, the heel is thrown up RUN_HEEL (m), toes pointed down RUN_POINT (rad), highest RUN_EARLY
 * of the way through the swing (0.5 would be the middle), and the boot hangs back RUN_TRAIL (m) while it's up
 * there, so the knee comes through bent and leads it forward.
 */
const HIPS = 1.145, STANCE = 0.21, STAGGER = 0.1, TOES = [0.14, -0.22] as const;
const WALK_DROP = 0.015, WALK_WIDE = 0.14, WALK_STRIDE = 1.42, RUN_STRIDE = 3.0, BOUNCE = 0.025;
const RUN_LATE = 1.2, RUN_UNDER = 0.1;
const RUN_TIP = 0.2, RUN_LEAN = 0.06, RUN_DROP = 0.05, RUN_BOUNCE = 0.02, RUN_TWIST = 0.1;
const RUN_CONTACT = 0.36, RUN_WIDE = 0.09, RUN_HEEL = 0.5, RUN_POINT = 1.05, RUN_EARLY = 0.4, RUN_TRAIL = 0.2;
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
 * Turning on its feet: the one way a soldier comes about while it stands, whatever for (looking round, following
 * her with a weapon up, facing the way it's about to go, turning back to its post). A turn is one thing, begun and
 * finished: the hips sweep round once, slow to start and to finish, and the boots carry them in two long steps
 * (three for more than TURN_WIDE rad): the boot on the side it's turning to is swung out to the new heading, the
 * other is brought round after it. Anything short of a turn is taken up in the back, the head and the weapon, over
 * boots that stay where they are: a turn begins only when the heading wanted is TURN_AT rad off the hips
 * (TURN_CALM with nothing to hurry for), or has been TURN_SETTLE off for TURN_PATIENCE seconds. So it doesn't
 * shuffle after every small change. It takes TURN_TIME[0] s and TURN_TIME[1] more per radian (TURN_EASY times as
 * long with nothing to hurry for, and just as long as the sim holds it when it's turning to set off), and ends
 * TURN_AHEAD seconds ahead of a heading that's still going round, so it isn't behind again as it finishes. Each
 * boot is lifted STEP_LIFT (m), more for a longer step, and the hips are shifted STEP_SHIFT (m) over the other.
 * A step's down and round by STEP_DOWN of its time (the last of it is never drawn: a frame's a good part of it).
 */
const TURN_AT = 0.5, TURN_CALM = 0.65, TURN_SETTLE = 0.14, TURN_PATIENCE = 1.1, TURN_WIDE = 1.7;
/**
 * How one soldier walks, which is its own: each a share of the usual (or, for the angles and lengths, something
 * added), drawn for its post (see walkOf). The length of its stride, and so how quick its steps come at a pace;
 * how much it bobs; how far its hips go over each boot and swing round with them, and its shoulders roll; how wide
 * it walks, how far its toes turn out and how much it bends its knees (m lower); how far it stoops over and carries its head (rad); where it carries its gun (m down, rad muzzle-down);
 * and how quick its shifting about is, standing. Nothing that changes how it stands still (the stand-ins stand
 * just so): the stoop, the head, the gun and the feet come in as it gets going.
 */
export interface Walk {
  stride: number; bob: number; sway: number; swagger: number; roll: number; wide: number; toes: number; knees: number;
  stoop: number; head: number; low: number; muzzle: number; fidget: number;
}
const WALKS: Record<keyof Walk, [number, number]> = {
  stride: [0.82, 1.18], bob: [0.35, 2.3], sway: [0.35, 2.1], swagger: [0.4, 2.2], roll: [0.3, 3], wide: [0.7, 1.55], toes: [-0.05, 0.22],
  knees: [-0.005, 0.07], stoop: [-0.07, 0.2], head: [-0.13, 0.1], low: [-0.05, 0.1], muzzle: [-0.25, 0.32], fidget: [0.75, 1.3],
};
/** A soldier's own walk, the same every time for whoever's posted there. */
export function walkOf(post: readonly number[]): Walk {
  const walk = {} as Walk;
  Object.entries(WALKS).forEach(([trait, [lo, hi]], i) => {
    const h = Math.sin(post[0] * (12.9898 + 3.1 * i) + post[2] * (78.233 - 1.7 * i) + 4.13 * i) * 43758.5453;
    walk[trait as keyof Walk] = lo + (hi - lo) * (h - Math.floor(h));
  });
  return walk;
}

/** Behind where it faces, how much quicker than it turns (see turnRate) the body's heading may catch up. */
export const HIPS_CATCH = 1.25;
const TURN_TIME = [0.34, 0.15], TURN_EASY = 1.4, TURN_AHEAD = 0.3, HEAD_TURN = 9, PIVOT_EASE = 1.65, STEP_LIFT = 0.1, STEP_SHIFT = 0.035, STEP_DOWN = 0.85;

/**
 * Down the sights, which is how every gun but a launcher is aimed and fired: where the grip goes from the chest
 * (right, up, ahead), how the gun is rolled, and what the head does. IRONS is how much higher a gun without a scope
 * is held, its sights being lower. The gun is laid on the line from where it's held to her, exactly, so what leaves
 * its muzzle along its barrel arrives: it swings to that line at no more than AIM_SWING (rad/s), and no further off
 * the way the hips face than AIM_REACH (rad), which the feet close by stepping round (see STEP_AT). BORE_UP is how
 * far the barrel lies over the grip (m).
 */
const SIGHT_GRIP: [number, number, number] = [-0.1, 0.085, 0.2], SIGHT_ROLL = 0, SIGHT_NOD = 0.1, SIGHT_TILT = -0.12, IRONS = 0.035;
const AIM_SWING = 7, AIM_REACH = 1.1, BORE_UP = 0.06;
/**
 * A boot on the roof stays where it is (lifted less than BOOT_DOWN, m, by the gait, and within BOOT_LAND of the
 * roof), whatever the gait would have it do, so setting off never drags one along. What's left between it and
 * where the gait wants it is made up as it swings through, or (with no swing to time it by: stumbling, falling,
 * flying) at BOOT_CATCH a second. One left more than BOOT_REACH (m) from where the gait wants it (as when a run
 * drops to a walk, and the stride's suddenly shorter) is stepped there while the other's down, and one stretched
 * out BOOT_STRETCH (m) further from under the hips than the gait would have it whatever the other's doing: lifted
 * BOOT_STEP_LIFT (m) over BOOT_STEP seconds.
 */
const BOOT_DOWN = 0.004, BOOT_LAND = 0.02, BOOT_CATCH = 10, BOOT_REACH = 0.25, BOOT_STRETCH = 0.15;
const BOOT_STEP = 0.22, BOOT_STEP_LIFT = 0.09;
/** Where a boot is over the roof (x, z), how high (y, as the gait has it) and which way it points (rad about y). */
interface Footing { x: number; y: number; z: number; yaw: number }

export class GunnerMotion {
  private rig: Rig = {};
  /** Each collar bone as modelled, in the chest's frame: the way it runs, and how it's turned. */
  private collars!: Record<Side, { along: Vector3; turned: Quaternion }>;
  private wrist: Quaternion;
  private fingers: { bone: Bone; flat: Quaternion; closed: Quaternion; left: boolean }[] = [];
  private clock = 0;
  private walk: Walk = walkOf([0, 0, 0]);
  private lead = 0;
  private raise = 0;
  private chop = 0;
  private planted = { l: 0, r: 0 };
  /** A boot in the air, being stepped round: which, how far through its step (0..1) and how high it's lifted (m). */
  private pivot: { side: Side; time: number; lift: number } | null = null;
  /**
   * A turn under way: the heading the hips began at, how far round they're going, how far through (0..1), how long
   * it takes (s), the boot that goes first, how many steps, which step it's on and where that boot pointed before it.
   */
  private turn: { from: number; by: number; time: number; span: number; lead: Side; steps: number; step: number; start: number } | null = null;
  /** The heading wanted last frame, how fast it's going round (rad/s), and how long (s) the hips have been a little off it. */
  private wanted = 0;
  private drift = 0;
  private off = 0;
  private yaw = 0;
  private pitch = 0;
  private aim = 0;
  /** Where the weapon points, raised: its heading and its elevation (rad, in the world). */
  private aimYaw = 0;
  private aimPitch = 0;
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
  /**
   * Each boot: where it's held while it's down (null: in the air), the gap to where the gait wants it that's still
   * to be made up, what's left of the swing that makes it up and whether that swing times it, how far through a
   * catching-up step of its own it is (null: none), where it was last drawn, and what was carrying it there.
   */
  private boots: Record<Side, {
    held: Footing | null; gap: Footing; left: number; timed: boolean; step: number | null; last: Footing | null; by: string;
  }> = {
    l: { held: null, gap: { x: 0, y: 0, z: 0, yaw: 0 }, left: 0, timed: false, step: null, last: null, by: '' },
    r: { held: null, gap: { x: 0, y: 0, z: 0, yaw: 0 }, left: 0, timed: false, step: null, last: null, by: '' },
  };
  private dt = 0;
  private flying = false;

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

  /** Which way its hips face, about y. */
  get heading() { return this.yaw; }

  /** Take up the soldier as it stands, facing `yaw`: by default its facing, or wherever it was last drawn facing. */
  reset(g: Gunner, yaw = facingYaw(g)) {
    // The patrol phase belongs to the post. A rig can arrive straight from a ragdoll.
    this.root.position.set(...g.pos);
    this.clock = (g.roofStart[0] * 0.37 + g.roofStart[2] * 0.61) % 12;
    this.walk = walkOf(g.roofStart);
    this.yaw = this.planted.l = this.planted.r = yaw;
    this.lead = 0;
    this.stopTime = Infinity;
    this.pivot = null;
    this.turn = null;
    this.wanted = this.yaw; this.drift = this.off = 0;
    this.pitch = this.aim = this.attention = this.phase = this.raise = this.chop = 0;
    this.aimYaw = this.yaw; this.aimPitch = 0;
    this.moving = this.running = this.reverse = 0;
    for (const side of sides) Object.assign(this.boots[side], { held: null, step: null, last: null });
  }

  /** Turn in place (see TURN_AT): the hips' one sweep, and the boots stepped round under them. */
  private pivotFeet(g: Gunner, dt: number) {
    // Standing, the boots go round after its facing. Where it means to end up further round the same way, the
    // steps are planned for all of it: never the other way about, whatever it means to do next.
    const toFace = angle(facingYaw(g) - this.yaw), further = angle(meantYaw(g) - facingYaw(g));
    const want = this.yaw + toFace + (Math.sign(further) === Math.sign(toFace) ? further : 0);
    // (How fast she's taking the heading round. A heading that jumps isn't going round: it's somewhere new.)
    const moved = angle(want - this.wanted);
    this.wanted = want;
    if (dt > 0) this.drift += ((Math.abs(moved) < 0.3 ? clamp(moved / dt, -3, 3) : 0) - this.drift) * (1 - Math.exp(-5 * dt));
    if (g.jet || striding(g) || g.down || g.reel > 0) {
      // (On the move the stride carries it round: see draw.)
      this.planted.l = this.planted.r = this.yaw;
      this.pivot = null;
      this.turn = null;
      this.off = 0;
      return;
    }
    if (this.stopTime < 0.32) {
      // If the halt includes a turn, take it on those same two steps.
      const to = this.stopYaw + clamp(angle(want - this.stopYaw), -0.4, 0.4);
      for (const side of sides) {
        const u = this.stopStep(side);
        if (u < 1) this.planted[side] = this.stopYaw + (to - this.stopYaw) * u;
      }
      const between = this.planted.r + angle(this.planted.l - this.planted.r) / 2, most = HIPS_CATCH * turnRate(g) * dt;
      this.yaw += clamp(angle(between - this.yaw) * (1 - Math.exp(-16 * dt)), -most, most);
      return;
    }
    const hurried = g.sees || g.hostile || g.turn > 0;
    const ahead = clamp(this.drift * TURN_AHEAD, -0.35, 0.35);
    const begin = (by: number) => {
      // (Its hips at their quickest, eased in and out, go no quicker than it can turn: see turnRate.)
      const span = Math.max(g.turn > 0 ? Math.max(0.3, g.turn) : (TURN_TIME[0] + TURN_TIME[1] * Math.abs(by)) * (hurried ? 1 : TURN_EASY),
        PIVOT_EASE * Math.abs(by) / turnRate(g));
      const lead: Side = by > 0 ? 'l' : 'r';
      this.turn = { from: this.yaw, by, time: 0, span, lead, steps: Math.abs(by) > TURN_WIDE ? 3 : 2, step: -1, start: 0 };
      this.off = 0;
    };
    const err = want - this.yaw;
    if (!this.turn) {
      this.off = Math.abs(err) > TURN_SETTLE ? this.off + dt : 0;
      if (Math.abs(err) > (g.turn > 0 ? TURN_SETTLE : hurried ? TURN_AT : TURN_CALM) || this.off > TURN_PATIENCE) begin(err + ahead);
    } else {
      // Wherever she goes meanwhile, the turn ends on her. But sent off a new way altogether, it's a new turn from here.
      const aside = angle(want + ahead - (this.turn.from + this.turn.by));
      if (Math.abs(aside) > 0.8) begin(err + ahead);
      else {
        // (Further round than it was, or not so far: the hips go on from where they are, the difference spread over
        // what's left of the turn, and it takes longer about it if it must.)
        const t = this.turn, more = aside * (1 - Math.exp(-10 * dt)), done = smoothstep(t.time, 0.04, 0.96);
        if (done < 0.9) { t.from -= more * done / (1 - done); t.by += more / (1 - done); }
        t.span = Math.max(t.span, PIVOT_EASE * Math.abs(t.by) / turnRate(g));
      }
    }
    const turn = this.turn;
    if (!turn) return;
    turn.time = Math.min(1, turn.time + dt / turn.span);
    const u = turn.time, trail: Side = turn.lead === 'l' ? 'r' : 'l';
    this.yaw = turn.from + turn.by * smoothstep(u, 0.04, 0.96);
    // Which boot is in the air, between which moments of the turn, and what share of the way round it's set down.
    const steps: [Side, number, number, number][] = turn.steps === 2 ? [[turn.lead, 0, 0.5, 1], [trail, 0.5, 1, 1]]
      : [[turn.lead, 0, 0.34, 0.52], [trail, 0.34, 0.68, 1], [turn.lead, 0.68, 1, 1]];
    const next = steps.findIndex(([, , end]) => u < end), i = next < 0 ? steps.length - 1 : next;
    const [side, start, end, share] = steps[i];
    if (turn.step !== i) {
      // (The one before is down where it was going.)
      if (i > 0) this.planted[steps[i - 1][0]] = turn.from + turn.by * steps[i - 1][3];
      turn.step = i; turn.start = this.planted[side];
    }
    const k = clamp((u - start) / (end - start), 0, 1), to = turn.from + turn.by * share;
    const round = angle(to - turn.start);
    this.planted[side] = turn.start + round * smoothstep(k, 0, STEP_DOWN);
    this.pivot = { side, time: k, lift: STEP_LIFT * (0.6 + 0.5 * Math.min(1.4, Math.abs(round))) };
    if (u === 1) {
      this.planted.l = this.planted.r = this.yaw;
      this.turn = this.pivot = null;
    }
  }

  /** How far the weapon is up and on her (0..1). */
  get aimed() { return this.aim; }

  private stopStep(side: Side) {
    const start = side === this.firstStep ? 0 : 0.15;
    return smoothstep(this.stopTime, start, start + 0.17);
  }

  draw(g: Gunner, dt: number) {
    this.clock += dt;
    this.dt = dt; this.flying = !!g.jet;
    const follow = 1 - Math.exp(-12 * dt);
    if (striding(g) || g.jet || g.down || g.reel > 0) {
      // On the move the stride carries it round. (Standing, its feet do: see pivotFeet.)
      // (Behind where it faces, the hips catch up a little quicker than it turns: never all at once.)
      const maxTurn = HIPS_CATCH * turnRate(g) * dt;
      this.yaw += clamp(angle(facingYaw(g) - this.yaw) * follow, -maxTurn, maxTurn);
    }
    if (striding(g)) {
      // Setting off, a boot that's up in a step round steps first, or else the one behind (the right, standing):
      // from the start of its swing.
      if (this.stopTime > 0 && this.moving < 0.05) {
        this.phase = (((this.pivot?.side ?? 'r') === 'r' ? 0.5 : 0) + lerp(0.6, RUN_CONTACT, this.running) - 0.05 * this.reverse) % 1;
      }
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
    // (The head and shoulders go ahead of the hips, toward where it means to turn: quickly, but not all at once.)
    const toward = clamp(angle(meantYaw(g) - this.yaw), -0.72, 0.72) - this.lead;
    this.lead += clamp(toward * (1 - Math.exp(-18 * dt)), -HEAD_TURN * dt, HEAD_TURN * dt);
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
    // (A blow broken off part way, as when she's gone, is let go of over a moment, not dropped.)
    const letGo = Math.exp(-10 * dt);
    const raise = this.raise = stroke < 0 ? this.raise * letGo : smoothstep(stroke, 0, hand.hit - 0.1) * (1 - smoothstep(stroke, hand.hit - 0.07, hand.hit + 0.05));
    const chop = this.chop = stroke < 0 ? this.chop * letGo : smoothstep(stroke, hand.hit - 0.07, hand.hit + 0.05) * (1 - smoothstep(stroke, hand.hit + 0.14, hand.time));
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
    const own = this.walk;
    const stride = (WALK_STRIDE + (RUN_STRIDE - WALK_STRIDE) * running) * lerp(own.stride, 1, 0.5 * running) - 0.12 * reverse;
    // The simulation steps at 120 Hz. Use its displacement so a planted foot stays
    // still even on render frames that straddle an extra step. Exclude knockback.
    // (A boot on the roof goes back by stride × moving for each turn of the clock, so while the stride is still
    // coming in, the clock runs faster to keep up with the body, or a held boot would be left behind.)
    if (striding(g) && dt > 0) this.phase = (this.phase + Math.min(travel, (dt + 1 / 120) * RUN) / (stride * Math.max(0.5, moving))) % 1;
    const cycle = TAU * this.phase;
    const weight = sin(cycle - 0.18) * moving;
    const drive = cos(cycle - 0.32) * moving * (1 - 2 * reverse);
    const bounce = cos(2 * cycle - 0.94 - RUN_LATE * this.running) * moving;
    const idle = 1 - moving;
    const shift = sin(clock * 1.61 * own.fidget), settle = sin(clock * 2.38 * own.fidget);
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
    const brace = 0.05 * attention + 0.055 * aim;
    // (A run tips the whole body forward, in a line from the hips up.)
    const tip = RUN_TIP * running * upright;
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
      - (BOUNCE * own.bob + RUN_BOUNCE * running) * bounce - RUN_DROP * running - own.knees * moving * (1 - running) - 0.042 * reverse
      - 0.037 * aim + 0.008 * idle * settle - 0.013 * kick - 0.14 * catchStep + (blade ? 0.03 : -0.05) * raise - 0.12 * chop;
    const stepping = this.pivot ? (this.pivot.side === 'l' ? -1 : 1) * sin(PI * Math.min(1, this.pivot.time / STEP_DOWN)) : 0;
    hips.p.set((0.032 * shift * idle + 0.055 * own.sway * weight - 0.13 * twist + STEP_SHIFT * stepping) * upright,
      lerp(height, pose[1] + ARMOUR, down), lerp(-0.055 - 0.045 * brace - 0.06 * catchStep + 0.03 * running, pose[2], down));
    const pelvisYaw = (-0.1 * (1 - running) - 0.13 * aim - (0.16 * own.swagger + RUN_TWIST * running) * drive + 0.28 * twist) * upright;
    hips.orient(rotation(lerp(hips.rest + POSTURE.hips + brace + 0.8 * tip - 0.085 * hit, pose[3], down), pelvisYaw, -0.04 * own.sway * weight * upright));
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
    // (With the weapon up the chest and the head turn all the way with it: the stock stays in the shoulder.)
    const bear = clamp(angle(this.aimYaw - this.yaw), -AIM_REACH, AIM_REACH);
    const yaw = -0.13 - 0.42 * aim + 0.16 * drive + 0.2 * scan + lerp(0.45 * lead, bear, aim) + twist + 0.2 * reload - (blade ? 0.5 : 0.75) * raise + (blade ? 0.45 : 0.5) * chop;
    const bank = (0.04 * own.roll * weight - 0.12 * lead + 0.33 * twist + 0.06 * reload - 0.3 * across) * upright;
    const { spine_01, spine_02, spine_03, neck_01, Head } = this.rig;
    // (Its own stoop and head, on the move: the more so the less it's aiming.)
    const stoop = own.stoop * moving * (1 - aim) * upright, carried = own.head * moving * (1 - aim) * upright;
    spine_01.bend(POSTURE.low + 0.9 * tip + 0.42 * lean, lerp(pelvisYaw, yaw * upright, 0.38), 0.3 * bank, pose[4], down);
    spine_02.bend(POSTURE.mid + tip + 0.78 * lean + 0.6 * stoop, lerp(pelvisYaw, yaw * upright, 0.72), 0.72 * bank, pose[5], down);
    spine_03.bend(POSTURE.chest + tip + lean + 0.018 * settle + 0.4 * stoop, yaw * upright, bank, pose[6], down);
    const gaze = (scan + lerp(0.9 * lead, bear, aim) - 0.2 * reload + 0.38 * twist) * upright - 0.19 * down;
    const nod = 0.03 * idle * sin(clock * 1.4) + 0.17 * reload - look - 0.64 * hit + 0.24 * catchStep;
    // The neck goes half the way with the chest and half with the head, so neither shows as a kink in it.
    neck_01.bend(POSTURE.neck + 0.5 * tip + 0.5 * lean + 0.4 * nod, gaze * 0.5, 0.6 * bank, pose[6] - 0.04, down);
    // (Sighting, the head goes down and over onto the stock, the visor behind the sights.)
    const sight = heavy || blade ? 0 : aim;
    Head.bend(POSTURE.head + nod + SIGHT_NOD * sight - 0.7 * stoop + carried, gaze, 0.24 * bank - 0.065 * scan * upright + SIGHT_TILT * sight, pose[7], down);
    this.arms({ g, dt, scoped: marksman, heavy, aim, sight, look, kick, reload: reload * upright, release: release * upright, load,
      hit, catchStep, down, remaining: g.down, blade, raise: raise * upright, chop: chop * upright });
  }

  private leg(side: Side, stride: number, remaining: number, down: number, hit: number, catchStep: number,
    tuck: number, forward: number, across: number) {
    const { moving, running, reverse, rig } = this;
    const sign = side === 'l' ? 1 : -1;
    const phase = (this.phase + (side === 'l' ? 0 : 0.5)) % 1;
    const stance = lerp(0.6, RUN_CONTACT, running) - 0.05 * reverse;
    const swing = clamp((phase - stance) / (1 - stance), 0, 1);
    // How high the boot is through its swing: at a walk highest in the middle, at a run early, thrown up behind.
    const lift = sin(PI * swing) ** 2, kick = sin(PI * swing ** (Math.log(0.5) / Math.log(RUN_EARLY))) ** 2;
    // During contact the boot moves backwards exactly as fast as the root moves
    // forwards. Match that speed at both ends of the free swing.
    const travel = stride * (0.5 * stance - phase + smoothstep(swing, 0, 1));
    // (Hung back in the first half of the swing and reaching in the second: nothing at either end.)
    const passing = lift * sin(TAU * swing);
    const step = travel * (1 - 2 * reverse) - RUN_TRAIL * running * passing;
    const restingYaw = TOES[side === 'l' ? 0 : 1];
    const own = this.walk;
    let turnOut = lerp(restingYaw, sign * (0.08 + own.toes + 0.12 * reverse) * (1 - 0.6 * running), moving);
    const toeOff = smoothstep(phase, stance * 0.64, stance + 0.05 * running) * (1 - smoothstep(swing, lerp(0.22, 0.34, running), 0.85));
    const heel = 1 - smoothstep(phase, 0, 0.12) + smoothstep(swing, 0.56, 0.9);
    let roll = moving * (lerp(0.46, RUN_POINT, running) * toeOff - 0.17 * heel) * (1 - 1.62 * reverse);
    let x = sign * lerp(STANCE, lerp(WALK_WIDE * own.wide, RUN_WIDE, running) + 0.059 * reverse + 0.035 * lift, moving);
    let y = moving * lerp(0.11 * lift, RUN_HEEL * kick, running);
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
      // (A boot waiting for its step on its toe stays there, but one come down on its heel lets the toe down.)
      roll = from.roll * (1 - (from.roll < 0 ? Math.max(u, land) : u));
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
    const swivel = angle(this.planted[side] - this.yaw);
    // Where that has the boot on the roof. Down, it's held there; lifted, it's carried to where the gait wants it.
    const free = down > 1e-3 || tuck > 1e-3 || hit > 1e-3 || catchStep > 1e-3 || this.flying;
    // (A boot being stepped round in a turn is in the air the whole step, though it's barely up at either end.)
    const turning = this.pivot?.side === side;
    if (turning) y += this.pivot!.lift * sin(Math.min(1, this.pivot!.time / STEP_DOWN) * PI);
    // (What moves it, and what times its step: a step round, the steps of a halt (the halt's clock is 0 while it's
    // on the move), or the stride's swing.)
    const halting = this.stopTime > 0 && this.stopTime < 0.32;
    const by = free ? 'free' : turning ? 'turn' : halting ? 'halt' : 'stride';
    const timing = turning ? this.pivot!.time : halting ? this.stopStep(side) : moving > 0.01 && swing > 0 ? swing : null;
    const held = this.footing(side, { x, y, z, yaw: turnOut + swivel }, turning ? Infinity : y, by, timing, free);
    x = held.x; y = held.y; z = held.z; turnOut = held.yaw - swivel;
    // Roll the rigid boot about the toe or heel instead of rotating through the roof.
    const pivot = roll > 0 ? 0.247 : -0.158;
    y += ANKLE * cos(roll) + pivot * sin(roll);
    z += ANKLE * sin(roll) + pivot * (1 - cos(roll));
    const target = new Vector3(x * cos(swivel) + z * sin(swivel), y, z * cos(swivel) - x * sin(swivel));
    if (!tuck && !down) {
      // A boot the leg can't reach (one struck out ahead as a run halts and the hips come up, say) is drawn in along
      // the roof toward the hip, and stays where it's drawn to, rather than lifted off it.
      const hip = rig['thigh_' + side].place(), most = rig['calf_' + side].offset.length() + rig['foot_' + side].offset.length() - 0.003;
      const dx = target.x - hip.x, dz = target.z - hip.z, flat = Math.hypot(dx, dz);
      const room = Math.sqrt(Math.max(0, most * most - (hip.y - target.y) ** 2));
      if (flat > room) {
        const k = room / flat - 1, mx = dx * k, mz = dz * k, held = this.boots[side].held;
        target.x += mx; target.z += mz;
        if (held) { held.x += mx * cos(this.yaw) + mz * sin(this.yaw); held.z += mz * cos(this.yaw) - mx * sin(this.yaw); }
      }
    }
    const pole = new Vector3(sign * (0.18 + 0.42 * down) + 0.55 * sin(swivel), down, 1);
    const boot = rotation(2.107 + roll, turnOut + swivel);
    if (tuck) {
      const knee = sign * (0.11 + 0.025 * sin(this.clock * 1.6));
      target.lerp(new Vector3(sign * 0.21 - 0.29 * across, 0.47 + knee, -0.18 - 0.34 * forward + knee), tuck);
      boot.slerp(rotation(2.74 + 0.24 * forward, 0.17 * sign, 0.22 * across), tuck);
    }
    solve(rig['thigh_' + side], rig['calf_' + side], rig['foot_' + side], target, pole, boot);
  }

  /**
   * A boot where the gait wants it (`x` across and `z` ahead in the body's frame, before it's swivelled, pointing
   * `yaw` off the hips), or held where it was set down: in the same terms. `lift`: how high the gait has it;
   * `swing`: how far through the step that lifted it (null: nothing to time it by); `free`: stumbling, falling,
   * tucked or flying, when the gait has it all.
   */
  private footing(side: Side, gait: Footing, lift: number, by: string, swing: number | null, free: boolean) {
    const boot = this.boots[side], gap = boot.gap, root = this.root.position;
    const sw = angle(this.planted[side] - this.yaw), cs = cos(sw), ss = sin(sw), cy = cos(this.yaw), sy = sin(this.yaw);
    // (On the roof: swivelled, then turned with the hips and put where they are.)
    const X = gait.x * cs + gait.z * ss, Z = gait.z * cs - gait.x * ss;
    const want = { x: root.x + X * cy + Z * sy, y: gait.y, z: root.z - X * sy + Z * cy, yaw: this.yaw + gait.yaw };
    const rest = (t: number | null) => t === null ? 0 : 1 - smoothstep(t, 0, 0.6);
    // From where it is, the gap to where it's wanted: made up over what's left of a swing (with half of it or more
    // left), or at BOOT_CATCH.
    const from = (at: Footing, timed: boolean) => {
      gap.x = at.x - want.x; gap.y = at.y - want.y; gap.z = at.z - want.z; gap.yaw = angle(at.yaw - want.yaw);
      boot.timed = timed && rest(swing) > 0.5; boot.left = boot.timed ? rest(swing) : 1;
    };
    const lifting = (timed: boolean) => { if (boot.held) { from(boot.held, timed); boot.held = null; } };
    // Whatever was carrying it hands over to whatever carries it now from where it was (a step round, say, cut
    // short by setting off).
    if (!boot.held && boot.last && by !== boot.by) from(boot.last, !free);
    boot.by = by;
    // (How high it was is let go of quicker, on its own: the boot drops.)
    const close = (left: number) => {
      const k = boot.left > 1e-4 ? clamp(left / boot.left, 0, 1) : 0;
      boot.left = left; gap.x *= k; gap.z *= k; gap.yaw *= k; gap.y *= Math.min(k, Math.exp(-3 * BOOT_CATCH * this.dt));
    };
    const gapped = () => ({ x: want.x + gap.x, y: want.y + gap.y, z: want.z + gap.z, yaw: want.yaw + gap.yaw });
    let at: Footing;
    if (boot.held && by === 'stride' && boot.step === null) {
      // (Where the hips are over the roof. Out of their reach, it has to go, whatever the other boot's doing. A halt
      // or a step round has steps of its own.)
      const hips = this.rig.pelvis.p, hx = root.x + hips.x * cy + hips.z * sy, hz = root.z - hips.x * sy + hips.z * cy;
      if (Math.hypot(boot.held.x - hx, boot.held.z - hz) - Math.hypot(want.x - hx, want.z - hz) > BOOT_STRETCH
        || this.boots[side === 'l' ? 'r' : 'l'].held && Math.hypot(boot.held.x - want.x, boot.held.z - want.z) > BOOT_REACH) {
        lifting(false); boot.step = 0;
      }
    }
    if (boot.step !== null && !free) {
      // A step of its own, to catch up with the gait.
      boot.step = Math.min(1, boot.step + this.dt / BOOT_STEP);
      close(1 - smoothstep(boot.step, 0, 0.9));
      at = gapped(); at.y += BOOT_STEP_LIFT * sin(PI * boot.step);
      if (boot.step >= 1) { boot.step = null; if (lift < BOOT_DOWN) boot.held = { ...at }; }
    } else if (lift < BOOT_DOWN && gap.y < BOOT_LAND && !free) {
      // (Down, it settles the last of the way.)
      boot.held ??= gapped();
      gap.x = gap.z = gap.yaw = 0; gap.y *= Math.exp(-3 * BOOT_CATCH * this.dt);
      at = { ...boot.held, y: want.y + gap.y };
    } else {
      boot.step = null;
      lifting(!free);
      // (Never faster than twice BOOT_CATCH, though: a swing that's all but over when it sets off is done in a frame.)
      close(Math.max(boot.timed && swing !== null ? rest(swing) : 0, boot.left * Math.exp(-BOOT_CATCH * this.dt * (boot.timed ? 2 : 1))));
      at = gapped();
    }
    boot.last = at;
    // (Back into the body's frame, unswivelled.)
    const dx = at.x - root.x, dz = at.z - root.z, bx = dx * cy - dz * sy, bz = dx * sy + dz * cy;
    return { x: bx * cs - bz * ss, y: at.y, z: bz * cs + bx * ss, yaw: angle(at.yaw - this.yaw) };
  }

  private arms(action: {
    g: Gunner; dt: number; scoped: boolean; heavy: boolean; aim: number; sight: number; look: number; kick: number; reload: number; release: number;
    load: number; hit: number; catchStep: number; down: number; remaining: number;
    blade: boolean; raise: number; chop: number;
  }) {
    const { g, dt, scoped, heavy, aim, sight, look, kick, reload, release, load, hit, catchStep, down, remaining, blade, raise, chop } = action;
    const { rig, phase, moving, running, clock } = this;
    const chest = rig.spine_03;
    const swing = sin(TAU * phase - 1) * moving, own = this.walk, walking = moving * (1 - running) * (1 - aim);
    const sway = 0.021 * sin(clock * 2.38 * own.fidget - 0.6) + (0.03 * own.sway + 0.045 * running) * swing + own.muzzle * walking;
    const carry = 1 - aim;
    const tuck = 0.055 * running + (heavy ? 0.028 : 0);
    const frame = rotation(
      0.34 - 0.22 * running + sway - 0.54 * reload - 0.27 * hit - 0.06 * catchStep,
      1.06 + 0.12 * swing - 0.39 * reload,
      -0.09 - 0.38 * reload + 0.09 * swing);
    const grip = new Vector3(-0.33, -0.072 + tuck + 0.045 * swing + 0.13 * reload - own.low * walking,
      0.35 + 0.046 * swing + 0.045 * hit);
    // Raised, the weapon is laid on the line to her from where it's held: first where that is, by the way it points
    // now, then the line from there (in the body's frame, which faces +z), then round to it.
    const held = new Vector3(SIGHT_GRIP[0], SIGHT_GRIP[1] + (scoped ? 0 : IRONS), SIGHT_GRIP[2] - 0.05 * kick);
    const shouldered = new Vector3(-0.227, 0.105, 0.285 - 0.075 * kick);
    const from = (heavy ? shouldered : held).clone()
      .applyQuaternion(rotation(-this.aimPitch, clamp(angle(this.aimYaw - this.yaw), -AIM_REACH, AIM_REACH))).add(chest.p);
    const to = new Vector3(g.at[0] - g.pos[0], g.at[1] - g.pos[1], g.at[2] - g.pos[2])
      .applyAxisAngle(new Vector3(0, 1, 0), -this.yaw).sub(from);
    to.y -= BORE_UP;
    const far = Math.hypot(to.x, to.z);
    if (far > 0.5) {
      const swing = AIM_SWING * dt;
      this.aimYaw += clamp(angle(this.yaw + Math.atan2(to.x, to.z) - this.aimYaw), -swing, swing);
      this.aimPitch += clamp(clamp(Math.atan2(to.y, far), -0.92, 1.08) - this.aimPitch, -swing, swing);
    }
    const bear = clamp(angle(this.aimYaw - this.yaw), -AIM_REACH, AIM_REACH), rise = heavy ? look : this.aimPitch;
    // Follow the armour through a stagger or fall, stabilise against the stride
    // when raised. The arms take the rest of the pitch after the spine bends.
    frame.premultiply(chest.q).slerp(rotation(-rise - 0.12 * kick, bear, -0.025 * kick), aim);
    grip.applyQuaternion(chest.q).lerp(shouldered.applyQuaternion(rotation(-rise * 0.8, bear)), aim).add(chest.p);
    if (sight > 0) {
      // Down the sights: the gun comes up off the hip and in to the centreline, its sights level with the visor,
      // and lies along the line to her, not across the body as a carried gun does.
      frame.slerp(rotation(-rise - 0.05 * kick, bear, SIGHT_ROLL), sight);
      grip.lerp(held.applyQuaternion(rotation(-rise, bear)).add(chest.p), sight);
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
      // Out with the spent one and in with the next: the hand goes from the fore-end to the magazine under the gun,
      // down with it to the pouches at the belt and back up with another, pushes that home, and goes back.
      const below = new Vector3(0, -1, 0).applyQuaternion(chest.q);
      const well = grip.clone().lerp(left, 0.32).addScaledVector(below, 0.1 - 0.05 * pulse(load, 0.5, 0.56, 0.64));
      const away = pulse(load, 0.2, 0.36, 0.52);
      left.lerp(well.lerp(new Vector3(0.3, -0.55, 0.15).applyQuaternion(chest.q).add(chest.p), away), release);
      palm.slerp(rotation(0.3, 0.73, 0.34).multiply(support), release * away);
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
      // (With a blade up over the shoulder the elbows go out and forward: with the hands above them, elbows hung
      // down and back would be pointing the wrong way, and flip over as it came down.)
      if (blade) elbow.lerp(new Vector3(sign * 0.9, -0.15, 0.45).applyQuaternion(chest.q), Math.max(raise, chop));
      solve(rig['upperarm_' + side], rig['lowerarm_' + side], rig['hand_' + side],
        l ? left : grip, elbow, l ? palm : frame.clone().multiply(this.wrist));
    }
  }
}
