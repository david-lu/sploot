/**
 * A ragdoll for crashes: the body as points (her joints) held together by
 * sticks (her bones, and braces across her trunk so it keeps its shape),
 * stepped with Verlet integration: gravity, a little air drag, then the
 * sticks and her joints' limits satisfied and the points pushed out of the
 * ground and the blocks a few times over. Every correction between her own
 * points is equal and opposite, shared by their masses (a heavy trunk, light
 * hands and feet), so nothing she does to herself moves her as a whole or
 * adds energy: she can't twitch herself across the ground. Her joints resist
 * being moved, as a limp body's do (damped, not floppy), and where she
 * touches, friction goes by how hard she's pressed there. Her limbs and
 * trunk are solid to each other (capsules round her bones), so nothing of
 * her passes through the rest of her.
 *
 * And a fall has a shape, as a person's does, because she isn't a sack: for
 * a moment after the hit she's flung loose; then she tucks (knees to her
 * chest, heels in, forearms up round her head) while she's tumbling fast or
 * about to hit the ground, which is what rolls her and keeps her head off
 * it; as she slows she lets go, and ends sprawled and limp. The tuck is
 * muscles: pulls between pairs of her own points, equal and opposite like
 * everything else here. No renderer in it: the character reads the points
 * and turns her bones to them.
 */

import { floorBelow, type Vec3, type World } from './world';

export interface RagPoint { p: Vec3; prev: Vec3; r: number; /** One over its mass. */ w: number; /** How hard it was pressed into a surface this step (m), and that surface's normal. */ press: number; n: Vec3 }

/** The points, by her joints' names (plus the crown of her head). */
export const RAG_POINTS = [
  'hips', 'chest', 'neck', 'head', 'crown',
  'upperArmL', 'lowerArmL', 'handL', 'middle1L',
  'upperArmR', 'lowerArmR', 'handR', 'middle1R',
  'upperLegL', 'lowerLegL', 'footL', 'toeL',
  'upperLegR', 'lowerLegR', 'footR', 'toeR',
] as const;
export type RagName = (typeof RAG_POINTS)[number];

/** The bones (held at their length). */
const BONES: [RagName, RagName][] = [
  ['hips', 'chest'], ['chest', 'neck'], ['neck', 'head'], ['head', 'crown'],
  ...(['L', 'R'] as const).flatMap((s) => [
    ['chest', `upperArm${s}`], [`upperArm${s}`, `lowerArm${s}`], [`lowerArm${s}`, `hand${s}`], [`hand${s}`, `middle1${s}`],
    ['hips', `upperLeg${s}`], [`upperLeg${s}`, `lowerLeg${s}`], [`lowerLeg${s}`, `foot${s}`], [`foot${s}`, `toe${s}`],
  ] as [RagName, RagName][]),
];

/** Braces: the trunk held as a box (shoulders, hips and the chest between), the head kept on the shoulders. */
const BRACES: [RagName, RagName][] = [
  ['upperArmL', 'upperArmR'], ['upperLegL', 'upperLegR'],
  ['upperArmL', 'upperLegL'], ['upperArmR', 'upperLegR'], ['upperArmL', 'upperLegR'], ['upperArmR', 'upperLegL'],
  ['chest', 'upperLegL'], ['chest', 'upperLegR'], ['hips', 'upperArmL'], ['hips', 'upperArmR'],
  ['neck', 'upperArmL'], ['neck', 'upperArmR'], ['crown', 'upperArmL'], ['crown', 'upperArmR'], ['crown', 'chest'],
  ['hips', 'neck'],
];

/** Limbs that mustn't fold flat (an elbow or knee bent right back on itself): kept at least this share of their full reach. */
const REACH: [RagName, RagName, number][] = [
  ['upperArmL', 'handL', 0.35], ['upperArmR', 'handR', 0.35],
  ['upperLegL', 'footL', 0.45], ['upperLegR', 'footR', 0.45],
  ['lowerLegL', 'toeL', 0.6], ['lowerLegR', 'toeR', 0.6],
];

/**
 * The solid parts of her: a capsule round each bone (its radius, m), and her
 * trunk as three (down each side, and her spine).
 */
