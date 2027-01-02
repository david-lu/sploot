import { forwardPresets, replacements as forwardReplacements } from '../../soar2/engine/presets';
import { requestedRenderer } from './rendererChoice';
import { layout } from './mobile';
import {
  ENVIRONMENT_FIELDS, ENVIRONMENT_LIGHT, SURFACE_SHADOW_FIELDS, SURFACE_SHADOWS, validEnvironmentField, validShadowField,
} from './environmentLight';
import { keepQuality, QUALITY_LABELS, QUALITY_RANGES } from './quality';
import { GROUND_HAZE, HAZE_HEIGHT, presetHaze as haze, validHazeProfile, type HazeProfile, type ViewHaze } from './haze';
import { usesGradient, type DirectionalGradients } from './cloudGradient';
import { initialSkyStops, sameSky, validSkyStops, type SkyGradients, type SkyStop } from './skyGradient';
import { apricotV12, AWAY } from './awayLooks';
import { CLOUD_HAZE } from './cloudHaze';
import { AWAY_KEYS, CLOUD_LIGHT_DEFAULTS, HOUR_KEYS as ORIGINAL_KEYS, awayColoursAt, awayPigments,
  cloudColoursAt, hourColours, pigments, skyColoursAt } from './lookColours';
import * as legacy from './legacyLooks';
import * as v3 from './looksV3';
import { SKY_COLOURS, SUN_DEFAULTS } from './paintsky';
import { BUILDING_LIGHT_DEFAULTS, LIGHT_AND_SHADE, SHADOW_BRUSH } from './shadowColour';
import { WALL_AO } from './wallAO';

export { CLOUD_KEYS } from './lookColours';
export const HOUR_KEYS = [...ORIGINAL_KEYS, ...AWAY_KEYS];

const WATERCOLOUR = {
  cloudColourStrokes: false, cloudColourOpacity: 0.4,
  cloudWatercolour: true, cloudEdgeWash: 1, cloudBleed: 0.07, cloudBleedJitter: 0.55, cloudFoldWash: 0.58,
  cloudEdgeTextureSize: 1.12, cloudEdgeSizeJitter: 1, cloudEdgeBlur: 0.12, cloudEdgeBlurJitter: 0.36, cloudWashVariation: 0.86,
};

// Keep the near flight path clear. Use the curve for depth across the city
// and the bank layer for the air around its lower storeys. Cloud brushwork
// breaks up the colour transitions. Keep grain and the all-over stroke pass off.
const BASE = {
  ...ENVIRONMENT_LIGHT, ...SURFACE_SHADOWS,
  ...QUALITY_RANGES, sharp: Math.min(globalThis.devicePixelRatio ?? 1, layout ? 1 : 2), cloudSharp: false,
  paintedWalls: true, gardens: true, plantShadows: false, paintFilter: 1, paintFrom: 45, washWidth: 1, washStrength: 0.8,
  edges: true, edgeDebug: false, edgeWidth: 5, edgeOpacity: 0.5, edgeWobble: 0, edgeSketch: 1, edgeReach: 300,
  autoExposure: true, manualExposure: 8, exposureComp: 0, bloomOn: false, bloom: 0.05,
  punch: 1, ao: 1, aoRadius: 2, glare: false, glareBloom: 1, glareWash: 1, glareGhosts: 1,
  gradeBright: 1, gradeTint: '#ffffff', gradeTintAmount: 0,
  rain: 0, wetness: 0, specularity: 1, upperAtmosphere: 0, upperAltitude: 650, facadeContrast: 0.42,
  shadows: true, localShadowOpacity: 1, matchShadowsToSky: true,
  shadowByHeight: true, skySingle: false, cloudHazeOn: true, skyHazeMix: 1,
  arrows: false, distantWisps: 0.2, cloudBlend: 0.85, cloudBillows: 1, cloudLitNoise: 0,
  cloudRoundness: 0.5, cloudTextureStrength: 1, cloudTextureSize: 1,
  ...HAZE_HEIGHT, ...GROUND_HAZE, ...WATERCOLOUR, ...SHADOW_BRUSH, ...WALL_AO,
  cloudStrokes: 0, cloudStrokeSoft: 0.6, cloudBands: 0, cloudEdgeSoft: 0.5, cloudDryLight: 0.32,
  cloudSpecularOn: false, cloudSpecular: 0.22,
  cloudLine: true, cloudOutlineWidth: 1.6, cloudOutlineByDist: 0.7, cloudLineDark: 0, cloudOutlineGrain: 0.35,
  cloudBrush: true, cloudBrushAmount: 0.35, cloudBrushSoft: 1.45,
  cloudHighlightSoftness: CLOUD_LIGHT_DEFAULTS.cloudHighlightSoftness,
  cloudAwaySoftness: 0.84,
  cloudAO: true, cloudAOAmount: 0.55, cloudBounce: true, cloudBounceAmount: 0.9, cloudBounceTexture: 0,
};

// Let distance haze build as shadows take on the sky colour. Heavy haze
// before this point hides the difference between shaded limestone and beams.
const clearShadowStart = 1500, clearShadowEnd = 3000;
const clearHaze = (farTint: number) => haze(
  [100, 0, '#91c1eb', 0], [540, 0.02, '#95c9f1', 0.25], [clearShadowStart, 0.07, '#9acef1', 0.45],
  [clearShadowEnd, 0.27, '#acdbf3', 0.8], [5550, 0.4, '#aed7f1', farTint]);
const clearV14 = {
  ...BASE, sunHeight: 49, sunTurn: 18, sunSize: 1, sunGlow: 1,
  sunSpread: 55, horizonScale: 1, directionalSky: 0.58, directionalHaze: 0.52,
  skyZenith: '#174598', skyMid: '#289ad5', skyHorizon: '#abe2f3', skyGlow: '#e2f6fa', skyAnti: '#79c3ee', skySun: '#fff4bf',
  // Both bounce and the cloud swatches tint even the nearest shadows.
  // A pale fill keeps shaded limestone warm while the distant city turns blue.
  sunlightColour: '#ffe1ad', sunlightMix: 0.38, ambientBounceColour: '#e5edff', ambientBounceMix: 0.65,
  sunIntensity: 1.23, distantSunlight: 1, buildingSpecular: 0.74, buildingBounce: 0.68, skyFill: 2.55, lightSoftness: 0.42,
  shadowStrength: 0.9, cloudShadowStrength: 0.3, cloudShadeMix: 0.08, shadowEven: 0.6, localShadowDepth: 0.56,
  localShadowStart: clearShadowStart, localShadowFade: clearShadowEnd, localShadowOpacity: 0.98, lightSkyBlend: 0.08, lightSkyFade: 1080,
  skyShadowDarkenFactor: 0.34, skyShadowContrast: 0.48, skyShadowFill: 0.94,
  buildingTint: '#fff1da', buildingLight: 1.7, buildingSat: 0.66, gradeContrast: 1.04, gradeSat: 1.08,
  directionalBuildings: 0.78, buildingAwayLit: '#fff7e7', buildingAwayShade: '#708ebf',
  buildingAwaySunlight: 0.99, buildingAwayBounce: 0.72, buildingAwaySpecular: 0.9,
  windowDepth: 0.59, buildingAwayWindowDepth: 0.74, windowFadeDistance: 2350,
  // Let more of the sky through at the last key so grazing light still
  // separates from shade through the skyline fade.
  haze: 7, hazeShadows: 1, hazeLiftLimit: 0.04, hazeHighlightFade: 0.1, hazeProfile: clearHaze(0.7) as HazeProfile | null,
  cloudHazeHeight: 280, cloudHazeFalloff: 0.65, cloudHazeNear: 75, cloudHazeFar: 760,
  cloudHazeNearStrength: 0.06, cloudHazeFarStrength: 0.46, cloudHazeTint: '#b8dff8', cloudHazeTintAmount: 0.48,
  brushwork: 0.75, cloudDensity: 1.05, cloudBounceAmount: 0.95,
  directionalClouds: 0.83, cloudHalfToneWidth: 0.56, cloudSkylight: 0.29, cloudShadowSoftness: 0.3,
  distantCloudContrast: 0.66, cloudFadeDistance: 2850,
  ...awayPigments('#5979b3', '#93bae4', '#c5e4f9', '#fff5df', '#c4eaff'),
  ...pigments('#89a9d1', '#bdd8f1', '#e8f1fa', '#fffcef', '#9bdbfc'),
};
export type Look = typeof clearV14;

