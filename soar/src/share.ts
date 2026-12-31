import { keepQuality, NEAR_CLOUD_DEFAULTS, QUALITY_KEYS, QUALITY_PRESETS, readQuality, validNearCloudRange, type Quality } from './quality';
import { decodeLook, diff, encodeLook, readSettings, settingsJson } from '../../demo/share';
import { validCloudGradient, type CloudGradient, type GradientSettings } from './cloudGradient';
import {
  ENVIRONMENT_FIELDS, ENVIRONMENT_LIGHT, SURFACE_SHADOW_FIELDS, SURFACE_SHADOWS, validEnvironmentField, validShadowField,
  type EnvironmentLight,
} from './environmentLight';
import type { ViewHaze } from './haze';
import { CLEAR, copyViewHaze, validViewHaze, type Look } from './looks';
import { PIGMENTS, WALL_MODES } from './wallAO';
import { validSkyStops, type SkyStop } from './skyGradient';
import { validAmbientSound, type AmbientSound } from './sound';
import { BUILDING_DEFAULTS, validLodDistance, validReduction } from './buildingLod';

export const PERSONAL = {
  ...BUILDING_DEFAULTS, nearCloudRange: NEAR_CLOUD_DEFAULTS.Medium, quality: QUALITY_PRESETS.Medium as Quality,
  sick: false, steerWithCamera: true, help: true, anim: false, hud: true, fps: false, where: false,
  diveStrength: 1, flareStrength: 1,
  fov: 62, adaptiveSharpness: true, sound: true, volume: 0.8, ambientSound: 'Auto' as AmbientSound, shake: true,
};

export const PITCH_RANGE = { min: 0.25, max: 1.5 };
export function validPitchStrength(value: unknown): value is number {
  return typeof value === 'number' && value >= PITCH_RANGE.min && value <= PITCH_RANGE.max;
}

type PictureSettings = Look & {
  cloudPalette: string;
  skyToward: SkyStop[] | null;
  skyAway: SkyStop[] | null;
  skyFlat: string | null;
  cloudGradient: CloudGradient | null;
  cloudBounceGradient: CloudGradient | null;
  awayGradients: GradientSettings;
  awayHaze: ViewHaze;
};
export type Options = PictureSettings & typeof PERSONAL;
type NumericLookKey = { [K in keyof Look]: Look[K] extends number ? K : never }[keyof Look];
export type InRange = (key: NumericLookKey, value: number) => boolean;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const colour = (v: unknown): v is string => typeof v === 'string' && /^#[a-f0-9]{6}$/i.test(v);
const gradients = (g: GradientSettings) => ({
  cloudGradient: g.cloudGradient ?? null, cloudBounceGradient: g.cloudBounceGradient ?? null,
});