const SOLIDS: [RagName, RagName, number][] = [
  ['hips', 'chest', 0.125], ['upperLegL', 'upperArmL', 0.09], ['upperLegR', 'upperArmR', 0.09], ['head', 'crown', 0.105],
  ...(['L', 'R'] as const).flatMap((s) => [
    [`upperArm${s}`, `lowerArm${s}`, 0.05], [`lowerArm${s}`, `hand${s}`, 0.042], [`hand${s}`, `middle1${s}`, 0.035],
    [`upperLeg${s}`, `lowerLeg${s}`, 0.068], [`lowerLeg${s}`, `foot${s}`, 0.055], [`foot${s}`, `toe${s}`, 0.045],
  ] as [RagName, RagName, number][]),
];
/** Pairs of those that sit against each other anyway (a limb and the trunk it grows from), left alone. */
const JOINED = (a: [RagName, RagName, number], b: [RagName, RagName, number]) => {
  if (a[0] === b[0] || a[0] === b[1] || a[1] === b[0] || a[1] === b[1]) return true;
  const trunk = (x: [RagName, RagName, number]) => x[0] === 'hips' || x[1].startsWith('upperArm') && x[0].startsWith('upperLeg');
  const root = (x: [RagName, RagName, number]) => x[0].startsWith('upperLeg') || x[0].startsWith('upperArm');
  return (trunk(a) && (trunk(b) || root(b))) || (trunk(b) && root(a)) || (a[0] === 'head' && trunk(b)) || (b[0] === 'head' && trunk(a));
};
/**
 * The tuck: pairs of her points her muscles draw together (to this far
 * apart, m), and how hard (the share of what's left closed each step, at a
 * full tuck). Knees to chest, heels to her seat, hands to her head, elbows
 * in front of her chest.
 */
const TUCK: [RagName, RagName, number, number][] = (['L', 'R'] as const).flatMap((s) => [
  ['chest', `lowerLeg${s}`, 0.3, 0.05], ['hips', `foot${s}`, 0.36, 0.04],
  ['head', `hand${s}`, 0.17, 0.06], ['chest', `lowerArm${s}`, 0.24, 0.05],
] as [RagName, RagName, number, number][]);

/** Each point's mass (kg, roughly a body's share: trunk heavy, hands and feet light). */
const MASS: Record<string, number> = {
  hips: 13, chest: 15, neck: 3, head: 3.5, crown: 1.5,
  upperArm: 3.5, lowerArm: 1.8, hand: 0.8, middle1: 0.4,
  upperLeg: 7, lowerLeg: 4.5, foot: 1.6, toe: 0.6,
};
/**
 * Joints that resist moving (pairs either side of a joint; the share of the
 * rate they're closing or opening at that's taken off each step): a limp
 * body's passive stiffness, so limbs swing and settle and don't whip.
 */
const TONE: [RagName, RagName, number][] = [
  ...(['L', 'R'] as const).flatMap((s) => [
    [`upperLeg${s}`, `foot${s}`, 0.1], [`lowerLeg${s}`, `toe${s}`, 0.15], ['hips', `lowerLeg${s}`, 0.08], ['chest', `lowerLeg${s}`, 0.06],
    [`upperArm${s}`, `hand${s}`, 0.1], [`lowerArm${s}`, `middle1${s}`, 0.2], ['chest', `lowerArm${s}`, 0.08], ['hips', `lowerArm${s}`, 0.05],
  ] as [RagName, RagName, number][]),
  ['lowerLegL', 'lowerLegR', 0.05], ['chest', 'head', 0.15], ['lowerArmL', 'lowerArmR', 0.03],
];

const G = 9.81;
const SUBSTEPS = 2;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** v turned by the shortest turn that takes direction a to direction b (unit vectors). */
export function carried(a: Vec3, b: Vec3, v: Vec3): Vec3 {
  const c = dot(a, b);
  if (c > 0.99999) return v;
  // (Opposite: half a turn about any axis square to a; about v's own part square to a keeps it simplest.)
  let k = cross(a, b), s = len(k);
  if (s < 1e-5) { k = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])); s = 0; } else k = [k[0] / s, k[1] / s, k[2] / s];
  const kv = cross(k, v), kd = dot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
}
const move = (pt: RagPoint, d: Vec3, k: number) => { pt.p[0] += d[0] * k; pt.p[1] += d[1] * k; pt.p[2] += d[2] * k; };

