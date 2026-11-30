/**
 * Photo-editor style colour grading of the finished picture: basic
 * adjustments, levels, curves, colour balance and hue/saturation by colour
 * range. All of it is baked into one 3D lookup table, which the renderer
 * applies to the final image in a single pass (so any number of adjustments
 * costs the same).
 */

/** A curve point, input → output, both 0-1. */
export type CurvePoint = [number, number];

/** Colour balance for one tonal range, each -1 to 1. */
export interface ToneBalance {
  /** Negative: cyan, positive: red. */
  cyanRed: number;
  /** Negative: magenta, positive: green. */
  magentaGreen: number;
  /** Negative: yellow, positive: blue. */
  yellowBlue: number;
}

export interface HueAdjust {
  /** Hue rotation, degrees (-180 to 180). */
  hue: number;
  /** -1 (grey) to 1 (much more saturated). */
  saturation: number;
  /** -1 (black) to 1 (white). */
  lightness: number;
}

export type HueRange = 'master' | 'reds' | 'yellows' | 'greens' | 'cyans' | 'blues' | 'magentas';
export const hueRanges: HueRange[] = ['master', 'reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'];

export interface ColorGrade {
  /** Exposure in stops (-2 to 2). */
  exposure: number;
  /** -1 to 1, around mid-grey. */
  contrast: number;
  /** White balance, -1 (cool) to 1 (warm). */
  temperature: number;
  /** -1 (green) to 1 (magenta). */
  tint: number;
  /** Saturation boost that spares already-saturated colours, -1 to 1. */
  vibrance: number;
  levels: {
    /** Input black and white points and midtone gamma (1 = linear), like Photoshop's Levels. */
    inBlack: number;
    inWhite: number;
    gamma: number;
    /** Output range. */
    outBlack: number;
    outWhite: number;
  };
  /** Tone curves through their points (monotone cubic spline): `rgb` for all channels, then per channel. */
  curves: { rgb: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] };
  balance: { shadows: ToneBalance; midtones: ToneBalance; highlights: ToneBalance; preserveLuminosity: boolean };
  /** Hue / saturation / lightness for all colours (`master`) and per colour range. */
  hsl: Record<HueRange, HueAdjust>;
}

const tone = (): ToneBalance => ({ cyanRed: 0, magentaGreen: 0, yellowBlue: 0 });
const hue = (): HueAdjust => ({ hue: 0, saturation: 0, lightness: 0 });
const line = (): CurvePoint[] => [[0, 0], [1, 1]];

/** The identity grade (changes nothing). Returns a fresh copy. */
export function defaultGrade(): ColorGrade {
  return {
    exposure: 0,
    contrast: 0,
    temperature: 0,
    tint: 0,
    vibrance: 0,
    levels: { inBlack: 0, inWhite: 1, gamma: 1, outBlack: 0, outWhite: 1 },
    curves: { rgb: line(), r: line(), g: line(), b: line() },
    balance: { shadows: tone(), midtones: tone(), highlights: tone(), preserveLuminosity: true },
    hsl: Object.fromEntries(hueRanges.map((r) => [r, hue()])) as Record<HueRange, HueAdjust>,
  };
}

type GradePatch = Partial<Omit<ColorGrade, 'levels' | 'curves' | 'balance' | 'hsl'>> & {
  levels?: Partial<ColorGrade['levels']>;
  curves?: Partial<ColorGrade['curves']>;
  balance?: Partial<Omit<ColorGrade['balance'], 'shadows' | 'midtones' | 'highlights'>> & {
    shadows?: Partial<ToneBalance>;
    midtones?: Partial<ToneBalance>;
    highlights?: Partial<ToneBalance>;
  };
  hsl?: Partial<Record<HueRange, Partial<HueAdjust>>>;
};
export type ColorGradePatch = GradePatch;

/** Merge a partial grade over a full one (nested parts merge too). */
export function mergeGrade(base: ColorGrade, p: ColorGradePatch): ColorGrade {
  const g = structuredClone(base);
  const { levels, curves, balance, hsl, ...basic } = p;
  Object.assign(g, basic);
  if (levels) Object.assign(g.levels, levels);
  if (curves) for (const k of ['rgb', 'r', 'g', 'b'] as const) if (curves[k]) g.curves[k] = curves[k]!.map((q) => [q[0], q[1]]);
  if (balance) {
    const { shadows, midtones, highlights, ...rest } = balance;
    Object.assign(g.balance, rest);
    if (shadows) Object.assign(g.balance.shadows, shadows);
    if (midtones) Object.assign(g.balance.midtones, midtones);
    if (highlights) Object.assign(g.balance.highlights, highlights);
  }
  if (hsl) for (const r of hueRanges) if (hsl[r]) Object.assign(g.hsl[r], hsl[r]);
  return g;
}

