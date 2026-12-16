/**
 * A ragdoll for crashes, built the way ragdolls are: a rigid body for each
 * part of her (pelvis, chest, head, upper arms, forearms, thighs, shins,
 * feet), joined at her joints, in a physics engine (Rapier). Each body has a
 * full orientation, so a limb has a twist of its own; knees, elbows and
 * ankles are hinges with a range; hips, shoulders, her waist and her neck
 * are ball-and-socket joints limited about each of their three axes. The
 * ranges are a person's (see JOINTS).
 *
 * Every body's own frame is its part's anatomical one: +x her left (the axis
 * its hinge turns about), +y toward the joint it hangs from (up, standing),
 * +z her front. Standing straight with her arms at her sides, every part's
 * frame lines up with her trunk's, so a joint's angles are simply how far
 * the part's turned from that: about x is bending forward or back, about z
 * out to the side or across, about y its twist.
 *
 * Her parts are solid to each other (capsules), except across a joint. She
 * doesn't bounce, and where she touches there's friction.
 *
 * She's limp: no tuck, no bracing, she tumbles as she's thrown. Her joints
 * always resist a little, as a limp body's do (motors in them, damping), and
 * once she's down her knees and elbows ease nearly straight, so she ends
 * sprawled rather than folded up.
 *
 * No renderer in it: the character reads each part's turn since the crash
 * and turns her bones by it.
 */

import RAPIER from '@dimforge/rapier3d-compat';
import { COLLISION } from './collisionGroups';
import { floorBelow, type Vec3, type World } from './world';

/** Resolves once the physics engine's loaded: wait for it before building a ragdoll. */
/** How much speed (m/s) a part has to lose in a step, against something, to be heard hitting it. */
const IMPACT = 2.2;
export const ragdollReady: Promise<void> = RAPIER.init();

/** The points she's built from, by her joints' names (plus the crown of her head). */
export const RAG_POINTS = [
  'hips', 'chest', 'neck', 'head', 'crown',
  'upperArmL', 'lowerArmL', 'handL', 'middle1L',
  'upperArmR', 'lowerArmR', 'handR', 'middle1R',
  'upperLegL', 'lowerLegL', 'footL', 'toeL',
  'upperLegR', 'lowerLegR', 'footR', 'toeR',
] as const;
export type RagName = (typeof RAG_POINTS)[number];

/** Her parts: the rigid bodies. */
export const RAG_PARTS = [
  'pelvis', 'chest', 'head',
  'upperArmL', 'forearmL', 'upperArmR', 'forearmR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR',
] as const;
export type RagPart = (typeof RAG_PARTS)[number];
export type Quat = [number, number, number, number];

/** Each part's mass (kg), about a body's share. */
const MASS: Record<string, number> = { pelvis: 11, chest: 17, head: 4.5, upperArm: 2, forearm: 1.6, thigh: 7, shin: 3.2, foot: 1 };

/**
 * Her joints' ranges (radians), about each axis of the part's frame from
 * standing straight: x is forward (-) and back (+) for a limb hanging down
 * (so a knee, folding back, is +; an elbow, folding forward, -), z is out
 * to her left (+) or right (-), y the twist. Hinges have x only.
 * Left-side values; the right side's z and y are mirrored.
 */
const JOINTS = {
  waist: { x: [-0.2, 0.6], y: [-0.3, 0.3], z: [-0.3, 0.3] },
  neck: { x: [-0.5, 0.6], y: [-0.7, 0.7], z: [-0.4, 0.4] },
  // Arms: forward and up overhead, a little behind; out to the side and up, a little across; a twist.
  shoulder: { x: [-2.8, 0.7], y: [-1.2, 1.2], z: [-0.4, 2.4] },
  elbow: { x: [-2.5, 0] },
  // Thighs: forward 120°, back 20°; out 40°, across 12°; a twist of 30°.
  hip: { x: [-2.1, 0.35], y: [-0.5, 0.5], z: [-0.2, 0.7] },
  knee: { x: [0, 2.4] },
  // Feet: toes up 25°, pointed 50°.
  ankle: { x: [-0.45, 0.9] },
} as const;

