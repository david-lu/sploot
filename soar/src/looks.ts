import { paintedCards } from './paintsky';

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
  sunTurn: 0, shadows: true, shadowReach: 1000, arrows: false, wispDraw: 2500, outlines: false,
};

export const CLEAR = {
  ...drawingDefaults,
  edgeWidth: 2.6, edgeWobble: 0, cloudBounceAmount: 1, cloudBounceTexture: 0,
  sunHeight: 60, shadowStrength: 0.62, lightSoftness: 0.56, exposureComp: 0, cloudDensity: 1, haze: 7,
  buildingLight: 1.65, buildingTint: '#fff1da',
  skyFill: 3.2, shadowColour: 1.4, shadowTint: '#96b6f6', shadowTintAmount: 0.75, shadowEven: 0.8,
  gradeContrast: 0.98, gradeSat: 1.15, gradeBright: 1.02, gradeTint: '#ffffff', gradeTintAmount: 0,
  ...pigments('#788dc1', '#abc6e5', '#e4ebf6', '#fff9e6', '#ffd9b5'),
};
export type Look = typeof CLEAR;

export const SKIES: Record<string, Look> = {
  'Clear day': CLEAR,
  'Morning mist': {
    ...CLEAR, sunHeight: 12, shadowStrength: 0.4, lightSoftness: 0.73, haze: 16, cloudDensity: 0.9, exposureComp: 0.25,
    skyFill: 3.7, shadowColour: 1.1, shadowTint: '#99bfdd', shadowTintAmount: 0.7, shadowEven: 0.9,
    buildingTint: '#ffeddc', gradeContrast: 0.93, gradeSat: 1.06,
    edgeWidth: 1.8, edgeSketch: 0.6, edgeReach: 190,
    buildingSat: 0.4, ao: 0.7, paintFilter: 3, hazeShadows: 1.35,
    cloudOutlineWidth: 1.2, cloudOutlineGrain: 0.3, cloudStrokes: 7, cloudStrokeSoft: 0.95,
    cloudEdgeSoft: 0.85, cloudBrushSoft: 1.85, cloudAOAmount: 0.35, cloudBounceAmount: 0.8,
    ...pigments('#869bb9', '#b6d3de', '#f7e4d6', '#fff6dc', '#ffc2aa'),
  },
  'Golden hour': {
    ...CLEAR, sunHeight: 8, shadowStrength: 0.62, lightSoftness: 0.49, haze: 8.5,
    skyFill: 3, shadowColour: 1.35, shadowTint: '#909fe0', shadowTintAmount: 0.85, shadowEven: 0.7,
    buildingTint: '#ffe6cb', gradeContrast: 1, gradeSat: 1.13,
    edgeWidth: 2.8, edgeSketch: 0.9, edgeReach: 360,
    buildingSat: 0.65, ao: 1.1, aoRadius: 2.5, hazeShadows: 0.85,
    cloudOutlineWidth: 1.8, cloudOutlineGrain: 0.55, cloudStrokes: 6, cloudStrokeSoft: 0.5,
    cloudEdgeSoft: 0.5, cloudBrushAmount: 0.55, cloudBrushSoft: 1.3, cloudBounceAmount: 1.05,
    ...pigments('#696fa6', '#a7b4da', '#f9d49a', '#fff0bd', '#ffb886'),
  },
  'Sunset fire': {
    ...CLEAR, sunHeight: 2, shadowStrength: 0.55, lightSoftness: 0.54, haze: 8, cloudDensity: 1.15, exposureComp: 0.1,
    skyFill: 2.85, shadowColour: 1.2, shadowTint: '#887dbc', shadowTintAmount: 0.9, shadowEven: 0.8,
    buildingTint: '#ffd7c0', gradeContrast: 1.02, gradeSat: 1.12, gradeBright: 1,
    edgeWidth: 3.1, edgeSketch: 1.1, edgeReach: 320,
    buildingSat: 0.5, ao: 1.05, hazeShadows: 0.8, paintFrom: 35,
    cloudOutlineWidth: 2.2, cloudLineDark: 0.05, cloudOutlineGrain: 0.65, cloudStrokes: 7, cloudStrokeSoft: 0.45,
    cloudBrushAmount: 0.6, cloudBrushSoft: 1.15, cloudBounceAmount: 0.95, cloudBillows: 1.1,
    ...pigments('#584e88', '#a478a2', '#ff986b', '#ffe59b', '#ff8974'),
  },
  'Violet dusk': {
    ...CLEAR, sunHeight: -3, shadowStrength: 0.42, lightSoftness: 0.64, exposureComp: 0.4, buildingTint: '#cec3ed', buildingLight: 1.1,
    skyFill: 3.35, shadowColour: 1.15, shadowTint: '#8882e1', shadowTintAmount: 0.8, shadowEven: 0.85,
    gradeTint: '#997cff', gradeTintAmount: 0.1, gradeContrast: 0.97, gradeSat: 1.1,
    edgeWidth: 2.3, edgeSketch: 0.8, edgeReach: 240,
    buildingSat: 0.45, ao: 0.85, paintFilter: 3, hazeShadows: 1.15,
    cloudOutlineWidth: 1.6, cloudLineDark: 0.05, cloudOutlineGrain: 0.4, cloudStrokes: 6, cloudStrokeSoft: 0.8,
    cloudEdgeSoft: 0.7, cloudBrushSoft: 1.7, cloudAOAmount: 0.45, cloudBounceAmount: 0.9,
    ...pigments('#423e78', '#796caa', '#d68fae', '#ffb69a', '#ed91ba'),
  },
  'Storm light': {
    ...CLEAR, sunHeight: 25, shadowStrength: 0.71, lightSoftness: 0.42, cloudDensity: 1.75, haze: 12, exposureComp: -0.45,
    skyFill: 2.8, shadowColour: 1.15, shadowTint: '#7398b8', shadowTintAmount: 0.75, shadowEven: 0.65,
    buildingTint: '#e3e6db', gradeTint: '#456984', gradeTintAmount: 0.24, gradeContrast: 1.06, gradeSat: 0.94, gradeBright: 1,
    edgeWidth: 3.4, edgeSketch: 1.35, edgeReach: 380,
    buildingSat: 0.35, ao: 1.25, aoRadius: 3, paintFilter: 2, hazeShadows: 0.7,
    cloudOutlineWidth: 2.4, cloudLineDark: 0.1, cloudOutlineGrain: 0.75, cloudStrokes: 7.5, cloudStrokeSoft: 0.4,
    cloudEdgeSoft: 0.45, cloudBrushAmount: 0.65, cloudBrushSoft: 1, cloudBillows: 1.2,
    cloudAOAmount: 0.75, cloudBounceAmount: 0.8,
    ...pigments('#3f516d', '#7a9aaa', '#c5d4cd', '#fff1c2', '#ebbb93'),
  },
  'Dreamscape': {
    ...CLEAR, sunHeight: 18, shadowStrength: 0.46, lightSoftness: 0.62, exposureComp: 0.15,
    skyFill: 3.55, shadowColour: 1.15, shadowTint: '#ac89df', shadowTintAmount: 0.85, shadowEven: 0.9,
    buildingTint: '#ffdfeb', gradeTint: '#ff99ea', gradeTintAmount: 0.28, gradeSat: 1.15, gradeContrast: 0.96, gradeBright: 1.01,
    edgeWidth: 2, edgeSketch: 1.2, edgeReach: 260,
    buildingSat: 0.6, ao: 0.75, paintFilter: 3.5, paintFrom: 30, hazeShadows: 1.25,
    cloudOutlineWidth: 1.4, cloudOutlineGrain: 0.4, cloudStrokes: 8, cloudStrokeSoft: 0.9,
    cloudEdgeSoft: 0.8, cloudBrushAmount: 0.5, cloudBrushSoft: 1.8, cloudBounceAmount: 0.95,
    ...pigments('#8772bd', '#c7b3ed', '#ffdae2', '#fff4bf', '#ffa1b1'),
  },
  'Emerald world': {
    ...CLEAR, sunHeight: 16, shadowStrength: 0.57, lightSoftness: 0.53,
    skyFill: 3.1, shadowColour: 1.25, shadowTint: '#63b8b9', shadowTintAmount: 0.85, shadowEven: 0.75,
    buildingTint: '#fff1cc', gradeTint: '#55efa5', gradeTintAmount: 0.25, gradeSat: 1.13, gradeContrast: 0.99,
    edgeWidth: 2.7, edgeSketch: 1.05, edgeReach: 340,
    buildingSat: 0.7, ao: 1.1, paintFrom: 40, hazeShadows: 0.95,
    cloudOutlineWidth: 1.9, cloudLineDark: 0.05, cloudOutlineGrain: 0.6, cloudStrokes: 5.5, cloudStrokeSoft: 0.55,
    cloudEdgeSoft: 0.55, cloudBrushAmount: 0.5, cloudBrushSoft: 1.35, cloudBounceAmount: 0.9,
    ...pigments('#3d7187', '#86c4bc', '#d6f0cb', '#fff5c7', '#ffcc8a'),
  },
};