// Frozen wire order. Sending the values alone saves over 1,000 URL characters.
// Never reorder these when a preset changes. Files use the full field names.
const LINK_FIELDS_V1 = [
  'draw', 'detail', 'sharp', 'cloudSharp', 'paintedWalls', 'gardens', 'paintFilter', 'paintFrom', 'washWidth',
  'washStrength', 'edges', 'edgeDebug', 'edgeWidth', 'edgeWobble', 'edgeSketch', 'edgeReach', 'autoExposure',
  'manualExposure', 'exposureComp', 'bloomOn', 'bloom', 'punch', 'ao', 'aoRadius', 'glare', 'glareBloom',
  'glareWash', 'glareGhosts', 'gradeBright', 'gradeTint', 'gradeTintAmount', 'shadows', 'shadowReach',
  'localShadowOpacity', 'matchShadowsToSky', 'shadowByHeight', 'skySingle', 'cloudHazeOn', 'skyHazeMix', 'arrows',
  'wispDraw', 'distantWisps', 'cloudBlend', 'cloudBillows', 'cloudLitNoise', 'cloudTextureStrength',
  'cloudTextureSize', 'hazeHeightDropOff', 'hazeHalfHeight', 'cloudWatercolour', 'cloudEdgeWash', 'cloudBleed',
  'cloudBleedJitter', 'cloudFoldWash', 'cloudEdgeTextureSize', 'cloudEdgeSizeJitter', 'cloudEdgeBlur',
  'cloudEdgeBlurJitter', 'cloudWashVariation', 'shadowBrush', 'shadowBrushAmount', 'shadowBrushSize',
  'shadowBrushSoft', 'shadowBrushVariation', 'wallAO', 'wallStrength', 'wallReach', 'wallBrush', 'wallBrushSize',
  'wallPigment', 'cloudStrokes', 'cloudStrokeSoft', 'cloudBands', 'cloudEdgeSoft', 'cloudDryLight',
  'cloudSpecularOn', 'cloudSpecular', 'cloudLine', 'cloudOutlineWidth', 'cloudOutlineByDist', 'cloudLineDark',
  'cloudOutlineGrain', 'cloudBrush', 'cloudBrushAmount', 'cloudBrushSoft', 'cloudHighlightSoftness',
  'cloudAwaySoftness', 'cloudAO', 'cloudAOAmount', 'cloudBounce', 'cloudBounceAmount', 'cloudBounceTexture',
  'sunHeight', 'sunTurn', 'sunSize', 'sunGlow', 'sunSpread', 'horizonScale', 'directionalSky', 'directionalHaze',
  'skyZenith', 'skyMid', 'skyHorizon', 'skyGlow', 'skyAnti', 'skySun', 'sunlightColour', 'sunlightMix',
  'ambientBounceColour', 'ambientBounceMix', 'sunIntensity', 'distantSunlight', 'buildingSpecular',
  'buildingBounce', 'skyFill', 'lightSoftness', 'shadowStrength', 'cloudShadowStrength', 'cloudShadeMix',
  'shadowEven', 'localShadowDepth', 'localShadowStart', 'localShadowFade', 'lightSkyBlend', 'lightSkyFade',
  'skyShadowDarkenFactor', 'skyShadowContrast', 'skyShadowFill', 'buildingTint', 'buildingLight', 'buildingSat',
  'gradeContrast', 'gradeSat', 'directionalBuildings', 'buildingAwayLit', 'buildingAwayShade',
  'buildingAwaySunlight', 'buildingAwayBounce', 'buildingAwaySpecular', 'windowDepth', 'buildingAwayWindowDepth',
  'windowFadeDistance', 'haze', 'hazeShadows', 'hazeLiftLimit', 'hazeHighlightFade', 'hazeProfile',
  'cloudHazeHeight', 'cloudHazeFalloff', 'cloudHazeNear', 'cloudHazeFar', 'cloudHazeNearStrength',
  'cloudHazeFarStrength', 'cloudHazeTint', 'cloudHazeTintAmount', 'brushwork', 'cloudDensity',
  'directionalClouds', 'cloudHalfToneWidth', 'cloudSkylight', 'cloudShadowSoftness', 'distantCloudContrast',
  'cloudFadeDistance', 'cloudAwayDeep', 'cloudAwayShade', 'cloudAwayMid', 'cloudAwayLit', 'cloudAwayBounce',
  'cloudColDeep', 'cloudColShade', 'cloudColMid', 'cloudColLit', 'cloudBounceColour',
] as const satisfies readonly (keyof Look)[];
const WEATHER_FIELDS = [...LINK_FIELDS_V1, 'rain', 'wetness'] as const;
const LIGHTING_FIELDS = ['specularity', 'upperAtmosphere', 'upperAltitude'] as const;
const LIT_FIELDS = [...WEATHER_FIELDS, ...LIGHTING_FIELDS] as const;
const FACADE_FIELDS = [...LIT_FIELDS, 'facadeContrast'] as const;
const EDGE_FIELDS = [...FACADE_FIELDS, 'edgeOpacity'] as const;
const PLANT_FIELDS = [...EDGE_FIELDS, 'plantShadows'] as const;
const ROUNDNESS_FIELDS = [...PLANT_FIELDS, 'cloudRoundness'] as const;
const COLOUR_STROKE_FIELDS = ['cloudColourStrokes', 'cloudColourOpacity'] as const;
const STROKE_FIELDS = [...ROUNDNESS_FIELDS, ...COLOUR_STROKE_FIELDS] as const;
const GROUND_HAZE_FIELDS = ['groundHaze', 'groundHazeStart', 'groundHazeCeiling'] as const;
const LINK_FIELDS = [...STROKE_FIELDS, ...GROUND_HAZE_FIELDS] as const;
const ENVIRONMENT_LINK_FIELDS = [...LINK_FIELDS, ...ENVIRONMENT_FIELDS] as const;
const SHADOW_LINK_FIELDS = [...ENVIRONMENT_LINK_FIELDS, ...SURFACE_SHADOW_FIELDS] as const;

