/**
 * Hair and cloth that swing: a model's joints named hair_* or cloth_*
 * (chains hung from the body, each ended by a joint with no bone of its own,
 * `*_end`; see scripts and the README) follow the animation only loosely.
 * Each chain is a string of points, simulated in the world (Verlet): every
 * point keeps its momentum, is pulled back toward where the animation puts
 * it, kept its length from the one above, and pushed out of the body: a
 * capsule round each bone of the trunk, arms and legs, and a ball for the
 * head, each sized from the mesh around it at rest, and the hair kept a
 * little further out by its own thickness, along each bone's lower part (its
 * top hangs from the body). (A bone already that near the body at rest is
 * kept only as near as it was, so a curl resting against the cheek isn't
 * flung off it, nor let further in.) Then each chain's joints are turned to
 * point along it, so the mesh they carry follows.
 *
 * It's stepped every frame (at up to 60 Hz: a frame with no step would leave
 * the hair aimed where the body was), and what's shown eases after it over a
 * few hundredths of a second, so a contact flickering on and off as a limb
 * swings past reads as a steady push, not a shudder. It costs little: a
 * character has 20 to 50 points and 17 capsules, about 0.1 ms a frame.
 */
import { invert, mul, type SkinnedModel } from './rig';

export const dynamicsKnobs = {
  on: true,
  /** How loosely each kind follows the animation: how fast it's pulled back (per second), and how much of its speed it keeps each 60th of a second. */
  hair: { follow: 7, keep: 0.9 },
  cloth: { follow: 12, keep: 0.86 },
  /** How many times a step its bones are put their lengths and out of the body. */
  passes: 3,
  /** How long what's shown takes to follow the simulation (seconds): flicker from contacts smoothed away. */
  smooth: 0.035,
};

/** The body's capsules: joint to joint (the second may be the same joint, offset: a ball). */
const CAPSULES: [string, string][] = [
  ['hips', 'spine'], ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
  ['shoulderL', 'upperArmL'], ['upperArmL', 'lowerArmL'], ['lowerArmL', 'handL'], ['handL', 'middle1L'],
  ['shoulderR', 'upperArmR'], ['upperArmR', 'lowerArmR'], ['lowerArmR', 'handR'], ['handR', 'middle1R'],
  ['upperLegL', 'lowerLegL'], ['lowerLegL', 'footL'], ['footL', 'toeL'], ['upperLegR', 'lowerLegR'], ['lowerLegR', 'footR'], ['footR', 'toeR'],
];
const TRUNK = new Set(['hips', 'spine', 'chest', 'neck']);
/** How far down each bone its test against the body starts (the top of a bone hangs from the body, touching it: a skirt's from the hips, by the thighs' tops). */
const FROM = 0.35;
const DYNAMIC = /^(hair|cloth)_/;

export class Dynamics {
  /** Each point's joint, the point above it (-1: the chain's root, pinned), and the point it's aimed at (-1: none). */
  private joint: Int32Array;
  private above: Int32Array;
  private aim: Int32Array;
  private cloth: Uint8Array;
  /** Rest length to the point above, model units. */
  private length: Float32Array;
  /** Capsules: two (joint, offset in its rest frame) ends and a radius, model units. */
  private caps: { a: number; oa: number[]; b: number; ob: number[]; r: number; rv: number }[] = [];
  /** How near each point may come to each capsule (0: not tested), model units. */
  private near: Float32Array;
  private pos: Float32Array;
  private prev: Float32Array;
  private goal: Float32Array;
  private ends: Float32Array;
  private orig = new Float32Array(0);
  private ready = false;
  private depth = new Float32Array(0);
  /** The figure's height at rest (its highest joint), model units. */
  private size = 1;
  /** The last step's length, seconds (0: none yet). */
  private lastH = 0;
  /** Where the animation put the points and the capsules last frame, and where they are this step (slid between). */
  private goal0 = new Float32Array(0);
  /** Each point's offset from the animation, eased (see dynamicsKnobs.smooth), and where it's shown. */
  private off = new Float32Array(0);
  private shown = new Float32Array(0);
  private g = new Float32Array(0);
  private ends0 = new Float32Array(0);
  private endsNow = new Float32Array(0);
  /** Scratch: where on a bone it's nearest a capsule (0-1), and the way out from the capsule (unnormalised). */
  private cp = new Float64Array(4);
  private from = new Float32Array(3);
  readonly count: number;