export class Ragdoll {
  readonly points: Record<RagName, RagPoint>;
  private all: RagPoint[];
  private sticks: { a: RagPoint; b: RagPoint; len: number; min?: boolean }[] = [];
  private tone: { a: RagPoint; b: RagPoint; k: number }[] = [];
  private solids: { a: RagPoint; b: RagPoint; r: number }[] = [];
  private pairs: [number, number][] = [];
  private pulls: { a: RagPoint; b: RagPoint; len: number; k: number }[] = [];
  /** How tucked she is (0 limp to 1), how long since the hit (s), and since she last touched anything. */
  tuck = 0;
  /** The time between a point's `prev` and its `p` (s): its velocity is their difference over this. */
  h = 0;
  private age = 0;
  private quiet = 0;
  private sinceTouch = 9;
  private world: World;

  /**
   * Built from where her joints are (world), all moving at vel (m/s) and
   * turning about her hips at spin (radians a second about each axis): the
   * tumble she goes into.
   */
  constructor(world: World, at: Record<RagName, Vec3>, vel: Vec3, frame: number, spin: Vec3 = [0, 0, 0]) {
    this.world = world;
    // (Stepped twice a frame: a hard hit is too much for one.)
    const dt = frame / SUBSTEPS;
    this.h = dt;
    const radius = (n: string) => (n === 'head' || n === 'crown' ? 0.1 : n === 'hips' || n === 'chest' ? 0.13 : 0.06);
    this.points = Object.fromEntries(RAG_POINTS.map((n) => {
      const p = [...at[n]] as Vec3, v = cross(spin, sub(p, at.hips));
      return [n, { p, prev: [p[0] - (vel[0] + v[0]) * dt, p[1] - (vel[1] + v[1]) * dt, p[2] - (vel[2] + v[2]) * dt], r: radius(n), w: 1 / MASS[n.replace(/[LR]$/, '')], press: 0, n: [0, 1, 0] }];
    })) as Record<RagName, RagPoint>;
    this.all = Object.values(this.points);
    const d = (a: RagPoint, b: RagPoint) => len(sub(a.p, b.p));
    for (const [a, b] of [...BONES, ...BRACES]) this.sticks.push({ a: this.points[a], b: this.points[b], len: d(this.points[a], this.points[b]) });
    for (const [a, b, k] of REACH) {
      // (Of the limb's full reach, its two bones end to end.)
      const mid = this.points[BONES.find(([x, y]) => x === a && BONES.some(([u, v]) => u === y && v === b))![1]];
      this.sticks.push({ a: this.points[a], b: this.points[b], len: (d(this.points[a], mid) + d(mid, this.points[b])) * k, min: true });
    }
    for (const [a, b, k] of TONE) this.tone.push({ a: this.points[a], b: this.points[b], k });
    for (const [a, b, r] of SOLIDS) this.solids.push({ a: this.points[a], b: this.points[b], r });
    SOLIDS.forEach((x, i) => SOLIDS.forEach((y, j) => { if (j > i && !JOINED(x, y)) this.pairs.push([i, j]); }));
    for (const [a, b, l, k] of TUCK) this.pulls.push({ a: this.points[a], b: this.points[b], len: l, k });
    // (Started out of anything it's in, without that becoming speed.)
    for (const pt of this.all) { const was = [...pt.p]; this.collide(pt); for (let i = 0; i < 3; i++) pt.prev[i] += pt.p[i] - was[i]; pt.press = 0; }
  }

  step(frame: number) {
    // (Once she's lain all but still for half a second she's left so: no trembling where parts of her rest on each other.)
    if (this.quiet > 0.5) return;
    for (let k = 0; k < SUBSTEPS; k++) this.substep(frame / SUBSTEPS);
    this.quiet = this.speed(frame) < 0.35 && this.all.some((pt) => pt.press > 0) ? this.quiet + frame : 0;
    if (this.quiet > 0.5) for (const pt of this.all) pt.prev = [...pt.p];
  }

