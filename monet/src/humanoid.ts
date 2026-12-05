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
import { euler, qmul, type Clip, type Joint, type Quat, type SkinnedModel, type Track } from './rig';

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

/**
 * A joint's bend in a frame: r, its rotation (x, y, z Euler angles) or q,
 * as a quaternion; t, where it is (the hiker's space, scaled to the body)
 * or d, how far from where it rests (the body's own units).
 */
type Bend = { r?: Vec3; t?: Vec3; q?: Quat; d?: Vec3 };
type Frame = Record<string, Bend>;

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

// --- Walking and running: where the feet go, and the legs to put them there.
//
// Each foot follows a path under its hip: down, it stays where it landed
// (so it goes back under the body exactly as fast as the body goes on: no
// sliding), landing on its heel with its toes up, rolling flat, then up on
// to its toes; then a swing, up and forward to land again. The hips dip and
// rise, sway over the foot that's down, roll and turn with the stride; the
// legs reach the feet from them (two-bone IK, with each body's own thigh
// and shin, the knee toward where the foot points). The chest turns against
// the hips, the head stays level, the arms swing against the legs a moment
// behind, the forearms following through.

/** A body's legs, from where its joints rest (its own units). */
interface Body {
  hipsAt: Vec3;
  /** Hip to ankle, at rest (the gaits' unit). */
  leg: number;
  side: Record<Side, { hip: Vec3; thigh: number; shin: number; ankle: Vec3; toeLen: number; toeDrop: number }>;
}
function bodyOf(at: (n: string) => Vec3): Body {
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const len = (v: Vec3) => Math.hypot(...v);
  const hipsAt = at('hips');
  const side = {} as Body['side'];
  for (const x of S) {
    const hip = at(`upperLeg${x}`), knee = at(`lowerLeg${x}`), ankle = at(`foot${x}`), toe = at(`toe${x}`);
    side[x] = {
      hip: sub(hip, hipsAt), thigh: len(sub(knee, hip)), shin: len(sub(ankle, knee)), ankle,
      toeLen: Math.max(toe[2] - ankle[2], 1e-4), toeDrop: ankle[1] - toe[1],
    };
  }
  const leg = (side.L.thigh + side.L.shin + side.R.thigh + side.R.shin) / 2;
  return { hipsAt, leg, side };
}

interface Gait {
  /** How far a foot goes back under the body in a cycle (two steps), legs. */
  stride: number;
  /** The share of the cycle a foot is down. */
  duty: number;
  /** How much of the floor's speed a foot has, back under the body, as it lands (1: none left to skid; a run's foot reaches out and only partly paws back). */
  paw: number;
  /** How far apart the feet track, a share of how far apart they stand. */
  narrow: number;
  /** Where a foot lands, ahead of where it rests, legs. */
  reach: number;
  /** The swing's height (the ankle's, over where it rests), legs; and when in the swing it's highest (0-1). */
  lift: number;
  liftAt: number;
  /** Toes up as the heel lands, and heel up as it pushes off (radians); and when, through the foot's time down, it starts rolling up. */
  strike: number;
  push: number;
  pushFrom: number;
  /** The hips: how far down on average and how much up and down (legs; > 0 highest over a planted foot, < 0 lowest), sway to the planted side (legs), roll, turn, and tip forward (radians). */
  drop: number;
  bob: number;
  sway: number;
  roll: number;
  turn: number;
  tip: number;
  /** The chest's lean forward and how much of the hips' turn it turns back. */
  lean: number;
  counter: number;
  /** The arms: swing (radians each way), out from the sides, across the body as they come forward, the elbow's bend at rest and how much more forward, behind the legs (cycles), the forearm behind the arm (cycles). */
  arm: { swing: number; out: number; across: number; elbow: number; elbowSwing: number; lag: number; follow: number };
  /** The hands: bent at the wrist at rest and how much more as they swing (behind the forearm), and turned (radians). */
  hand: { flex: number; swing: number; turn: number };
}

