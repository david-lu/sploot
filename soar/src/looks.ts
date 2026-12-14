import { VOLUMETRIC_MAX_BLUR } from '../../src/volumetric';
import type { HazeProfile } from './haze';
import { HOUR_KEYS, cloudColoursAt, hourColours, pigments, skyColoursAt } from './lookColours';
import * as legacy from './legacyLooks';
import { SKY_COLOURS } from './paintsky';
import { LIGHT_AND_SHADE } from './shadowColour';

export { CLOUD_KEYS, HOUR_KEYS } from './lookColours';

// Leave the first few roofs clear. The metres, opacity, tint and pixel radius
// below map directly to editable points in the distance haze panel.
type Stop = [metres: number, opacity: number, colour: string, amount: number, blur?: number];
function haze(...stops: Stop[]): HazeProfile {
  const range = stops[stops.length - 1][0];
  return {
    enabled: true, range, blend: 'linear',
    keys: [
      { position: 0, opacity: 0, tint: null, blur: 0 },
      ...stops.map(([metres, opacity, color, amount, blur = 0]) => ({
        position: metres / range, opacity, tint: { color, amount }, blur: blur / VOLUMETRIC_MAX_BLUR,
      })),
    ],
  };
}

// Warm limestone against a blue sky. Keep the low cloud banks luminous,
// with most of the colour in the folds and just a little ivory on top.
const BASE = {
  ...LIGHT_AND_SHADE,
  draw: 7000, detail: 1, sharp: Math.min(globalThis.devicePixelRatio ?? 1, 2), cloudSharp: false,
  paintedWalls: true, gardens: false, buildingSat: 0.65, paintFilter: 2.5, paintFrom: 45, brushwork: 0.9,
  washWidth: 1, washStrength: 0.8, buildingLight: 1.65, buildingTint: '#fff0d6',
  edges: true, edgeDebug: false, edgeWidth: 3, edgeWobble: 0, edgeSketch: 1, edgeReach: 300,
  autoExposure: true, manualExposure: 8, exposureComp: 0, bloomOn: false, bloom: 0.05,
  punch: 1, ao: 1, aoRadius: 2, glare: false, glareBloom: 1, glareWash: 1, glareGhosts: 1,
  gradeContrast: 1.02, gradeSat: 1.04, gradeBright: 1, gradeTint: '#ffffff', gradeTintAmount: 0,
  sunHeight: 53, sunTurn: 26, shadows: true, shadowReach: 1000, shadowStrength: 0.89, lightSoftness: 0.48,
  sunlightColour: '#ffdfac', sunlightMix: 0.32, ambientBounceColour: '#b8d2ea', ambientBounceMix: 0.38,
  skyFill: 2.6, shadowEven: 0.55, localShadowFade: 2600, localShadowOpacity: 0.98,
  matchShadowsToSky: true, skyShadowDarkenFactor: 0.34, lightSkyBlend: 0.08, shadowByHeight: true,
  skySingle: false, skyZenith: '#204a90', skyMid: '#258dcc', skyHorizon: '#aedcea', skyGlow: '#daeff7', skyAnti: '#81bfdf', skySun: '#fff4bf',
  haze: 7, hazeShadows: 1, hazeProfile: null as HazeProfile | null,
  arrows: false, wispDraw: 2500, cloudDensity: 1, cloudBlend: 0.85, cloudBillows: 1, cloudLitNoise: 0.15,
  cloudStrokes: 5.5, cloudStrokeSoft: 0.55, cloudBands: 0, cloudEdgeSoft: 0.5, cloudDryLight: 0,
  cloudSpecularOn: false, cloudSpecular: 0.22,
  cloudLine: true, cloudOutlineWidth: 1.8, cloudOutlineByDist: 0.7, cloudLineDark: 0, cloudOutlineGrain: 0.5,
  cloudRough: false, cloudRoughAmount: 0.35, cloudBrush: true, cloudBrushAmount: 0.5, cloudBrushSoft: 1.45,
  cloudAO: true, cloudAOAmount: 0.55, cloudBounce: true, cloudBounceAmount: 1, cloudBounceTexture: 0,
  ...pigments('#acc5de', '#d8e7f1', '#ecf1ef', '#fffdf3', '#bbe2f2'),
};
export const CLEAR = { ...BASE, distantSunlight: 1 };
export type Look = typeof CLEAR;

