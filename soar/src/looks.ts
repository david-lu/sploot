import { hourlySky, paintedCards, SKY_COLOURS, type SkyPalette } from './paintsky';
import { DEFAULT_LOCAL_SHADOW_FADE } from './shadowColour';

/**
 * The clouds' colours for a sun this high (degrees), as a look has them: the painted palette's light and half-tone
 * (paintsky.ts), its two shadow tones lifted toward the half-tone (a cloud's shadow is light, the sky's colour a
 * little deepened, not a dark thing), and the light thrown back into the shadow, from the lit cloud's own colour.
 */
function hourColours(sunHeight: number) {
  const hex = (v: number[]) => '#' + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
  const r = paintedCards(Math.sin(sunHeight * Math.PI / 180)).ramp, mid = r[2], lift = (v: number[]) => v.map((x, i) => x + (mid[i] - x) * 0.4);
  return { cloudColLit: hex(r[3]), cloudColMid: hex(mid), cloudColShade: hex(lift(r[1])), cloudColDeep: hex(lift(r[0])), cloudBounceColour: hex(r[3].map((x, i) => (0.6 * x + 0.4 * mid[i]) * 0.93)) };
}
export const CLOUD_KEYS = ['cloudColLit', 'cloudColMid', 'cloudColShade', 'cloudColDeep', 'cloudBounceColour'] as const;

// Art direction in sRGB, in order from the underside to the sunlit crest.
// The last swatch is reflected light, distinct from the direct sunlight.
function pigments(cloudColDeep: string, cloudColShade: string, cloudColMid: string, cloudColLit: string, cloudBounceColour: string) {
  return { cloudColDeep, cloudColShade, cloudColMid, cloudColLit, cloudBounceColour };
}

// The original controls outside the colour presets. Keep their defaults here
// so the previous release's saved looks can be recognised without a reset.
const drawingDefaults = {
  draw: 7000, detail: 1, sharp: Math.min(globalThis.devicePixelRatio ?? 1, 2), cloudSharp: false,
  paintedWalls: true, buildingSat: 0.55, paintFilter: 2.5, paintFrom: 45,
  autoExposure: true, manualExposure: 8, bloomOn: false, bloom: 0.05, punch: 1, ao: 1, aoRadius: 2,
  edges: true, edgeDebug: false, edgeWidth: 2, edgeWobble: 0.3, edgeSketch: 1, edgeReach: 300,
  hazeShadows: 1, glare: false, glareBloom: 1, glareWash: 1, glareGhosts: 1,
  cloudStrokes: 5, cloudStrokeSoft: 0.6, cloudBands: 0, cloudEdgeSoft: 0.6,
  cloudBlend: 0.85, cloudBillows: 1, cloudLitNoise: 0.15,
  cloudLine: true, cloudOutlineWidth: 2, cloudOutlineByDist: 0.7, cloudLineDark: 0, cloudOutlineGrain: 0.5,
  cloudRough: false, cloudRoughAmount: 0.35, cloudBrush: true, cloudBrushAmount: 0.45, cloudBrushSoft: 1.55,
  cloudAO: true, cloudAOAmount: 0.55, cloudBounce: true, cloudBounceAmount: 0.5,
  sunTurn: 0, shadows: true, shadowReach: 1000, arrows: false, wispDraw: 2500,
};

export const CLEAR = {
  ...drawingDefaults,
  brushwork: 0.9, washWidth: 1, washStrength: 0.8,
  edgeWidth: 3, edgeWobble: 0, cloudBounceAmount: 1, cloudBounceTexture: 0,
  sunHeight: 60, shadowStrength: 0.86, lightSoftness: 0.56, exposureComp: 0, cloudDensity: 1, haze: 7,
  localShadowFade: DEFAULT_LOCAL_SHADOW_FADE,
  matchShadowsToSky: true, shadowSkyBlend: 0.3, lightSkyBlend: 0, shadowByHeight: true,
  skySingle: false, skyZenith: '#2353a8', skyMid: '#4099d7', skyHorizon: '#b9e2f3', skyGlow: '#bce5fc', skyAnti: '#8cc4ed',
  buildingLight: 1.65, buildingTint: '#fff1da',
  skyFill: 3.2, shadowColour: 1.4, shadowTint: '#96b6f6', shadowTintAmount: 0.75, shadowEven: 0.8,
  gradeContrast: 0.98, gradeSat: 1.15, gradeBright: 1.02, gradeTint: '#ffffff', gradeTintAmount: 0,
  ...pigments('#b2c7f0', '#e5f0ff', '#f0f6ff', '#fffefa', '#92daff'),
};
export type Look = typeof CLEAR;