// Follow the change in the painted sky from the chosen look's hour. Keep the
// original pigments at that hour, and let the natural palette take over by night.
export function cloudLook(sunHeight: number, name = 'Clear day') {
  const colours = hourColours(sunHeight);
  const source = SKIES[name];
  if (!source) return colours;
  const base = hourColours(source.sunHeight);
  const amount = Math.exp(-Math.pow((sunHeight - source.sunHeight) / (source.sunHeight > 30 ? 42 : 14), 2));
  const channel = (c: string, i: number) => parseInt(c.slice(i, i + 2), 16);
  for (const k of CLOUD_KEYS) {
    colours[k] = '#' + [1, 3, 5].map(i => {
      const v = channel(colours[k], i) + amount * (channel(source[k], i) - channel(base[k], i));
      return Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0');
    }).join('');
  }
  return colours;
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

export function upgradeLighting(saved: Record<string, unknown>) {
  const matches = (settings: Partial<Look>) => Object.entries(settings).every(([k, v]) => saved[k] === v);
  if (saved.cloudPalette !== undefined) {
    // Older looks predate the slider. Supply its default before comparing all the controls.
    saved.cloudBounceTexture ??= CLEAR.cloudBounceTexture;
    const name = saved.cloudPalette;
    if (typeof name === 'string' && Object.hasOwn(SKIES, name)) {
      const preset = SKIES[name];
      if (matches({ ...preset, ...drawingDefaults }) || matches({ ...preset, ...oldDrawing[name] })) {
        Object.assign(saved, preset);
      }
    }
    return;
  }
  for (const [name, preset] of Object.entries(SKIES)) {
    const { sunHeight, shadowStrength, lightSoftness } = preset;
    if (saved.sunHeight !== sunHeight) continue;
    const old: Partial<Look> = {
      sunHeight, shadowStrength, lightSoftness, exposureComp: 0, cloudDensity: 1, haze: 8,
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