// Keep the original bank settings to recognise older saves on both bearings.
const skiesV14: Record<string, Look> = {
  'Clear day': clearV14,
  // Keep orange close to the disc. Scarlet light catches the ridges,
  // with burgundy shadows fading into crimson mist on the opposite skyline.
  'Blood dawn': {
    ...BASE, sunHeight: 3, sunTurn: 68, sunSize: 2.25, sunGlow: 1.83, exposureComp: -0.4,
    hazeHeightDropOff: true, hazeHalfHeight: 2200,
    sunSpread: 32, horizonScale: 0.77, directionalSky: 1, directionalHaze: 1,
    skyZenith: '#221029', skyMid: '#5a1f35', skyHorizon: '#fc281a', skyGlow: '#ff6925', skyAnti: '#c95e63', skySun: '#ffd89c',
    sunlightColour: '#ff321c', sunlightMix: 0.91, ambientBounceColour: '#cd5965', ambientBounceMix: 0.66,
    sunIntensity: 1, distantSunlight: 1.08, buildingSpecular: 0.66, buildingBounce: 0.62, skyFill: 2.6, lightSoftness: 0.48,
    // Keep Fey's long shadow distinct against the red light on the roof.
    shadowStrength: 1, cloudShadowStrength: 0.28, cloudShadeMix: 0.56, shadowEven: 0.6, localShadowDepth: 0.8,
    localShadowStart: 180, localShadowFade: 2380, localShadowOpacity: 0.98, lightSkyBlend: 0.13, lightSkyFade: 1220,
    skyShadowDarkenFactor: 0.24, skyShadowContrast: 0.46, skyShadowFill: 0.86,
    buildingTint: '#ebdeef', buildingLight: 1.42, buildingSat: 0.44, gradeContrast: 1.06, gradeSat: 1,
    directionalBuildings: 1, buildingAwayLit: '#ffd7cf', buildingAwayShade: '#843c68',
    buildingAwaySunlight: 0.35, buildingAwayBounce: 0.62, buildingAwaySpecular: 0.32,
    windowDepth: 0.58, buildingAwayWindowDepth: 0.54, windowFadeDistance: 1780,
    haze: 13, hazeShadows: 0.75, hazeLiftLimit: 0.03, hazeHighlightFade: 0.5, hazeProfile: haze(
      [110, 0, '#634773', 0], [520, 0.046, '#75476d', 0.46], [1250, 0.21, '#a75154', 0.56],
      [2420, 0.65, '#ff782e', 0.58], [4800, 0.95, '#ffb752', 0.63, 1]),
    cloudHazeHeight: 350, cloudHazeFalloff: 0.62, cloudHazeNear: 85, cloudHazeFar: 810,
    cloudHazeNearStrength: 0.06, cloudHazeFarStrength: 0.57, cloudHazeTint: '#b63930', cloudHazeTintAmount: 0.68,
    edgeSketch: 0.88, brushwork: 0.56, cloudDensity: 1.16, distantWisps: 0.08,
    cloudBillows: 0.9, cloudEdgeSoft: 0.48, cloudOutlineWidth: 1.35, cloudBrushAmount: 0.19, cloudBrushSoft: 1.55,
    cloudAOAmount: 0.58, cloudBounceAmount: 0.4,
    directionalClouds: 1, cloudHalfToneWidth: 0.49, cloudSkylight: 0.17, cloudShadowSoftness: 0.44,
    cloudAwaySoftness: 0.98, distantCloudContrast: 0.54, cloudFadeDistance: 2180,
    ...awayPigments('#211839', '#532349', '#aa4960', '#ff9a56', '#ff8668'),
    ...pigments('#39172e', '#702335', '#e93218', '#ff7732', '#f73b21'),
  },
  // A narrow rose band over cool violet banks, with the first direct
  // light striking the sides of the towers from behind the camera.
  'First light': {
    ...BASE, sunHeight: 4, sunTurn: 228, sunSize: 1.35, sunGlow: 1.35, exposureComp: -0.3,
    sunSpread: 42, horizonScale: 0.85, directionalSky: 0.78, directionalHaze: 0.72,
    skyZenith: '#273876', skyMid: '#698cce', skyHorizon: '#ffcdbd', skyGlow: '#ffe7b8', skyAnti: '#8eb6e5', skySun: '#ffb689',
    sunlightColour: '#ffc58a', sunlightMix: 0.74, ambientBounceColour: '#83a6ed', ambientBounceMix: 0.58,
    sunIntensity: 0.95, distantSunlight: 1.25, buildingSpecular: 0.55, buildingBounce: 0.65, skyFill: 2.7, lightSoftness: 0.56,
    shadowStrength: 0.85, cloudShadowStrength: 0.29, cloudShadeMix: 0.55, shadowEven: 0.55, localShadowDepth: 0.56,
    localShadowStart: 100, localShadowFade: 2460, lightSkyBlend: 0.2, lightSkyFade: 1160,
    skyShadowDarkenFactor: 0.25, skyShadowContrast: 0.52, skyShadowFill: 0.8,
    buildingTint: '#ece4fc', buildingLight: 1.4, buildingSat: 0.4, gradeContrast: 1.06, gradeSat: 0.98,
    directionalBuildings: 0.9, buildingAwayLit: '#ffeadb', buildingAwayShade: '#797fb6',
    buildingAwaySunlight: 0.88, buildingAwayBounce: 0.66, buildingAwaySpecular: 0.83,
    windowDepth: 0.57, buildingAwayWindowDepth: 0.69, windowFadeDistance: 1920,
    haze: 10, hazeShadows: 1.15, hazeLiftLimit: 0.04, hazeHighlightFade: 0.24, hazeProfile: haze(
      [95, 0, '#9592d2', 0], [520, 0.06, '#909cda', 0.48], [1250, 0.22, '#a4a6df', 0.63],
      [2550, 0.5, '#c1bcdf', 0.58], [4900, 0.81, '#ffc9b8', 0.68, 1]),
    cloudHazeHeight: 430, cloudHazeFalloff: 0.48, cloudHazeNear: 60, cloudHazeFar: 720,
    cloudHazeNearStrength: 0.1, cloudHazeFarStrength: 0.4, cloudHazeTint: '#a9b5ed', cloudHazeTintAmount: 0.77,
    edgeSketch: 0.8, brushwork: 0.55, cloudDensity: 0.9, cloudBillows: 0.9, cloudEdgeSoft: 0.65,
    cloudOutlineWidth: 1.35, cloudBrushAmount: 0.3, cloudBrushSoft: 1.65, cloudAOAmount: 0.5, cloudBounceAmount: 0.82,
    directionalClouds: 0.94, cloudHalfToneWidth: 0.5, cloudSkylight: 0.21, cloudShadowSoftness: 0.44,
    cloudAwaySoftness: 0.96,
    distantCloudContrast: 0.85, cloudFadeDistance: 2350,
    ...awayPigments('#3e4785', '#697fc2', '#c7b3df', '#ffe0c1', '#ffc0cd'),
    ...pigments('#4b568d', '#8596cd', '#c9b8dc', '#ffe3bb', '#ffbb9e'),
  },
  // Deepest layer. Keep air at arm's length transparent and let the
  // green-blue middle distance dissolve into warm pearl.
  'Morning mist': {
    ...BASE, sunHeight: 14, sunTurn: 151, sunSize: 1.45, sunGlow: 0.56, exposureComp: 0.1,
    sunSpread: 66, horizonScale: 1.18, directionalSky: 0.36, directionalHaze: 0.32,
    skyZenith: '#376e82', skyMid: '#83bbb8', skyHorizon: '#e8e6cc', skyGlow: '#fff5d1', skyAnti: '#91c9cc', skySun: '#fffceb',
    sunlightColour: '#ffe5b2', sunlightMix: 0.53, ambientBounceColour: '#a1d3ef', ambientBounceMix: 0.64,
    sunIntensity: 0.96, distantSunlight: 1.1, buildingSpecular: 0.28, buildingBounce: 0.42, skyFill: 2.85, lightSoftness: 0.73,
    shadowStrength: 0.91, cloudShadowStrength: 0.23, cloudShadeMix: 0.55, shadowEven: 0.75, localShadowDepth: 0.32,
    localShadowStart: 80, localShadowFade: 1800, localShadowOpacity: 0.94, lightSkyBlend: 0.36, lightSkyFade: 800,
    skyShadowDarkenFactor: 0.29, skyShadowContrast: 0.44, skyShadowFill: 0.68,
    buildingTint: '#eee9de', buildingLight: 1.4, buildingSat: 0.35, gradeContrast: 1.05, gradeSat: 1.02,
    directionalBuildings: 0.56, buildingAwayLit: '#fff0d4', buildingAwayShade: '#77969e',
    buildingAwaySunlight: 1, buildingAwayBounce: 0.8, buildingAwaySpecular: 0.75,
    windowDepth: 0.52, buildingAwayWindowDepth: 0.58, windowFadeDistance: 1330,
    haze: 24, hazeShadows: 0.95, hazeLiftLimit: 0.01, hazeHighlightFade: 0.08, hazeProfile: haze(
      [70, 0, '#88b9be', 0], [360, 0.033, '#89bcbf', 0.55], [940, 0.19, '#a3cecb', 0.72],
      [1750, 0.47, '#c3e0d7', 0.76, 1], [3000, 0.82, '#deeade', 0.68, 2], [4550, 0.95, '#f6efd9', 0.72, 3]),
    cloudHazeHeight: 620, cloudHazeFalloff: 0.32, cloudHazeNear: 55, cloudHazeFar: 750,
    cloudHazeNearStrength: 0.1, cloudHazeFarStrength: 0.68, cloudHazeTint: '#add3d9', cloudHazeTintAmount: 0.7,
    edgeSketch: 0.6, edgeReach: 190, punch: 0.95, ao: 0.7, paintFilter: 1.5, brushwork: 0.4,
    cloudDensity: 0.86, cloudBillows: 0.75, cloudOutlineWidth: 1.2, cloudEdgeSoft: 0.8,
    cloudBrushAmount: 0.2, cloudBrushSoft: 1.9, cloudAOAmount: 0.35, cloudBounceAmount: 0.83,
    directionalClouds: 0.7, cloudHalfToneWidth: 0.51, cloudSkylight: 0.22, cloudShadowSoftness: 0.55,
    distantCloudContrast: 0.47, cloudFadeDistance: 1620,
    ...awayPigments('#4b7190', '#80a8ba', '#c0dbd9', '#fff1ce', '#c3eced'),
    ...pigments('#67859c', '#9bbfc5', '#dde9db', '#fff1cd', '#ffe5b8'),
  },
  // Keep the deck shallow and the upper air clear through several ridges.
  'High summer': {
    ...BASE, sunHeight: 61, sunTurn: 309, sunSize: 0.85, sunGlow: 1.2, exposureComp: -0.1,
    sunSpread: 48, horizonScale: 0.96, directionalSky: 0.74, directionalHaze: 0.64,
    skyZenith: '#102e80', skyMid: '#096ab6', skyHorizon: '#8ad2ea', skyGlow: '#c2f6f1', skyAnti: '#54b1df', skySun: '#e3fbff',
    sunlightColour: '#fff0bc', sunlightMix: 0.48, ambientBounceColour: '#63afe5', ambientBounceMix: 0.59,
    sunIntensity: 1.18, distantSunlight: 1.04, buildingSpecular: 0.84, buildingBounce: 0.6, skyFill: 2.45, lightSoftness: 0.26,
    shadowStrength: 0.94, cloudShadowStrength: 0.33, cloudShadeMix: 0.78, shadowEven: 0.59, localShadowDepth: 0.24,
    localShadowStart: 180, localShadowFade: 3800, localShadowOpacity: 0.97, lightSkyBlend: 0.04, lightSkyFade: 1900,
    skyShadowDarkenFactor: 0.31, skyShadowContrast: 0.58, skyShadowFill: 0.8,
    buildingTint: '#fff1d1', buildingLight: 1.7, buildingSat: 0.72, gradeContrast: 1.06, gradeSat: 1.03, ao: 1.1,
    directionalBuildings: 0.7, buildingAwayLit: '#fff6d8', buildingAwayShade: '#698fbd',
    buildingAwaySunlight: 0.99, buildingAwayBounce: 0.72, buildingAwaySpecular: 0.86,
    windowDepth: 0.62, buildingAwayWindowDepth: 0.77, windowFadeDistance: 2610,
    haze: 4, hazeShadows: 0.9, hazeLiftLimit: 0.05, hazeHighlightFade: 0.06, hazeProfile: haze(
      [180, 0, '#67badd', 0], [850, 0.046, '#68bdef', 0.32], [1750, 0.135, '#67c1ea', 0.51],
      [3400, 0.29, '#8acdf3', 0.58], [5950, 0.56, '#a0e5ed', 0.6]),
    cloudHazeHeight: 170, cloudHazeFalloff: 0.82, cloudHazeNear: 110, cloudHazeFar: 950,
    cloudHazeNearStrength: 0.02, cloudHazeFarStrength: 0.38, cloudHazeTint: '#80d7f7', cloudHazeTintAmount: 0.68,
    edgeSketch: 1.12, edgeReach: 360, brushwork: 0.78, cloudDensity: 1.18, cloudBillows: 1.15,
    cloudOutlineWidth: 1.85, cloudEdgeSoft: 0.35, cloudBrushSoft: 1.15, cloudAOAmount: 0.63,
    directionalClouds: 0.87, cloudHalfToneWidth: 0.66, cloudSkylight: 0.35, cloudShadowSoftness: 0.24,
    distantCloudContrast: 0.71, cloudFadeDistance: 3450,
    ...awayPigments('#3d62a0', '#739fd4', '#bbddfd', '#fff9e9', '#a6e5ff'),
    ...pigments('#5a88bf', '#9bc6ed', '#d8f0fc', '#fffef1', '#83dbf6'),
  },
  // The shafts of warm light sit between dark, rain-coloured banks.
  'Storm light': {
    ...BASE, sunHeight: 19, sunTurn: 38, sunSize: 1.05, sunGlow: 1.6, exposureComp: -0.4,
    sunSpread: 35, horizonScale: 0.9, directionalSky: 0.72, directionalHaze: 0.82,
    skyZenith: '#182440', skyMid: '#364e67', skyHorizon: '#829f9c', skyGlow: '#ffdd83', skyAnti: '#507898', skySun: '#ffedac',
    sunlightColour: '#ffda78', sunlightMix: 0.79, ambientBounceColour: '#74a9c5', ambientBounceMix: 0.56,
    sunIntensity: 1.25, distantSunlight: 1.06, buildingSpecular: 1.05, buildingBounce: 0.67, skyFill: 2.35, lightSoftness: 0.28,
    shadowStrength: 0.96, cloudShadowStrength: 0.32, cloudShadeMix: 0.66, shadowEven: 0.55, localShadowDepth: 0.31,
    localShadowStart: 100, localShadowFade: 2220, localShadowOpacity: 0.9, lightSkyBlend: 0.1, lightSkyFade: 1100,
    skyShadowDarkenFactor: 0.21, skyShadowContrast: 0.52, skyShadowFill: 0.76,
    buildingTint: '#dae6eb', buildingLight: 1.65, buildingSat: 0.43, gradeContrast: 1.09, gradeSat: 1.08,
    directionalBuildings: 0.86, buildingAwayLit: '#ffedd1', buildingAwayShade: '#526d98',
    buildingAwaySunlight: 0.84, buildingAwayBounce: 0.68, buildingAwaySpecular: 0.65,
    windowDepth: 0.6, buildingAwayWindowDepth: 0.75, windowFadeDistance: 1960,
    haze: 15, hazeShadows: 1.1, hazeLiftLimit: 0.04, hazeHighlightFade: 0.15, hazeProfile: haze(
      [90, 0, '#507589', 0], [460, 0.055, '#59839a', 0.62], [1150, 0.22, '#79a0b4', 0.78],
      [2350, 0.53, '#90afb2', 0.7, 1], [4200, 0.85, '#d1d6b9', 0.68, 2], [5350, 0.92, '#eed698', 0.42, 2]),
    cloudHazeHeight: 490, cloudHazeFalloff: 0.68, cloudHazeNear: 90, cloudHazeFar: 860,
    cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.65, cloudHazeTint: '#729aae', cloudHazeTintAmount: 0.84,
    edgeSketch: 1.28, edgeReach: 380, ao: 1.2, aoRadius: 3, paintFilter: 1.5, brushwork: 0.8,
    cloudDensity: 1.7, cloudBillows: 1.22, cloudOutlineWidth: 2, cloudLineDark: 0.06,
    cloudBrushAmount: 0.45, cloudBrushSoft: 1.15, cloudAOAmount: 0.76, cloudBounceAmount: 0.75,
    directionalClouds: 0.94, cloudHalfToneWidth: 0.54, cloudSkylight: 0.21, cloudShadowSoftness: 0.31,
    cloudAwaySoftness: 0.96,
    distantCloudContrast: 0.64, cloudFadeDistance: 2150,
    ...awayPigments('#14223a', '#314864', '#628490', '#ffc882', '#a0cedf'),
    ...pigments('#223458', '#597990', '#98b4b7', '#ffe49c', '#62b3d1'),
  },
  // A silver break in the overcast. Keep the blue wash translucent enough
  // for the roof gardens and the cloth to show their own colours in shade.
  'Rain': {
    ...BASE, rain: 0.8, wetness: 1, sunHeight: 17, sunTurn: 33, sunSize: 0, sunGlow: 0, exposureComp: -0.7,
    sunSpread: 72, horizonScale: 1.14, directionalSky: 0.46, directionalHaze: 0.42,
    skyZenith: '#192b46', skyMid: '#476985', skyHorizon: '#a3bbcd', skyGlow: '#d8e4ed', skyAnti: '#5d7896', skySun: '#ebf8ff',
    sunlightColour: '#dcefff', sunlightMix: 0.92, ambientBounceColour: '#749cc7', ambientBounceMix: 0.79,
    sunIntensity: 0.84, distantSunlight: 1.24, buildingSpecular: 1.48, buildingBounce: 0.52, skyFill: 2.32, lightSoftness: 0.76,
    shadowStrength: 0.88, cloudShadowStrength: 0.24, cloudShadeMix: 0.78, shadowEven: 0.62, localShadowDepth: 0.48,
    localShadowStart: 95, localShadowFade: 1810, localShadowOpacity: 0.95, lightSkyBlend: 0.12, lightSkyFade: 920,
    skyShadowDarkenFactor: 0.32, skyShadowContrast: 0.52, skyShadowFill: 0.73,
    buildingTint: '#b3cbde', buildingLight: 1.23, buildingSat: 0.46,
    gradeContrast: 1.04, gradeSat: 0.58, gradeTint: '#4075b5', gradeTintAmount: 0.48,
    directionalBuildings: 0.78, buildingAwayLit: '#cadfee', buildingAwayShade: '#4d6890',
    buildingAwaySunlight: 0.81, buildingAwayBounce: 0.73, buildingAwaySpecular: 0.92,
    windowDepth: 0.61, buildingAwayWindowDepth: 0.72, windowFadeDistance: 1490,
    haze: 22, hazeShadows: 0.92, hazeLiftLimit: 0.012, hazeHighlightFade: 0.28, hazeProfile: haze(
      [55, 0, '#597892', 0], [290, 0.07, '#6788a4', 0.48], [810, 0.27, '#7699b8', 0.72],
      [1650, 0.62, '#8eadc5', 0.77, 1], [3350, 0.96, '#b4cadb', 0.69, 2]),
    cloudHazeHeight: 560, cloudHazeFalloff: 0.51, cloudHazeNear: 60, cloudHazeFar: 780,
    cloudHazeNearStrength: 0.09, cloudHazeFarStrength: 0.68, cloudHazeTint: '#7e9ebc', cloudHazeTintAmount: 0.78,
    edgeSketch: 0.82, edgeReach: 230, ao: 1.12, brushwork: 0.48, cloudDensity: 1.48, distantWisps: 0.08,
    cloudBillows: 1.08, cloudOutlineWidth: 1.25, cloudEdgeSoft: 0.71, cloudBrushAmount: 0.18, cloudBrushSoft: 1.75,
    cloudSpecularOn: true, cloudSpecular: 0.42, cloudAOAmount: 0.45, cloudBounceAmount: 0.66,
    directionalClouds: 0.86, cloudHalfToneWidth: 0.52, cloudSkylight: 0.32, cloudShadowSoftness: 0.56,
    cloudAwaySoftness: 0.96, distantCloudContrast: 0.46, cloudFadeDistance: 1750,
    ...awayPigments('#344f71', '#4c6e91', '#688eab', '#a2bbd0', '#80a7c9'),
    ...pigments('#425f83', '#6288a5', '#89a5ba', '#e0edf5', '#9abbd8'),
  },
  // Let the blue-violet sky fill the shaded concrete. A passing cloud
  // should leave the ledges readable against the rooms behind them.
  'Golden hour': {
    ...BASE, sunHeight: 9, sunTurn: 352, sunSize: 1.25, sunGlow: 1.5, exposureComp: -0.2,
    sunSpread: 32, horizonScale: 0.76, directionalSky: 0.8, directionalHaze: 0.87,
    skyZenith: '#163970', skyMid: '#356bb4', skyHorizon: '#e2d3cf', skyGlow: '#ffd478', skyAnti: '#89b9ef', skySun: '#fff4c1',
    sunlightColour: '#ffc05a', sunlightMix: 0.76, ambientBounceColour: '#93a4e6', ambientBounceMix: 0.74,
    sunIntensity: 1.22, distantSunlight: 1.05, buildingSpecular: 0.62, buildingBounce: 0.67, skyFill: 2.55, lightSoftness: 0.47,
    shadowStrength: 0.93, cloudShadowStrength: 0.26, cloudShadeMix: 0.46, shadowEven: 0.58, localShadowDepth: 0.29,
    localShadowStart: 240, localShadowFade: 2740, localShadowOpacity: 0.93, lightSkyBlend: 0.06, lightSkyFade: 1520,
    skyShadowDarkenFactor: 0.39, skyShadowContrast: 0.55, skyShadowFill: 0.8,
    buildingTint: '#fff0df', buildingLight: 1.61, buildingSat: 0.46, gradeContrast: 1.1, gradeSat: 1.06,
    directionalBuildings: 0.94, buildingAwayLit: '#ffeccd', buildingAwayShade: '#7e79ae',
    buildingAwaySunlight: 0.91, buildingAwayBounce: 0.6, buildingAwaySpecular: 1.32,
    windowDepth: 0.61, buildingAwayWindowDepth: 0.72, windowFadeDistance: 2240,
    haze: 11, hazeShadows: 0.55, hazeLiftLimit: 0.035, hazeHighlightFade: 0.58, hazeProfile: haze(
      [110, 0, '#728db4', 0], [470, 0.05, '#809ac5', 0.43], [1140, 0.155, '#829eca', 0.68],
      [1950, 0.4, '#88a7d4', 0.62], [2870, 0.63, '#9fbbdb', 0.55], [4550, 0.92, '#f7dbc3', 0.5]),
    cloudHazeHeight: 300, cloudHazeFalloff: 0.62, cloudHazeNear: 85, cloudHazeFar: 900,
    cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.62, cloudHazeTint: '#949aba', cloudHazeTintAmount: 0.66,
    washStrength: 0.78, edgeSketch: 0.9, edgeReach: 360, ao: 0.86, aoRadius: 2.5, brushwork: 0.39, cloudDensity: 1.25, distantWisps: 0.08,
    cloudBillows: 0.92, cloudEdgeSoft: 0.23, cloudOutlineWidth: 1.3, cloudBrushAmount: 0.13, cloudBrushSoft: 1.6,
    cloudBounceAmount: 0.29, cloudAOAmount: 0.68,
    directionalClouds: 1, cloudHalfToneWidth: 0.53, cloudSkylight: 0.17, cloudShadowSoftness: 0.34,
    cloudAwaySoftness: 0.98,
    distantCloudContrast: 0.66, cloudFadeDistance: 2440,
    ...awayPigments('#313e78', '#6476b2', '#cfa2b3', '#ffd394', '#ffcb93'),
    ...pigments('#263965', '#5c78aa', '#f4bf91', '#ffe3a4', '#ffda97'),
  },
  // The last orange light only grazes the crests. Keep violet depth
  // between the player and the red strip at the horizon.
  'Last embers': {
    ...BASE, sunHeight: 3, sunTurn: 35, sunSize: 1.75, sunGlow: 1.85, exposureComp: -0.3,
    hazeHeightDropOff: true,
    sunSpread: 35, horizonScale: 0.82, directionalSky: 0.9, directionalHaze: 0.94,
    skyZenith: '#25254d', skyMid: '#504f8d', skyHorizon: '#ff9160', skyGlow: '#ffb455', skyAnti: '#6166c1', skySun: '#ff6132',
    sunlightColour: '#ff9552', sunlightMix: 0.84, ambientBounceColour: '#898cd7', ambientBounceMix: 0.64,
    sunIntensity: 1.15, distantSunlight: 1.5, buildingSpecular: 1.32, buildingBounce: 0.68, skyFill: 2.55, lightSoftness: 0.36,
    shadowStrength: 0.92, cloudShadowStrength: 0.27, cloudShadeMix: 0.48, shadowEven: 0.6, localShadowDepth: 0.34,
    localShadowStart: 100, localShadowFade: 2700, localShadowOpacity: 0.92, lightSkyBlend: 0.05, lightSkyFade: 1420,
    skyShadowDarkenFactor: 0.28, skyShadowContrast: 0.4, skyShadowFill: 0.77,
    buildingTint: '#f2e3e8', buildingLight: 1.45, buildingSat: 0.43, gradeContrast: 1.04, gradeSat: 0.98,
    directionalBuildings: 0.91, buildingAwayLit: '#ffe3cf', buildingAwayShade: '#82599b',
    buildingAwaySunlight: 0.78, buildingAwayBounce: 0.63, buildingAwaySpecular: 0.55,
    windowDepth: 0.58, buildingAwayWindowDepth: 0.7, windowFadeDistance: 1890,
    haze: 14, hazeShadows: 0.7, hazeLiftLimit: 0.04, hazeHighlightFade: 0.25, hazeProfile: haze(
      [90, 0, '#815982', 0], [440, 0.065, '#a57185', 0.67], [1150, 0.23, '#cf8075', 0.7],
      [2350, 0.49, '#fb9460', 0.64, 1], [4650, 0.84, '#ffb472', 0.74, 2]),
    cloudHazeHeight: 390, cloudHazeFalloff: 0.72, cloudHazeNear: 70, cloudHazeFar: 680,
    cloudHazeNearStrength: 0.11, cloudHazeFarStrength: 0.64, cloudHazeTint: '#805c74', cloudHazeTintAmount: 0.78,
    edgeSketch: 1.05, edgeReach: 320, brushwork: 0.68, cloudDensity: 1.3, cloudBillows: 1.1,
    cloudOutlineWidth: 1.8, cloudBrushAmount: 0.4, cloudBrushSoft: 1.25, cloudAOAmount: 0.68, cloudBounceAmount: 0.75,
    directionalClouds: 0.96, cloudHalfToneWidth: 0.53, cloudSkylight: 0.16, cloudShadowSoftness: 0.53,
    cloudAwaySoftness: 0.96,
    distantCloudContrast: 0.52, cloudFadeDistance: 2050,
    ...awayPigments('#241b49', '#503b77', '#a96091', '#ff9b6e', '#fa8195'),
    ...pigments('#353054', '#615179', '#c77762', '#ffbc5b', '#ff9567'),
  },
  // Below the horizon only directional skylight separates adjacent faces.
  'Blue hour': {
    ...BASE, sunHeight: -4, sunTurn: 60, sunSize: 1, sunGlow: 0.85, exposureComp: -0.1,
    sunSpread: 51, horizonScale: 0.82, directionalSky: 0.52, directionalHaze: 0.56,
    skyZenith: '#0d1840', skyMid: '#24468d', skyHorizon: '#568dcb', skyGlow: '#ffada2', skyAnti: '#4369a4', skySun: '#ffacc6',
    sunlightColour: '#ffc4af', sunlightMix: 0.39, ambientBounceColour: '#81aaff', ambientBounceMix: 0.64,
    sunIntensity: 1, distantSunlight: 0, buildingSpecular: 0.45, buildingBounce: 0.65, skyFill: 3.5, lightSoftness: 0.59,
    shadowStrength: 0.86, cloudShadowStrength: 0.26, cloudShadeMix: 0.34, shadowEven: 0.38, localShadowDepth: 0.56,
    localShadowStart: 80, localShadowFade: 2340, localShadowOpacity: 0.92, lightSkyBlend: 0, lightSkyFade: 1060,
    skyShadowDarkenFactor: 0.44, skyShadowContrast: 0.5, skyShadowFill: 0.58,
    buildingTint: '#d9e3ff', buildingLight: 1.5, buildingSat: 0.32, gradeContrast: 1.02, gradeSat: 0.98,
    directionalBuildings: 0.76, buildingAwayLit: '#ffd2ef', buildingAwayShade: '#8692cb',
    buildingAwaySunlight: 1, buildingAwayBounce: 0.9, buildingAwaySpecular: 0.7,
    windowDepth: 0.55, buildingAwayWindowDepth: 0.63, windowFadeDistance: 1710,
    haze: 12, hazeShadows: 0.85, hazeLiftLimit: 0.02, hazeHighlightFade: 0.06, hazeProfile: haze(
      [75, 0, '#4766a3', 0], [420, 0.06, '#526fbd', 0.55], [1200, 0.2, '#6684ce', 0.72],
      [2500, 0.47, '#7f9cdb', 0.74, 1], [5200, 0.78, '#c5afdc', 0.55, 1]),
    cloudHazeHeight: 460, cloudHazeFalloff: 0.42, cloudHazeNear: 60, cloudHazeFar: 780,
    cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.61, cloudHazeTint: '#7595cb', cloudHazeTintAmount: 0.8,
    edgeSketch: 0.75, edgeReach: 240, ao: 0.85, paintFilter: 1.5, brushwork: 0.48, cloudDensity: 1.1,
    cloudOutlineWidth: 1.4, cloudBillows: 0.86, cloudEdgeSoft: 0.7, cloudBrushAmount: 0.25, cloudBrushSoft: 1.75,
    cloudAOAmount: 0.46, cloudBounceAmount: 0.98,
    directionalClouds: 0.78, cloudHalfToneWidth: 0.45, cloudSkylight: 0.11, cloudShadowSoftness: 0.63,
    cloudAwaySoftness: 0.92,
    distantCloudContrast: 0.55, cloudFadeDistance: 1980,
    ...awayPigments('#172456', '#505e93', '#9da8db', '#dbaac0', '#8eace9'),
    ...pigments('#223768', '#506fa7', '#969bd4', '#ffaeac', '#9bbcff'),
  },
  // Clean air over the rooftop planting. The cool mist separates the
  // green silhouettes without reflecting orange light into the walls.
  'Wind garden': {
    ...BASE, sunHeight: 39, sunTurn: 14, sunSize: 0.95, sunGlow: 0.9,
    sunSpread: 56, horizonScale: 0.98, directionalSky: 0.56, directionalHaze: 0.46,
    skyZenith: '#11468e', skyMid: '#188ebc', skyHorizon: '#9be0de', skyGlow: '#d6f7ea', skyAnti: '#62c5d3', skySun: '#fff1ac',
    sunlightColour: '#ffedac', sunlightMix: 0.51, ambientBounceColour: '#88c1cf', ambientBounceMix: 0.7,
    sunIntensity: 1.09, distantSunlight: 0.98, buildingSpecular: 0.52, buildingBounce: 0.56, skyFill: 2.75, lightSoftness: 0.34,
    shadowStrength: 0.92, cloudShadowStrength: 0.32, cloudShadeMix: 0.74, shadowEven: 0.59, localShadowDepth: 0.21,
    localShadowStart: 100, localShadowFade: 1900, localShadowOpacity: 0.95, lightSkyBlend: 0.06, lightSkyFade: 900,
    skyShadowDarkenFactor: 0.25, skyShadowContrast: 0.55, skyShadowFill: 0.87,
    buildingTint: '#fff3da', buildingLight: 1.85, buildingSat: 0.78, gradeContrast: 1.05, gradeSat: 1.01, ao: 0.95,
    directionalBuildings: 0.74, buildingAwayLit: '#fff7d6', buildingAwayShade: '#6696af',
    buildingAwaySunlight: 0.96, buildingAwayBounce: 0.75, buildingAwaySpecular: 0.86,
    windowDepth: 0.58, buildingAwayWindowDepth: 0.73, windowFadeDistance: 2410,
    haze: 6, hazeShadows: 0.95, hazeLiftLimit: 0.06, hazeHighlightFade: 0.1, hazeProfile: haze(
      [145, 0, '#6eaec6', 0], [670, 0.045, '#70b9cc', 0.45], [1550, 0.18, '#68c7cd', 0.6],
      [3100, 0.39, '#96e2dd', 0.63], [5500, 0.72, '#cbf2dc', 0.52]),
    cloudHazeHeight: 240, cloudHazeFalloff: 0.76, cloudHazeNear: 120, cloudHazeFar: 1050,
    cloudHazeNearStrength: 0.03, cloudHazeFarStrength: 0.5, cloudHazeTint: '#99d6db', cloudHazeTintAmount: 0.86,
    edgeSketch: 1.15, edgeReach: 340, washWidth: 0.7, washStrength: 1, brushwork: 0.85, paintFilter: 1.5,
    cloudDensity: 1.14, cloudBlend: 0.74, cloudBillows: 1.1,
    cloudOutlineWidth: 1.4, cloudEdgeSoft: 0.3, cloudBrushSoft: 1.1, cloudAOAmount: 0.58,
    directionalClouds: 0.81, cloudHalfToneWidth: 0.59, cloudSkylight: 0.26, cloudShadowSoftness: 0.33,
    cloudAwaySoftness: 0.9,
    distantCloudContrast: 0.66, cloudFadeDistance: 2420,
    ...awayPigments('#385883', '#65a3be', '#b5dcd7', '#fff0b8', '#84e5ee'),
    ...pigments('#547f9f', '#9ccddb', '#e0f0df', '#fffcd6', '#a4ebd6'),
  },
  // Warm copper on the towers and orange crests above the violet mist.
  'Apricot sky': {
    ...BASE, sunHeight: 17, sunTurn: 46, sunSize: 1.2, sunGlow: 1.28,
    sunSpread: 45, horizonScale: 0.87, directionalSky: 1, directionalHaze: 1,
    skyZenith: '#424588', skyMid: '#4765ac', skyHorizon: '#ffb282', skyGlow: '#ffe198', skyAnti: '#f4e3c2', skySun: '#ff975f',
    sunlightColour: '#ffb45e', sunlightMix: 0.73, ambientBounceColour: '#a091c6', ambientBounceMix: 0.54,
    sunIntensity: 1.1, distantSunlight: 0.95, buildingSpecular: 0.74, buildingBounce: 0.63, skyFill: 2.65, lightSoftness: 0.46,
    shadowStrength: 0.91, cloudShadowStrength: 0.3, cloudShadeMix: 0.71, shadowEven: 0.55, localShadowDepth: 0.34,
    localShadowStart: 320, localShadowFade: 2620, localShadowOpacity: 0.94, lightSkyBlend: 0.09, lightSkyFade: 1240,
    skyShadowDarkenFactor: 0.29, skyShadowContrast: 0.5, skyShadowFill: 0.8,
    buildingTint: '#fff1d5', buildingLight: 1.75, buildingSat: 0.79, gradeContrast: 1.05, gradeSat: 1.02, ao: 0.9,
    directionalBuildings: 1, buildingAwayLit: '#b97637', buildingAwayShade: '#8b6a9a',
    buildingAwaySunlight: 1.41, buildingAwayBounce: 0.66, buildingAwaySpecular: 0.89,
    windowDepth: 0.61, buildingAwayWindowDepth: 0.77, windowFadeDistance: 2130,
    haze: 9, hazeShadows: 1, hazeLiftLimit: 0.03, hazeHighlightFade: 0.62, hazeProfile: haze(
      [130, 0, '#b18ac4', 0], [630, 0.03, '#b68cbe', 0.42], [1450, 0.14, '#e9a990', 0.58],
      [2750, 0.45, '#ffb58e', 0.6], [5000, 0.94, '#ffda9e', 0]),
    cloudHazeHeight: 320, cloudHazeFalloff: 0.54, cloudHazeNear: 95, cloudHazeFar: 810,
    cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.49, cloudHazeTint: '#efb593', cloudHazeTintAmount: 0.7,
    brushwork: 0.8, washWidth: 0.8, cloudDensity: 1.15, distantWisps: 0.08,
    cloudBillows: 0.92, cloudEdgeSoft: 0.35, cloudBrushAmount: 0.17, cloudBrushSoft: 1.15,
    cloudHighlightSoftness: 0.74, cloudAwaySoftness: 0.76,
    cloudAOAmount: 0.72, cloudBounceAmount: 0.56,
    directionalClouds: 1, cloudHalfToneWidth: 0.55, cloudSkylight: 0.15, cloudShadowSoftness: 0.32,
    distantCloudContrast: 0.64, cloudFadeDistance: 2360,
    ...awayPigments('#343e76', '#6271b0', '#ec8d8d', '#ffa66b', '#ffc08b'),
    ...pigments('#645082', '#9786b1', '#feb998', '#fff1b1', '#ffc079'),
  },
  // High, milky daylight. Keep the blue in the folds and a thin blush
  // on the opposite horizon below the pale glaze on the towers.
  'Porcelain': {
    ...BASE, sunHeight: 34, sunTurn: 327, sunSize: 1.15, sunGlow: 0.68, exposureComp: 0.1,
    sunSpread: 68, horizonScale: 1.12, directionalSky: 0.53, directionalHaze: 0.46,
    skyZenith: '#364d9b', skyMid: '#819fdf', skyHorizon: '#f2e0ea', skyGlow: '#fff3de', skyAnti: '#c0bde4', skySun: '#fffbee',
    sunlightColour: '#ffe2cf', sunlightMix: 0.51, ambientBounceColour: '#b4c9ff', ambientBounceMix: 0.66,
    sunIntensity: 1.03, distantSunlight: 1.12, buildingSpecular: 0.93, buildingBounce: 0.58, skyFill: 2.7, lightSoftness: 0.51,
    shadowStrength: 0.91, cloudShadowStrength: 0.28, cloudShadeMix: 0.52, shadowEven: 0.63, localShadowDepth: 0.43,
    localShadowStart: 180, localShadowFade: 2920, localShadowOpacity: 0.97, lightSkyBlend: 0.09, lightSkyFade: 1260,
    skyShadowDarkenFactor: 0.32, skyShadowContrast: 0.47, skyShadowFill: 0.8,
    buildingTint: '#fff4f3', buildingLight: 1.6, buildingSat: 0.49, gradeContrast: 1.04, gradeSat: 1.02,
    directionalBuildings: 0.8, buildingAwayLit: '#fff2df', buildingAwayShade: '#798cc5',
    buildingAwaySunlight: 0.94, buildingAwayBounce: 0.76, buildingAwaySpecular: 0.85,
    windowDepth: 0.56, buildingAwayWindowDepth: 0.7, windowFadeDistance: 2280,
    haze: 7, hazeShadows: 0.96, hazeLiftLimit: 0.03, hazeHighlightFade: 0.14, hazeProfile: haze(
      [145, 0, '#93aade', 0], [610, 0.04, '#9bb9e5', 0.39], [1550, 0.14, '#b4c8ec', 0.55],
      [3020, 0.36, '#d3dbf2', 0.61], [5600, 0.76, '#fbeaed', 0.46]),
    cloudHazeHeight: 220, cloudHazeFalloff: 0.7, cloudHazeNear: 95, cloudHazeFar: 810,
    cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.39, cloudHazeTint: '#afcaf9', cloudHazeTintAmount: 0.6,
    edgeSketch: 0.78, edgeReach: 255, brushwork: 0.52, cloudDensity: 0.97, cloudBillows: 0.85,
    cloudOutlineWidth: 1.2, cloudEdgeSoft: 0.64, cloudBrushAmount: 0.21, cloudBrushSoft: 1.6,
    cloudAOAmount: 0.47, cloudBounceAmount: 0.92, cloudHighlightSoftness: 0.62,
    directionalClouds: 0.83, cloudHalfToneWidth: 0.54, cloudSkylight: 0.27, cloudShadowSoftness: 0.37,
    cloudAwaySoftness: 0.94, distantCloudContrast: 0.64, cloudFadeDistance: 2670,
    ...awayPigments('#5767a4', '#919fda', '#ded8f4', '#ffeade', '#ccdafa'),
    ...pigments('#5069a8', '#96b1e6', '#e4eafa', '#fffaf1', '#c9deff'),
  },
  // A yellow shaft across deep green banks. Carry the cooler reflected
  // light up through the cloud bases and into the shaded limestone.
  'Jade tide': {
    ...BASE, sunHeight: 21, sunTurn: 4, sunSize: 1.4, sunGlow: 1.27, exposureComp: -0.3,
    sunSpread: 38, horizonScale: 0.92, directionalSky: 0.88, directionalHaze: 0.82,
    skyZenith: '#133654', skyMid: '#167979', skyHorizon: '#9cdcb8', skyGlow: '#ffe9a3', skyAnti: '#47bba6', skySun: '#fff6c7',
    sunlightColour: '#ffda79', sunlightMix: 0.76, ambientBounceColour: '#6bc9bc', ambientBounceMix: 0.68,
    sunIntensity: 1.08, distantSunlight: 1.25, buildingSpecular: 0.98, buildingBounce: 0.57, skyFill: 2.55, lightSoftness: 0.38,
    shadowStrength: 0.95, cloudShadowStrength: 0.34, cloudShadeMix: 0.62, shadowEven: 0.56, localShadowDepth: 0.43,
    localShadowStart: 150, localShadowFade: 2580, localShadowOpacity: 0.98, lightSkyBlend: 0.08, lightSkyFade: 1280,
    skyShadowDarkenFactor: 0.32, skyShadowContrast: 0.54, skyShadowFill: 0.78,
    buildingTint: '#f3ece3', buildingLight: 1.55, buildingSat: 0.63, gradeContrast: 1.06, gradeSat: 1.05,
    directionalBuildings: 0.93, buildingAwayLit: '#ffda87', buildingAwayShade: '#397c82',
    buildingAwaySunlight: 1.12, buildingAwayBounce: 0.72, buildingAwaySpecular: 0.82,
    windowDepth: 0.62, buildingAwayWindowDepth: 0.75, windowFadeDistance: 2210,
    haze: 11, hazeShadows: 0.92, hazeLiftLimit: 0.03, hazeHighlightFade: 0.28, hazeProfile: haze(
      [105, 0, '#4a8583', 0], [560, 0.043, '#559a8c', 0.52], [1320, 0.19, '#7dc39e', 0.66],
      [2660, 0.46, '#c1de99', 0.67], [5060, 0.85, '#ffecab', 0.54, 1]),
    cloudHazeHeight: 360, cloudHazeFalloff: 0.58, cloudHazeNear: 80, cloudHazeFar: 820,
    cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.57, cloudHazeTint: '#5fafac', cloudHazeTintAmount: 0.77,
    edgeSketch: 1.08, edgeReach: 335, brushwork: 0.81, cloudDensity: 1.23, distantWisps: 0.12,
    cloudBillows: 1.12, cloudOutlineWidth: 1.7, cloudEdgeSoft: 0.38, cloudBrushAmount: 0.28, cloudBrushSoft: 1.32,
    cloudAOAmount: 0.64, cloudBounceAmount: 0.78,
    directionalClouds: 0.94, cloudHalfToneWidth: 0.51, cloudSkylight: 0.19, cloudShadowSoftness: 0.32,
    cloudAwaySoftness: 0.87, distantCloudContrast: 0.67, cloudFadeDistance: 2490,
    ...awayPigments('#123853', '#286775', '#6eb8a5', '#ffda86', '#71e4cb'),
    ...pigments('#1e3a61', '#2e797e', '#b3d99b', '#fff1a5', '#83e3be'),
  },
  // The low sun picks out a cream edge above raspberry half-tones.
  // Let the opposite sky carry the pink into cooler violet shadows.
  'Wild rose': {
    ...BASE, sunHeight: 6, sunTurn: 49, sunSize: 1.95, sunGlow: 1.42, exposureComp: -0.2,
    hazeHeightDropOff: true, hazeHalfHeight: 1800,
    sunSpread: 39, horizonScale: 0.94, directionalSky: 0.94, directionalHaze: 0.86,
    skyZenith: '#362769', skyMid: '#964595', skyHorizon: '#ff7394', skyGlow: '#ffcb98', skyAnti: '#c85c9e', skySun: '#fff2cb',
    sunlightColour: '#ff996e', sunlightMix: 0.78, ambientBounceColour: '#9387db', ambientBounceMix: 0.62,
    sunIntensity: 1.1, distantSunlight: 1.35, buildingSpecular: 0.92, buildingBounce: 0.62, skyFill: 2.6, lightSoftness: 0.44,
    shadowStrength: 0.93, cloudShadowStrength: 0.28, cloudShadeMix: 0.62, shadowEven: 0.56, localShadowDepth: 0.47,
    localShadowStart: 135, localShadowFade: 2450, localShadowOpacity: 0.95, lightSkyBlend: 0.1, lightSkyFade: 1140,
    skyShadowDarkenFactor: 0.3, skyShadowContrast: 0.49, skyShadowFill: 0.76,
    buildingTint: '#f9e4f0', buildingLight: 1.48, buildingSat: 0.46, gradeContrast: 1.05, gradeSat: 1.02,
    directionalBuildings: 0.96, buildingAwayLit: '#ffb2a3', buildingAwayShade: '#895698',
    buildingAwaySunlight: 0.93, buildingAwayBounce: 0.65, buildingAwaySpecular: 0.67,
    windowDepth: 0.57, buildingAwayWindowDepth: 0.68, windowFadeDistance: 1960,
    haze: 12, hazeShadows: 0.85, hazeLiftLimit: 0.03, hazeHighlightFade: 0.32, hazeProfile: haze(
      [90, 0, '#914895', 0], [480, 0.043, '#ad5799', 0.55], [1250, 0.2, '#d96797', 0.66],
      [2430, 0.49, '#ff8699', 0.61, 1], [4820, 0.91, '#ffb89c', 0.52, 1]),
    cloudHazeHeight: 315, cloudHazeFalloff: 0.61, cloudHazeNear: 75, cloudHazeFar: 760,
    cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.5, cloudHazeTint: '#9d68b3', cloudHazeTintAmount: 0.76,
    edgeSketch: 0.88, brushwork: 0.62, cloudDensity: 1.12, distantWisps: 0.1,
    cloudBillows: 0.95, cloudOutlineWidth: 1.4, cloudEdgeSoft: 0.54, cloudBrushAmount: 0.23, cloudBrushSoft: 1.5,
    cloudAOAmount: 0.55, cloudBounceAmount: 0.64, cloudHighlightSoftness: 0.48,
    directionalClouds: 0.97, cloudHalfToneWidth: 0.57, cloudSkylight: 0.18, cloudShadowSoftness: 0.4,
    cloudAwaySoftness: 0.96, distantCloudContrast: 0.6, cloudFadeDistance: 2270,
    ...awayPigments('#281e5e', '#573a8e', '#d863a4', '#ffb89a', '#fa89c4'),
    ...pigments('#36286b', '#774686', '#ff7890', '#ffe2a8', '#ff98b5'),
  },
  // A cool disc above the horizon gives the effect of moonlight while
  // still catching the edges of the roofs and the tops of the banks.
  'Moonstone': {
    ...BASE, sunHeight: 8, sunTurn: 2, sunSize: 3.8, sunGlow: 0.58, exposureComp: -0.9,
    sunSpread: 31, horizonScale: 0.88, directionalSky: 0.9, directionalHaze: 0.78,
    skyZenith: '#080e26', skyMid: '#13376b', skyHorizon: '#5584b6', skyGlow: '#a4e4ef', skyAnti: '#414f8f', skySun: '#e3fcff',
    sunlightColour: '#c6ecff', sunlightMix: 0.94, ambientBounceColour: '#6a8ade', ambientBounceMix: 0.78,
    sunIntensity: 0.88, distantSunlight: 1, buildingSpecular: 1.28, buildingBounce: 0.51, skyFill: 2.85, lightSoftness: 0.48,
    shadowStrength: 0.94, cloudShadowStrength: 0.29, cloudShadeMix: 0.7, shadowEven: 0.76, localShadowDepth: 0.45,
    localShadowStart: 115, localShadowFade: 2770, localShadowOpacity: 0.98, lightSkyBlend: 0.07, lightSkyFade: 1340,
    skyShadowDarkenFactor: 0.32, skyShadowContrast: 0.45, skyShadowFill: 0.8,
    buildingTint: '#a0b8e6', buildingLight: 1.24, buildingSat: 0.31, gradeContrast: 1.01, gradeSat: 0.94,
    directionalBuildings: 0.88, buildingAwayLit: '#b3dbff', buildingAwayShade: '#454b89',
    buildingAwaySunlight: 0.87, buildingAwayBounce: 0.62, buildingAwaySpecular: 0.83,
    windowDepth: 0.65, buildingAwayWindowDepth: 0.75, windowFadeDistance: 2110,
    haze: 9, hazeShadows: 0.88, hazeLiftLimit: 0.02, hazeHighlightFade: 0.16, hazeProfile: haze(
      [130, 0, '#33497b', 0], [600, 0.035, '#385591', 0.49], [1450, 0.14, '#4578aa', 0.58],
      [2840, 0.48, '#6cb0d5', 0.63], [5300, 0.89, '#abdcec', 0.48]),
    cloudHazeHeight: 390, cloudHazeFalloff: 0.62, cloudHazeNear: 80, cloudHazeFar: 870,
    cloudHazeNearStrength: 0.06, cloudHazeFarStrength: 0.52, cloudHazeTint: '#547fbe', cloudHazeTintAmount: 0.74,
    edgeSketch: 0.72, edgeReach: 245, brushwork: 0.54, cloudDensity: 1.04, distantWisps: 0.06,
    cloudBillows: 0.84, cloudOutlineWidth: 1.25, cloudEdgeSoft: 0.62, cloudBrushAmount: 0.2, cloudBrushSoft: 1.6,
    cloudAOAmount: 0.58, cloudBounceAmount: 0.71,
    directionalClouds: 0.91, cloudHalfToneWidth: 0.47, cloudSkylight: 0.15, cloudShadowSoftness: 0.43,
    cloudAwaySoftness: 0.93, distantCloudContrast: 0.62, cloudFadeDistance: 2430,
    ...awayPigments('#14173f', '#333c78', '#686fba', '#b2c9ef', '#708cdf'),
    ...pigments('#13234d', '#2c4d85', '#5f9cca', '#ccf8ff', '#77c8ef'),
  },
  // Rain still falls through a break in the clouds. Keep a strip of gold
  // low in the sky so it reflects in the wet concrete between the flowers.
  'Sunshower': {
    ...BASE, rain: 0.26, wetness: 0.92, sunHeight: 10, sunTurn: 39, sunSize: 1.55, sunGlow: 1.68, exposureComp: -0.3,
    sunSpread: 27, horizonScale: 0.79, directionalSky: 0.97, directionalHaze: 0.91,
    skyZenith: '#102348', skyMid: '#236093', skyHorizon: '#ffb36c', skyGlow: '#ffdc72', skyAnti: '#6290bc', skySun: '#fffce4',
    sunlightColour: '#ffb449', sunlightMix: 0.83, ambientBounceColour: '#7aa2d3', ambientBounceMix: 0.65,
    sunIntensity: 1.18, distantSunlight: 1.35, buildingSpecular: 1.42, buildingBounce: 0.58, skyFill: 2.5, lightSoftness: 0.31,
    shadowStrength: 0.96, cloudShadowStrength: 0.36, cloudShadeMix: 0.68, shadowEven: 0.6, localShadowDepth: 0.47,
    localShadowStart: 120, localShadowFade: 2320, localShadowOpacity: 0.96, lightSkyBlend: 0.07, lightSkyFade: 1240,
    skyShadowDarkenFactor: 0.32, skyShadowContrast: 0.52, skyShadowFill: 0.8,
    buildingTint: '#f8ebdb', buildingLight: 1.46, buildingSat: 0.58, gradeContrast: 1.06, gradeSat: 1.05,
    directionalBuildings: 0.92, buildingAwayLit: '#ffcf75', buildingAwayShade: '#4f6796',
    buildingAwaySunlight: 1.09, buildingAwayBounce: 0.68, buildingAwaySpecular: 0.93,
    windowDepth: 0.6, buildingAwayWindowDepth: 0.73, windowFadeDistance: 1830,
    haze: 15, hazeShadows: 0.86, hazeLiftLimit: 0.025, hazeHighlightFade: 0.39, hazeProfile: haze(
      [85, 0, '#455681', 0], [415, 0.046, '#526d96', 0.56], [1150, 0.22, '#ad9895', 0.65],
      [2320, 0.53, '#ffb75e', 0.68, 1], [4720, 0.9, '#ffe096', 0.58, 2]),
    cloudHazeHeight: 460, cloudHazeFalloff: 0.61, cloudHazeNear: 65, cloudHazeFar: 740,
    cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.62, cloudHazeTint: '#667da4', cloudHazeTintAmount: 0.81,
    edgeSketch: 0.95, brushwork: 0.7, cloudDensity: 1.3, distantWisps: 0.09,
    cloudBillows: 1.13, cloudOutlineWidth: 1.5, cloudEdgeSoft: 0.41, cloudBrushAmount: 0.24, cloudBrushSoft: 1.35,
    cloudAOAmount: 0.65, cloudBounceAmount: 0.68,
    directionalClouds: 0.98, cloudHalfToneWidth: 0.48, cloudSkylight: 0.14, cloudShadowSoftness: 0.36,
    cloudAwaySoftness: 0.9, distantCloudContrast: 0.55, cloudFadeDistance: 2110,
    ...awayPigments('#192844', '#405781', '#899bbc', '#ffb956', '#87b8e8'),
    ...pigments('#1e3459', '#476889', '#f2b26d', '#ffec99', '#ffcb83'),
  },
  // Start with the light over the player's shoulder. Peach catches the
  // tops of the tall banks above bands of lilac and periwinkle.
  'Wisteria': {
    ...BASE, sunHeight: 25, sunTurn: 244, sunSize: 1.25, sunGlow: 1.06, exposureComp: -0.1,
    sunSpread: 54, horizonScale: 1.06, directionalSky: 0.74, directionalHaze: 0.67,
    skyZenith: '#3b3887', skyMid: '#8273ce', skyHorizon: '#ffbede', skyGlow: '#ffe1c2', skyAnti: '#bd93ec', skySun: '#fff6df',
    sunlightColour: '#ffc1a4', sunlightMix: 0.72, ambientBounceColour: '#a799f6', ambientBounceMix: 0.68,
    sunIntensity: 1.1, distantSunlight: 1.14, buildingSpecular: 0.68, buildingBounce: 0.6, skyFill: 2.7, lightSoftness: 0.45,
    shadowStrength: 0.92, cloudShadowStrength: 0.29, cloudShadeMix: 0.64, shadowEven: 0.61, localShadowDepth: 0.39,
    localShadowStart: 160, localShadowFade: 2760, localShadowOpacity: 0.96, lightSkyBlend: 0.08, lightSkyFade: 1280,
    skyShadowDarkenFactor: 0.31, skyShadowContrast: 0.5, skyShadowFill: 0.78,
    buildingTint: '#ffebe8', buildingLight: 1.57, buildingSat: 0.58, gradeContrast: 1.04, gradeSat: 1.03,
    directionalBuildings: 0.94, buildingAwayLit: '#ffd0bd', buildingAwayShade: '#7865bc',
    buildingAwaySunlight: 1.1, buildingAwayBounce: 0.68, buildingAwaySpecular: 0.83,
    windowDepth: 0.57, buildingAwayWindowDepth: 0.72, windowFadeDistance: 2310,
    haze: 9, hazeShadows: 0.94, hazeLiftLimit: 0.03, hazeHighlightFade: 0.22, hazeProfile: haze(
      [115, 0, '#8e7cc9', 0], [580, 0.042, '#a58edf', 0.51], [1410, 0.17, '#ca9bdb', 0.64],
      [2650, 0.42, '#faafd3', 0.63], [5140, 0.86, '#ffdebb', 0.5]),
    cloudHazeHeight: 345, cloudHazeFalloff: 0.58, cloudHazeNear: 90, cloudHazeFar: 805,
    cloudHazeNearStrength: 0.06, cloudHazeFarStrength: 0.5, cloudHazeTint: '#c097d9', cloudHazeTintAmount: 0.72,
    edgeSketch: 0.85, brushwork: 0.65, cloudDensity: 1.1, cloudBillows: 1.07, cloudBlend: 0.79,
    cloudOutlineWidth: 1.4, cloudEdgeSoft: 0.47, cloudBrushAmount: 0.24, cloudBrushSoft: 1.5,
    cloudAOAmount: 0.57, cloudBounceAmount: 0.85, cloudHighlightSoftness: 0.54,
    directionalClouds: 0.96, cloudHalfToneWidth: 0.63, cloudSkylight: 0.25, cloudShadowSoftness: 0.37,
    cloudAwaySoftness: 0.86, distantCloudContrast: 0.68, cloudFadeDistance: 2620,
    ...awayPigments('#423988', '#8266c7', '#eea1db', '#ffdcc4', '#dca8fc'),
    ...pigments('#534795', '#967ac9', '#ffc0dc', '#fff0cf', '#ffbedb'),
  },
  // After sunset the green light comes from the sky. Let it skim the
  // crests and leave the low mist blue-violet between the towers.
  'Polar glow': {
    ...BASE, sunHeight: -1, sunTurn: 198, sunSize: 0, sunGlow: 0, exposureComp: -0.4,
    sunSpread: 48, horizonScale: 0.86, directionalSky: 0.83, directionalHaze: 0.72,
    skyZenith: '#101138', skyMid: '#145e75', skyHorizon: '#68c8be', skyGlow: '#a6ffcc', skyAnti: '#5475ac', skySun: '#b7ffe8',
    sunlightColour: '#98ffe3', sunlightMix: 0.73, ambientBounceColour: '#789af3', ambientBounceMix: 0.72,
    sunIntensity: 1, distantSunlight: 0, buildingSpecular: 0.36, buildingBounce: 0.58, skyFill: 3.65, lightSoftness: 0.61,
    shadowStrength: 0.88, cloudShadowStrength: 0.26, cloudShadeMix: 0.47, shadowEven: 0.44, localShadowDepth: 0.56,
    localShadowStart: 100, localShadowFade: 2420, localShadowOpacity: 0.95, lightSkyBlend: 0.08, lightSkyFade: 1140,
    skyShadowDarkenFactor: 0.48, skyShadowContrast: 0.53, skyShadowFill: 0.51,
    buildingTint: '#c5ddff', buildingLight: 1.4, buildingSat: 0.38, gradeContrast: 1.02, gradeSat: 1.03,
    directionalBuildings: 0.84, buildingAwayLit: '#abfff0', buildingAwayShade: '#6360bf',
    buildingAwaySunlight: 1, buildingAwayBounce: 0.8, buildingAwaySpecular: 0.64,
    windowDepth: 0.56, buildingAwayWindowDepth: 0.66, windowFadeDistance: 1870,
    haze: 11, hazeShadows: 0.84, hazeLiftLimit: 0.01, hazeHighlightFade: 0.09, hazeProfile: haze(
      [90, 0, '#2d4281', 0], [480, 0.045, '#315899', 0.54], [1320, 0.18, '#327c9b', 0.71],
      [2630, 0.41, '#63c2b2', 0.7, 1], [5130, 0.82, '#adf8c8', 0.57]),
    cloudHazeHeight: 425, cloudHazeFalloff: 0.53, cloudHazeNear: 75, cloudHazeFar: 830,
    cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.58, cloudHazeTint: '#4579b2', cloudHazeTintAmount: 0.82,
    edgeSketch: 0.76, edgeReach: 240, brushwork: 0.5, cloudDensity: 0.95, distantWisps: 0.14,
    cloudBillows: 0.83, cloudOutlineWidth: 1.3, cloudEdgeSoft: 0.69, cloudBrushAmount: 0.21, cloudBrushSoft: 1.75,
    cloudAOAmount: 0.49, cloudBounceAmount: 0.96,
    directionalClouds: 0.94, cloudHalfToneWidth: 0.8, cloudSkylight: 0.11, cloudShadowSoftness: 0.31,
    cloudAwaySoftness: 0.96, distantCloudContrast: 0.54, cloudFadeDistance: 2130,
    ...awayPigments('#211a56', '#514c98', '#749ac8', '#91dfda', '#96bef1'),
    ...pigments('#132957', '#275889', '#53bda9', '#c4ffd4', '#68ded9'),
  },
};

