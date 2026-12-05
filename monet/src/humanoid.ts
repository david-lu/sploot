/**
 * monet's own character: a low-poly hiker, built here rather than loaded
 * (no files to fetch), skinned to a 22-joint skeleton, with idle, walk, run,
 * air and landing clips authored as joint curves. Adult proportions (about
 * seven and a half heads tall, slim limbs), muted outdoor colours, a small
 * daypack; bright colours, shaded round (each vertex's normal the average of
 * the triangles round it).
 *
 * Model space: y up, facing +z, the character's left along +x, feet at y 0,
 * about 1 tall. A rest pose with no rotations, so each clip's angles are
 * plain bends: about x, positive tips a limb that hangs down backward (and
 * the torso forward), negative swings it forward; a knee bends back with
 * positive x, an elbow forward with negative x; a foot's toe goes down with
 * positive x.
 */
import type { Vec3 } from 'sploot';
import { euler, type Clip, type Joint, type Quat, type SkinnedModel, type Track } from './rig';

// --- The skeleton (rest positions in the model's space; parents first).
const S = ['L', 'R'] as const;
type Side = (typeof S)[number];
const sx = (s: Side) => (s === 'L' ? 1 : -1);

interface J { name: string; parent: string | null; at: Vec3 }
const HIPS_Y = 0.53;
/** How the clips' heights scale (they were first written for legs this much shorter). */
const LEG = 0.47 / 0.355;
const skeleton: J[] = [
  { name: 'root', parent: null, at: [0, 0, 0] },
  { name: 'hips', parent: 'root', at: [0, HIPS_Y, 0] },
  { name: 'spine', parent: 'hips', at: [0, 0.62, 0] },
  { name: 'chest', parent: 'spine', at: [0, 0.71, 0] },
  { name: 'neck', parent: 'chest', at: [0, 0.84, 0] },
  { name: 'head', parent: 'neck', at: [0, 0.885, 0.006] },
  ...S.flatMap((s): J[] => [
    { name: `upperLeg${s}`, parent: 'hips', at: [sx(s) * 0.05, 0.515, 0] },
    { name: `lowerLeg${s}`, parent: `upperLeg${s}`, at: [sx(s) * 0.052, 0.285, 0.006] },
    { name: `foot${s}`, parent: `lowerLeg${s}`, at: [sx(s) * 0.054, 0.048, -0.004] },
    { name: `toe${s}`, parent: `foot${s}`, at: [sx(s) * 0.054, 0.014, 0.085] },
    { name: `shoulder${s}`, parent: 'chest', at: [sx(s) * 0.03, 0.81, 0] },
    { name: `upperArm${s}`, parent: `shoulder${s}`, at: [sx(s) * 0.112, 0.808, -0.004] },
    { name: `lowerArm${s}`, parent: `upperArm${s}`, at: [sx(s) * 0.126, 0.64, -0.01] },
    { name: `hand${s}`, parent: `lowerArm${s}`, at: [sx(s) * 0.132, 0.488, 0] },
  ]),
];
const J_INDEX = new Map(skeleton.map((j, i) => [j.name, i]));
const ji = (name: string) => J_INDEX.get(name)!;
const posOf = (name: string) => skeleton[ji(name)].at;

// --- Colours: bright, as a hiker's are, so the figure stands out from the scene.
const C = {
  skin: [0.96, 0.76, 0.62], hair: [0.36, 0.22, 0.13], lip: [0.86, 0.5, 0.45], eye: [0.14, 0.11, 0.1],
  jacket: [0.93, 0.34, 0.2], jacketDark: [0.78, 0.25, 0.15], trousers: [0.3, 0.42, 0.66],
  boot: [0.58, 0.37, 0.2], sole: [0.22, 0.18, 0.15], pack: [0.98, 0.78, 0.26], packDark: [0.86, 0.6, 0.17],
} satisfies Record<string, number[]>;
type Rgb = number[];

// --- Building the mesh.
type Weights = [string, number][];

