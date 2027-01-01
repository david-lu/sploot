/**
 * Skeletal animation: a skinned model (a skeleton, a mesh bound to it, and
 * clips that move the joints), poses sampled from the clips, blended, and
 * turned into the matrices the mesh is skinned with.
 *
 * A pose is each joint's local translation, rotation (a unit quaternion)
 * and scale, relative to its parent. Blending poses is a weighted sum of
 * each, the rotations kept on one side of the sphere and normalised: for
 * the small differences between the poses of a blend it's as good as a
 * slerp, and it takes any number of poses at once.
 */
import type { Vec3 } from 'sploot';

// Shared by the texture array and every shader that indexes its material data.
export const MAX_TEXTURES = 16;

export type Quat = [number, number, number, number];  // x y z w

export interface Joint {
  name: string;
  /** Index of the parent joint (always before this one), or -1. */
  parent: number;
  /** Its rest pose, relative to the parent. */
  t: Vec3;
  r: Quat;
  s: Vec3;
}

export interface Track {
  joint: number;
  path: 'translation' | 'rotation' | 'scale';
  /** Key times, seconds, increasing. */
  times: Float32Array;
  /** 3 or 4 numbers per key (CUBICSPLINE: in-tangent, value, out-tangent per key). */
  values: Float32Array;
  /** SMOOTH is for our evenly spaced bakes. Imported tracks keep their glTF mode. */
  interp: 'LINEAR' | 'STEP' | 'CUBICSPLINE' | 'SMOOTH';
}

export interface Clip {
  name: string;
  /** Seconds. */
  duration: number;
  tracks: Track[];
}

/**
 * A skinned mesh. Each vertex follows up to 4 bone slots by its weights; a
 * slot is a joint and the inverse of its rest (bind) matrix, so the vertex
 * goes where its joints take it from where they were when it was modelled.
 */
export interface SkinnedModel {
  joints: Joint[];
  slots: { joint: number; ibm: Float32Array }[];
  /** x y z per vertex, in bind space (what the slots' matrices take to the model's space). */
  positions: Float32Array;
  normals: Float32Array;
  /** r g b per vertex, 0-1. */
  colors: Float32Array;
  /**
   * Base colour textures (optional): u v per vertex, and which of `textures`
   * each vertex takes its colour from (-1 none); the colour is the vertex's
   * times the texture's. A texture's `cutoff` (alpha-tested hair, say):
   * pixels less opaque than it aren't drawn (0 for all).
   */
  uvs?: Float32Array;
  textureOf?: Float32Array;
  textures?: { image: ImageBitmap; cutoff: number; soft?: number }[];
  /** 4 slot indices and 4 weights (summing to 1) per vertex. */
  bones: Uint16Array;
  weights: Float32Array;
  /** Three per triangle. */
  indices: Uint32Array;
  clips: Clip[];
  /** The eye height, a share of the figure's height (default 0.92). */
  eye?: number;
  /** Faceted shading, one normal per triangle (low poly). */
  flat?: boolean;
  /** The joints the feet are (and the toes, for keeping them on the floor), by name. */
  feet?: string[];
  /**
   * For the hiker's clips on another body rigged to its skeleton (see
   * hikerClips): how much further out from the sides than the hiker's its
   * arms hang, radians (default 0), for a body wider at the hips.
   */
  armOut?: number;
}

export class Pose {
  readonly t: Float32Array;
  readonly r: Float32Array;
  readonly s: Float32Array;
  constructor(readonly count: number) {
    this.t = new Float32Array(count * 3);
    this.r = new Float32Array(count * 4);
    this.s = new Float32Array(count * 3);
  }
  rest(joints: Joint[]) {
    joints.forEach((j, i) => {
      this.t.set(j.t, i * 3);
      this.r.set(j.r, i * 4);
      this.s.set(j.s, i * 3);
    });
    return this;
  }
  copy(p: Pose) {
    this.t.set(p.t);
    this.r.set(p.r);
    this.s.set(p.s);
    return this;
  }
}