// One shallow layer wraps the lower storeys. The two directions retain
// their own tint, shadow response and distance curve.
const BANK_MIST = {
  cloudHazeHeight: 335, cloudHazeFalloff: 0.83, cloudHazeNear: 60, cloudHazeFar: 500,
  cloudHazeNearStrength: 0.24, cloudHazeFarStrength: 0.73,
};
const BANK_SETTINGS = { ...BANK_MIST, windowFadeDistance: 440, edgeOpacity: 0.36 };
const skiesV15: Record<string, Look> = Object.fromEntries(
  Object.entries(skiesV14).map(([name, look]) => [name, { ...look, ...BANK_SETTINGS }]));
// Revision 16. At 23 to 36% a roof under a dense cloud kept nearly all its
// sun, so the clouds' shadows didn't read on the city.
const CLOUD_SHADOWS = { cloudShadowStrength: 0.8 };
const skiesV16: Record<string, Look> = Object.fromEntries(
  Object.entries(skiesV15).map(([name, look]) => [name, { ...look, ...CLOUD_SHADOWS }]));
// Shorter late-afternoon shadows and more sky on the open shoulders.
// Keep the deep ink in the creases and the original light on the city.
const apricotLight = {
  sunHeight: 23, cloudDensity: 0.85, cloudAOAmount: 0.45, cloudBounceAmount: 0.9,
  cloudSkylight: 0.48, cloudShadowSoftness: 0.35,
};
const skiesV17: Record<string, Look> = {
  ...skiesV16, 'Apricot sky': { ...skiesV16['Apricot sky'], ...apricotLight },
};
// Soar2 reads these as incident light. The original renderer continues
// to use the painted colours already stored in the preset.
const environmentPresets = {
  'Apricot sky': {
    ambientSource: 'Gradient', ambientIntensity: 1.24,
    ambientSky: '#c8baff', ambientEquator: '#9486b0', ambientGround: '#c084a6',
    lightColour: '#ffdf8d', skyTint: '#ffbfd1',
  },
  'Last embers': {
    ambientSource: 'Gradient', ambientIntensity: 1.42,
    ambientSky: '#bfa6ff', ambientEquator: '#a4a7cc', ambientGround: '#c489a5',
    lightColour: '#ffe9d2', skyTint: '#493b9f',
  },
} as const;
const skiesV18: Record<string, Look> = {
  ...skiesV17,
  'Apricot sky': { ...skiesV17['Apricot sky'], ...environmentPresets['Apricot sky'] },
  'Last embers': { ...skiesV17['Last embers'], ...environmentPresets['Last embers'] },
};
// Clear day also supplies defaults omitted by older shared links. Keep
// that reference fixed, even when the active renderer uses a new grade.
export const CLEAR = skiesV18['Clear day'];
const forward = requestedRenderer(new URLSearchParams(globalThis.location?.search)) === 'soar2';
export const SKIES = forward ? forwardPresets(skiesV18) : skiesV18;
// Retired names can still be the basis of hand-painted looks.
const colourSources = forward ? { ...skiesV18, ...SKIES } : SKIES;

