import { hourlySky, paintedCards, SKY_COLOURS, type SkyPalette } from './paintsky';
import type { Look } from './looks';

/**
 * The clouds' colours for a sun this high (degrees), as a look has them: the painted palette's light and half-tone
 * (paintsky.ts), its two shadow tones lifted toward the half-tone (a cloud's shadow is light, the sky's colour a
 * little deepened, not a dark thing), and the light thrown back into the shadow, from the lit cloud's own colour.
 */
export function hourColours(sunHeight: number) {
  const hex = (v: number[]) => '#' + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
  const r = paintedCards(Math.sin(sunHeight * Math.PI / 180)).ramp, mid = r[2], lift = (v: number[]) => v.map((x, i) => x + (mid[i] - x) * 0.4);
  return { cloudColLit: hex(r[3]), cloudColMid: hex(mid), cloudColShade: hex(lift(r[1])), cloudColDeep: hex(lift(r[0])), cloudBounceColour: hex(r[3].map((x, i) => (0.6 * x + 0.4 * mid[i]) * 0.93)) };
}
export const CLOUD_KEYS = ['cloudColLit', 'cloudColMid', 'cloudColShade', 'cloudColDeep', 'cloudBounceColour'] as const;

// Art direction in sRGB, in order from the underside to the sunlit crest.
// The last swatch is reflected light, distinct from the direct sunlight.
export function pigments(cloudColDeep: string, cloudColShade: string, cloudColMid: string, cloudColLit: string, cloudBounceColour: string) {
  return { cloudColDeep, cloudColShade, cloudColMid, cloudColLit, cloudBounceColour };
}

export function awayPigments(cloudAwayDeep: string, cloudAwayShade: string, cloudAwayMid: string, cloudAwayLit: string, cloudAwayBounce: string) {
  return { cloudAwayDeep, cloudAwayShade, cloudAwayMid, cloudAwayLit, cloudAwayBounce };
}

// Keep the same order as the four shader stops, followed by reflected light.
export const AWAY_KEYS = ['cloudAwayDeep', 'cloudAwayShade', 'cloudAwayMid', 'cloudAwayLit', 'cloudAwayBounce'] as const;
const awaySource = {
  cloudAwayDeep: 'cloudColDeep', cloudAwayShade: 'cloudColShade', cloudAwayMid: 'cloudColMid',
  cloudAwayLit: 'cloudColLit', cloudAwayBounce: 'cloudBounceColour',
} as const;

// Older custom palettes have a single ramp and no extra lighting treatment.
export const CLOUD_LIGHT_DEFAULTS = {
  directionalClouds: 0, cloudHalfToneWidth: 0, cloudHighlightSoftness: 0, cloudAwaySoftness: 0,
  cloudSkylight: 0, cloudShadowSoftness: 0,
  distantCloudContrast: 1, cloudFadeDistance: 2200,
};

// Follow the hour from the chosen look. Interpolate in the same sRGB space as
// the painted keys. Clouds use an offset from their natural colour at that hour.
function mixColour(natural: string, chosen: string, amount: number, base = natural) {
  const channel = (c: string, i: number) => parseInt(c.slice(i, i + 2), 16);
  return '#' + [1, 3, 5].map(i => {
    const v = channel(natural, i) + amount * (channel(chosen, i) - channel(base, i));
    return Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0');
  }).join('');
}

function lookWeight(height: number, source: Pick<Look, 'sunHeight'>) {
  return Math.exp(-Math.pow((height - source.sunHeight) / (source.sunHeight > 30 ? 42 : 14), 2));
}

export function cloudColoursAt(sunHeight: number, source: Pick<Look, typeof CLOUD_KEYS[number] | 'sunHeight'>) {
  const colours = hourColours(sunHeight);
  const base = hourColours(source.sunHeight), amount = lookWeight(sunHeight, source);
  for (const k of CLOUD_KEYS) colours[k] = mixColour(colours[k], source[k], amount, base[k]);
  return colours;
}

export function awayColoursAt(sunHeight: number, source?: Pick<Look, typeof AWAY_KEYS[number] | 'sunHeight'>) {
  const natural = hourColours(sunHeight);
  const base = source && hourColours(source.sunHeight);
  const amount = source ? lookWeight(sunHeight, source) : 0;
  const colours = {} as ReturnType<typeof awayPigments>;
  for (const key of AWAY_KEYS) {
    const k = awaySource[key];
    colours[key] = source && base ? mixColour(natural[k], source[key], amount, base[k]) : natural[k];
  }
  return colours;
}

export function skyColoursAt(sunHeight: number, source?: Pick<Look, 'sunHeight'> & Partial<SkyPalette>): SkyPalette {
  const colours = hourlySky(Math.sin(sunHeight * Math.PI / 180));
  if (!source) return colours;
  // Fade into the natural sky by deep dusk. Blend the sky directly so moving
  // through blue daylight doesn't clip a saturated red or green sky.
  const amount = lookWeight(sunHeight, source) * Math.max(0, Math.min(1, (sunHeight + 6) / (source.sunHeight + 6)));
  // Older palettes have no disc swatch. Keep the hour's sun in those skies.
  for (const k of SKY_COLOURS) if (source[k] !== undefined) colours[k] = mixColour(colours[k], source[k], amount);
  return colours;
}

export const HOUR_KEYS = [...CLOUD_KEYS, ...SKY_COLOURS];