class Mesh {
  pos: number[] = []; nrm: number[] = []; col: number[] = []; bones: number[] = []; wts: number[] = []; idx: number[] = [];
  vert(p: Vec3, n: Vec3, c: Rgb, w: Weights) {
    this.pos.push(...p);
    this.nrm.push(...n);
    this.col.push(c[0], c[1], c[2]);
    const list = w.slice(0, 4);
    const total = list.reduce((s, [, x]) => s + x, 0) || 1;
    for (let k = 0; k < 4; k++) {
      this.bones.push(list[k] ? ji(list[k][0]) : 0);
      this.wts.push(list[k] ? list[k][1] / total : 0);
    }
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }

  /**
   * A tube along y through horizontal rings (an ellipse each, `sides`
   * corners, turned by `twist`), capped at both ends: limbs and the body.
   */
  loft(rings: { y: number; c: [number, number]; r: [number, number]; w: Weights; col?: Rgb }[], sides: number, col: Rgb, twist = 0) {
    const ids: number[][] = rings.map((ring) => {
      const out: number[] = [];
      for (let k = 0; k < sides; k++) {
        const a = twist + (k / sides) * Math.PI * 2;
        const dx = Math.sin(a), dz = Math.cos(a);
        out.push(this.vert([ring.c[0] + dx * ring.r[0], ring.y, ring.c[1] + dz * ring.r[1]], [dx, 0, dz], ring.col ?? col, ring.w));
      }
      return out;
    });
    for (let i = 0; i + 1 < ids.length; i++) {
      const a = ids[i], b = ids[i + 1];
      const up = rings[i + 1].y > rings[i].y;
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides;
        if (up) { this.tri(a[k], a[k1], b[k1]); this.tri(a[k], b[k1], b[k]); }
        else { this.tri(a[k], b[k1], a[k1]); this.tri(a[k], b[k], b[k1]); }
      }
    }
    // Caps: a fan to the middle of the first and last ring.
    for (const [i, dir] of [[0, -1], [rings.length - 1, 1]] as const) {
      const ring = rings[i];
      const top = (rings[rings.length - 1].y > rings[0].y ? 1 : -1) * dir;
      const mid = this.vert([ring.c[0], ring.y, ring.c[1]], [0, top, 0], ring.col ?? col, ring.w);
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides;
        if (top > 0) this.tri(ids[i][k], ids[i][k1], mid); else this.tri(ids[i][k1], ids[i][k], mid);
      }
    }
  }

  /** A box from `lo` to `hi`, its top narrowed by `taper` (a share; a softer shape). */
  box(lo: Vec3, hi: Vec3, col: Rgb, w: Weights, taper = 0) {
    const v: number[] = [];
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? hi[0] : lo[0], y = i & 2 ? hi[1] : lo[1], z = i & 4 ? hi[2] : lo[2];
      const cx = (lo[0] + hi[0]) / 2, cz = (lo[2] + hi[2]) / 2;
      const k = i & 2 ? 1 - taper : 1;
      const p: Vec3 = [cx + (x - cx) * k, y, cz + (z - cz) * k];
      v.push(this.vert(p, norm([x - cx, y - (lo[1] + hi[1]) / 2, z - cz]), col, w));
    }
    // Faces (outward, counter-clockwise).
    const f = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    for (const [a, b, c, d] of f) { this.tri(v[a], v[b], v[c]); this.tri(v[a], v[c], v[d]); }
  }

  /** A low-poly ellipsoid (`seg` round, `rings` down), coloured by its normal if `colAt`. */
  blob(c: Vec3, r: Vec3, col: Rgb, w: Weights, seg = 8, rings = 5, colAt?: (n: Vec3) => Rgb) {
    const ids: number[][] = [];
    for (let i = 0; i <= rings; i++) {
      const t = (i / rings) * Math.PI;
      const row: number[] = [];
      for (let k = 0; k < seg; k++) {
        const a = (k / seg) * Math.PI * 2 + (i % 2) * (Math.PI / seg);
        const n: Vec3 = [Math.sin(t) * Math.sin(a), Math.cos(t), Math.sin(t) * Math.cos(a)];
        row.push(this.vert([c[0] + n[0] * r[0], c[1] + n[1] * r[1], c[2] + n[2] * r[2]], n, colAt?.(n) ?? col, w));
        if (i === 0 || i === rings) break;  // one vertex at each pole
      }
      ids.push(row);
    }
    for (let i = 0; i < rings; i++) {
      const a = ids[i], b = ids[i + 1];
      if (a.length === 1) { for (let k = 0; k < seg; k++) this.tri(a[0], b[k], b[(k + 1) % seg]); continue; }
      if (b.length === 1) { for (let k = 0; k < seg; k++) this.tri(a[k], b[0], a[(k + 1) % seg]); continue; }
      for (let k = 0; k < seg; k++) {
        const k1 = (k + 1) % seg;
        if (i % 2 === 0) { this.tri(a[k], b[k], a[k1]); this.tri(a[k1], b[k], b[k1]); }
        else { this.tri(a[k], b[k], b[k1]); this.tri(a[k], b[k1], a[k1]); }
      }
    }
  }
}