// Both kept subtle: a person walking and running easily, not marching or
// sprinting: small turns of the hips and chest, arms swinging close to the
// body, the hands trailing them.
const WALK: Gait = {
  stride: 1.75, duty: 0.58, paw: 1, narrow: 0.8, reach: 0.38, lift: 0.07, liftAt: 0.32,
  strike: 0.2, push: 0.5, pushFrom: 0.55,
  drop: 0.075, bob: 0.015, sway: 0.018, roll: 0.03, turn: 0.06, tip: 0.02, lean: 0.02, counter: 1.5,
  arm: { swing: 0.2, out: 0.07, across: 0.03, elbow: 0.16, elbowSwing: 0.2, lag: 0.06, follow: 0.08 },
  hand: { flex: 0.12, swing: 0.1, turn: 0.06 },
};
const RUN: Gait = {
  stride: 4, duty: 0.22, paw: 0.35, narrow: 0.55, reach: 0.28, lift: 0.35, liftAt: 0.42,
  strike: 0.08, push: 0.5, pushFrom: 0.35,
  drop: 0.05, bob: -0.02, sway: 0.008, roll: 0.02, turn: 0.08, tip: 0.08, lean: 0.06, counter: 1.4,
  arm: { swing: 0.42, out: 0.12, across: 0.14, elbow: 1.35, elbowSwing: 0.18, lag: 0.04, follow: 0.06 },
  hand: { flex: 0.18, swing: 0.08, turn: 0.05 },
};

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** A foot at q through its cycle (0: its heel lands): its ankle forward of and above where it rests (body units), its heel's lift (radians, < 0 toes up) and the toes' bend. */
function footAt(g: Gait, b: Body, x: Side, q: number): { z: number; y: number; pitch: number; toe: number } {
  const L = b.leg, f = b.side[x];
  const down = (q: number) => {
    const u = q / g.duty;
    const flatZ = L * (g.reach - g.stride * q);
    const pitch = -g.strike * (1 - smooth(0, 0.2, u)) + g.push * smooth(g.pushFrom, 1, u) ** 1.5;
    if (pitch <= 0) return { z: flatZ, y: 0, pitch, toe: 0 };
    // Up on its toes: the ball of the foot stays put, the ankle turns up round it.
    const c = Math.cos(pitch), sn = Math.sin(pitch);
    return { z: flatZ + f.toeLen * (1 - c) + f.toeDrop * sn, y: f.toeDrop * (c - 1) + f.toeLen * sn, pitch, toe: -pitch };
  };
  if (q < g.duty) return down(q);
  // The swing: from where it left the floor to where it lands, matching the
  // floor's speed at each end, lifted on the way.
  const u = (q - g.duty) / (1 - g.duty);
  const a = down(g.duty - 1e-6), z1 = L * g.reach;
  // (Landing going back under the body as fast as the floor does, or the
  // share `paw` of it; leaving a little faster than it rolled off its toes.)
  const m = -L * g.stride * (1 - g.duty);
  const u2 = u * u, u3 = u2 * u;
  const z = (2 * u3 - 3 * u2 + 1) * a.z + (u3 - 2 * u2 + u) * m * 0.3 + (-2 * u3 + 3 * u2) * z1 + (u3 - u2) * m * g.paw;
  const k = Math.log(0.5) / Math.log(g.liftAt);
  const y = a.y * (1 - smooth(0, 0.6, u)) + L * g.lift * Math.sin(Math.PI * u ** k);
  const pitch = a.pitch + (-g.strike - a.pitch) * smooth(0.15, 0.9, u);
  return { z, y, pitch, toe: a.toe * (1 - smooth(0, 0.35, u)) };
}

