import { HAZE_HEIGHT, presetHaze as haze, validHazeProfile, type HazeProfile } from './haze';
import { CLOUD_HAZE } from './cloudHaze';
import { HOUR_KEYS, cloudColoursAt, hourColours, pigments, skyColoursAt } from './lookColours';
import * as legacy from './legacyLooks';
import * as v3 from './looksV3';
import { SKY_COLOURS, SUN_DEFAULTS } from './paintsky';
import { LIGHT_AND_SHADE, SHADOW_BRUSH } from './shadowColour';
import { WALL_AO } from './wallAO';

export { CLOUD_KEYS, HOUR_KEYS } from './lookColours';

const WATERCOLOUR = {
  cloudWatercolour: true, cloudEdgeWash: 1, cloudBleed: 0.07, cloudBleedJitter: 0.55, cloudFoldWash: 0.58,
  cloudEdgeTextureSize: 1.12, cloudEdgeSizeJitter: 1, cloudEdgeBlur: 0.12, cloudEdgeBlurJitter: 0.36, cloudWashVariation: 0.86,
};

// Keep the near flight path clear. Use the curve for depth across the city
// and the bank layer for the air around its lower storeys. Cloud brushwork
// breaks up the colour transitions. Keep grain and the all-over stroke pass off.
const BASE = {
  draw: 7000, detail: 1, sharp: Math.min(globalThis.devicePixelRatio ?? 1, 2), cloudSharp: false,
  paintedWalls: true, gardens: true, paintFilter: 2.5, paintFrom: 45, washWidth: 1, washStrength: 0.8,
  edges: true, edgeDebug: false, edgeWidth: 3, edgeWobble: 0, edgeSketch: 1, edgeReach: 300,
  autoExposure: true, manualExposure: 8, exposureComp: 0, bloomOn: false, bloom: 0.05,
  punch: 1, ao: 1, aoRadius: 2, glare: false, glareBloom: 1, glareWash: 1, glareGhosts: 1,
  gradeBright: 1, gradeTint: '#ffffff', gradeTintAmount: 0,
  shadows: true, shadowReach: 1000, localShadowOpacity: 1, matchShadowsToSky: true,
  shadowByHeight: true, skySingle: false, cloudHazeOn: true, skyHazeMix: 1,
  arrows: false, wispDraw: 2500, cloudBlend: 0.85, cloudBillows: 1, cloudLitNoise: 0,
  cloudTextureStrength: 1, cloudTextureSize: 1,
  ...HAZE_HEIGHT, ...WATERCOLOUR, ...SHADOW_BRUSH, ...WALL_AO,
  cloudStrokes: 0, cloudStrokeSoft: 0.6, cloudBands: 0, cloudEdgeSoft: 0.5, cloudDryLight: 0.32,
  cloudSpecularOn: false, cloudSpecular: 0.22,
  cloudLine: true, cloudOutlineWidth: 1.6, cloudOutlineByDist: 0.7, cloudLineDark: 0, cloudOutlineGrain: 0.35,
  cloudBrush: true, cloudBrushAmount: 0.35, cloudBrushSoft: 1.45,
  cloudAO: true, cloudAOAmount: 0.55, cloudBounce: true, cloudBounceAmount: 0.9, cloudBounceTexture: 0,
};