export const SKIES: Record<string, Look> = {
  'Clear day': CLEAR,
  'First light': {
    ...BASE, sunHeight: 5, sunTurn: 242, shadowStrength: 0.85, lightSoftness: 0.48, exposureComp: 0.1,
    skyZenith: '#30578c', skyMid: '#6baecb', skyHorizon: '#ffd8ae', skyGlow: '#ffedbd', skyAnti: '#d2b6ce', skySun: '#ffa78d',
    sunlightColour: '#ffc48a', sunlightMix: 0.65, ambientBounceColour: '#91abda', ambientBounceMix: 0.6,
    skyFill: 2.7, shadowEven: 0.55, localShadowFade: 3200, skyShadowDarkenFactor: 0.18, lightSkyBlend: 0.06,
    buildingTint: '#ffe6d8', buildingSat: 0.5, gradeSat: 1, gradeContrast: 1,
    haze: 5, hazeShadows: 0.75, hazeProfile: haze(
      [500, 0.01, '#95bedd', 0], [1800, 0.08, '#b1cada', 0.22],
      [3500, 0.24, '#e8c6c6', 0.38], [6000, 0.46, '#ffd9ad', 0.45]),
    edgeSketch: 0.8, brushwork: 0.75, cloudDensity: 0.9, cloudStrokes: 6, cloudStrokeSoft: 0.65,
    cloudOutlineWidth: 1.5, cloudAOAmount: 0.45, cloudBounceAmount: 0.9, cloudBounceTexture: 0.15,
    ...pigments('#7489ac', '#aabdd6', '#f2c7bf', '#ffedc8', '#ffa28b'),
  },
  'Morning mist': {
    ...BASE, sunHeight: 12, sunTurn: 155, shadowStrength: 0.8, lightSoftness: 0.65, exposureComp: 0.1,
    skyZenith: '#527e8d', skyMid: '#99c3bf', skyHorizon: '#e9e6cf', skyGlow: '#fff2cf', skyAnti: '#bcd7dc', skySun: '#fffdec',
    sunlightColour: '#ffdfac', sunlightMix: 0.55, ambientBounceColour: '#add7d9', ambientBounceMix: 0.58,
    skyFill: 3.25, shadowEven: 0.65, localShadowFade: 1800, localShadowOpacity: 0.95,
    skyShadowDarkenFactor: 0.22, lightSkyBlend: 0.19, buildingTint: '#f7ecde', buildingSat: 0.4,
    gradeContrast: 0.97, gradeSat: 0.97, punch: 0.9, ao: 0.7, paintFilter: 3, brushwork: 0.55,
    haze: 16, hazeShadows: 1.2, hazeProfile: haze(
      [160, 0.01, '#92bfc3', 0], [800, 0.12, '#a5cbd1', 0.38],
      [2200, 0.39, '#d3e2d9', 0.55, 1], [4500, 0.8, '#f5edda', 0.62, 2]),
    edgeSketch: 0.6, edgeReach: 190, cloudDensity: 0.85, cloudOutlineWidth: 1.2, cloudOutlineGrain: 0.3,
    cloudStrokes: 7, cloudStrokeSoft: 0.95, cloudEdgeSoft: 0.8, cloudBrushSoft: 1.85,
    cloudAOAmount: 0.35, cloudBounceAmount: 0.85,
    ...pigments('#93abb7', '#bfd3d5', '#e4e7da', '#fff6db', '#ffdeb2'),
  },
  'High summer': {
    ...BASE, sunHeight: 44, sunTurn: 320, shadowStrength: 0.94, lightSoftness: 0.31, exposureComp: -0.1,
    skyZenith: '#123976', skyMid: '#0064a1', skyHorizon: '#76c6d3', skyGlow: '#b8e6e5', skyAnti: '#4baac7', skySun: '#e1faff',
    sunlightColour: '#fff2ce', sunlightMix: 0.44, ambientBounceColour: '#84b5d0', ambientBounceMix: 0.48,
    skyFill: 2.55, shadowEven: 0.65, localShadowFade: 3800, localShadowOpacity: 1,
    skyShadowDarkenFactor: 0.2, lightSkyBlend: 0.04, buildingTint: '#ffedc9', buildingSat: 0.75,
    haze: 4, hazeShadows: 0.8, gradeContrast: 1.05, gradeSat: 1.08, ao: 1.1,
    edgeSketch: 1.15, edgeReach: 360, paintFilter: 2, cloudDensity: 1.2, cloudBillows: 1.2,
    cloudOutlineWidth: 2, cloudEdgeSoft: 0.35, cloudStrokes: 6, cloudStrokeSoft: 0.4,
    cloudBrushSoft: 1.2, cloudBrushAmount: 0.55, cloudBands: 5, cloudBounceTexture: 0.24,
    ...pigments('#839eb9', '#bad2e0', '#e2edf1', '#fffef7', '#abdeee'),
  },
  'Storm light': {
    ...BASE, sunHeight: 25, sunTurn: 45, shadowStrength: 0.95, lightSoftness: 0.36, exposureComp: -0.4,
    skyZenith: '#23344b', skyMid: '#455f70', skyHorizon: '#96aaa3', skyGlow: '#ffe8a6', skyAnti: '#6c8398', skySun: '#ffe26a',
    sunlightColour: '#ffe39b', sunlightMix: 0.72, ambientBounceColour: '#91bbd1', ambientBounceMix: 0.61,
    skyFill: 2.7, shadowEven: 0.6, localShadowFade: 2400, localShadowOpacity: 1,
    skyShadowDarkenFactor: 0.3, lightSkyBlend: 0.14, buildingTint: '#e5e7db', buildingSat: 0.4,
    gradeContrast: 1.05, gradeSat: 0.94, ao: 1.25, aoRadius: 3, paintFilter: 2, brushwork: 1,
    haze: 12, hazeShadows: 0.65, hazeProfile: haze(
      [400, 0.02, '#678494', 0.08], [1400, 0.14, '#7594a3', 0.55],
      [2700, 0.42, '#9db0b3', 0.6, 1], [5000, 0.72, '#ced1bb', 0.55, 2]),
    edgeSketch: 1.35, edgeReach: 380, cloudDensity: 1.65, cloudBillows: 1.25,
    cloudOutlineWidth: 2.3, cloudLineDark: 0.1, cloudOutlineGrain: 0.75, cloudStrokes: 7.5,
    cloudStrokeSoft: 0.4, cloudEdgeSoft: 0.45, cloudBrushAmount: 0.65, cloudBrushSoft: 1,
    cloudAOAmount: 0.75, cloudBounceAmount: 0.8, cloudBounceTexture: 0.4,
    ...pigments('#455c78', '#839fa9', '#bdc9c3', '#fff0bb', '#8ac8e7'),
  },
  'Golden hour': {
    ...BASE, sunHeight: 8, sunTurn: 345, shadowStrength: 0.92, lightSoftness: 0.46,
    skyZenith: '#4b6593', skyMid: '#83a5b8', skyHorizon: '#ffcd8b', skyGlow: '#ffe9a6', skyAnti: '#d2ad9d', skySun: '#ffd255',
    sunlightColour: '#ffcb7e', sunlightMix: 0.68, ambientBounceColour: '#abb4d5', ambientBounceMix: 0.54,
    skyFill: 2.85, shadowEven: 0.7, localShadowFade: 3000, localShadowOpacity: 1,
    skyShadowDarkenFactor: 0.25, lightSkyBlend: 0.07, buildingTint: '#ffe7c9', buildingSat: 0.6,
    gradeContrast: 1.03, gradeSat: 1.01, ao: 1.1, aoRadius: 2.5, brushwork: 0.95,
    haze: 9, hazeShadows: 0.85, hazeProfile: haze(
      [300, 0.01, '#ecc69e', 0], [1200, 0.1, '#eac09f', 0.24],
      [3000, 0.32, '#ffd28e', 0.36], [5500, 0.62, '#ffd9a7', 0.5, 1]),
    edgeSketch: 0.9, edgeReach: 360, cloudOutlineWidth: 1.7, cloudStrokes: 6, cloudStrokeSoft: 0.5,
    cloudBrushAmount: 0.55, cloudBrushSoft: 1.3, cloudBounceTexture: 0.2, cloudBounceAmount: 1.05,
    ...pigments('#7e7791', '#b6adb6', '#f4c58a', '#fff1be', '#ffb769'),
  },
  'Last embers': {
    ...BASE, sunHeight: 3, sunTurn: 35, shadowStrength: 0.92, lightSoftness: 0.42, exposureComp: -0.15,
    skyZenith: '#3a405e', skyMid: '#a65f60', skyHorizon: '#f48b54', skyGlow: '#ffcc79', skyAnti: '#a68499', skySun: '#ff7741',
    sunlightColour: '#ffb269', sunlightMix: 0.8, ambientBounceColour: '#848bc0', ambientBounceMix: 0.72,
    skyFill: 2.75, shadowEven: 0.65, localShadowFade: 2800, localShadowOpacity: 1,
    skyShadowDarkenFactor: 0.32, lightSkyBlend: 0.06, buildingTint: '#ffe4d0', buildingSat: 0.48,
    buildingLight: 1.5, gradeContrast: 1.04, gradeSat: 0.99, brushwork: 1,
    haze: 11, hazeShadows: 0.65, hazeProfile: haze(
      [240, 0.01, '#99798c', 0], [950, 0.09, '#aa8491', 0.35],
      [2500, 0.32, '#ea926f', 0.45, 1], [5000, 0.63, '#ffaf73', 0.48, 1]),
    edgeSketch: 1.05, edgeReach: 320, cloudDensity: 1.25, cloudBillows: 1.1, cloudOutlineWidth: 2.1,
    cloudStrokes: 7, cloudStrokeSoft: 0.45, cloudBrushAmount: 0.6, cloudBrushSoft: 1.2,
    cloudAOAmount: 0.65, cloudBounceTexture: 0.35, cloudBounceAmount: 0.9,
    ...pigments('#584f70', '#92657a', '#e77c57', '#ffce77', '#ff8448'),
  },
  'Blue hour': {
    ...BASE, sunHeight: -4, sunTurn: 60, shadowStrength: 0.9, lightSoftness: 0.6, exposureComp: -0.1,
    skyZenith: '#10213f', skyMid: '#214882', skyHorizon: '#7095bc', skyGlow: '#f1aaa1', skyAnti: '#476da1', skySun: '#ff89ae',
    sunlightColour: '#ffc6af', sunlightMix: 0.38, ambientBounceColour: '#91b2e4', ambientBounceMix: 0.65,
    // Below the horizon, directional skylight is what separates adjacent faces.
    skyFill: 3.4, shadowEven: 0.1, localShadowFade: 2200, skyShadowDarkenFactor: 0.28, lightSkyBlend: 0.13,
    buildingTint: '#ccd9f3', buildingLight: 1.25, buildingSat: 0.38, gradeContrast: 1, gradeSat: 0.97,
    edgeSketch: 0.75, edgeReach: 240, ao: 0.85, paintFilter: 3, brushwork: 0.7,
    haze: 8, hazeShadows: 0.95, hazeProfile: haze(
      [300, 0.02, '#6887b1', 0], [1200, 0.1, '#6384b3', 0.3],
      [3200, 0.3, '#88a5cb', 0.48, 1], [5500, 0.57, '#a6b5cf', 0.45, 1]),
    cloudOutlineWidth: 1.5, cloudOutlineGrain: 0.4, cloudStrokes: 6, cloudStrokeSoft: 0.8,
    cloudEdgeSoft: 0.65, cloudBrushSoft: 1.65, cloudAOAmount: 0.45, cloudBounceAmount: 0.9,
    ...pigments('#364d78', '#627caa', '#a49db7', '#f2b5a5', '#b8caf3'),
  },
  'Wind garden': {
    ...BASE, gardens: true, sunHeight: 43, sunTurn: 32, shadowStrength: 0.96, lightSoftness: 0.32,
    skyZenith: '#164488', skyMid: '#107cb2', skyHorizon: '#8cd1e3', skyGlow: '#c0e5ec', skyAnti: '#72bad3', skySun: '#fff0a2',
    sunlightColour: '#ffe6ae', sunlightMix: 0.45, ambientBounceColour: '#94b8dc', ambientBounceMix: 0.65,
    skyFill: 2.35, shadowEven: 0.44, localShadowDepth: 0.35, localShadowFade: 1600,
    skyShadowDarkenFactor: 0.21, lightSkyBlend: 0.03, buildingTint: '#fff0d8', buildingSat: 0.95,
    buildingLight: 1.85, gradeContrast: 1.05, gradeSat: 1.08, ao: 0.95,
    haze: 4, hazeShadows: 0.65, hazeProfile: haze(
      [200, 0, '#6695b6', 0], [900, 0.07, '#75a8ce', 0.48],
      [2300, 0.3, '#86bcd6', 0.55], [5100, 0.61, '#98d6e8', 0.35]),
    edgeSketch: 1.2, edgeReach: 340, washWidth: 0.7, washStrength: 1, brushwork: 1, paintFilter: 1.5,
    cloudDensity: 1.15, cloudBlend: 0.7, cloudBillows: 1.35, cloudBands: 4, cloudStrokeSoft: 0.35, cloudDryLight: 0.68,
    cloudOutlineWidth: 1.5, cloudEdgeSoft: 0.25, cloudRough: true, cloudRoughAmount: 0.2,
    cloudBrushSoft: 0.85, cloudBrushAmount: 0.7, cloudAOAmount: 0.65, cloudBounceTexture: 0.33,
    ...pigments('#768fbe', '#b4d6e7', '#fff2d6', '#fffef2', '#b2ecef'),
  },
  'Apricot sky': {
    ...BASE, gardens: true, sunHeight: 18, sunTurn: 48, shadowStrength: 0.94, lightSoftness: 0.42,
    skyZenith: '#36528c', skyMid: '#6497b7', skyHorizon: '#ffc89c', skyGlow: '#ffe093', skyAnti: '#e3a8ab', skySun: '#ffab69',
    sunlightColour: '#ffb254', sunlightMix: 0.72, ambientBounceColour: '#889ada', ambientBounceMix: 0.78,
    skyFill: 2.45, shadowEven: 0.6, localShadowFade: 2350, localShadowDepth: 0.28,
    skyShadowDarkenFactor: 0.25, lightSkyBlend: 0.04, buildingTint: '#ffe6d5', buildingSat: 0.75,
    buildingLight: 1.9, gradeContrast: 1.05, gradeSat: 1.1, ao: 0.9,
    haze: 7, hazeShadows: 0.7, hazeProfile: haze(
      [120, 0, '#826799', 0], [1250, 0.13, '#9382b6', 0.57],
      [2600, 0.34, '#db9ba5', 0.46], [5100, 0.68, '#ffcb97', 0.34]),
    brushwork: 1, washWidth: 0.8, cloudDensity: 1.2, cloudStrokes: 7.5, cloudStrokeSoft: 0.45, cloudDryLight: 0.78,
    cloudBillows: 1.15, cloudBands: 3, cloudEdgeSoft: 0.35, cloudBounceTexture: 0.38,
    cloudBrushSoft: 1, cloudBrushAmount: 0.8, cloudAOAmount: 0.6, cloudBounceAmount: 0.85,
    ...pigments('#615b91', '#b19cbf', '#ffd098', '#fff5c8', '#ffa89a'),
  },
};

