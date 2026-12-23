/**
 * Hair and cloth that swing: a model's joints named hair_* or cloth_*
 * (chains hung from the body, each ended by a joint with no bone of its own,
 * `*_end`; see scripts and the README) follow the animation only loosely.
 * Each hair chain is a string of points, simulated in the world (Verlet):
 * every point keeps its momentum, is pulled back toward where the animation
 * puts it, kept its length from the one above, and pushed out of the body: a
 * capsule round each bone of the trunk, arms and legs, and a ball for the
 * head, each sized from the mesh around it at rest, and the hair kept a
 * little further out by its own thickness, along each bone's lower part (its
 * top hangs from the body). (A bone already that near the body at rest is
 * kept only as near as it was, so a curl resting against the cheek isn't
 * flung off it, nor let further in.) Then each chain's joints are turned to
 * point along it, so the mesh they carry follows.
 *
 * Cloth (a coat, a skirt) is a sheet instead: a grid of points made from its
 * chains, a leg's width apart (see cloth.ts), simulated the same way, each
 * point kept its length from the one above and no further than it was from
 * those beside it (so it bunches, but doesn't stretch), and both the points
 * and the edges between them kept out of the limbs' outsides: a shin can't
 * pass between them. The top row is pinned where the animation puts it. The
 * mesh is carried by the grid's points, each a skinning slot of its own.
 *
 * It's stepped in steps of a fixed length (STEP), however long the frames
 * are, the animation slid to each step's own time: steps of a frame's length
 * would make the collisions and lengths stiffer at a frame cut in two than at
 * one stepped whole, so uneven frames would shake it. What's shown is the
 * last two steps' offsets from the animation (each from the animation as it
 * was at its step) blended to the frame's time (one step behind), on the
 * animation as it is now, then eased over a few hundredths of a second in
 * the figure's own frame (so it turns with her), so a contact flickering on
 * and off as a limb swings past reads as a steady push, not a shudder; and
 * the grid's points, so shown, are kept out of the limbs as they are now,
 * as the steps keep them (a step behind, or eased, a coat would show inside
 * a leg swinging into it).
 */
import { buildCloth, type ClothGrid } from './cloth';
import { invert, mul, slotMatrices, type SkinnedModel } from './rig';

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

/** How long each step is (seconds), and the most a frame takes. */
const STEP = 1 / 120, MAX_STEPS = 8;

/** The body's capsules: joint to joint (the second may be the same joint, offset: a ball). */
const CAPSULES: [string, string][] = [
  ['hips', 'spine'], ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
  ['shoulderL', 'upperArmL'], ['upperArmL', 'lowerArmL'], ['lowerArmL', 'handL'], ['handL', 'middle1L'],
  ['shoulderR', 'upperArmR'], ['upperArmR', 'lowerArmR'], ['lowerArmR', 'handR'], ['handR', 'middle1R'],
  ['upperLegL', 'lowerLegL'], ['lowerLegL', 'footL'], ['footL', 'toeL'], ['upperLegR', 'lowerLegR'], ['lowerLegR', 'footR'], ['footR', 'toeR'],
];
const TRUNK = new Set(['hips', 'spine', 'chest', 'neck']);
const LEGS = new Set(['upperLegL', 'lowerLegL', 'upperLegR', 'lowerLegR']);
/** How far down each bone its test against the body starts (the top of a bone hangs from the body, touching it: a skirt's from the hips, by the thighs' tops). */
const FROM = 0.35;

export class Dynamics {
  /** The model to draw: the one given, or, with cloth, a copy whose cloth is carried by the grid's slots (see cloth.ts). */
  readonly model: SkinnedModel;
  /** Each chain point's joint, the point above it (-1: the chain's root, pinned), and the point it's aimed at (-1: none). */
  private joint: Int32Array;
  private above: Int32Array;
  private aim: Int32Array;
  private cloth: Uint8Array;
  /** Rest length to the point above, model units. */
  private length: Float32Array;
  /** Capsules: two (joint, offset in its rest frame) ends and a radius (and the radius of nearly all the limb's mesh, that cloth is kept outside of), model units. */
  private caps: { a: number; oa: number[]; b: number; ob: number[]; r: number; rv: number; reach: number }[] = [];
  /** How near each chain point may come to each capsule (0: not tested), model units. */
  private near: Float32Array;
  /** The cloth's grid (see cloth.ts): its points come after the chains' (from `chains` on). */
  private grid: ClothGrid | null = null;
  private chains = 0;
  /** How near each grid point, and each edge, may come to each capsule (0: not tested), model units. */
  private gridNear = new Float32Array(0);
  private edgeNear = new Float32Array(0);
  /**
   * Whether each capsule is inside the sheet, for each grid point and edge
   * (1: a leg in a skirt; 0: outside it, a hand by it), as at rest; each
   * point's normal turned outward; and the capsule round the trunk's middle
   * (-1: none), whose line inside and outside are from.
   */
  private gridSide = new Int8Array(0);
  private edgeSide = new Int8Array(0);
  private outward = new Int8Array(0);
  private trunk = -1;
  /** Each grid point's way out of the sheet this step (from where the animation puts the grid), unit. */
  private normal = new Float32Array(0);
  /** Each grid point's matrix as the animation has it (its weights' blend of the slots'), its place there and where it's shown (the model's space), and its slot's matrix. */
  private gridAnim = new Float32Array(0);
  private gridGoal = new Float32Array(0);
  private gridShown = new Float32Array(0);
  private gridSlots = new Float32Array(0);
  private slotScratch = new Float32Array(0);
  private pos: Float32Array;
  private prev: Float32Array;
  private goal: Float32Array;
  private ends = new Float32Array(0);
  private orig = new Float32Array(0);
  private ready = false;
  private depth = new Float32Array(0);
  /** The figure's height at rest (its highest joint), model units. */
  private size = 1;
  /** Time not yet stepped (seconds, under a STEP), and each point's place at the last two steps, and the animation's then. */
  private due = 0;
  private posLast = new Float32Array(0);
  private goalLast = new Float32Array(0);
  private posBefore = new Float32Array(0);
  private goalBefore = new Float32Array(0);
  /** Where the animation put the points and the capsules last frame, and where they are this step (slid between). */
  private goal0 = new Float32Array(0);
  /** Each point's offset from the animation, eased (see dynamicsKnobs.smooth; the model's space), and where it's shown. */
  private off = new Float32Array(0);
  private shown = new Float32Array(0);
  private g = new Float32Array(0);
  private ends0 = new Float32Array(0);
  private endsNow = new Float32Array(0);
  /** Each capsule's middle and half its length this step (what's further than that and its radius can't touch it). */
  private capMid = new Float32Array(0);
  /** The capsules at the step before (how far each limb moved in a step). */
  private endsStep = new Float32Array(0);
  /** Scratch: a limb's move in a step where it's touched. */
  private limb = new Float32Array(3);
  /** Scratch: where on a bone it's nearest a capsule (0-1), and the way out from the capsule (unnormalised). */
  private cp = new Float64Array(4);
  private edgePoint = new Float32Array(3);
  private from = new Float32Array(3);
  readonly count: number;
  /**
   * The air (world units a second, in the world `step` is given): what
   * slows the hair, in place of the world standing still. Stepped in a frame
   * that moves with the figure (M without her travel), it's the wind there:
   * the air's own movement less hers, so the hair streams back from her at
   * speed. And a push on everything that swings (world units a second², the
   * frame's own: less her acceleration, in such a frame). Both 0 by default.
   */
  readonly wind = new Float32Array(3);
  readonly push = new Float32Array(3);

