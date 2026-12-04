/**
 * Volumetric: splats' opacity and tint by their distance from the camera,
 * set by keypoints along it, like the stops of a gradient. Fade out what's
 * right in front of the lens, or tint the far distance toward a haze.
 *
 * Distances are multiples of the camera's distance to what it orbits (1 is
 * the orbit's centre), measured along the view direction, so the gradient
 * keeps its place in the picture as you zoom.
 */

/** A keypoint: what splats at this distance get. */
export interface VolumetricKey {
  /** Distance from the camera, as a multiple of its distance to what it orbits. */
  distance: number;
  /**
   * Opacity here, multiplying each splat's own (1 leaves it be), or null:
   * this keypoint leaves opacity to the keypoints around it.
   */
  opacity: number | null;
  /**
   * The colour splats here are tinted toward (CSS hex) and how far (0-1),
   * or null: this keypoint leaves the tint to the keypoints around it.
   */
  tint: { color: string; amount: number } | null;
}

/** How values change between keypoints. */
export type VolumetricBlend = 'smooth' | 'linear' | 'step';

export interface Volumetric {
  /** Off (the default), splats keep their own opacity and colour. */
  enabled: boolean;
  /**
   * Opacity and tint each blend between the keypoints that set them; before
   * the first such keypoint and past the last, they stay at its value. With
   * none setting one, that one is left alone (opacity 1, no tint).
   */
  keys: VolumetricKey[];
  blend: VolumetricBlend;
}

export const defaultVolumetric: Volumetric = {
  enabled: false,
  blend: 'smooth',
  keys: [
    { distance: 0, opacity: 0, tint: null },
    { distance: 0.3, opacity: 1, tint: { color: '#c9d4e0', amount: 0 } },
    { distance: 3, opacity: null, tint: { color: '#c9d4e0', amount: 0.6 } },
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

/** One channel at distance d: blended between the keypoints that set it. */
function channel<T>(keys: VolumetricKey[], d: number, blend: VolumetricBlend, get: (k: VolumetricKey) => T | null, lerp: (a: T, b: T, t: number) => T): T | null {
  const set = keys.filter((k) => get(k) !== null).sort((a, b) => a.distance - b.distance);
  if (!set.length) return null;
  if (d <= set[0].distance) return get(set[0]);
  for (let i = 0; i < set.length - 1; i++) {
    const a = set[i], b = set[i + 1];
    if (d <= b.distance) {
      const t = b.distance > a.distance ? (d - a.distance) / (b.distance - a.distance) : 1;
      return lerp(get(a)!, get(b)!, ease(t, blend));
    }
  }
  return get(set[set.length - 1]);
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** What splats at distance d (a multiple of the orbit distance) get: opacity, tint colour (0-1 rgb) and tint amount. */
export function sampleVolumetric(v: Pick<Volumetric, 'keys' | 'blend'>, d: number) {
  const opacity = channel(v.keys, d, v.blend, (k) => k.opacity, mix) ?? 1;
  const tint = channel(v.keys, d, v.blend, (k) => (k.tint ? [...hexToRgb(k.tint.color), k.tint.amount] : null),
    (a, b, t) => a.map((x, i) => mix(x, b[i], t))) ?? [0, 0, 0, 0];
  return { opacity, color: tint.slice(0, 3) as [number, number, number], amount: tint[3] };
}

/** Samples along the lookup texture. */
export const VOLUMETRIC_SAMPLES = 256;

/**
 * The lookup texture the renderer reads (VOLUMETRIC_SAMPLES × 2 RGBA8): row
 * 0 the tint colour and amount, row 1 the opacity, from the camera out to
 * `span` (the farthest keypoint). Null when it would change nothing.
 */
export function bakeVolumetric(v: Volumetric): { data: Uint8Array; span: number } | null {
  if (!v.enabled || !v.keys.length) return null;
  const n = VOLUMETRIC_SAMPLES;
  const span = Math.max(...v.keys.map((k) => k.distance), 1e-3);
  const data = new Uint8Array(n * 2 * 4);
  let changes = false;
  for (let i = 0; i < n; i++) {
    const s = sampleVolumetric(v, (i / (n - 1)) * span);
    const o = Math.round(Math.min(Math.max(s.opacity, 0), 1) * 255);
    const a = Math.round(Math.min(Math.max(s.amount, 0), 1) * 255);
    if (o < 255 || a > 0) changes = true;
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(s.color[c] * 255);
    data[i * 4 + 3] = a;
    data.fill(o, (n + i) * 4, (n + i) * 4 + 4);
  }
  return changes ? { data, span } : null;
}
