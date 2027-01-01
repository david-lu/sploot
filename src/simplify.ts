import { buildDetail } from './detail';
import { elongationRanks, packSplats } from './pack';
import { medianSphere } from './sample';
import type { SplatData } from './types';

/**
 * Merge nearby, similar splats into fewer, bigger ones, so the painting
 * uses fewer and bolder strokes, like a painter simplifying a scene.
 *
 * One pass over a 3D grid:
 * 1. Bucket splats into cells. Cells grow with distance from the scene
 *    centre (doubling per octave beyond the median radius), so the far
 *    background simplifies as much on screen as the foreground does.
 *    Back-layer and front splats never share a cell.
 * 2. Inside a cell, group splats with leader clustering: in order of weight,
 *    each splat joins the first group whose colour is within
 *    `colorTolerance` and that would get the same brush: splats are
 *    painted by how their elongation ranks in the scene (roundest →
 *    watercolour, longest → pencil, by default), so only splats in the same
 *    tenth of that ranking merge. With `respectOrientation`, elongated
 *    splats also have to point roughly the same way, so wires and railings
 *    don't blob together.
 * 3. Merge each group by moment matching: weighted mean position and colour,
 *    covariance = weighted mean of (Σᵢ + (μᵢ − μ)(μᵢ − μ)ᵀ), and opacity set to
 *    keep the group's total "paint" (opacity × area), capped at 1. The
 *    covariance is split back into scale and rotation with a Jacobi eigen
 *    decomposition. The merged splat keeps its members' (weighted) rank, so
 *    it is painted with their brush even if its own shape is rounder.
 *
 * `smoothColor` removes no splats: it blurs their colours, but only among
 * similar ones, so similar neighbours even out into one colour while
 * edges between different colours stay sharp and every stroke stays. It
 * runs before merging.
 */
export interface SimplifyOptions {
  /** 0 = off, 1 = very coarse. Sets the grid cell size relative to the scene. */
  amount: number;
  /** Largest RGB distance (0-1.7) between splats that may merge. */
  colorTolerance: number;
  /**
   * For `smoothColor`: how far (RGB distance, 0-1.7) a neighbour's colour may
   * be from a splat's own and still count toward its average. Default:
   * `colorTolerance`.
   */
  smoothTolerance?: number;
  /** Keep elongated splats from merging across directions. */
  respectOrientation: boolean;
  /**
   * Even out colour without removing splats, 0 = off, 1 = widest: each
   * splat takes the average colour of the splats around it whose colour is
   * within `smoothTolerance` of its own (closer ones count more). The
   * neighbourhood grows like `amount`'s.
   */
  smoothColor: number;
}

export const defaultSimplify: SimplifyOptions = {
  amount: 0.5,
  colorTolerance: 0.15,
  respectOrientation: true,
  smoothColor: 0,
};

export interface SimplifyStats {
  input: number;
  output: number;
  /** Grid cell size at the scene core, world units (merging's, or smoothing's when only that is on). */
  cell: number;
  ms: number;
}

export interface SimplifyResult {
  data: SplatData;
  /** Back-layer flags for the merged splats (null if none were given). */
  backLayer: Uint8Array | null;
  stats: SimplifyStats;
}

/**
 * Once the cluster buffer fills, blur consecutive bands of whole cells.
 * For keys in [a,b), all 27 neighbours are in three ranges offset by
 * ±stride² in x, padded by one cell in y and z. Budget for all three
 * ranges even if every integer key is populated.
 */
