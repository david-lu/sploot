import * as THREE from 'three';
import { BRUSHWORK } from './brushstroke';
import type { DirectionalGradients } from './cloudGradient';
import type { GameRenderer } from '../engine/gameRenderer';
import { HAZE_BETA, type ViewHaze } from './haze';
import { matchingAir, type Look } from './looks';
import { LOCAL_SHADOW_FADE, LOCAL_SHADOW_OPACITY } from './shadowColour';
import type { SkyGradients } from './skyGradient';
import type { Lighting, RasterScene } from './takram';

// A preview URL leaves the saved lighting preference alone. Both maps
// share the choice even though the park supplies its own colour palette.
export function luminousLighting() {
  const mode = new URLSearchParams(location.search).get('lighting');
  if (mode === 'luminous' || mode === 'classic') return mode === 'luminous';
  try { return localStorage.getItem('soar.luminous') === 'true'; }
  catch { return false; }
}

type Style = Look & DirectionalGradients & SkyGradients & { awayHaze: ViewHaze };

/** Apply the same sky, surface lighting and post-processing on both maps. */
export function configurePicture(picture: RasterScene | GameRenderer, options: Style,
    sun: THREE.DirectionalLight, sunNear: THREE.DirectionalLight) {
  // The exposure (metered off the light where the camera is, or fixed) and bloom (the sun's, mostly).
  Object.assign(picture.exposureSettings, { auto: options.autoExposure, compensation: options.exposureComp, manual: options.manualExposure });
  picture.bloom.intensity = options.bloom;
  picture.setBloom(options.bloomOn);
  // AgX's look (0: its flat base, 1: Punchy) and the sky's light, stronger than takram's (open, blue shade).
  picture.tone.punch = options.punch;
  picture.skyLightScale = options.skyFill;
  picture.setLightAndShade(options);
  picture.setLightColours(options);
  picture.lightSoftness = options.lightSoftness;
  sun.shadow.intensity = sunNear.shadow.intensity = options.shadows ? options.shadowStrength : 0;
  picture.shadowEven = options.shadowEven;
  // Ambient occlusion (takram.ts: from the depth, on the sky light): how strong, how far it reaches (m).
  picture.ao.intensity = options.ao;
  picture.ao.radius = options.aoRadius;
  // Where the sun is (its height over the horizon, and round from +x towards +z): takram's sky follows it.
  const up = THREE.MathUtils.degToRad(options.sunHeight), round = THREE.MathUtils.degToRad(options.sunTurn);
  picture.sunDir.set(Math.cos(up) * Math.cos(round), Math.sin(up), Math.cos(up) * Math.sin(round));
  const sky = picture.painted.setColours(options, options.skySingle);
  LOCAL_SHADOW_FADE.value = options.localShadowFade;
  LOCAL_SHADOW_OPACITY.value = options.localShadowOpacity;
  picture.skyShadows.value = options.matchShadowsToSky;
  picture.skyShadowDarkenFactor.value = options.skyShadowDarkenFactor;
  picture.lightSkyBlend.value = options.matchShadowsToSky ? options.lightSkyBlend : 0;
  picture.shadowByHeight.value = options.shadowByHeight;
  BRUSHWORK.value = THREE.MathUtils.clamp(options.brushwork, 0, 1);
  picture.setPaint(options.paintFilter, options.paintFrom);
  // (In the tone curve's pass, on the finished picture: not CSS filters on the canvas, which cost a pass of their own.)
  // A high sun already pushes white paint close to the shoulder of AgX.
  const emphasis = 'luminous' in picture && picture.luminous
    ? 1 - .72 * THREE.MathUtils.smoothstep(options.sunHeight, 17, 44) : 0;
  picture.tone.setGrade(options.gradeBright, options.gradeContrast * (1 + .088 * emphasis),
    options.gradeSat * (1 + .058 * emphasis), options.gradeTint, options.gradeTintAmount);
  // The clouds (cloudvol.ts) and the haze: at 100%, about half of what's 45 km off gone into it.
  picture.clouds.setLook({ density: options.cloudDensity });
  picture.clouds.setHaze(HAZE_BETA * options.haze, options.draw);
  const unified = picture.painted.singlePalette.value;
  const air = unified ? options : options.awayHaze;
  picture.clouds.haze.setHeight(options, air);
  picture.clouds.haze.setGroundHaze(options.groundHaze, options.groundHazeCeiling, options.groundHazeStart);
  picture.clouds.haze.setUpperAtmosphere(options.upperAtmosphere, options.upperAltitude);
  picture.setHazeProfile(options.hazeProfile, unified || matchingAir(options, options.awayHaze) ? undefined : options.awayHaze);
  picture.setCloudHaze(options, air);
  picture.clouds.shadowLight = sun;
  picture.clouds.setRoundness(options.cloudRoundness);
  picture.clouds.setEdgeSoftness(options.cloudEdgeSoft);
  picture.clouds.textureStrength = options.cloudTextureStrength;
  picture.clouds.textureScale = options.cloudTextureSize;
  picture.clouds.setWatercolour(
    options.cloudWatercolour ? options.cloudEdgeWash : 0, options.cloudBleed,
    options.cloudWatercolour ? options.cloudFoldWash : 0, options.cloudWashVariation, options.cloudBleedJitter,
  );
  picture.clouds.setEdgeTexture(
    options.cloudEdgeTextureSize, options.cloudEdgeBlur, options.cloudEdgeSizeJitter, options.cloudEdgeBlurJitter,
  );
  picture.clouds.strokes = options.cloudStrokes; picture.clouds.strokeSoft = options.cloudStrokeSoft; picture.clouds.bands = options.cloudBands;
  picture.clouds.setCloudLighting(options);
  picture.clouds.setLitNoise(options.cloudLitNoise);
  picture.clouds.setPuffBlend(options.cloudBlend);
  picture.clouds.setBillows(options.cloudBillows);
  picture.clouds.dryLight = options.cloudDryLight;
  picture.clouds.specular = options.cloudSpecularOn ? options.cloudSpecular * options.specularity : 0;
  picture.clouds.setShadowHaze(options.hazeShadows, air.hazeShadows, unified ? 0 : air.directionalHaze);
  picture.clouds.paint(
    options.cloudBrush ? options.cloudBrushAmount : 0,
    options.cloudAO ? options.cloudAOAmount : 0, options.cloudBrushSoft,
    options.cloudBounce ? options.cloudBounceAmount : 0, options.cloudBounceTexture,
  );
  return sky;
}

const bouncePick = new THREE.Color(), bounceScene = new THREE.Color();

export function updateCloudPaint(picture: Lighting, options: Look, pixelRatio: number) {
  // (The clouds' bounce light the colour picked, on the screen, whatever the exposure.)
  picture.clouds.setBounceColour(picture.screenColour(bouncePick.set(options.cloudBounceColour), bounceScene));
  picture.clouds.outline(options.cloudLine ? options.cloudOutlineWidth : 0, options.cloudLineDark, options.cloudOutlineGrain, pixelRatio, options.cloudOutlineByDist);
}
