import { BUILDING_DEFAULTS } from './buildingLod';

const choice = (label: string, low: string, high: string, tip: string) => ({ label, low, high, tip });
const slider = (label: string, min: number, max: number, suffix: string, tip: string, step = 1) =>
  ({ label, min, max, step, suffix, tip });

// Shared links use this order. Append new controls at the end.
// Slider bounds are also the two endpoints used by older on/off settings.
export const QUALITY_CONTROLS = {
  richPaint: choice('Paint method', '4 taps', 'Kuwahara', 'Choose the filter used for the paint width in Style.'),
  smaa: choice('Edge smoothing', 'MSAA', '+ SMAA', 'Apply a final antialiasing pass. World and cloud geometry keep four samples.'),
  effectAA: slider('Effect smoothing', 1, 4, ' samples', 'Use 1 or 4 samples per pixel for wisps, rain and combat effects.', 3),
  cloudMesh: choice('Cloud geometry', 'Coarse', 'Fine', 'Use more triangles for cloud contours.'),
  cloudInk: choice('Cloud outlines', 'Skip', 'Use style', 'Allow the cloud pencil lines configured in Style.'),
  cloudPaint: choice('Cloud brushwork', 'Distant', 'Full', 'Include local pigment, fold washes and feathered edges.'),
  cloudLight: choice('Cloud lighting', 'Fast', 'Detailed', 'Take more light samples through the clouds.'),
  hazeLight: slider('Haze shadows', 2, 6, ' samples', 'Resolve thinner shafts of light between buildings.'),
  separateHaze: choice('Cloud layers', 'Combined', 'Separate', 'Light the air at both distances where two cloud banks overlap.'),
  distantClouds: slider('Cloud sea', 5, 12, ' steps', 'Trace more steps across the distant clouds.'),
  longBuildings: slider('Mesh distances', 35, 100, '%', 'Scale automatic building distances. Manual distances stay in metres.'),
  fullEdges: slider('Pencil distance', 25, 100, '%', 'Scale the line distance selected in Style.'),
  distantRebar: choice('Exposed rebar', 'Nearby', 'All meshes', 'Keep metal rods on simplified buildings.'),
  wallFiltering: slider('Wall filtering', 2, 8, '×', 'Keep texture detail on surfaces seen at a shallow angle.'),
  wallRelief: choice('Wall relief', 'Off', 'On', 'Use a normal map to bring out the painted surface.'),
  longProps: slider('Rooftop props', 650, 1250, ' m', 'Distance where rooftop equipment fades out.'),
  propDetail: slider('Prop detail', 90, 140, ' m', 'Distance where rooftop equipment finishes switching to its simpler mesh. The fade starts at 55 to 90 m.'),
  plantDetail: choice('Plant geometry', 'Adaptive', 'Full', 'Keep detailed flowers and stems throughout the visible range.'),
  longPlants: slider('Plant distance', 48, 96, ' m', 'Fade plants and their contact shadows over this distance.'),
  denseFish: slider('Distant fish', 50, 100, '%', 'Share of fish visible beyond 145 m from the school boundary.'),
  fishDetail: choice('Fish geometry', 'Adaptive', 'Full', 'Keep the close-up mesh on distant fish.'),
  fishLight: choice('Fish lighting', 'Adaptive', 'Individual', 'Sample shadows on individual fish even in distant schools.'),
  longWisps: slider('Wisp range', 50, 100, '%', 'Scale Wisp distance, with a 900 m minimum unless you set a shorter distance.'),
  wispDetail: choice('Wisp geometry', 'Adaptive', 'Full', 'Keep all ribbon segments at a distance.'),
  shawlDetail: choice('Shawl surface', 'Coarse', 'Fine', 'Use every row and column of the cloth surface. Physics stays the same.'),
  walrusDetail: choice('Walrus geometry', 'Adaptive', 'Full', 'Keep the full mesh in the camera and shadow maps.'),
  npcDetail: slider('Animated NPCs', 8, 16, ' nearest', 'Other visible characters use simplified figures. Active falls take priority.'),
  fullShading: choice('WebGPU materials', 'Performance', 'Detailed', 'Use detailed building and rooftop paint, normal maps and local shading.'),
  perPixelAir: choice('WebGPU atmosphere', 'Cached', 'Per pixel', 'Cached shares light on a 3D grid, shades fewer cloud vertices, simplifies shadows and brushwork, and skips screen-space occlusion. Both modes keep display resolution.'),
};

export type QualityKey = keyof typeof QUALITY_CONTROLS;
export type Quality = { [K in QualityKey]: typeof QUALITY_CONTROLS[K] extends ReturnType<typeof slider> ? number : boolean };
export const QUALITY_KEYS = Object.keys(QUALITY_CONTROLS) as QualityKey[];

