import type { Look } from './looks';

export const MAX_CLOUD_STOPS = 8;
export const STOP_GAP = 0.04;
export const BRUSHES = ['Smooth', 'Dabs', 'Streaks', 'Grain'] as const;
export type Bearing = 'toward' | 'away';
// Preserve the palette fields used by presets, saved settings and shared links.
export const CLOUD_SOURCES = {
  toward: {
    cloudGradient: ['cloudColDeep', 'cloudColShade', 'cloudColMid', 'cloudColLit'],
    cloudBounceGradient: ['cloudBounceColour'],
  },
  away: {
    cloudGradient: ['cloudAwayDeep', 'cloudAwayShade', 'cloudAwayMid', 'cloudAwayLit'],
    cloudBounceGradient: ['cloudAwayBounce'],
  },
} as const;
export type CloudColourKey = typeof CLOUD_SOURCES[Bearing][GradientKey][number];
export const CLOUD_VALUES = [0, 0.32, 0.66, 1];

// 'source' stays put when a handle moves. Unpainted stops follow the hour
// and the selected look, independently on either side of the sky.
export interface CloudStop {
  at: number;
  source: number;
  toward: string | null;
  away: string | null;
}
export interface CloudBlend {
  softness: number;
  bleed: number;
  texture: typeof BRUSHES[number];
  strength: number;
  size: number;
}
export interface CloudGradient {
  enabled: boolean;
  stops: CloudStop[];
  blends: CloudBlend[];
}
export interface GradientSettings {
  cloudGradient?: CloudGradient | null;
  cloudBounceGradient?: CloudGradient | null;
}
export type GradientKey = keyof GradientSettings;
export type DirectionalGradients = GradientSettings & { awayGradients?: GradientSettings };

/** A missing second layout denotes a legacy gradient with both colours on each stop. */
export function readAwayGradients(look: DirectionalGradients): GradientSettings {
  const saved = look.awayGradients ?? look;
  const read = (g?: CloudGradient | null) => validCloudGradient(g) ? structuredClone(g) : null;
  return { cloudGradient: read(saved.cloudGradient), cloudBounceGradient: read(saved.cloudBounceGradient) };
}

export function usesGradient(look: DirectionalGradients) {
  const active = (side?: GradientSettings) => side?.cloudGradient?.enabled || side?.cloudBounceGradient?.enabled;
  return active(look) || active(look.awayGradients);
}

export function newCloudGradient(highlightSoftness = 0): CloudGradient {
  // The gradient's top blend starts at 62% and becomes linear at 100%.
  const softness = Math.round(62 + 38 * highlightSoftness) / 100;
  return {
    enabled: false,
    stops: CLOUD_VALUES.map(at => ({ at, source: at, toward: null, away: null })),
    blends: [
      { softness: 0.92, bleed: 0, texture: 'Smooth', strength: 0.5, size: 1 },
      { softness: 0.68, bleed: 0.12, texture: 'Dabs', strength: 0.72, size: 1 },
      { softness, bleed: 0.08, texture: 'Streaks', strength: 0.64, size: 1 },
    ],
  };
}

export function newBounceGradient(): CloudGradient {
  // A quiet transition from cool shelter to the colour of the reflecting
  // bank. Reflected light has its own contours, independent of direct sun.
  return {
    enabled: false,
    stops: CLOUD_VALUES.map(at => ({ at, source: at, toward: null, away: null })),
    blends: [
      { softness: 0.95, bleed: 0, texture: 'Smooth', strength: 0.5, size: 1 },
      { softness: 0.78, bleed: 0.07, texture: 'Streaks', strength: 0.45, size: 1.25 },
      { softness: 0.88, bleed: 0.06, texture: 'Smooth', strength: 0.5, size: 1 },
    ],
  };
}

/** A disabled gradient is saved for reuse. Editing starts from the visible preset. */
export function editableGradient(settings: GradientSettings, key: GradientKey, highlightSoftness: number) {
  const saved = settings[key];
  if (saved?.enabled) return saved;
  return key === 'cloudGradient' ? newCloudGradient(highlightSoftness) : newBounceGradient();
}