  /** `cloth`: whether its cloth swings too (false: it's carried as skinned, only the hair swings). */
  constructor(model: SkinnedModel, restWorld: Float32Array, cloth = true) {
    this.model = model;
    const J = model.joints;
    const at = (j: number) => [restWorld[j * 16 + 12], restWorld[j * 16 + 13], restWorld[j * 16 + 14]];
    for (let j = 0; j < J.length; j++) this.size = Math.max(this.size, restWorld[j * 16 + 13]);
    this.joint = this.above = this.aim = new Int32Array(0);
    this.cloth = new Uint8Array(0);
    this.length = this.near = new Float32Array(0);
    this.pos = this.prev = this.goal = new Float32Array(0);
    this.count = 0;
    if (!J.some((j) => j.name.startsWith('hair_') || (cloth && j.name.startsWith('cloth_')))) return;

    // Group rest positions by their strongest joint once. Keep mesh order
    // within each group so the head centre sums in the same order.
    const restSkin = slotMatrices(model, restWorld, new Float32Array(model.slots.length * 16));
    const P = model.positions, B = model.bones, W = model.weights, nv = P.length / 3;
    const vert = new Float32Array(nv * 3);
    const offsets: number[][] = J.map(() => []);
    for (let v = 0; v < nv; v++) {
      let best = 0, owner = 0;
      for (let k = 0; k < 4; k++) {
        const wt = W[v * 4 + k];
        if (!wt) continue;
        const o = B[v * 4 + k] * 16, s = restSkin;
        for (let c = 0; c < 3; c++) vert[v * 3 + c] += wt * (s[o + c] * P[v * 3] + s[o + 4 + c] * P[v * 3 + 1] + s[o + 8 + c] * P[v * 3 + 2] + s[o + 12 + c]);
        if (wt > best) { best = wt; owner = model.slots[B[v * 4 + k]].joint; }
      }
      offsets[owner].push(v * 3);
    }
    const distances = (joint: number, a: number[], b: number[]) => {
      const group = offsets[joint], ds = new Float64Array(group.length);
      for (let i = 0; i < group.length; i++) ds[i] = segDist(vert, a, b, group[i]);
      return ds.sort();
    };
    const scratch = new Float64Array(4);
    const quantile = (xs: Float64Array, q: number) => xs.length ? xs[Math.floor(q * (xs.length - 1))] : 0;
    const local = (j: number, p: number[]) => { const m = invert(restWorld.subarray(j * 16, j * 16 + 16)); return apply(m, p); };

    // The body: capsules round the bones, as thick as the mesh most of its vertices are outside of; the head a ball.
    const index = new Map(J.map((j, i) => [j.name, i]));
    let legWidth = Infinity;
    for (const [a, b] of CAPSULES) {
      const ja = index.get(a), jb = index.get(b);
      if (ja === undefined || jb === undefined) continue;
      const A = at(ja), Bp = at(jb);
      // (The trunk is flat, front to back, so a little thinner than most of its
      // mesh; the limbs are round. Cloth is kept off a limb's outside, as wide
      // as nearly all of it.)
      const ds = distances(ja, A, Bp);
      const r = quantile(ds, TRUNK.has(a) ? 0.35 : 0.6), rv = TRUNK.has(a) ? r : quantile(ds, 0.9), reach = TRUNK.has(a) ? r : quantile(ds, 1);
      if (r > 0) this.caps.push({ a: ja, oa: [0, 0, 0], b: jb, ob: [0, 0, 0], r, rv, reach });
      if (r > 0 && LEGS.has(a)) legWidth = Math.min(legWidth, 2 * r);
    }
    const head = index.get('head');
    if (head !== undefined) {
      const vs = offsets[head];
      if (vs.length) {
        const c = [0, 1, 2].map((k) => vs.reduce((s, o) => s + vert[o + k], 0) / vs.length);
        const r = quantile(distances(head, c, c), 0.4);
        const o = local(head, c);
        this.caps.push({ a: head, oa: o, b: head, ob: o, r, rv: r, reach: r });
      }
    }
    const nc = this.caps.length;
    const capEnds = (c: (typeof this.caps)[number]) => [apply(restWorld.subarray(c.a * 16, c.a * 16 + 16), c.oa), apply(restWorld.subarray(c.b * 16, c.b * 16 + 16), c.ob)];

    // The cloth's grid, its points a leg's width apart (none without legs: then its chains swing like hair).
    const grid = (this.grid = cloth && Number.isFinite(legWidth) ? buildCloth(model, restWorld, restSkin, legWidth) : null);
    const pts: number[] = [];
    J.forEach((j, i) => { if (/^hair_/.test(j.name) || (cloth && !grid && /^cloth_/.test(j.name))) pts.push(i); });
    const n = (this.chains = pts.length), gn = grid?.count ?? 0, all = (this.count = n + gn);
    const pointOf = new Map(pts.map((j, i) => [j, i]));
    this.joint = Int32Array.from(pts);
    this.above = Int32Array.from(pts, (j) => pointOf.get(J[j].parent) ?? -1);
    this.aim = new Int32Array(n).fill(-1);
    pts.forEach((_, i) => { if (this.above[i] >= 0 && this.aim[this.above[i]] < 0) this.aim[this.above[i]] = i; });
    this.cloth = Uint8Array.from(pts, (j) => (J[j].name.startsWith('cloth_') ? 1 : 0));
    this.length = Float32Array.from(pts, (j, i) => (this.above[i] < 0 ? 0 : Math.hypot(...sub(at(j), at(J[j].parent)))));
    for (const a of ['pos', 'prev', 'goal', 'goal0', 'off', 'posLast', 'goalLast', 'posBefore', 'goalBefore', 'shown', 'g'] as const) this[a] = new Float32Array(all * 3);
    this.ends = new Float32Array(nc * 6);
    this.ends0 = new Float32Array(this.ends.length);
    this.endsNow = new Float32Array(this.ends.length);
    this.endsStep = new Float32Array(this.ends.length);
    this.capMid = new Float32Array(nc * 4);

    // How thick each strand of hair is (a quarter of how far its mesh spreads from its bone); cloth: a sheet.
    const thick = new Float32Array(n);
    pts.forEach((j, i) => {
      if (this.cloth[i]) return;
      const up = this.above[i] >= 0 ? at(J[j].parent) : at(j), down = this.above[i] >= 0 ? at(j) : this.aim[i] >= 0 ? at(pts[this.aim[i]]) : at(j);
      thick[i] = 0.25 * quantile(distances(j, up, down), 0.5);
    });
    for (let i = 0; i < n; i++) if (!thick[i] && this.above[i] >= 0 && !this.cloth[i]) thick[i] = thick[this.above[i]];

    // How far down its chain each point is (1: hung from the root), and so how much harder it's pulled back: short hair barely sways.
    this.depth = new Float32Array(n);
    for (let i = 0; i < n; i++) this.depth[i] = this.above[i] < 0 ? 0 : this.depth[this.above[i]] + 1;

    // How near each bone (its point and the one above) may come to each capsule: its radius and the strand's thickness, or as near as it rests if nearer (not at all if it rests well inside).
    this.near = new Float32Array(n * nc);
    pts.forEach((j, i) => {
      if (this.above[i] < 0) return;
      const p = at(j), up = at(J[j].parent);
      this.caps.forEach((c, k) => {
        const [A, Bp] = capEnds(c);
        const from = up.map((x, c) => x + (p[c] - x) * FROM);
        // (A cloth bone lies on its sheet, so the sheet clears a limb only if its bone clears the limb's outside; a hair's runs down a lock's middle.)
        const d = segSeg(from, p, A, Bp, scratch), want = this.cloth[i] ? c.rv : c.r + thick[i];
        this.near[i * nc + k] = d < 0.15 * c.r ? 0 : Math.min(want, d * 0.98);
      });
    });
    if (!grid) return;

    // The grid's points and edges likewise, kept off each limb's outside (or
    // as near as they rest, if nearer); off a leg, far enough that the flat
    // cells between them clear all of it: a straight line between two points
    // a spacing apart on a circle cuts inside it, so the points go round a
    // circle as much wider as that line's half-length, by Pythagoras (a shin
    // narrower than the spacing would otherwise poke through a cell's middle).
    // (Only the legs, which the sheet wraps: an arm that big swung against
    // the coat would press it into the thigh.)
    this.model = grid.model;
    const R = grid.rest, E = grid.edges, ne = E.length / 2;
    const rp = (i: number) => [R[i * 3], R[i * 3 + 1], R[i * 3 + 2]];
    this.gridNear = new Float32Array(gn * nc);
    this.edgeNear = new Float32Array(ne * nc);
    this.caps.forEach((c, k) => {
      const [A, Bp] = capEnds(c);
      const clear = LEGS.has(J[c.a].name) ? Math.hypot(c.reach, grid.spacing / 2) : c.rv;
      const keep = (d: number) => (d < 0.15 * c.r ? 0 : Math.min(clear, d * 0.98));
      for (let i = 0; i < gn; i++) if (grid.row[i] > 0) this.gridNear[i * nc + k] = keep(segDist(rp(i), A, Bp));
      for (let e = 0; e < ne; e++) if (grid.row[E[e * 2]] > 0 || grid.row[E[e * 2 + 1]] > 0) this.edgeNear[e * nc + k] = keep(segSeg(rp(E[e * 2]), rp(E[e * 2 + 1]), A, Bp, scratch));
    });
    // Inside and outside: from the trunk's middle line (hips to spine). A
    // capsule nearer that line than the sheet where they're nearest, and no
    // higher up it than the sheet's top, is inside it (a leg in a skirt, a
    // foot under it), else outside (a hand by it, an arm above it); each point's normal
    // is turned to point away from the line. (Only what's inside is kept on
    // its side: a hand swung in against the hip pushes the coat the nearest
    // way, not on through to the hand's far side, into the thigh.)
    this.trunk = this.caps.findIndex((c) => J[c.a].name === 'hips');
    this.normal = new Float32Array(gn * 3);
    this.outward = new Int8Array(gn).fill(1);
    this.gridSide = new Int8Array(gn * nc);
    this.edgeSide = new Int8Array(ne * nc);
    if (this.trunk >= 0) {
      const [T0, T1] = capEnds(this.caps[this.trunk]), ax = sub(T1, T0), al = Math.hypot(ax[0], ax[1], ax[2]);
      const off = (p: number[]) => { const q = sub(p, T0), t = (q[0] * ax[0] + q[1] * ax[1] + q[2] * ax[2]) / (al * al); return [q[0] - ax[0] * t, q[1] - ax[1] * t, q[2] - ax[2] * t]; };
      const radius = (p: number[]) => Math.hypot(...off(p));
      const along = (p: number[]) => { const q = sub(p, T0); return (q[0] * ax[0] + q[1] * ax[1] + q[2] * ax[2]) / al; };
      let top = -Infinity;
      for (let i = 0; i < gn; i++) top = Math.max(top, along(rp(i)));
      const n = [0, 0, 0];
      for (let i = 0; i < gn; i++) if (gridNormal(grid, R, i, n)) { const o = off(rp(i)); this.outward[i] = n[0] * o[0] + n[1] * o[1] + n[2] * o[2] < 0 ? -1 : 1; }
      // (Not at an open edge, the front of a coat: a leg can come out past it, so it's pushed aside, the nearest way.)
      const open = (i: number) => grid.left[i] < 0 || grid.right[i] < 0;
      this.caps.forEach((c, k) => {
        const [A, Bp] = capEnds(c);
        const side = (p: number[]) => { segSeg(p, p, A, Bp, scratch); const q = [p[0] - scratch[1], p[1] - scratch[2], p[2] - scratch[3]]; const t = along(q); return radius(q) < radius(p) && t <= top ? 1 : 0; };
        for (let i = 0; i < gn; i++) if (this.gridNear[i * nc + k] && !open(i)) this.gridSide[i * nc + k] = side(rp(i));
        for (let e = 0; e < ne; e++) if (this.edgeNear[e * nc + k] && !open(E[e * 2]) && !open(E[e * 2 + 1])) { const a = rp(E[e * 2]), b = rp(E[e * 2 + 1]); segSeg(a, b, A, Bp, scratch); const t = scratch[0]; this.edgeSide[e * nc + k] = side(a.map((x, q) => x + (b[q] - x) * t)); }
      });
    }
    this.gridAnim = new Float32Array(gn * 16);
    this.gridGoal = new Float32Array(gn * 3);
    this.gridShown = new Float32Array(gn * 3);
    this.gridSlots = new Float32Array(gn * 16);
    this.slotScratch = new Float32Array(model.slots.length * 16);
    this.animateGrid(restWorld);
    this.gridSlots.set(this.gridAnim);
  }