export function* smoothingWindows(keys: Float64Array, order: Uint32Array, stride: number, maxKeys: number) {
  const lower = (key: number) => {
    let lo = 0, hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (keys[order[mid]] < key) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const pad = stride + 1;
  const span = Math.floor(maxKeys / 3) - 2 * pad;
  for (let start = 0; start < order.length;) {
    const key = keys[order[start]];
    const stop = lower(key + span);
    if (stop <= start) { start++; continue; } // non-finite position
    const ranges: [number, number][] = [];
    for (let x = -1; x <= 1; x++) {
      const base = key + x * stride * stride;
      ranges.push([lower(base - pad), lower(base + span + pad)]);
    }
    yield { start, stop, ranges };
    start = stop;
  }
}

/** Blur the splats in one cell against their compact lists of colour clusters. */
function smoothCell(
  order: Uint32Array, start: number, end: number, P: Float32Array, C: Uint8Array, out: Uint8Array,
  ranges: Uint32Array, used: number, cs: Float64Array, stol2: number, inv2s2: number,
  ids?: Uint32Array, clusterIds?: Uint32Array,
) {
  for (let t = start; t < end; t++) {
    const i = order[t];
    const r = C[i * 4], g = C[i * 4 + 1], b = C[i * 4 + 2];
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    let W = 0, sr = 0, sg = 0, sb = 0;
    for (let j = 0; j < used; j += 2) {
      for (let k = ranges[j]; k < ranges[j + 1]; k++) {
        if (ids && clusterIds && ids[i] !== clusterIds[k]) continue;
        const o = k * 7;
        const mr = cs[o + 4], mg = cs[o + 5], mb = cs[o + 6];
        const distance = (r - mr) ** 2 + (g - mg) ** 2 + (b - mb) ** 2;
        if (distance >= stol2) continue;
        const cd = distance / stol2;
        const d2 = (x - cs[o + 1]) ** 2 + (y - cs[o + 2]) ** 2 + (z - cs[o + 3]) ** 2;
        const w = cs[o] * Math.exp(-d2 * inv2s2) * (1 - cd) * (1 - cd);
        W += w; sr += w * mr; sg += w * mg; sb += w * mb;
      }
    }
    if (W > 0) { out[i * 4] = Math.round(sr / W); out[i * 4 + 1] = Math.round(sg / W); out[i * 4 + 2] = Math.round(sb / W); }
  }
}

interface Arrays {
  surfaceIds?: Uint32Array;
  positions: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  colors: Uint8Array;
  /** Elongation rank, see `SplatData.elongationRank`. */
  rank: Float32Array;
  back: Uint8Array | null;
  count: number;
}

/** Stable 47-bit cell order (4 level bits, one layer bit, three 14-bit
 * coordinates). Only splats in the same cell need comparing by weight. */
export function sortByCell(keys: Float64Array, weight: Float32Array, order: Uint32Array, temp: Uint32Array) {
  const n = keys.length;
  if (n < 4096) {
    order.sort((a, b) => keys[a] - keys[b] || weight[b] - weight[a]);
    return;
  }
  // Three stable radix passes, least significant first. Division by a
  // power of two keeps the high bits that JS bitwise shifts would discard.
  const counts = new Uint32Array(65536);
  let src = order, dst = temp;
  for (const divisor of [1, 65536, 4294967296]) {
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[(keys[i] / divisor) & 65535]++;
    let start = 0;
    for (let i = 0; i < counts.length; i++) {
      const count = counts[i];
      counts[i] = start;
      start += count;
    }
    for (let i = 0; i < n; i++) {
      const j = src[i];
      dst[counts[(keys[j] / divisor) & 65535]++] = j;
    }
    [src, dst] = [dst, src];
  }
  // Positive Float32 weights have the same order as their unsigned bits.
  // Reuse the histogram and the two index arrays for dense cells.
  const bits = new Uint32Array(weight.buffer, weight.byteOffset, n);
  const buckets = counts.subarray(0, 256);
  for (let start = 0; start < n;) {
    let end = start + 1;
    const key = keys[src[start]];
    while (end < n && keys[src[end]] === key) end++;
    if (end - start <= 32) {
      for (let i = start; i < end; i++) {
        const item = src[i];
        let j = i;
        while (j > start && weight[order[j - 1]] < weight[item]) {
          order[j] = order[j - 1];
          j--;
        }
        order[j] = item;
      }
    } else {
      sortDenseCell(src, order, start, end, weight, bits, buckets);
    }
    start = end;
  }
}

/** Stable, heaviest first. Skip bytes shared by the entire cell. */
function sortDenseCell(src: Uint32Array, order: Uint32Array, start: number, end: number,
  weight: Float32Array, bits: Uint32Array, buckets: Uint32Array) {
  let varying = 0;
  const first = bits[src[start]];
  for (let i = start; i < end; i++) {
    const w = bits[src[i]];
    // Preserve comparator behaviour on malformed scales (NaN).
    if (w > 0x7f800000) {
      const run = src.subarray(start, end);
      run.sort((a, b) => weight[b] - weight[a]);
      order.set(run, start);
      return;
    }
    varying |= w ^ first;
  }
  let from = src, to = order;
  for (let shift = 0; shift < 32; shift += 8) {
    if (!((varying >>> shift) & 255)) continue;
    buckets.fill(0);
    for (let i = start; i < end; i++) buckets[(bits[from[i]] >>> shift) & 255]++;
    let pos = start;
    for (let j = 255; j >= 0; j--) {
      const count = buckets[j];
      buckets[j] = pos;
      pos += count;
    }
    for (let i = start; i < end; i++) {
      const item = from[i];
      to[buckets[(bits[item] >>> shift) & 255]++] = item;
    }
    [from, to] = [to, from];
  }
  if (from !== order) for (let i = start; i < end; i++) order[i] = from[i];
}

function merge(inp: Arrays, opts: SimplifyOptions): Arrays & { cell: number; ms: number } {
  const t0 = performance.now();
  const { positions: P, scales: S, rotations: Q, rank: RK, back, count: n } = inp;
  // Colours: the input's, or the smoothed ones once smoothing has run.
  let C = inp.colors;
  // Brush band: tenths of the elongation ranking (brush shares are usually
  // multiples of 0.1, so a merge never straddles a brush boundary).
  const band = (i: number) => Math.min(9, Math.floor(RK[i] * 10));

  const { center: [cx, cy, cz], radius: R } = medianSphere(P, n, 50_000);
  const cellFor = (amount: number) => R * 0.004 * Math.pow(2, amount * 5.5);
  const cell = cellFor(opts.amount > 0 ? opts.amount : opts.smoothColor);

  // Per-splat rotation matrix columns, longest axis and elongation.
  const rot = (i: number, out: Float64Array) => {
    const w = Q[i * 4], x = Q[i * 4 + 1], y = Q[i * 4 + 2], z = Q[i * 4 + 3];
    out[0] = 1 - 2 * (y * y + z * z); out[1] = 2 * (x * y + w * z); out[2] = 2 * (x * z - w * y);
    out[3] = 2 * (x * y - w * z); out[4] = 1 - 2 * (x * x + z * z); out[5] = 2 * (y * z + w * x);
    out[6] = 2 * (x * z + w * y); out[7] = 2 * (y * z - w * x); out[8] = 1 - 2 * (x * x + y * y);
  };
  const stol2 = ((opts.smoothTolerance ?? opts.colorTolerance) * 255) ** 2;
  // Zero tolerance leaves every colour unchanged. Keep computing the
  // reported cell size, but don't build a grid just to copy a scene.
  const smooth = opts.smoothColor > 0 && stol2 > 0;
  const gridCount = opts.amount > 0 || smooth ? n : 0;
  // Only orientation-aware merging needs per-splat axes and elongations.
  const oriented = opts.amount > 0 && opts.respectOrientation;
  const axis = new Float32Array(oriented ? n * 3 : 0);
  const elong = new Float32Array(oriented ? n : 0);
  const weight = new Float32Array(gridCount);
  const Rm = new Float64Array(9);
  for (let i = 0; i < gridCount; i++) {
    const s0 = Math.abs(S[i * 3]), s1 = Math.abs(S[i * 3 + 1]), s2 = Math.abs(S[i * 3 + 2]);
    if (oriented) {
      rot(i, Rm);
      const k = s0 >= s1 && s0 >= s2 ? 0 : s1 >= s2 ? 1 : 2;
      axis[i * 3] = Rm[k * 3]; axis[i * 3 + 1] = Rm[k * 3 + 1]; axis[i * 3 + 2] = Rm[k * 3 + 2];
      const hi = Math.max(s0, s1, s2), lo = Math.min(s0, s1, s2), mid = s0 + s1 + s2 - hi - lo;
      elong[i] = hi / Math.max(mid, 1e-12);
    }
    // Weight: opacity × surface-area proxy, so faint giants don't dominate.
    weight[i] = (C[i * 4 + 3] / 255) * (s0 * s1 + s1 * s2 + s0 * s2) + 1e-20;
  }

  // Cell keys: (level, layer, ix, iy, iz). Level = distance octave beyond R.
  // Splats sorted by cell, heaviest first within one.
  const K = 1 << 14, H = K >> 1;
  const keys = new Float64Array(gridCount);
  const order = new Uint32Array(gridCount);
  const temp = new Uint32Array(gridCount);
  let sortedSize: number | undefined;
  const sortCells = (size: number) => {
    if (sortedSize === size) return;
    sortedSize = size;
    for (let i = 0; i < n; i++) {
      const dx = P[i * 3] - cx, dy = P[i * 3 + 1] - cy, dz = P[i * 3 + 2] - cz;
      const level = Math.min(15, Math.max(0, Math.ceil(Math.log2(Math.hypot(dx, dy, dz) / R))));
      const c = size * (1 << level);
      const q = (v: number) => Math.min(K - 1, Math.max(0, Math.floor(v / c) + H));
      keys[i] = (((level * 2 + (back ? back[i] : 0)) * K + q(dx)) * K + q(dy)) * K + q(dz);
      order[i] = i;
    }
    sortByCell(keys, weight, order, temp);
  };

  // Output buffers (at most n splats).
  const oP = new Float32Array(n * 3), oS = new Float32Array(n * 3), oQ = new Float32Array(n * 4);
  const oC = new Uint8Array(n * 4);
  const oR = new Float32Array(n);
  const oB = back ? new Uint8Array(n) : null;
  const ids = inp.surfaceIds, oIds = ids && new Uint32Array(n);
  let m = 0;

  const MAXG = 16;
  const gLead = new Int32Array(MAXG);
  const groups = Array.from({ length: MAXG }, (): number[] => []);
  const cov = new Float64Array(6);
  const A = new Float64Array(9), V = new Float64Array(9);

  const copy = (i: number) => {
    // Most cells can be singletons. Avoid four temporary views per copy.
    for (let k = 0; k < 3; k++) {
      oP[m * 3 + k] = P[i * 3 + k];
      oS[m * 3 + k] = S[i * 3 + k];
    }
    for (let k = 0; k < 4; k++) {
      oQ[m * 4 + k] = Q[i * 4 + k];
      oC[m * 4 + k] = C[i * 4 + k];
    }
    oR[m] = RK[i];
    if (oB && back) oB[m] = back[i];
    if (ids && oIds) oIds[m] = ids[i];
    m++;
  };

  // Symmetric 3x3 eigen decomposition (cyclic Jacobi). A is overwritten; V gets eigenvectors (columns).
  const jacobi = () => {
    V.fill(0); V[0] = V[4] = V[8] = 1;
    for (let sweep = 0; sweep < 12; sweep++) {
      const off = Math.abs(A[1]) + Math.abs(A[2]) + Math.abs(A[5]);
      if (off < 1e-30) break;
      for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) {
        const apq = A[p * 3 + q];
        if (Math.abs(apq) < 1e-30) continue;
        const app = A[p * 3 + p], aqq = A[q * 3 + q];
        const theta = (aqq - app) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = A[k * 3 + p], akq = A[k * 3 + q];
          A[k * 3 + p] = c * akp - s * akq;
          A[k * 3 + q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = A[p * 3 + k], aqk = A[q * 3 + k];
          A[p * 3 + k] = c * apk - s * aqk;
          A[q * 3 + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = V[k * 3 + p], vkq = V[k * 3 + q];
          V[k * 3 + p] = c * vkp - s * vkq;
          V[k * 3 + q] = s * vkp + c * vkq;
        }
      }
    }
  };

  const mergeGroup = (members: number[]) => {
    if (members.length === 1) { copy(members[0]); return; }
    let W = 0, mx = 0, my = 0, mz = 0, r = 0, g = 0, b = 0, paint = 0, rk = 0;
    for (const i of members) {
      const w = weight[i];
      W += w;
      rk += w * RK[i];
      mx += w * P[i * 3]; my += w * P[i * 3 + 1]; mz += w * P[i * 3 + 2];
      r += w * C[i * 4]; g += w * C[i * 4 + 1]; b += w * C[i * 4 + 2];
      paint += w; // weight is already opacity × area
    }
    mx /= W; my /= W; mz /= W;
    cov.fill(0);
    for (const i of members) {
      const w = weight[i] / W;
      rot(i, Rm);
      const sx = S[i * 3], sy = S[i * 3 + 1], sz = S[i * 3 + 2];
      // Σᵢ = R diag(s²) Rᵀ, Rm stored column-major: column k = Rm[k*3..k*3+2].
      const s2 = [sx * sx, sy * sy, sz * sz];
      const dx = P[i * 3] - mx, dy = P[i * 3 + 1] - my, dz = P[i * 3 + 2] - mz;
      const d = [dx, dy, dz];
      let idx = 0;
      for (let a = 0; a < 3; a++) for (let c = a; c < 3; c++) {
        let v = 0;
        for (let k = 0; k < 3; k++) v += Rm[k * 3 + a] * Rm[k * 3 + c] * s2[k];
        cov[idx++] += w * (v + d[a] * d[c]);
      }
    }
    // cov order: xx xy xz yy yz zz
    A[0] = cov[0]; A[1] = cov[1]; A[2] = cov[2];
    A[3] = cov[1]; A[4] = cov[3]; A[5] = cov[4];
    A[6] = cov[2]; A[7] = cov[4]; A[8] = cov[5];
    jacobi();
    const e0 = Math.sqrt(Math.max(A[0], 1e-20)), e1 = Math.sqrt(Math.max(A[4], 1e-20)), e2 = Math.sqrt(Math.max(A[8], 1e-20));
    // Rotation from eigenvector columns; make it right-handed.
    let c0x = V[0], c0y = V[3], c0z = V[6];
    let c1x = V[1], c1y = V[4], c1z = V[7];
    let c2x = V[2], c2y = V[5], c2z = V[8];
    const det = c0x * (c1y * c2z - c1z * c2y) - c1x * (c0y * c2z - c0z * c2y) + c2x * (c0y * c1z - c0z * c1y);
    if (det < 0) { c2x = -c2x; c2y = -c2y; c2z = -c2z; }
    const tr = c0x + c1y + c2z;
    let qw, qx, qy, qz;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      qw = s / 4; qx = (c1z - c2y) / s; qy = (c2x - c0z) / s; qz = (c0y - c1x) / s;
    } else if (c0x > c1y && c0x > c2z) {
      const s = Math.sqrt(1 + c0x - c1y - c2z) * 2;
      qw = (c1z - c2y) / s; qx = s / 4; qy = (c1x + c0y) / s; qz = (c2x + c0z) / s;
    } else if (c1y > c2z) {
      const s = Math.sqrt(1 + c1y - c0x - c2z) * 2;
      qw = (c2x - c0z) / s; qx = (c1x + c0y) / s; qy = s / 4; qz = (c2y + c1z) / s;
    } else {
      const s = Math.sqrt(1 + c2z - c0x - c1y) * 2;
      qw = (c0y - c1x) / s; qx = (c2x + c0z) / s; qy = (c2y + c1z) / s; qz = s / 4;
    }
    const qn = Math.hypot(qw, qx, qy, qz) || 1;
    const area = e0 * e1 + e1 * e2 + e0 * e2;
    const alpha = Math.min(1, paint / Math.max(area, 1e-20));
    oP[m * 3] = mx; oP[m * 3 + 1] = my; oP[m * 3 + 2] = mz;
    oS[m * 3] = e0; oS[m * 3 + 1] = e1; oS[m * 3 + 2] = e2;
    oQ[m * 4] = qw / qn; oQ[m * 4 + 1] = qx / qn; oQ[m * 4 + 2] = qy / qn; oQ[m * 4 + 3] = qz / qn;
    oC[m * 4] = Math.round(r / W); oC[m * 4 + 1] = Math.round(g / W); oC[m * 4 + 2] = Math.round(b / W);
    oC[m * 4 + 3] = Math.round(alpha * 255);
    oR[m] = rk / W;
    if (oB && back) oB[m] = back[members[0]];
    if (ids && oIds) oIds[m] = ids[members[0]];
    m++;
  };

  const tol2 = (opts.colorTolerance * 255) ** 2;
  const ELONG = 2;
  // Groups splats of each cell (sortCells first): leader clustering,
  // heaviest first, by colour, brush and (optionally) direction. Calls
  // `group` with each group's members and `alone` for splats left as they are.
  const cluster = (group: (members: number[]) => void, alone: (i: number) => void) => {
    let start = 0;
    while (start < n) {
      let end = start + 1;
      while (end < n && keys[order[end]] === keys[order[start]]) end++;
      if (end - start === 1) {
        alone(order[start]);
      } else {
        let ng = 0;
        for (let t = start; t < end; t++) {
          const i = order[t];
          let gi = -1;
          let bestD = Infinity, bestG = 0;
          for (let gk = 0; gk < ng; gk++) {
            const l = gLead[gk];
            if (ids && ids[i] !== ids[l]) continue;
            const d = (C[i * 4] - C[l * 4]) ** 2 + (C[i * 4 + 1] - C[l * 4 + 1]) ** 2 + (C[i * 4 + 2] - C[l * 4 + 2]) ** 2;
            const sameBrush = band(i) === band(l);
            let ok = sameBrush && d <= tol2;
            if (ok && oriented && elong[i] > ELONG && elong[l] > ELONG) {
              const dot = axis[i * 3] * axis[l * 3] + axis[i * 3 + 1] * axis[l * 3 + 1] + axis[i * 3 + 2] * axis[l * 3 + 2];
              ok = Math.abs(dot) > 0.85;
            }
            if (ok) { gi = gk; break; }
            if (sameBrush && d < bestD) { bestD = d; bestG = gk; }
          }
          if (gi < 0) {
            if (ng < MAXG) { gLead[ng] = i; groups[ng].length = 0; gi = ng++; }
            else if (bestD < Infinity) gi = bestG; // cell is very busy: join the closest colour with the same brush
            // else: no group with its brush and no room for one; it stays as it is (gi = -1)
          }
          if (gi < 0) alone(i);
          else groups[gi].push(i);
        }
        for (let gk = 0; gk < ng; gk++) group(groups[gk]);
      }
      start = end;
    }
  };

  // Smoothing: an edge-preserving blur of the splats' colours. Each cell's
  // splats are summed into tight colour clusters (position, colour,
  // weight); then each splat takes the weighted mean of the clusters in the
  // 27 cells around it whose colour is near its own, falling off with
  // distance. Centred on each splat, so there are no seams at cell borders;
  // compared with each splat's own colour, so an orange letter never pulls
  // in the green around it however long a chain of similar colours links
  // them. Brushes don't matter here: only colour changes.
  if (smooth) {
    const size = cellFor(opts.smoothColor);
    sortCells(size);
    // Clusters, cell by cell (in sorted order): sums of weight, w·position, w·colour.
    const cap = Math.min(n, 1 << 22);
    const cs = new Float64Array(cap * 7);
    const clusterIds = ids && new Uint32Array(cap);
    const cellKeys = new Float64Array(cap);
    const firstCluster = temp; // reuse the sort buffer until the next sort
    let cells = 0, nc = 0;
    const tight2 = stol2 / 4;
    const collect = (start: number, stop: number) => {
      while (start < stop) {
        let end = start + 1;
        while (end < stop && keys[order[end]] === keys[order[start]]) end++;
        if (nc + Math.min(end - start, MAXG) > cap) return false;
        const first = nc;
        for (let t = start; t < end; t++) {
          const i = order[t];
          const r = C[i * 4], g = C[i * 4 + 1], b = C[i * 4 + 2];
          let best = first, bestD = Infinity;
          for (let k = first; k < nc; k++) {
            if (ids && clusterIds && ids[i] !== clusterIds[k]) continue;
            const W = cs[k * 7];
            const d = (r - cs[k * 7 + 4] / W) ** 2 + (g - cs[k * 7 + 5] / W) ** 2 + (b - cs[k * 7 + 6] / W) ** 2;
            if (d < bestD) { bestD = d; best = k; }
          }
          if (nc === first || (bestD > tight2 && nc - first < MAXG)) {
            best = nc++;
            if (ids && clusterIds) clusterIds[best] = ids[i];
          } else if (bestD === Infinity) continue;
          const w = weight[i], o = best * 7;
          cs[o] += w;
          cs[o + 1] += w * P[i * 3]; cs[o + 2] += w * P[i * 3 + 1]; cs[o + 3] += w * P[i * 3 + 2];
          cs[o + 4] += w * r; cs[o + 5] += w * g; cs[o + 6] += w * b;
        }
        cellKeys[cells] = keys[order[start]];
        firstCluster[cells++] = first;
        start = end;
      }
      return true;
    };
    // Each 3×3×3 neighbourhood is nine ranges of three consecutive z
    // keys. Walking the cells in key order lets each range advance only
    // forward, and every splat in a cell shares the resulting ranges.
    const cursors = new Uint32Array(9);
    const ranges = new Uint32Array(18);
    const out = opts.amount > 0 ? new Uint8Array(n * 4) : oC;
    out.set(C.subarray(0, out.length));
    const blur = (t: number, stop: number) => {
      // A cluster's mean position and colour are shared by all its neighbours.
      for (let k = 0; k < nc; k++) {
        const o = k * 7;
        for (let j = 1; j <= 6; j++) cs[o + j] /= cs[o];
      }
      cursors.fill(0);
      let c = 0;
      while (c < cells && cellKeys[c] < keys[order[t]]) c++;
      for (; c < cells && t < stop; c++) {
        const key = cellKeys[c];
        let row = 0, used = 0;
        for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
          const middle = key + (x * K + y) * K;
          let lo = cursors[row];
          while (lo < cells && cellKeys[lo] < middle - 1) lo++;
          cursors[row++] = lo;
          let hi = lo;
          while (hi < cells && cellKeys[hi] <= middle + 1) hi++;
          if (hi === lo) continue;
          ranges[used++] = firstCluster[lo];
          ranges[used++] = hi < cells ? firstCluster[hi] : nc;
        }
        const level = Math.floor(key / (2 * K * K * K));
        const sigma = 0.6 * size * (1 << level);
        const inv2s2 = 1 / (2 * sigma * sigma);
        const start = t++;
        while (t < stop && keys[order[t]] === key) t++;
        smoothCell(order, start, t, P, C, out, ranges, used, cs, stol2, inv2s2, ids, clusterIds);
      }
    };

    if (collect(0, n)) {
      blur(0, n);
    } else {
      // Keep the same memory ceiling even for scenes with millions of
      // distinct cells. Neighbours read the original colours throughout.
      for (const batch of smoothingWindows(keys, order, K, Math.floor(cap / MAXG))) {
        cs.fill(0, 0, nc * 7);
        cells = nc = 0;
        for (const [a, b] of batch.ranges) {
          if (!collect(a, b)) throw Error('sploot: smoothing window exceeded cluster capacity');
        }
        blur(batch.start, batch.stop);
      }
    }
    C = out;
  }

  // Merging (or, with only smoothing on, every splat as it is).
  if (opts.amount > 0) {
    sortCells(cell);
    cluster(mergeGroup, copy);
  } else {
    // Smoothing preserves order. Copy the active prefix in bulk and
    // keep the output independent of any larger input or cached sky.
    oP.set(P.subarray(0, oP.length));
    oS.set(S.subarray(0, oS.length));
    oQ.set(Q.subarray(0, oQ.length));
    if (C !== oC) oC.set(C.subarray(0, oC.length));
    oR.set(RK.subarray(0, n));
    if (oB && back) oB.set(back.subarray(0, n));
    if (ids && oIds) oIds.set(ids.subarray(0, n));
    m = n;
  }

  return {
    positions: m === n ? oP : oP.slice(0, m * 3),
    scales: m === n ? oS : oS.slice(0, m * 3),
    rotations: m === n ? oQ : oQ.slice(0, m * 4),
    colors: m === n ? oC : oC.slice(0, m * 4),
    rank: m === n ? oR : oR.slice(0, m),
    surfaceIds: oIds && m !== n ? oIds.slice(0, m) : oIds,
    back: oB && m !== n ? oB.slice(0, m) : oB,
    count: m,
    cell,
    ms: Math.round(performance.now() - t0),
  };
}