/**
 * Each vertex's normal for round shading: the triangles round it, weighted
 * by their area (a box's corner leans out evenly, a ring of a tube points
 * out of it, tilted as the tube narrows).
 */
function smoothNormals(pos: number[], idx: number[]): Float32Array {
  const n = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    const e1 = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
    const e2 = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
    // (The cross product's length is twice the area: weighted by it.)
    const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) n[v + k] += f[k];
  }
  for (let v = 0; v < n.length; v += 3) {
    const l = Math.hypot(n[v], n[v + 1], n[v + 2]) || 1;
    n[v] /= l; n[v + 1] /= l; n[v + 2] /= l;
  }
  return n;
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

const EYE_Y = 0.94;

function buildMesh() {
  const m = new Mesh();
  // Body: hips to shoulders, a jacket over trousers.
  m.loft([
    { y: 0.48, c: [0, 0], r: [0.082, 0.058], w: [['hips', 1]], col: C.trousers },
    { y: 0.55, c: [0, 0], r: [0.088, 0.062], w: [['hips', 1]], col: C.trousers },
    { y: 0.565, c: [0, 0.002], r: [0.091, 0.065], w: [['hips', 0.7], ['spine', 0.3]], col: C.jacketDark },
    { y: 0.63, c: [0, 0.004], r: [0.083, 0.058], w: [['spine', 1]] },
    { y: 0.72, c: [0, 0.008], r: [0.096, 0.066], w: [['spine', 0.3], ['chest', 0.7]] },
    { y: 0.79, c: [0, 0.006], r: [0.1, 0.064], w: [['chest', 1]] },
    { y: 0.826, c: [0, 0.002], r: [0.084, 0.056], w: [['chest', 1]] },
    { y: 0.846, c: [0, 0], r: [0.036, 0.034], w: [['chest', 0.6], ['neck', 0.4]], col: C.jacketDark },
  ], 8, C.jacket, Math.PI / 8);
  // Neck.
  m.loft([
    { y: 0.83, c: [0, 0.004], r: [0.024, 0.026], w: [['neck', 1]] },
    { y: 0.89, c: [0, 0.008], r: [0.023, 0.025], w: [['neck', 0.4], ['head', 0.6]] },
  ], 6, C.skin);
  // Head: a skull, a jaw, short hair, a nose, eyes, ears.
  const hy = 0.935;
  m.blob([0, hy, 0.006], [0.048, 0.06, 0.056], C.skin, [['head', 1]], 10, 7);
  m.box([-0.034, 0.888, -0.005], [0.034, 0.915, 0.05], C.skin, [['head', 1]], 0.35);  // jaw
  m.blob([0, hy + 0.014, -0.005], [0.054, 0.056, 0.062], C.hair, [['head', 1]], 12, 7,
    // Short hair: over the top, the sides down to the ears and the back of the head; the face bare.
    (n) => (n[1] > -0.1 - 0.45 * Math.max(-n[2], 0) && !(n[2] > 0.4 && n[1] < 0.5) ? C.hair : C.skin));
  m.box([-0.007, 0.92, 0.055], [0.007, 0.944, 0.072], C.skin, [['head', 1]], 0.5);   // nose
  m.box([-0.014, 0.903, 0.052], [0.014, 0.908, 0.058], C.lip, [['head', 1]]);       // mouth
  for (const s of S) {
    const x = sx(s) * 0.02;
    m.box([x - 0.008, EYE_Y - 0.003, 0.051], [x + 0.008, EYE_Y + 0.003, 0.058], C.eye, [['head', 1]]);
    m.box([sx(s) * 0.047 - 0.006, 0.922, -0.004], [sx(s) * 0.047 + 0.006, 0.948, 0.014], C.skin, [['head', 1]]);  // ear
  }
  // A small daypack.
  m.box([-0.072, 0.6, -0.125], [0.072, 0.78, -0.058], C.pack, [['chest', 0.8], ['spine', 0.2]], 0.08);
  m.box([-0.074, 0.73, -0.13], [0.074, 0.785, -0.062], C.packDark, [['chest', 1]]);
  for (const s of S) {
    m.box([sx(s) * 0.055 - 0.012, 0.66, -0.07], [sx(s) * 0.055 + 0.012, 0.82, 0.05], C.packDark, [['chest', 1]]);  // strap
  }
  for (const s of S) {
    const x = sx(s);
    // Leg: trousers from the hip down over the boot top.
    const hip = posOf(`upperLeg${s}`), knee = posOf(`lowerLeg${s}`), ankle = posOf(`foot${s}`);
    m.loft([
      { y: 0.56, c: [hip[0], 0], r: [0.048, 0.052], w: [['hips', 0.6], [`upperLeg${s}`, 0.4]] },
      { y: 0.5, c: [hip[0], 0.002], r: [0.048, 0.052], w: [[`upperLeg${s}`, 1]] },
      { y: 0.41, c: [hip[0] * 1.01, 0.004], r: [0.04, 0.044], w: [[`upperLeg${s}`, 1]] },
      { y: 0.33, c: [knee[0], 0.006], r: [0.033, 0.036], w: [[`upperLeg${s}`, 0.85], [`lowerLeg${s}`, 0.15]] },
      { y: knee[1], c: [knee[0], 0.008], r: [0.031, 0.034], w: [[`upperLeg${s}`, 0.5], [`lowerLeg${s}`, 0.5]] },
      { y: 0.235, c: [knee[0], 0.004], r: [0.032, 0.035], w: [[`lowerLeg${s}`, 0.9], [`upperLeg${s}`, 0.1]] },
      { y: 0.16, c: [ankle[0], 0], r: [0.028, 0.031], w: [[`lowerLeg${s}`, 1]] },
      { y: 0.09, c: [ankle[0], -0.002], r: [0.027, 0.029], w: [[`lowerLeg${s}`, 1]] },
    ], 8, C.trousers, Math.PI / 8);
    // Boot: a cuff, the foot, a toe, soles.
    m.loft([
      { y: 0.1, c: [ankle[0], -0.002], r: [0.029, 0.031], w: [[`lowerLeg${s}`, 1]] },
      { y: 0.05, c: [ankle[0], 0], r: [0.031, 0.034], w: [[`foot${s}`, 0.7], [`lowerLeg${s}`, 0.3]] },
    ], 6, C.boot, Math.PI / 6);
    m.box([ankle[0] - 0.031, 0.01, -0.045], [ankle[0] + 0.031, 0.058, 0.07], C.boot, [[`foot${s}`, 1]], 0.2);
    m.box([ankle[0] - 0.03, 0.01, 0.066], [ankle[0] + 0.029, 0.042, 0.125], C.boot, [[`toe${s}`, 1]], 0.3);
    m.box([ankle[0] - 0.033, 0, -0.048], [ankle[0] + 0.033, 0.012, 0.072], C.sole, [[`foot${s}`, 1]]);
    m.box([ankle[0] - 0.032, 0, 0.07], [ankle[0] + 0.031, 0.011, 0.128], C.sole, [[`toe${s}`, 1]]);
    // Arm: a sleeve to the wrist, a hand.
    const sh = posOf(`upperArm${s}`), el = posOf(`lowerArm${s}`), wr = posOf(`hand${s}`);
    m.loft([
      { y: 0.835, c: [x * 0.088, -0.002], r: [0.036, 0.038], w: [[`shoulder${s}`, 0.5], ['chest', 0.5]] },
      { y: 0.8, c: [sh[0], -0.004], r: [0.034, 0.036], w: [[`upperArm${s}`, 1]] },
      { y: 0.72, c: [x * 0.12, -0.007], r: [0.028, 0.03], w: [[`upperArm${s}`, 1]] },
      { y: el[1], c: [el[0], -0.01], r: [0.025, 0.027], w: [[`upperArm${s}`, 0.5], [`lowerArm${s}`, 0.5]] },
      { y: 0.58, c: [x * 0.129, -0.007], r: [0.025, 0.027], w: [[`lowerArm${s}`, 1]] },
      { y: 0.5, c: [wr[0], -0.002], r: [0.022, 0.024], w: [[`lowerArm${s}`, 1]], col: C.jacketDark },
    ], 6, C.jacket, Math.PI / 6);
    m.blob([wr[0] + x * 0.002, 0.452, 0.004], [0.015, 0.036, 0.024], C.skin, [[`hand${s}`, 1]], 6, 4);
  }
  return m;
}

