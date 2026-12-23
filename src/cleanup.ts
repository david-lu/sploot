import { runJob } from './job';
import { packingSource, packSplats, type PackedSplats } from './pack';
import type { SplatData } from './types';

/**
 * Load-time cleanup for trained splat scenes. It needs only the splats (no
 * training cameras or images) and labels each one:
 *
 * - **background**: the far shell around the scene (sky, distant trees). The
 *   split is an Otsu threshold on opacity-weighted log distance from the
 *   scene's median point, i.e. the valley between "scene" and "surroundings".
 *   Only a scene that has such a shell gets one: a scan of an object, with
 *   nothing around it, has no background (and no sky to bleed).
 * - **bleed**: faint splats inside the scene whose colour matches the
 *   background far better than the solid splats around them. 3DGS leaves
 *   these along silhouettes (sky seen past a roof edge from a training
 *   camera); painted as strokes they smear sky over the foreground.
 * - **floater**: training noise hanging in the air, found by one of
 *   several methods (`floaterMethod`): small pieces that float free of the
 *   main body (the default), splats that add nothing to any solid part of
 *   the scene, or splats far from their neighbours (two classic point-cloud
 *   outlier filters).
 *
 * Background, bleed and floater splats can then be drawn in a back layer, so
 * the foreground always paints over them, or dropped.
 */
/**
 * How floaters are found:
 * - `components`: small pieces of the scene that float free of the main body
 *   (connected components of a coarse opacity grid; the idea behind
 *   splat-transform's `--filter-cluster`). Catches clumps, faint or opaque,
 *   but not haze that touches the scene.
 * - `support`: splats that add next to nothing to any solid part of the
 *   scene (splat-transform's `--filter-floaters`): the opacity of all splats
 *   is summed into a fine voxel grid, voxels past `floaterSupport` are solid,
 *   and a splat is kept if its centre is in a solid voxel or it adds at least
 *   1/255 to one.
 * - `statistical`: statistical outlier removal (as in PCL / Open3D): a
 *   splat's mean distance to its 20 nearest neighbours, against the scene's
 *   mean and spread of it; past mean + `floaterStd` standard deviations is a
 *   floater.
 * - `radius`: radius outlier removal (as in PCL / Open3D): a splat with
 *   fewer than 8 others within `floaterRadius` times the scene's typical
 *   spacing is a floater.
 * - `local`: local density, in the spirit of the local outlier factor (LOF):
 *   a splat's density (opacity times volume of it and its 10 nearest
 *   neighbours, over the space they span, so big splats count for more than
 *   small ones) against the typical density of the splats around it (a few metres, in a
 *   room- or street-sized scene). A see-through splat (under half opacity)
 *   whose density is below `floaterDensity` of its surroundings' is a
 *   floater. Unlike the two global filters it leaves the far, naturally
 *   sparser parts of a scene alone, and it finds haze hanging over the
 *   ground, which touches the scene.
 * - `combined`: `components` and then `local`: free-floating clumps (which
 *   look dense from inside, so `local` misses them) and haze that touches
 *   the scene (which `components` misses).
 */
export type FloaterMethod = 'components' | 'support' | 'statistical' | 'radius' | 'local' | 'combined';

export interface CleanupOptions {
  /** Drop splats fainter than this opacity, 0-1. */
  minOpacity: number;
  /** Split off the far surroundings as a background layer. */
  background: boolean;
  /** 0-1: how readily faint, background-coloured splats inside the scene count as bleed. 0 = off. */
  bleed: number;
  /** What to do with bleed splats. */
  bleedMode: 'background' | 'remove';
  /** What to do with floaters. */
  floaters: 'keep' | 'background' | 'remove';
  /**
   * Connected pieces of the scene lighter (in total opacity) than this
   * fraction of the largest piece count as floaters.
   */
  floaterSize: number;
  /** How floaters are found (see `FloaterMethod`). */
  floaterMethod: FloaterMethod;
  /** `support`: opacity, 0-1, a voxel needs to count as solid. Higher removes more. */
  floaterSupport: number;
  /** `statistical`: standard deviations past the mean neighbour distance that make a floater. Lower removes more. */
  floaterStd: number;
  /**
   * `radius`: the search radius, in multiples of the scene's typical spacing
   * (the median distance from a splat to its 8th nearest neighbour). Lower
   * removes more.
   */
  floaterRadius: number;
  /**
   * `local`: density, as a share (0-1) of the density around it, below which
   * a see-through splat is a floater. Higher removes more.
   */
  floaterDensity: number;
}

export const defaultCleanup: CleanupOptions = {
  minOpacity: 0.02,
  background: true,
  bleed: 0.5,
  bleedMode: 'background',
  floaters: 'remove',
  floaterSize: 0.01,
  floaterMethod: 'components',
  floaterSupport: 0.1,
  floaterStd: 2,
  floaterRadius: 3,
  floaterDensity: 0.05,
};

export interface CleanupStats {
  input: number;
  /** Splats dropped in total (faint ones, plus floaters / bleed when set to 'remove'). */
  removed: number;
  /** Splats in the far background shell. */
  background: number;
  /** Sky-bleed splats found (dropped or pushed behind, per `bleedMode`). */
  bleed: number;
  /** Floaters found (dropped or pushed behind, per `floaters`). */
  floaters: number;
  /** Radius (from `center`) beyond which splats are background. */
  coreRadius: number;
  center: [number, number, number];
  ms: number;
}

export interface CleanupResult {
  /** The kept splats. */
  data: SplatData;
  /** Per kept splat: 1 = draw in the back layer, 0 = normal. */
  backLayer: Uint8Array;
  stats: CleanupStats;
}

