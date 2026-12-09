/**
 * A ragdoll for crashes: the body as points (her joints) held together by
 * sticks (her bones, and braces across her trunk so it keeps its shape),
 * stepped with Verlet integration: gravity, a little air drag, then the
 * sticks satisfied and the points pushed out of the ground and the blocks a
 * few times over, sliding with friction where they touch. No renderer in it:
 * the character reads the points and turns her bones to them.
 */

import type { Vec3, World } from './world';

export interface RagPoint { p: Vec3; prev: Vec3; r: number }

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

const G = 9.81;

export class Ragdoll {
  readonly points: Record<RagName, RagPoint>;
  private sticks: { a: RagPoint; b: RagPoint; len: number; min?: boolean }[] = [];
  private world: World;

  /** Built from where her joints are (world), all moving at vel (m/s). */
  constructor(world: World, at: Record<RagName, Vec3>, vel: Vec3, dt: number) {
    this.world = world;
    const radius = (n: string) => (n === 'head' || n === 'crown' ? 0.1 : n === 'hips' || n === 'chest' ? 0.13 : 0.06);
    this.points = Object.fromEntries(RAG_POINTS.map((n) => {
      const p = [...at[n]] as Vec3;
      return [n, { p, prev: [p[0] - vel[0] * dt, p[1] - vel[1] * dt, p[2] - vel[2] * dt], r: radius(n) }];
    })) as Record<RagName, RagPoint>;
    const d = (a: RagPoint, b: RagPoint) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
    for (const [a, b] of [...BONES, ...BRACES]) this.sticks.push({ a: this.points[a], b: this.points[b], len: d(this.points[a], this.points[b]) });
    for (const [a, b, k] of REACH) {
      const full = d(this.points[a], this.points[b]);
      this.sticks.push({ a: this.points[a], b: this.points[b], len: full * k, min: true });
    }
    // (Started out of anything it's in.)
    for (const pt of Object.values(this.points)) this.collide(pt, 0);
  }