// Only the settings themselves travel. The editor's restore history, storage
// metadata and unrelated debug fields all stay on the sender's device.
function snapshot(o: Options, personal: boolean) {
  const take = <T extends object>(source: T, template: T) => Object.fromEntries(
    (Object.keys(template) as (keyof T)[]).filter(k => k !== 'customHaze').map(k => [k, source[k]]));
  const look = take(o, CLEAR);
  // Older links require these fields. Keep the sender's device settings
  // private when sharing style alone, including the display pixel ratio.
  if (!personal) Object.assign(look, keepQuality(CLEAR), { sharp: 1 });
  return {
    cloudPalette: o.cloudPalette,
    look,
    skyToward: o.skyToward, skyAway: o.skyAway, skyFlat: o.skyFlat,
    ...gradients(o), awayGradients: gradients(o.awayGradients),
    awayHaze: take(o.awayHaze, copyViewHaze(o)),
    personal: personal ? take(o, PERSONAL) : undefined,
  };
}

export const MAX_SETTINGS_BYTES = 128 * 1024;
export function settingsFile(o: Options, personal: boolean) {
  return settingsJson({ soar: snapshot(o, personal) });
}
export async function settingsCode(o: Options, personal: boolean) {
  const state = snapshot(o, personal);
  const keys = SURFACE_SHADOW_FIELDS.some(k => o[k] !== CLEAR[k]) ? SHADOW_LINK_FIELDS
    : ENVIRONMENT_FIELDS.some(k => o[k] !== CLEAR[k]) ? ENVIRONMENT_LINK_FIELDS
    : GROUND_HAZE_FIELDS.some(k => o[k] !== CLEAR[k]) ? LINK_FIELDS
    : COLOUR_STROKE_FIELDS.some(k => o[k] !== CLEAR[k]) ? STROKE_FIELDS
    : o.cloudRoundness !== CLEAR.cloudRoundness ? ROUNDNESS_FIELDS
    : o.plantShadows ? PLANT_FIELDS
    : o.edgeOpacity !== 0.5 ? EDGE_FIELDS
    : o.facadeContrast !== CLEAR.facadeContrast ? FACADE_FIELDS
    : LIGHTING_FIELDS.some(k => o[k] !== CLEAR[k]) ? LIT_FIELDS
    : o.rain || o.wetness ? WEATHER_FIELDS : LINK_FIELDS_V1;
  // Keep compact flag links for the original endpoints. Intermediate
  // settings carry the actual values in that same order.
  const q = o.quality;
  const quality = QUALITY_KEYS.every(k => q[k] === QUALITY_PRESETS.Low[k] || q[k] === QUALITY_PRESETS.Ultra[k])
    ? QUALITY_KEYS.map(k => Number(q[k] === QUALITY_PRESETS.Ultra[k])).join('')
    : QUALITY_KEYS.map(k => q[k]);
  const personalFields = state.personal && { ...state.personal, quality };
  const packed = { ...state, personal: personalFields, look: keys.map(k => state.look[k]) };
  return encodeLook({ soar: diff(packed, null) });
}