export function cloudLook(sunHeight: number, name = 'Clear day') {
  return Object.hasOwn(SKIES, name) ? cloudColoursAt(sunHeight, SKIES[name]) : hourColours(sunHeight);
}

export function skyLook(sunHeight: number, name = 'Clear day') {
  return skyColoursAt(sunHeight, Object.hasOwn(SKIES, name) ? SKIES[name] : undefined);
}

export function lookColours(height: number, name = 'Clear day') {
  if (name.startsWith('legacy:')) return legacy.lookColours(height, name.slice(7));
  return { ...cloudLook(height, name), ...skyLook(height, name) };
}

/** Move unedited swatches with the sun, leaving hand-picked colours in place. */
export function setSunHeight(look: Look & { cloudPalette: string }, height: number) {
  const was = lookColours(look.sunHeight, look.cloudPalette), now = lookColours(height, look.cloudPalette);
  for (const k of HOUR_KEYS) if (look[k] === was[k]) look[k] = now[k];
  look.sunHeight = height;
}

export const PALETTE_REV = 3;
const replacements: Record<string, string> = {
  'Sunset fire': 'Last embers', 'Violet dusk': 'Blue hour', Dreamscape: 'First light', 'Emerald world': 'High summer',
};

export function upgradeLighting(saved: Record<string, unknown>) {
  const missingDistantSun = saved.distantSunlight == null;
  saved.gardens ??= CLEAR.gardens;
  saved.cloudDryLight ??= CLEAR.cloudDryLight;
  saved.cloudSpecularOn ??= CLEAR.cloudSpecularOn;
  saved.cloudSpecular ??= CLEAR.cloudSpecular;
  for (const [key, value] of Object.entries(LIGHT_AND_SHADE)) saved[key] ??= value;
  if (saved.cloudRev === PALETTE_REV) {
    const name = saved.cloudPalette;
    if (typeof name === 'string' && SKY_COLOURS.some(k => saved[k] === undefined)) {
      const height = typeof saved.sunHeight === 'number' ? saved.sunHeight : SKIES[name]?.sunHeight ?? CLEAR.sunHeight;
      const colours = lookColours(height, name);
      for (const k of SKY_COLOURS) saved[k] ??= colours[k];
      saved.skySingle ??= false;
    }
    // Refresh only an untouched Clear day. A saved custom curve may be
    // switched off while the density slider is in use, so leave it intact.
    if (name === 'Clear day' && !(saved.hazeProfile as HazeProfile | null)?.enabled) {
      const previous = { ...CLEAR, skyFill: 2.95, shadowEven: 0.75, skyShadowDarkenFactor: 0.14 };
      const matches = (look: Look) => Object.entries(look).every(([key, value]) =>
        key === 'hazeProfile' || (key === 'distantSunlight' && missingDistantSun) || saved[key] === value);
      if (matches(previous)) {
        saved.skyFill = CLEAR.skyFill;
        saved.shadowEven = CLEAR.shadowEven;
        saved.skyShadowDarkenFactor = CLEAR.skyShadowDarkenFactor;
      }
      if (missingDistantSun && matches(CLEAR)) saved.distantSunlight = CLEAR.distantSunlight;
    }
    return;
  }
  legacy.upgradeLighting(saved);
  const name = saved.cloudPalette;
  if (typeof name !== 'string' || !Object.hasOwn(legacy.SKIES, name)) return;
  // Only replace a complete match. Hand-edited looks still move their
  // untouched swatches with the original palette when the sun moves.
  const old = legacy.SKIES[name];
  if ((saved.hazeProfile as HazeProfile | null)?.enabled ||
      !Object.entries(old).every(([key, value]) => saved[key] === value)) {
    saved.cloudPalette = 'legacy:' + name;
    const height = typeof saved.sunHeight === 'number' ? saved.sunHeight : old.sunHeight;
    saved.skySun ??= legacy.lookColours(height, name).skySun;
    return;
  }
  const next = replacements[name] ?? name;
  const profile = saved.hazeProfile;
  Object.assign(saved, structuredClone(SKIES[next]), { cloudPalette: next });
  if (profile) saved.customHaze = profile;
}