  step(dt: number) {
    const drag = 0.0025;
    for (const pt of Object.values(this.points)) {
      const { p, prev } = pt;
      const v: Vec3 = [p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]];
      const speed = Math.hypot(...v) / dt;
      const keep = 1 - Math.min(0.5, drag * speed * dt);
      pt.prev = [...p];
      p[0] += v[0] * keep; p[1] += v[1] * keep - G * dt * dt; p[2] += v[2] * keep;
    }
    for (let it = 0; it < 8; it++) {
      for (const s of this.sticks) {
        const { a, b } = s;
        const dx = b.p[0] - a.p[0], dy = b.p[1] - a.p[1], dz = b.p[2] - a.p[2];
        const l = Math.hypot(dx, dy, dz) || 1e-6;
        if (s.min && l >= s.len) continue;
        const k = ((l - s.len) / l) * 0.5;
        a.p[0] += dx * k; a.p[1] += dy * k; a.p[2] += dz * k;
        b.p[0] -= dx * k; b.p[1] -= dy * k; b.p[2] -= dz * k;
      }
      this.joints();
      for (const pt of Object.values(this.points)) this.collide(pt, it === 7 ? 0.35 : 0);
    }
  }

  /**
   * Her joints' range: knees and elbows hinge one way only (a knee folds the
   * shin back behind the thigh, an elbow the forearm in front), and not
   * sideways; hips and shoulders don't swing far behind her; her head stays
   * within 65 degrees of the line of her back. Each limit moves only the far
   * point, back inside the range.
   */
  private joints() {
    const P = this.points;
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
    const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    // Her trunk's frame: up (hips to chest), left, and front.
    const up = unit(sub(P.chest.p, P.hips.p));
    const l0 = sub(P.upperArmL.p, P.upperArmR.p), l1 = sub(P.upperLegL.p, P.upperLegR.p);
    let left: Vec3 = [l0[0] + l1[0], l0[1] + l1[1], l0[2] + l1[2]];
    const lu = dot(left, up);
    left = unit([left[0] - up[0] * lu, left[1] - up[1] * lu, left[2] - up[2] * lu]);
    const front = cross(left, up);
    const place = (from: RagPoint, to: RagPoint, dir: Vec3) => {
      const l = len(sub(to.p, from.p)), d = unit(dir);
      to.p = [from.p[0] + d[0] * l, from.p[1] + d[1] * l, from.p[2] + d[2] * l];
    };
    /**
     * A hinge at b (a-b-c): the bend's sign about `axis` kept to `sign`, folded
     * no further than `max` radians, and most of any sideways bend taken out.
     */
    const hinge = (a: RagPoint, b: RagPoint, c: RagPoint, axis: Vec3, sign: 1 | -1, max: number) => {
      const t = unit(sub(b.p, a.p));
      let s = sub(c.p, b.p);
      // (Out of the hinge's plane, mostly.)
      const off = dot(s, axis);
      s = [s[0] - axis[0] * off * 0.8, s[1] - axis[1] * off * 0.8, s[2] - axis[2] * off * 0.8];
      const bend = Math.atan2(dot(cross(t, unit(s)), axis), dot(t, unit(s)));
      const want = sign > 0 ? Math.min(Math.max(bend, 0), max) : Math.max(Math.min(bend, 0), -max);
      if (want !== bend || off) {
        // (The far part turned about the axis to the allowed bend.)
        const perp = cross(axis, t);
        const d: Vec3 = [t[0] * Math.cos(want) + perp[0] * Math.sin(want), t[1] * Math.cos(want) + perp[1] * Math.sin(want), t[2] * Math.cos(want) + perp[2] * Math.sin(want)];
        place(b, c, want === bend ? s : d);
      }
    };
    /** Kept within `max` radians of `axis` (from base out to tip). */
    const cone = (base: RagPoint, tip: RagPoint, axis: Vec3, max: number) => {
      const d = unit(sub(tip.p, base.p)), c = dot(d, axis);
      if (c >= Math.cos(max)) return;
      let perp: Vec3 = [d[0] - axis[0] * c, d[1] - axis[1] * c, d[2] - axis[2] * c];
      perp = len(perp) > 1e-6 ? unit(perp) : front;
      place(base, tip, [axis[0] * Math.cos(max) + perp[0] * Math.sin(max), axis[1] * Math.cos(max) + perp[1] * Math.sin(max), axis[2] * Math.cos(max) + perp[2] * Math.sin(max)]);
    };
    const down: Vec3 = [-up[0], -up[1], -up[2]];
    for (const s of ['L', 'R'] as const) {
      const side = s === 'L' ? 1 : -1;
      const hip = P[`upperLeg${s}`], knee = P[`lowerLeg${s}`], ankle = P[`foot${s}`];
      const shoulder = P[`upperArm${s}`], elbow = P[`lowerArm${s}`], wrist = P[`hand${s}`];
      // Hips: the thigh within 125° of straight down, leaning more to the front than the back (40° behind at most).
      cone(hip, knee, unit([down[0] * 0.55 + front[0] * 0.45, down[1] * 0.55 + front[1] * 0.45, down[2] * 0.55 + front[2] * 0.45]), 1.4);
      // Knees: the shin folds back behind the thigh, up to 150°.
      hinge(hip, knee, ankle, left, 1, 2.6);
      // Shoulders: the upper arm anywhere but far behind her back.
      cone(shoulder, elbow, unit([front[0] * 0.5 + left[0] * side * 0.5, front[1] * 0.5 + left[1] * side * 0.5, front[2] * 0.5 + left[2] * side * 0.5]), 2.3);
      // Elbows: the forearm folds in front of the upper arm, up to 145°, about the axis across her upper arm.
      const ua = unit(sub(elbow.p, shoulder.p)), ax = cross(ua, front);
      if (len(ax) > 0.3) hinge(shoulder, elbow, wrist, unit(ax), 1, 2.5);
    }
    // Neck and head: within 65° of the line of her back.
    cone(P.chest, P.neck, up, 0.6);
    cone(P.neck, P.crown, up, 1.15);
  }

  /** Out of the ground and any block, along the shortest way; friction (a share of its slide taken off) where it touches. */
  private collide(pt: RagPoint, friction: number) {
    const { p, r } = pt;
    let n: Vec3 | null = null;
    if (p[1] < r) { p[1] = r; n = [0, 1, 0]; }
    for (const b of this.world.blocks) {
      if (p[0] <= b.min[0] - r || p[0] >= b.max[0] + r || p[1] <= b.min[1] - r || p[1] >= b.max[1] + r || p[2] <= b.min[2] - r || p[2] >= b.max[2] + r) continue;
      const pen = [p[0] - (b.min[0] - r), b.max[0] + r - p[0], p[1] - (b.min[1] - r), b.max[1] + r - p[1], p[2] - (b.min[2] - r), b.max[2] + r - p[2]];
      const i = pen.indexOf(Math.min(...pen));
      const axis = i >> 1, sign = i & 1 ? 1 : -1;
      p[axis] = sign > 0 ? b.max[axis] + r : b.min[axis] - r;
      n = [0, 0, 0]; n[axis] = sign;
    }
    if (n && friction) {
      // (The slide along the surface since the last step, cut by the friction.)
      const v: Vec3 = [p[0] - pt.prev[0], p[1] - pt.prev[1], p[2] - pt.prev[2]];
      const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
      for (let a = 0; a < 3; a++) pt.prev[a] += (v[a] - vn * n[a]) * friction;
    }
  }

  /** Where it is (its hips), and how fast it's still moving (m/s). */
  get centre(): Vec3 { return [...this.points.hips.p]; }
  speed(dt: number) {
    const h = this.points.hips;
    return Math.hypot(h.p[0] - h.prev[0], h.p[1] - h.prev[1], h.p[2] - h.prev[2]) / dt;
  }
}