export function cloudLook(sunHeight: number, name = 'Clear day') {
  return Object.hasOwn(colourSources, name) ? cloudColoursAt(sunHeight, colourSources[name]) : hourColours(sunHeight);
}

export function skyLook(sunHeight: number, name = 'Clear day') {
  return skyColoursAt(sunHeight, Object.hasOwn(colourSources, name) ? colourSources[name] : undefined);
}

function originalColours(height: number, name: string) {
  if (name.startsWith('v3:')) {
    const previous = Object.hasOwn(v3.SKIES, name.slice(3)) && v3.SKIES[name.slice(3)];
    if (previous) return { ...cloudColoursAt(height, previous), ...skyColoursAt(height, previous) };
  }
  if (name.startsWith('legacy:')) return legacy.lookColours(height, name.slice(7));
  return { ...cloudLook(height, name), ...skyLook(height, name) };
}

export function lookColours(height: number, name = 'Clear day') {
  const preset = Object.hasOwn(colourSources, name) ? colourSources[name] : undefined;
  return { ...originalColours(height, name), ...awayColoursAt(height, preset) };
}

/** Move unedited swatches with the sun, leaving hand-picked colours in place. */
export function setSunHeight(look: Pick<Look, 'sunHeight' | typeof ORIGINAL_KEYS[number]> &
  Partial<Pick<Look, typeof AWAY_KEYS[number]>> & { cloudPalette: string }, height: number) {
  const was = lookColours(look.sunHeight, look.cloudPalette), now = lookColours(height, look.cloudPalette);
  for (const k of HOUR_KEYS) if (look[k] === was[k]) look[k] = now[k];
  look.sunHeight = height;
}

