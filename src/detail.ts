import { elongationRanks } from './pack';
import type { SplatData } from './types';

/**
 * Distance detail: the scene drawn from its own splats near the camera and
 * from a coarser copy of them (fewer, bigger splats: see `simplifySplats`)
 * further off, as levels of detail are in games.
 *
 * It works by region, not by splat. The scene is bucketed into a grid of
 * cells (`buildDetail`); both sets share them, and each cell keeps the box
 * its splats fill. Each frame, each cell gets a weight for each set from how
 * far the camera is from its box (`detailWeights`), and every splat's
 * opacity is scaled by its cell's weight for its set. Across a band round
 * the switch distance the near set fades out as the far one fades in, so
 * there's no hard cut; the two overlap there rather than both being half
 * there, which would let the scene behind show through. Cells whose set is
 * faded out are left out of the sort too (see `detailInclude`), so far off
 * only the coarse copy is sorted and drawn.
 */
export interface DetailOptions {
  /** Off: the scene's own splats everywhere, as before. */
  enabled: boolean;
  /** Where the far set takes over: distance from the camera, as a share of the scene's radius (`DetailChunks.radius`). */
  distance: number;
  /** How wide the cross-fade is, as a share of `distance` (each set fades over this much). */
  band: number;
  /** How coarse the far set is: `simplifySplats`' amount (0-1; higher, fewer and bigger splats). */
  coarseness: number;
}

export const defaultDetail: DetailOptions = { enabled: false, distance: 0.35, band: 0.5, coarseness: 0.6 };

/** The regions both sets are bucketed into, and which region and set each splat of the combined scene is. */
export interface DetailChunks {
  /** How many regions. */
  count: number;
  /** Each region's box: min xyz, max xyz, per region. */
  min: Float32Array;
  max: Float32Array;
  /**
   * Per splat of the combined scene (near set, then far): its region, and
   * in the top bit its set (0 near, 1 far).
   */
  splat: Uint16Array;
  /** How many of the combined scene's splats are the near set (the rest are the far). */
  near: number;
  /** Half the diagonal of the bulk of the scene (its 2nd to 98th percentiles): what `DetailOptions.distance` is a share of. */
  radius: number;
}

/** Most regions: their index has 15 bits (the 16th is the set). */
const MAX_CHUNKS = 32767;

/**
 * The near and far sets as one scene, bucketed into regions: a grid about
 * `cells` cells across the bulk of the near set (its 2nd to 98th
 * percentiles: a sky dome or far stragglers would make every cell huge),
 * cubic, with splats outside it in the cells at its edges. Empty cells are
 * dropped; each kept one's box is what its splats (of either set) fill.
 * `nearBack` / `farBack` (environment flags) are joined the same
 * way. The environment, if any, is left at the end of the near set as it
 * was, and the far set has none of its own.
 */
export function buildDetail(
  near: SplatData,
  nearBack: Uint8Array | null,
  far: SplatData,
  farBack: Uint8Array | null,
  cells = 20,
): { data: SplatData; back: Uint8Array | null; chunks: DetailChunks } {
  const n = near.count, m = far.count, total = n + m;
  // The bulk of the scene: per axis, its 2nd to 98th percentiles (from a sample).
  const lo = [0, 0, 0], hi = [0, 0, 0];
  const step = Math.max(1, Math.floor(n / 20000));
  const v = new Float32Array(Math.ceil(n / step));
  for (let a = 0; a < 3; a++) {
    for (let i = 0; i < v.length; i++) v[i] = near.positions[i * step * 3 + a];
    v.sort();
    lo[a] = v[Math.floor(v.length * 0.02)] ?? 0;
    hi[a] = v[Math.min(v.length - 1, Math.floor(v.length * 0.98))] ?? 0;
  }
  let size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6) / cells;
  const positions = new Float32Array(total * 3);
  positions.set(near.positions.subarray(0, n * 3));
  positions.set(far.positions.subarray(0, m * 3), n * 3);
  const splat = new Uint16Array(total);
  // Cells: coarser until there are few enough.
  for (;;) {
    const dims = [0, 1, 2].map((a) => Math.max(1, Math.ceil((hi[a] - lo[a]) / size)));
    const cell = (v: number, a: number) => Math.min(dims[a] - 1, Math.max(0, Math.floor((v - lo[a]) / size)));
    // The default 20³ grid fits in 16 KiB. Store region IDs plus one,
    // leaving zero for an empty cell. A sparse fallback keeps arbitrary
    // caller-supplied grids bounded and groups non-finite coordinates.
    const volume = dims[0] * dims[1] * dims[2];
    const grid = volume <= MAX_CHUNKS ? new Uint16Array(volume) : null;
    const sparse = new Map<number, number>();
    let count = 0;
    let overflow = false;
    for (let i = 0; i < total; i++) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      const key = (cell(z, 2) * dims[1] + cell(y, 1)) * dims[0] + cell(x, 0);
      let id = grid?.[key] ?? sparse.get(key);
      if (!id) {
        if (count >= MAX_CHUNKS) { overflow = true; break; }
        id = ++count;
        if (grid && Number.isFinite(key)) grid[key] = id;
        else sparse.set(key, id);
      }
      splat[i] = (id - 1) | (i >= n ? 0x8000 : 0);
    }
    if (overflow) { size *= 1.5; continue; }
    const min = new Float32Array(count * 3).fill(Infinity), max = new Float32Array(count * 3).fill(-Infinity);
    for (let i = 0; i < total; i++) {
      const j = (splat[i] & 0x7fff) * 3;
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      if (x < min[j]) min[j] = x;
      if (y < min[j + 1]) min[j + 1] = y;
      if (z < min[j + 2]) min[j + 2] = z;
      if (x > max[j]) max[j] = x;
      if (y > max[j + 1]) max[j + 1] = y;
      if (z > max[j + 2]) max[j + 2] = z;
    }
    const data: SplatData = {
      count: total,
      positions,
      surfaceIds: near.surfaceIds && far.surfaceIds ? join(near.surfaceIds, far.surfaceIds, n, m) : undefined,
      scales: join(near.scales, far.scales, n * 3, m * 3),
      rotations: join(near.rotations, far.rotations, n * 4, m * 4),
      colors: join(near.colors, far.colors, n * 4, m * 4),
      elongationRank: join(near.elongationRank ?? elongationRanks(near), far.elongationRank ?? elongationRanks(far), n, m),
      environment: near.environment,
    };
    let back: Uint8Array | null = null;
    if (nearBack || farBack) {
      back = new Uint8Array(total);
      if (nearBack) back.set(nearBack.subarray(0, n));
      if (farBack) back.set(farBack.subarray(0, m), n);
    }
    const radius = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 || 1;
    return { data, back, chunks: { count, min, max, splat, near: n, radius } };
  }
}