type Settings = Look & { cloudPalette: string; customHaze: HazeProfile | null };

function sameHaze(a: HazeProfile | null, b: HazeProfile | null) {
  if (!a || !b) return a === b;
  return a.range === b.range && a.blend === b.blend && a.keys.length === b.keys.length && a.keys.every((k, i) => {
    const p = b.keys[i];
    return k.position === p.position && k.opacity === p.opacity && k.blur === p.blur
      && k.tint?.color === p.tint?.color && k.tint?.amount === p.tint?.amount;
  });
}

export function currentLook(options: Look) {
  const profile = options.hazeProfile?.enabled ? options.hazeProfile : null;
  return Object.keys(SKIES).find(name => {
    const preset = SKIES[name];
    return sameHaze(profile, preset.hazeProfile) && (Object.keys(preset) as (keyof Look)[])
      .every(k => k === 'hazeProfile' || options[k] === preset[k]);
  }) ?? '';
}

export function applyLook(options: Settings, name: string) {
  if (!Object.hasOwn(SKIES, name)) return;
  const last = options.hazeProfile;
  if (last && !Object.values(SKIES).some(preset => sameHaze(last, preset.hazeProfile))) {
    options.customHaze = last;
  }
  // Points are edited in place. No preset or previous curve may own them.
  Object.assign(options, structuredClone(SKIES[name]), { cloudPalette: name });
}