export const PALETTE_REV = 18;
const rainV13 = {
  cloudShadowStrength: 0.38, buildingSat: 0.21, gradeContrast: 1.08, gradeSat: 0.22, gradeTintAmount: 0.68,
  cloudAOAmount: 0.64, cloudBounceAmount: 0.52, cloudSkylight: 0.19,
  cloudAwayDeep: '#13243e', cloudAwayShade: '#304865', cloudAwayMid: '#577897',
  cloudColDeep: '#243957', cloudColShade: '#4a6885',
};
const replacements: Record<string, string> = {
  'Sunset fire': 'Last embers', 'Violet dusk': 'Blue hour', Dreamscape: 'First light', 'Emerald world': 'High summer',
};

// The previous warm horizons turned brown when seen away from the sun.
// These swatches follow the hour, so compare them at the saved sun height.
const previousColours: Partial<Record<string, Partial<Look>>> = {
  'Golden hour': {
    skyMid: '#728fba', skyHorizon: '#ffbe75', skyAnti: '#d3aba2',
    ...pigments('#544d76', '#948da5', '#efb576', '#fff1a9', '#ffd07c'),
  },
  'Last embers': { skyMid: '#804d65', skyAnti: '#80567d', cloudColShade: '#665273', cloudColMid: '#be6350' },
  'Apricot sky': { skyMid: '#958ac8', skyAnti: '#eb9eac', cloudColShade: '#b08ba7', cloudColMid: '#ffbc7a' },
};