// Let distance haze build as shadows take on the sky colour. Heavy haze
// before this point hides the difference between shaded limestone and beams.
const clearShadowStart = 1500, clearShadowEnd = 3000;
export const CLEAR = {
  ...BASE, sunHeight: 49, sunTurn: 18, sunSize: 1, sunGlow: 1,
  skyZenith: '#174598', skyMid: '#289ad5', skyHorizon: '#abe2f3', skyGlow: '#e2f6fa', skyAnti: '#79c3ee', skySun: '#fff4bf',
  // Both bounce and the cloud swatches tint even the nearest shadows.
  // A pale fill keeps shaded limestone warm while the distant city turns blue.
  sunlightColour: '#ffe1ad', sunlightMix: 0.38, ambientBounceColour: '#e5edff', ambientBounceMix: 0.65,
  sunIntensity: 1.23, distantSunlight: 1, buildingSpecular: 0.74, skyFill: 2.55, lightSoftness: 0.42,
  shadowStrength: 0.9, cloudShadowStrength: 0.53, cloudShadeMix: 0.08, shadowEven: 0.6, localShadowDepth: 0.7,
  localShadowStart: clearShadowStart, localShadowFade: clearShadowEnd, localShadowOpacity: 0.98, lightSkyBlend: 0.08, lightSkyFade: 1080,
  skyShadowDarkenFactor: 0.34, skyShadowContrast: 0.48, skyShadowFill: 0.94,
  buildingTint: '#fff1da', buildingLight: 1.7, buildingSat: 0.66, gradeContrast: 1.04, gradeSat: 1.08,
  haze: 7, hazeShadows: 1, hazeLiftLimit: 0.04, hazeProfile: haze(
    [100, 0, '#91c1eb', 0], [540, 0.02, '#95c9f1', 0.25], [clearShadowStart, 0.07, '#9acef1', 0.45],
    [clearShadowEnd, 0.27, '#acdbf3', 0.8], [5550, 0.4, '#aed7f1', 0.9]) as HazeProfile | null,
  cloudHazeHeight: 280, cloudHazeFalloff: 0.65, cloudHazeNear: 75, cloudHazeFar: 760,
  cloudHazeNearStrength: 0.06, cloudHazeFarStrength: 0.46, cloudHazeTint: '#b8dff8', cloudHazeTintAmount: 0.48,
  brushwork: 0.75, cloudDensity: 1.05, cloudBounceAmount: 0.95,
  ...pigments('#89a9d1', '#bdd8f1', '#e8f1fa', '#fffcef', '#9bdbfc'),
};
export type Look = typeof CLEAR;