export function validCloudGradient(input: unknown): input is CloudGradient {
  const g = input as CloudGradient;
  const range = (n: number, min = 0, max = 1) => Number.isFinite(n) && n >= min && n <= max;
  const colour = (c: unknown) => c === null || (typeof c === 'string' && /^#[\da-f]{6}$/i.test(c));
  return !!g && typeof g.enabled === 'boolean' && Array.isArray(g.stops) && Array.isArray(g.blends)
    && g.stops.length >= 2 && g.stops.length <= MAX_CLOUD_STOPS && g.blends.length === g.stops.length - 1
    && g.stops[0]?.at === 0 && g.stops.at(-1)?.at === 1
    && g.stops.every((s, i) => !!s && range(s.at) && range(s.source) && colour(s.toward) && colour(s.away)
      && (!i || s.at - g.stops[i - 1].at >= STOP_GAP - 1e-6))
    && g.blends.every(b => !!b && BRUSHES.includes(b.texture) && range(b.softness) && range(b.bleed)
      && range(b.strength, 0, 2) && range(b.size, 0.25, 4));
}

export function mixHex(a: string, b: string, t: number) {
  return '#' + [1, 3, 5].map(i => {
    const channel = (c: string) => parseInt(c.slice(i, i + 2), 16);
    return Math.round(channel(a) * (1 - t) + channel(b) * t).toString(16).padStart(2, '0');
  }).join('');
}

export function stopColour(look: Look, stop: CloudStop, side: Bearing, key: GradientKey = 'cloudGradient') {
  if (stop[side]) return stop[side];
  const keys = CLOUD_SOURCES[side].cloudGradient, x = stop.source;
  if (key === 'cloudBounceGradient') {
    const bounce = look[CLOUD_SOURCES[side].cloudBounceGradient[0]];
    return mixHex(look[keys[1]], bounce, x);
  }
  const i = x <= CLOUD_VALUES[1] ? 0 : x <= CLOUD_VALUES[2] ? 1 : 2;
  return mixHex(look[keys[i]], look[keys[i + 1]], (x - CLOUD_VALUES[i]) / (CLOUD_VALUES[i + 1] - CLOUD_VALUES[i]));
}

// Bleed carries the lighter paint into the darker band. Even at full bleed
// the slope stays positive and the two stops remain fixed. See cloudBandMix.
export function bandWeight(t: number, b: CloudBlend) {
  const u = t + b.bleed * 0.8 * t * (1 - t);
  const x = Math.min(1, Math.max(0, 0.5 + (u - 0.5) / Math.max(0.01, b.softness)));
  const step = x * x * (3 - 2 * x);
  const wash = b.softness ** 2 + 0.24 * b.bleed * (1 - b.softness);
  return step + (u - step) * wash;
}

export function moveCloudStop(g: CloudGradient, i: number, at: number) {
  if (!Number.isInteger(i) || i <= 0 || i >= g.stops.length - 1 || !Number.isFinite(at)) return;
  const left = g.stops[i - 1].at + STOP_GAP, right = g.stops[i + 1].at - STOP_GAP;
  g.stops[i].at = Math.round(Math.max(left, Math.min(right, at)) * 100) / 100;
}

export function addCloudStop(g: CloudGradient, look: Look, at: number, key: GradientKey = 'cloudGradient') {
  const i = g.stops.findIndex(s => s.at > at);
  if (i < 1 || g.stops.length >= MAX_CLOUD_STOPS) return -1;
  const a = g.stops[i - 1], b = g.stops[i], blend = g.blends[i - 1];
  if (b.at - a.at < 2 * STOP_GAP - 1e-6) return -1;
  const x = Math.round(Math.max(a.at + STOP_GAP, Math.min(b.at - STOP_GAP, at)) * 100) / 100;
  const t = bandWeight((x - a.at) / (b.at - a.at), blend);
  const colour = (side: Bearing) => mixHex(stopColour(look, a, side, key), stopColour(look, b, side, key), t);
  g.stops.splice(i, 0, { at: x, source: x, toward: colour('toward'), away: colour('away') });
  g.blends.splice(i, 0, { ...blend });
  return i;
}

export function removeCloudStop(g: CloudGradient, i: number) {
  if (!Number.isInteger(i) || i <= 0 || i >= g.stops.length - 1) return;
  g.stops.splice(i, 1);
  g.blends.splice(i, 1);
}