const goldenColoursV6 = {
  skyZenith: '#354f88', skyMid: '#376cc0', skyHorizon: '#f5c28e', skyGlow: '#ffe990', skyAnti: '#57b7f0', skySun: '#ffdc70',
  ...pigments('#2d3a6b', '#687aba', '#ebb699', '#fff2bc', '#ffc27b'),
};
// Non-colour settings are upgraded as a group only on an unedited look.
const goldenLightingV6 = {
  exposureComp: -0.1, directionalSky: 0.86, directionalHaze: 0.88, distantSunlight: 1.1, buildingSpecular: 1.2,
  lightSoftness: 0.38, localShadowStart: 120, localShadowFade: 2840, skyShadowDarkenFactor: 0.3,
  buildingLight: 1.6, gradeContrast: 1.06, gradeSat: 1.07, hazeShadows: 1.1, hazeLiftLimit: 0.03,
  hazeProfile: haze(
    [120, 0, '#a898bf', 0], [490, 0.05, '#bba6b1', 0.36], [1300, 0.2, '#e7b48a', 0.52],
    [2600, 0.45, '#ffc968', 0.62], [5250, 0.78, '#ffe3a3', 0.62, 1]),
  cloudHazeHeight: 340, cloudHazeFalloff: 0.58, cloudHazeFarStrength: 0.56, cloudHazeTint: '#c2a6a8',
  cloudHazeTintAmount: 0.67, brushwork: 0.72, cloudDensity: 1.06, cloudOutlineWidth: 1.7, cloudBrushSoft: 1.3,
  cloudBounceAmount: 0.86, cloudAOAmount: 0.6, cloudBillows: 1, cloudEdgeSoft: 0.5, cloudBrushAmount: 0.35,
};
const goldenColoursV7 = {
  skyMid: '#3777b9', skyAnti: '#94c4ee',
  ...pigments('#263c62', '#6886ac', '#e9bd9a', '#ffe3a4', '#ffda97'),
};
// Compare complete presets so a hand-painted wall or custom shadow survives a reload.
const lightingV7: Record<string, Partial<Look>> = {
  'Clear day': { buildingBounce: 0.56, cloudShadowStrength: 0.53, localShadowDepth: 0.7 },
  'First light': { buildingBounce: 0.6, cloudShadowStrength: 0.44, skyShadowFill: 0.72 },
  'Morning mist': { buildingBounce: 0.36, cloudShadowStrength: 0.28, localShadowDepth: 0.34 },
  'High summer': { buildingBounce: 0.45, cloudShadowStrength: 0.62, shadowEven: 0.45 },
  'Storm light': { buildingBounce: 0.59, cloudShadowStrength: 0.45, shadowEven: 0.4, localShadowDepth: 0.4, ambientBounceMix: 0.45 },
  'Golden hour': {
    ambientBounceColour: '#a596cf', ambientBounceMix: 0.46, buildingSpecular: 0.92, lightSoftness: 0.4,
    cloudShadowStrength: 0.64, cloudShadeMix: 0.74, shadowEven: 0.5, localShadowDepth: 0.48,
    skyShadowDarkenFactor: 0.49, skyShadowFill: 0.7, buildingLight: 1.34, buildingSat: 0.56, hazeLiftLimit: 0.02,
    hazeShadows: 0.65, cloudHazeHeight: 340, cloudHazeFarStrength: 0.72, cloudHazeTint: '#b5acae',
    cloudHazeTintAmount: 0.72, ao: 1.05, washStrength: 0.8,
  },
  'Last embers': {
    ambientBounceColour: '#8d78a4', ambientBounceMix: 0.45, buildingBounce: 0.62, cloudShadowStrength: 0.38,
    localShadowDepth: 0.46, skyShadowFill: 0.66,
  },
  'Blue hour': {
    buildingBounce: 0.51, cloudShadowStrength: 0.38, shadowEven: 0.32, cloudShadeMix: 0.42, skyShadowFill: 0.54,
    buildingLight: 1.3,
  },
  'Wind garden': { buildingBounce: 0.44, cloudShadowStrength: 0.5, shadowEven: 0.5 },
  'Apricot sky': {
    ambientBounceMix: 0.36, buildingBounce: 0.55, cloudShadowStrength: 0.58, localShadowDepth: 0.45,
    skyShadowFill: 0.71,
  },
};

// Only replace the former colours when every setting matches the old preset.
const lightingV12: Record<string, Partial<Look>> = {
  'Apricot sky': {
    buildingAwayLit: '#ffeed3', buildingAwayShade: '#746faa', buildingAwaySunlight: 0.79,
    buildingAwayBounce: 0.54, buildingAwaySpecular: 0.82, buildingAwayWindowDepth: 0.68,
    cloudAwayMid: '#d99baf', cloudAwayLit: '#ffe69d',
  },
};

// Revision 11 used the same distance curve and mist on both sides.
const lightingV11: Record<string, Partial<Look>> = {
  'Clear day': {
    buildingAwayLit: '#fffaed', buildingAwayShade: '#7a9cc0', buildingAwaySunlight: 0.96, buildingAwayBounce: 0.78,
    ...awayPigments('#829dc4', '#aecbe7', '#cce3f4', '#f2efdf', '#bde2fb'),
  },
  'Blood dawn': {
    buildingAwayLit: '#fffbfb', buildingAwayShade: '#a74f59', buildingAwaySunlight: 0.22, buildingAwayBounce: 0.66,
    ...awayPigments('#3b192b', '#6b283b', '#a94446', '#ff7642', '#ff8c67'),
  },
  'First light': {
    buildingAwayLit: '#ffe6dc', buildingAwayShade: '#8586ac', buildingAwaySunlight: 0.85, buildingAwayBounce: 0.74,
    ...awayPigments('#3f436e', '#7380b0', '#a7a8cd', '#f3cbba', '#ffcbc2'),
  },
  'Morning mist': {
    localShadowDepth: 0.29, buildingAwayLit: '#fffaf2', buildingAwayShade: '#819fa3', buildingAwaySunlight: 0.95, buildingAwayBounce: 0.83,
    ...awayPigments('#648393', '#9ab8be', '#c0d5d6', '#eee7ce', '#bde7ef'),
  },
  'High summer': {
    buildingAwayLit: '#fff0d8', buildingAwayShade: '#719bc6', buildingAwaySunlight: 1, buildingAwayBounce: 0.74,
    ...awayPigments('#7599c3', '#a1c1e3', '#c2dcef', '#e7eff0', '#b2defc'),
  },
  'Storm light': {
    buildingAwayLit: '#fff5e5', buildingAwayShade: '#637e9c', buildingAwaySunlight: 0.69, buildingAwayBounce: 0.74,
    ...awayPigments('#203656', '#4c6682', '#8595a1', '#edba7d', '#8db7da'),
  },
  'Golden hour': {
    buildingAwayLit: '#fff3ef', buildingAwayShade: '#868ab4', buildingAwaySunlight: 0.86, buildingAwayBounce: 0.49,
    ...awayPigments('#41527b', '#7587b7', '#bba9ce', '#f7d4ae', '#ffe1c5'),
  },
  'Last embers': {
    buildingAwayLit: '#fff3ec', buildingAwayShade: '#877496', buildingAwaySunlight: 0.69, buildingAwayBounce: 0.66,
    ...awayPigments('#2e2a51', '#5b4e7f', '#91749d', '#ec8e70', '#c58ca9'),
  },
  'Blue hour': {
    buildingAwayLit: '#efedff', buildingAwayShade: '#7289be', buildingAwayBounce: 0.83,
    ...awayPigments('#1c2c55', '#495e91', '#909acf', '#e6adcc', '#949fd7'),
  },
  'Wind garden': {
    buildingAwayLit: '#ffffea', buildingAwayShade: '#759eaf', buildingAwaySunlight: 0.9, buildingAwayBounce: 0.73,
    ...awayPigments('#5c839a', '#91bcc6', '#c3dfdc', '#f4edc2', '#b5e4ea'),
  },
  'Apricot sky': {
    buildingAwayLit: '#ffefc8', buildingAwayShade: '#747da0', buildingAwaySunlight: 0.7, buildingAwayBounce: 0.46, cloudAwaySoftness: 0.52,
    ...awayPigments('#394277', '#787ba5', '#e9af8e', '#ffe599', '#f2b28d'),
  },
};

const lightingV10: Record<string, Partial<Look>> = {
  'Clear day': { cloudAwaySoftness: 0, cloudAwayBounce: '#81b1d6' },
  'Blood dawn': { cloudAwaySoftness: 0.8, cloudAwayBounce: '#b84446' },
  'First light': { cloudAwaySoftness: 0.74, cloudAwayBounce: '#8e8ac0', distantCloudContrast: 0.58, cloudHazeFarStrength: 0.58 },
  'Morning mist': { cloudAwaySoftness: 0.48, cloudAwayBounce: '#97c2c6' },
  'High summer': { cloudAwaySoftness: 0, cloudAwayBounce: '#78b3e4' },
  'Storm light': { cloudAwaySoftness: 0.74, cloudAwayBounce: '#628eb6', cloudHalfToneWidth: 0.41, cloudAwayLit: '#f2ba7b' },
  'Golden hour': { cloudAwaySoftness: 0.78, cloudAwayBounce: '#aab8f7', cloudHalfToneWidth: 0.41 },
  'Last embers': { cloudAwaySoftness: 0.72, cloudAwayBounce: '#79689f' },
  'Blue hour': { cloudAwaySoftness: 0.56, cloudAwayBounce: '#718dc3', cloudHalfToneWidth: 0.33 },
  'Wind garden': { cloudAwaySoftness: 0.55, cloudAwayBounce: '#82b9cb', cloudHalfToneWidth: 0.47 },
  'Apricot sky': {
    cloudAwaySoftness: 0, cloudHalfToneWidth: 0.44, cloudSkylight: 0.17, skyAnti: '#539ed9',
    buildingAwayLit: '#fff6f1', buildingAwayShade: '#7483ac', buildingAwaySunlight: 0.59, buildingAwayBounce: 0.42,
    ...awayPigments('#334475', '#6579a5', '#bb9dbb', '#f0bd94', '#75638c'),
  },
};

const cloudsV9 = (cloudHalfToneWidth: number, cloudSkylight: number, cloudAwayDeep: string,
  cloudAwayShade: string, cloudAwayMid: string, cloudAwayLit: string) =>
  ({ cloudHalfToneWidth, cloudSkylight, cloudAwayDeep, cloudAwayShade, cloudAwayMid, cloudAwayLit });
const lightingV9: Record<string, Partial<Look>> = {
  'Clear day': cloudsV9(0.31, 0.14, '#617eb0', '#97bade', '#c8e2f6', '#fff7dc'),
  'First light': cloudsV9(0.45, 0.18, '#343962', '#6978aa', '#a9a8d1', '#ffd5bd'),
  'Morning mist': cloudsV9(0.43, 0.17, '#577687', '#8fb1b8', '#bdd6d6', '#fff1cf'),
  'High summer': cloudsV9(0.24, 0.09, '#4568a2', '#749fd3', '#bad9f4', '#fff7dc'),
  'Storm light': cloudsV9(0.27, 0.16, '#182b48', '#425e7c', '#8296a2', '#ffd994'),
  'Golden hour': cloudsV9(0.27, 0.11, '#31416b', '#697bad', '#c8addb', '#ffe0b1'),
  'Last embers': cloudsV9(0.48, 0.14, '#28234b', '#54487c', '#9876a0', '#ff946c'),
  'Wind garden': cloudsV9(0.26, 0.15, '#406384', '#76aab9', '#c1dcdb', '#fff0bb'),
  'Apricot sky': cloudsV9(0.28, 0.06, '#1c2d57', '#51659a', '#c59dbe', '#ffce96'),
};

const lightingV8: Record<string, Partial<Look>> = {
  'Clear day': {
    buildingAwayLit: '#fff4e1', buildingAwayShade: '#849bc1', buildingAwaySunlight: 1, cloudSkylight: 0.18,
    ...awayPigments('#7895c3', '#aac9e8', '#d9eaf8', '#fff9e8', '#94c9f0'),
  },
  'First light': {
    skyAnti: '#a3beef', buildingAwayShade: '#8784ae', buildingAwaySunlight: 0.94, cloudSkylight: 0.25,
    ...awayPigments('#3c477b', '#7185bd', '#abb1d8', '#ffd4b0', '#a7b7ed'),
  },
  'Morning mist': {
    skyAnti: '#a2d4d3', buildingAwayShade: '#92a3ac', buildingAwayBounce: 0.89,
    ...awayPigments('#64819e', '#93b3c6', '#c7dce6', '#f4eddb', '#b1d3ed'),
  },
  'High summer': {
    buildingAwayLit: '#fff6e8', buildingAwayShade: '#7298c9', cloudSkylight: 0.13,
    ...awayPigments('#4e70ae', '#84b1e0', '#cce5fb', '#fffbed', '#87c4f1'),
  },
  'Storm light': {
    skyAnti: '#546f88', buildingAwayLit: '#fff0ce', buildingAwayShade: '#6889a4', buildingAwaySunlight: 0.99,
    buildingAwaySpecular: 0.86,
    ...awayPigments('#1c3054', '#49648a', '#819eb1', '#ffd987', '#6a9fcc'),
  },
  'Golden hour': {
    buildingAwayLit: '#fdf6ef', buildingAwayShade: '#a393af',
  },
  'Last embers': {
    skyAnti: '#6768c0', buildingAwayLit: '#ffebe1', buildingAwayShade: '#a181a2', buildingAwaySunlight: 0.89,
    buildingAwaySpecular: 0.68, cloudSkylight: 0.19,
    ...awayPigments('#2c2e56', '#594f88', '#9a78ae', '#ffa37c', '#9385cf'),
  },
  'Blue hour': {
    skyAnti: '#355d97', buildingAwayShade: '#7b92c4',
    ...awayPigments('#203364', '#485f99', '#848bc7', '#eba7bd', '#819fed'),
  },
  'Wind garden': {
    buildingAwayLit: '#fff6de', buildingAwayShade: '#7ea6b8', buildingAwaySunlight: 0.99,
    ...awayPigments('#456992', '#81b4c7', '#cce2e0', '#fff4cd', '#91cce1'),
  },
  'Apricot sky': {
    distantWisps: 0.2, cloudBillows: 1.05, cloudBrushAmount: 0.35, cloudAOAmount: 0.6,
    cloudBounceAmount: 0.83, directionalSky: 0.8, directionalHaze: 0.84, skyMid: '#8187c6',
    skyAnti: '#a39fea', localShadowStart: 100, localShadowFade: 2320,
    directionalBuildings: 0.88, buildingAwayLit: '#fff0de', buildingAwayShade: '#9f8cb1',
    buildingAwaySunlight: 0.96, buildingAwayBounce: 0.72, buildingAwaySpecular: 0.84,
    buildingAwayWindowDepth: 0.73, hazeLiftLimit: 0.04, hazeHighlightFade: 0.32, cloudHazeFarStrength: 0.53,
    cloudHazeTintAmount: 0.76, directionalClouds: 0.96, cloudHalfToneWidth: 0.46, cloudSkylight: 0.19,
    cloudShadowSoftness: 0.48, distantCloudContrast: 0.55, cloudFadeDistance: 2100,
    ...awayPigments('#53457f', '#877cb5', '#d3acce', '#ffd5ab', '#b09cde'),
    hazeProfile: haze(
      [130, 0, '#b18ac4', 0], [580, 0.045, '#b68cbe', 0.42], [1450, 0.18, '#e9a990', 0.58],
      [2950, 0.44, '#ffb58e', 0.6], [5350, 0.74, '#ffda9e', 0.62, 1]),
  },
};