const TONE = 12;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
/** a with its part along the unit vector n taken off, made unit. */
const square = (a: Vec3, n: Vec3): Vec3 => { const k = dot(a, n); return unit([a[0] - n[0] * k, a[1] - n[1] * k, a[2] - n[2] * k]); };

/** v turned by the shortest turn that takes direction a to direction b (unit vectors). */
export function carried(a: Vec3, b: Vec3, v: Vec3): Vec3 {
  const c = dot(a, b);
  if (c > 0.99999) return v;
  let k = cross(a, b), s = len(k);
  if (s < 1e-5) { k = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])); s = 0; } else k = [k[0] / s, k[1] / s, k[2] / s];
  const kv = cross(k, v), kd = dot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
}

/** The turn whose axes are x, y, z (unit, square to each other, right-handed). */
function frameQuat(x: Vec3, y: Vec3, z: Vec3): Quat {
  const t = x[0] + y[1] + z[2];
  let q: Quat;
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4]; }
  else if (x[0] > y[1] && x[0] > z[2]) { const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2; q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; }
  else if (y[1] > z[2]) { const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2; q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; }
  else { const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2; q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s]; }
  const l = Math.hypot(...q);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
const qmul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qinv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const qrot = (q: Quat, v: Vec3): Vec3 => {
  const u: Vec3 = [q[0], q[1], q[2]], t = cross(u, v), tt = cross(u, t);
  return [v[0] + 2 * (q[3] * t[0] + tt[0]), v[1] + 2 * (q[3] * t[1] + tt[1]), v[2] + 2 * (q[3] * t[2] + tt[2])];
};

/** The engine's own joint set, for what its typed joints don't offer for every kind (limits and motors about any axis). */
interface RawJoints { jointSetLimits(h: number, axis: number, lo: number, hi: number): void; jointConfigureMotorPosition(h: number, axis: number, target: number, stiffness: number, damping: number): void }
const raw = (j: RAPIER.ImpulseJoint) => (j as unknown as { rawSet: RawJoints }).rawSet;
const motor = (j: RAPIER.ImpulseJoint, axis: number, target: number, stiffness: number, damping: number) => raw(j).jointConfigureMotorPosition(j.handle, axis, target, stiffness, damping);
interface Hinge { joint: RAPIER.RevoluteImpulseJoint; kind: 'elbow' | 'knee' | 'ankle' }
interface Ball { joint: RAPIER.SphericalImpulseJoint; kind: 'waist' | 'neck' | 'shoulder' | 'hip' }

export class Ragdoll {
  /** Loose objects released with the body fall against the same scenery. */
  readonly rapier: RAPIER.World;
  private body = {} as Record<RagPart, RAPIER.RigidBody>;
  /** Whether the physics world is hers alone (to free when she's done with it). */
  private owned = true;
  /** Each part's turn when she was built (its anatomical frame then). */
  private q0 = {} as Record<RagPart, Quat>;
  /** Each of her points: the part it rides on, and where on it. */
  private at = {} as Record<RagName, { part: RagPart; local: Vec3 }>;
  private hinges: Hinge[] = [];
  private balls: Ball[] = [];
  private mine = new Set<number>();
  private cache: Record<RagName, { p: Vec3 }> | null = null;
  /** How long since the hit (s), and since she last touched anything. */
  private age = 0;
  private sinceTouch = 9;
  private limpFor = 0;
  private dragging = false;
  private touching = false;
  private carrier?: RAPIER.RigidBody;
  private tick = 0;
  private was = {} as Partial<Record<RagPart, Quat>>;
  private wasAt: Vec3 | null = null;
  /**
   * What she hit in the last step: for each part that lost more than IMPACT
   * m/s of its speed in it while touching anything but herself, where, and how
   * much it lost (for the sound of it). A part that's just hit something is
   * quiet for a moment after, so rolling or sliding along isn't a clatter.
   */
  impacts: { at: Vec3; part: RagPart; loss: number }[] = [];
  private quietUntil = {} as Partial<Record<RagPart, number>>;
  private lastSpeed = {} as Partial<Record<RagPart, number>>;
  /** What her muscles were last set to (so they're only set again when it's changed). */
  private set = { easing: -1 };