  /** Start again from the animation (a new place, say). */
  reset() {
    this.ready = false;
  }

  /** The grid's slots' matrices into `skin` (the model's slots', from slotMatrices), after the model's own. */
  writeSlots(skin: Float32Array) {
    if (this.grid) skin.set(this.gridSlots, this.grid.base * 16);
  }

  /**
   * Swing the chains in `world` (each joint's matrix in the model's space,
   * as animated) for `dt` seconds, `M` taking the model's space to the
   * world's; `world` is changed in place, and the grid's slots made ready
   * for writeSlots.
   */
  step(dt: number, world: Float32Array, M: Float32Array) {
    const n = this.count, gs = this.chains;
    if (!n) return;
    if (this.grid) this.animateGrid(world);
    if (!dynamicsKnobs.on) { this.ready = false; this.gridSlots.set(this.gridAnim); return; }
    if (this.orig.length !== world.length) this.orig = new Float32Array(world.length);
    this.orig.set(world);
    const O = this.orig, pos = this.pos, prev = this.prev, goal = this.goal, ends = this.ends;
    const scale = Math.hypot(M[0], M[1], M[2]);

    // Where the animation puts each point, and the capsules, in the world (and where they were last frame).
    this.goal0.set(goal);
    this.ends0.set(ends);
    for (let i = 0; i < gs; i++) xform(M, O, this.joint[i] * 16, 12, goal, i * 3);
    for (let i = gs; i < n; i++) xform(M, this.gridGoal, 0, (i - gs) * 3, goal, i * 3);
    this.caps.forEach((c, k) => {
      const a = jointPoint(O, c.a, c.oa), b = jointPoint(O, c.b, c.ob);
      xformP(M, a, ends, k * 6);
      xformP(M, b, ends, k * 6 + 3);
    });

    // Fresh, or moved further than a stride in a frame (put somewhere else): from the animation.
    let jump = !this.ready;
    for (let i = 0; i < n && !jump; i++) if (this.pinned(i)) jump = dist3(pos, i * 3, goal, i * 3) > 0.3 * this.size * scale;
    if (jump) { pos.set(goal); prev.set(goal); this.goal0.set(goal); this.ends0.set(ends); this.endsNow.set(ends); this.endsStep.set(ends); this.off.fill(0); this.posLast.set(goal); this.goalLast.set(goal); this.posBefore.set(goal); this.goalBefore.set(goal); this.shown.set(goal); this.ready = true; this.due = 0; }

    // As many steps of STEP as fit in the time not yet stepped (at most
    // MAX_STEPS; a longer frame's rest is dropped), each with the animation
    // slid from last frame's places to this one's as far as its time is
    // between them.
    const span = Math.min(Math.max(dt, 0), 1 / 15), h = STEP;
    this.due += span;
    const nc = this.caps.length, near = this.near, cp = this.cp, from = this.from, g = this.g, g0 = this.goal0, e0 = this.ends0, E = this.endsNow;
    const far = this.far;
    for (let s = 0; this.due >= h; s++) {
      if (s === MAX_STEPS) { this.due = 0; break; }
      this.due -= h;
      const f = span > 0 ? 1 - this.due / span : 1;
      for (let k = 0; k < g.length; k++) g[k] = g0[k] + (goal[k] - g0[k]) * f;
      this.endsStep.set(E);
      for (let k = 0; k < E.length; k++) E[k] = e0[k] + (ends[k] - e0[k]) * f;
      for (let k = 0; k < nc; k++) {
        const b = k * 6, m = this.capMid;
        for (let c = 0; c < 3; c++) m[k * 4 + c] = (E[b + c] + E[b + 3 + c]) / 2;
        m[k * 4 + 3] = Math.hypot(E[b + 3] - E[b], E[b + 4] - E[b + 1], E[b + 5] - E[b + 2]) / 2;
      }
      if (this.grid) this.gridNormals(g.subarray(gs * 3));
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        if (this.pinned(i)) { for (let c = 0; c < 3; c++) prev[o + c] = pos[o + c] = g[o + c]; continue; }
        const kind = i >= gs || this.cloth[i] ? dynamicsKnobs.cloth : dynamicsKnobs.hair;
        const depth = i >= gs ? this.grid!.row[i - gs] : this.depth[i];
        const pull = 1 - Math.exp(-kind.follow * (1 + 1.5 / depth) * h);
        const keep = Math.pow(kind.keep, h * 60);
        for (let c = 0; c < 3; c++) {
          const air = this.wind[c] * h, v = (pos[o + c] - prev[o + c] - air) * keep + air + this.push[c] * h * h;
          prev[o + c] = pos[o + c];
          pos[o + c] += v;
          pos[o + c] += (g[o + c] - pos[o + c]) * pull;
        }
      }
      // (Parents first: each point its length from the one above, then out
      // of the body; a few times over, each pass taking a bone's push at its
      // nearest point, not levered out to its end, so it settles against the
      // body instead of overshooting and falling back in, step after step.)
      for (let pass = 0; pass < dynamicsKnobs.passes; pass++) {
        for (let i = 0; i < gs; i++) {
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
          let px = 0, py = 0, pz = 0, hits = 0, lx = 0, ly = 0, lz = 0;
          for (let k = 0; k < nc; k++) {
            const want = near[i * nc + k] * scale;
            if (!want || far(pos, o, k, want + this.length[i] * scale)) continue;
            const e = k * 6;
            for (let c = 0; c < 3; c++) from[c] = pos[ou + c] + (pos[o + c] - pos[ou + c]) * FROM;
            const r = segSegAt(from, 0, 3, E, e, cp, pos, o);
            if (r >= want || r < 1e-9) continue;
            const f = (want - r) / r;
            px += cp[1] * f; py += cp[2] * f; pz += cp[3] * f; hits++;
            limbMove(E, this.endsStep, e, pos, o, this.limb); lx += this.limb[0]; ly += this.limb[1]; lz += this.limb[2];
          }
          if (hits) {
            // (Moved out without gaining speed from it: slid along the body, not bounced off it.)
            const f = 1 / Math.sqrt(hits);
            contact(pos, prev, o, px * f, py * f, pz * f, lx / hits, ly / hits, lz / hits);
            dx = pos[o] - pos[ou]; dy = pos[o + 1] - pos[ou + 1]; dz = pos[o + 2] - pos[ou + 2];
            const d2 = Math.hypot(dx, dy, dz);
            if (d2 > 1e-9) { const f = L / d2; pos[o] = pos[ou] + dx * f; pos[o + 1] = pos[ou + 1] + dy * f; pos[o + 2] = pos[ou + 2] + dz * f; }
          }
        }
        if (this.grid) this.solveGrid(scale);
      }
      this.posBefore.set(this.posLast); this.goalBefore.set(this.goalLast);
      this.posLast.set(pos); this.goalLast.set(g);
    }