// --- Clips, authored as functions of the phase (0-1 through the cycle) and sampled into keys.

type Bend = { r?: Vec3; t?: Vec3 };
type Frame = Record<string, Bend>;

/** exp(-((p - c) / w)²) with p and c wrapped round 1: a smooth bump in a cycle. */
function bump(p: number, c: number, w: number) {
  let d = p - c;
  d -= Math.round(d);
  return Math.exp(-((d / w) ** 2));
}
const TAU = Math.PI * 2;

/**
 * A leg's bends in a stride (`p` from its foot's contact): the thigh's
 * forward swing, the knee, and the foot's own angle to the floor (so the
 * ankle makes up what the thigh and knee don't).
 */
function leg(s: Side, thigh: number, knee: number, footToFloor: number, toe = 0): Frame {
  return {
    [`upperLeg${s}`]: { r: [-thigh, 0, 0] },
    [`lowerLeg${s}`]: { r: [knee, 0, 0] },
    [`foot${s}`]: { r: [footToFloor + thigh - knee, 0, 0] },
    [`toe${s}`]: { r: [toe, 0, 0] },
  };
}

function walkFrame(p: number): Frame {
  const f: Frame = {};
  for (const s of S) {
    const q = (p + (s === 'L' ? 0 : 0.5)) % 1;
    const thigh = 0.46 * Math.cos(TAU * q) + 0.04;
    const knee = 0.1 + 0.16 * bump(q, 0.1, 0.08) + 1.0 * bump(q, 0.68, 0.12);
    const foot = -0.32 * bump(q, 0.0, 0.06) + 0.42 * bump(q, 0.52, 0.07) - 0.15 * bump(q, 0.8, 0.1);
    Object.assign(f, leg(s, thigh, knee, foot, -0.55 * bump(q, 0.52, 0.06)));
    const swing = 0.38 * Math.cos(TAU * q);  // the arm on this side goes back as its leg comes forward
    f[`upperArm${s}`] = { r: [swing, 0, sx(s) * 0.1] };
    f[`lowerArm${s}`] = { r: [-(0.22 + 0.32 * (0.5 - 0.5 * Math.cos(TAU * (q + 0.5)))), 0, 0] };
  }
  const c = Math.cos(TAU * p);
  f.hips = { t: [0, HIPS_Y + LEG * (-0.018 + 0.016 * Math.cos(TAU * 2 * (p - 0.25))), 0], r: [0.03, -0.12 * c, 0.035 * Math.sin(TAU * p)] };
  f.spine = { r: [0.03, 0.07 * c, -0.02 * Math.sin(TAU * p)] };
  f.chest = { r: [0.02, 0.08 * c, 0] };
  f.neck = { r: [-0.02, -0.04 * c, 0] };
  f.head = { r: [-0.04 + 0.02 * Math.cos(TAU * 2 * p), -0.02 * c, 0] };
  return f;
}

