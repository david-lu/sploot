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
 * - **floater**: splats in small pieces of the scene that float free of the
 *   main body (connected components of an opacity occupancy grid), whether
 *   faint or opaque, single or in clumps.
 *
 * Background, bleed and floater splats can then be drawn in a back layer, so
 * the foreground always paints over them, or dropped.
 */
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
}

export const defaultCleanup: CleanupOptions = {
  minOpacity: 0.02,
  background: true,
  bleed: 0.5,
  bleedMode: 'background',
  floaters: 'remove',
  floaterSize: 0.01,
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
  count: number,
  /** The last this-many splats are the scene's environment: always background, and left out of finding the core. */
  env: number,
  opts: CleanupOptions,
): { labels: Uint8Array; stats: CleanupStats } {
  const t0 = performance.now();
  const BG = 1, FG = 2;
  const labels = new Uint8Array(count).fill(FG);
  const alpha = (i: number) => colors[i * 4 + 3] / 255;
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
  for (let i = 0; i < count; i++) {
    if (labels[i] !== FG || !inGrid(i)) continue;
    const key = keyOf(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    let c = cells.get(key);
    if (!c) {
      cells.set(key, (c = new Float64Array(7)));
      c[6] = cellList.length;
      cellList.push(c);
      cellKeys.push(key);
    }
    cellOf[i] = c[6];
    c[0]++;
    const a = alpha(i);
    c[5] += a;
    if (a >= SOLID) {
      c[1] += a;
      c[2] += a * colors[i * 4]; c[3] += a * colors[i * 4 + 1]; c[4] += a * colors[i * 4 + 2];
    }
  }

  // Floaters, via connected components of the occupancy grid (the idea behind
  // splat-transform's --filter-cluster): cells holding at least OCC opacity
  // are "occupied"; 26-connected occupied cells form pieces; pieces much
  // lighter than the largest one are floaters. A splat is kept if its cell,
  // or a neighbouring cell, belongs to a kept piece. This catches clumps of
  // floaters (which support each other) and opaque floaters too.
  const floatersOn = opts.floaters !== 'keep';
  const nc = cellList.length;
  const keptCell = new Uint8Array(nc);
  if (floatersOn && nc) {
    const OCC = 0.5;
    const comp = new Int32Array(nc).fill(-1);
    const compMass: number[] = [];
    const queue = new Int32Array(nc);
    const offs: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (dx || dy || dz) offs.push((dx * G + dy) * G + dz);
    }
    for (let c = 0; c < nc; c++) {
      if (comp[c] >= 0 || cellList[c][5] < OCC) continue;
      const id = compMass.length;
      let head = 0, tail = 0, mass = 0;
      queue[tail++] = c;
      comp[c] = id;
      while (head < tail) {
        const cc = queue[head++];
        mass += cellList[cc][5];
        const k = cellKeys[cc];
        for (const o of offs) {
          const nb = cells.get(k + o);
          if (!nb) continue;
          const nj = nb[6];
          if (comp[nj] < 0 && nb[5] >= OCC) { comp[nj] = id; queue[tail++] = nj; }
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
        const nb = cells.get(k + o);
        if (nb && comp[nb[6]] >= 0 && keepComp[comp[nb[6]]]) { keptCell[c] = 2; break; }
      }
    }
    for (let i = 0; i < count; i++) {
      if (labels[i] !== FG || cellOf[i] < 0 || keptCell[cellOf[i]]) continue;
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
  const backLayer = new Uint8Array(n);
  // The environment stays at the end; count what's kept of it.
  const env = data.environment ?? 0;
  if (env > 0) {
    let kept = 0;
    for (let i = data.count - env; i < data.count; i++) if (labels[i]) kept++;
    out.environment = kept;
  }
  let j = 0;
  for (let i = 0; i < data.count; i++) {
    if (!labels[i]) continue;
    out.positions.set(data.positions.subarray(i * 3, i * 3 + 3), j * 3);
    out.scales.set(data.scales.subarray(i * 3, i * 3 + 3), j * 3);
    out.rotations.set(data.rotations.subarray(i * 4, i * 4 + 4), j * 4);
    out.colors.set(data.colors.subarray(i * 4, i * 4 + 4), j * 4);
    backLayer[j] = labels[i] === 1 ? 1 : 0;
    j++;
  }
  return { data: out, backLayer };
}

/** Run the cleanup in a Web Worker (falls back to the main thread if workers are unavailable). */
export async function cleanupSplats(data: SplatData, options: Partial<CleanupOptions> = {}): Promise<CleanupResult> {
  const opts = { ...defaultCleanup, ...options };
  let res: { labels: Uint8Array; stats: CleanupStats };
  if (typeof Worker === 'undefined') {
    res = classify(data.positions, data.colors, data.count, data.environment ?? 0, opts);
  } else {
    const src = `const classify = ${classify.toString()};
      self.onmessage = (e) => {
        const { positions, colors, count, env, opts } = e.data;
        const r = classify(positions, colors, count, env, opts);
        self.postMessage(r, [r.labels.buffer]);
      };`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const worker = new Worker(url);
    try {
      res = await new Promise((resolve, reject) => {
        worker.onmessage = (e) => resolve(e.data);
        worker.onerror = (e) => reject(new Error(`sploot: cleanup failed: ${e.message}`));
        worker.postMessage({ positions: data.positions, colors: data.colors, count: data.count, env: data.environment ?? 0, opts });
      });
    } finally {
      worker.terminate();
      URL.revokeObjectURL(url);
    }
  }
  const { data: kept, backLayer } = compact(data, res.labels);
  return { data: kept, backLayer, stats: res.stats };
}