const goldenBeforeBuildings = {
  washStrength: 0.56, cloudBillows: 0.7, cloudAOAmount: 0.57, cloudHalfToneWidth: 0.43,
  cloudSkylight: 0.18, cloudShadowSoftness: 0.46, distantCloudContrast: 0.57, cloudFadeDistance: 2150,
  ...awayPigments('#31416b', '#657eaf', '#c7b7df', '#ffcead', '#aab8f7'),
};

const previousFilters: Record<string, number> = {
  'High summer': 2, 'Storm light': 2, 'Morning mist': 3, 'Blue hour': 3, 'Wind garden': 1.5,
};

// Compare the entire saved look, including its curve and painted swatches.
// Before the wall wash was softened, cloudy and low-sun looks could lose
// all detail where cloud shadows, shelter and contact shading overlapped.
const previousShade: Partial<Record<string, Partial<Look>>> = {
  'High summer': { localShadowOpacity: 1 },
  'Storm light': { localShadowOpacity: 1, cloudShadowStrength: 0.87 },
  'Golden hour': { localShadowOpacity: 1 },
  'Last embers': { localShadowOpacity: 1, cloudShadowStrength: 0.68, cloudShadeMix: 0.7 },
  'Blue hour': { localShadowOpacity: 1, shadowEven: 0.1 },
  'Wind garden': { localShadowOpacity: 1 },
  'Apricot sky': { localShadowOpacity: 1 },
};
const previousWashes = [
  { cloudEdgeWash: 0.61, cloudBleed: 0.17, cloudBleedJitter: 1 },
  { cloudEdgeWash: 0.9, cloudBleed: 0.65, cloudBleedJitter: 0.9 },
];
const previousClearDay = {
  ambientBounceColour: '#96c5fa', ambientBounceMix: 0.52, cloudShadeMix: 0.3, localShadowDepth: 0.48,
};
const earlierClearDay = {
  ...previousClearDay, localShadowStart: 700, localShadowFade: 3200, hazeProfile: haze(
    [100, 0, '#91c1eb', 0], [540, 0.045, '#95c9f1', 0.25], [1350, 0.14, '#9acef1', 0.45],
    [3000, 0.27, '#acdbf3', 0.8], [5550, 0.4, '#aed7f1', 0.9]),
};
const previousDawnShadows = { shadowStrength: 0.92, localShadowDepth: 0.46, localShadowOpacity: 0.94 };
const roseDawn = {
  ...previousDawnShadows,
  skyZenith: '#24152d', skyMid: '#522747', skyHorizon: '#f74c26', skyGlow: '#ff8d2c', skyAnti: '#b9758d', skySun: '#ffe2ad',
  sunlightColour: '#ff5438', sunlightMix: 0.86, ambientBounceColour: '#b07a99', buildingAwayShade: '#846077', cloudHazeTint: '#a9573f',
  ...awayPigments('#381d35', '#65364e', '#985c6c', '#f87955', '#985776'),
  ...pigments('#351d3c', '#613049', '#e33d21', '#ff8e47', '#f55435'),
};
const indigoDawn = {
  ...roseDawn,
  skyZenith: '#171937', skyMid: '#3d305e', skyAnti: '#7185ce',
  sunlightColour: '#ff963c', sunlightMix: 0.81, ambientBounceColour: '#9381cd', buildingAwayShade: '#79799f',
  ...awayPigments('#2a2a51', '#54547d', '#8f7095', '#f99766', '#8881b2'),
  ...pigments('#301f40', '#553454', '#d84b22', '#ffb751', '#f47934'),
};
const previousLighting: Record<string, Partial<Look> | Partial<Look>[]> = {
  'Clear day': [
    previousClearDay, earlierClearDay,
    { ...earlierClearDay, cloudShadeMix: 0.74, localShadowDepth: 0.22, localShadowStart: 100, localShadowFade: 2600, hazeLiftLimit: 0.07 },
  ],
  'Blood dawn': [previousDawnShadows, roseDawn, indigoDawn, {
    ...indigoDawn,
    skyHorizon: '#fa4854', skyGlow: '#ff5840', sunlightColour: '#ff775a', cloudHazeTint: '#914860',
    cloudAwayLit: '#ef877f', cloudColMid: '#cd3f54', cloudColLit: '#ff9362', cloudBounceColour: '#e55162',
    hazeProfile: haze(
      [110, 0, '#634773', 0], [520, 0.046, '#75476d', 0.46], [1250, 0.21, '#af556b', 0.56],
      [2420, 0.65, '#ff7d64', 0.58], [4800, 0.95, '#ffb287', 0.63, 1]),
  }],
  'First light': { ambientBounceMix: 0.72, cloudShadeMix: 0.69, localShadowDepth: 0.22, lightSkyBlend: 0.1, lightSkyFade: 1480, skyShadowFill: 0.82, hazeLiftLimit: 0.06 },
  'Morning mist': [
    { shadowStrength: 0.85 },
    { shadowStrength: 0.85, hazeLiftLimit: 0.03 },
    { shadowStrength: 0.85, hazeLiftLimit: 0.07, skyShadowFill: 0.86, localShadowDepth: 0.21, hazeShadows: 1.2, lightSkyBlend: 0.16, distantSunlight: 0.85 },
  ],
  'Storm light': { ambientBounceMix: 0.72, localShadowDepth: 0.32, skyShadowFill: 0.93, hazeLiftLimit: 0.08 },
  'Golden hour': { ambientBounceMix: 0.68, localShadowDepth: 0.26, skyShadowFill: 0.78, hazeLiftLimit: 0.06 },
  'Last embers': { ambientBounceMix: 0.75, localShadowDepth: 0.28, skyShadowFill: 0.96, skyShadowDarkenFactor: 0.16, hazeLiftLimit: 0.08 },
  'Blue hour': { localShadowDepth: 0.14, skyShadowFill: 0.96, skyShadowDarkenFactor: 0.27, hazeLiftLimit: 0.08, lightSkyBlend: 0.12, cloudShadeMix: 0.62 },
  'Apricot sky': [
    { ambientBounceMix: 0.72, localShadowDepth: 0.23, skyShadowFill: 0.88, hazeLiftLimit: 0.07 },
    {
      skyAnti: '#fff1bc', buildingAwayLit: '#ffec9b', buildingAwayShade: '#9f5c81',
      buildingAwaySunlight: 0.8, buildingAwayBounce: 0.6, cloudAwaySoftness: 0.72, cloudSkylight: 0.24,
      ...awayPigments('#6c3765', '#9a628d', '#edac75', '#ffed99', '#ffbf74'),
    },
  ],
};

// Lighting revisions preserve custom skies and haze, even when the
// preset sliders themselves still have their original values.
function untouchedLight(saved: Record<string, unknown>, name: string, look: Look) {
  return matchesLook(saved as Look, look, true) && !saved.skyToward && !saved.skyFlat && !usesGradient(saved)
    && (saved.skyAway === undefined || (validSkyStops(saved.skyAway)
      && sameSky(saved.skyAway, makeViews(look, AWAY[name]).skyAway)))
    && (saved.awayHaze === undefined || (validViewHaze(saved.awayHaze as ViewHaze)
      && sameAir(saved.awayHaze as ViewHaze, viewsV18[name].awayHaze)));
}

export function upgradeLighting(saved: Record<string, unknown>) {
  upgradeClassicLighting(saved);
  // The two games share local settings. Only move complete, unedited
  // originals into the forward library. Shared snapshots bypass upgrades.
  const old = saved.cloudPalette;
  if (!forward || typeof old !== 'string' || !Object.hasOwn(skiesV18, old)
    || !untouchedLight(saved, old, skiesV18[old])) return;
  const name = forwardReplacements[old] ?? old;
  const away = saved.awayHaze as ViewHaze | undefined;
  Object.assign(saved, structuredClone(SKIES[name]), presetViews(name, away?.customHaze),
    { cloudPalette: name }, keepQuality(saved as Look));
}

function upgradeClassicLighting(saved: Record<string, unknown>) {
  // Older lighting revisions compare whole presets. Fill in the neutral
  // filters before that comparison so untouched skies still migrate.
  for (const k of ENVIRONMENT_FIELDS) if (!validEnvironmentField(k, saved[k])) saved[k] = ENVIRONMENT_LIGHT[k];
  for (const k of SURFACE_SHADOW_FIELDS) if (!validShadowField(k, saved[k])) saved[k] = SURFACE_SHADOWS[k];
  saved.shadowFadeStart = Math.min(saved.shadowFadeStart as number, (saved.shadowFadeEnd as number) - 20);
  // Revision 16 changed only the cloud shadow strength. An unedited preset
  // takes the new strength. Otherwise a revision 15 save is current as is.
  if (saved.cloudRev === 15) {
    const name = saved.cloudPalette;
    if (typeof name === 'string' && Object.hasOwn(skiesV15, name) && matchesLook(saved as Look, skiesV15[name], true)) {
      Object.assign(saved, CLOUD_SHADOWS);
    }
    saved.cloudRev = 16;
  }
  if (saved.cloudRev === 16) {
    const name = 'Apricot sky';
    // The opposite horizon stores the original sun angle with every
    // painted stop. Move those stops together with the default light.
    if (saved.cloudPalette === name && untouchedLight(saved, name, skiesV16[name])) {
      Object.assign(saved, apricotLight);
      if (saved.skyAway) saved.skyAway = copyViews(viewsV18[name]).skyAway;
    }
    saved.cloudRev = 17;
  }
  if (saved.cloudRev === 17) {
    // Match the whole previous preset, including the old neutral filters.
    // Retain hand-edited lighting, gradients and custom skies.
    const name = saved.cloudPalette;
    if ((name === 'Apricot sky' || name === 'Last embers') && untouchedLight(saved, name, skiesV17[name])) {
      Object.assign(saved, environmentPresets[name]);
    }
    saved.cloudRev = PALETTE_REV;
  }
  // Earlier palettes still need the original width to recognise untouched presets.
  if (saved.edgeRev === 1 && saved.edgeWidth === 3 && typeof saved.cloudRev === 'number' && saved.cloudRev >= 4) {
    saved.edgeWidth = CLEAR.edgeWidth;
  }
  // Pick up the softer preset once for browsers that saved the first
  // facade setting. Keep other strengths, including an explicit zero.
  if (saved.buildingRev === 2 && saved.facadeContrast === 0.7) saved.facadeContrast = CLEAR.facadeContrast;
  // Both prior brushes used indigo. Keep all settings together if the
  // artist adjusted any part of the wash, including the pigment.
  const oldBrush = saved.buildingRev === 4 ? WALL_AO
    : saved.buildingRev === 2 || saved.buildingRev === 3
      ? { wallStrength: 0.72, wallReach: 0.67, wallBrush: 1.18, wallBrushSize: 1.24 } : null;
  if (oldBrush && saved.wallAO === 'Painted' && saved.wallPigment === 'Indigo'
      && saved.wallStrength === oldBrush.wallStrength && saved.wallReach === oldBrush.wallReach
      && saved.wallBrush === oldBrush.wallBrush && saved.wallBrushSize === oldBrush.wallBrushSize) {
    Object.assign(saved, WALL_AO);
  }
  const prior = saved.cloudRev !== PALETTE_REV;
  const defaults = prior ? clearV14 : CLEAR;
  for (const key of ['rain', 'wetness', 'specularity', 'upperAtmosphere', 'upperAltitude', 'edgeOpacity', 'plantShadows', 'cloudRoundness',
    'cloudColourStrokes', 'cloudColourOpacity', 'groundHaze', 'groundHazeStart', 'groundHazeCeiling'] as const) {
    saved[key] ??= defaults[key];
  }
  const oldAway = saved.awayHaze as ViewHaze | undefined;
  // These revisions compare the whole preset before the usual building defaults are filled in.
  if (saved.cloudRev === 12 || saved.cloudRev === 13) saved.facadeContrast ??= CLEAR.facadeContrast;
  if (saved.cloudRev === 14 || saved.cloudRev === 13 || saved.cloudRev === 12) {
    const name = saved.cloudPalette;
    if (typeof name !== 'string' || !Object.hasOwn(skiesV14, name) || saved.skyToward || usesGradient(saved)
      || !validSkyStops(saved.skyAway) || !validViewHaze(oldAway)) return;
    const oldApricot = saved.cloudRev === 12 && name === 'Apricot sky';
    const previous = { ...skiesV14[name], ...(oldApricot && lightingV12[name]),
      ...(saved.cloudRev === 13 && name === 'Rain' && rainV13) };
    const view = makeViews(previous, oldApricot ? apricotV12 : AWAY[name]);
    // Quality is independent of the palette. Retain it and both custom curves.
    if (matchesLook(saved as Look, previous, true) && sameSky(saved.skyAway, view.skyAway)
        && sameAir(oldAway, view.awayHaze)) {
      Object.assign(saved, structuredClone(skiesV18[name]), copyViews(viewsV18[name], oldAway.customHaze), keepQuality(saved as Look));
    }
    return;
  }
  // Before revision 12 a difference between the two sides was a hand edit.
  if (prior && oldAway && (!validViewHaze(oldAway) || !sameAir(saved as Look, oldAway))) return;
  upgradePalette(saved);
  if (!prior || saved.skyAway || saved.skyToward || usesGradient(saved)) return;
  const name = saved.cloudPalette;
  if (typeof name === 'string' && Object.hasOwn(skiesV18, name) && matchesLook(saved as Look, skiesV18[name])) {
    Object.assign(saved, copyViews(viewsV18[name], oldAway?.customHaze));
  }
}