function runFrame(p: number): Frame {
  const f: Frame = {};
  for (const s of S) {
    const q = (p + (s === 'L' ? 0 : 0.5)) % 1;
    const thigh = 0.72 * Math.cos(TAU * q) + 0.2;
    const knee = 0.32 + 0.34 * bump(q, 0.1, 0.07) + 1.75 * bump(q, 0.62, 0.15);
    const foot = -0.18 * bump(q, 0.0, 0.06) + 0.62 * bump(q, 0.38, 0.08) + 0.15 * bump(q, 0.65, 0.1);
    Object.assign(f, leg(s, thigh, knee, foot, -0.6 * bump(q, 0.36, 0.06)));
    const swing = 0.75 * Math.cos(TAU * q) - 0.1;
    f[`upperArm${s}`] = { r: [swing, 0, sx(s) * 0.16] };
    f[`lowerArm${s}`] = { r: [-(1.35 + 0.25 * (0.5 - 0.5 * Math.cos(TAU * (q + 0.5)))), 0, 0] };
    f[`hand${s}`] = { r: [-0.2, 0, 0] };
  }
  const c = Math.cos(TAU * p);
  // Up off the ground between strides, lowest in the middle of each.
  f.hips = { t: [0, HIPS_Y + LEG * (-0.03 + 0.03 * Math.cos(TAU * 2 * (p - 0.3))), 0], r: [0.12, -0.16 * c, 0.04 * Math.sin(TAU * p)] };
  f.spine = { r: [0.1, 0.1 * c, 0] };
  f.chest = { r: [0.06, 0.12 * c, 0] };
  f.neck = { r: [-0.08, -0.06 * c, 0] };
  f.head = { r: [-0.12 + 0.04 * Math.cos(TAU * 2 * p), -0.04 * c, 0] };
  return f;
}

