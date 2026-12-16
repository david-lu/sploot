import { BUILDING_DEFAULTS } from './buildingLod';

// Shared links use this order. Append new controls at the end.
// Each entry gives the label, cheaper option, detailed option and help text.
export const QUALITY_CONTROLS = {
  richPaint: ['Paint method', '4 taps', 'Kuwahara', 'Choose the filter used for the paint width in Style.'],
  smaa: ['Edge smoothing', 'MSAA', '+ SMAA', 'Apply a final antialiasing pass. World and cloud geometry keep four samples.'],
  effectAA: ['Effect smoothing', '1 sample', '4 samples', 'Smooth the edges of wisps, rain and combat effects.'],
  cloudMesh: ['Cloud geometry', 'Coarse', 'Fine', 'Use more triangles for cloud contours.'],
  cloudInk: ['Cloud outlines', 'Skip', 'Use style', 'Allow the cloud pencil lines configured in Style.'],
  cloudPaint: ['Cloud brushwork', 'Distant', 'Full', 'Include local pigment, fold washes and feathered edges.'],
  cloudLight: ['Cloud lighting', 'Fast', 'Detailed', 'Take more light samples through the clouds.'],
  hazeLight: ['Haze shadows', '2 samples', '6 samples', 'Resolve thinner shafts of light between buildings.'],
  separateHaze: ['Cloud layers', 'Combined', 'Separate', 'Light the air at both distances where two cloud banks overlap.'],
  distantClouds: ['Cloud sea', '5 steps', '12 steps', 'Trace more steps across the distant clouds.'],
  longBuildings: ['Mesh distances', '35%', '100%', 'Scale automatic building distances. Manual distances stay in metres.'],
  fullEdges: ['Pencil distance', '25%', '100%', 'Use a quarter or all of the line distance selected in Style.'],
  distantRebar: ['Exposed rebar', 'Nearby', 'All meshes', 'Keep metal rods on simplified buildings.'],
  wallFiltering: ['Wall filtering', '2×', '8×', 'Keep texture detail on surfaces seen at a shallow angle.'],
  wallRelief: ['Wall relief', 'Off', 'On', 'Use a normal map to bring out the painted surface.'],
  longProps: ['Rooftop props', '650 m', '1,250 m', 'Distance where rooftop equipment fades out.'],
  propDetail: ['Prop detail', '55–90 m', '90–140 m', 'Range over which equipment changes to its simpler mesh.'],
  plantDetail: ['Plant geometry', 'Adaptive', 'Full', 'Keep detailed flowers and stems throughout the visible range.'],
  longPlants: ['Plant distance', '48 m', '96 m', 'Fade plants and their contact shadows over a longer distance.'],
  denseFish: ['Distant fish', 'Half', 'All', 'Choose how many fish remain visible beyond 145 m from the school boundary.'],
  fishDetail: ['Fish geometry', 'Adaptive', 'Full', 'Keep the close-up mesh on distant fish.'],
  fishLight: ['Fish lighting', 'Adaptive', 'Individual', 'Sample shadows on individual fish even in distant schools.'],
  longWisps: ['Wisp range', 'Reduced', 'Full', 'Reduced halves the wisp distance, with a 900 m minimum unless you set a shorter distance.'],
  wispDetail: ['Wisp geometry', 'Adaptive', 'Full', 'Keep all ribbon segments at a distance.'],
  shawlDetail: ['Shawl surface', 'Coarse', 'Fine', 'Use every row and column of the cloth surface. Physics stays the same.'],
  walrusDetail: ['Walrus geometry', 'Adaptive', 'Full', 'Keep the full mesh in the camera and shadow maps.'],
  npcDetail: ['Animated NPCs', '8 nearest', '16 nearest', 'Other visible characters use simplified figures. Active falls take priority.'],
} as const;

export type QualityKey = keyof typeof QUALITY_CONTROLS;
export type Quality = Record<QualityKey, boolean>;
export const QUALITY_KEYS = Object.keys(QUALITY_CONTROLS) as QualityKey[];
const flags = (value: boolean) => Object.fromEntries(QUALITY_KEYS.map(k => [k, value])) as Quality;
const low = flags(false);
const high = { ...flags(true), fishDetail: false, fishLight: false, walrusDetail: false, npcDetail: false,
  plantDetail: false, longPlants: false, wispDetail: false };

export const QUALITY_PRESETS = {
  Low: low,
  Medium: { ...low, cloudMesh: true, cloudInk: true, hazeLight: true, wallFiltering: true,
    shawlDetail: true, denseFish: true, smaa: true, propDetail: true, longWisps: true },
  High: high,
  Ultra: flags(true),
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

export function validQuality(value: unknown): value is Quality {
  return !!value && typeof value === 'object' && Object.keys(value).length === QUALITY_KEYS.length
    && QUALITY_KEYS.every(k => typeof (value as Quality)[k] === 'boolean');
}