/** Raw labels: 0 drop, 1 back layer, 2 front. Self-contained so it can run in a worker. */
function classify(
  positions: Float32Array,
  colors: Uint8Array,
  scales: Float32Array,
  rotations: Float32Array,
  count: number,
  /** The last this-many splats are the scene's environment: always background, and left out of finding the core. */
  env: number,
  opts: CleanupOptions,
): { labels: Uint8Array; stats: CleanupStats } {
  const t0 = performance.now();
  const BG = 1, FG = 2;
  const labels = new Uint8Array(count).fill(FG);
  const alpha = (i: number) => colors[i * 4 + 3] / 255;
  // A splat's size: the radius of the disc it spans, √(largest × middle
  // scale). (Not its volume: a flat splat on a surface covers as much as a
  // round one, but has next to no volume.) Its volume, up to a constant, is
  // this cubed.
  const size = (i: number) => {
    const a = scales[i * 3], b = scales[i * 3 + 1], c = scales[i * 3 + 2];
    const hi = Math.max(a, b, c), lo = Math.min(a, b, c);
    return Math.max(Math.sqrt(hi * (a + b + c - hi - lo)), 1e-12);
  };
  const volume = (i: number) => size(i) ** 3;
  let removed = 0, nBg = 0, nBleed = 0, nFloat = 0;

  for (let i = 0; i < count; i++) {
    if (alpha(i) < opts.minOpacity) { labels[i] = 0; removed++; }
  }

  // Robust centre: per-axis median of a sample.
  const scene = Math.max(0, count - env);
  const step = Math.max(1, Math.floor(scene / 50000));
  const med = (axis: number) => {
    const a: number[] = [];
    for (let i = 0; i < scene; i += step) a.push(positions[i * 3 + axis]);
    a.sort((p, q) => p - q);
    return a[a.length >> 1] ?? 0;
  };
  const center: [number, number, number] = [med(0), med(1), med(2)];
  const dist = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    dist[i] = Math.hypot(positions[i * 3] - center[0], positions[i * 3 + 1] - center[1], positions[i * 3 + 2] - center[2]);
  }

  // Otsu threshold on log distance, weighted by opacity.
  const B = 128;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < scene; i += step) {
    const l = Math.log(dist[i] + 1e-9);
    if (l < lo) lo = l;
    if (l > hi) hi = l;
  }
  if (!(hi > lo)) hi = lo + 1;
  const binOf = (r: number) => Math.max(0, Math.min(B - 1, Math.floor(((Math.log(r + 1e-9) - lo) / (hi - lo)) * B)));
  const hist = new Float64Array(B);
  for (let i = 0; i < scene; i++) if (labels[i]) hist[binOf(dist[i])] += alpha(i);
  let tot = 0, sumAll = 0;
  for (let b = 0; b < B; b++) { tot += hist[b]; sumAll += b * hist[b]; }
  let wB = 0, sumB = 0, best = -1, th = B - 1;
  for (let b = 0; b < B - 1; b++) {
    wB += hist[b];
    sumB += b * hist[b];
    const wF = tot - wB;
    if (!wB || !wF) continue;
    const v = wB * wF * (sumB / wB - (sumAll - sumB) / wF) ** 2;
    if (v > best) { best = v; th = b; }
  }
  // Is there a far shell at all? Otsu always finds a split, but around an
  // object scan (nothing past it) it cuts the object in two. Where there are
  // real surroundings they sit about ten times or more as far out as the
  // scene, on average (opacity-weighted, in log distance); an object's two
  // halves, two or three. Without a shell, the "core" is the whole scene
  // (all but its farthest half a percent), nothing is background, and there
  // is no sky colour for bleed to look for. (Inside the function: it runs
  // in a worker on its own.)
  const MIN_SHELL = 4;
  let w0 = 0, s0 = 0;
  for (let b = 0; b <= th; b++) { w0 += hist[b]; s0 += b * hist[b]; }
  const w1 = tot - w0, s1 = sumAll - s0;
  // (A scene with its own environment keeps the split as before: it only sizes the grid below.)
  const shell = env > 0 || w0 > 0 && w1 > 0 && Math.exp(((s1 / w1 - s0 / w0) * (hi - lo)) / B) >= MIN_SHELL;
  let edge = B - 1;
  for (let b = 0, acc = 0; b < B; b++) {
    acc += hist[b];
    if (acc >= 0.995 * tot) { edge = b; break; }
  }
  const coreRadius = Math.exp(lo + ((shell ? th : edge) + 1) / B * (hi - lo));

  // Background colour palette: k-means (k=8) on a sample of far splats.
  const K = 8;
  const pal = new Float32Array(K * 3);
  const sample: number[] = [];
  for (let i = 0; i < count; i++) {
    // The environment is background whatever its distance (and whether or not `background` is on).
    if (i >= scene && labels[i]) {
      labels[i] = BG;
      nBg++;
      if (alpha(i) > 0.2 && sample.length < 30000 * 3 && i % 3 === 0) sample.push(colors[i * 4] / 255, colors[i * 4 + 1] / 255, colors[i * 4 + 2] / 255);
    } else if (env > 0) {
      // A scene that brings its own environment has its background already:
      // the rest is all scene, however far it reaches (a long trail, say).
      continue;
    } else if (!shell) {
      continue;
    } else if (labels[i] && dist[i] > coreRadius && alpha(i) > 0.2) {
      if (opts.background) { labels[i] = BG; nBg++; }
      if (sample.length < 30000 * 3 && (i % 3 === 0)) sample.push(colors[i * 4] / 255, colors[i * 4 + 1] / 255, colors[i * 4 + 2] / 255);
    } else if (labels[i] && dist[i] > coreRadius && opts.background) {
      labels[i] = BG;
      nBg++;
    }
  }
  const ns = sample.length / 3;
  if (ns >= K) {
    for (let k = 0; k < K; k++) {
      const s = Math.floor(((k + 0.5) / K) * ns);
      pal[k * 3] = sample[s * 3]; pal[k * 3 + 1] = sample[s * 3 + 1]; pal[k * 3 + 2] = sample[s * 3 + 2];
    }
    const acc = new Float64Array(K * 4);
    for (let it = 0; it < 8; it++) {
      acc.fill(0);
      for (let s = 0; s < ns; s++) {
        const r = sample[s * 3], g = sample[s * 3 + 1], b = sample[s * 3 + 2];
        let bk = 0, bd = Infinity;
        for (let k = 0; k < K; k++) {
          const d = (r - pal[k * 3]) ** 2 + (g - pal[k * 3 + 1]) ** 2 + (b - pal[k * 3 + 2]) ** 2;
          if (d < bd) { bd = d; bk = k; }
        }
        acc[bk * 4] += r; acc[bk * 4 + 1] += g; acc[bk * 4 + 2] += b; acc[bk * 4 + 3]++;
      }
      for (let k = 0; k < K; k++) {
        const c = acc[k * 4 + 3];
        if (c) { pal[k * 3] = acc[k * 4] / c; pal[k * 3 + 1] = acc[k * 4 + 1] / c; pal[k * 3 + 2] = acc[k * 4 + 2] / c; }
      }
    }
  }

  // Grid over the core: per cell, splat count and opacity-weighted colour of solid splats.
  const SOLID = 0.5;
  const cell = coreRadius / 80;
  const G = 1 << 10;
  const keyOf = (x: number, y: number, z: number) => {
    const ix = Math.floor((x - center[0]) / cell) + (G >> 1);
    const iy = Math.floor((y - center[1]) / cell) + (G >> 1);
    const iz = Math.floor((z - center[2]) / cell) + (G >> 1);
    return (ix * G + iy) * G + iz;
  };
  const cells = new Map<number, Float64Array>(); // [count, solidW, r, g, b, mass, id]
  const cellOf = new Int32Array(count).fill(-1);
  const cellList: Float64Array[] = [];
  const cellKeys: number[] = [];
  // (Splats past the grid's reach, which only a scene with its own
  // environment keeps in front, are left out of it.)
  const reach = (G >> 1) * cell * 0.95;
  const inGrid = (i: number) => Math.abs(positions[i * 3] - center[0]) < reach &&
    Math.abs(positions[i * 3 + 1] - center[1]) < reach && Math.abs(positions[i * 3 + 2] - center[2]) < reach;
  const cellAt = (key: number) => {
    let c = cells.get(key);
    if (!c) {
      cells.set(key, (c = new Float64Array(7)));
      c[6] = cellList.length;
      cellList.push(c);
      cellKeys.push(key);
    }
    return c;
  };
  // A splat's opacity counts in every cell its Gaussian covers (out to COVER
  // standard deviations, where it's at least 60% of its peak; at most MAXC
  // cells either side of its centre), not only the one holding its centre: a
  // wall of a few big splats is as solid as one of many small ones. (Only
  // the free-pieces search uses it.) Covered cells' opacity is summed in a
  // hash table of its own first (keys fit 32 bits, unlike a Map's fast ones);
  // only cells that end up occupied (OCC) become cells.
  const COVER = 1, MAXC = 8, OCC = 0.5;
  let covCap = 1 << 16, covUsed = 0;
  let covKeys = new Int32Array(covCap).fill(-1), covMass = new Float32Array(covCap);
  const covSlot = (keys: Int32Array, k: number) => {
    const m = keys.length - 1;
    let s = Math.imul(k, 0x9e3779b1) >>> 7 & m;
    while (keys[s] !== k && keys[s] !== -1) s = (s + 1) & m;
    return s;
  };
  const addCover = (k: number, a: number) => {
    let s = covSlot(covKeys, k);
    if (covKeys[s] === -1) {
      if (++covUsed > covCap >> 1) {
        const ok = covKeys, om = covMass;
        covCap <<= 1;
        covKeys = new Int32Array(covCap).fill(-1); covMass = new Float32Array(covCap);
        for (let t = 0; t < ok.length; t++) if (ok[t] !== -1) { const u = covSlot(covKeys, ok[t]); covKeys[u] = ok[t]; covMass[u] = om[t]; }
        s = covSlot(covKeys, k);
      }
      covKeys[s] = k;
    }
    covMass[s] += a;
  };
  const cover = opts.floaters !== 'keep' && (opts.floaterMethod === 'components' || opts.floaterMethod === 'combined');
  const half = G >> 1;
  const R = new Float64Array(9);
  const cLo = [0, 0, 0], cHi = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    if (labels[i] !== FG || !inGrid(i)) continue;
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
    const key = keyOf(px, py, pz);
    const c = cellAt(key);
    cellOf[i] = c[6];
    c[0]++;
    const a = alpha(i);
    c[5] += a;
    if (a >= SOLID) {
      c[1] += a;
      c[2] += a * colors[i * 4]; c[3] += a * colors[i * 4 + 1]; c[4] += a * colors[i * 4 + 2];
    }
    // The cells its COVER-sigma ellipsoid reaches, besides its own.
    if (!cover) continue;
    const sx = Math.max(scales[i * 3], 1e-12), sy = Math.max(scales[i * 3 + 1], 1e-12), sz = Math.max(scales[i * 3 + 2], 1e-12);
    if (COVER * Math.max(sx, sy, sz) < cell * 0.5) continue;  // within its own cell, or nearly
    const w = rotations[i * 4], x = rotations[i * 4 + 1], y = rotations[i * 4 + 2], z = rotations[i * 4 + 3];
    // Rows are the splat's axes.
    R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y + w * z); R[2] = 2 * (x * z - w * y);
    R[3] = 2 * (x * y - w * z); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z + w * x);
    R[6] = 2 * (x * z + w * y); R[7] = 2 * (y * z - w * x); R[8] = 1 - 2 * (x * x + y * y);
    const p = [px, py, pz];
    let one = true;
    for (let k = 0; k < 3; k++) {
      const e = COVER * Math.sqrt((R[k] * sx) ** 2 + (R[3 + k] * sy) ** 2 + (R[6 + k] * sz) ** 2);
      const ic = Math.floor((p[k] - center[k]) / cell);
      cLo[k] = Math.max(Math.floor((p[k] - e - center[k]) / cell), ic - MAXC, -half + 1);
      cHi[k] = Math.min(Math.floor((p[k] + e - center[k]) / cell), ic + MAXC, half - 2);
      if (cLo[k] !== cHi[k]) one = false;
    }
    if (one) continue;
    for (let gx = cLo[0]; gx <= cHi[0]; gx++) for (let gy = cLo[1]; gy <= cHi[1]; gy++) for (let gz = cLo[2]; gz <= cHi[2]; gz++) {
      const k = ((gx + half) * G + (gy + half)) * G + (gz + half);
      if (k === key) continue;
      // The cell's point nearest the centre, in the splat's own units.
      const x0 = center[0] + gx * cell, y0 = center[1] + gy * cell, z0 = center[2] + gz * cell;
      const dx = Math.min(Math.max(px, x0), x0 + cell) - px;
      const dy = Math.min(Math.max(py, y0), y0 + cell) - py;
      const dz = Math.min(Math.max(pz, z0), z0 + cell) - pz;
      const lx = (R[0] * dx + R[1] * dy + R[2] * dz) / sx;
      const ly = (R[3] * dx + R[4] * dy + R[5] * dz) / sy;
      const lz = (R[6] * dx + R[7] * dy + R[8] * dz) / sz;
      if (lx * lx + ly * ly + lz * lz > COVER * COVER) continue;
      addCover(k, a);
    }
  }
  // Occupied cells that hold no splat's centre, for the free-pieces search only.
  const coverKeys: number[] = [], coverMass: number[] = [];
  for (let t = 0; t < covCap; t++) {
    const k = covKeys[t];
    if (k === -1) continue;
    const m = covMass[t], c = cells.get(k);
    if (c) c[5] += m;
    else if (m >= OCC) { coverKeys.push(k); coverMass.push(m); }
  }

  // Floaters, by one of several methods (see FloaterMethod).
  //
  // components: connected components of the occupancy grid (the idea behind
  // splat-transform's --filter-cluster): cells holding at least OCC opacity
  // (from every splat that covers them, so big splats count for the space
  // they fill) are "occupied"; 26-connected occupied cells form pieces; pieces much
  // lighter than the largest one are floaters. A splat is kept if its cell,
  // or a neighbouring cell, belongs to a kept piece. This catches clumps of
  // floaters (which support each other) and opaque floaters too.
  const floatersOn = opts.floaters !== 'keep';
  const nc = cellList.length;
  const keptCell = new Uint8Array(nc);
  // (combined: components here, then local below.)
  const method = opts.floaterMethod === 'combined' ? 'local' : opts.floaterMethod;
  if (floatersOn && nc && (opts.floaterMethod === 'components' || opts.floaterMethod === 'combined')) {
    // The cells with splats' centres (0 to nc-1), then the occupied ones with none.
    const na = nc + coverKeys.length;
    const keyAt = new Int32Array(na), mass5 = new Float64Array(na);
    for (let c = 0; c < nc; c++) { keyAt[c] = cellKeys[c]; mass5[c] = cellList[c][5]; }
    for (let c = 0; c < coverKeys.length; c++) { keyAt[nc + c] = coverKeys[c]; mass5[nc + c] = coverMass[c]; }
    const comp = new Int32Array(na).fill(-1);
    const compMass: number[] = [];
    // Each cell's id by key, in a hash table (far faster than the Map here, with
    // many cells and 26 lookups each).
    let idCap = 16;
    while (idCap < na * 2) idCap *= 2;
    const idMask = idCap - 1;
    const idKeys = new Int32Array(idCap).fill(-1), idVals = new Int32Array(idCap);
    const idSlot = (k: number) => {
      let s = Math.imul(k, 0x9e3779b1) >>> 7 & idMask;
      while (idKeys[s] !== k && idKeys[s] !== -1) s = (s + 1) & idMask;
      return s;
    };
    for (let c = 0; c < na; c++) { const t = idSlot(keyAt[c]); idKeys[t] = keyAt[c]; idVals[t] = c; }
    const idOf = (k: number) => { const t = idSlot(k); return idKeys[t] === k ? idVals[t] : -1; };
    const queue = new Int32Array(na);
    const offs: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (dx || dy || dz) offs.push((dx * G + dy) * G + dz);
    }
    for (let c = 0; c < na; c++) {
      if (comp[c] >= 0 || mass5[c] < OCC) continue;
      const id = compMass.length;
      let head = 0, tail = 0, mass = 0;
      queue[tail++] = c;
      comp[c] = id;
      while (head < tail) {
        const cc = queue[head++];
        mass += mass5[cc];
        const k = keyAt[cc];
        for (const o of offs) {
          const nj = idOf(k + o);
          if (nj >= 0 && comp[nj] < 0 && mass5[nj] >= OCC) { comp[nj] = id; queue[tail++] = nj; }
        }
      }
      compMass.push(mass);
    }
    let largest = 0;
    for (const m of compMass) if (m > largest) largest = m;
    const keepComp = compMass.map((m) => m >= largest * opts.floaterSize);
    for (let c = 0; c < nc; c++) {
      if (comp[c] >= 0 && keepComp[comp[c]]) { keptCell[c] = 1; continue; }
      // Dilate by one cell so splats on the edge of a kept piece stay.
      const k = cellKeys[c];
      for (const o of offs) {
        const nj = idOf(k + o);
        if (nj >= 0 && comp[nj] >= 0 && keepComp[comp[nj]]) { keptCell[c] = 2; break; }
      }
    }
    for (let i = 0; i < count; i++) {
      if (labels[i] !== FG || cellOf[i] < 0 || keptCell[cellOf[i]]) continue;
      labels[i] = opts.floaters === 'remove' ? 0 : BG;
      nFloat++;
      if (!labels[i]) removed++;
    }
  }
  if (floatersOn && method !== 'components') {
    // The candidates: foreground splats (background ones are behind anyway).
    let nCand = 0;
    for (let i = 0; i < count; i++) if (labels[i] === FG) nCand++;
    const cand = new Int32Array(nCand);
    for (let i = 0, j = 0; i < count; i++) if (labels[i] === FG) cand[j++] = i;
    const floater = new Uint8Array(count);

    // Sparse grids keyed by integer cell coordinates (offset to be positive,
    // under 2^17 per axis) in an open-addressed hash.
    const OFF = 65536, K2 = 131072, K3 = K2 * K2;
    const pow2 = (n: number) => { let c = 16; while (c < n) c *= 2; return c; };
    const slotOf = (keys: Float64Array, mask: number, ix: number, iy: number, iz: number, key: number) => {
      let s = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
      while (keys[s] !== key && keys[s] !== -1) s = (s + 1) & mask;
      return s;
    };
    const cellCoord = (v: number, c: number, size: number) => Math.floor((v - c) / size) + OFF;
    const inReach = (ix: number, iy: number, iz: number) => ix > 2 && iy > 2 && iz > 2 && ix < K2 - 3 && iy < K2 - 3 && iz < K2 - 3;

    if (method === 'support') {
      // splat-transform's --filter-floaters, on the CPU: sum every splat's
      // density (opacity x Gaussian falloff, at the point of each voxel
      // nearest its centre) into a sparse voxel grid; voxels whose opacity
      // (1 - e^-density) reaches floaterSupport are solid. A splat whose
      // centre is in a solid voxel, or which adds at least 1/255 to one, stays.
      // The voxel is three times the median splat's largest axis (their 5 cm,
      // in a scene's own units).
      const sz: number[] = [];
      const stp = Math.max(1, Math.floor(nCand / 20000));
      for (let j = 0; j < nCand; j += stp) {
        const i = cand[j];
        sz.push(Math.max(scales[i * 3], scales[i * 3 + 1], scales[i * 3 + 2]));
      }
      sz.sort((a, b) => a - b);
      const v = Math.max(3 * (sz[sz.length >> 1] ?? 0), coreRadius / 20000, 1e-6);
      const MAXH = 6; // voxels either side of the centre a splat reaches, at most
      let cap = pow2(nCand * 8), mask = cap - 1, used = 0;
      let keys = new Float64Array(cap).fill(-1), dens = new Float32Array(cap);
      const grow = () => {
        const ok = keys, od = dens;
        cap *= 2; mask = cap - 1;
        keys = new Float64Array(cap).fill(-1); dens = new Float32Array(cap);
        for (let s = 0; s < ok.length; s++) {
          const key = ok[s];
          if (key === -1) continue;
          const iz = Math.floor(key / K3), iy = Math.floor((key - iz * K3) / K2), ix = key - iz * K3 - iy * K2;
          const t = slotOf(keys, mask, ix, iy, iz, key);
          keys[t] = key; dens[t] = od[s];
        }
      };
      // Per splat: rotation (local axes as rows), inverse scales, reach.
      const rot = new Float64Array(9);
      const setRot = (i: number) => {
        const w = rotations[i * 4], x = rotations[i * 4 + 1], y = rotations[i * 4 + 2], z = rotations[i * 4 + 3];
        // Columns of R are the splat's axes; store R transposed (rows = axes).
        rot[0] = 1 - 2 * (y * y + z * z); rot[1] = 2 * (x * y + w * z); rot[2] = 2 * (x * z - w * y);
        rot[3] = 2 * (x * y - w * z); rot[4] = 1 - 2 * (x * x + z * z); rot[5] = 2 * (y * z + w * x);
        rot[6] = 2 * (x * z + w * y); rot[7] = 2 * (y * z - w * x); rot[8] = 1 - 2 * (x * x + y * y);
      };
      // Mahalanobis distance squared from splat i's centre to the point of voxel (ix,iy,iz) nearest it.
      const md2 = (i: number, ix: number, iy: number, iz: number) => {
        const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
        const x0 = (ix - OFF) * v + center[0], y0 = (iy - OFF) * v + center[1], z0 = (iz - OFF) * v + center[2];
        const dx = Math.min(Math.max(px, x0), x0 + v) - px;
        const dy = Math.min(Math.max(py, y0), y0 + v) - py;
        const dz = Math.min(Math.max(pz, z0), z0 + v) - pz;
        const sx = Math.max(scales[i * 3], 1e-9), sy = Math.max(scales[i * 3 + 1], 1e-9), sz2 = Math.max(scales[i * 3 + 2], 1e-9);
        const lx = (rot[0] * dx + rot[1] * dy + rot[2] * dz) / sx;
        const ly = (rot[3] * dx + rot[4] * dy + rot[5] * dz) / sy;
        const lz = (rot[6] * dx + rot[7] * dy + rot[8] * dz) / sz2;
        return lx * lx + ly * ly + lz * lz;
      };
      // The splat's 3-sigma box, in voxels (clamped to MAXH either side).
      const box = new Int32Array(6);
      const setBox = (i: number) => {
        const sx = scales[i * 3], sy = scales[i * 3 + 1], sz2 = scales[i * 3 + 2];
        // World extent per axis: 3 * sqrt(sum over local axes of (R_ak * s_k)^2).
        for (let a = 0; a < 3; a++) {
          const e = 3 * Math.sqrt((rot[a] * sx) ** 2 + (rot[3 + a] * sy) ** 2 + (rot[6 + a] * sz2) ** 2);
          const p = positions[i * 3 + a], c = center[a];
          const ic = cellCoord(p, c, v);
          box[a] = Math.max(cellCoord(p - e, c, v), ic - MAXH);
          box[3 + a] = Math.min(cellCoord(p + e, c, v), ic + MAXH);
        }
      };
      for (let j = 0; j < nCand; j++) {
        const i = cand[j];
        const a = alpha(i);
        setRot(i); setBox(i);
        if (!inReach(box[0], box[1], box[2]) || !inReach(box[3], box[4], box[5])) continue;
        for (let iz = box[2]; iz <= box[5]; iz++) for (let iy = box[1]; iy <= box[4]; iy++) for (let ix = box[0]; ix <= box[3]; ix++) {
          const m = md2(i, ix, iy, iz);
          if (m > 9) continue;
          const key = ix + iy * K2 + iz * K3;
          let s = slotOf(keys, mask, ix, iy, iz, key);
          if (keys[s] === -1) {
            if (++used > cap * 0.6) { grow(); s = slotOf(keys, mask, ix, iy, iz, key); }
            keys[s] = key;
          }
          dens[s] += a * Math.exp(-0.5 * m);
        }
      }
      const solidD = -Math.log(1 - Math.min(opts.floaterSupport, 0.999));
      const solidAt = (ix: number, iy: number, iz: number) => {
        const key = ix + iy * K2 + iz * K3;
        const s = slotOf(keys, mask, ix, iy, iz, key);
        return keys[s] === key && dens[s] >= solidD;
      };
      for (let j = 0; j < nCand; j++) {
        const i = cand[j];
        setRot(i); setBox(i);
        if (!inReach(box[0], box[1], box[2]) || !inReach(box[3], box[4], box[5])) continue;
        const c0 = cellCoord(positions[i * 3], center[0], v), c1 = cellCoord(positions[i * 3 + 1], center[1], v), c2 = cellCoord(positions[i * 3 + 2], center[2], v);
        if (solidAt(c0, c1, c2)) continue;
        const a = alpha(i);
        let kept = false;
        for (let iz = box[2]; iz <= box[5] && !kept; iz++) for (let iy = box[1]; iy <= box[4] && !kept; iy++) for (let ix = box[0]; ix <= box[3]; ix++) {
          if (!solidAt(ix, iy, iz)) continue;
          if (a * Math.exp(-0.5 * md2(i, ix, iy, iz)) >= 1 / 255) { kept = true; break; }
        }
        if (!kept) floater[i] = 1;
      }
    } else {
      // Neighbour search for the two point-cloud filters: a stack of sparse
      // grids over the candidates, the cell doubling per level, so a query
      // starts fine and climbs until its 3x3x3 cells hold enough splats.
      const LEVELS = 12;
      const c0 = coreRadius / 1024;
      type Level = { size: number; mask: number; keys: Float64Array; ids: Int32Array; start: Int32Array; items: Int32Array };
      const levels: (Level | null)[] = new Array(LEVELS).fill(null);
      const level = (l: number): Level => {
        const have = levels[l];
        if (have) return have;
        const size = c0 * 2 ** l;
        // A level has no more cells than any finer one (or than splats).
        let bound = nCand;
        for (let f = l - 1; f >= 0; f--) { const F = levels[f]; if (F) { bound = F.start.length - 1; break; } }
        const cap = pow2(Math.ceil(bound / 0.6) + 1), mask = cap - 1;
        const keys = new Float64Array(cap).fill(-1), ids = new Int32Array(cap);
        const cellOfC = new Int32Array(nCand);
        const counts: number[] = [];
        for (let j = 0; j < nCand; j++) {
          const i = cand[j];
          const ix = cellCoord(positions[i * 3], center[0], size), iy = cellCoord(positions[i * 3 + 1], center[1], size), iz = cellCoord(positions[i * 3 + 2], center[2], size);
          if (!inReach(ix, iy, iz)) { cellOfC[j] = -1; continue; }
          const key = ix + iy * K2 + iz * K3;
          const s = slotOf(keys, mask, ix, iy, iz, key);
          if (keys[s] === -1) { keys[s] = key; ids[s] = counts.length; counts.push(0); }
          cellOfC[j] = ids[s];
          counts[ids[s]]++;
        }
        const nCells = counts.length;
        const start = new Int32Array(nCells + 1);
        for (let c = 0; c < nCells; c++) start[c + 1] = start[c] + counts[c];
        const fill = start.slice(0, nCells);
        const items = new Int32Array(start[nCells]);
        for (let j = 0; j < nCand; j++) if (cellOfC[j] >= 0) items[fill[cellOfC[j]]++] = cand[j];
        return (levels[l] = { size, mask, keys, ids, start, items });
      };
      // The cells (ids) of the 3x3x3 block around splat i at a level; returns the splats in them.
      const block = new Int32Array(27);
      let blockN = 0;
      const gather = (i: number, L: Level) => {
        const ix = cellCoord(positions[i * 3], center[0], L.size), iy = cellCoord(positions[i * 3 + 1], center[1], L.size), iz = cellCoord(positions[i * 3 + 2], center[2], L.size);
        blockN = 0;
        let total = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = ix + dx, y = iy + dy, z = iz + dz, key = x + y * K2 + z * K3;
          const s = slotOf(L.keys, L.mask, x, y, z, key);
          if (L.keys[s] !== key) continue;
          const c = L.ids[s];
          block[blockN++] = c;
          total += L.start[c + 1] - L.start[c];
        }
        return total;
      };
      // Distances to splat i's k nearest neighbours (squared, ascending) into best, and which they are into
      // bestId; returns how many were found.
      const best = new Float64Array(32);
      const bestId = new Int32Array(32);
      const knn = (i: number, k: number) => {
        for (let l = 0; l < LEVELS; l++) {
          const L = level(l);
          if (gather(i, L) - 1 < k && l < LEVELS - 1) continue;
          const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
          let n = 0;
          for (let b = 0; b < blockN; b++) {
            const c = block[b];
            for (let t = L.start[c]; t < L.start[c + 1]; t++) {
              const o = L.items[t];
              if (o === i) continue;
              const d = (positions[o * 3] - px) ** 2 + (positions[o * 3 + 1] - py) ** 2 + (positions[o * 3 + 2] - pz) ** 2;
              if (n === k && d >= best[k - 1]) continue;
              let q = n < k ? n++ : k - 1;
              while (q > 0 && best[q - 1] > d) { best[q] = best[q - 1]; bestId[q] = bestId[q - 1]; q--; }
              best[q] = d;
              bestId[q] = o;
            }
          }
          return n;
        }
        return 0;
      };
      if (method === 'statistical') {
        // Statistical outlier removal: mean distance to the K nearest neighbours,
        // floater if past the scene's mean + floaterStd standard deviations.
        const K = 20;
        const md = new Float32Array(nCand);
        let sum = 0, sum2 = 0, nOk = 0;
        for (let j = 0; j < nCand; j++) {
          const i = cand[j];
          const ix = cellCoord(positions[i * 3], center[0], c0), iy = cellCoord(positions[i * 3 + 1], center[1], c0), iz = cellCoord(positions[i * 3 + 2], center[2], c0);
          if (!inReach(ix, iy, iz)) { md[j] = -1; continue; }
          const n = knn(i, K);
          let m = 0;
          for (let q = 0; q < n; q++) m += Math.sqrt(best[q]);
          // Missing neighbours count as twice the farthest search's reach.
          m = (m + (K - n) * 2 * c0 * 2 ** (LEVELS - 1)) / K;
          md[j] = m; sum += m; sum2 += m * m; nOk++;
        }
        const mean = sum / Math.max(nOk, 1);
        const sd = Math.sqrt(Math.max(sum2 / Math.max(nOk, 1) - mean * mean, 0));
        const lim = mean + opts.floaterStd * sd;
        for (let j = 0; j < nCand; j++) if (md[j] > lim) floater[cand[j]] = 1;
      } else if (method === 'local') {
        // Local density: how much Gaussian there is around each splat (the
        // opacity times the volume of it and its K nearest neighbours, over
        // the volume of the ball reaching the farthest of them, or the splat's
        // own extent if that's bigger), against the typical (geometric mean)
        // density over the 3x3x3 regions around it, weighted by how many
        // splats each holds, so a few sparse splats over dense ground count
        // against the ground. Splats count by their size, not one each: a few
        // big ones fill as much as many small ones, and a big faint one is
        // as dense as it is opaque.
        const K = 10;
        const RL = 5; // regions are 32 finest cells across
        const R = level(RL);
        const nReg = R.start.length - 1;
        const regSum = new Float64Array(nReg), regN = new Float64Array(nReg);
        const lmd = new Float32Array(nCand);
        const regOf = new Int32Array(nCand).fill(-1);
        for (let j = 0; j < nCand; j++) {
          const i = cand[j];
          const ix = cellCoord(positions[i * 3], center[0], R.size), iy = cellCoord(positions[i * 3 + 1], center[1], R.size), iz = cellCoord(positions[i * 3 + 2], center[2], R.size);
          if (!inReach(ix, iy, iz)) continue;
          const key = ix + iy * K2 + iz * K3;
          const s = slotOf(R.keys, R.mask, ix, iy, iz, key);
          if (R.keys[s] !== key) continue;
          const n = knn(i, K);
          if (!n) continue;
          let mass = alpha(i) * volume(i);  // splat i and its neighbours
          for (let q = 0; q < n; q++) mass += alpha(bestId[q]) * volume(bestId[q]);
          // The ball's radius cubed (2σ, so a splat's own reach is twice its size).
          const reach3 = Math.max(best[n - 1] ** 1.5, 8 * volume(i));
          // Stored as -log density, so higher is sparser.
          const l = -Math.log(mass / reach3 + 1e-30);
          lmd[j] = l;
          regOf[j] = R.ids[s];
          regSum[R.ids[s]] += l; regN[R.ids[s]]++;
        }
        // A share d of the density around, in log terms -ln(d).
        const lim = -Math.log(Math.min(Math.max(opts.floaterDensity, 1e-6), 1));
        for (let j = 0; j < nCand; j++) {
          if (regOf[j] < 0) continue;
          const i = cand[j];
          gather(i, R);
          let sum = 0, n = 0;
          for (let b = 0; b < blockN; b++) { sum += regSum[block[b]]; n += regN[block[b]]; }
          // Only see-through splats: haze is faint, while an opaque splat
          // with sparse neighbours is a big flat piece of a real surface
          // (sand, a wall), and opaque clumps afloat are components' to find.
          if (n && alpha(i) < SOLID && lmd[j] - sum / n > lim) floater[i] = 1;
        }
      } else {
        // Radius outlier removal: fewer than MIN others within floaterRadius
        // times the typical spacing (median distance to the MIN-th neighbour).
        const MIN = 8;
        const d8: number[] = [];
        const stp = Math.max(1, Math.floor(nCand / 20000));
        for (let j = 0; j < nCand; j += stp) {
          const i = cand[j];
          const ix = cellCoord(positions[i * 3], center[0], c0), iy = cellCoord(positions[i * 3 + 1], center[1], c0), iz = cellCoord(positions[i * 3 + 2], center[2], c0);
          if (!inReach(ix, iy, iz)) continue;
          if (knn(i, MIN) === MIN) d8.push(Math.sqrt(best[MIN - 1]));
        }
        d8.sort((a, b) => a - b);
        const r = opts.floaterRadius * (d8[d8.length >> 1] ?? c0);
        const r2 = r * r;
        let l = 0;
        while (l < LEVELS - 1 && c0 * 2 ** l < r) l++;
        const L = level(l);
        for (let j = 0; j < nCand; j++) {
          const i = cand[j];
          const ix = cellCoord(positions[i * 3], center[0], L.size), iy = cellCoord(positions[i * 3 + 1], center[1], L.size), iz = cellCoord(positions[i * 3 + 2], center[2], L.size);
          if (!inReach(ix, iy, iz)) continue;
          if (gather(i, L) - 1 < MIN) { floater[i] = 1; continue; }
          const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
          let n = 0;
          for (let b = 0; b < blockN && n < MIN; b++) {
            const c = block[b];
            for (let t = L.start[c]; t < L.start[c + 1]; t++) {
              const o = L.items[t];
              if (o === i) continue;
              if ((positions[o * 3] - px) ** 2 + (positions[o * 3 + 1] - py) ** 2 + (positions[o * 3 + 2] - pz) ** 2 <= r2 && ++n >= MIN) break;
            }
          }
          if (n < MIN) floater[i] = 1;
        }
      }
    }
    for (let i = 0; i < count; i++) {
      if (!floater[i] || labels[i] !== FG) continue;
      labels[i] = opts.floaters === 'remove' ? 0 : BG;
      nFloat++;
      if (!labels[i]) removed++;
    }
  }

  const bleedOn = opts.bleed > 0 && ns >= K;
  for (let i = 0; i < count; i++) {
    if (labels[i] !== FG || cellOf[i] < 0) continue;
    const a = alpha(i);
    if (a >= SOLID) continue;
    if (!bleedOn) continue;
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    let w = 0, r = 0, g = 0, b = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const c = cells.get(keyOf(x + dx * cell, y + dy * cell, z + dz * cell));
      if (!c) continue;
      w += c[1]; r += c[2]; g += c[3]; b += c[4];
    }
    const cr = colors[i * 4] / 255, cg = colors[i * 4 + 1] / 255, cb = colors[i * 4 + 2] / 255;
    let dBg = Infinity;
    for (let k = 0; k < K; k++) {
      const d = Math.hypot(cr - pal[k * 3], cg - pal[k * 3 + 1], cb - pal[k * 3 + 2]);
      if (d < dBg) dBg = d;
    }
    // Bleed: almost exactly a background colour, clearly unlike the solid
    // splats around it, and brighter than them (sky seen past an edge).
    if (w <= 0) continue;
    const lr = r / w / 255, lg = g / w / 255, lb = b / w / 255;
    const dLocal = Math.hypot(cr - lr, cg - lg, cb - lb);
    const lumDiff = 0.3 * (cr - lr) + 0.59 * (cg - lg) + 0.11 * (cb - lb);
    const s = opts.bleed;
    if (dBg < 0.04 + 0.1 * s && dLocal > 0.3 - 0.15 * s && lumDiff > 0.15 - 0.1 * s) {
      labels[i] = opts.bleedMode === 'remove' ? 0 : BG;
      nBleed++;
      if (!labels[i]) removed++;
    }
  }

  return {
    labels,
    stats: {
      input: count, removed, background: nBg, bleed: nBleed, floaters: nFloat,
      coreRadius, center, ms: Math.round(performance.now() - t0),
    },
  };
}