function idleFrame(p: number): Frame {
  const b = Math.sin(TAU * p), b2 = Math.sin(TAU * 2 * p);
  const f: Frame = {};
  for (const s of S) {
    // Weight shifting gently from foot to foot.
    const k = 0.07 + 0.03 * (s === 'L' ? b : -b);
    Object.assign(f, leg(s, 0.02 + k * 0.5, k, 0));
    f[`upperArm${s}`] = { r: [0.03 + 0.02 * b2, 0, sx(s) * (0.11 + 0.015 * b2)] };
    f[`lowerArm${s}`] = { r: [-0.18 - 0.03 * b2, 0, 0] };
  }
  f.hips = { t: [0.006 * b, HIPS_Y + LEG * (-0.008 - 0.003 * b2), 0], r: [0, 0.03 * b, -0.025 * b] };
  f.spine = { r: [0.01 + 0.012 * b2, 0, 0.015 * b] };
  f.chest = { r: [0.012 * b2, -0.02 * b, 0.01 * b] };
  // Looking about.
  f.head = { r: [-0.03 + 0.04 * Math.sin(TAU * (p + 0.15)) ** 3, 0.35 * Math.sin(TAU * p) ** 3, 0.03 * b] };
  return f;
}

function airFrame(): Frame {
  return {
    ...leg('L', 0.85, 1.35, 0.25),
    ...leg('R', 0.25, 0.75, 0.35),
    upperArmL: { r: [-0.5, 0, 0.75] },
    upperArmR: { r: [0.35, 0, -0.6] },
    lowerArmL: { r: [-0.6, 0, 0] },
    lowerArmR: { r: [-0.4, 0, 0] },
    hips: { t: [0, HIPS_Y, 0], r: [0.08, 0, 0] },
    spine: { r: [0.06, 0, 0] },
    head: { r: [-0.12, 0, 0] },
  };
}