  constructor(model: SkinnedModel, restWorld: Float32Array, restSkin: Float32Array) {
    const J = model.joints;
    const pts: number[] = [];
    J.forEach((j, i) => { if (DYNAMIC.test(j.name)) pts.push(i); });
    const n = (this.count = pts.length);
    const pointOf = new Map(pts.map((j, i) => [j, i]));
    this.joint = Int32Array.from(pts);
    this.above = Int32Array.from(pts, (j) => pointOf.get(J[j].parent) ?? -1);
    this.aim = new Int32Array(n).fill(-1);
    pts.forEach((_, i) => { if (this.above[i] >= 0 && this.aim[this.above[i]] < 0) this.aim[this.above[i]] = i; });
    this.cloth = Uint8Array.from(pts, (j) => (J[j].name.startsWith('cloth_') ? 1 : 0));
    const at = (j: number) => [restWorld[j * 16 + 12], restWorld[j * 16 + 13], restWorld[j * 16 + 14]];
    this.length = Float32Array.from(pts, (j, i) => (this.above[i] < 0 ? 0 : Math.hypot(...sub(at(j), at(J[j].parent)))));
    this.pos = new Float32Array(n * 3);
    this.prev = new Float32Array(n * 3);
    this.goal = new Float32Array(n * 3);
    this.near = new Float32Array(0);
    for (let j = 0; j < J.length; j++) this.size = Math.max(this.size, restWorld[j * 16 + 13]);
    if (!n) { this.ends = new Float32Array(0); return; }

    // The mesh at rest, each vertex with the joint that carries most of it.
    const P = model.positions, B = model.bones, W = model.weights, nv = P.length / 3;
    const vert = new Float32Array(nv * 3), owner = new Int32Array(nv);
    for (let v = 0; v < nv; v++) {
      let best = 0;
      for (let k = 0; k < 4; k++) {
        const wt = W[v * 4 + k];
        if (!wt) continue;
        const o = B[v * 4 + k] * 16, s = restSkin;
        for (let c = 0; c < 3; c++) vert[v * 3 + c] += wt * (s[o + c] * P[v * 3] + s[o + 4 + c] * P[v * 3 + 1] + s[o + 8 + c] * P[v * 3 + 2] + s[o + 12 + c]);
        if (wt > best) { best = wt; owner[v] = model.slots[B[v * 4 + k]].joint; }
      }
    }
    const vertsOf = (joints: Set<number>) => { const out: number[][] = []; for (let v = 0; v < nv; v++) if (joints.has(owner[v])) out.push([vert[v * 3], vert[v * 3 + 1], vert[v * 3 + 2]]); return out; };
    const scratch = new Float64Array(4);
    const quantile = (xs: number[], q: number) => (xs.length ? xs.sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))] : 0);
    const local = (j: number, p: number[]) => { const m = invert(restWorld.subarray(j * 16, j * 16 + 16)); return apply(m, p); };

    // The body: capsules round the bones, as thick as the mesh most of its vertices are outside of; the head a ball.
    const index = new Map(J.map((j, i) => [j.name, i]));
    for (const [a, b] of CAPSULES) {
      const ja = index.get(a), jb = index.get(b);
      if (ja === undefined || jb === undefined) continue;
      const A = at(ja), Bp = at(jb);
      // (The trunk is flat, front to back, so a little thinner than most of its
      // mesh; the limbs are round. Cloth is kept off a limb's outside, as wide
      // as nearly all of it.)
      const ds = vertsOf(new Set([ja])).map((p) => segDist(p, A, Bp));
      const r = quantile(ds, TRUNK.has(a) ? 0.35 : 0.6), rv = TRUNK.has(a) ? r : quantile(ds, 0.9);
      if (r > 0) this.caps.push({ a: ja, oa: [0, 0, 0], b: jb, ob: [0, 0, 0], r, rv });
    }
    const head = index.get('head');
    if (head !== undefined) {
      const vs = vertsOf(new Set([head]));
      if (vs.length) {
        const c = [0, 1, 2].map((k) => vs.reduce((s, p) => s + p[k], 0) / vs.length);
        const r = quantile(vs.map((p) => Math.hypot(...sub(p, c))), 0.4);
        const o = local(head, c);
        this.caps.push({ a: head, oa: o, b: head, ob: o, r, rv: r });
      }
    }
    this.ends = new Float32Array(this.caps.length * 6);
    this.ends0 = new Float32Array(this.ends.length);
    this.endsNow = new Float32Array(this.ends.length);
    this.goal0 = new Float32Array(n * 3);
    this.off = new Float32Array(n * 3);
    this.shown = new Float32Array(n * 3);
    this.g = new Float32Array(n * 3);

    // How thick each strand of hair is (a quarter of how far its mesh spreads from its bone); cloth: a sheet.
    const thick = new Float32Array(n);
    pts.forEach((j, i) => {
      if (this.cloth[i]) return;
      const up = this.above[i] >= 0 ? at(J[j].parent) : at(j), down = this.above[i] >= 0 ? at(j) : this.aim[i] >= 0 ? at(pts[this.aim[i]]) : at(j);
      thick[i] = 0.25 * quantile(vertsOf(new Set([j])).map((p) => segDist(p, up, down)), 0.5);
    });
    for (let i = 0; i < n; i++) if (!thick[i] && this.above[i] >= 0 && !this.cloth[i]) thick[i] = thick[this.above[i]];

    // How far down its chain each point is (1: hung from the root), and so how much harder it's pulled back: short hair barely sways.
    this.depth = new Float32Array(n);
    for (let i = 0; i < n; i++) this.depth[i] = this.above[i] < 0 ? 0 : this.depth[this.above[i]] + 1;

    // How near each bone (its point and the one above) may come to each capsule: its radius and the strand's thickness, or as near as it rests if nearer (not at all if it rests well inside).
    this.near = new Float32Array(n * this.caps.length);
    pts.forEach((j, i) => {
      if (this.above[i] < 0) return;
      const p = at(j), up = at(J[j].parent);
      this.caps.forEach((c, k) => {
        const A = apply(restWorld.subarray(c.a * 16, c.a * 16 + 16), c.oa), Bp = apply(restWorld.subarray(c.b * 16, c.b * 16 + 16), c.ob);
        const from = up.map((x, c) => x + (p[c] - x) * FROM);
        // (A cloth bone lies on its sheet, so the sheet clears a limb only if its bone clears the limb's outside; a hair's runs down a lock's middle.)
        const d = segSeg(from, p, A, Bp, scratch), want = this.cloth[i] ? c.rv : c.r + thick[i];
        this.near[i * this.caps.length + k] = d < 0.15 * c.r ? 0 : Math.min(want, d * 0.98);
      });
    });
  }

  /** Start again from the animation (a new place, say). */
  reset() {
    this.ready = false;
  }

  /**
   * Swing the chains in `world` (each joint's matrix in the model's space,
   * as animated) for `dt` seconds, `M` taking the model's space to the
   * world's; `world` is changed in place.
   */
  step(dt: number, world: Float32Array, M: Float32Array) {
    const n = this.count;
    if (!n) return;
    if (!dynamicsKnobs.on) { this.ready = false; return; }
    if (this.orig.length !== world.length) this.orig = new Float32Array(world.length);
    this.orig.set(world);
    const O = this.orig, pos = this.pos, prev = this.prev, goal = this.goal, ends = this.ends;
    const scale = Math.hypot(M[0], M[1], M[2]);

    // Where the animation puts each point, and the capsules, in the world (and where they were last frame).
    this.goal0.set(goal);
    this.ends0.set(ends);
    for (let i = 0; i < n; i++) xform(M, O, this.joint[i] * 16, 12, goal, i * 3);
    this.caps.forEach((c, k) => {
      const a = jointPoint(O, c.a, c.oa), b = jointPoint(O, c.b, c.ob);
      xformP(M, a, ends, k * 6);
      xformP(M, b, ends, k * 6 + 3);
    });

    // Fresh, or moved further than a stride in a frame (put somewhere else): from the animation.
    let jump = !this.ready;
    for (let i = 0; i < n && !jump; i++) if (this.above[i] < 0) jump = dist3(pos, i * 3, goal, i * 3) > 0.3 * this.size * scale;
    if (jump) { pos.set(goal); prev.set(goal); this.goal0.set(goal); this.ends0.set(ends); this.off.fill(0); this.shown.set(goal); this.ready = true; this.lastH = 0; }

    // Every frame stepped, in as many equal steps of at most a 60th of a
    // second as it takes (at most 4), the animation's places slid from last
    // frame's to this one's across them: a frame with no step would leave the
    // hair aimed where the body was (a shudder at a run, every other frame at 120 Hz).
    const span = Math.min(Math.max(dt, 0), 1 / 15);
    if (span <= 0) { for (let k = 0; k < goal.length; k++) this.shown[k] = goal[k] + this.off[k]; this.aimJoints(world, M, O); return; }
    const steps = Math.min(Math.ceil(span * 60 - 1e-6), 4), h = span / steps;
    const nc = this.caps.length, near = this.near, cp = this.cp, from = this.from, g = this.g, g0 = this.goal0, e0 = this.ends0, E = this.endsNow;
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      for (let k = 0; k < g.length; k++) g[k] = g0[k] + (goal[k] - g0[k]) * f;
      for (let k = 0; k < E.length; k++) E[k] = e0[k] + (ends[k] - e0[k]) * f;
      // (Its speed carried over as a step this long would: a velocity, whatever the steps' lengths.)
      const carry = this.lastH > 0 ? h / this.lastH : 1;
      this.lastH = h;
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        if (this.above[i] < 0) { for (let c = 0; c < 3; c++) prev[o + c] = pos[o + c] = g[o + c]; continue; }
        const kind = this.cloth[i] ? dynamicsKnobs.cloth : dynamicsKnobs.hair;
        const pull = 1 - Math.exp(-kind.follow * (1 + 1.5 / this.depth[i]) * h);
        const keep = Math.pow(kind.keep, h * 60) * carry;
        for (let c = 0; c < 3; c++) {
          const v = (pos[o + c] - prev[o + c]) * keep;
          prev[o + c] = pos[o + c];
          pos[o + c] += v;
          pos[o + c] += (g[o + c] - pos[o + c]) * pull;
        }
      }
      // (Parents first: each point its length from the one above, then out
      // of the body; a few times over, each pass taking a bone's push at its
      // nearest point, not levered out to its end, so it settles against the
      // body instead of overshooting and falling back in, step after step.)
      for (let pass = 0; pass < dynamicsKnobs.passes; pass++)
      for (let i = 0; i < n; i++) {
        const u = this.above[i];
        if (u < 0) continue;
        const o = i * 3, ou = u * 3, L = this.length[i] * scale;
        let dx = pos[o] - pos[ou], dy = pos[o + 1] - pos[ou + 1], dz = pos[o + 2] - pos[ou + 2];
        const d = Math.hypot(dx, dy, dz);
        if (d > 1e-9) { const f = L / d; pos[o] = pos[ou] + dx * f; pos[o + 1] = pos[ou + 1] + dy * f; pos[o + 2] = pos[ou + 2] + dz * f; }
        // (Its end moved by how far the bone's nearest point to each capsule
        // is inside it, all the capsules' pushes together, averaged where
        // they meet: a lock caught between an arm and the chest is pushed
        // out by both at once, not by one then back by the other.)
        let px = 0, py = 0, pz = 0, hits = 0;
        for (let k = 0; k < nc; k++) {
          const want = near[i * nc + k] * scale;
          if (!want) continue;
          const e = k * 6;
          for (let c = 0; c < 3; c++) from[c] = pos[ou + c] + (pos[o + c] - pos[ou + c]) * FROM;
          const r = segSegAt(from, 0, 3, E, e, cp, pos, o);
          if (r >= want || r < 1e-9) continue;
          const f = (want - r) / r;
          px += cp[1] * f; py += cp[2] * f; pz += cp[3] * f; hits++;
        }
        if (hits) {
          // (Moved out without gaining speed from it: slid along the body, not bounced off it.)
          const f = 1 / Math.sqrt(hits);
          pos[o] += px * f; pos[o + 1] += py * f; pos[o + 2] += pz * f;
          prev[o] += px * f; prev[o + 1] += py * f; prev[o + 2] += pz * f;
          dx = pos[o] - pos[ou]; dy = pos[o + 1] - pos[ou + 1]; dz = pos[o + 2] - pos[ou + 2];
          const d2 = Math.hypot(dx, dy, dz);
          if (d2 > 1e-9) { const f = L / d2; pos[o] = pos[ou] + dx * f; pos[o + 1] = pos[ou + 1] + dy * f; pos[o + 2] = pos[ou + 2] + dz * f; }
        }
      }
    }

    // What's shown: each point's offset from where the animation puts it,
    // eased over `smooth` seconds (a contact that flickers on and off from
    // step to step, a lock between a swinging arm and the chest, shows as
    // a steady push; eased as an offset, not a place, it doesn't trail behind
    // a running body).
    const ease = dynamicsKnobs.smooth > 0 ? 1 - Math.exp(-span / dynamicsKnobs.smooth) : 1;
    const off = this.off, shown = this.shown;
    for (let k = 0; k < off.length; k++) {
      off[k] += (pos[k] - goal[k] - off[k]) * ease;
      shown[k] = goal[k] + off[k];
    }
    this.aimJoints(world, M, O);
  }

  /** Each chain's joints turned to point along it. */
  private aimJoints(world: Float32Array, M: Float32Array, O: Float32Array) {
    const n = this.count, pos = this.shown;
    // (Parents first: a joint's place follows from the one above, turned already.)
    const inv = invert(M);
    const q = [0, 0, 0, 0], a = [0, 0, 0], b = [0, 0, 0], p = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const j = this.joint[i], u = this.above[i];
      if (u >= 0) {
        const pj = this.joint[u] * 16;
        const m = mul(world.subarray(pj, pj + 16), mul(invert(O.subarray(pj, pj + 16)), O.subarray(j * 16, j * 16 + 16)));
        world.set(m, j * 16);
      }
      const t = this.aim[i];
      if (t < 0) continue;
      // (Where the animation would put the point aimed at, and where it is.)
      const jo = j * 16, to = this.joint[t] * 16;
      const rel = apply(invert(O.subarray(jo, jo + 16)), [O[to + 12], O[to + 13], O[to + 14]]);
      const at = apply(world.subarray(jo, jo + 16), rel);
      xformP(inv, [pos[t * 3], pos[t * 3 + 1], pos[t * 3 + 2]], p, 0);
      for (let c = 0; c < 3; c++) { a[c] = at[c] - world[jo + 12 + c]; b[c] = p[c] - world[jo + 12 + c]; }
      if (!fromTo(a, b, q)) continue;
      for (let col = 0; col < 3; col++) rotate(q, world, jo + col * 4);
    }
  }
}