function restore(data: Record<string, unknown> | null, inRange: InRange) {
  // Invalid nested input can also fail while cloning or validating a curve.
  // A malformed link must never stop the game from starting.
  try { return readSnapshot(data, inRange); } catch { return null; }
}

function readSnapshot(data: Record<string, unknown> | null, inRange: InRange) {
  if (data?.v !== 1 || !record(data.soar)) return null;
  const s = data.soar;
  if (typeof s.cloudPalette !== 'string' || s.cloudPalette.length > 80 ||
      !record(s.look) || !record(s.awayHaze) || !record(s.awayGradients)) return null;
  const look = structuredClone(CLEAR);
  const readFields = (target: Look | ViewHaze, fields: Record<string, unknown>) => {
    if (Object.keys(target).some(k => k !== 'customHaze' && !Object.hasOwn(fields, k))) return false;
    for (const [key, value] of Object.entries(fields)) {
      if (!Object.hasOwn(target, key) || key === 'customHaze') return false;
      const k = key as keyof Look;
      if (Object.hasOwn(ENVIRONMENT_LIGHT, k)) {
        if (!validEnvironmentField(k as keyof EnvironmentLight, value)) return false;
      } else if (Object.hasOwn(SURFACE_SHADOWS, k)) {
        if (!validShadowField(k as keyof typeof SURFACE_SHADOWS, value)) return false;
      } else if (k !== 'hazeProfile') {
        const example = CLEAR[k];
        if (typeof value !== typeof example ||
            (typeof value === 'number' && (!Number.isFinite(value) || !inRange(k as NumericLookKey, value))) ||
            (typeof value === 'string' && !(k === 'wallAO' ? WALL_MODES.includes(value)
              : k === 'wallPigment' ? Object.hasOwn(PIGMENTS, value) : colour(value)))) return false;
      }
      Object.assign(target, { [key]: value });
    }
    return true;
  };
  // Fill only whole groups absent from older files and links. A partially
  // missing group still fails validation.
  if (!('rain' in s.look) && !('wetness' in s.look)) Object.assign(s.look, { rain: 0, wetness: 0 });
  const fields = s.look;
  if (!('facadeContrast' in fields)) fields.facadeContrast = CLEAR.facadeContrast;
  // Older links omitted the original half-opacity pencil.
  if (!('edgeOpacity' in fields)) fields.edgeOpacity = 0.5;
  if (!('plantShadows' in fields)) fields.plantShadows = CLEAR.plantShadows;
  if (!('cloudRoundness' in fields)) fields.cloudRoundness = CLEAR.cloudRoundness;
  for (const group of [SURFACE_SHADOW_FIELDS, ENVIRONMENT_FIELDS, GROUND_HAZE_FIELDS, COLOUR_STROKE_FIELDS, LIGHTING_FIELDS]) {
    if (group.every(k => !(k in fields))) {
      for (const k of group) fields[k] = CLEAR[k];
    }
  }
  if (!readFields(look, s.look) || look.shadowFadeEnd - look.shadowFadeStart < 20) return null;
  const awayHaze = copyViewHaze(look);
  if (!validViewHaze(awayHaze) || !readFields(awayHaze, s.awayHaze) || !validViewHaze(awayHaze)) return null;
  const { skyToward, skyAway, skyFlat } = s;
  if ((skyToward !== null && !validSkyStops(skyToward)) || (skyAway !== null && !validSkyStops(skyAway)) ||
      (skyFlat !== null && !colour(skyFlat))) return null;
  const valid = (value: unknown): value is CloudGradient | null => value === null || validCloudGradient(value);
  const { cloudGradient, cloudBounceGradient } = s;
  const away = s.awayGradients;
  if (!valid(cloudGradient) || !valid(cloudBounceGradient) || !valid(away.cloudGradient) || !valid(away.cloudBounceGradient)) return null;
  const personal: Partial<typeof PERSONAL> = {};
  if (s.personal !== undefined) {
    if (!record(s.personal)) return null;
    const legacy = s.personal.performanceMode;
    if (legacy !== undefined) {
      if (typeof legacy !== 'boolean') return null;
      personal.quality = legacy ? QUALITY_PRESETS.Low : QUALITY_PRESETS.High;
    }
    for (const k of Object.keys(PERSONAL) as (keyof typeof PERSONAL)[]) {
      const value = s.personal[k];
      // Leave personal choices alone when a link predates the control.
      if (value === undefined && (Object.hasOwn(BUILDING_DEFAULTS, k) || k === 'quality' || k === 'nearCloudRange'
          || k === 'ambientSound' || k === 'diveStrength' || k === 'flareStrength')) continue;
      if (k === 'quality') {
        const quality = readQuality(value);
        if (!quality) return null;
        personal.quality = quality;
        continue;
      } else if (k === 'nearCloudRange') {
        if (!validNearCloudRange(value)) return null;
      } else if (k === 'buildingReduction') {
        if (!validReduction(value)) return null;
      } else if (k === 'simplifyAt' || k === 'lowPolyAt') {
        if (!validLodDistance(value, k)) return null;
      } else if (k === 'ambientSound') {
        if (!validAmbientSound(value)) return null;
      } else if (k === 'diveStrength' || k === 'flareStrength') {
        if (!validPitchStrength(value)) return null;
      } else if (typeof value !== typeof PERSONAL[k] || (typeof value === 'number' &&
          (!Number.isFinite(value) || (k === 'fov' ? value < 45 || value > 90 : value < 0 || value > 1)))) return null;
      Object.assign(personal, { [k]: value });
    }
  }
  return {
    ...look, ...personal, cloudPalette: s.cloudPalette, skyToward, skyAway, skyFlat,
    cloudGradient, cloudBounceGradient, awayGradients: gradients(away), awayHaze,
  } satisfies PictureSettings & Partial<typeof PERSONAL>;
}