/** Crouched, landing: blended in for a moment as it lands. */
function landFrame(): Frame {
  return {
    ...leg('L', 0.55, 1.1, 0),
    ...leg('R', 0.55, 1.1, 0),
    upperArmL: { r: [-0.35, 0, 0.3] },
    upperArmR: { r: [-0.35, 0, -0.3] },
    lowerArmL: { r: [-0.7, 0, 0] },
    lowerArmR: { r: [-0.7, 0, 0] },
    hips: { t: [0, HIPS_Y - LEG * 0.075, 0], r: [0.22, 0, 0] },
    spine: { r: [0.1, 0, 0] },
    head: { r: [-0.25, 0, 0] },
  };
}

function clip(name: string, duration: number, at: (p: number) => Frame, keys: number): Clip {
  const frames = Array.from({ length: keys + 1 }, (_, i) => at(keys ? (i % keys) / keys : 0));
  const times = new Float32Array(frames.map((_, i) => (keys ? (i / keys) * duration : 0)));
  const names = new Set(frames.flatMap((f) => Object.keys(f)));
  const tracks: Track[] = [];
  for (const n of names) {
    const j = ji(n);
    if (frames.some((f) => f[n]?.r)) {
      const values = new Float32Array(frames.length * 4);
      let prev: Quat | null = null;
      frames.forEach((f, i) => {
        const [x, y, z] = f[n]?.r ?? [0, 0, 0];
        let q = euler(x, y, z);
        if (prev && q[0] * prev[0] + q[1] * prev[1] + q[2] * prev[2] + q[3] * prev[3] < 0) q = q.map((v) => -v) as Quat;
        values.set(q, i * 4);
        prev = q;
      });
      tracks.push({ joint: j, path: 'rotation', times, values, interp: 'LINEAR' });
    }
    if (frames.some((f) => f[n]?.t)) {
      const values = new Float32Array(frames.length * 3);
      const p = skeleton[j].parent;
      const parentAt = p ? posOf(p) : [0, 0, 0];
      frames.forEach((f, i) => {
        const t = f[n]?.t ?? posOf(n);
        values.set([t[0] - parentAt[0], t[1] - parentAt[1], t[2] - parentAt[2]], i * 3);
      });
      tracks.push({ joint: j, path: 'translation', times, values, interp: 'LINEAR' });
    }
  }
  return { name, duration, tracks };
}

/** The hiker, ready to draw and animate. */
export function hiker(): SkinnedModel {
  const m = buildMesh();
  const joints: Joint[] = skeleton.map((j) => {
    const p = j.parent ? posOf(j.parent) : [0, 0, 0];
    return { name: j.name, parent: j.parent ? ji(j.parent) : -1, t: [j.at[0] - p[0], j.at[1] - p[1], j.at[2] - p[2]], r: [0, 0, 0, 1], s: [1, 1, 1] };
  });
  // Every joint a slot; nothing rotated at rest, so binding is moving back from where the joint is.
  const slots = skeleton.map((j, i) => ({ joint: i, ibm: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.at[0], -j.at[1], -j.at[2], 1]) }));
  return {
    joints, slots,
    positions: new Float32Array(m.pos), normals: smoothNormals(m.pos, m.idx), colors: new Float32Array(m.col),
    bones: new Uint16Array(m.bones), weights: new Float32Array(m.wts), indices: new Uint32Array(m.idx),
    clips: [
      clip('idle', 5, idleFrame, 40),
      clip('walk', 1, walkFrame, 32),
      clip('run', 0.7, runFrame, 32),
      clip('air', 0, airFrame, 0),
      clip('land', 0, landFrame, 0),
    ],
    // (The eyes' height over the top of the head.)
    eye: EYE_Y / Math.max(...m.pos.filter((_, i) => i % 3 === 1)),
    feet: ['footL', 'footR', 'toeL', 'toeR'],
  };
}