export const SKIES: Record<string, Look> = {
  'Clear day': CLEAR,
  // A narrow rose band over cool violet banks, with the first direct
  // light striking the sides of the towers from behind the camera.
  'First light': {
    ...BASE, sunHeight: 4, sunTurn: 228, sunSize: 1.35, sunGlow: 1.35, exposureComp: -0.3,
    skyZenith: '#273876', skyMid: '#698cce', skyHorizon: '#ffcdbd', skyGlow: '#ffe7b8', skyAnti: '#a3beef', skySun: '#ffb689',
    sunlightColour: '#ffc58a', sunlightMix: 0.74, ambientBounceColour: '#83a6ed', ambientBounceMix: 0.58,
    sunIntensity: 0.95, distantSunlight: 1.25, buildingSpecular: 0.55, skyFill: 2.7, lightSoftness: 0.56,
    shadowStrength: 0.85, cloudShadowStrength: 0.44, cloudShadeMix: 0.55, shadowEven: 0.55, localShadowDepth: 0.56,
    localShadowStart: 100, localShadowFade: 2460, lightSkyBlend: 0.2, lightSkyFade: 1160,
    skyShadowDarkenFactor: 0.25, skyShadowContrast: 0.52, skyShadowFill: 0.72,
    buildingTint: '#ece4fc', buildingLight: 1.4, buildingSat: 0.4, gradeContrast: 1.06, gradeSat: 0.98,
    haze: 10, hazeShadows: 1.15, hazeLiftLimit: 0.04, hazeProfile: haze(
      [95, 0, '#9592d2', 0], [520, 0.06, '#909cda', 0.48], [1250, 0.22, '#a4a6df', 0.63],
      [2550, 0.5, '#c1bcdf', 0.58], [4900, 0.81, '#ffc9b8', 0.68, 1]),
    cloudHazeHeight: 430, cloudHazeFalloff: 0.48, cloudHazeNear: 60, cloudHazeFar: 720,
    cloudHazeNearStrength: 0.1, cloudHazeFarStrength: 0.58, cloudHazeTint: '#a9b5ed', cloudHazeTintAmount: 0.77,
    edgeSketch: 0.8, brushwork: 0.55, cloudDensity: 0.9, cloudBillows: 0.9, cloudEdgeSoft: 0.65,
    cloudOutlineWidth: 1.35, cloudBrushAmount: 0.3, cloudBrushSoft: 1.65, cloudAOAmount: 0.5, cloudBounceAmount: 0.82,
    ...pigments('#4b568d', '#8596cd', '#c9b8dc', '#ffe3bb', '#ffbb9e'),
  },
  // Deepest layer. Keep air at arm's length transparent and let the
  // green-blue middle distance dissolve into warm pearl.
  'Morning mist': {
    ...BASE, sunHeight: 14, sunTurn: 151, sunSize: 1.45, sunGlow: 0.56, exposureComp: 0.1,
    skyZenith: '#376e82', skyMid: '#83bbb8', skyHorizon: '#e8e6cc', skyGlow: '#fff5d1', skyAnti: '#a2d4d3', skySun: '#fffceb',
    sunlightColour: '#ffe5b2', sunlightMix: 0.53, ambientBounceColour: '#a1d3ef', ambientBounceMix: 0.64,
    sunIntensity: 0.96, distantSunlight: 1.1, buildingSpecular: 0.28, skyFill: 2.85, lightSoftness: 0.73,
    shadowStrength: 0.91, cloudShadowStrength: 0.28, cloudShadeMix: 0.55, shadowEven: 0.75, localShadowDepth: 0.34,
    localShadowStart: 80, localShadowFade: 1800, localShadowOpacity: 0.94, lightSkyBlend: 0.36, lightSkyFade: 800,
    skyShadowDarkenFactor: 0.29, skyShadowContrast: 0.44, skyShadowFill: 0.68,
    buildingTint: '#eee9de', buildingLight: 1.4, buildingSat: 0.35, gradeContrast: 1.05, gradeSat: 1.02,
    haze: 24, hazeShadows: 0.95, hazeLiftLimit: 0.01, hazeProfile: haze(
      [70, 0, '#88b9be', 0], [360, 0.033, '#89bcbf', 0.55], [940, 0.19, '#a3cecb', 0.72],
      [1750, 0.47, '#c3e0d7', 0.76, 1], [3000, 0.82, '#deeade', 0.68, 2], [4550, 0.95, '#f6efd9', 0.72, 3]),
    cloudHazeHeight: 620, cloudHazeFalloff: 0.32, cloudHazeNear: 55, cloudHazeFar: 750,
    cloudHazeNearStrength: 0.1, cloudHazeFarStrength: 0.68, cloudHazeTint: '#add3d9', cloudHazeTintAmount: 0.7,
    edgeSketch: 0.6, edgeReach: 190, punch: 0.95, ao: 0.7, paintFilter: 3, brushwork: 0.4,
    cloudDensity: 0.86, cloudBillows: 0.75, cloudOutlineWidth: 1.2, cloudEdgeSoft: 0.8,
    cloudBrushAmount: 0.2, cloudBrushSoft: 1.9, cloudAOAmount: 0.35, cloudBounceAmount: 0.83,
    ...pigments('#67859c', '#9bbfc5', '#dde9db', '#fff1cd', '#ffe5b8'),
  },
  // Keep the deck shallow and the upper air clear through several ridges.
  'High summer': {
    ...BASE, sunHeight: 61, sunTurn: 309, sunSize: 0.85, sunGlow: 1.2, exposureComp: -0.1,
    skyZenith: '#102e80', skyMid: '#096ab6', skyHorizon: '#8ad2ea', skyGlow: '#c2f6f1', skyAnti: '#54b1df', skySun: '#e3fbff',
    sunlightColour: '#fff0bc', sunlightMix: 0.48, ambientBounceColour: '#63afe5', ambientBounceMix: 0.59,
    sunIntensity: 1.18, distantSunlight: 1.04, buildingSpecular: 0.84, skyFill: 2.45, lightSoftness: 0.26,
    shadowStrength: 0.94, cloudShadowStrength: 0.62, cloudShadeMix: 0.78, shadowEven: 0.45, localShadowDepth: 0.24,
    localShadowStart: 180, localShadowFade: 3800, localShadowOpacity: 0.97, lightSkyBlend: 0.04, lightSkyFade: 1900,
    skyShadowDarkenFactor: 0.31, skyShadowContrast: 0.58, skyShadowFill: 0.8,
    buildingTint: '#fff1d1', buildingLight: 1.7, buildingSat: 0.72, gradeContrast: 1.06, gradeSat: 1.03, ao: 1.1,
    haze: 4, hazeShadows: 0.9, hazeLiftLimit: 0.05, hazeProfile: haze(
      [180, 0, '#67badd', 0], [850, 0.046, '#68bdef', 0.32], [1750, 0.135, '#67c1ea', 0.51],
      [3400, 0.29, '#8acdf3', 0.58], [5950, 0.56, '#a0e5ed', 0.6]),
    cloudHazeHeight: 170, cloudHazeFalloff: 0.82, cloudHazeNear: 110, cloudHazeFar: 950,
    cloudHazeNearStrength: 0.02, cloudHazeFarStrength: 0.38, cloudHazeTint: '#80d7f7', cloudHazeTintAmount: 0.68,
    edgeSketch: 1.12, edgeReach: 360, paintFilter: 2, brushwork: 0.78, cloudDensity: 1.18, cloudBillows: 1.15,
    cloudOutlineWidth: 1.85, cloudEdgeSoft: 0.35, cloudBrushSoft: 1.15, cloudAOAmount: 0.63,
    ...pigments('#5a88bf', '#9bc6ed', '#d8f0fc', '#fffef1', '#83dbf6'),
  },
  // The shafts of warm light sit between dark, rain-coloured banks.
  'Storm light': {
    ...BASE, sunHeight: 19, sunTurn: 38, sunSize: 1.05, sunGlow: 1.6, exposureComp: -0.4,
    skyZenith: '#182440', skyMid: '#364e67', skyHorizon: '#829f9c', skyGlow: '#ffdd83', skyAnti: '#546f88', skySun: '#ffedac',
    sunlightColour: '#ffda78', sunlightMix: 0.79, ambientBounceColour: '#74a9c5', ambientBounceMix: 0.45,
    sunIntensity: 1.25, distantSunlight: 1.06, buildingSpecular: 1.05, skyFill: 2.35, lightSoftness: 0.28,
    shadowStrength: 0.96, cloudShadowStrength: 0.45, cloudShadeMix: 0.66, shadowEven: 0.4, localShadowDepth: 0.4,
    localShadowStart: 100, localShadowFade: 2220, localShadowOpacity: 0.9, lightSkyBlend: 0.1, lightSkyFade: 1100,
    skyShadowDarkenFactor: 0.21, skyShadowContrast: 0.52, skyShadowFill: 0.76,
    buildingTint: '#dae6eb', buildingLight: 1.65, buildingSat: 0.43, gradeContrast: 1.09, gradeSat: 1.08,
    haze: 15, hazeShadows: 1.1, hazeLiftLimit: 0.04, hazeProfile: haze(
      [90, 0, '#507589', 0], [460, 0.055, '#59839a', 0.62], [1150, 0.22, '#79a0b4', 0.78],
      [2350, 0.53, '#90afb2', 0.7, 1], [4200, 0.85, '#d1d6b9', 0.68, 2], [5350, 0.92, '#eed698', 0.42, 2]),
    cloudHazeHeight: 490, cloudHazeFalloff: 0.68, cloudHazeNear: 90, cloudHazeFar: 860,
    cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.65, cloudHazeTint: '#729aae', cloudHazeTintAmount: 0.84,
    edgeSketch: 1.28, edgeReach: 380, ao: 1.2, aoRadius: 3, paintFilter: 2, brushwork: 0.8,
    cloudDensity: 1.7, cloudBillows: 1.22, cloudOutlineWidth: 2, cloudLineDark: 0.06,
    cloudBrushAmount: 0.45, cloudBrushSoft: 1.15, cloudAOAmount: 0.76, cloudBounceAmount: 0.75,
    ...pigments('#223458', '#597990', '#98b4b7', '#ffe49c', '#62b3d1'),
  },
  // Narrow amber reflections against mauve shade. Reserve the strongest
  // gold for the sunward rim, with a cooler layer below the towers.
  'Golden hour': {
    ...BASE, sunHeight: 9, sunTurn: 352, sunSize: 1.25, sunGlow: 1.5, exposureComp: -0.1,
    skyZenith: '#354f88', skyMid: '#728fba', skyHorizon: '#ffbe75', skyGlow: '#ffe990', skyAnti: '#d3aba2', skySun: '#ffdc70',
    sunlightColour: '#ffc05a', sunlightMix: 0.76, ambientBounceColour: '#a596cf', ambientBounceMix: 0.46,
    sunIntensity: 1.22, distantSunlight: 1.1, buildingSpecular: 1.2, skyFill: 2.55, lightSoftness: 0.38,
    shadowStrength: 0.93, cloudShadowStrength: 0.64, cloudShadeMix: 0.74, shadowEven: 0.5, localShadowDepth: 0.48,
    localShadowStart: 120, localShadowFade: 2840, localShadowOpacity: 0.93, lightSkyBlend: 0.06, lightSkyFade: 1520,
    skyShadowDarkenFactor: 0.3, skyShadowContrast: 0.55, skyShadowFill: 0.7,
    buildingTint: '#fff0df', buildingLight: 1.6, buildingSat: 0.56, gradeContrast: 1.06, gradeSat: 1.07,
    haze: 11, hazeShadows: 1.1, hazeLiftLimit: 0.03, hazeProfile: haze(
      [120, 0, '#a898bf', 0], [490, 0.05, '#bba6b1', 0.36], [1300, 0.2, '#e7b48a', 0.52],
      [2600, 0.45, '#ffc968', 0.62], [5250, 0.78, '#ffe3a3', 0.62, 1]),
    cloudHazeHeight: 340, cloudHazeFalloff: 0.58, cloudHazeNear: 85, cloudHazeFar: 900,
    cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.56, cloudHazeTint: '#c2a6a8', cloudHazeTintAmount: 0.67,
    edgeSketch: 0.9, edgeReach: 360, ao: 1.05, aoRadius: 2.5, brushwork: 0.72, cloudDensity: 1.06,
    cloudOutlineWidth: 1.7, cloudBrushSoft: 1.3, cloudBounceAmount: 0.86, cloudAOAmount: 0.6,
    ...pigments('#544d76', '#948da5', '#efb576', '#fff1a9', '#ffd07c'),
  },
  // The last orange light only grazes the crests. Keep violet depth
  // between the player and the red strip at the horizon.
  'Last embers': {
    ...BASE, sunHeight: 3, sunTurn: 35, sunSize: 1.75, sunGlow: 1.85, exposureComp: -0.3,
    hazeHeightDropOff: true,
    skyZenith: '#25254d', skyMid: '#804d65', skyHorizon: '#ff9160', skyGlow: '#ffb455', skyAnti: '#80567d', skySun: '#ff6132',
    sunlightColour: '#ff9552', sunlightMix: 0.84, ambientBounceColour: '#8d78a4', ambientBounceMix: 0.45,
    sunIntensity: 1.15, distantSunlight: 1.5, buildingSpecular: 1.32, skyFill: 2.55, lightSoftness: 0.36,
    shadowStrength: 0.92, cloudShadowStrength: 0.38, cloudShadeMix: 0.48, shadowEven: 0.6, localShadowDepth: 0.46,
    localShadowStart: 100, localShadowFade: 2700, localShadowOpacity: 0.92, lightSkyBlend: 0.05, lightSkyFade: 1420,
    skyShadowDarkenFactor: 0.28, skyShadowContrast: 0.4, skyShadowFill: 0.66,
    buildingTint: '#f2e3e8', buildingLight: 1.45, buildingSat: 0.43, gradeContrast: 1.04, gradeSat: 0.98,
    haze: 14, hazeShadows: 0.7, hazeLiftLimit: 0.04, hazeProfile: haze(
      [90, 0, '#815982', 0], [440, 0.065, '#a57185', 0.67], [1150, 0.23, '#cf8075', 0.7],
      [2350, 0.49, '#fb9460', 0.64, 1], [4650, 0.84, '#ffb472', 0.74, 2]),
    cloudHazeHeight: 390, cloudHazeFalloff: 0.72, cloudHazeNear: 70, cloudHazeFar: 680,
    cloudHazeNearStrength: 0.11, cloudHazeFarStrength: 0.64, cloudHazeTint: '#805c74', cloudHazeTintAmount: 0.78,
    edgeSketch: 1.05, edgeReach: 320, brushwork: 0.68, cloudDensity: 1.3, cloudBillows: 1.1,
    cloudOutlineWidth: 1.8, cloudBrushAmount: 0.4, cloudBrushSoft: 1.25, cloudAOAmount: 0.68, cloudBounceAmount: 0.75,
    ...pigments('#353054', '#665273', '#be6350', '#ffbc5b', '#ff9567'),
  },
  // Below the horizon only directional skylight separates adjacent faces.
  'Blue hour': {
    ...BASE, sunHeight: -4, sunTurn: 60, sunSize: 1, sunGlow: 0.85, exposureComp: -0.1,
    skyZenith: '#0d1840', skyMid: '#24468d', skyHorizon: '#568dcb', skyGlow: '#ffada2', skyAnti: '#355d97', skySun: '#ffacc6',
    sunlightColour: '#ffc4af', sunlightMix: 0.39, ambientBounceColour: '#81aaff', ambientBounceMix: 0.64,
    sunIntensity: 1, distantSunlight: 0, buildingSpecular: 0.45, skyFill: 3.5, lightSoftness: 0.59,
    shadowStrength: 0.86, cloudShadowStrength: 0.38, cloudShadeMix: 0.42, shadowEven: 0.32, localShadowDepth: 0.56,
    localShadowStart: 80, localShadowFade: 2340, localShadowOpacity: 0.92, lightSkyBlend: 0, lightSkyFade: 1060,
    skyShadowDarkenFactor: 0.44, skyShadowContrast: 0.5, skyShadowFill: 0.54,
    buildingTint: '#d9e3ff', buildingLight: 1.3, buildingSat: 0.32, gradeContrast: 1.02, gradeSat: 0.98,
    haze: 12, hazeShadows: 0.85, hazeLiftLimit: 0.02, hazeProfile: haze(
      [75, 0, '#4766a3', 0], [420, 0.06, '#526fbd', 0.55], [1200, 0.2, '#6684ce', 0.72],
      [2500, 0.47, '#7f9cdb', 0.74, 1], [5200, 0.78, '#c5afdc', 0.55, 1]),
    cloudHazeHeight: 460, cloudHazeFalloff: 0.42, cloudHazeNear: 60, cloudHazeFar: 780,
    cloudHazeNearStrength: 0.08, cloudHazeFarStrength: 0.61, cloudHazeTint: '#7595cb', cloudHazeTintAmount: 0.8,
    edgeSketch: 0.75, edgeReach: 240, ao: 0.85, paintFilter: 3, brushwork: 0.48, cloudDensity: 1.1,
    cloudOutlineWidth: 1.4, cloudBillows: 0.86, cloudEdgeSoft: 0.7, cloudBrushAmount: 0.25, cloudBrushSoft: 1.75,
    cloudAOAmount: 0.46, cloudBounceAmount: 0.98,
    ...pigments('#223768', '#506fa7', '#969bd4', '#ffaeac', '#9bbcff'),
  },
  // Clean air over the rooftop planting. The cool mist separates the
  // green silhouettes without reflecting orange light into the walls.
  'Wind garden': {
    ...BASE, sunHeight: 39, sunTurn: 14, sunSize: 0.95, sunGlow: 0.9,
    skyZenith: '#11468e', skyMid: '#188ebc', skyHorizon: '#9be0de', skyGlow: '#d6f7ea', skyAnti: '#62c5d3', skySun: '#fff1ac',
    sunlightColour: '#ffedac', sunlightMix: 0.51, ambientBounceColour: '#88c1cf', ambientBounceMix: 0.7,
    sunIntensity: 1.09, distantSunlight: 0.98, buildingSpecular: 0.52, skyFill: 2.75, lightSoftness: 0.34,
    shadowStrength: 0.92, cloudShadowStrength: 0.5, cloudShadeMix: 0.74, shadowEven: 0.5, localShadowDepth: 0.21,
    localShadowStart: 100, localShadowFade: 1900, localShadowOpacity: 0.95, lightSkyBlend: 0.06, lightSkyFade: 900,
    skyShadowDarkenFactor: 0.25, skyShadowContrast: 0.55, skyShadowFill: 0.87,
    buildingTint: '#fff3da', buildingLight: 1.85, buildingSat: 0.78, gradeContrast: 1.05, gradeSat: 1.01, ao: 0.95,
    haze: 6, hazeShadows: 0.95, hazeLiftLimit: 0.06, hazeProfile: haze(
      [145, 0, '#6eaec6', 0], [670, 0.045, '#70b9cc', 0.45], [1550, 0.18, '#68c7cd', 0.6],
      [3100, 0.39, '#96e2dd', 0.63], [5500, 0.72, '#cbf2dc', 0.52]),
    cloudHazeHeight: 240, cloudHazeFalloff: 0.76, cloudHazeNear: 120, cloudHazeFar: 1050,
    cloudHazeNearStrength: 0.03, cloudHazeFarStrength: 0.5, cloudHazeTint: '#99d6db', cloudHazeTintAmount: 0.86,
    edgeSketch: 1.15, edgeReach: 340, washWidth: 0.7, washStrength: 1, brushwork: 0.85, paintFilter: 1.5,
    cloudDensity: 1.14, cloudBlend: 0.74, cloudBillows: 1.1,
    cloudOutlineWidth: 1.4, cloudEdgeSoft: 0.3, cloudBrushSoft: 1.1, cloudAOAmount: 0.58,
    ...pigments('#547f9f', '#9ccddb', '#e0f0df', '#fffcd6', '#a4ebd6'),
  },
  'Apricot sky': {
    ...BASE, sunHeight: 17, sunTurn: 46, sunSize: 1.2, sunGlow: 1.28,
    skyZenith: '#424588', skyMid: '#958ac8', skyHorizon: '#ffb282', skyGlow: '#ffe198', skyAnti: '#eb9eac', skySun: '#ff975f',
    sunlightColour: '#ffb45e', sunlightMix: 0.73, ambientBounceColour: '#a091c6', ambientBounceMix: 0.36,
    sunIntensity: 1.1, distantSunlight: 0.95, buildingSpecular: 0.74, skyFill: 2.65, lightSoftness: 0.46,
    shadowStrength: 0.91, cloudShadowStrength: 0.58, cloudShadeMix: 0.71, shadowEven: 0.55, localShadowDepth: 0.45,
    localShadowStart: 100, localShadowFade: 2320, localShadowOpacity: 0.94, lightSkyBlend: 0.09, lightSkyFade: 1240,
    skyShadowDarkenFactor: 0.29, skyShadowContrast: 0.5, skyShadowFill: 0.71,
    buildingTint: '#fff1d5', buildingLight: 1.75, buildingSat: 0.79, gradeContrast: 1.05, gradeSat: 1.02, ao: 0.9,
    haze: 9, hazeShadows: 1, hazeLiftLimit: 0.04, hazeProfile: haze(
      [130, 0, '#b18ac4', 0], [580, 0.045, '#b68cbe', 0.42], [1450, 0.18, '#e9a990', 0.58],
      [2950, 0.44, '#ffb58e', 0.6], [5350, 0.74, '#ffda9e', 0.62, 1]),
    cloudHazeHeight: 320, cloudHazeFalloff: 0.54, cloudHazeNear: 95, cloudHazeFar: 810,
    cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.53, cloudHazeTint: '#efb593', cloudHazeTintAmount: 0.76,
    brushwork: 0.8, washWidth: 0.8, cloudDensity: 1.15,
    cloudBillows: 1.05, cloudEdgeSoft: 0.35, cloudBrushSoft: 1.15,
    cloudAOAmount: 0.6, cloudBounceAmount: 0.83,
    ...pigments('#645082', '#b08ba7', '#ffbc7a', '#fff1b1', '#ffc079'),
  },
};

