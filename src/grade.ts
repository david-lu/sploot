/**
 * Effects for the finished picture, applied top first. Consecutive colour
 * adjustments share one 3D lookup table. Filters that sample neighbouring
 * pixels separate the tables (see effect-passes.ts).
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

/**
 * Which hues a Hue / saturation effect changes: the full effect within
 * `width` degrees either side of `center`, fading out over the next `fade`
 * degrees. Greys have no hue, so they're in no range.
 */
export interface HueSpan {
  /** The middle of the range, degrees (0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta). */
  center: number;
  /** Half the range's width at full strength, degrees (0-180). */
  width: number;
  /** How far past that it fades out, degrees (0-180). */
  fade: number;
}

/** The named colour ranges, as Photoshop's: `master` is all colours. */
export type HueRange = 'master' | 'reds' | 'yellows' | 'greens' | 'cyans' | 'blues' | 'magentas';
export const hueRanges: HueRange[] = ['master', 'reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'];
/** Each named range as a span (null for `master`, all colours): ±15° at full strength, gone by ±45°. */
export function hueSpan(range: HueRange): HueSpan | null {
  const centres: Record<HueRange, number | null> = { master: null, reds: 0, yellows: 60, greens: 120, cyans: 180, blues: 240, magentas: 300 };
  const c = centres[range];
  return c === null ? null : { center: c, width: 15, fade: 30 };
}
/** The named range a span is exactly (`master` for null), or null for a custom one. */
export function namedHueRange(span: HueSpan | null): HueRange | null {
  for (const r of hueRanges) {
    const n = hueSpan(r);
    if (n === span || (n && span && n.center === ((span.center % 360) + 360) % 360 && n.width === span.width && n.fade === span.fade)) return r;
  }
  return null;
}

interface EffectBase {
  /** Off leaves it in the stack but skips it. Default on. */
  enabled?: boolean;
}

/** Exposure in stops (-2 to 2), then a gamma correction (1 = none). */
export interface ExposureEffect extends EffectBase { type: 'exposure'; exposure: number; gamma: number }
/** Brightness and contrast, each -1 to 1 (contrast around mid-grey). */
export interface BrightnessContrastEffect extends EffectBase { type: 'brightnessContrast'; brightness: number; contrast: number }
/** White balance: temperature -1 (cool) to 1 (warm), tint -1 (green) to 1 (magenta). */
export interface WhiteBalanceEffect extends EffectBase { type: 'whiteBalance'; temperature: number; tint: number }
/** Vibrance (boosts muted colours more than saturated ones) and saturation, each -1 to 1. */
export interface VibranceEffect extends EffectBase { type: 'vibrance'; vibrance: number; saturation: number }
/** Input black and white points and midtone gamma, then the output range, like Photoshop's Levels. */
export interface LevelsEffect extends EffectBase {
  type: 'levels';
  inBlack: number;
  inWhite: number;
  gamma: number;
  outBlack: number;
  outWhite: number;
}
/** Tone curves through their points (monotone cubic spline): `rgb` for all channels, then per channel. */
export interface CurvesEffect extends EffectBase { type: 'curves'; rgb: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] }
/** Colour balance in shadows, midtones and highlights. */
export interface ColorBalanceEffect extends EffectBase {
  type: 'colorBalance';
  shadows: ToneBalance;
  midtones: ToneBalance;
  highlights: ToneBalance;
  preserveLuminosity: boolean;
}
/** Independent RGB controls for one grading wheel. */
export interface GradeChannels { r: number; g: number; b: number }
/** Primary colour correction. Exposure and white balance operate on linear light. */
export interface ColorGradeEffect extends EffectBase {
  type: 'colorGrade';
  /** Stops, -4 to 4. */
  exposure: number;
  /** Each -1 to 1. Positive values warm the picture or shift it toward magenta. */
  temperature: number;
  tint: number;
  /** Each -1 to 1. At -1 contrast gives mid-grey and saturation gives monochrome. */
  contrast: number;
  saturation: number;
  /** Gradient map at black, 25%, 50%, 75% and white (CSS hex). */
  palette?: [string, string, string, string, string];
  /** Strength of the gradient map, 0 to 1. Omitted on older grades. */
  paletteMix?: number;
  /** Shadow offsets, -0.5 to 0.5. Neutral 0. */
  lift: GradeChannels;
  /** Midtone gamma, 0.2 to 5. Neutral 1. */
  gamma: GradeChannels;
  /** Highlight multipliers, 0 to 4. Neutral 1. */
  gain: GradeChannels;
  /** Blend with the incoming picture, 0 to 1. */
  amount: number;
}
/**
 * Hue, saturation and lightness for one colour range: all colours (`range`
 * null) or the hues in `range`. For another range, add another effect.
 */