  /**
   * Built from where her joints are (world), all moving at vel (m/s) and
   * turning about her hips at spin (radians a second about each axis): the
   * tumble she goes into. Bone lengths come from the pose. Scale adjusts
   * the thickness of the colliders for larger rigs.
   */
  constructor(world: World, at: Record<RagName, Vec3>, vel: Vec3, frame: number, spin: Vec3 = [0, 0, 0], scale = 1) {
    // (Where the buildings' walls are in the physics already (solid.ts), she tumbles in that world, against them.)
    const shared = world.solid?.rapier;
    this.owned = !shared;
    const R = (this.rapier = shared ?? new RAPIER.World({ x: 0, y: -9.81, z: 0 }));
    R.timestep = frame;
    R.integrationParameters.numSolverIterations = 8;

    // What she can hit: the ground and the blocks.
    const still = (hx: number, hy: number, hz: number, x: number, y: number, z: number) =>
      R.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z)
        .setCollisionGroups(COLLISION.building).setFriction(0.8).setRestitution(0));
    if (world.bottom === undefined && !shared) still(1e5, 10, 1e5, 0, -10, 0);
    // (Only what's near enough to reach: she doesn't tumble more than a few hundred metres.)
    const c0 = at.hips, REACH = 400;
    if (!shared) for (const b of world.blocks) if (b.min[0] < c0[0] + REACH && b.max[0] > c0[0] - REACH && b.min[2] < c0[2] + REACH && b.max[2] > c0[2] - REACH) still((b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2, (b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);

    // (Started clear of the floor under her: built with a foot or a hand in it, the engine would throw her out of it, and up.)
    {
      const floor = floorBelow(world, at.hips[0], at.hips[1] + 1, at.hips[2]);
      const low = Math.min(...RAG_POINTS.map((n) => at[n][1])) - 0.07 * scale - floor;
      if (low < 0) at = Object.fromEntries(RAG_POINTS.map((n) => [n, [at[n][0], at[n][1] - low, at[n][2]] as Vec3])) as Record<RagName, Vec3>;
    }
    // Her trunk's frame, and each part's from it.
    const up = unit(sub(at.chest, at.hips));
    const l0 = sub(at.upperArmL, at.upperArmR), l1 = sub(at.upperLegL, at.upperLegR);
    const left = square([l0[0] + l1[0], l0[1] + l1[1], l0[2] + l1[2]], up);
    const front = cross(left, up), down: Vec3 = [-up[0], -up[1], -up[2]];
    /** A limb's two bones' frames: the hinge between them is its x. If it's bent as she's found, that's the axis it's bent about; straight, her left carried round with the limb from hanging down. */
    const limb = (a: Vec3, b: Vec3, c: Vec3, foldsBack: boolean): [Quat, Quat, Vec3] => {
      const upper = unit(sub(b, a)), lower = unit(sub(c, b));
      const usual = carried(down, upper, left), bend = cross(upper, lower), bent = len(bend), sign = foldsBack ? 1 : -1;
      const about: Vec3 = [(bend[0] * sign) / (bent || 1), (bend[1] * sign) / (bent || 1), (bend[2] * sign) / (bent || 1)];
      const k = dot(about, usual) > -0.2 ? Math.min(1, bent / 0.3) : 0;
      const x = square([usual[0] * (1 - k) + about[0] * k, usual[1] * (1 - k) + about[1] * k, usual[2] * (1 - k) + about[2] * k], upper);
      const y1: Vec3 = [-upper[0], -upper[1], -upper[2]];
      // (The lower bone's own, about the same hinge as near as it lies.)
      const y2: Vec3 = [-lower[0], -lower[1], -lower[2]], x2 = square(x, y2);
      return [frameQuat(x, y1, cross(x, y1)), frameQuat(x2, y2, cross(x2, y2)), x2];
    };
    const trunk = frameQuat(left, up, front);
    const headUp = unit(sub(at.crown, at.neck)), headLeft = square(left, headUp);

    /** A body for a part: at `origin`, turned to its frame q, moving as the whole of her is. */
    const make = (part: RagPart, origin: Vec3, q: Quat, centre: Vec3) => {
      const v = cross(spin, sub(centre, at.hips));
      const b = R.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(origin[0], origin[1], origin[2]).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] })
        .setLinvel(vel[0] + v[0], vel[1] + v[1], vel[2] + v[2]).setAngvel({ x: spin[0], y: spin[1], z: spin[2] })
        .setLinearDamping(0.05).setAngularDamping(0.6).setCcdEnabled(true));
      this.body[part] = b; this.q0[part] = q;
      return b;
    };
    /** A capsule on a body, from one point to another (in the body's own frame), of a mass. */
    const capsule = (b: RAPIER.RigidBody, p: Vec3, q: Vec3, r: number, mass: number) => {
      const d = sub(q, p), l = len(d), c = mid(p, q);
      // (Rapier's capsules lie along y: turned to lie along d.)
      const y: Vec3 = l > 1e-6 ? [d[0] / l, d[1] / l, d[2] / l] : [0, 1, 0];
      const x = square(Math.abs(y[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], y), rot = frameQuat(x, y, cross(x, y));
      const col = R.createCollider(RAPIER.ColliderDesc.capsule(Math.max(0.005, l / 2), r)
        .setTranslation(c[0], c[1], c[2]).setRotation({ x: rot[0], y: rot[1], z: rot[2], w: rot[3] })
        .setCollisionGroups(COLLISION.body).setMass(mass).setFriction(0.8).setRestitution(0), b);
      this.mine.add(col.handle);
    };
    /** A world point in a body's own frame. */
    const into = (part: RagPart, origin: Vec3, p: Vec3): Vec3 => qrot(qinv(this.q0[part]), sub(p, origin));
    const ride = (n: RagName, part: RagPart, origin: Vec3) => { this.at[n] = { part, local: into(part, origin, at[n]) }; };

    // Her trunk: a pelvis and a chest, jointed at her waist; her head on her neck.
    const hipGap = len(l1), shoulderGap = len(l0);
    const pelvis = make('pelvis', at.hips, trunk, mid(at.hips, at.chest));
    capsule(pelvis, [0, 0, 0], into('pelvis', at.hips, at.chest), 0.11 * scale, MASS.pelvis * 0.5);
    capsule(pelvis, into('pelvis', at.hips, at.upperLegL), into('pelvis', at.hips, at.upperLegR), 0.1 * scale, MASS.pelvis * 0.5);
    const chest = make('chest', at.chest, trunk, mid(at.chest, at.neck));
    capsule(chest, [0, 0, 0], into('chest', at.chest, at.neck), 0.115 * scale, MASS.chest * 0.5);
    {
      // (Across her shoulders, just inside the joints.)
      const a = into('chest', at.chest, at.upperArmL), b = into('chest', at.chest, at.upperArmR), k = Math.max(0, 1 - 0.14 * scale / shoulderGap) / 2;
      capsule(chest, [a[0] * (0.5 + k) + b[0] * (0.5 - k), a[1] - 0.03 * scale, a[2]], [b[0] * (0.5 + k) + a[0] * (0.5 - k), b[1] - 0.03 * scale, b[2]], 0.09 * scale, MASS.chest * 0.5);
    }
    const head = make('head', at.neck, frameQuat(headLeft, headUp, cross(headLeft, headUp)), at.head);
    {
      const h = into('head', at.neck, at.head), c = into('head', at.neck, at.crown);
      capsule(head, h, mid(h, c), Math.max(0.09 * scale, len(sub(c, h)) * 0.55), MASS.head);
    }
    for (const n of ['hips', 'upperLegL', 'upperLegR'] as const) ride(n, 'pelvis', at.hips);
    for (const n of ['chest', 'neck', 'upperArmL', 'upperArmR'] as const) ride(n, 'chest', at.chest);
    for (const n of ['head', 'crown'] as const) ride(n, 'head', at.neck);

    /** A joint between two parts at a world point: a hinge about their shared x, or a ball. No touching between the two it joins. */
    const join = <K extends 'hinge' | 'ball'>(type: K, a: RagPart, b: RagPart, p: Vec3): K extends 'hinge' ? RAPIER.RevoluteImpulseJoint : RAPIER.SphericalImpulseJoint => {
      const pa = this.body[a].translation(), pb = this.body[b].translation();
      const l1 = qrot(qinv(this.q0[a]), sub(p, [pa.x, pa.y, pa.z])), l2 = qrot(qinv(this.q0[b]), sub(p, [pb.x, pb.y, pb.z]));
      const a1 = { x: l1[0], y: l1[1], z: l1[2] }, a2 = { x: l2[0], y: l2[1], z: l2[2] };
      const data = type === 'hinge' ? RAPIER.JointData.revolute(a1, a2, { x: 1, y: 0, z: 0 }) : RAPIER.JointData.spherical(a1, a2);
      const j = R.createImpulseJoint(data, this.body[a], this.body[b], true);
      j.setContactsEnabled(false);
      return j as never;
    };
    this.balls.push({ joint: join('ball', 'pelvis', 'chest', at.chest), kind: 'waist' }, { joint: join('ball', 'chest', 'head', at.neck), kind: 'neck' });

    // Her limbs.
    for (const s of ['L', 'R'] as const) {
      const [qu, qf] = limb(at[`upperArm${s}`], at[`lowerArm${s}`], at[`hand${s}`], false);
      const upper = make(`upperArm${s}`, at[`upperArm${s}`], qu, mid(at[`upperArm${s}`], at[`lowerArm${s}`]));
      capsule(upper, [0, 0, 0], into(`upperArm${s}`, at[`upperArm${s}`], at[`lowerArm${s}`]), 0.048 * scale, MASS.upperArm);
      const fore = make(`forearm${s}`, at[`lowerArm${s}`], qf, mid(at[`lowerArm${s}`], at[`hand${s}`]));
      // (Her forearm and hand as one: to her fingers' roots.)
      capsule(fore, [0, 0, 0], into(`forearm${s}`, at[`lowerArm${s}`], at[`middle1${s}`]), 0.042 * scale, MASS.forearm);
      ride(`lowerArm${s}`, `upperArm${s}`, at[`upperArm${s}`]);
      ride(`hand${s}`, `forearm${s}`, at[`lowerArm${s}`]); ride(`middle1${s}`, `forearm${s}`, at[`lowerArm${s}`]);
      this.balls.push({ joint: join('ball', 'chest', `upperArm${s}`, at[`upperArm${s}`]), kind: 'shoulder' });
      this.hinges.push({ joint: join('hinge', `upperArm${s}`, `forearm${s}`, at[`lowerArm${s}`]), kind: 'elbow' });

      const [qt, qs, kneeAxis] = limb(at[`upperLeg${s}`], at[`lowerLeg${s}`], at[`foot${s}`], true);
      const thigh = make(`thigh${s}`, at[`upperLeg${s}`], qt, mid(at[`upperLeg${s}`], at[`lowerLeg${s}`]));
      // (No thicker than leaves her thighs clear of each other at the hips.)
      capsule(thigh, [0, 0, 0], into(`thigh${s}`, at[`upperLeg${s}`], at[`lowerLeg${s}`]), Math.min(0.07 * scale, hipGap * 0.42), MASS.thigh);
      const shin = make(`shin${s}`, at[`lowerLeg${s}`], qs, mid(at[`lowerLeg${s}`], at[`foot${s}`]));
      capsule(shin, [0, 0, 0], into(`shin${s}`, at[`lowerLeg${s}`], at[`foot${s}`]), 0.055 * scale, MASS.shin);
      // Her foot: toes along its z, hinged at the ankle about the knee's axis.
      const toes = unit(sub(at[`toe${s}`], at[`foot${s}`])), fx = square(kneeAxis, toes);
      const foot = make(`foot${s}`, at[`foot${s}`], frameQuat(fx, cross(toes, fx), toes), mid(at[`foot${s}`], at[`toe${s}`]));
      capsule(foot, [0, 0, 0], into(`foot${s}`, at[`foot${s}`], at[`toe${s}`]), 0.05 * scale, MASS.foot);
      ride(`lowerLeg${s}`, `thigh${s}`, at[`upperLeg${s}`]); ride(`foot${s}`, `shin${s}`, at[`lowerLeg${s}`]); ride(`toe${s}`, `foot${s}`, at[`foot${s}`]);
      this.balls.push({ joint: join('ball', 'pelvis', `thigh${s}`, at[`upperLeg${s}`]), kind: 'hip' });
      this.hinges.push({ joint: join('hinge', `thigh${s}`, `shin${s}`, at[`lowerLeg${s}`]), kind: 'knee' }, { joint: join('hinge', `shin${s}`, `foot${s}`, at[`foot${s}`]), kind: 'ankle' });
    }

    // Their ranges. (A ball's, about each of its axes; the right side's out-and-across and twist mirrored.)
    const limit = (j: RAPIER.ImpulseJoint, axis: number, lo: number, hi: number) => raw(j).jointSetLimits(j.handle, axis, lo, hi);
    for (const h of this.hinges) limit(h.joint, RAPIER.JointAxis.AngX, JOINTS[h.kind].x[0], JOINTS[h.kind].x[1]);
    this.balls.forEach((b, i) => {
      const r = JOINTS[b.kind], right = (b.kind === 'shoulder' || b.kind === 'hip') && this.sideOf(i) === 'R';
      limit(b.joint, RAPIER.JointAxis.AngX, r.x[0], r.x[1]);
      limit(b.joint, RAPIER.JointAxis.AngY, right ? -r.y[1] : r.y[0], right ? -r.y[0] : r.y[1]);
      limit(b.joint, RAPIER.JointAxis.AngZ, right ? -r.z[1] : r.z[0], right ? -r.z[0] : r.z[1]);
    });
    this.muscles();
  }

  /** Which side a ball joint is on (they're made waist, neck, then left shoulder, left hip, right shoulder, right hip). */
  private sideOf(i: number): 'L' | 'R' { return i < 4 ? 'L' : 'R'; }

  /** Pad the contact with scenery without changing the mass or pushing joints apart. */
  armor(point: RagName, radius: number) {
    const { part, local } = this.at[point];
    const shape = RAPIER.ColliderDesc.ball(radius).setTranslation(...local)
      .setMass(0).setFriction(0.8).setCollisionGroups(COLLISION.armor);
    this.mine.add(this.rapier.createCollider(shape, this.body[part]).handle);
  }

  /** Let a limb move independently of the initial motion of the whole body. */
  impulse(part: RagPart, [x, y, z]: Vec3) {
    this.body[part].applyImpulse({ x, y, z }, true);
  }

  step(frame: number) {
    this.beforeStep(frame);
    this.rapier.step();
    this.afterStep();
  }

  /** All the bodies in the city share one physics clock. On the block map each has its own world. */
  static stepAll(frame: number, dolls: readonly Ragdoll[], city?: RAPIER.World) {
    if (dolls.length === 0) {
      // A kinematic body still needs its step when nobody is tumbling.
      if (city?.bodies.len()) { city.timestep = frame; city.step(); }
      return;
    }
    if (dolls.length === 1) return dolls[0].step(frame);
    const worlds = new Set<RAPIER.World>();
    for (const doll of dolls) {
      doll.beforeStep(frame);
      worlds.add(doll.rapier);
    }
    for (const world of worlds) world.step();
    for (const doll of dolls) doll.afterStep();
  }

  private beforeStep(frame: number) {
    this.shape(frame);
    this.rapier.timestep = frame;
    // (Where every part was before the step: she's drawn between that and now, like everything else.)
    for (const k in this.body) {
      const b = this.body[k as RagPart], r = b.rotation(), w = this.was[k as RagPart] ?? (this.was[k as RagPart] = [0, 0, 0, 1]);
      w[0] = r.x; w[1] = r.y; w[2] = r.z; w[3] = r.w;
    }
    const t = this.body.pelvis.translation();
    this.wasAt = [t.x, t.y, t.z];
  }

  private afterStep() {
    this.cache = null;
    this.listenForImpacts();
  }

  private listenForImpacts() {
    this.impacts.length = 0;
    for (const part of RAG_PARTS) {
      const b = this.body[part], v = b.linvel(), speed = Math.hypot(v.x, v.y, v.z);
      const before = this.lastSpeed[part] ?? speed, loss = before - speed;
      this.lastSpeed[part] = speed;
      if (loss < IMPACT || this.age < (this.quietUntil[part] ?? 0)) continue;
      let against = false;
      for (let i = 0; i < b.numColliders() && !against; i++) this.rapier.contactPairsWith(b.collider(i), (other) => { if (!this.mine.has(other.handle)) against = true; });
      if (!against) continue;
      const t = b.translation();
      this.impacts.push({ at: [t.x, t.y, t.z], part, loss });
      this.quietUntil[part] = this.age + 0.15;
    }
  }

  /** Whether she's touching anything, and her joints set to suit (limp, easing straight once she's down). */
  private shape(dt: number) {
    this.age += dt;
    // (Whether she's touching anything but herself: asked every other step, which is often enough.)
    let touching = this.touching;
    if (this.tick++ % 2 === 0) {
      touching = false;
      this.carrier = undefined;
      for (const part of RAG_PARTS) {
        const b = this.body[part];
        for (let i = 0; i < b.numColliders() && !touching; i++) this.rapier.contactPairsWith(b.collider(i), other => {
          if (this.mine.has(other.handle)) return;
          touching = true;
          const body = other.parent();
          if (body?.isKinematic()) this.carrier = body;
        });
        if (touching) break;
      }
      this.touching = touching;
    }
    this.sinceTouch = touching ? 0 : this.sinceTouch + dt;
    // Extra drag on rough ground would pull her off a moving surface.
    const drag = touching && !this.carrier;
    if (drag !== this.dragging) { this.dragging = drag; for (const part of RAG_PARTS) this.body[part].setLinearDamping(drag ? 0.9 : 0.05); }
    this.limpFor = this.sinceTouch < 0.5 ? this.limpFor + dt : 0;
    this.muscles();
  }

  /**
   * Her joints, as motors: always resisting turning a little (her tone), and
   * on the ground, for a couple of seconds, her knees and elbows easing
   * nearly straight, so she ends sprawled and not folded up; then she's
   * simply limp.
   */
  private muscles() {
    const easing = Math.max(0, 1 - this.limpFor / 2.5) * (this.sinceTouch < 0.5 ? 1 : 0);
    // (Setting a motor wakes the bodies it joins: left alone unless it's really changed, she can come to rest and sleep.)
    if (Math.abs(easing - this.set.easing) < 0.01 && !(easing === 0 && this.set.easing !== 0)) return;
    this.set = { easing };
    for (const { joint, kind } of this.hinges) {
      const ease = kind === 'ankle' ? 0 : 14 * easing;
      motor(joint, RAPIER.JointAxis.AngX, ease > 1e-6 ? (kind === 'knee' ? 0.15 : -0.25) : 0, ease, TONE);
    }
    for (const { joint } of this.balls) for (const axis of [RAPIER.JointAxis.AngX, RAPIER.JointAxis.AngY, RAPIER.JointAxis.AngZ]) motor(joint, axis, 0, 0, TONE);
  }

  /** Where each of her points is now (world). */
  get points(): Record<RagName, { p: Vec3 }> {
    if (this.cache) return this.cache;
    const out = {} as Record<RagName, { p: Vec3 }>;
    for (const n of RAG_POINTS) {
      const { part, local } = this.at[n], b = this.body[part], t = b.translation(), r = b.rotation();
      const w = qrot([r.x, r.y, r.z, r.w], local);
      out[n] = { p: [t.x + w[0], t.y + w[1], t.z + w[2]] };
    }
    return (this.cache = out);
  }

  /** A part's turn now, and how it's turned since she was built (world: apply it to how a bone was turned then). */
  turn(part: RagPart): Quat { const r = this.body[part].rotation(); return [r.x, r.y, r.z, r.w]; }
  turned(part: RagPart): Quat { return qmul(this.turn(part), qinv(this.q0[part])); }

  /** Which way a knee faces (the side its shin can't fold to), and which way the point of an elbow faces. World, unit. */
  kneeFront(s: 'L' | 'R'): Vec3 { return qrot(this.turn(`thigh${s}`), [0, 0, 1]); }
  elbowBack(s: 'L' | 'R'): Vec3 { return qrot(this.turn(`upperArm${s}`), [0, 0, -1]); }

  /** Where it is (its hips), its centre of mass, and how fast it's still moving (m/s; its fastest part; 0 once it's come to rest). */
  /** A part's turn since the crash, drawn a share `a` of the way from the step before to the last one. */
  turnedAt(part: RagPart, a: number): Quat {
    const w = this.was[part], n = this.turn(part);
    if (!w || a >= 1) return this.turned(part);
    // (Short way round, then a straight blend: a 120th of a second's turn is too small to need a slerp.)
    const s = w[0] * n[0] + w[1] * n[1] + w[2] * n[2] + w[3] * n[3] < 0 ? -1 : 1, b = 1 - a;
    const q: Quat = [w[0] * b + n[0] * a * s, w[1] * b + n[1] * a * s, w[2] * b + n[2] * a * s, w[3] * b + n[3] * a * s];
    const l = Math.hypot(...q) || 1;
    return qmul([q[0] / l, q[1] / l, q[2] / l, q[3] / l], qinv(this.q0[part]));
  }
  /** The hips, drawn the same way. */
  centreAt(a: number): Vec3 {
    const n = this.centre, w = this.wasAt;
    return w ? [w[0] + (n[0] - w[0]) * a, w[1] + (n[1] - w[1]) * a, w[2] + (n[2] - w[2]) * a] : n;
  }
  get centre(): Vec3 { const t = this.body.pelvis.translation(); return [t.x, t.y, t.z]; }
  /** A building can be a contact pair even in open air inside it.
   * Require a contact point with scenery, including at rest. */
  get touchingScenery() {
    if (!this.touching) return false;
    let contact = false;
    for (const part of RAG_PARTS) {
      const b = this.body[part];
      for (let i = 0; i < b.numColliders(); i++) {
        const collider = b.collider(i);
        this.rapier.contactPairsWith(collider, other => {
          if (contact || other.parent()?.isDynamic()) return;
          this.rapier.contactPair(collider, other, m => { if (m.numContacts()) contact = true; });
        });
        if (contact) return true;
      }
    }
    return false;
  }
  get middle(): Vec3 {
    let m = 0; const c: Vec3 = [0, 0, 0];
    for (const part of RAG_PARTS) { const b = this.body[part], k = b.mass(), w = b.worldCom(); m += k; c[0] += w.x * k; c[1] += w.y * k; c[2] += w.z * k; }
    return [c[0] / m, c[1] / m, c[2] / m];
  }
  speed(_frame?: number) {
    let most = 0;
    // A resting ragdoll can still be travelling at the whale's full speed.
    const carrier = this.carrier?.isValid() ? this.carrier : undefined;
    for (const part of RAG_PARTS) {
      const b = this.body[part];
      if (b.isSleeping()) continue;
      const v = b.linvel(), w = b.angvel();
      const ride = carrier?.velocityAtPoint(b.translation());
      if (ride) { v.x -= ride.x; v.y -= ride.y; v.z -= ride.z; }
      most = Math.max(most, Math.hypot(v.x, v.y, v.z) + 0.3 * Math.hypot(w.x, w.y, w.z));
    }
    return most;
  }

  /** Done with: the engine's memory given back. */
  dispose() {
    if (this.owned) return this.rapier.free();
    // (In the buildings' world: only her own parts go, and what joins them with them.)
    for (const b of Object.values(this.body)) this.rapier.removeRigidBody(b);
  }
}