export function cloudLook(sunHeight: number, name = 'Clear day') {
  return Object.hasOwn(SKIES, name) ? cloudColoursAt(sunHeight, SKIES[name]) : hourColours(sunHeight);
}

export function skyLook(sunHeight: number, name = 'Clear day') {
  return skyColoursAt(sunHeight, Object.hasOwn(SKIES, name) ? SKIES[name] : undefined);
}

export function lookColours(height: number, name = 'Clear day') {
  if (name.startsWith('v3:')) {
    const previous = Object.hasOwn(v3.SKIES, name.slice(3)) && v3.SKIES[name.slice(3)];
    if (previous) return { ...cloudColoursAt(height, previous), ...skyColoursAt(height, previous) };
  }
  if (name.startsWith('legacy:')) return legacy.lookColours(height, name.slice(7));
  return { ...cloudLook(height, name), ...skyLook(height, name) };
}

/** Move unedited swatches with the sun, leaving hand-picked colours in place. */
export function setSunHeight(look: Pick<Look, 'sunHeight' | typeof HOUR_KEYS[number]> & { cloudPalette: string }, height: number) {
  const was = lookColours(look.sunHeight, look.cloudPalette), now = lookColours(height, look.cloudPalette);
  for (const k of HOUR_KEYS) if (look[k] === was[k]) look[k] = now[k];
  look.sunHeight = height;
}