export interface HueSaturationEffect extends EffectBase, HueAdjust { type: 'hueSaturation'; range: HueSpan | null }
/** Maps black to one colour and white to another by lightness (CSS hex), mixed in by `amount` (0-1). */
export interface TintEffect extends EffectBase { type: 'tint'; black: string; white: string; amount: number }
/** Limit each channel to `levels` values (2-32), for a flat, poster-like palette. */
export interface PosterizeEffect extends EffectBase { type: 'posterize'; levels: number }
/** Smooth similar colours in the painting while preserving contrasting edges. */
export interface SurfaceBlurEffect extends EffectBase {
  type: 'surfaceBlur';
  /** Distance to sample on each side, in CSS pixels (0–24). */
  radius: number;
  /** Maximum RGB difference, measured as the root mean square across channels (0–255). */
  threshold: number;
  /** Blend with the incoming picture (0–1). */
  strength: number;
}

export type ColorEffect =
  | ExposureEffect | BrightnessContrastEffect | WhiteBalanceEffect | VibranceEffect
  | LevelsEffect | CurvesEffect | ColorBalanceEffect | ColorGradeEffect | HueSaturationEffect | TintEffect | PosterizeEffect
  | SurfaceBlurEffect;
export type ColorEffectType = ColorEffect['type'];

/** Every effect type with its display name, in menu order. */
export const effectTypes: { type: ColorEffectType; name: string }[] = [
  { type: 'colorGrade', name: 'Color grading' },
  { type: 'exposure', name: 'Exposure' },
  { type: 'brightnessContrast', name: 'Brightness & contrast' },
  { type: 'whiteBalance', name: 'White balance' },
  { type: 'vibrance', name: 'Vibrance' },
  { type: 'levels', name: 'Levels' },
  { type: 'curves', name: 'Curves' },
  { type: 'colorBalance', name: 'Colour balance' },
  { type: 'hueSaturation', name: 'Hue / saturation' },
  { type: 'tint', name: 'Tint' },
  { type: 'posterize', name: 'Posterize' },
  { type: 'surfaceBlur', name: 'Surface blur' },
];

const tone = (): ToneBalance => ({ cyanRed: 0, magentaGreen: 0, yellowBlue: 0 });
const line = (): CurvePoint[] => [[0, 0], [1, 1]];

/** A fresh effect with the same starting values as the editor. */
export function defaultEffect<T extends ColorEffectType>(type: T): Extract<ColorEffect, { type: T }> {
  const all: { [K in ColorEffectType]: Extract<ColorEffect, { type: K }> } = {
    exposure: { type: 'exposure', exposure: 0, gamma: 1 },
    brightnessContrast: { type: 'brightnessContrast', brightness: 0, contrast: 0 },
    whiteBalance: { type: 'whiteBalance', temperature: 0, tint: 0 },
    vibrance: { type: 'vibrance', vibrance: 0, saturation: 0 },
    levels: { type: 'levels', inBlack: 0, inWhite: 1, gamma: 1, outBlack: 0, outWhite: 1 },
    curves: { type: 'curves', rgb: line(), r: line(), g: line(), b: line() },
    colorGrade: {
      type: 'colorGrade', exposure: 0, temperature: 0, tint: 0, contrast: 0, saturation: 0,
      palette: ['#000000', '#404040', '#808080', '#bfbfbf', '#ffffff'], paletteMix: 0,
      lift: { r: 0, g: 0, b: 0 }, gamma: { r: 1, g: 1, b: 1 }, gain: { r: 1, g: 1, b: 1 }, amount: 1,
    },
    colorBalance: { type: 'colorBalance', shadows: tone(), midtones: tone(), highlights: tone(), preserveLuminosity: true },
    hueSaturation: { type: 'hueSaturation', range: null, hue: 0, saturation: 0, lightness: 0 },
    tint: { type: 'tint', black: '#1d2433', white: '#f4e6c8', amount: 1 },
    posterize: { type: 'posterize', levels: 6 },
    surfaceBlur: { type: 'surfaceBlur', radius: 4, threshold: 40, strength: 1 },
  };
  return all[type];
}