function compact(data: SplatData, labels: Uint8Array): { data: SplatData; backLayer: Uint8Array } {
  let n = 0;
  for (let i = 0; i < data.count; i++) if (labels[i]) n++;
  const out: SplatData = {
    count: n,
    positions: new Float32Array(n * 3),
    scales: new Float32Array(n * 3),
    rotations: new Float32Array(n * 4),
    colors: new Uint8Array(n * 4),
  };
  const ranks = data.elongationRank;
  if (ranks && ranks.length >= data.count) out.elongationRank = new Float32Array(n);
  const backLayer = new Uint8Array(n);
  // The environment stays at the end; count what's kept of it.
  const env = data.environment ?? 0;
  if (env > 0) {
    let kept = 0;
    for (let i = data.count - env; i < data.count; i++) if (labels[i]) kept++;
    out.environment = kept;
  }
  // A scene with no drops only needs layer labels and four bulk copies.
  // Preserve independent output buffers even when the entire input survives.
  if (n === data.count) {
    out.positions.set(data.positions.subarray(0, n * 3));
    out.scales.set(data.scales.subarray(0, n * 3));
    out.rotations.set(data.rotations.subarray(0, n * 4));
    out.colors.set(data.colors.subarray(0, n * 4));
    if (out.elongationRank) out.elongationRank.set(ranks!.subarray(0, n));
    for (let i = 0; i < n; i++) backLayer[i] = labels[i] === 1 ? 1 : 0;
    return { data: out, backLayer };
  }
  let j = 0;
  for (let i = 0; i < data.count; i++) {
    if (!labels[i]) continue;
    for (let k = 0; k < 3; k++) {
      out.positions[j * 3 + k] = data.positions[i * 3 + k];
      out.scales[j * 3 + k] = data.scales[i * 3 + k];
    }
    for (let k = 0; k < 4; k++) {
      out.rotations[j * 4 + k] = data.rotations[i * 4 + k];
      out.colors[j * 4 + k] = data.colors[i * 4 + k];
    }
    if (out.elongationRank) out.elongationRank[j] = ranks![i];
    backLayer[j] = labels[i] === 1 ? 1 : 0;
    j++;
  }
  return { data: out, backLayer };
}