export const PALETTE_REV = 5;
const replacements: Record<string, string> = {
  'Sunset fire': 'Last embers', 'Violet dusk': 'Blue hour', Dreamscape: 'First light', 'Emerald world': 'High summer',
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
const previousLighting: Record<string, Partial<Look> | Partial<Look>[]> = {
  'Clear day': [
    previousClearDay, earlierClearDay,
    { ...earlierClearDay, cloudShadeMix: 0.74, localShadowDepth: 0.22, localShadowStart: 100, localShadowFade: 2600, hazeLiftLimit: 0.07 },
  ],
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
  'Apricot sky': { ambientBounceMix: 0.72, localShadowDepth: 0.23, skyShadowFill: 0.88, hazeLiftLimit: 0.07 },
};

export function upgradeLighting(saved: Record<string, unknown>) {
  const name = typeof saved.cloudPalette === 'string' ? saved.cloudPalette : '';
  const current = saved.cloudRev === PALETTE_REV || saved.cloudRev === 4;
  const looks = current ? SKIES : v3.SKIES;
  const preset = Object.hasOwn(looks, name) ? looks[name] : undefined;
  saved.cloudTextureStrength ??= CLEAR.cloudTextureStrength;
  saved.cloudTextureSize ??= CLEAR.cloudTextureSize;
  const missingDistantSun = saved.distantSunlight == null;
  const missingShadowBrush = saved.shadowBrush == null;
  // Older saves without a curve use their density slider. Do not inherit
  // the new Clear day curve when merging a custom look into fresh options.
  if (!current && saved.hazeProfile === undefined) saved.hazeProfile = null;
  const defaults = { ...SUN_DEFAULTS, gardens: current ? CLEAR.gardens : false, cloudDryLight: current ? CLEAR.cloudDryLight : 0, cloudSpecularOn: false,
    cloudSpecular: v3.CLEAR.cloudSpecular, ...HAZE_HEIGHT, ...CLOUD_HAZE, ...LIGHT_AND_SHADE, ...WATERCOLOUR, ...WALL_AO };
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    saved[key] ??= current && preset ? SKIES[name][key] : defaults[key];
  }
  if (current || saved.cloudRev === 3) {
    if (name && SKY_COLOURS.some(k => saved[k] === undefined)) {
      const height = typeof saved.sunHeight === 'number' ? saved.sunHeight : preset?.sunHeight ?? CLEAR.sunHeight;
      const colours = lookColours(height, current ? name : 'v3:' + name);
      for (const k of SKY_COLOURS) saved[k] ??= colours[k];
      saved.skySingle ??= false;
    }
    if (!preset) return;
    // Revision 4 left gardens off in eight looks. Only upgrade an untouched
    // preset, so switching gardens off by hand still survives a reload.
    const bareRoof = saved.cloudRev === 4 && saved.gardens === false && name !== 'Wind garden' && name !== 'Apricot sky';
    const curve = saved.hazeProfile as HazeProfile | null;
    const matches = (look: Look | typeof v3.CLEAR) => Object.entries(look).every(([k, v]) =>
      k === 'hazeProfile' ? (v == null ? curve == null : validHazeProfile(curve) && curve.enabled && sameHaze(curve, look.hazeProfile))
        : (k === 'distantSunlight' && missingDistantSun) || (k === 'gardens' && bareRoof) || saved[k] === v);
    if (current) {
      const cloudDryLight = name === 'Apricot sky' ? 0.42 : name === 'Wind garden' ? 0.32 : 0;
      const oldShade = previousShade[name];
      const matchesLighting = (look: Look) => matches(look) || (oldShade && matches({ ...look, ...oldShade }));
      const matchesOldWash = (look: Look) => previousWashes.some(wash => matchesLighting({
        ...look, ...wash, cloudDryLight, cloudFoldWash: 0.42, cloudEdgeTextureSize: 1, cloudEdgeSizeJitter: 0.55,
      }));
      if ((bareRoof && matches(preset)) || (oldShade && matches({ ...SKIES[name], ...oldShade })) || matchesOldWash(SKIES[name])) {
        Object.assign(saved, structuredClone(preset));
        return;
      }
      if (name === 'Morning mist') {
        // Keep hand edits, including explicit 85% shadows after the wash shipped.
        const previousMist = { ...SKIES[name], hazeLiftLimit: 0.03 };
        if (matches(previousMist) || matchesOldWash(previousMist)) {
          Object.assign(saved, structuredClone(preset));
          return;
        }
        if (!missingShadowBrush) return;
      }
      const previous = previousLighting[name];
      if (!previous) return;
      const versions = Array.isArray(previous) ? previous : [previous];
      if (versions.some(version => {
        const look = { ...SKIES[name], ...version };
        return matchesLighting(look) || matchesOldWash(look);
      })) {
        Object.assign(saved, structuredClone(preset));
      }
      return;
    }
    // Revision 3 also shipped an earlier Clear day with brighter shadows.
    if (matches(preset) || (name === 'Clear day' && matches({
      ...preset, skyFill: 2.95, shadowEven: 0.75, skyShadowDarkenFactor: 0.14,
    }))) {
      Object.assign(saved, structuredClone(SKIES[name]));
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