/** Ready-made grades; merge over `defaultGrade()`. */
export const gradePresets: Record<string, ColorGradePatch> = {
  none: {},
  'warm film': {
    temperature: 0.35,
    contrast: 0.1,
    levels: { outBlack: 0.05 },
    curves: { rgb: [[0, 0], [0.25, 0.21], [0.75, 0.8], [1, 1]], b: [[0, 0.08], [1, 0.92]] },
    balance: { shadows: { cyanRed: -0.15, yellowBlue: 0.2 }, highlights: { cyanRed: 0.2, yellowBlue: -0.25 } },
  },
  faded: {
    contrast: -0.15,
    curves: { rgb: [[0, 0.12], [0.5, 0.52], [1, 0.92]] },
    hsl: { master: { saturation: -0.35 } },
  },
  'cool night': {
    exposure: -0.4,
    temperature: -0.45,
    curves: { rgb: [[0, 0], [0.3, 0.22], [1, 0.95]], b: [[0, 0.1], [1, 1]] },
    hsl: { master: { saturation: -0.2 } },
  },
  noir: {
    contrast: 0.35,
    curves: { rgb: [[0, 0], [0.25, 0.17], [0.75, 0.85], [1, 1]] },
    hsl: { master: { saturation: -1 } },
  },
  vivid: {
    vibrance: 0.6,
    contrast: 0.15,
    curves: { rgb: [[0, 0], [0.25, 0.22], [0.75, 0.79], [1, 1]] },
  },
};

export function isIdentityGrade(g: ColorGrade) {
  return JSON.stringify(g) === JSON.stringify(defaultGrade());
}

// ---------- Baking ----------