/** Run the cleanup in a Web Worker (falls back to the main thread if workers are unavailable). */
export async function cleanupSplats(data: SplatData, options: Partial<CleanupOptions> = {}, signal?: AbortSignal): Promise<CleanupResult> {
  return prepareCleanup(data, options, signal, false);
}

/** Pack in the same job when this is the final set, avoiding another clone of the scene. */
export async function prepareCleanup(data: SplatData, options: Partial<CleanupOptions>, signal: AbortSignal | undefined,
  pack: boolean): Promise<CleanupResult & { packed?: PackedSplats }> {
  signal?.throwIfAborted();
  const opts = { ...defaultCleanup, ...options };
  if (typeof Worker === 'undefined') {
    const { labels, stats } = classify(data.positions, data.colors, data.scales, data.rotations, data.count, data.environment ?? 0, opts);
    const kept = compact(data, labels);
    return { ...kept, stats, packed: pack ? packSplats(kept.data) : undefined };
  }
  return runJob(`const classify = ${classify.toString()};
    const compact = ${compact.toString()};
    ${pack ? packingSource() : ''}
    self.onmessage = ({data: input}) => {
      const { positions, colors, scales, rotations, count, environment, opts } = input;
      const { labels, stats } = classify(positions, colors, scales, rotations, count, environment ?? 0, opts);
      const { data, backLayer } = compact(input, labels);
      const packed = input.pack ? packSplats(data) : undefined;
      const transfer = [data.positions.buffer, data.colors.buffer, data.scales.buffer, data.rotations.buffer, backLayer.buffer];
      if (data.elongationRank) transfer.push(data.elongationRank.buffer);
      if (packed) transfer.push(packed.data.buffer);
      self.postMessage({ data, backLayer, stats, packed }, transfer);
    };`, { positions: data.positions, colors: data.colors, scales: data.scales, rotations: data.rotations,
      count: data.count, environment: data.environment, elongationRank: data.elongationRank, opts, pack }, signal);
}