/** The clip at `time` (seconds; wrapped round its duration when `loop`), over the rest pose. */
export function sampleClip(clip: Clip, time: number, joints: Joint[], out: Pose, loop = true) {
  out.rest(joints);
  const d = clip.duration;
  const t = d > 0 ? (loop ? ((time % d) + d) % d : Math.min(Math.max(time, 0), d)) : 0;
  for (const tr of clip.tracks) {
    const n = tr.path === 'rotation' ? 4 : 3;
    const dst = tr.path === 'translation' ? out.t : tr.path === 'rotation' ? out.r : out.s;
    sampleTrack(tr, t, n, dst, tr.joint * n, loop);
  }
  return out;
}

// Harmonic mean of the slopes either side of a key. A held foot gets
// zero velocity at both ends of its plant, with no overshoot into the floor.
function tangent(a: number, b: number) {
  return a * b > 0 ? 2 * a * b / (a + b) : 0;
}

function hemisphere(v: Float32Array, i: number, j: number) {
  return v[i] * v[j] + v[i + 1] * v[j + 1] + v[i + 2] * v[j + 2] + v[i + 3] * v[j + 3] < 0 ? -1 : 1;
}

function sampleTrack(tr: Track, t: number, n: number, dst: Float32Array, at: number, loop: boolean) {
  const k = tr.times, v = tr.values, last = k.length - 1;
  const cubic = tr.interp === 'CUBICSPLINE';
  // Cubic splines keep in-tangent, value, out-tangent per key.
  const val = (i: number, c: number) => v[cubic ? (i * 3 + 1) * n + c : i * n + c];
  if (t <= k[0] || last === 0) {
    for (let c = 0; c < n; c++) dst[at + c] = val(0, c);
    return;
  }
  if (t >= k[last]) {
    for (let c = 0; c < n; c++) dst[at + c] = val(last, c);
    return;
  }
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (k[mid] <= t) lo = mid; else hi = mid;
  }
  const f = tr.interp === 'STEP' ? 0 : (t - k[lo]) / (k[hi] - k[lo]);
  if (tr.interp === 'SMOOTH' || cubic) {
    // Hermite interpolation through the original keys. Loops repeat
    // the first sample at the end, so skip that duplicate on both sides.
    const prev = (lo ? lo - 1 : loop ? last - 1 : lo) * n;
    const next = (hi < last ? hi + 1 : loop ? 1 : hi) * n;
    // Local rotations may change quaternion sign at any key, including
    // the seam of a full spin. Align the four samples before differencing.
    const rotation = !cubic && n === 4;
    const before = rotation ? hemisphere(v, prev, lo * n) : 1;
    const sign = rotation ? hemisphere(v, lo * n, hi * n) : 1;
    const after = rotation ? sign * hemisphere(v, hi * n, next) : 1;
    const u = f * f * (3 - 2 * f), span = k[hi] - k[lo];
    let length = 0;
    for (let c = 0; c < n; c++) {
      const a = val(lo, c), b = sign * val(hi, c);
      const m0 = cubic ? span * v[(3 * lo + 2) * n + c] : tangent(a - before * v[prev + c], b - a);
      const m1 = cubic ? span * v[3 * hi * n + c] : tangent(b - a, after * v[next + c] - b);
      const x = a + (b - a) * u + f * (1 - f) * ((1 - f) * m0 - f * m1);
      dst[at + c] = x;
      length += x * x;
    }
    if (n === 4 && length) {
      const scale = 1 / Math.sqrt(length);
      for (let c = 0; c < n; c++) dst[at + c] *= scale;
    }
    return;
  }
  if (n === 4) {
    // Shortest way round.
    let d = 0;
    for (let c = 0; c < 4; c++) d += val(lo, c) * val(hi, c);
    const sg = d < 0 ? -1 : 1;
    let l = 0;
    for (let c = 0; c < 4; c++) {
      const x = val(lo, c) * (1 - f) + val(hi, c) * sg * f;
      dst[at + c] = x;
      l += x * x;
    }
    l = Math.sqrt(l) || 1;
    for (let c = 0; c < 4; c++) dst[at + c] /= l;
  } else {
    for (let c = 0; c < 3; c++) dst[at + c] = val(lo, c) * (1 - f) + val(hi, c) * f;
  }
}