const qrot = (q: Quat, v: Vec3): Vec3 => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
const vnorm = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const vcross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vdot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** The rotation taking x, y, z to these (orthonormal, right-handed). */
function qBasis(x: Vec3, y: Vec3, z: Vec3): Quat {
  const t = x[0] + y[1] + z[2];
  let q: Quat;
  if (t > 0) { const s = 0.5 / Math.sqrt(t + 1); q = [(y[2] - z[1]) * s, (z[0] - x[2]) * s, (x[1] - y[0]) * s, 0.25 / s]; }
  else if (x[0] > y[1] && x[0] > z[2]) { const s = 2 * Math.sqrt(1 + x[0] - y[1] - z[2]); q = [0.25 * s, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; }
  else if (y[1] > z[2]) { const s = 2 * Math.sqrt(1 + y[1] - x[0] - z[2]); q = [(y[0] + x[1]) / s, 0.25 * s, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; }
  else { const s = 2 * Math.sqrt(1 + z[2] - x[0] - y[1]); q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, 0.25 * s, (x[1] - y[0]) / s]; }
  const l = Math.hypot(...q);
  return q.map((v) => v / l) as Quat;
}

/**
 * A leg reaching its ankle to `target` (model space) from hips turned `hq`
 * and moved `hd` from rest, the knee bending toward the front, the foot's
 * heel lifted `pitch` (bends for the hiker's rest: legs straight down, the
 * knee's hinge across).
 */
function reach(f: Frame, b: Body, x: Side, hq: Quat, hd: Vec3, target: Vec3, pitch: number, toe: number) {
  const sd = b.side[x], l1 = sd.thigh, l2 = sd.shin;
  const ho = qrot(hq, sd.hip);
  const hip: Vec3 = [b.hipsAt[0] + hd[0] + ho[0], b.hipsAt[1] + hd[1] + ho[1], b.hipsAt[2] + hd[2] + ho[2]];
  const d: Vec3 = [target[0] - hip[0], target[1] - hip[1], target[2] - hip[2]];
  const D = Math.min(Math.max(Math.hypot(...d), Math.abs(l1 - l2) + 1e-3, 0.25 * (l1 + l2)), 0.9995 * (l1 + l2));
  const dh = vnorm(d);
  const fwd: Vec3 = [0, 0, 1];
  const pole = vnorm([fwd[0] - dh[0] * vdot(fwd, dh), fwd[1] - dh[1] * vdot(fwd, dh), fwd[2] - dh[2] * vdot(fwd, dh)]);
  const ca = Math.min(Math.max((l1 * l1 + D * D - l2 * l2) / (2 * l1 * D), -1), 1), sa = Math.sqrt(1 - ca * ca);
  const u: Vec3 = [dh[0] * ca + pole[0] * sa, dh[1] * ca + pole[1] * sa, dh[2] * ca + pole[2] * sa];
  const knee: Vec3 = [hip[0] + u[0] * l1, hip[1] + u[1] * l1, hip[2] + u[2] * l1];
  const end: Vec3 = [hip[0] + dh[0] * D, hip[1] + dh[1] * D, hip[2] + dh[2] * D];
  const sdir = vnorm([end[0] - knee[0], end[1] - knee[1], end[2] - knee[2]]);
  const h = vnorm(vcross(pole, u));
  const frame = (dir: Vec3) => { const y: Vec3 = [-dir[0], -dir[1], -dir[2]]; return qBasis(h, y, vcross(h, y)); };
  const Qt = frame(u), Qs = frame(sdir), Qf = euler(pitch, 0, 0);
  f[`upperLeg${x}`] = { q: qmul(conj(hq), Qt) };
  f[`lowerLeg${x}`] = { q: qmul(conj(Qt), Qs) };
  f[`foot${x}`] = { q: qmul(conj(Qs), Qf) };
  f[`toe${x}`] = { r: [toe, 0, 0] };
}

/** A gait's frame at p through its cycle (0: the left heel lands), on body b. */
function gaitFrame(g: Gait, b: Body, p: number): Frame {
  const f: Frame = {};
  const L = b.leg, mid = g.duty / 2;
  const over = Math.cos(TAU * (p - mid));  // 1 over the left foot, -1 over the right
  const c = Math.cos(TAU * p);
  const hd: Vec3 = [L * g.sway * over, L * (-g.drop + g.bob * Math.cos(2 * TAU * (p - mid))), 0];
  const hr: Vec3 = [g.tip, -g.turn * c, g.roll * over];
  const hq = euler(...hr);
  f.hips = { q: hq, d: hd };
  for (const x of S) {
    const q = (p + (x === 'L' ? 0 : 0.5)) % 1;
    const ft = footAt(g, b, x, q), a = b.side[x].ankle;
    const ax = b.hipsAt[0] + (a[0] - b.hipsAt[0]) * g.narrow;
    reach(f, b, x, hq, hd, [ax, a[1] + ft.y, a[2] + ft.z], ft.pitch, ft.toe);
    // The arm: back as its leg goes forward, a moment behind; the forearm bending most a moment after it's forward.
    const ar = g.arm;
    const back = Math.cos(TAU * (q - ar.lag));
    f[`upperArm${x}`] = { r: [ar.swing * back, sx(x) * ar.across * (0.5 - 0.5 * back), sx(x) * ar.out] };
    f[`lowerArm${x}`] = { r: [-(ar.elbow + ar.elbowSwing * (0.5 - 0.5 * Math.cos(TAU * (q - ar.lag - ar.follow)))), 0, 0] };
    // The hand trailing the forearm: bending in as the arm comes forward and
    // easing out as it goes back, a beat later, and turning a little with it.
    const hd2 = g.hand, trail = Math.cos(TAU * (q - ar.lag - 2 * ar.follow));
    f[`hand${x}`] = { r: [-(hd2.flex + hd2.swing * (0.5 - 0.5 * trail)), sx(x) * hd2.turn * trail, sx(x) * 0.04 * (0.5 + 0.5 * trail)] };
  }
  // The chest turns back against the hips (and rolls back), leaning in;
  // the neck and head take out what's left, so the head stays level and
  // looks ahead, with a little nod in each step.
  const turn = -hr[1] * g.counter, roll = -hr[2] * 0.8;
  f.spine = { r: [g.lean * 0.5, turn * 0.45, roll * 0.5] };
  f.chest = { r: [g.lean * 0.5, turn * 0.55, roll * 0.5] };
  const yaw = hr[1] + turn, pitch = g.tip + g.lean;
  const nod = 0.025 * Math.cos(2 * TAU * (p - mid));
  f.neck = { r: [-pitch * 0.4, -yaw * 0.5, 0] };
  f.head = { r: [-pitch * 0.6 + nod, -yaw * 0.5, -(hr[2] + roll) * 0.8] };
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

/**
 * How the clips are laid on a body: each joint's index in it and rest
 * position (model space), the turn that takes the body's rest pose to the
 * hiker's at a joint (null: none), and how much the hips' moves scale.
 */
interface Fit {
  index(name: string): number;
  at(name: string): Vec3;
  turn(name: string): Quat | null;
  scale: number;
}
const HIKER: Fit = { index: ji, at: posOf, turn: () => null, scale: 1 };
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

function clip(name: string, duration: number, at: (p: number) => Frame, keys: number, fit = HIKER): Clip {
  const frames = Array.from({ length: keys + 1 }, (_, i) => at(keys ? (i % keys) / keys : 0));
  const times = new Float32Array(frames.map((_, i) => (keys ? (i / keys) * duration : 0)));
  const names = fit === HIKER ? new Set(frames.flatMap((f) => Object.keys(f))) : new Set(skeleton.map((j) => j.name));
  const tracks: Track[] = [];
  for (const n of names) {
    const j = fit.index(n), parent = skeleton[ji(n)].parent;
    // A body whose rest pose isn't the hiker's: its joint turned to the
    // hiker's rest and then bent as the hiker's is, relative to its parent
    // turned the same way (local = parent's turn⁻¹ · bend · own turn).
    const turnP = parent ? fit.turn(parent) : null, turnJ = fit.turn(n);
    if (frames.some((f) => f[n]?.r || f[n]?.q) || turnP || turnJ) {
      const values = new Float32Array(frames.length * 4);
      let prev: Quat | null = null;
      frames.forEach((f, i) => {
        const [x, y, z] = f[n]?.r ?? [0, 0, 0];
        let q = f[n]?.q ?? euler(x, y, z);
        if (turnP) q = qmul(conj(turnP), q);
        if (turnJ) q = qmul(q, turnJ);
        if (prev && q[0] * prev[0] + q[1] * prev[1] + q[2] * prev[2] + q[3] * prev[3] < 0) q = q.map((v) => -v) as Quat;
        values.set(q, i * 4);
        prev = q;
      });
      tracks.push({ joint: j, path: 'rotation', times, values, interp: 'LINEAR' });
    }
    if (frames.some((f) => f[n]?.t || f[n]?.d)) {
      // (The hiker's moves, from where its joint rests, scaled to the body and from where the body's rests.)
      const values = new Float32Array(frames.length * 3);
      const rest = posOf(n), mine = fit.at(n), parentAt = parent ? fit.at(parent) : [0, 0, 0];
      frames.forEach((f, i) => {
        const d = f[n]?.d, t = f[n]?.t ?? rest;
        values.set([0, 1, 2].map((k) => mine[k] + (d ? d[k] : (t[k] - rest[k]) * fit.scale) - parentAt[k]), i * 3);
      });
      tracks.push({ joint: j, path: 'translation', times, values, interp: 'LINEAR' });
    }
  }
  return { name, duration, tracks };
}

/** The hiker's clips, on `fit`. */
function clips(fit = HIKER): Clip[] {
  const body = bodyOf(fit.at);
  return [
    clip('idle', 5, idleFrame, 40, fit),
    clip('walk', 1, (p) => gaitFrame(WALK, body, p), 48, fit),
    clip('run', 0.7, (p) => gaitFrame(RUN, body, p), 48, fit),
    clip('air', 0, airFrame, 0, fit),
    clip('land', 0, landFrame, 0, fit),
  ];
}

/** The turn taking direction a to b (both unit length). */
function fromTo(a: Vec3, b: Vec3): Quat {
  const c: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const w = 1 + a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const q: Quat = w < 1e-6 ? [1, 0, 0, 0] : [c[0], c[1], c[2], w];
  const l = Math.hypot(...q);
  return q.map((v) => v / l) as Quat;
}

/**
 * The hiker's clips for another body rigged to its skeleton (the same 22
 * joint names, at rest unturned: only where each joint is differs), or null
 * if `model` isn't. Its limbs may rest another way (arms out in an A pose):
 * each limb is turned to hang as the hiker's does (the arms `armOut`
 * further out) before it bends as the hiker's does, and the hips move as
 * much further as its legs are longer.
 */
export function hikerClips(model: SkinnedModel): Clip[] | null {
  const byName = new Map(model.joints.map((j, i) => [j.name, i]));
  if (!skeleton.every((j) => byName.has(j.name))) return null;
  if (model.joints.some((j) => Math.abs(j.r[3]) < 0.9999)) return null;
  // Where its joints rest (unturned, so each is its parent's plus its offset).
  const world = model.joints.map((j) => j.t.slice() as Vec3);
  model.joints.forEach((j, i) => { if (j.parent >= 0) for (let k = 0; k < 3; k++) world[i][k] += world[j.parent][k]; });
  const at = (n: string) => world[byName.get(n)!];
  const dir = (a: Vec3, b: Vec3): Vec3 => { const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...d) || 1; return [d[0] / l, d[1] / l, d[2] / l]; };
  const out = model.armOut ?? 0;
  const turns = new Map<string, Quat>();
  for (const s of S) {
    // An arm's way out, about the forward axis.
    const spread = (d: Vec3): Vec3 => { const a = sx(s) * out, c = Math.cos(a), n = Math.sin(a); return [d[0] * c - d[1] * n, d[0] * n + d[1] * c, d[2]]; };
    for (const [j, next, arm] of [
      [`upperLeg${s}`, `lowerLeg${s}`, false], [`lowerLeg${s}`, `foot${s}`, false], [`foot${s}`, `toe${s}`, false],
      [`upperArm${s}`, `lowerArm${s}`, true], [`lowerArm${s}`, `hand${s}`, true],
    ] as const) {
      const hiker = dir(posOf(j), posOf(next));
      turns.set(j, fromTo(dir(at(j), at(next)), arm ? spread(hiker) : hiker));
    }
    turns.set(`toe${s}`, turns.get(`foot${s}`)!);
    turns.set(`hand${s}`, turns.get(`lowerArm${s}`)!);
  }
  const leg = (p: (n: string) => Vec3) => p('upperLegL')[1] - p('footL')[1];
  return clips({ index: (n) => byName.get(n)!, at, turn: (n) => turns.get(n) ?? null, scale: leg(at) / leg(posOf) });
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
    clips: clips(),
    // (The eyes' height over the top of the head.)
    eye: EYE_Y / Math.max(...m.pos.filter((_, i) => i % 3 === 1)),
    feet: ['footL', 'footR', 'toeL', 'toeR'],
  };
}