export function openSettingsFile(text: string, inRange: InRange) {
  return text.length > MAX_SETTINGS_BYTES ? null : restore(readSettings(text), inRange);
}
export async function openSettingsCode(code: string, inRange: InRange) {
  if (code.length > (code.startsWith('j') ? MAX_SETTINGS_BYTES * 2 : 16384)) return null;
  const data = await decodeLook(code);
  if (!record(data?.soar)) return null;
  const personal = data.soar.personal;
  if (record(personal) && typeof personal.quality === 'string') {
    const bits = personal.quality;
    if (bits.length > QUALITY_KEYS.length || bits.length < QUALITY_KEYS.length - 2 || /[^01]/.test(bits)) return null;
    personal.quality = Object.fromEntries(QUALITY_KEYS.slice(0, bits.length).map((k, i) => [k, bits[i] === '1']));
  } else if (record(personal) && Array.isArray(personal.quality)) {
    const values = personal.quality;
    if (values.length > QUALITY_KEYS.length || values.length < QUALITY_KEYS.length - 2) return null;
    personal.quality = Object.fromEntries(QUALITY_KEYS.slice(0, values.length).map((k, i) => [k, values[i]]));
  }
  const values = data.soar.look;
  if (!Array.isArray(values)) return null;
  const keys = [LINK_FIELDS_V1, WEATHER_FIELDS, LIT_FIELDS, FACADE_FIELDS, EDGE_FIELDS, PLANT_FIELDS,
    ROUNDNESS_FIELDS, STROKE_FIELDS, LINK_FIELDS, ENVIRONMENT_LINK_FIELDS, SHADOW_LINK_FIELDS].find(fields => fields.length === values.length);
  if (!keys) return null;
  data.soar.look = Object.fromEntries(keys.map((key, i) => [key, values[i]]));
  return restore(data, inRange);
}