/** An effect of this type with some settings (nested ones merge over the defaults). */
export function effect<T extends ColorEffectType>(type: T, settings: Record<string, unknown> = {}): Extract<ColorEffect, { type: T }> {
  const e = defaultEffect(type) as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(settings)) {
    const cur = e[k];
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && v && typeof v === 'object' && !Array.isArray(v)) {
      const merged: Record<string, unknown> = { ...(cur as object) };
      for (const [k2, v2] of Object.entries(v)) {
        const c2 = merged[k2];
        merged[k2] = c2 && typeof c2 === 'object' && !Array.isArray(c2) ? { ...(c2 as object), ...(v2 as object) } : v2;
      }
      e[k] = merged;
    } else e[k] = v;
  }
  return e as unknown as Extract<ColorEffect, { type: T }>;
}

/** Starting points for a single Color grading card. Each call returns an editable copy. */
export const colorGradePresets: Record<string, () => ColorGradeEffect> = {
  'Neutral': () => defaultEffect('colorGrade'),
  'Pastel gouache': () => effect('colorGrade', {
    palette: ['#44346e', '#8976a3', '#eda69c', '#ffdac7', '#fffdf6'], paletteMix: 0.42,
    saturation: 0.24, gamma: { r: 1.06, g: 1.08, b: 1.12 },
  }),
  'Garden light': () => effect('colorGrade', {
    palette: ['#091a38', '#146464', '#82af74', '#f9db78', '#fffef3'], paletteMix: 0.32,
    saturation: 0.36, gamma: { r: 0.99, g: 1.04, b: 1.02 },
  }),
  'Golden hour': () => effect('colorGrade', {
    palette: ['#200f36', '#743237', '#e7833b', '#ffcf76', '#fff7ee'], paletteMix: 0.38,
    saturation: 0.24, gamma: { r: 1.05, g: 1.02, b: 0.98 },
  }),
  'Teal & orange': () => effect('colorGrade', {
    palette: ['#041a26', '#075267', '#987158', '#ffaf65', '#fff6e6'], paletteMix: 0.4,
    saturation: 0.32, lift: { r: -0.03, g: 0.01, b: 0.02 }, gamma: { r: 0.96, g: 0.93, b: 0.95 },
  }),
  'Cool dusk': () => effect('colorGrade', {
    palette: ['#080627', '#1f2568', '#5357ac', '#d887b0', '#ffdfaf'], paletteMix: 0.64,
    saturation: 0.24, gamma: { r: 0.87, g: 0.92, b: 1.01 },
  }),
  'Salt air': () => effect('colorGrade', {
    palette: ['#00224d', '#235b81', '#53b9ba', '#bae4d4', '#fff7de'], paletteMix: 0.43,
    saturation: 0.25, gamma: { r: 1.08, g: 1.03, b: 0.98 },
  }),
  'Faded print': () => effect('colorGrade', {
    palette: ['#362550', '#61474f', '#ac8c63', '#d8ce92', '#eedabb'], paletteMix: 0.38,
    lift: { r: 0.04, g: 0.05, b: 0.06 }, gamma: { r: 0.99, g: 0.97, b: 0.91 },
  }),
  'Vivid': () => effect('colorGrade', {
    palette: ['#080825', '#092342', '#785d73', '#f3cb97', '#fffdf7'], paletteMix: 0.22,
    saturation: 0.64, gamma: { r: 0.92, g: 0.93, b: 0.95 }, gain: { r: 0.97, g: 0.98, b: 0.97 },
  }),
  'Firelight': () => effect('colorGrade', {
    palette: ['#0d091e', '#3c0c35', '#b62727', '#fe7829', '#ffe79b'], paletteMix: 0.72,
    saturation: 0.1, gamma: { r: 0.86, g: 0.88, b: 0.93 }, gain: { r: 0.97 },
  }),
  'Moonlight': () => effect('colorGrade', {
    palette: ['#060622', '#081634', '#10406c', '#368998', '#f4f0b8'], paletteMix: 0.82,
    saturation: 0.08, gamma: { r: 0.8, g: 0.84, b: 0.94 },
  }),
  'Bleach bypass': () => effect('colorGrade', {
    palette: ['#080c10', '#0f1720', '#626565', '#dfdccd', '#f7f8f8'], paletteMix: 0.68,
    saturation: 0.15, gamma: { r: 0.88, g: 0.9, b: 0.94 },
  }),
  'Sepia': () => effect('colorGrade', {
    palette: ['#1d1419', '#4f3126', '#a46b44', '#dec195', '#fff7e2'], paletteMix: 1,
  }),
  'Cyanotype': () => effect('colorGrade', {
    palette: ['#081136', '#0b2a61', '#196099', '#86c1d3', '#fcf9e9'], paletteMix: 1,
  }),
  'Black & white': () => effect('colorGrade', {
    palette: ['#050505', '#212121', '#737373', '#d2d2d2', '#fafafa'], paletteMix: 0.84, saturation: -1,
  }),
};