  private substep(dt: number) {
    const drag = 0.004;
    this.shape(dt);
    // Her joints' resistance: the rate each pair is closing or opening at, some of it taken off, shared by mass.
    for (const { a, b, k } of this.tone) {
      const d = unit(sub(b.p, a.p));
      const rate = dot(sub(sub(b.p, b.prev), sub(a.p, a.prev)), d) * (k / SUBSTEPS) / (a.w + b.w);
      for (let i = 0; i < 3; i++) { a.prev[i] -= d[i] * rate * a.w; b.prev[i] += d[i] * rate * b.w; }
    }
    for (const pt of this.all) {
      const { p, prev } = pt;
      const v: Vec3 = [p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]];
      // (The air slows her light parts more than her heavy ones: falling, her hands and feet trail above her trunk.)
      const keep = 1 - Math.min(0.5, drag * len(v) * Math.min(3, pt.w * 6));
      pt.prev = [...p];
      p[0] += v[0] * keep; p[1] += v[1] * keep - G * dt * dt; p[2] += v[2] * keep;
      pt.press = 0;
    }
    for (let it = 0; it < 9; it++) {
      for (const s of this.sticks) {
        const { a, b } = s;
        const d = sub(b.p, a.p), l = len(d) || 1e-6;
        if (s.min && l >= s.len) continue;
        const k = (l - s.len) / l / (a.w + b.w);
        move(a, d, k * a.w); move(b, d, -k * b.w);
      }
      this.joints();
      if (it % 3 === 2) this.apart();
      for (const pt of this.all) this.collide(pt);
    }
    // (Her bones have the last word: whatever else gave, they're their length.)
    for (let it = 0; it < 3; it++) for (const s of this.sticks) {
      if (s.min) continue;
      const { a, b } = s, d = sub(b.p, a.p), l = len(d) || 1e-6, k = (l - s.len) / l / (a.w + b.w);
      move(a, d, k * a.w); move(b, d, -k * b.w);
    }
    // Friction where she touches: the slide along the surface cut by up to
    // what the press there can hold (Coulomb's), and a little always, so she
    // comes to rest.
    for (const pt of this.all) {
      if (!pt.press) continue;
      const v = sub(pt.p, pt.prev), vn = dot(v, pt.n);
      const t: Vec3 = [v[0] - pt.n[0] * vn, v[1] - pt.n[1] * vn, v[2] - pt.n[2] * vn], tl = len(t);
      if (tl < 1e-9) continue;
      const cut = Math.min(1, (0.5 * pt.press + 0.02 * tl + 2e-5) / tl);
      for (let i = 0; i < 3; i++) pt.prev[i] += t[i] * cut;
    }
  }

  /**
   * The shape of the fall: how tucked she should be now, and her muscles
   * drawing her toward it. Flung loose for the first moments after the hit;
   * tucked while she's tumbling fast against things, or coming down on the
   * ground within half a second; loosely gathered falling through open air;
   * letting go as she slows, to limp.
   */
  private shape(dt: number) {
    this.age += dt;
    const touching = this.all.some((pt) => pt.press > 0);
    this.sinceTouch = touching ? 0 : this.sinceTouch + dt;
    const h = this.points.hips, v = sub(h.p, h.prev), speed = len(v) / dt, vy = v[1] / dt;
    const floor = floorBelow(this.world, h.p[0], h.p[1] + 0.5, h.p[2]);
    const landing = vy < -3 && (h.p[1] - floor) / -vy < 0.5;
    const fast = Math.min(1, Math.max(0, (speed - 2.5) / 4));
    const want = this.age < 0.18 ? 0 : landing ? 1 : this.sinceTouch < 0.5 ? fast : 0.35 * fast;
    // (Quick to tuck, slow to let go.)
    this.tuck += (want - this.tuck) * (1 - Math.exp(-dt * (want > this.tuck ? 9 : 1.6)));
    if (this.tuck < 0.01) return;
    for (const { a, b, len: l, k } of this.pulls) {
      const d = sub(b.p, a.p), now = len(d);
      if (now < 1e-6) continue;
      // A muscle, not a spring: it closes the pair at a speed that goes with
      // how far there is to go (and no faster than 3 m/s), by nudging their
      // closing speed toward that. So it can't whip her limbs or bounce her:
      // once they're closing as fast as it wants, it does nothing, and at its
      // length it holds.
      const u: Vec3 = [d[0] / now, d[1] / now, d[2] / now];
      const want = -Math.min(3, Math.max(0, now - l) * 7) * dt;
      const closing = dot(sub(sub(b.p, b.prev), sub(a.p, a.prev)), u);
      if (now <= l && closing <= 0) continue;
      const by = (want - closing) * Math.min(1, k * 4 * this.tuck) / (a.w + b.w);
      for (let i = 0; i < 3; i++) { a.prev[i] += u[i] * by * a.w; b.prev[i] -= u[i] * by * b.w; }
    }
  }

  /** Her solid parts kept out of each other: where two capsules overlap, pushed apart along the shortest way between their bones, each end by its share and its mass. */
  private apart() {
    const S = this.solids;
    for (const [i, j] of this.pairs) {
      const A = S[i], B = S[j], reach = A.r + B.r;
      const p1 = A.a.p, q1 = B.a.p;
      const d1 = sub(A.b.p, p1), d2 = sub(B.b.p, q1), r = sub(p1, q1);
      // The closest points of the two segments (s along A, t along B).
      const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r), c = dot(d1, r), b = dot(d1, d2), den = a * e - b * b;
      let s = den > 1e-9 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0.5;
      let t = e > 1e-9 ? (b * s + f) / e : 0;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / (a || 1))); } else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / (a || 1))); }
      const n: Vec3 = [p1[0] + d1[0] * s - q1[0] - d2[0] * t, p1[1] + d1[1] * s - q1[1] - d2[1] * t, p1[2] + d1[2] * s - q1[2] - d2[2] * t];
      const dist = len(n);
      if (dist >= reach || dist < 1e-6) continue;
      // (Each end takes the push by how near the touch is to it; the sum of what's given either side is the same.)
      const wa = [(1 - s), s], wb = [(1 - t), t];
      const W = wa[0] * wa[0] * A.a.w + wa[1] * wa[1] * A.b.w + wb[0] * wb[0] * B.a.w + wb[1] * wb[1] * B.b.w;
      const k = (reach - dist) / dist / W * 0.8;
      // (Moved apart, mostly without that becoming speed: parts of her resting on each other don't bounce.)
      for (const [pt, by] of [[A.a, k * wa[0] * A.a.w], [A.b, k * wa[1] * A.b.w], [B.a, -k * wb[0] * B.a.w], [B.b, -k * wb[1] * B.b.w]] as [RagPoint, number][]) {
        move(pt, n, by);
        for (let c = 0; c < 3; c++) pt.prev[c] += n[c] * by * 0.7;
      }
    }
  }

  /**
   * Her joints' range. Knees and elbows hinge one way only: the knee stays
   * in front of the line from hip to ankle (the shin folds back, never
   * forward) and near its plane; the elbow stays behind the line from
   * shoulder to wrist. Hips and shoulders don't swing far behind her; her
   * head stays near the line of her back. Each limit moves the points either
   * side of the joint in opposite ways, shared by mass.
   */
  private joints() {
    const P = this.points;
    // Her trunk's frame: up (hips to chest), left, and front.
    const up = unit(sub(P.chest.p, P.hips.p));
    const l0 = sub(P.upperArmL.p, P.upperArmR.p), l1 = sub(P.upperLegL.p, P.upperLegR.p);
    let left: Vec3 = [l0[0] + l1[0], l0[1] + l1[1], l0[2] + l1[2]];
    const lu = dot(left, up);
    left = unit([left[0] - up[0] * lu, left[1] - up[1] * lu, left[2] - up[2] * lu]);
    const front = cross(left, up);
    /** The middle joint b kept on the +g side of the line a-c (by at least `least`), and, softly, from straying along `flat`. */
    const hinge = (a: RagPoint, b: RagPoint, c: RagPoint, g: Vec3, least: number, flat: Vec3 | null) => {
      const W = b.w + (a.w + c.w) / 4;
      const push = (dir: Vec3, by: number) => { move(b, dir, (by * b.w) / W); move(a, dir, (-by * a.w) / (2 * W)); move(c, dir, (-by * c.w) / (2 * W)); };
      const mid = (): Vec3 => [(a.p[0] + c.p[0]) / 2, (a.p[1] + c.p[1]) / 2, (a.p[2] + c.p[2]) / 2];
      const off = dot(sub(b.p, mid()), g);
      if (off < least) push(g, least - off);
      if (flat) push(flat, -dot(sub(b.p, mid()), flat) * 0.3);
    };
    /** Kept within `max` radians of `axis` (from base out to tip), the two moved oppositely. */
    const cone = (base: RagPoint, tip: RagPoint, axis: Vec3, max: number) => {
      const d = sub(tip.p, base.p), l = len(d), c = dot(d, axis) / (l || 1);
      if (c >= Math.cos(max)) return;
      let perp: Vec3 = [d[0] / l - axis[0] * c, d[1] / l - axis[1] * c, d[2] / l - axis[2] * c];
      perp = len(perp) > 1e-6 ? unit(perp) : front;
      const to: Vec3 = [axis[0] * Math.cos(max) + perp[0] * Math.sin(max), axis[1] * Math.cos(max) + perp[1] * Math.sin(max), axis[2] * Math.cos(max) + perp[2] * Math.sin(max)];
      const fix: Vec3 = [to[0] * l - d[0], to[1] * l - d[1], to[2] * l - d[2]], W = base.w + tip.w;
      move(tip, fix, tip.w / W); move(base, fix, -base.w / W);
    };
    const mixed = (a: Vec3, ka: number, b: Vec3, kb: number): Vec3 => unit([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb]);
    const down: Vec3 = [-up[0], -up[1], -up[2]];
    for (const s of ['L', 'R'] as const) {
      const side = s === 'L' ? 1 : -1;
      const hip = P[`upperLeg${s}`], knee = P[`lowerLeg${s}`], ankle = P[`foot${s}`], toe = P[`toe${s}`];
      const shoulder = P[`upperArm${s}`], elbow = P[`lowerArm${s}`], wrist = P[`hand${s}`];
      // Hips: the thigh within 70° of down-and-forward (so about 30° behind her at most, 110° in front), and not far across or out.
      cone(hip, knee, mixed(down, 0.75, front, 0.65), 1.25);
      cone(hip, knee, mixed(down, 0.9, left, 0.25 * side), 1.75);
      // Knees: in front of the hip-to-ankle line, in the leg's own plane.
      // (Which way is "in front" goes with the leg: her front, turned as the leg's line is from hanging straight down. So a knee drawn up to her chest points up, not through it.)
      const leg = unit(sub(ankle.p, hip.p));
      hinge(hip, knee, ankle, carried(down, leg, front), 0.004, carried(down, leg, left));
      // Ankles: the foot within 60° of square to the shin, toes forward.
      const shin = unit(sub(ankle.p, knee.p));
      cone(ankle, toe, carried(down, shin, front), 1.05);
      // Shoulders: the upper arm anywhere but far behind her back or across her chest.
      cone(shoulder, elbow, mixed(front, 0.45, left, 0.6 * side), 2.0);
      // Elbows: behind the shoulder-to-wrist line (the forearm folds forward).
      // (Behind goes with the arm the same way, from hanging at her side: raised in front of her, her elbow points down.)
      const arm = unit(sub(wrist.p, shoulder.p));
      hinge(shoulder, elbow, wrist, carried(down, arm, [-front[0], -front[1], -front[2]]), 0.003, null);
      // Wrists: the hand within 70° of the line of the forearm.
      cone(wrist, P[`middle1${s}`], unit(sub(wrist.p, elbow.p)), 1.2);
    }
    // Neck and head: near the line of her back.
    cone(P.chest, P.neck, up, 0.5);
    cone(P.neck, P.crown, up, 0.9);
  }

  /** Out of the ground and any block, along the shortest way, noting how hard it was pressed there. */
  private collide(pt: RagPoint) {
    const { p, r } = pt;
    if (p[1] < r) { pt.press += r - p[1]; p[1] = r; pt.n = [0, 1, 0]; }
    for (const b of this.world.blocks) {
      if (p[0] <= b.min[0] - r || p[0] >= b.max[0] + r || p[1] <= b.min[1] - r || p[1] >= b.max[1] + r || p[2] <= b.min[2] - r || p[2] >= b.max[2] + r) continue;
      const pen = [p[0] - (b.min[0] - r), b.max[0] + r - p[0], p[1] - (b.min[1] - r), b.max[1] + r - p[1], p[2] - (b.min[2] - r), b.max[2] + r - p[2]];
      const i = pen.indexOf(Math.min(...pen));
      const axis = i >> 1, sign = i & 1 ? 1 : -1;
      pt.press += pen[i];
      p[axis] = sign > 0 ? b.max[axis] + r : b.min[axis] - r;
      pt.n = [0, 0, 0]; pt.n[axis] = sign;
    }
  }

  /** Where it is (its hips), and how fast it's still moving (m/s; its fastest point). */
  get centre(): Vec3 { return [...this.points.hips.p]; }
  speed(dt: number) {
    return Math.max(...this.all.map((pt) => len(sub(pt.p, pt.prev)))) / (dt / SUBSTEPS);
  }
}