/**
 * A throwaway fall, run once while the game loads: the engine's code is
 * compiled and warm by the time she first crashes, instead of on that frame.
 */
export function warmRagdoll() {
  const p: Partial<Record<RagName, Vec3>> = { hips: [0, 3, 0], chest: [0, 3.3, 0], neck: [0, 3.5, 0], head: [0, 3.6, 0], crown: [0, 3.75, 0] };
  for (const [s, x] of [['L', 1], ['R', -1]] as const) {
    p[`upperArm${s}`] = [0.18 * x, 3.45, 0]; p[`lowerArm${s}`] = [0.45 * x, 3.45, -0.02]; p[`hand${s}`] = [0.7 * x, 3.45, 0]; p[`middle1${s}`] = [0.78 * x, 3.45, 0];
    p[`upperLeg${s}`] = [0.1 * x, 2.95, 0]; p[`lowerLeg${s}`] = [0.1 * x, 2.52, 0.02]; p[`foot${s}`] = [0.1 * x, 2.1, 0]; p[`toe${s}`] = [0.1 * x, 2.07, 0.14];
  }
  const r = new Ragdoll({ blocks: [], updrafts: [] } as unknown as World, p as Record<RagName, Vec3>, [6, 0, 3], 1 / 120, [2, 0, 1]);
  for (let i = 0; i < 240; i++) { r.step(1 / 120); r.turnedAt('pelvis', 0.5); r.centreAt(0.5); }
  r.dispose();
}