/** The two Hue / saturation cards from Utrecht's opening Impressionist look. */
function vivid() {
  return [
    effect('hueSaturation', { saturation: 0.3, lightness: 0.12 }),
    effect('hueSaturation', { range: hueSpan('blues'), saturation: -0.12, lightness: 0.23 }),
  ];
}

/** Ready-made effect stacks. Each call gives fresh copies. */
export const effectPresets: Record<string, () => ColorEffect[]> = {
  vivid,
  none: () => [],
  'warm film': () => [
    effect('vibrance', { vibrance: 0.38 }),
    effect('hueSaturation', { range: hueSpan('greens'), hue: -24 }),
    colorGradePresets['Golden hour'](),
  ],
  'spring wash': () => [
    ...vivid(),
    effect('hueSaturation', { range: hueSpan('yellows'), hue: 6, saturation: -0.16, lightness: 0.03 }),
    colorGradePresets['Garden light'](),
  ],
  'rose mist': () => [
    effect('hueSaturation', { range: hueSpan('greens'), hue: 32, saturation: -0.18 }),
    effect('vibrance', { vibrance: 0.5 }),
    colorGradePresets['Pastel gouache'](),
  ],
  faded: () => [
    effect('curves', { rgb: [[0, 0.02], [0.25, 0.32], [0.75, 0.83], [1, 1]] }),
    effect('hueSaturation', { range: hueSpan('reds'), hue: -7, saturation: 0.24 }),
    colorGradePresets['Faded print'](),
  ],
  'cool night': () => [
    effect('hueSaturation', { range: hueSpan('yellows'), lightness: 0.22 }),
    effect('curves', { rgb: [[0, 0], [0.4, 0.35], [0.8, 0.76], [1, 1]] }),
    colorGradePresets.Moonlight(),
  ],
  noir: () => [
    effect('hueSaturation', { range: hueSpan('blues'), lightness: -0.38 }),
    effect('hueSaturation', { range: hueSpan('yellows'), lightness: 0.18 }),
    colorGradePresets['Black & white'](),
  ],
  sepia: () => [
    effect('curves', { rgb: [[0, 0.05], [0.32, 0.37], [0.7, 0.79], [1, 1]] }),
    colorGradePresets.Sepia(),
  ],
};

/**
 * Effects as saved before Hue / saturation had one range: one of those
 * (`ranges`, a setting for all colours and each named range) becomes one
 * effect per range it changed, the named ranges first, so each still
 * picks its hues before any are turned. Anything else is kept as it is.
 */
export function upgradeEffects(effects: ColorEffect[]): ColorEffect[] {
  return effects.flatMap((e): ColorEffect[] => {
    const old = (e as { ranges?: Partial<Record<HueRange, Partial<HueAdjust>>> }).ranges;
    if (e.type !== 'hueSaturation' || !old || typeof old !== 'object') return [e];
    const out: HueSaturationEffect[] = [];
    for (const r of [...hueRanges.slice(1), 'master' as const]) {
      const a = old[r];
      const v = { hue: +(a?.hue ?? 0) || 0, saturation: +(a?.saturation ?? 0) || 0, lightness: +(a?.lightness ?? 0) || 0 };
      if (!v.hue && !v.saturation && !v.lightness) continue;
      out.push({ type: 'hueSaturation', ...(e.enabled === false ? { enabled: false } : {}), range: hueSpan(r), ...v });
    }
    return out.length ? out : [{ ...defaultEffect('hueSaturation'), ...(e.enabled === false ? { enabled: false } : {}) }];
  });
}