function simplify(data: SplatData, back: Uint8Array | null, options: Partial<SimplifyOptions>): SimplifyResult {
  const out = merge({ ...data, back, rank: ranks(data) }, { ...defaultSimplify, ...options });
  return {
    data: {
      count: out.count, positions: out.positions, scales: out.scales, rotations: out.rotations, colors: out.colors,
      elongationRank: out.rank,
      surfaceIds: out.surfaceIds,
    },
    backLayer: out.back,
    stats: { input: data.count, output: out.count, cell: out.cell, ms: out.ms },
  };
}

function ranks(data: SplatData) {
  return data.elongationRank && data.elongationRank.length >= data.count ? data.elongationRank : elongationRanks(data);
}

export interface ProcessingJob {
  input: SplatData;
  backLayer: Uint8Array | null;
  opts: Partial<SimplifyOptions> | null;
  detail?: { coarseness: number; capacity: number };
  pack: boolean;
}

/** Keep merging, far-copy creation, grid construction and packing in one job.
 * The potentially much larger combined scene never needs a second clone. */
export function processSplats(job: ProcessingJob) {
  const simplified = job.opts ? simplify(job.input, job.backLayer, job.opts) : null;
  const near = simplified ? simplified.data : job.input;
  const back = simplified ? simplified.backLayer : job.backLayer;
  let detail: ReturnType<typeof buildDetail> | null = null;
  if (job.detail && near.count && near.count < job.detail.capacity) {
    // Both copies use the original brush ranks. Re-ranking after concatenation
    // changes the brushes even on nearby splats that weren't merged.
    const ranked = { ...near, elongationRank: ranks(near) };
    const far = simplify(ranked, back, { amount: job.detail.coarseness });
    if (near.count + far.data.count <= job.detail.capacity)
      detail = buildDetail(ranked, back, far.data, far.backLayer);
  }
  const packed = job.pack ? packSplats(detail?.data ?? near) : undefined;
  return { simplified, detail, packed };
}