function endpoint(key: QualityKey, high: boolean) {
  const control = QUALITY_CONTROLS[key];
  return 'min' in control ? (high ? control.max : control.min) : high;
}
const endpoints = (high: boolean) => Object.fromEntries(QUALITY_KEYS.map(k => [k, endpoint(k, high)])) as Quality;
const low = endpoints(false), ultra = endpoints(true);

export const QUALITY_PRESETS = {
  Low: low,
  Medium: { ...low, fullShading: true, perPixelAir: true, cloudMesh: true, cloudInk: true, hazeLight: ultra.hazeLight, wallFiltering: ultra.wallFiltering,
    shawlDetail: true, denseFish: ultra.denseFish, smaa: true, propDetail: ultra.propDetail, longWisps: ultra.longWisps },
  High: { ...ultra, perPixelAir: false, fullEdges: 50, longBuildings: 50, distantRebar: false, wallFiltering: 4,
    fishDetail: false, fishLight: false, walrusDetail: false, npcDetail: low.npcDetail,
    plantDetail: false, longPlants: low.longPlants, wispDetail: false },
  Ultra: ultra,
} satisfies Record<string, Quality>;
export type QualityPreset = keyof typeof QUALITY_PRESETS;
export const QUALITY_NAMES = Object.keys(QUALITY_PRESETS) as QualityPreset[];

// These controls historically lived in the look. Keep the wire format
// compatible, but leave the local values alone when selecting a style.
export const QUALITY_LABELS = {
  draw: 'Draw distance', detail: 'Building detail', wispDraw: 'Wisp distance', shadowReach: 'Shadow reach',
  sharp: 'Sharpness', cloudSharp: 'Native cloud resolution',
};
const QUALITY_LOOK_KEYS = Object.keys(QUALITY_LABELS) as (keyof typeof QUALITY_LABELS)[];
export function keepQuality<T extends Record<keyof typeof QUALITY_LABELS, unknown>>(source: T) {
  return Object.fromEntries(QUALITY_LOOK_KEYS.map(k => [k, source[k]])) as Pick<T, keyof typeof QUALITY_LABELS>;
}

export const QUALITY_RANGES = { draw: 7000, detail: 1, wispDraw: 2500, shadowReach: 1000 };
// Kept outside the ordered flags so old quality links still decode.
export const MAX_NEAR_CLOUD_RANGE = 2000;
export const NEAR_CLOUD_DEFAULTS: Record<QualityPreset, number> = { Low: 0, Medium: 2000, High: 0, Ultra: 0 };
export function validNearCloudRange(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_NEAR_CLOUD_RANGE;
}
type Settings = typeof BUILDING_DEFAULTS & typeof QUALITY_RANGES & { quality: Quality; nearCloudRange: number };

export function applyQuality(o: Settings, name: QualityPreset) {
  Object.assign(o, QUALITY_RANGES, BUILDING_DEFAULTS);
  if (name === 'Ultra') o.buildingReduction = 'Off';
  o.nearCloudRange = NEAR_CLOUD_DEFAULTS[name];
  o.quality = { ...QUALITY_PRESETS[name] };
}

export function currentQuality(o: Settings) {
  if (o.simplifyAt || o.lowPolyAt || Object.entries(QUALITY_RANGES).some(([k, v]) => o[k as keyof typeof QUALITY_RANGES] !== v)) return '';
  return QUALITY_NAMES.find(name =>
    o.nearCloudRange === NEAR_CLOUD_DEFAULTS[name]
    && o.buildingReduction === (name === 'Ultra' ? 'Off' : BUILDING_DEFAULTS.buildingReduction)
    && QUALITY_KEYS.every(k => o.quality[k] === QUALITY_PRESETS[name][k])) ?? '';
}

// Old files, saved settings and unpacked links stored every control as a flag.
export function readQuality(value: unknown): Quality | null {
  if (!value || typeof value !== 'object') return null;
  // The original WebGPU setting selected both materials and atmosphere.
  const lighting = Object.hasOwn(value, 'fullShading') ? value : { ...value, fullShading: true };
  const current = Object.hasOwn(lighting, 'perPixelAir') ? lighting : { ...lighting, perPixelAir: (lighting as Quality).fullShading };
  if (Object.keys(current).length !== QUALITY_KEYS.length) return null;
  const fields = current as Record<QualityKey, unknown>;
  if (QUALITY_KEYS.every(k => typeof fields[k] === 'boolean')) {
    return Object.fromEntries(QUALITY_KEYS.map(k => [k, endpoint(k, fields[k] === true)])) as Quality;
  }
  for (const key of QUALITY_KEYS) {
    const control = QUALITY_CONTROLS[key], v = fields[key];
    if ('min' in control) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < control.min || v > control.max || (v - control.min) % control.step) return null;
    } else if (typeof v !== 'boolean') return null;
  }
  return current as Quality;
}