/** Whether the stack changes nothing (empty, all off, or all neutral). */
export function isIdentity(effects: ColorEffect[]) {
  return upgradeEffects(effects).every((e) =>
    e.enabled === false ||
    (e.type === 'surfaceBlur' ? !(e.radius > 0 && e.threshold > 0 && e.strength > 0) :
    e.type === 'hueSaturation' ? !e.hue && !e.saturation && !e.lightness :
    e.type === 'colorGrade' ? e.amount <= 0 || (!e.paletteMix && !e.exposure && !e.contrast && !e.saturation && !e.temperature && !e.tint &&
      (['r', 'g', 'b'] as const).every(k => e.lift[k] === 0 && e.gamma[k] === 1 && e.gain[k] === 1)) :
    e.type === 'tint' ? e.amount <= 0 :
      e.type !== 'posterize' && JSON.stringify({ ...e, enabled: undefined }) === JSON.stringify(defaultEffect(e.type))));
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

type RGB = [number, number, number];
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

function rgbToHsl(r: number, g: number, b: number): RGB {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h: number, s: number, l: number): RGB {
  if (s <= 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => {
    t = ((t % 1) + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  const hh = h / 360;
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)];
}
function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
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

/** How much of a Hue / saturation effect a hue gets: 1 inside the span, easing to 0 across its fade (1 everywhere for null). */
export function hueSpanWeight(span: HueSpan | null, h: number): number {
  if (!span) return 1;
  let dist = Math.abs(h - span.center) % 360;
  if (dist > 180) dist = 360 - dist;
  const w = Math.max(span.width, 0), f = Math.max(span.fade, 0);
  if (dist <= w) return 1;
  if (dist >= w + f) return 0;
  return 0.5 + 0.5 * Math.cos(((dist - w) / f) * Math.PI);
}

/** Saturation change, -1 (grey) to 1, as Photoshop's Hue/Saturation. */
const saturate = (s: number, ds: number) => (ds < 0 ? s * (1 + Math.max(ds, -1)) : clamp01(s + (1 - s) * s * ds * 1.5 + s * ds * 0.5));

// Match the editor's primary grade. Convert sRGB only when exposure or
// white balance changes, and prepare the channel factors once per LUT.
function colorGrade(e: ColorGradeEffect): (c: RGB) => RGB {
  const light = 2 ** e.exposure, warm = 0.25 * e.temperature, tint = 0.08 * e.tint;
  const red = light * (1 + warm + tint), green = light * (1 - 0.2 * e.tint), blue = light * (1 - warm + tint);
  const balance = (v: number, scale: number) => {
    if (scale !== 1) {
      const linear = scale * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      v = clamp01(linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);
    }
    return clamp01(v + (v - 0.5) * e.contrast);
  };
  // Map display luminance smoothly through five colours before saturation
  // and the wheels. Build the splines once, outside the 3D LUT loop.
  const mix = clamp01(e.paletteMix ?? 0);
  const stops = mix && e.palette?.length === 5 ? e.palette.map(hexToRgb) : null;
  const ramp = stops && [0, 1, 2].map(i => sampleCurve(stops.map((rgb, j) => [j / 4, rgb[i]]), 1025));
  const amount = clamp01(e.amount);
  const channel = (key: keyof GradeChannels) => {
    const lift = e.lift[key], power = 1 / Math.max(0.2, e.gamma[key]), gain = e.gain[key];
    return (original: number, v: number, grey: number) => {
      v = clamp01(v + (v - grey) * e.saturation);
      v = clamp01(gain * (v + lift * (1 - v))) ** power;
      return original + (v - original) * amount;
    };
  };
  const r = channel('r'), g = channel('g'), b = channel('b');
  return ([x, y, z]) => {
    let R = balance(x, red), G = balance(y, green), B = balance(z, blue);
    let grey = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    if (ramp) {
      const i = Math.round(grey * 1024);
      R += mix * (ramp[0][i] - R);
      G += mix * (ramp[1][i] - G);
      B += mix * (ramp[2][i] - B);
      grey = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    }
    return [r(x, R, grey), g(y, G, grey), b(z, B, grey)];
  };
}

/** One effect as a colour map (0-1 rgb). Anything it needs ahead of time (curves) is prepared once. */
function compile(e: Exclude<ColorEffect, SurfaceBlurEffect>): (c: RGB) => RGB {
  switch (e.type) {
    case 'colorGrade': return colorGrade(e);
    case 'exposure': {
      const k = Math.pow(2, e.exposure), inv = 1 / Math.max(e.gamma, 0.01);
      return ([r, g, b]) => [Math.pow(clamp01(r * k), inv), Math.pow(clamp01(g * k), inv), Math.pow(clamp01(b * k), inv)];
    }
    case 'brightnessContrast': {
      const k = 1 + e.contrast, add = 0.3 * e.brightness;
      const f = (v: number) => (v + add - 0.5) * k + 0.5;
      return ([r, g, b]) => [f(r), f(g), f(b)];
    }
    case 'whiteBalance': {
      const kr = 1 + 0.2 * e.temperature + 0.05 * e.tint;
      const kg = 1 + 0.03 * e.temperature - 0.15 * e.tint;
      const kb = 1 - 0.2 * e.temperature + 0.05 * e.tint;
      return ([r, g, b]) => [r * kr, g * kg, b * kb];
    }
    case 'vibrance':
      return ([r, g, b]) => {
        let [h, s, l] = rgbToHsl(r, g, b);
        s = clamp01(s * (1 + e.vibrance * (1 - s)));
        s = saturate(s, e.saturation);
        return hslToRgb(h, s, l);
      };
    case 'levels': {
      const f = (v: number) => {
        v = clamp01((v - e.inBlack) / Math.max(e.inWhite - e.inBlack, 1e-3));
        v = Math.pow(v, 1 / Math.max(e.gamma, 0.01));
        return e.outBlack + v * (e.outWhite - e.outBlack);
      };
      return ([r, g, b]) => [f(r), f(g), f(b)];
    }
    case 'curves': {
      const [all, cr, cg, cb] = [e.rgb, e.r, e.g, e.b].map((p) => sampleCurve(p, 1024));
      const N = all.length - 1;
      const cv = (t: Float32Array, v: number) => {
        const x = clamp01(v) * N, i = Math.min(N - 1, Math.floor(x)), f = x - i;
        return t[i] + (t[i + 1] - t[i]) * f;
      };
      return ([r, g, b]) => [cv(cr, cv(all, r)), cv(cg, cv(all, g)), cv(cb, cv(all, b))];
    }
    case 'colorBalance':
      return ([r, g, b]) => {
        const before = luma(r, g, b);
        const shift = (v: number, k: keyof ToneBalance) => {
          const w = toneW(v);
          return clamp01(v + 0.3 * (w[0] * e.shadows[k] + w[1] * e.midtones[k] + w[2] * e.highlights[k]));
        };
        r = shift(r, 'cyanRed'); g = shift(g, 'magentaGreen'); b = shift(b, 'yellowBlue');
        if (e.preserveLuminosity) {
          const d = before - luma(r, g, b);
          r += d; g += d; b += d;
        }
        return [r, g, b];
      };
    case 'hueSaturation':
      return ([r, g, b]) => {
        let [h, s, l] = rgbToHsl(r, g, b);
        // All colours, or the span's hues (greys have no hue, so they're left out).
        const w = e.range ? Math.min(1, s * 8) * hueSpanWeight(e.range, h) : 1;
        if (w <= 0) return [r, g, b];
        const dh = w * e.hue, ds = w * e.saturation, dl = w * e.lightness;
        h = (h + dh + 360) % 360;
        s = saturate(s, ds);
        l = dl < 0 ? l * (1 + Math.max(dl, -1)) : l + (1 - l) * Math.min(dl, 1);
        return hslToRgb(h, clamp01(s), clamp01(l));
      };
    case 'tint': {
      const k = hexToRgb(e.black), w = hexToRgb(e.white), a = clamp01(e.amount);
      return ([r, g, b]) => {
        const l = luma(r, g, b);
        return [r + (k[0] + (w[0] - k[0]) * l - r) * a, g + (k[1] + (w[1] - k[1]) * l - g) * a, b + (k[2] + (w[2] - k[2]) * l - b) * a];
      };
    }
    case 'posterize': {
      const n = Math.min(Math.max(Math.round(e.levels), 2), 32) - 1;
      return ([r, g, b]) => [Math.round(r * n) / n, Math.round(g * n) / n, Math.round(b * n) / n];
    }
  }
}

/** Bake colour adjustments into an RGBA8 3D LUT (red fastest). Spatial filters require the renderer and are skipped. */
export function bakeEffectsLUT(effects: ColorEffect[], size = 33): Uint8Array {
  const steps = upgradeEffects(effects).filter((e) => e.type !== 'surfaceBlur').filter((e) => e.enabled !== false).map(compile);
  const out = new Uint8Array(size * size * size * 4);
  let o = 0;
  for (let bi = 0; bi < size; bi++) for (let gi = 0; gi < size; gi++) for (let ri = 0; ri < size; ri++) {
    let c: RGB = [ri / (size - 1), gi / (size - 1), bi / (size - 1)];
    for (const f of steps) {
      c = f(c);
      c = [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])];
    }
    out[o++] = Math.round(c[0] * 255);
    out[o++] = Math.round(c[1] * 255);
    out[o++] = Math.round(c[2] * 255);
    out[o++] = 255;
  }
  return out;
}