function join<T extends Float32Array | Uint8Array | Uint32Array>(a: T, b: T, na: number, nb: number): T {
  const out = new (a.constructor as { new (n: number): T })(na + nb);
  out.set(a.subarray(0, na));
  out.set(b.subarray(0, nb), na);
  return out;
}

/**
 * Each region's weight for each set (`out[2c]` near, `out[2c + 1]` far)
 * with the camera at `eye`: by its distance `d` from the region's box (0
 * inside it), the near set fades out from `at` to `at + band` and the far
 * set fades in from `at - band` to `at` (smoothly: smoothstep), both at
 * full strength at `at`. If the CPU order still contains just one set for
 * this region, keep it opaque until the replacement arrives. Returns
 * whether any weight changed.
 */
export function detailWeights(chunks: DetailChunks, eye: ArrayLike<number>, at: number, band: number, out: Float32Array,
  ordered?: Uint8Array | null): boolean {
  let changed = false;
  const b = Math.max(band, 1e-6);
  for (let c = 0; c < chunks.count; c++) {
    let near: number, far: number;
    if (ordered && ordered[2 * c] !== ordered[2 * c + 1]) {
      near = ordered[2 * c];
      far = ordered[2 * c + 1];
    } else {
      // One set is always opaque. Only evaluate the other set's fade
      // inside its transition band, comparing at upload precision.
      const d = boxDistance(chunks, c, eye);
      near = d <= at ? 1 : d >= at + b ? 0 : Math.fround(1 - smoothstep(at, at + b, d));
      far = d >= at ? 1 : d <= at - b ? 0 : Math.fround(smoothstep(at - b, at, d));
    }
    if (out[2 * c] !== near || out[2 * c + 1] !== far) changed = true;
    out[2 * c] = near;
    out[2 * c + 1] = far;
  }
  return changed;
}

/**
 * Which regions' sets to sort (`out[2c]` near, `out[2c + 1]` far: 1 or 0):
 * those with any weight once the band is widened by `margin` on each side,
 * so a region coming into its fade is already in the order by the time it
 * shows (sorts land a frame or more after they're asked for). Returns
 * whether any changed.
 */
export function detailInclude(chunks: DetailChunks, eye: ArrayLike<number>, at: number, band: number, margin: number, out: Uint8Array): boolean {
  let changed = false;
  for (let c = 0; c < chunks.count; c++) {
    const d = boxDistance(chunks, c, eye);
    const near = d < at + band + margin ? 1 : 0, far = d > at - band - margin ? 1 : 0;
    if (out[2 * c] !== near || out[2 * c + 1] !== far) changed = true;
    out[2 * c] = near;
    out[2 * c + 1] = far;
  }
  return changed;
}

function axisDistance(p: number, lo: number, hi: number) {
  return p < lo ? lo - p : p > hi ? p - hi : 0;
}

function boxDistance({ min, max }: DetailChunks, c: number, eye: ArrayLike<number>) {
  const i = c * 3;
  const x = axisDistance(eye[0], min[i], max[i]);
  const y = axisDistance(eye[1], min[i + 1], max[i + 1]);
  const z = axisDistance(eye[2], min[i + 2], max[i + 2]);
  return Math.sqrt(x * x + y * y + z * z);
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};