/** Monotone cubic (Fritsch–Carlson) through sorted points, sampled at n steps over 0-1. */
export function sampleCurve(points: CurvePoint[], n = 1024): Float32Array {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  const out = new Float32Array(n);
  if (p.length === 0) { for (let i = 0; i < n; i++) out[i] = i / (n - 1); return out; }
  if (p.length === 1) { out.fill(p[0][1]); return out; }
  const k = p.length;
  const d: number[] = [], m: number[] = new Array(k).fill(0);
  for (let i = 0; i < k - 1; i++) d.push((p[i + 1][1] - p[i][1]) / Math.max(p[i + 1][0] - p[i][0], 1e-6));
  m[0] = d[0];
  m[k - 1] = d[k - 2];
  for (let i = 1; i < k - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < k - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  let seg = 0;
  for (let j = 0; j < n; j++) {
    const x = j / (n - 1);
    if (x <= p[0][0]) { out[j] = p[0][1]; continue; }
    if (x >= p[k - 1][0]) { out[j] = p[k - 1][1]; continue; }
    while (seg < k - 2 && x > p[seg + 1][0]) seg++;
    const h = Math.max(p[seg + 1][0] - p[seg][0], 1e-6), t = (x - p[seg][0]) / h;
    const t2 = t * t, t3 = t2 * t;
    out[j] = (2 * t3 - 3 * t2 + 1) * p[seg][1] + (t3 - 2 * t2 + t) * h * m[seg]
           + (-2 * t3 + 3 * t2) * p[seg + 1][1] + (t3 - t2) * h * m[seg + 1];
    out[j] = Math.min(1, Math.max(0, out[j]));
  }
  return out;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s <= 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => {
    t = ((t % 1) + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  const hh = h / 360;
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)];
}

// Colour balance weights per tonal range (as in GIMP's colour balance).
const toneW = (v: number) => {
  const a = 0.25, b = 0.333;
  return [
    clamp01((v - b) / -a + 0.5),
    clamp01((v - b) / a + 0.5) * clamp01((v + b - 1) / -a + 0.5),
    clamp01((v + b - 1) / a + 0.5),
  ];
};

const RANGE_CENTRES: [HueRange, number][] = [['reds', 0], ['yellows', 60], ['greens', 120], ['cyans', 180], ['blues', 240], ['magentas', 300]];

/** Apply the grade to one colour (0-1 rgb, in place). */
function gradeColor(g: ColorGrade, c: [number, number, number], curves: Float32Array[]) {
  let [r, gr, b] = c;
  // Basic.
  const e = Math.pow(2, g.exposure);
  r *= e; gr *= e; b *= e;
  r *= 1 + 0.2 * g.temperature + 0.05 * g.tint;
  gr *= 1 + 0.03 * g.temperature - 0.15 * g.tint;
  b *= 1 - 0.2 * g.temperature + 0.05 * g.tint;
  const k = 1 + g.contrast;
  r = (r - 0.5) * k + 0.5; gr = (gr - 0.5) * k + 0.5; b = (b - 0.5) * k + 0.5;
  // Levels.
  const L = g.levels;
  const lev = (v: number) => {
    v = clamp01((v - L.inBlack) / Math.max(L.inWhite - L.inBlack, 1e-3));
    v = Math.pow(v, 1 / Math.max(L.gamma, 0.01));
    return L.outBlack + v * (L.outWhite - L.outBlack);
  };
  r = lev(r); gr = lev(gr); b = lev(b);
  // Curves: master, then per channel.
  const N = curves[0].length - 1;
  const cv = (t: Float32Array, v: number) => {
    const x = clamp01(v) * N, i = Math.min(N - 1, Math.floor(x)), f = x - i;
    return t[i] + (t[i + 1] - t[i]) * f;
  };
  r = cv(curves[1], cv(curves[0], r));
  gr = cv(curves[2], cv(curves[0], gr));
  b = cv(curves[3], cv(curves[0], b));
  // Colour balance.
  const B = g.balance;
  const before = luma(r, gr, b);
  const shift = (v: number, k: keyof ToneBalance) => {
    const w = toneW(v);
    return v + 0.3 * (w[0] * B.shadows[k] + w[1] * B.midtones[k] + w[2] * B.highlights[k]);
  };
  r = clamp01(shift(r, 'cyanRed'));
  gr = clamp01(shift(gr, 'magentaGreen'));
  b = clamp01(shift(b, 'yellowBlue'));
  if (B.preserveLuminosity) {
    const d = before - luma(r, gr, b);
    r = clamp01(r + d); gr = clamp01(gr + d); b = clamp01(b + d);
  }
  // Hue / saturation / lightness, master plus colour ranges.
  let [h, s, l] = rgbToHsl(r, gr, b);
  const M = g.hsl.master;
  let dh = M.hue, ds = M.saturation, dl = M.lightness;
  const chroma = Math.min(1, s * 8); // greys have no hue
  for (const [name, centre] of RANGE_CENTRES) {
    const a = g.hsl[name];
    if (!a.hue && !a.saturation && !a.lightness) continue;
    let dist = Math.abs(h - centre) % 360;
    if (dist > 180) dist = 360 - dist;
    // Full effect within 15° of the range's centre, fading out by 45°.
    const w = chroma * (dist <= 15 ? 1 : dist >= 45 ? 0 : 0.5 + 0.5 * Math.cos(((dist - 15) / 30) * Math.PI));
    dh += w * a.hue; ds += w * a.saturation; dl += w * a.lightness;
  }
  h = (h + dh + 360) % 360;
  s = ds < 0 ? s * (1 + Math.max(ds, -1)) : clamp01(s + (1 - s) * s * ds * 1.5 + s * ds * 0.5);
  if (g.vibrance) s = clamp01(s * (1 + g.vibrance * (1 - s)));
  l = dl < 0 ? l * (1 + Math.max(dl, -1)) : l + (1 - l) * Math.min(dl, 1);
  [r, gr, b] = hslToRgb(h, clamp01(s), clamp01(l));
  c[0] = clamp01(r); c[1] = clamp01(gr); c[2] = clamp01(b);
}

/** Bake the grade into an RGBA8 3D lookup table of `size`³ entries (red fastest). */
export function bakeGradeLUT(g: ColorGrade, size = 33): Uint8Array {
  const curves = [g.curves.rgb, g.curves.r, g.curves.g, g.curves.b].map((p) => sampleCurve(p, 1024));
  const out = new Uint8Array(size * size * size * 4);
  const c: [number, number, number] = [0, 0, 0];
  let o = 0;
  for (let bi = 0; bi < size; bi++) for (let gi = 0; gi < size; gi++) for (let ri = 0; ri < size; ri++) {
    c[0] = ri / (size - 1); c[1] = gi / (size - 1); c[2] = bi / (size - 1);
    gradeColor(g, c, curves);
    out[o++] = Math.round(c[0] * 255);
    out[o++] = Math.round(c[1] * 255);
    out[o++] = Math.round(c[2] * 255);
    out[o++] = 255;
  }
  return out;
}
