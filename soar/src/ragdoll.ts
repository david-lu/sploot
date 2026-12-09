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
      for (const pt of Object.values(this.points)) this.collide(pt, it === 7 ? 0.35 : 0);
    }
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