function sub(a: number[], b: number[]) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function apply(m: ArrayLike<number>, p: number[]) {
  return [0, 1, 2].map((c) => m[c] * p[0] + m[4 + c] * p[1] + m[8 + c] * p[2] + m[12 + c]);
}
function segDist(p: number[], a: number[], b: number[]) {
  const ab = sub(b, a), ap = sub(p, a), bb = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  const t = bb > 0 ? Math.min(Math.max((ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / bb, 0), 1) : 0;
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}
/** The distance between segments a0-a1 and b0-b1 (and in `out`, where on a: 0-1, and the vector from b's nearest point to a's). */
function segSeg(a0: number[], a1: number[], b0: number[], b1: number[], out: Float64Array) {
  const P = new Float32Array([...a0, ...a1]), E = new Float32Array([...b0, ...b1]);
  return segSegAt(P, 0, 3, E, 0, out);
}
/** segSeg on points in arrays: a from p[a0..] to q[qa1..] (q: p, qa1: a1, unless given), b from e[b..] to e[b+3..]. (Ericson's closest points of two segments.) */
function segSegAt(p: Float32Array, a0: number, a1: number, e: Float32Array, b: number, out: Float64Array, q: Float32Array = p, qa1 = a1) {
  const d1x = q[qa1] - p[a0], d1y = q[qa1 + 1] - p[a0 + 1], d1z = q[qa1 + 2] - p[a0 + 2];
  const d2x = e[b + 3] - e[b], d2y = e[b + 4] - e[b + 1], d2z = e[b + 5] - e[b + 2];
  const rx = p[a0] - e[b], ry = p[a0 + 1] - e[b + 1], rz = p[a0 + 2] - e[b + 2];
  const A = d1x * d1x + d1y * d1y + d1z * d1z, E = d2x * d2x + d2y * d2y + d2z * d2z, F = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (A <= 1e-12 && E <= 1e-12) { s = t = 0; }
  else if (A <= 1e-12) { t = clamp01(F / E); }
  else {
    const C = d1x * rx + d1y * ry + d1z * rz;
    if (E <= 1e-12) { s = clamp01(-C / A); }
    else {
      const Bd = d1x * d2x + d1y * d2y + d1z * d2z, den = A * E - Bd * Bd;
      s = den > 1e-12 ? clamp01((Bd * F - C * E) / den) : 0;
      t = (Bd * s + F) / E;
      if (t < 0) { t = 0; s = clamp01(-C / A); } else if (t > 1) { t = 1; s = clamp01((Bd - C) / A); }
    }
  }
  const x = rx + d1x * s - d2x * t, y = ry + d1y * s - d2y * t, z = rz + d1z * s - d2z * t;
  out[0] = s; out[1] = x; out[2] = y; out[3] = z;
  return Math.hypot(x, y, z);
}
function clamp01(x: number) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function jointPoint(world: Float32Array, j: number, o: number[]) {
  return apply(world.subarray(j * 16, j * 16 + 16), o);
}
/** `M` times the point at `src[so..so+2]` (column-major), into `out[oo..]`. */
function xform(M: ArrayLike<number>, src: ArrayLike<number>, base: number, so: number, out: Float32Array, oo: number) {
  const x = src[base + so], y = src[base + so + 1], z = src[base + so + 2];
  for (let c = 0; c < 3; c++) out[oo + c] = M[c] * x + M[4 + c] * y + M[8 + c] * z + M[12 + c];
}
function xformP(M: ArrayLike<number>, p: ArrayLike<number>, out: Float32Array | number[], oo: number) {
  const x = p[0], y = p[1], z = p[2];
  for (let c = 0; c < 3; c++) out[oo + c] = M[c] * x + M[4 + c] * y + M[8 + c] * z + M[12 + c];
}
function dist3(a: Float32Array, ao: number, b: Float32Array, bo: number) {
  return Math.hypot(a[ao] - b[bo], a[ao + 1] - b[bo + 1], a[ao + 2] - b[bo + 2]);
}
/** The shortest turn taking direction `a` to direction `b`, into `q` (false if either is nothing or they already agree). */
function fromTo(a: number[], b: number[], q: number[]) {
  const la = Math.hypot(a[0], a[1], a[2]), lb = Math.hypot(b[0], b[1], b[2]);
  if (la < 1e-9 || lb < 1e-9) return false;
  const ax = a[0] / la, ay = a[1] / la, az = a[2] / la, bx = b[0] / lb, by = b[1] / lb, bz = b[2] / lb;
  const d = ax * bx + ay * by + az * bz;
  if (d > 1 - 1e-7) return false;
  let x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, w = 1 + d;
  if (w < 1e-6) { x = Math.abs(ax) < 0.9 ? 0 : -az; y = Math.abs(ax) < 0.9 ? -az : 0; z = Math.abs(ax) < 0.9 ? ay : ax; w = 0; }
  const l = Math.hypot(x, y, z, w);
  q[0] = x / l; q[1] = y / l; q[2] = z / l; q[3] = w / l;
  return true;
}
/** Turn the vector at `m[o..o+2]` by the quaternion `q`, in place. */
function rotate(q: number[], m: Float32Array, o: number) {
  const [x, y, z, w] = q, vx = m[o], vy = m[o + 1], vz = m[o + 2];
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  m[o] = vx + w * tx + (y * tz - z * ty);
  m[o + 1] = vy + w * ty + (z * tx - x * tz);
  m[o + 2] = vz + w * tz + (x * ty - y * tx);
}
