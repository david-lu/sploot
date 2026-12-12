import { paintedCards } from './paintsky';

/**
 * The clouds' colours for a sun this high (degrees), as a look has them: the painted palette's light and half-tone
 * (paintsky.ts), its two shadow tones lifted toward the half-tone (a cloud's shadow is light, the sky's colour a
 * little deepened, not a dark thing), and the light thrown back into the shadow, from the lit cloud's own colour.
 */
export function cloudLook(sunHeight: number) {
  const hex = (v: number[]) => '#' + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
  const r = paintedCards(Math.sin(sunHeight * Math.PI / 180)).ramp, mid = r[2], lift = (v: number[]) => v.map((x, i) => x + (mid[i] - x) * 0.4);
  return { cloudColLit: hex(r[3]), cloudColMid: hex(mid), cloudColShade: hex(lift(r[1])), cloudColDeep: hex(lift(r[0])), cloudBounceColour: hex(r[3].map((x, i) => (0.6 * x + 0.4 * mid[i]) * 0.93)) };
}
export const CLOUD_KEYS = ['cloudColLit', 'cloudColMid', 'cloudColShade', 'cloudColDeep', 'cloudBounceColour'] as const;

/** A complete preset, also used for a new player's initial settings. */
export const CLEAR = {
  sunHeight: 60, shadowStrength: 0.62, lightSoftness: 0.56, exposureComp: 0, cloudDensity: 1, haze: 8,
  buildingLight: 1.6, buildingTint: '#fff3e1',
  gradeContrast: 0.95, gradeSat: 1.22, gradeBright: 1.03, gradeTint: '#ffffff', gradeTintAmount: 0,
  ...cloudLook(60),
};
export type Look = typeof CLEAR;

const look = (sunHeight: number, settings: Partial<Look>): Look => ({
  ...CLEAR, sunHeight, ...cloudLook(sunHeight), ...settings,
});
export const SKIES: Record<string, Look> = {
  'Clear day': CLEAR,
  'Morning mist': look(12, {
    shadowStrength: 0.4, lightSoftness: 0.73, haze: 20, cloudDensity: 0.9, exposureComp: 0.3,
    gradeContrast: 0.9, gradeSat: 1.11, gradeBright: 1.02,
  }),
  'Golden hour': look(8, {
    shadowStrength: 0.62, lightSoftness: 0.49, haze: 11, gradeSat: 1.17,
  }),
  'Sunset fire': look(2, {
    shadowStrength: 0.55, lightSoftness: 0.54, haze: 11, cloudDensity: 1.3, exposureComp: 0.3,
    gradeSat: 1.09, gradeBright: 1.02,
  }),
  'Violet dusk': look(-3, {
    shadowStrength: 0.42, lightSoftness: 0.64, exposureComp: 0.5, buildingTint: '#b9b4dc', buildingLight: 1,
    gradeTint: '#8a5cff', gradeTintAmount: 0.08, gradeContrast: 0.93, gradeSat: 1.08, gradeBright: 1.05,
  }),
  'Storm light': look(25, {
    shadowStrength: 0.71, lightSoftness: 0.42, cloudDensity: 2, haze: 16, exposureComp: -0.55,
    gradeTint: '#4f6f96', gradeTintAmount: 0.2, gradeContrast: 1.07, gradeSat: 0.99,
  }),
  'Dreamscape': look(18, {
    shadowStrength: 0.46, lightSoftness: 0.62, exposureComp: 0.2, gradeTint: '#ff9be0', gradeTintAmount: 0.42,
    gradeSat: 1.23, gradeContrast: 0.93, gradeBright: 1.01,
  }),
  'Emerald world': look(16, {
    shadowStrength: 0.57, lightSoftness: 0.53, gradeTint: '#40ff80', gradeTintAmount: 0.3,
    gradeSat: 1.19, gradeContrast: 0.96, gradeBright: 1.02,
  }),
};

// Saves store individual controls, with no preset name. Recognise the former presets
// exactly so an existing player's custom colours or exposure aren't overwritten.
const oldGrade: Record<string, [number, number]> = {
  'Morning mist': [0.92, 0.9], 'Storm light': [1.15, 0.8], 'Dreamscape': [0.95, 1.15], 'Emerald world': [1, 1.1],
};
export function upgradeLighting(saved: Record<string, unknown>) {
  if (saved.shadowStrength !== undefined || saved.lightSoftness !== undefined) return;
  for (const [name, preset] of Object.entries(SKIES)) {
    if (saved.sunHeight !== preset.sunHeight) continue;
    const { shadowStrength, lightSoftness, ...previous } = preset;
    [previous.gradeContrast, previous.gradeSat] = oldGrade[name] ?? [1, 1];
    previous.gradeBright = 1;
    if (Object.entries(previous).every(([key, value]) => saved[key] === value)) Object.assign(saved, preset);
    else Object.assign(saved, { shadowStrength, lightSoftness });
    return;
  }
}