export const SKIES: Record<string, Look> = {
  'Clear day': CLEAR,
  'Morning mist': {
    ...CLEAR, sunHeight: 12, shadowStrength: 0.78, lightSoftness: 0.73, haze: 16, cloudDensity: 0.9, exposureComp: 0.25,
    skyZenith: '#548b95', skyMid: '#a5c6bc', skyHorizon: '#fee5cf', skyGlow: '#fff2d3', skyAnti: '#dad4df',
    skyFill: 3.7, shadowColour: 1.1, shadowTint: '#99bfdd', shadowTintAmount: 0.7, shadowEven: 0.9,
    buildingTint: '#ffeddc', gradeContrast: 0.93, gradeSat: 1.06,
    edgeSketch: 0.6, edgeReach: 190,
    buildingSat: 0.4, ao: 0.7, paintFilter: 3, brushwork: 0.55, hazeShadows: 1.35,
    cloudOutlineWidth: 1.2, cloudOutlineGrain: 0.3, cloudStrokes: 7, cloudStrokeSoft: 0.95,
    cloudEdgeSoft: 0.85, cloudBrushSoft: 1.85, cloudAOAmount: 0.35, cloudBounceAmount: 0.8,
    ...pigments('#9aafcb', '#bcd7e2', '#f7e4d6', '#fff6dc', '#ff82a0'),
  },
  'Golden hour': {
    ...CLEAR, sunHeight: 8, shadowStrength: 0.9, lightSoftness: 0.49, haze: 8.5,
    skyZenith: '#80465d', skyMid: '#df8855', skyHorizon: '#ffce77', skyGlow: '#ffebac', skyAnti: '#f69878',
    skyFill: 3, shadowColour: 1.35, shadowTint: '#909fe0', shadowTintAmount: 0.85, shadowEven: 0.7,
    buildingTint: '#ffe6cb', gradeContrast: 1, gradeSat: 1.13,
    edgeSketch: 0.9, edgeReach: 360,
    buildingSat: 0.65, ao: 1.1, aoRadius: 2.5, brushwork: 0.95, hazeShadows: 0.85,
    cloudOutlineWidth: 1.8, cloudOutlineGrain: 0.55, cloudStrokes: 6, cloudStrokeSoft: 0.5,
    cloudEdgeSoft: 0.5, cloudBrushAmount: 0.55, cloudBrushSoft: 1.3, cloudBounceAmount: 1.05,
    ...pigments('#8c84c0', '#b8bee9', '#f9d49a', '#fff0bd', '#ff9846'),
  },
  'Sunset fire': {
    ...CLEAR, sunHeight: 2, shadowStrength: 0.9, lightSoftness: 0.54, haze: 8, cloudDensity: 1.15, exposureComp: 0.1,
    skyZenith: '#37204e', skyMid: '#af384d', skyHorizon: '#ff7541', skyGlow: '#ffb448', skyAnti: '#db5377',
    skyFill: 2.85, shadowColour: 1.2, shadowTint: '#887dbc', shadowTintAmount: 0.9, shadowEven: 0.8,
    buildingTint: '#ffd7c0', gradeContrast: 1.02, gradeSat: 1.12, gradeBright: 1,
    edgeSketch: 1.1, edgeReach: 320,
    buildingSat: 0.5, ao: 1.05, hazeShadows: 0.8, paintFrom: 35,
    cloudOutlineWidth: 2.2, cloudLineDark: 0.05, cloudOutlineGrain: 0.65, cloudStrokes: 7, cloudStrokeSoft: 0.45,
    cloudBrushAmount: 0.6, cloudBrushSoft: 1.15, cloudBounceAmount: 0.95, cloudBillows: 1.1,
    ...pigments('#8864a4', '#c693c2', '#ff986b', '#ffe59b', '#ff752d'),
  },
  'Violet dusk': {
    ...CLEAR, sunHeight: -3, shadowStrength: 0.88, lightSoftness: 0.64, exposureComp: 0.4, buildingTint: '#cec3ed', buildingLight: 1.1,
    skyZenith: '#241442', skyMid: '#613883', skyHorizon: '#bf80bf', skyGlow: '#fd8d87', skyAnti: '#7d68bf',
    skyFill: 3.35, shadowColour: 1.15, shadowTint: '#8882e1', shadowTintAmount: 0.8, shadowEven: 0.85,
    gradeTint: '#997cff', gradeTintAmount: 0.1, gradeContrast: 0.97, gradeSat: 1.1,
    edgeSketch: 0.8, edgeReach: 240,
    buildingSat: 0.45, ao: 0.85, paintFilter: 3, brushwork: 0.72, hazeShadows: 1.15,
    cloudOutlineWidth: 1.6, cloudLineDark: 0.05, cloudOutlineGrain: 0.4, cloudStrokes: 6, cloudStrokeSoft: 0.8,
    cloudEdgeSoft: 0.7, cloudBrushSoft: 1.7, cloudAOAmount: 0.45, cloudBounceAmount: 0.9,
    ...pigments('#6358a0', '#9a86d2', '#d68fae', '#ffb69a', '#ff6e93'),
  },
  'Storm light': {
    ...CLEAR, sunHeight: 25, shadowStrength: 0.93, lightSoftness: 0.42, cloudDensity: 1.75, haze: 12, exposureComp: -0.45,
    skyZenith: '#202b36', skyMid: '#53696c', skyHorizon: '#abb2a6', skyGlow: '#eedba4', skyAnti: '#788998',
    skyFill: 2.8, shadowColour: 1.15, shadowTint: '#7398b8', shadowTintAmount: 0.75, shadowEven: 0.65,
    buildingTint: '#e3e6db', gradeTint: '#456984', gradeTintAmount: 0.24, gradeContrast: 1.06, gradeSat: 0.94, gradeBright: 1,
    edgeSketch: 1.35, edgeReach: 380,
    buildingSat: 0.35, ao: 1.25, aoRadius: 3, paintFilter: 2, brushwork: 1, hazeShadows: 0.7,
    cloudOutlineWidth: 2.4, cloudLineDark: 0.1, cloudOutlineGrain: 0.75, cloudStrokes: 7.5, cloudStrokeSoft: 0.4,
    cloudEdgeSoft: 0.45, cloudBrushAmount: 0.65, cloudBrushSoft: 1, cloudBillows: 1.2,
    cloudAOAmount: 0.75, cloudBounceAmount: 0.8,
    ...pigments('#5d7294', '#93b4c2', '#c5d4cd', '#fff1c2', '#82cfeb'),
  },
  'Dreamscape': {
    ...CLEAR, sunHeight: 18, shadowStrength: 0.9, lightSoftness: 0.62, exposureComp: 0.15,
    skyZenith: '#694698', skyMid: '#d28ac9', skyHorizon: '#ffd3dc', skyGlow: '#fff2b1', skyAnti: '#b4a4f4',
    skyFill: 3.55, shadowColour: 1.15, shadowTint: '#ac89df', shadowTintAmount: 0.85, shadowEven: 0.9,
    buildingTint: '#ffdfeb', gradeTint: '#ff99ea', gradeTintAmount: 0.28, gradeSat: 1.15, gradeContrast: 0.96, gradeBright: 1.01,
    edgeSketch: 1.2, edgeReach: 260,
    buildingSat: 0.6, ao: 0.75, paintFilter: 3.5, paintFrom: 30, brushwork: 0.78, hazeShadows: 1.25,
    cloudOutlineWidth: 1.4, cloudOutlineGrain: 0.4, cloudStrokes: 8, cloudStrokeSoft: 0.9,
    cloudEdgeSoft: 0.8, cloudBrushAmount: 0.5, cloudBrushSoft: 1.8, cloudBounceAmount: 0.95,
    ...pigments('#9a85d0', '#cfbdf6', '#ffdae2', '#fff4bf', '#ff8468'),
  },
  'Emerald world': {
    ...CLEAR, sunHeight: 16, shadowStrength: 0.86, lightSoftness: 0.53,
    skyZenith: '#124937', skyMid: '#26966e', skyHorizon: '#afe5af', skyGlow: '#fff6ad', skyAnti: '#77d6bd',
    skyFill: 3.1, shadowColour: 1.25, shadowTint: '#63b8b9', shadowTintAmount: 0.85, shadowEven: 0.75,
    buildingTint: '#fff1cc', gradeTint: '#55efa5', gradeTintAmount: 0.25, gradeSat: 1.13, gradeContrast: 0.99,
    edgeSketch: 1.05, edgeReach: 340,
    buildingSat: 0.7, ao: 1.1, paintFrom: 40, hazeShadows: 0.95,
    cloudOutlineWidth: 1.9, cloudLineDark: 0.05, cloudOutlineGrain: 0.6, cloudStrokes: 5.5, cloudStrokeSoft: 0.55,
    cloudEdgeSoft: 0.55, cloudBrushAmount: 0.5, cloudBrushSoft: 1.35, cloudBounceAmount: 0.9,
    ...pigments('#528fa3', '#97d6cb', '#d6f0cb', '#fff5c7', '#ffdb54'),
  },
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

function lookWeight(height: number, source: Look) {
  return Math.exp(-Math.pow((height - source.sunHeight) / (source.sunHeight > 30 ? 42 : 14), 2));
}

function cloudColoursAt(sunHeight: number, source: Look) {
  const colours = hourColours(sunHeight);
  const base = hourColours(source.sunHeight), amount = lookWeight(sunHeight, source);
  for (const k of CLOUD_KEYS) colours[k] = mixColour(colours[k], source[k], amount, base[k]);
  return colours;
}

export function cloudLook(sunHeight: number, name = 'Clear day') {
  return Object.hasOwn(SKIES, name) ? cloudColoursAt(sunHeight, SKIES[name]) : hourColours(sunHeight);
}

function skyColoursAt(sunHeight: number, source?: Look): SkyPalette {
  const colours = hourlySky(Math.sin(sunHeight * Math.PI / 180));
  if (!source) return colours;
  // Fade into the natural sky by deep dusk. Blend the sky directly so moving
  // through blue daylight doesn't clip a saturated red or green sky.
  const amount = lookWeight(sunHeight, source) * Math.max(0, Math.min(1, (sunHeight + 6) / (source.sunHeight + 6)));
  for (const k of SKY_COLOURS) colours[k] = mixColour(colours[k], source[k], amount);
  return colours;
}

export function skyLook(sunHeight: number, name = 'Clear day'): SkyPalette {
  return skyColoursAt(sunHeight, Object.hasOwn(SKIES, name) ? SKIES[name] : undefined);
}

export const HOUR_KEYS = [...CLOUD_KEYS, ...SKY_COLOURS];
export function lookColours(height: number, name = 'Clear day') {
  return { ...cloudLook(height, name), ...skyLook(height, name) };
}

/** Move unedited swatches with the sun, leaving hand-picked colours in place. */
export function setSunHeight(look: Look & { cloudPalette: string }, height: number) {
  const was = lookColours(look.sunHeight, look.cloudPalette), now = lookColours(height, look.cloudPalette);
  for (const k of HOUR_KEYS) if (look[k] === was[k]) look[k] = now[k];
  look.sunHeight = height;
}

// Settings used before each look carried its own skylight. Match all the old
// controls, including custom shadow colours which were independent of the look.
const previous: Record<string, Partial<Look>> = {
  'Clear day': {},
  'Morning mist': { haze: 20, cloudDensity: 0.9, exposureComp: 0.3, gradeContrast: 0.9, gradeSat: 1.11, gradeBright: 1.02 },
  'Golden hour': { haze: 11, gradeSat: 1.17 },
  'Sunset fire': { haze: 11, cloudDensity: 1.3, exposureComp: 0.3, gradeSat: 1.09, gradeBright: 1.02 },
  'Violet dusk': { exposureComp: 0.5, buildingTint: '#b9b4dc', buildingLight: 1, gradeTint: '#8a5cff', gradeTintAmount: 0.08, gradeContrast: 0.93, gradeSat: 1.08, gradeBright: 1.05 },
  'Storm light': { cloudDensity: 2, haze: 16, exposureComp: -0.55, gradeTint: '#4f6f96', gradeTintAmount: 0.2, gradeContrast: 1.07, gradeSat: 0.99 },
  'Dreamscape': { exposureComp: 0.2, gradeTint: '#ff9be0', gradeTintAmount: 0.42, gradeSat: 1.23, gradeContrast: 0.93, gradeBright: 1.01 },
  'Emerald world': { gradeTint: '#40ff80', gradeTintAmount: 0.3, gradeSat: 1.19, gradeContrast: 0.96, gradeBright: 1.02 },
};
const oldGrade: Record<string, [number, number]> = {
  'Morning mist': [0.92, 0.9], 'Storm light': [1.15, 0.8], 'Dreamscape': [0.95, 1.15], 'Emerald world': [1, 1.1],
};

// The first full presets let the pencil wander. Match these three controls
// together with the rest of the preset before updating an existing save.
const oldDrawing: Record<string, Pick<Look, 'edgeWidth' | 'edgeWobble' | 'cloudBounceAmount'>> = {
  'Clear day': { edgeWidth: 2, edgeWobble: 0.3, cloudBounceAmount: 0.5 },
  'Morning mist': { edgeWidth: 1.3, edgeWobble: 0.12, cloudBounceAmount: 0.45 },
  'Golden hour': { edgeWidth: 2.2, edgeWobble: 0.22, cloudBounceAmount: 0.75 },
  'Sunset fire': { edgeWidth: 2.5, edgeWobble: 0.26, cloudBounceAmount: 0.7 },
  'Violet dusk': { edgeWidth: 1.8, edgeWobble: 0.18, cloudBounceAmount: 0.65 },
  'Storm light': { edgeWidth: 2.8, edgeWobble: 0.36, cloudBounceAmount: 0.35 },
  'Dreamscape': { edgeWidth: 1.5, edgeWobble: 0.32, cloudBounceAmount: 0.8 },
  'Emerald world': { edgeWidth: 2.1, edgeWobble: 0.24, cloudBounceAmount: 0.6 },
};

const oldEdgeWidth: Record<string, number> = {
  'Clear day': 2.6, 'Morning mist': 1.8, 'Golden hour': 2.8, 'Sunset fire': 3.1,
  'Violet dusk': 2.3, 'Storm light': 3.4, 'Dreamscape': 2, 'Emerald world': 2.7,
};

const oldShadowStrength: Record<string, number> = {
  'Clear day': 0.62, 'Morning mist': 0.4, 'Golden hour': 0.62, 'Sunset fire': 0.55,
  'Violet dusk': 0.42, 'Storm light': 0.71, 'Dreamscape': 0.46, 'Emerald world': 0.57,
};

// The previous shadow and bounce swatches, for recognising unedited colours
// even if the player has moved the sun or customised the rest of the look.
const oldClouds: Record<string, Pick<Look, 'cloudColDeep' | 'cloudColShade' | 'cloudBounceColour'>> = {
  'Clear day': { cloudColDeep: '#788dc1', cloudColShade: '#abc6e5', cloudBounceColour: '#ffd9b5' },
  'Morning mist': { cloudColDeep: '#869bb9', cloudColShade: '#b6d3de', cloudBounceColour: '#ffc2aa' },
  'Golden hour': { cloudColDeep: '#696fa6', cloudColShade: '#a7b4da', cloudBounceColour: '#ffb886' },
  'Sunset fire': { cloudColDeep: '#584e88', cloudColShade: '#a478a2', cloudBounceColour: '#ff8974' },
  'Violet dusk': { cloudColDeep: '#423e78', cloudColShade: '#796caa', cloudBounceColour: '#ed91ba' },
  'Storm light': { cloudColDeep: '#3f516d', cloudColShade: '#7a9aaa', cloudBounceColour: '#ebbb93' },
  'Dreamscape': { cloudColDeep: '#8772bd', cloudColShade: '#c7b3ed', cloudBounceColour: '#ffa1b1' },
  'Emerald world': { cloudColDeep: '#3d7187', cloudColShade: '#86c4bc', cloudBounceColour: '#ffcc8a' },
};

const previousClear = {
  ...CLEAR, skyGlow: '#fff6db',
  ...pigments('#89a4da', '#b6cef1', '#e4ebf6', '#fff9e6', '#92daff'),
};

export function upgradeLighting(saved: Record<string, unknown>) {
  const matches = (settings: Partial<Look>) => Object.entries(settings).every(([k, v]) => saved[k] === v);
  if (saved.cloudPalette !== undefined) {
    // Supply missing slider defaults before comparing older looks, keeping custom values including zero.
    saved.cloudBounceTexture ??= CLEAR.cloudBounceTexture;
    saved.washWidth ??= CLEAR.washWidth;
    saved.washStrength ??= CLEAR.washStrength;
    saved.localShadowFade ??= CLEAR.localShadowFade;
    saved.matchShadowsToSky ??= CLEAR.matchShadowsToSky;
    saved.shadowSkyBlend ??= CLEAR.shadowSkyBlend;
    saved.lightSkyBlend ??= CLEAR.lightSkyBlend;
    saved.shadowByHeight ??= CLEAR.shadowByHeight;
    const name = saved.cloudPalette;
    saved.skySingle ??= false;
    if (typeof name === 'string' && SKY_COLOURS.some(k => saved[k] === undefined)) {
      const height = typeof saved.sunHeight === 'number' ? saved.sunHeight : SKIES[name]?.sunHeight ?? CLEAR.sunHeight;
      const colours = skyLook(height, name);
      for (const k of SKY_COLOURS) saved[k] ??= colours[k];
    }
    if (typeof name === 'string' && Object.hasOwn(SKIES, name)) {
      const preset = SKIES[name];
      const height = typeof saved.sunHeight === 'number' ? saved.sunHeight : preset.sunHeight;
      if (saved.shadowRev === undefined && saved.shadowStrength === oldShadowStrength[name]) {
        saved.shadowStrength = preset.shadowStrength;
      }
      if (saved.cloudRev === undefined && oldClouds[name]) {
        const before = cloudColoursAt(height, { ...preset, ...oldClouds[name] });
        const after = cloudColoursAt(height, preset);
        for (const k of CLOUD_KEYS) if (saved[k] === before[k]) saved[k] = after[k];
      }
      // Compare at the saved sun height so unedited swatches keep following the sun.
      if (name === 'Clear day' && (saved.cloudRev === undefined || saved.cloudRev === 1)) {
        const before = { ...cloudColoursAt(height, previousClear), ...skyColoursAt(height, previousClear) };
        const after = lookColours(height, name);
        for (const k of HOUR_KEYS) if (saved[k] === before[k]) saved[k] = after[k];
      }
      saved.brushwork ??= preset.brushwork;
      if (matches({ ...preset, ...drawingDefaults }) || matches({ ...preset, ...oldDrawing[name] })) {
        Object.assign(saved, preset);
      }
      if (saved.edgeRev === undefined && saved.edgeWidth === oldEdgeWidth[name]) {
        saved.edgeWidth = preset.edgeWidth;
      }
    }
    return;
  }
  for (const [name, preset] of Object.entries(SKIES)) {
    const { sunHeight, shadowStrength, lightSoftness } = preset;
    if (saved.sunHeight !== sunHeight) continue;
    const old: Partial<Look> = {
      sunHeight, shadowStrength: oldShadowStrength[name], lightSoftness, exposureComp: 0, cloudDensity: 1, haze: 8,
      buildingLight: 1.6, buildingTint: '#fff3e1', gradeContrast: 0.95, gradeSat: 1.22, gradeBright: 1.03,
      gradeTint: '#ffffff', gradeTintAmount: 0, ...hourColours(sunHeight), ...previous[name],
    };
    const fill = { skyFill: 3.2, shadowColour: 1.5, shadowTint: '#a6a8f0', shadowTintAmount: 1, shadowEven: 1 };
    const originalFill = Object.entries(fill).every(([k, v]) => saved[k] === undefined || saved[k] === v);
    const beforeLighting = saved.shadowStrength === undefined && saved.lightSoftness === undefined;
    if (beforeLighting) {
      delete old.shadowStrength;
      delete old.lightSoftness;
      [old.gradeContrast, old.gradeSat] = oldGrade[name] ?? [1, 1];
      old.gradeBright = 1;
    }
    if (originalFill && matches(old)) {
      // A custom pencil, camera resolution or display setting was independent
      // of the old palette. Preserve these choices when loading an old save.
      const edits = Object.entries(drawingDefaults).filter(([k, v]) => saved[k] !== undefined && saved[k] !== v);
      Object.assign(saved, preset, Object.fromEntries(edits.map(([k]) => [k, saved[k]])), { cloudPalette: name });
    } else if (beforeLighting) {
      Object.assign(saved, { shadowStrength, lightSoftness });
    }
    return;
  }
}
