/**
 * Volumetric: splats' opacity and tint by their distance from the camera,
 * set by keypoints along it, like the stops of a gradient. Fade out what's
 * right in front of the lens, or tint the far distance toward a haze.
 *
 * The gradient runs from the camera out to `range`, a multiple of the
 * camera's distance to what it orbits (1 is the orbit's centre), measured
 * along the view direction, so it keeps its place in the picture as you zoom.
 */

/** A keypoint: what splats at its place along the gradient get. */
export interface VolumetricKey {
  /** Where it sits along the gradient: 0 at the camera, 1 at `Volumetric.range`. */
  position: number;
  /** Opacity here, multiplying each splat's own; null: off, the splat's own (as 1). */
  opacity: number | null;
  /** The colour splats here are tinted toward (CSS hex) and how far (0-1); null: off, the splat's own colour (as amount 0). */
  tint: { color: string; amount: number } | null;
  /**
   * How blurred the picture is here, 0-1 (1: a VOLUMETRIC_MAX_BLUR px radius);
   * null or unset: off, sharp (as 0). Each splat's stroke is drawn blurred
   * (by about this, jittered stroke to stroke), so near things blur over
   * what's behind them.
   */
  blur?: number | null;
}

/** The blur radius at a keypoint blur of 1, in CSS px. */
export const VOLUMETRIC_MAX_BLUR = 24;

/** How values change between keypoints. */
export type VolumetricBlend = 'smooth' | 'linear' | 'step';

export interface Volumetric {
  /** Off (the default), splats keep their own opacity and colour. */
  enabled: boolean;
  /**
   * How far the gradient reaches from the camera, as a multiple of its
   * distance to what it orbits (default 4.45). Changing it stretches the whole
   * gradient; past its end, splats get what the last keypoint gives.
   */
  range: number;
  /**
   * Opacity, tint and blur blend between the keypoints; before the first and
   * past the last, they stay at its value. A keypoint with one off leaves
   * splats their own there (and blends toward that).
   */
  keys: VolumetricKey[];
  blend: VolumetricBlend;
}

export const defaultVolumetric: Volumetric = {
  enabled: false,
  range: 4.45,
  blend: 'smooth',
  // Near the lens, splats fade in; far off, a warm haze, half see-through.
  keys: [
    { position: 0, opacity: 0, tint: null },
    { position: 0.1, opacity: 1, tint: null },
    { position: 1, opacity: 0.55, tint: { color: '#fff1ad', amount: 0.48 } },
  ],
};

/** A copy, keypoints and all. */
export function cloneVolumetric(v: Volumetric): Volumetric {
  return { ...v, keys: v.keys.map((k) => ({ ...k, tint: k.tint && { ...k.tint } })) };
}

/** '#rrggbb' (or '#rgb') → 0-1 channels; black if it doesn't parse. */
export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  const n = parseInt(h, 16);
  if (h.length !== 6 || Number.isNaN(n)) return [0, 0, 0];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** 0-1 channels → '#rrggbb'. */
export function rgbToHex(c: readonly number[]): string {
  return '#' + c.slice(0, 3).map((v) => Math.round(Math.min(Math.max(v, 0), 1) * 255).toString(16).padStart(2, '0')).join('');
}

function ease(t: number, blend: VolumetricBlend) {
  if (blend === 'step') return 0;
  return blend === 'smooth' ? t * t * (3 - 2 * t) : t;
}

/** One value at position p: blended between the keypoints that give one (all, unless `get` returns null). */
function channel<T>(keys: VolumetricKey[], p: number, blend: VolumetricBlend, get: (k: VolumetricKey) => T | null, lerp: (a: T, b: T, t: number) => T): T | null {
  const set = keys.filter((k) => get(k) !== null).sort((a, b) => a.position - b.position);
  if (!set.length) return null;
  if (p <= set[0].position) return get(set[0]);
  for (let i = 0; i < set.length - 1; i++) {
    const a = set[i], b = set[i + 1];
    if (p <= b.position) {
      const t = b.position > a.position ? (p - a.position) / (b.position - a.position) : 1;
      return lerp(get(a)!, get(b)!, ease(t, blend));
    }
  }
  return get(set[set.length - 1]);
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * What splats at position p along the gradient (0-1) get: opacity, tint
 * colour (0-1 rgb) and tint amount, and the blur there.
 */
export function sampleVolumetric(v: Pick<Volumetric, 'keys' | 'blend'>, p: number) {
  const opacity = channel(v.keys, p, v.blend, (k) => k.opacity ?? 1, mix) ?? 1;
  const amount = channel(v.keys, p, v.blend, (k) => k.tint?.amount ?? 0, mix) ?? 0;
  const blur = channel(v.keys, p, v.blend, (k) => k.blur ?? 0, mix) ?? 0;
  // The colour only matters where some is mixed in: blended between the keypoints with a tint.
  const color = channel(v.keys, p, v.blend, (k) => (k.tint ? hexToRgb(k.tint.color) : null),
    (a, b, t) => a.map((x, i) => mix(x, b[i], t)) as [number, number, number]) ?? [0, 0, 0];
  return { opacity, color, amount, blur };
}

/** Samples along the lookup texture. */
export const VOLUMETRIC_SAMPLES = 256;

/**
 * The lookup texture the renderer reads (VOLUMETRIC_SAMPLES × 2 RGBA8): row
 * 0 the tint colour and amount, row 1 the opacity and blur, from the camera
 * out to `range`; and whether anything is blurred. Null when it would change
 * nothing.
 */
export function bakeVolumetric(v: Volumetric): { data: Uint8Array; range: number; blur: boolean } | null {
  if (!v.enabled || !v.keys.length || !(v.range > 0)) return null;
  const n = VOLUMETRIC_SAMPLES;
  const data = new Uint8Array(n * 2 * 4);
  let changes = false, blurs = false;
  for (let i = 0; i < n; i++) {
    const s = sampleVolumetric(v, i / (n - 1));
    const o = Math.round(Math.min(Math.max(s.opacity, 0), 1) * 255);
    const a = Math.round(Math.min(Math.max(s.amount, 0), 1) * 255);
    const b = Math.round(Math.min(Math.max(s.blur, 0), 1) * 255);
    if (o < 255 || a > 0) changes = true;
    if (b > 0) blurs = true;
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(s.color[c] * 255);
    data[i * 4 + 3] = a;
    data.set([o, b, 0, 255], (n + i) * 4);
  }
  return changes || blurs ? { data, range: v.range, blur: blurs } : null;
}