    // What's shown: each point's offset from where the animation puts it,
    // the last two steps' (each from the animation as it was at its step)
    // blended to the frame's time, one step behind, on the animation as it
    // is now; eased over `smooth` seconds as the figure has it (turned with
    // it: an offset from a moment ago, in the world, would be the wrong way
    // round a figure turning on the spot), so a contact that flickers on and
    // off from step to step, a lock between a swinging arm and the chest,
    // shows as a steady push. Then the grid's points out of the body as it is
    // now, as the steps keep them (see below).
    const ease = dynamicsKnobs.smooth > 0 ? 1 - Math.exp(-span / dynamicsKnobs.smooth) : 1;
    const off = this.off, shown = this.shown, inv = invert(M), t = this.due / h;
    const last = this.posLast, lastGoal = this.goalLast, before = this.posBefore, beforeGoal = this.goalBefore;
    const N = this.normal, u = [0, 0, 0], mid = this.capMid;
    // (The capsules' middles and half-lengths as they are now, for `far`.)
    for (let k = 0; k < nc; k++) {
      const b = k * 6;
      for (let c = 0; c < 3; c++) mid[k * 4 + c] = (ends[b + c] + ends[b + 3 + c]) / 2;
      mid[k * 4 + 3] = Math.hypot(ends[b + 3] - ends[b], ends[b + 4] - ends[b + 1], ends[b + 5] - ends[b + 2]) / 2;
    }
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      if (this.pinned(i)) { off[o] = off[o + 1] = off[o + 2] = 0; for (let c = 0; c < 3; c++) shown[o + c] = goal[o + c]; continue; }
      // (In the world, then the model's space.)
      const bx = before[o] - beforeGoal[o], by = before[o + 1] - beforeGoal[o + 1], bz = before[o + 2] - beforeGoal[o + 2];
      const wx = bx + (last[o] - lastGoal[o] - bx) * t, wy = by + (last[o + 1] - lastGoal[o + 1] - by) * t, wz = bz + (last[o + 2] - lastGoal[o + 2] - bz) * t;
      for (let c = 0; c < 3; c++) off[o + c] += (inv[c] * wx + inv[4 + c] * wy + inv[8 + c] * wz - off[o + c]) * ease;
      for (let c = 0; c < 3; c++) shown[o + c] = goal[o + c] + M[c] * off[o] + M[4 + c] * off[o + 1] + M[8 + c] * off[o + 2];
      // (A grid point shown in a limb as it is now, out of it as the steps
      // put it out, and its offset with it: a step behind, or eased from
      // offsets either side of a swinging leg, it could be in the leg.)
      if (i < gs) continue;
      const g = i - gs;
      let moved = false;
      for (let k = 0; k < nc; k++) {
        const want = this.gridNear[g * nc + k] * scale, side = this.gridSide[g * nc + k];
        if (!want || (!side && far(shown, o, k, want))) continue;
        const r = segSegAt(shown, o, o, ends, k * 6, cp);
        if (side && cp[1] * N[g * 3] + cp[2] * N[g * 3 + 1] + cp[3] * N[g * 3 + 2] < 0) {
          for (let c = 0; c < 3; c++) u[c] = N[g * 3 + c];
          const x = exitAlong(shown, o, u, ends, k * 6, want);
          if (x > 0) { for (let c = 0; c < 3; c++) shown[o + c] += u[c] * x; moved = true; }
        } else if (r < want && r > 1e-9) {
          const f = (want - r) / r;
          for (let c = 0; c < 3; c++) shown[o + c] += cp[1 + c] * f;
          moved = true;
        }
      }
      if (moved) {
        const dx = shown[o] - goal[o], dy = shown[o + 1] - goal[o + 1], dz = shown[o + 2] - goal[o + 2];
        for (let c = 0; c < 3; c++) off[o + c] = inv[c] * dx + inv[4 + c] * dy + inv[8 + c] * dz;
      }
    }
    this.aimJoints(world, M, O);
    this.frameGrid(M);
  }

  /** Whether the point at p[o..] is further from capsule k than it reaches, and `w` more (it can't touch it). */
  private far = (p: Float32Array, o: number, k: number, w: number) => {
    const m = this.capMid, b = k * 4, x = p[o] - m[b], y = p[o + 1] - m[b + 1], z = p[o + 2] - m[b + 2], r = m[b + 3] + w;
    return x * x + y * y + z * z > r * r;
  };

  /** Whether point `i` is pinned where the animation puts it (a chain's root, the grid's top row). */
  private pinned(i: number) {
    return i < this.chains ? this.above[i] < 0 : this.grid!.row[i - this.chains] === 0;
  }

  /**
   * One pass over the grid: each edge its length (down a column) or no
   * longer than it was (across a row), then the points and edges out of the
   * body, every push on a point averaged and taken from where it was too
   * (moved out, not sped up).
   */
  private solveGrid(scale: number) {
    const G = this.grid!, gs = this.chains, pos = this.pos, prev = this.prev, Ed = G.edges, ne = Ed.length / 2;
    for (let e = 0; e < ne; e++) {
      const a = gs + Ed[e * 2], b = gs + Ed[e * 2 + 1];
      const ia = G.row[a - gs] ? 1 : 0, ib = G.row[b - gs] ? 1 : 0;
      if (!ia && !ib) continue;
      const oa = a * 3, ob = b * 3, L = G.length[e] * scale;
      const dx = pos[ob] - pos[oa], dy = pos[ob + 1] - pos[oa + 1], dz = pos[ob + 2] - pos[oa + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-9 || (G.across[e] && d <= L)) continue;
      const f = (d - L) / d / (ia + ib);
      pos[oa] += dx * f * ia; pos[oa + 1] += dy * f * ia; pos[oa + 2] += dz * f * ia;
      pos[ob] -= dx * f * ib; pos[ob + 1] -= dy * f * ib; pos[ob + 2] -= dz * f * ib;
    }
    // Out of the body: each point (and each edge's nearest point) in a
    // capsule, the nearest way out; but one on the wrong side of a capsule
    // inside the sheet (a shin through it), along the sheet's normal to the
    // capsule's far side. (The nearest way out of a limb through the sheet
    // runs along the sheet, and would only widen the hole round it.)
    const nc = this.caps.length, E = this.endsNow, cp = this.cp, N = this.normal;
    const gn = G.count, u = [0, 0, 0];
    // (Each moved at once, and its speed into the body dropped: moved out, not sped up, and not on back in.)
    const move = (i: number, x: number, y: number, z: number, lx: number, ly: number, lz: number) => contact(pos, prev, (gs + i) * 3, x, y, z, lx, ly, lz);
    const L = this.limb, Ep = this.endsStep;
    for (let i = 0; i < gn; i++) {
      if (!G.row[i]) continue;
      const o = (gs + i) * 3;
      // (A point's pushes from all the capsules at once, averaged where they meet: caught between two legs, it's pushed out by both, not by one then back by the other.)
      let px = 0, py = 0, pz = 0, hits = 0, lx = 0, ly = 0, lz = 0;
      for (let k = 0; k < nc; k++) {
        const want = this.gridNear[i * nc + k] * scale, side = this.gridSide[i * nc + k];
        if (!want || (!side && this.far(pos, o, k, want))) continue;
        const r = segSegAt(pos, o, o, E, k * 6, cp);
        // (The limb's nearest point outward of it: through the sheet.)
        if (side && cp[1] * N[i * 3] + cp[2] * N[i * 3 + 1] + cp[3] * N[i * 3 + 2] < 0) {
          for (let c = 0; c < 3; c++) u[c] = N[i * 3 + c];
          const t = exitAlong(pos, o, u, E, k * 6, want);
          if (t <= 0) continue;
          px += u[0] * t; py += u[1] * t; pz += u[2] * t; hits++;
          limbMove(E, Ep, k * 6, pos, o, L); lx += L[0]; ly += L[1]; lz += L[2];
          continue;
        }
        if (r >= want || r < 1e-9) continue;
        const f = (want - r) / r;
        px += cp[1] * f; py += cp[2] * f; pz += cp[3] * f; hits++;
        limbMove(E, Ep, k * 6, pos, o, L); lx += L[0]; ly += L[1]; lz += L[2];
      }
      if (hits) { const f = 1 / Math.sqrt(hits); move(i, px * f, py * f, pz * f, lx / hits, ly / hits, lz / hits); }
    }
    // (An edge's nearest point to a limb moved out, its ends by their shares,
    // so that point moves the whole way: a shin can't pass between two points.)
    const q = this.edgePoint;
    for (let e = 0; e < ne; e++) {
      const a = Ed[e * 2], b = Ed[e * 2 + 1], fa = G.row[a] ? 1 : 0, fb = G.row[b] ? 1 : 0;
      for (let k = 0; k < nc; k++) {
        const want = this.edgeNear[e * nc + k] * scale, side = this.edgeSide[e * nc + k];
        if (!want || (!side && this.far(pos, (gs + a) * 3, k, want + G.length[e] * scale))) continue;
        const r = segSegAt(pos, (gs + a) * 3, (gs + b) * 3, E, k * 6, cp), s = cp[0];
        let px = cp[1], py = cp[2], pz = cp[3], f = (want - r) / r;
        for (let c = 0; c < 3; c++) q[c] = pos[(gs + a) * 3 + c] * (1 - s) + pos[(gs + b) * 3 + c] * s;
        for (let c = 0; c < 3; c++) u[c] = (N[a * 3 + c] * (1 - s) + N[b * 3 + c] * s) * side;
        const ul = Math.hypot(u[0], u[1], u[2]);
        if (side && ul > 1e-9 && px * u[0] + py * u[1] + pz * u[2] < 0) {
          for (let c = 0; c < 3; c++) u[c] /= ul;
          f = exitAlong(q, 0, u, E, k * 6, want);
          if (f <= 0) continue;
          px = u[0]; py = u[1]; pz = u[2];
        } else if (r >= want || r < 1e-9) continue;
        // (Its ends' shares of the move, (1 - s) and s, scaled so the point moves f; an end pinned moves none, and the other at most twice as far.)
        const sa = (1 - s) * fa, sb = s * fb, k2 = sa * sa + sb * sb;
        if (k2 < 1e-9) continue;
        const wa = Math.min(sa / k2, 2) * f, wb = Math.min(sb / k2, 2) * f;
        limbMove(E, Ep, k * 6, q, 0, L);
        if (fa) move(a, px * wa, py * wa, pz * wa, L[0], L[1], L[2]);
        if (fb) move(b, px * wb, py * wb, pz * wb, L[0], L[1], L[2]);
      }
    }
  }

  /** Each grid point's normal, turned outward, from the grid at `Q` (where the animation puts it this step, the world). */
  private gridNormals(Q: Float32Array) {
    const G = this.grid!, N = this.normal, n = [0, 0, 0];
    for (let i = 0; i < G.count; i++) {
      const ok = gridNormal(G, Q, i, n), o = this.outward[i];
      for (let c = 0; c < 3; c++) N[i * 3 + c] = ok ? n[c] * o : 0;
    }
  }

  /** Each grid point's matrix as the animation has it (its slots' blend, from `world`, the joints' matrices), and its place by it (the model's space). */
  private animateGrid(world: Float32Array) {
    const G = this.grid!, S = this.slotScratch, slots = G.model.slots, A = this.gridAnim, goal = this.gridGoal;
    A.fill(0);
    for (let i = 0; i < G.count; i++) {
      for (let k = 0; k < 4; k++) {
        const w = G.weight[i * 4 + k];
        if (!w) continue;
        const s = G.slot[i * 4 + k];
        mulInto(S, s * 16, world, slots[s].joint * 16, slots[s].ibm, 0);
        for (let c = 0; c < 16; c++) A[i * 16 + c] += w * S[s * 16 + c];
      }
      const b = G.bind, o = i * 16, x = b[i * 3], y = b[i * 3 + 1], z = b[i * 3 + 2];
      for (let c = 0; c < 3; c++) goal[i * 3 + c] = A[o + c] * x + A[o + 4 + c] * y + A[o + 8 + c] * z + A[o + 12 + c];
    }
  }

  /**
   * Each grid point's slot: its animated matrix, then turned and moved as
   * its frame (down its column, across its row) is from where the animation
   * puts it to where it's shown.
   */
  private frameGrid(M: Float32Array) {
    const G = this.grid;
    if (!G) return;
    const inv = invert(M), gs = this.chains, sh = this.gridShown, fg = [0, 0, 0, 0, 0, 0, 0, 0, 0], fs = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < G.count; i++) xform(inv, this.shown, 0, (gs + i) * 3, sh, i * 3);
    const D = new Float32Array(16), q = [0, 0, 0, 0];
    D[15] = 1;
    for (let i = 0; i < G.count; i++) {
      const okG = frameAt(G, this.gridGoal, i, fg), okS = frameAt(G, sh, i, fs);
      // (The turn: the shown frame's axes times the animated one's; with no way across, the shortest turn of its way down.)
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) D[c * 4 + r] = r === c ? 1 : 0;
      if (okG === 2 && okS === 2) {
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) D[c * 4 + r] = fs[r] * fg[c] + fs[3 + r] * fg[3 + c] + fs[6 + r] * fg[6 + c];
      } else if (okG && okS && fromTo(fg.slice(0, 3), fs.slice(0, 3), q)) {
        for (let c = 0; c < 3; c++) rotate(q, D, c * 4);
      }
      for (let r = 0; r < 3; r++) D[12 + r] = sh[i * 3 + r] - (D[r] * this.gridGoal[i * 3] + D[4 + r] * this.gridGoal[i * 3 + 1] + D[8 + r] * this.gridGoal[i * 3 + 2]);
      mulInto(this.gridSlots, i * 16, D, 0, this.gridAnim, i * 16);
    }
  }

  /** Each chain's joints turned to point along it. */
  private aimJoints(world: Float32Array, M: Float32Array, O: Float32Array) {
    const n = this.chains, pos = this.shown;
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
function segDist(p: ArrayLike<number>, a: number[], b: number[], offset = 0) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const x = p[offset] - a[0], y = p[offset + 1] - a[1], z = p[offset + 2] - a[2];
  const bb = dx * dx + dy * dy + dz * dz;
  const t = bb > 0 ? Math.min(Math.max((x * dx + y * dy + z * dz) / bb, 0), 1) : 0;
  return Math.hypot(x - dx * t, y - dy * t, z - dz * t);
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
/** Point `i`'s frame in `Q` (places, the model's space) into `out`: its way down its column, across its row, and out (2), only down (1), or none (0). */
function frameAt(G: ClothGrid, Q: Float32Array, i: number, out: number[]) {
  const a = G.down[i] >= 0 ? G.down[i] : i, b = G.up[i] >= 0 ? G.up[i] : i, l = G.left[i] >= 0 ? G.left[i] : i, r = G.right[i] >= 0 ? G.right[i] : i;
  let dx = Q[a * 3] - Q[b * 3], dy = Q[a * 3 + 1] - Q[b * 3 + 1], dz = Q[a * 3 + 2] - Q[b * 3 + 2];
  const dl = Math.hypot(dx, dy, dz);
  if (dl < 1e-9) return 0;
  dx /= dl; dy /= dl; dz /= dl;
  out[0] = dx; out[1] = dy; out[2] = dz;
  let ax = Q[r * 3] - Q[l * 3], ay = Q[r * 3 + 1] - Q[l * 3 + 1], az = Q[r * 3 + 2] - Q[l * 3 + 2];
  const t = ax * dx + ay * dy + az * dz;
  ax -= dx * t; ay -= dy * t; az -= dz * t;
  const al = Math.hypot(ax, ay, az);
  if (al < 1e-9) return 1;
  ax /= al; ay /= al; az /= al;
  out[3] = ax; out[4] = ay; out[5] = az;
  out[6] = dy * az - dz * ay; out[7] = dz * ax - dx * az; out[8] = dx * ay - dy * ax;
  return 2;
}
/** a × b into out[o..o+15] (column-major), a from a[ao..], b from b[bo..] (neither out). */
function mulInto(out: Float32Array, o: number, a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number) {
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      out[o + c * 4 + r] = a[ao + r] * b[bo + c * 4] + a[ao + 4 + r] * b[bo + c * 4 + 1] + a[ao + 8 + r] * b[bo + c * 4 + 2] + a[ao + 12 + r] * b[bo + c * 4 + 3];
}
/** Point `i`'s normal in `Q` (the grid's places): down its column across its row, unit, into `out` (false if it has no way across). */
function gridNormal(G: ClothGrid, Q: ArrayLike<number>, i: number, out: number[]) {
  const a = G.down[i] >= 0 ? G.down[i] : i, b = G.up[i] >= 0 ? G.up[i] : i, l = G.left[i] >= 0 ? G.left[i] : i, r = G.right[i] >= 0 ? G.right[i] : i;
  const dx = Q[a * 3] - Q[b * 3], dy = Q[a * 3 + 1] - Q[b * 3 + 1], dz = Q[a * 3 + 2] - Q[b * 3 + 2];
  const ax = Q[r * 3] - Q[l * 3], ay = Q[r * 3 + 1] - Q[l * 3 + 1], az = Q[r * 3 + 2] - Q[l * 3 + 2];
  const x = dy * az - dz * ay, y = dz * ax - dx * az, z = dx * ay - dy * ax, l2 = Math.hypot(x, y, z);
  if (l2 < 1e-12) return false;
  out[0] = x / l2; out[1] = y / l2; out[2] = z / l2;
  return true;
}
/**
 * How far along `u` (unit) the point at p[o..] must go to leave the capsule
 * e[b..b+5] grown to radius `w` on its far side (0 if that way doesn't meet
 * it, or it's out already): the far end of the ray's span inside it.
 */
function exitAlong(p: ArrayLike<number>, o: number, u: number[], e: Float32Array, b: number, w: number) {
  const qx = p[o] - e[b], qy = p[o + 1] - e[b + 1], qz = p[o + 2] - e[b + 2];
  const dx = e[b + 3] - e[b], dy = e[b + 4] - e[b + 1], dz = e[b + 5] - e[b + 2], L2 = dx * dx + dy * dy + dz * dz;
  let out = -Infinity;
  // (The capsule's convex, so the ray leaves it where it leaves the last of its parts: the round middle, between its ends, and the ball at each end.)
  const ball = (cx: number, cy: number, cz: number) => {
    const ub = u[0] * cx + u[1] * cy + u[2] * cz, disc = ub * ub - (cx * cx + cy * cy + cz * cz - w * w);
    if (disc >= 0) out = Math.max(out, -ub + Math.sqrt(disc));
  };
  ball(qx, qy, qz);
  ball(qx - dx, qy - dy, qz - dz);
  if (L2 > 1e-12) {
    const qa = (qx * dx + qy * dy + qz * dz) / L2, ua = (u[0] * dx + u[1] * dy + u[2] * dz) / L2;
    const px = qx - dx * qa, py = qy - dy * qa, pz = qz - dz * qa, vx = u[0] - dx * ua, vy = u[1] - dy * ua, vz = u[2] - dz * ua;
    const A = vx * vx + vy * vy + vz * vz, B = px * vx + py * vy + pz * vz, C = px * px + py * py + pz * pz - w * w;
    const disc = B * B - A * C;
    if (A > 1e-12 && disc >= 0) {
      const t1 = (-B - Math.sqrt(disc)) / A, t2 = (-B + Math.sqrt(disc)) / A;
      // (Clipped to between the ends: where along the bone the ray is, qa + ua t, from 0 to 1.)
      let lo = t1, hi = t2;
      if (Math.abs(ua) > 1e-12) { const s0 = -qa / ua, s1 = (1 - qa) / ua; lo = Math.max(lo, Math.min(s0, s1)); hi = Math.min(hi, Math.max(s0, s1)); }
      else if (qa < 0 || qa > 1) hi = -Infinity;
      if (hi >= lo) out = Math.max(out, hi);
    }
  }
  return out > 0 ? out : 0;
}
/**
 * Point o of `pos` moved out of the body by (x, y, z), and its speed (from
 * `prev`) into the body along that way, against the limb's own (its move in
 * a step, l), dropped, the rest kept: moved out, not sped up by the move (it
 * would bounce), not still heading back in (it would go in again next step,
 * and out, a chatter), and carried along by a limb pushing it (a hem a calf
 * kicks back), not shoved again every step.
 */
function contact(pos: Float32Array, prev: Float32Array, o: number, x: number, y: number, z: number, lx: number, ly: number, lz: number) {
  const l = Math.hypot(x, y, z);
  const vn = l > 1e-12 ? ((pos[o] - prev[o] - lx) * x + (pos[o + 1] - prev[o + 1] - ly) * y + (pos[o + 2] - prev[o + 2] - lz) * z) / l : 0;
  const drop = vn < 0 ? vn / l : 0;
  pos[o] += x; pos[o + 1] += y; pos[o + 2] += z;
  prev[o] += x + x * drop; prev[o + 1] += y + y * drop; prev[o + 2] += z + z * drop;
}
/** How far the capsule e[b..b+5] moved in a step (from ep, where it was) at its point nearest p[o..], into `out`. */
function limbMove(e: Float32Array, ep: Float32Array, b: number, p: ArrayLike<number>, o: number, out: Float32Array) {
  const dx = e[b + 3] - e[b], dy = e[b + 4] - e[b + 1], dz = e[b + 5] - e[b + 2], L2 = dx * dx + dy * dy + dz * dz;
  const t = L2 > 1e-12 ? Math.min(Math.max(((p[o] - e[b]) * dx + (p[o + 1] - e[b + 1]) * dy + (p[o + 2] - e[b + 2]) * dz) / L2, 0), 1) : 0;
  for (let c = 0; c < 3; c++) out[c] = (e[b + c] - ep[b + c]) * (1 - t) + (e[b + 3 + c] - ep[b + 3 + c]) * t;
}