/** Σ wᵢ poseᵢ into `out` (weights needn't sum to 1: they're normalised; none, and it's left as it is). */
export function blendPoses(out: Pose, poses: [Pose, number][]) {
  const use = poses.filter(([, w]) => w > 1e-4);
  const total = use.reduce((s, [, w]) => s + w, 0);
  if (!total) return out;
  if (use.length === 1) return out.copy(use[0][0]);
  const n = out.count;
  out.t.fill(0);
  out.r.fill(0);
  out.s.fill(0);
  // A fading trace of idle must not decide which way two full
  // follow-throughs turn as their hips pass the opposite heading.
  const reference = use.reduce((a, b) => a[1] >= b[1] ? a : b)[0].r;
  for (const [p, w0] of use) {
    const w = w0 / total;
    for (let i = 0; i < n * 3; i++) {
      out.t[i] += p.t[i] * w;
      out.s[i] += p.s[i] * w;
    }
    for (let j = 0; j < n; j++) {
      const o = j * 4;
      const d = p.r[o] * reference[o] + p.r[o + 1] * reference[o + 1] + p.r[o + 2] * reference[o + 2] + p.r[o + 3] * reference[o + 3];
      const sw = d < 0 ? -w : w;
      for (let c = 0; c < 4; c++) out.r[o + c] += p.r[o + c] * sw;
    }
  }
  for (let j = 0; j < n; j++) {
    const o = j * 4;
    const l = Math.hypot(out.r[o], out.r[o + 1], out.r[o + 2], out.r[o + 3]) || 1;
    for (let c = 0; c < 4; c++) out.r[o + c] /= l;
  }
  return out;
}

/** Each joint's matrix in the model's space (column-major, 16 per joint), parents first. */
export function worldMatrices(joints: Joint[], pose: Pose, out: Float32Array) {
  const m = new Float32Array(16);
  for (let i = 0; i < joints.length; i++) {
    composeInto(m, pose.t, pose.r, pose.s, i);
    const p = joints[i].parent;
    if (p < 0) out.set(m, i * 16);
    else mulInto(out, i * 16, out, p * 16, m, 0);
  }
  return out;
}

/** The skinning matrices: each slot's joint matrix times its inverse bind matrix (16 per slot). */
export function slotMatrices(model: SkinnedModel, world: Float32Array, out: Float32Array) {
  model.slots.forEach((s, i) => mulInto(out, i * 16, world, s.joint * 16, s.ibm, 0));
  return out;
}

// --- Small matrix and quaternion helpers (column-major 4×4).

export function composeInto(m: Float32Array, t: ArrayLike<number>, r: ArrayLike<number>, s: ArrayLike<number>, i = 0) {
  const x = r[i * 4], y = r[i * 4 + 1], z = r[i * 4 + 2], w = r[i * 4 + 3];
  const sx = s[i * 3], sy = s[i * 3 + 1], sz = s[i * 3 + 2];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  m[0] = (1 - (yy + zz)) * sx; m[1] = (xy + wz) * sx; m[2] = (xz - wy) * sx; m[3] = 0;
  m[4] = (xy - wz) * sy; m[5] = (1 - (xx + zz)) * sy; m[6] = (yz + wx) * sy; m[7] = 0;
  m[8] = (xz + wy) * sz; m[9] = (yz - wx) * sz; m[10] = (1 - (xx + yy)) * sz; m[11] = 0;
  m[12] = t[i * 3]; m[13] = t[i * 3 + 1]; m[14] = t[i * 3 + 2]; m[15] = 1;
  return m;
}