function upgradePalette(saved: Record<string, unknown>) {
  const name = typeof saved.cloudPalette === 'string' ? saved.cloudPalette : '';
  const before7 = saved.cloudRev === 6 || saved.cloudRev === 5 || saved.cloudRev === 4;
  const before8 = saved.cloudRev === 7 || before7;
  const priorPalette = saved.cloudRev === 11 || saved.cloudRev === 10 || saved.cloudRev === 9 || saved.cloudRev === 8;
  const current = saved.cloudRev === PALETTE_REV || priorPalette || before8;
  const missingBounce = saved.buildingBounce == null;
  // The cloud and building controls arrived during revision 8. Compare
  // only the fields that existed when this preset was saved, before we
  // backfill the missing ones from the current palette.
  const previousPalette = priorPalette && Object.hasOwn(lightingV11, name)
    ? Object.fromEntries(Object.entries({
      ...(saved.cloudRev === 11 ? lightingV11[name] : lightingV10[name]),
      ...((saved.cloudRev === 8 || saved.cloudRev === 9) && lightingV9[name]),
      ...(saved.cloudRev === 8 && lightingV8[name]),
      ...(saved.cloudRev === 8 && name === 'Golden hour' && saved.directionalBuildings == null && goldenBeforeBuildings),
    }).filter(([key]) => saved[key] != null)) : null;
  // Older saves can have either a complete historical bank or newer
  // defaults. Compare against that bank before replacing the whole preset.
  const hasBankMist = saved.cloudHazeHeight === BANK_MIST.cloudHazeHeight && saved.cloudHazeFalloff === BANK_MIST.cloudHazeFalloff;
  const palettes = (before8 || priorPalette) && !hasBankMist ? skiesV14 : skiesV18;
  const looks = current ? palettes : v3.SKIES;
  const preset = Object.hasOwn(looks, name) ? looks[name] : undefined;
  saved.cloudTextureStrength ??= CLEAR.cloudTextureStrength;
  saved.cloudTextureSize ??= CLEAR.cloudTextureSize;
  const missingDistantSun = saved.distantSunlight == null;
  const missingShadowBrush = saved.shadowBrush == null;
  const missingDirection = saved.directionalSky == null && saved.directionalHaze == null;
  // Older saves without a curve use their density slider. Do not inherit
  // the new Clear day curve when merging a custom look into fresh options.
  if (!current && saved.hazeProfile === undefined) saved.hazeProfile = null;
  // New fields are additive. Sample unedited colours at the saved hour,
  // including saves made between the preset time and dusk.
  const height = typeof saved.sunHeight === 'number' ? saved.sunHeight : preset?.sunHeight ?? CLEAR.sunHeight;
  const away = awayColoursAt(height, current && preset ? skiesV18[name] : undefined);
  for (const k of AWAY_KEYS) saved[k] ??= away[k];
  const defaults = { ...BUILDING_LIGHT_DEFAULTS, ...CLOUD_LIGHT_DEFAULTS, ...SUN_DEFAULTS, distantWisps: 1, gardens: current ? CLEAR.gardens : false, cloudDryLight: current ? CLEAR.cloudDryLight : 0, cloudSpecularOn: false,
    plantShadows: CLEAR.plantShadows, cloudSpecular: v3.CLEAR.cloudSpecular, ...HAZE_HEIGHT, ...CLOUD_HAZE, ...LIGHT_AND_SHADE, ...WATERCOLOUR, ...WALL_AO };
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    saved[key] ??= current && preset ? palettes[name][key] : defaults[key];
  }
  if (current || saved.cloudRev === 3) {
    if (name && SKY_COLOURS.some(k => saved[k] === undefined)) {
      const colours = lookColours(height, current ? name : 'v3:' + name);
      for (const k of SKY_COLOURS) saved[k] ??= colours[k];
      saved.skySingle ??= false;
    }
    if (!preset) return;
    const legacySwatches = saved.cloudRev === 4 || saved.cloudRev === 5 ? previousColours[name] : undefined;
    if (before8 && (legacySwatches || name === 'Golden hour')) {
      const golden = before7 ? goldenColoursV6 : goldenColoursV7;
      const old = { ...SKIES[name], ...(name === 'Golden hour' && golden), ...legacySwatches };
      const was = { ...cloudColoursAt(height, old), ...skyColoursAt(height, old) };
      const now = lookColours(height, name);
      for (const k of ORIGINAL_KEYS) if (saved[k] === was[k]) saved[k] = now[k];
    }
    // Revision 4 left gardens off in eight looks. Only upgrade an untouched
    // preset, so switching gardens off by hand still survives a reload.
    const bareRoof = saved.cloudRev === 4 && saved.gardens === false && name !== 'Wind garden' && name !== 'Apricot sky';
    const curve = saved.hazeProfile as HazeProfile | null;
    const oldFilter = before7 && saved.paintFilter === (previousFilters[name] ?? 2.5);
    const matches = (look: Look | typeof v3.CLEAR) => Object.entries(look).every(([k, v]) =>
      k === 'hazeProfile' ? (v == null ? curve == null : validHazeProfile(curve) && curve.enabled && sameHaze(curve, look.hazeProfile))
        : (k === 'distantSunlight' && missingDistantSun) || (k === 'gardens' && bareRoof)
          || (k === 'paintFilter' && oldFilter) || saved[k] === v);
    if (current) {
      const gradients = saved as DirectionalGradients & SkyGradients;
      if (usesGradient(gradients) || gradients.skyToward || gradients.skyAway) return;
      const reference = {
        ...palettes[name], ...previousPalette,
        ...(before8 && lightingV7[name]), ...(before8 && missingBounce && { buildingBounce: skiesV18[name].buildingBounce }),
      };
      // An older save can have newer defaults for fields it never stored.
      if (previousPalette && (matches(reference) || matches({ ...preset, ...lightingV12[name], ...lightingV11[name], ...previousPalette }))) {
        Object.assign(saved, structuredClone(skiesV18[name]));
        return;
      }
      if (saved.cloudRev === 7) {
        if (matches(reference)) Object.assign(saved, structuredClone(skiesV18[name]));
        return;
      }
      const cloudDryLight = name === 'Apricot sky' ? 0.42 : name === 'Wind garden' ? 0.32 : 0;
      const oldShade = previousShade[name];
      const matchesLighting = (look: Look) => matches(look) || (oldShade && matches({ ...look, ...oldShade }));
      const matchesOldWash = (look: Look) => previousWashes.some(wash => matchesLighting({
        ...look, ...wash, cloudDryLight, cloudFoldWash: 0.42, cloudEdgeTextureSize: 1, cloudEdgeSizeJitter: 0.55,
      }));
      if (before7 && name === 'Golden hour') {
        const prior = { ...reference, ...goldenLightingV6 };
        if (missingDirection) {
          prior.directionalSky = skiesV18[name].directionalSky;
          prior.directionalHaze = skiesV18[name].directionalHaze;
        }
        if (matchesLighting(prior) || matchesOldWash(prior)) {
          Object.assign(saved, structuredClone(skiesV18[name]));
          return;
        }
      }
      if (((bareRoof || oldFilter) && matches(preset)) || (before7 && matches(reference))
        || (oldShade && matches({ ...reference, ...oldShade })) || matchesOldWash(reference)) {
        Object.assign(saved, structuredClone(skiesV18[name]));
        return;
      }
      if (name === 'Morning mist') {
        // Keep hand edits, including explicit 85% shadows after the wash shipped.
        const previousMist = { ...reference, hazeLiftLimit: 0.03 };
        if (matches(previousMist) || matchesOldWash(previousMist)) {
          Object.assign(saved, structuredClone(skiesV18[name]));
          return;
        }
        if (!missingShadowBrush) return;
      }
      // Only replace the former far tint on a complete old preset. A user
      // who dials it back to 90% in the new controls keeps that edit.
      if (missingDirection && name === 'Clear day') {
        const old = { ...reference, hazeProfile: clearHaze(0.9) };
        if ([old, { ...old, ...previousClearDay }].some(look => matches(look) || matchesOldWash(look))) {
          Object.assign(saved, structuredClone(skiesV18[name]));
          return;
        }
      }
      const previous = previousLighting[name];
      if (!previous) return;
      const versions = Array.isArray(previous) ? previous : [previous];
      if (versions.some(version => {
        const look = { ...reference, ...version };
        return matchesLighting(look) || matchesOldWash(look);
      })) {
        Object.assign(saved, structuredClone(skiesV18[name]));
      }
      return;
    }
    // Revision 3 also shipped an earlier Clear day with brighter shadows.
    if (matches(preset) || (name === 'Clear day' && matches({
      ...preset, skyFill: 2.95, shadowEven: 0.75, skyShadowDarkenFactor: 0.14,
    }))) {
      Object.assign(saved, structuredClone(skiesV18[name]));
    } else {
      saved.cloudPalette = 'v3:' + name;
    }
    return;
  }
  legacy.upgradeLighting(saved);
  const original = typeof saved.cloudPalette === 'string' ? saved.cloudPalette : '';
  if (!Object.hasOwn(legacy.SKIES, original)) return;
  // Only replace a complete match. Hand-edited looks still move their
  // untouched swatches with the original palette when the sun moves.
  const old = legacy.SKIES[original];
  if ((saved.hazeProfile as HazeProfile | null)?.enabled ||
      !Object.entries(old).every(([key, value]) => saved[key] === value)) {
    saved.cloudPalette = 'legacy:' + original;
    const height = typeof saved.sunHeight === 'number' ? saved.sunHeight : old.sunHeight;
    saved.skySun ??= legacy.lookColours(height, original).skySun;
    return;
  }
  const next = replacements[original] ?? original;
  const profile = saved.hazeProfile;
  Object.assign(saved, structuredClone(skiesV18[next]), { cloudPalette: next });
  if (profile) saved.customHaze = profile;
}

type ViewSettings = SkyGradients & { awayHaze?: ViewHaze };
type Settings = Look & DirectionalGradients & ViewSettings & { cloudPalette: string; customHaze: HazeProfile | null };

function sameHaze(a: HazeProfile | null, b: HazeProfile | null) {
  if (!a || !b) return a === b;
  return a.range === b.range && a.blend === b.blend && a.keys.length === b.keys.length && a.keys.every((k, i) => {
    const p = b.keys[i];
    return k.position === p.position && k.opacity === p.opacity && k.blur === p.blur
      && k.tint?.color === p.tint?.color && k.tint?.amount === p.tint?.amount;
  });
}

const mistKeys = Object.keys(CLOUD_HAZE) as (keyof typeof CLOUD_HAZE)[];

/** Split a legacy shared curve only once. Each side owns its keys and its saved custom curve. */
export function copyViewHaze(look: Look & { customHaze?: HazeProfile | null }): ViewHaze {
  const mist = { ...CLOUD_HAZE };
  for (const k of mistKeys) Object.assign(mist, { [k]: look[k] });
  const { directionalHaze, hazeShadows, hazeHeightDropOff, hazeHalfHeight } = look;
  return structuredClone({ ...mist, directionalHaze, hazeShadows, hazeHeightDropOff, hazeHalfHeight, haze: look.haze, hazeProfile: look.hazeProfile, customHaze: look.customHaze ?? null });
}

export function validViewHaze(v: ViewHaze | undefined): v is ViewHaze {
  return !!v && (v.hazeProfile === null || validHazeProfile(v.hazeProfile))
    && (v.customHaze === null || validHazeProfile(v.customHaze))
    && Number.isFinite(v.haze) && v.haze >= 0 && v.haze <= 100
    && typeof v.hazeHeightDropOff === 'boolean' && Number.isFinite(v.hazeHalfHeight) && v.hazeHalfHeight > 0
    && Number.isFinite(v.hazeShadows) && v.hazeShadows >= 0 && v.hazeShadows <= 3
    && [v.cloudHazeNear, v.cloudHazeFar, v.cloudHazeHeight].every(Number.isFinite)
    && typeof v.cloudHazeOn === 'boolean' && /^#[0-9a-f]{6}$/i.test(v.cloudHazeTint)
    && v.cloudHazeNear >= 0 && v.cloudHazeFar > v.cloudHazeNear && v.cloudHazeFar <= 16000
    && v.cloudHazeHeight >= 20 && v.cloudHazeHeight <= 1500
    && [v.directionalHaze, v.cloudHazeFalloff, v.cloudHazeNearStrength, v.cloudHazeFarStrength, v.cloudHazeTintAmount]
      .every(n => Number.isFinite(n) && n >= 0 && n <= 1);
}

export function matchingAir(a: Look | ViewHaze, b: ViewHaze) {
  return a.haze === b.haze && sameHaze(a.hazeProfile, b.hazeProfile);
}

function sameAir(a: Look | ViewHaze, b: ViewHaze) {
  return a.hazeProfile?.enabled === b.hazeProfile?.enabled && matchingAir(a, b)
    && mistKeys.every(k => a[k] === b[k]) && a.directionalHaze === b.directionalHaze && a.hazeShadows === b.hazeShadows
    && a.hazeHeightDropOff === b.hazeHeightDropOff && a.hazeHalfHeight === b.hazeHalfHeight;
}

function makeViews(look: Look, { sky, air }: typeof AWAY[string]) {
  const skyAway: SkyStop[] = sky.map(([angle, colour]) => ({
    angle, source: angle, colour: null, ...(colour && { preset: { colour, sunHeight: look.sunHeight } }),
  }));
  return { skyAway, awayHaze: { ...copyViewHaze(look), ...air } };
}

function buildViews(skies: Record<string, Look>) {
  return Object.fromEntries(Object.entries(skies).map(([name, look]) => {
    // Soar2 uses one palette. Link both bearings on a new sky so shared
    // looks also have a valid, editable reverse view in the old renderer.
    const view = AWAY[name] ? makeViews(look, AWAY[name])
      : { skyAway: initialSkyStops(look.horizonScale), awayHaze: copyViewHaze(look) };
    if (AWAY[name]) Object.assign(view.awayHaze, BANK_MIST);
    return [name, view];
  }));
}
const viewsV18 = buildViews(skiesV18);
const views = forward ? buildViews(SKIES) : viewsV18;

/** Editors mutate stops and haze keys in place. Give each selection its own copy. */
export function presetViews(name: string, customHaze: HazeProfile | null = null) {
  return copyViews(views[name], customHaze);
}

function copyViews(view: ReturnType<typeof makeViews>, customHaze: HazeProfile | null = null) {
  const next = structuredClone(view);
  next.awayHaze.customHaze = customHaze;
  return next;
}

export function isPresetSky(name: string, sky: SkyStop[] | null | undefined) {
  return sameSky(sky, Object.hasOwn(views, name) ? views[name].skyAway : null);
}

function matchesLook(options: Look, preset: Look, styleOnly = false) {
  const profile = options.hazeProfile?.enabled ? options.hazeProfile : null;
  return sameHaze(profile, preset.hazeProfile) && (Object.keys(preset) as (keyof Look)[])
    .every(k => k === 'hazeProfile' || options[k] === preset[k] || (styleOnly && Object.hasOwn(QUALITY_LABELS, k)));
}

export function currentLook(options: Look & DirectionalGradients & ViewSettings) {
  if (usesGradient(options) || options.skyToward) return '';
  return Object.keys(SKIES).find(name => matchesLook(options, SKIES[name], true)
    && (options.skyAway === undefined || isPresetSky(name, options.skyAway))
    && (!options.awayHaze || sameAir(options.awayHaze, views[name].awayHaze))) ?? '';
}

export function applyLook(options: Settings, name: string) {
  if (!Object.hasOwn(SKIES, name)) return;
  options.skyToward = options.skyFlat = null;
  for (const side of [options, options.awayGradients]) {
    if (side?.cloudGradient) side.cloudGradient.enabled = false;
    if (side?.cloudBounceGradient) side.cloudBounceGradient.enabled = false;
  }
  const remember = (view: ViewHaze) => {
    const last = view.hazeProfile;
    if (last && !Object.keys(SKIES).some(k => sameHaze(last, SKIES[k].hazeProfile)
      || sameHaze(last, views[k].awayHaze.hazeProfile))) view.customHaze = last;
  };
  remember(options);
  if (options.awayHaze) remember(options.awayHaze);
  Object.assign(options, structuredClone(SKIES[name]), presetViews(name, options.awayHaze?.customHaze), { cloudPalette: name }, keepQuality(options));
}