/** out[o..] = a[ao..] × b[bo..] (column-major). The output may replace either whole input matrix. */
export function mulInto(out: Float32Array, o: number, a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number) {
  // Read the left matrix once, and each right column before overwriting it.
  const a00 = a[ao], a01 = a[ao + 1], a02 = a[ao + 2], a03 = a[ao + 3];
  const a10 = a[ao + 4], a11 = a[ao + 5], a12 = a[ao + 6], a13 = a[ao + 7];
  const a20 = a[ao + 8], a21 = a[ao + 9], a22 = a[ao + 10], a23 = a[ao + 11];
  const a30 = a[ao + 12], a31 = a[ao + 13], a32 = a[ao + 14], a33 = a[ao + 15];
  for (let c = 0; c < 4; c++, bo += 4, o += 4) {
    const x = b[bo], y = b[bo + 1], z = b[bo + 2], w = b[bo + 3];
    out[o] = a00 * x + a10 * y + a20 * z + a30 * w;
    out[o + 1] = a01 * x + a11 * y + a21 * z + a31 * w;
    out[o + 2] = a02 * x + a12 * y + a22 * z + a32 * w;
    out[o + 3] = a03 * x + a13 * y + a23 * z + a33 * w;
  }
  return out;
}

export function mul(a: ArrayLike<number>, b: ArrayLike<number>) {
  return mulInto(new Float32Array(16), 0, a, 0, b, 0);
}

/** Invert the matrix at offset o. Singular matrices produce a zero matrix. */
export function invert(a: ArrayLike<number>, out: Float32Array = new Float32Array(16), o = 0): Float32Array {
  const a00 = a[o], a01 = a[o + 1], a02 = a[o + 2], a03 = a[o + 3];
  const a10 = a[o + 4], a11 = a[o + 5], a12 = a[o + 6], a13 = a[o + 7];
  const a20 = a[o + 8], a21 = a[o + 9], a22 = a[o + 10], a23 = a[o + 11];
  const a30 = a[o + 12], a31 = a[o + 13], a32 = a[o + 14], a33 = a[o + 15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return out.fill(0, 0, 16);
  det = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det; out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det; out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det; out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det; out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det; out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det; out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det; out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det; out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

/** A rotation from angles about x, y and z (radians), applied z, then x, then y (yaw last). */
export function euler(x: number, y: number, z: number): Quat {
  const qx: Quat = [Math.sin(x / 2), 0, 0, Math.cos(x / 2)];
  const qy: Quat = [0, Math.sin(y / 2), 0, Math.cos(y / 2)];
  const qz: Quat = [0, 0, Math.sin(z / 2), Math.cos(z / 2)];
  return qmul(qy, qmul(qx, qz));
}

export function qmul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** A matrix's translation, rotation and scale (no shear). */
export function decompose(m: ArrayLike<number>): { t: Vec3; r: Quat; s: Vec3 } {
  let sx = Math.hypot(m[0], m[1], m[2]);
  const sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  if (det < 0) sx = -sx;
  const r00 = m[0] / sx, r10 = m[1] / sx, r20 = m[2] / sx, r01 = m[4] / sy, r11 = m[5] / sy, r21 = m[6] / sy;
  const r02 = m[8] / sz, r12 = m[9] / sz, r22 = m[10] / sz;
  const tr = r00 + r11 + r22;
  let q: Quat;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    q = [(r21 - r12) * s, (r02 - r20) * s, (r10 - r01) * s, 0.25 / s];
  } else if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
    q = [0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s];
  } else if (r11 > r22) {
    const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
    q = [(r01 + r10) / s, 0.25 * s, (r12 + r21) / s, (r02 - r20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
    q = [(r02 + r20) / s, (r12 + r21) / s, 0.25 * s, (r10 - r01) / s];
  }
  return { t: [m[12], m[13], m[14]], r: q, s: [sx, sy, sz] };
}

/** Reflect a pose about Fey's centre and swap left and right joints. */
export function poseMirror(joints: Joint[], index: Map<string, number>) {
  const pairs = joints.flatMap(({ name }, i) => {
    const other = index.get(name.replace(/L$/, 'R'));
    return other === undefined || other === i ? [] : [[i * 4, other * 4] as [number, number]];
  });
  return (p: Pose) => {
    const r = p.r;
    const hips = index.get('hips')!;
    p.t[hips * 3] = 2 * joints[hips].t[0] - p.t[hips * 3];
    for (let i = 0; i < r.length; i += 4) { r[i + 1] *= -1; r[i + 2] *= -1; }
    for (const [l, r0] of pairs) for (let k = 0; k < 4; k++) {
      const v = r[l + k]; r[l + k] = r[r0 + k]; r[r0 + k] = v;
    }
  };
}
