import { describe, expect, it } from 'vitest';
import { apricotV16 } from './apricot';
import { BUILDING_DEFAULTS } from '../src/buildingLod';
import { applyQuality, currentQuality, QUALITY_KEYS, QUALITY_NAMES, QUALITY_PRESETS, QUALITY_RANGES } from '../src/quality';
import { AWAY_KEYS, CLOUD_LIGHT_DEFAULTS, awayColoursAt } from '../src/lookColours';
import { CLOUD_HAZE } from '../src/cloudHaze';
import { ENVIRONMENT_LIGHT, SURFACE_SHADOW_FIELDS, SURFACE_SHADOWS } from '../src/environmentLight';
import { newCloudGradient } from '../src/cloudGradient';
import { GROUND_HAZE, HAZE_HEIGHT, hazeFromDensity, presetHaze, validHazeProfile } from '../src/haze';
import * as v3 from '../src/looksV3';
import * as legacy from '../src/legacyLooks';
import { BUILDING_LIGHT_DEFAULTS, LIGHT_AND_SHADE } from '../src/shadowColour';
import {
  applyLook, CLEAR, CLOUD_KEYS, currentLook, HOUR_KEYS, lookColours, PALETTE_REV, presetViews,
  setSunHeight, SKIES, upgradeLighting,
} from '../src/looks';

describe('quality presets', () => {
  const settings = () => ({
    ...structuredClone(SKIES.Rain), ...presetViews('Rain'), cloudPalette: 'Rain', customHaze: null,
    ...BUILDING_DEFAULTS, nearCloudRange: 0, quality: { ...QUALITY_PRESETS.Low },
  });

  it.each(QUALITY_NAMES)('applies %s independently of style and resolution', name => {
    const o = { ...settings(), sharp: 0.75, cloudSharp: true, adaptiveSharpness: true, draw: 2000,
      nearCloudRange: 400, simplifyAt: 150, lowPolyAt: 450, detail: 0.6 };
    expect(currentQuality(o)).toBe('');
    applyQuality(o, name);
    expect(currentQuality(o)).toBe(name);
    expect(currentLook(o)).toBe('Rain');
    expect(o).toMatchObject({ ...QUALITY_RANGES, sharp: 0.75, cloudSharp: true, adaptiveSharpness: true,
      nearCloudRange: name === 'Medium' ? 2000 : 0, simplifyAt: 0, lowPolyAt: 0,
      buildingReduction: name === 'Ultra' ? 'Off' : BUILDING_DEFAULTS.buildingReduction });
    for (const key of QUALITY_KEYS) {
      const original = o.quality;
      const opposite = original[key] === QUALITY_PRESETS.Low[key] ? QUALITY_PRESETS.Ultra : QUALITY_PRESETS.Low;
      o.quality = { ...original, [key]: opposite[key] };
      expect(currentQuality(o)).toBe('');
      expect(o.quality[key]).not.toBe(QUALITY_PRESETS[name][key]);
      o.quality = original;
    }
    expect(currentQuality(o)).toBe(name);
  });

  it('recognises a preset again when its last numeric override is restored', () => {
    const o = settings();
    applyQuality(o, 'Medium');
    expect(o.quality).toMatchObject({ hazeLight: 6, wallFiltering: 8, longBuildings: 35, propDetail: 140, npcDetail: 8 });
    o.quality.hazeLight = 4;
    expect(currentQuality(o)).toBe('');
    o.quality.hazeLight = 6;
    expect(currentQuality(o)).toBe('Medium');
  });

  it('recognises Medium again when the nearby cloud slider returns to 2000 m', () => {
    const o = settings();
    applyQuality(o, 'Medium');
    for (const distance of [0, 1000, 1999]) {
      o.nearCloudRange = distance;
      expect(currentQuality(o)).toBe('');
    }
    o.nearCloudRange = 2000;
    expect(currentQuality(o)).toBe('Medium');
  });

  it('preserves manual distances, quality and resolution across every style', () => {
    const custom = { draw: 3200, detail: 0.8, sharp: 0.75, cloudSharp: true, shadowReach: 700,
      wispDraw: 1250, nearCloudRange: 800, simplifyAt: 170, lowPolyAt: 510, quality: { ...QUALITY_PRESETS.High, smaa: false } };
    const o = { ...settings(), ...structuredClone(custom) };
    for (const name of Object.keys(SKIES)) {
      applyLook(o, name);
      expect(currentLook(o)).toBe(name);
      expect(currentQuality(o)).toBe('');
      expect(o).toMatchObject(custom);
    }
    o.gradeBright = 0.31;
    applyQuality(o, 'Medium');
    expect(currentLook(o)).toBe('');
    expect(o.gradeBright).toBe(0.31);
  });
});

describe('painted presets', () => {
  it('gives every preset lighter surface shadows and a stronger sky tint at distance', () => {
    for (const [name, preset] of Object.entries(SKIES)) {
      expect(preset.shadowLift).toBeGreaterThan(0);
      expect(preset.shadowSkyNear).toBeLessThan(preset.shadowSkyFar);
      expect(preset.shadowFadeStart).toBeLessThan(preset.shadowFadeEnd);
      const saved: Record<string, unknown> = { ...preset, cloudRev: PALETTE_REV, cloudPalette: name };
      for (const key of SURFACE_SHADOW_FIELDS) delete saved[key];
      upgradeLighting(saved);
      expect(saved).toMatchObject(SURFACE_SHADOWS);
      Object.assign(saved, { shadowLift: 0, shadowSkyNear: 0.57, shadowSkyFar: 1, shadowFadeStart: 240, shadowFadeEnd: 180 });
      upgradeLighting(saved);
      expect(saved).toMatchObject({ shadowLift: 0, shadowSkyNear: 0.57, shadowSkyFar: 1, shadowFadeStart: 160, shadowFadeEnd: 180 });
    }
  });

  const textureDefaults = {
    edgeOpacity: 0.36, plantShadows: false,
    wallAO: 'Painted', wallStrength: 0.9, wallReach: 1.32, wallBrush: 1.36, wallBrushSize: 1.85, wallPigment: 'Neutral',
    shadowBrush: true, shadowBrushAmount: 0.8, shadowBrushSize: 1, shadowBrushSoft: 0.65, shadowBrushVariation: 0.9,
    cloudRoundness: 0.5, cloudTextureStrength: 1, cloudTextureSize: 1, cloudWatercolour: true,
    cloudColourStrokes: false, cloudColourOpacity: 0.4,
    cloudEdgeWash: 1, cloudBleed: 0.07, cloudBleedJitter: 0.55, cloudFoldWash: 0.58,
    cloudEdgeTextureSize: 1.12, cloudEdgeSizeJitter: 1, cloudEdgeBlur: 0.12, cloudEdgeBlurJitter: 0.36, cloudWashVariation: 0.86,
  };

  it('preserves the original cloud corners when restoring a custom style', () => {
    const saved = { ...SKIES['Apricot sky'], cloudPalette: 'Apricot sky', cloudRev: PALETTE_REV, cloudRoundness: 0 };
    upgradeLighting(saved);
    expect(saved.cloudRoundness).toBe(0);
    expect(currentLook(saved)).toBe('');
  });

  it.each([
    { cloudEdgeWash: 0.9, cloudBleed: 0.65, cloudBleedJitter: 0.9 },
    { cloudEdgeWash: 0.61, cloudBleed: 0.17, cloudBleedJitter: 1 },
  ])('updates untouched presets with bleed $cloudBleed and preserves custom looks', oldWash => {
    for (const [name, preset] of Object.entries(SKIES)) {
      expect(preset).toMatchObject({ ...textureDefaults, cloudDryLight: 0.32, cloudSharp: false });
      if (name !== 'Rain') expect(preset).toMatchObject({ cloudSpecularOn: false, cloudSpecular: 0.22 });
      expect(preset).not.toHaveProperty('cloudRough');
      expect(preset).not.toHaveProperty('cloudRoughAmount');
      const saved = {
        ...preset, ...oldWash, cloudPalette: name, cloudRev: PALETTE_REV,
        cloudFoldWash: 0.42, cloudEdgeTextureSize: 1, cloudEdgeSizeJitter: 0.55,
        cloudDryLight: name === 'Apricot sky' ? 0.42 : name === 'Wind garden' ? 0.32 : 0,
        cloudRough: false, cloudRoughAmount: 0.35,
      };
      const custom = { ...saved, cloudFoldWash: 0.28 };
      upgradeLighting(saved);
      expect(currentLook(saved)).toBe(name);
      upgradeLighting(custom);
      expect(custom).toMatchObject({ ...oldWash, cloudFoldWash: 0.28 });
    }
  });

  it('updates untouched Blood dawn shadows and palettes while preserving custom lighting and mist', () => {
    const cloudPalette = 'Blood dawn';
    const crimson = {
      ...SKIES[cloudPalette], cloudPalette, cloudRev: PALETTE_REV,
      shadowStrength: 0.92, localShadowDepth: 0.46, localShadowOpacity: 0.94,
    };
    const rose = {
      ...crimson,
      skyZenith: '#24152d', skyMid: '#522747', skyHorizon: '#f74c26', skyGlow: '#ff8d2c', skyAnti: '#b9758d', skySun: '#ffe2ad',
      sunlightColour: '#ff5438', sunlightMix: 0.86, ambientBounceColour: '#b07a99', buildingAwayShade: '#846077', cloudHazeTint: '#a9573f',
      cloudAwayDeep: '#381d35', cloudAwayShade: '#65364e', cloudAwayMid: '#985c6c', cloudAwayLit: '#f87955', cloudAwayBounce: '#985776',
      cloudColDeep: '#351d3c', cloudColShade: '#613049', cloudColMid: '#e33d21', cloudColLit: '#ff8e47', cloudBounceColour: '#f55435',
    };
    const orange = {
      ...rose,
      skyZenith: '#171937', skyMid: '#3d305e', skyAnti: '#7185ce',
      sunlightColour: '#ff963c', sunlightMix: 0.81, ambientBounceColour: '#9381cd', buildingAwayShade: '#79799f',
      cloudAwayDeep: '#2a2a51', cloudAwayShade: '#54547d', cloudAwayMid: '#8f7095', cloudAwayLit: '#f99766', cloudAwayBounce: '#8881b2',
      cloudColDeep: '#301f40', cloudColShade: '#553454', cloudColMid: '#d84b22', cloudColLit: '#ffb751', cloudBounceColour: '#f47934',
    };
    const original = {
      ...orange,
      skyHorizon: '#fa4854', skyGlow: '#ff5840', sunlightColour: '#ff775a', cloudHazeTint: '#914860',
      cloudAwayLit: '#ef877f', cloudColMid: '#cd3f54', cloudColLit: '#ff9362', cloudBounceColour: '#e55162',
      hazeProfile: presetHaze(
        [110, 0, '#634773', 0], [520, 0.046, '#75476d', 0.46], [1250, 0.21, '#af556b', 0.56],
        [2420, 0.65, '#ff7d64', 0.58], [4800, 0.95, '#ffb287', 0.63, 1]),
    };
    for (const saved of structuredClone([original, orange, rose, crimson])) {
      upgradeLighting(saved);
      expect(currentLook(saved)).toBe(cloudPalette);
      expect(saved).toMatchObject({ skyGlow: '#ff6925', skyAnti: '#c95e63', sunlightColour: '#ff321c' });
    }
    const mist = structuredClone(original);
    mist.hazeProfile.keys[3].tint!.color = '#ac4455';
    for (const custom of [
      mist, { ...original, skyGlow: '#ff3200' }, { ...orange, cloudAwayShade: '#663250' },
      { ...rose, sunlightMix: 0 }, { ...crimson, localShadowDepth: 0.7 }, { ...crimson, shadowStrength: 0 },
    ]) {
      const before = structuredClone(custom);
      upgradeLighting(custom);
      expect(custom).toEqual(before);
    }
  });

  it('reduces haze lift only for the unedited Morning mist preset', () => {
    const saved = { ...SKIES['Morning mist'], cloudPalette: 'Morning mist', cloudRev: PALETTE_REV, hazeLiftLimit: 0.03 };
    const custom = { ...saved, shadowStrength: 0.85 };
    upgradeLighting(saved);
    expect(saved.hazeLiftLimit).toBe(0.01);
    expect(currentLook(saved)).toBe('Morning mist');
    upgradeLighting(custom);
    expect(custom).toMatchObject({ hazeLiftLimit: 0.03, shadowStrength: 0.85 });
  });

  it('restores the cast shadow brush without overriding custom shadows', () => {
    const saved: Record<string, unknown> = {
      ...SKIES['Morning mist'], cloudPalette: 'Morning mist', cloudRev: PALETTE_REV, shadowStrength: 0.85,
    };
    for (const key of Object.keys(saved)) if (key.startsWith('shadowBrush')) delete saved[key];
    const custom = { ...saved, localShadowDepth: 0.7 };
    upgradeLighting(saved);
    expect(saved).toMatchObject(SKIES['Morning mist']);
    saved.shadowStrength = 0.85;
    upgradeLighting(saved);
    expect(saved.shadowStrength).toBe(0.85);
    upgradeLighting(custom);
    expect(custom).toMatchObject({ shadowStrength: 0.85, localShadowDepth: 0.7, shadowBrush: true });

    const edits = { shadowBrush: false, shadowBrushAmount: 0, shadowBrushSize: 2.5, shadowBrushSoft: 0, shadowBrushVariation: 0 };
    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null, ...edits };
    upgradeLighting(options);
    expect(options).toMatchObject(edits);
    expect(currentLook(options)).toBe('');
    applyLook(options, 'Clear day');
    expect(options).toMatchObject(textureDefaults);
    expect(currentLook(options)).toBe('Clear day');
  });

  it('keeps the edge and fold washes independent when muted, saved and restored', () => {
    const previous: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    for (const key of Object.keys(textureDefaults)) delete previous[key];
    upgradeLighting(previous);
    expect(previous).toMatchObject(CLEAR);
    const edits = {
      cloudWatercolour: false, cloudEdgeWash: 0.42, cloudBleed: 1, cloudFoldWash: 0, cloudWashVariation: 0.17,
      cloudBleedJitter: 0.34, cloudEdgeTextureSize: 2.5, cloudEdgeBlur: 0.7, cloudEdgeSizeJitter: 0, cloudEdgeBlurJitter: 1,
    };
    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null, ...edits };
    upgradeLighting(options);
    expect(options).toMatchObject(edits);
    expect(currentLook(options)).toBe('');
    applyLook(options, 'Golden hour');
    expect(options).toMatchObject(textureDefaults);
    expect(options.cloudWatercolour).toBe(true);
    expect(options.cloudEdgeWash).toBeGreaterThan(0);
    expect(currentLook(options)).toBe('Golden hour');
  });

  it('keeps cloud texture size and strength independent until a look is selected', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    delete saved.cloudTextureStrength;
    delete saved.cloudTextureSize;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ cloudTextureStrength: 1, cloudTextureSize: 1 });
    for (const [cloudTextureStrength, cloudTextureSize] of [[0, 4], [0.45, 1], [1, 0.25], [2, 1.6]]) {
      const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null, cloudTextureStrength, cloudTextureSize };
      upgradeLighting(options);
      expect(options).toMatchObject({ cloudTextureStrength, cloudTextureSize });
      expect(currentLook(options)).toBe('');
      applyLook(options, 'Golden hour');
      expect(options).toMatchObject({ cloudTextureStrength: 1, cloudTextureSize: 1 });
      expect(currentLook(options)).toBe('Golden hour');
    }
  });

  it('restores directional strengths for each saved look and keeps independent edits including zero', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const { directionalSky, directionalHaze, sunSpread, horizonScale, ...previous } = preset;
      for (const strength of [directionalSky, directionalHaze]) {
        expect(strength).toBeGreaterThan(0);
        expect(strength).toBeLessThanOrEqual(1);
      }
      const saved = { ...previous, cloudPalette, cloudRev: PALETTE_REV };
      upgradeLighting(saved);
      expect(saved).toEqual({ ...preset, cloudPalette, cloudRev: PALETTE_REV });
      for (const edit of [{ directionalSky: 0 }, { directionalHaze: 0 }, { sunSpread: 15 }, { horizonScale: 1.8 }]) {
        const custom = { ...preset, cloudPalette, cloudRev: PALETTE_REV, customHaze: null, ...edit };
        upgradeLighting(custom);
        setSunHeight(custom, 90);
        expect(custom).toMatchObject({ directionalSky, directionalHaze, sunSpread, horizonScale, ...edit });
        setSunHeight(custom, preset.sunHeight);
        expect(currentLook(custom)).toBe('');
        applyLook(custom, cloudPalette);
        expect(currentLook(custom)).toBe(cloudPalette);
      }
    }
  });

  it('fills in building lighting per look and preserves hand-painted colours and zeroes', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...preset, cloudPalette, cloudRev: 8 };
      for (const key of Object.keys(BUILDING_LIGHT_DEFAULTS)) delete saved[key];
      upgradeLighting(saved);
      expect(saved).toMatchObject(preset);
      expect(preset.directionalBuildings).toBeGreaterThan(0);
      expect(preset.windowFadeDistance).toBeLessThan(preset.draw);
      const edits = { ...BUILDING_LIGHT_DEFAULTS, buildingAwayLit: '#eeddaa', buildingAwayShade: '#858bbb',
        buildingAwaySunlight: 0, buildingAwayBounce: 0, buildingAwaySpecular: 0, windowDepth: 0, buildingAwayWindowDepth: 0 };
      const custom = { ...preset, ...edits, cloudPalette, cloudRev: PALETTE_REV, customHaze: null };
      upgradeLighting(custom);
      setSunHeight(custom, 12);
      expect(custom).toMatchObject(edits);
      expect(currentLook(custom)).toBe('');
      applyLook(custom, cloudPalette);
      expect(currentLook(custom)).toBe(cloudPalette);
    }
  });

  it('only restores Golden hour detail on an untouched save from before the building controls', () => {
    const preset = SKIES['Golden hour'];
    const old: Record<string, unknown> = {
      ...preset, cloudPalette: 'Golden hour', cloudRev: 8, washStrength: 0.56, cloudBillows: 0.7,
      cloudAOAmount: 0.57, cloudHalfToneWidth: 0.43, cloudSkylight: 0.18, cloudShadowSoftness: 0.46,
      distantCloudContrast: 0.57, cloudFadeDistance: 2150, cloudAwayMid: '#c7b7df',
      cloudAwayLit: '#ffcead', cloudAwayShade: '#657eaf', cloudAwayDeep: '#31416b',
      cloudAwayBounce: '#aab8f7', cloudAwaySoftness: 0.78,
    };
    for (const key of Object.keys(BUILDING_LIGHT_DEFAULTS)) delete old[key];
    const custom = { ...old, buildingBounce: 0.75 };
    upgradeLighting(custom);
    expect(custom).toMatchObject({ ...old, buildingBounce: 0.75 });
    const beforeCloudControls = { ...old };
    for (const key of [...AWAY_KEYS, ...Object.keys(CLOUD_LIGHT_DEFAULTS)]) delete beforeCloudControls[key];
    upgradeLighting(beforeCloudControls);
    expect(beforeCloudControls).toMatchObject(preset);
    upgradeLighting(old);
    expect(old).toMatchObject(preset);
  });

  it('restores directional cloud settings for past saves and follows the saved hour', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const old: Record<string, unknown> = { ...preset, cloudPalette, cloudRev: 8 };
      for (const key of [...AWAY_KEYS, ...Object.keys(CLOUD_LIGHT_DEFAULTS)]) delete old[key];
      const changed = { ...old, sunHeight: 14, cloudColMid: '#c89abe' };
      upgradeLighting(old);
      expect(old).toMatchObject(preset);
      upgradeLighting(changed);
      expect(changed).toMatchObject({ ...awayColoursAt(14, preset), cloudColMid: '#c89abe' });
      expect(preset.cloudFadeDistance).toBeGreaterThan(200);
      expect(preset.cloudFadeDistance).toBeLessThan(preset.draw);
      expect(preset.distantCloudContrast).toBeGreaterThan(0);
      expect(preset.distantCloudContrast).toBeLessThan(1);
      const brightness = (hex: string) => [1, 3, 5].reduce((y, i, j) =>
        y + [0.2126, 0.7152, 0.0722][j] * (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2, 0);
      const ramp = AWAY_KEYS.slice(0, 4).map(k => brightness(preset[k]));
      expect(ramp.every((v, i) => !i || v > ramp[i - 1])).toBe(true);
    }
  });

  it('keeps each custom opposite swatch and the full slider range independent of sun tracking and reset', () => {
    const cloudPalette = 'Golden hour', preset = SKIES[cloudPalette];
    const edits = { ...CLOUD_LIGHT_DEFAULTS, cloudFadeDistance: 750, distantCloudContrast: 0 };
    for (const key of AWAY_KEYS) {
      const manual = { ...edits, [key]: '#884386' };
      const settings = { ...preset, cloudPalette, cloudRev: PALETTE_REV, customHaze: null, ...manual };
      upgradeLighting(settings);
      setSunHeight(settings, 22);
      expect(settings).toMatchObject({ ...lookColours(22, cloudPalette), ...manual });
      setSunHeight(settings, preset.sunHeight);
      expect(settings).toMatchObject({ ...preset, ...manual });
      expect(currentLook(settings)).toBe('');
      applyLook(settings, cloudPalette);
      expect(currentLook(settings)).toBe(cloudPalette);
    }
  });

  it('restores away band softness in every preset and respects a saved zero', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...preset, cloudPalette, cloudRev: PALETTE_REV };
      delete saved.cloudAwaySoftness;
      upgradeLighting(saved);
      expect(preset.cloudAwaySoftness).toBeGreaterThan(0);
      expect(saved.cloudAwaySoftness).toBe(preset.cloudAwaySoftness);
      expect(saved.cloudHighlightSoftness).toBe(preset.cloudHighlightSoftness);
      saved.cloudAwaySoftness = 0;
      upgradeLighting(saved);
      expect(saved.cloudAwaySoftness).toBe(0);
    }
  });

  it('softens away folds and increases reflected light on unedited revision 10 looks', () => {
    const previous = [
      ['Clear day', 0, '#81b1d6', {}],
      ['Blood dawn', 0.8, '#b84446', {}],
      ['First light', 0.74, '#8e8ac0', { distantCloudContrast: 0.58, cloudHazeFarStrength: 0.58 }],
      ['Morning mist', 0.48, '#97c2c6', {}],
      ['High summer', 0, '#78b3e4', {}],
      ['Storm light', 0.74, '#628eb6', { cloudHalfToneWidth: 0.41, cloudAwayLit: '#f2ba7b' }],
      ['Golden hour', 0.78, '#aab8f7', { cloudHalfToneWidth: 0.41 }],
      ['Last embers', 0.72, '#79689f', {}],
      ['Blue hour', 0.56, '#718dc3', { cloudHalfToneWidth: 0.33 }],
      ['Wind garden', 0.55, '#82b9cb', { cloudHalfToneWidth: 0.47 }],
      ['Apricot sky', 0, '#75638c', {
        skyAnti: '#539ed9', buildingAwayLit: '#fff6f1', buildingAwayShade: '#7483ac',
        buildingAwaySunlight: 0.59, buildingAwayBounce: 0.42, cloudHalfToneWidth: 0.44, cloudSkylight: 0.17,
        cloudAwayDeep: '#334475', cloudAwayShade: '#6579a5', cloudAwayMid: '#bb9dbb', cloudAwayLit: '#f0bd94',
      }],
    ] as const;
    const gradient = { ...newCloudGradient(), enabled: true };
    for (const [cloudPalette, cloudAwaySoftness, cloudAwayBounce, lighting] of previous) {
      const preset = SKIES[cloudPalette];
      const old = { ...preset, cloudPalette, cloudRev: 10, fov: 74, cloudAwaySoftness, cloudAwayBounce, ...lighting };
      const saved = structuredClone(old);
      upgradeLighting(saved);
      expect(currentLook(saved)).toBe(cloudPalette);
      expect(saved.fov).toBe(74);
      expect(saved.cloudAwaySoftness).toBeGreaterThan(cloudAwaySoftness);
      expect(saved.cloudAwayBounce).not.toBe(cloudAwayBounce);
      for (const edit of [{ cloudAwaySoftness: 0.13 }, { cloudAwayBounce: '#e38495' }, { cloudHazeFarStrength: 0 },
        { cloudGradient: gradient }, { cloudBounceGradient: gradient }, { cloudRev: PALETTE_REV }]) {
        const custom = structuredClone({ ...old, ...edit });
        upgradeLighting(custom);
        expect(custom).toEqual({ ...old, ...edit });
      }
    }
    expect(SKIES['First light']).toMatchObject({ distantCloudContrast: 0.85, cloudHazeFarStrength: 0.73, cloudFadeDistance: 2350 });
  });

  it('softens revision 9 away clouds only on untouched presets', () => {
    const old = {
      ...SKIES['Apricot sky'], cloudPalette: 'Apricot sky', cloudRev: 9, cloudHalfToneWidth: 0.28, cloudSkylight: 0.06,
      cloudAwaySoftness: 0, cloudAwayBounce: '#75638c', skyAnti: '#539ed9',
      buildingAwayLit: '#fff6f1', buildingAwayShade: '#7483ac', buildingAwaySunlight: 0.59, buildingAwayBounce: 0.42,
      cloudAwayDeep: '#1c2d57', cloudAwayShade: '#51659a', cloudAwayMid: '#c59dbe', cloudAwayLit: '#ffce96',
    };
    const saved = structuredClone(old);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Apricot sky');
    expect(saved.cloudHalfToneWidth).toBeGreaterThan(old.cloudHalfToneWidth);
    expect(saved.cloudSkylight).toBeGreaterThan(old.cloudSkylight);
    for (const edit of [{ cloudAwayLit: '#efba83' }, { cloudSkylight: 0 }, { cloudHalfToneWidth: 0.2 },
      { buildingAwayBounce: 0 }, { cloudRev: PALETTE_REV }]) {
      const custom = structuredClone({ ...old, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...old, ...edit });
    }
  });

  it('upgrades the revision 8 palette once and keeps hand-painted shade and mist', () => {
    const old = {
      ...SKIES['First light'], cloudPalette: 'First light', cloudRev: 8, fov: 70,
      cloudAwaySoftness: 0.74, cloudHazeFarStrength: 0.58, distantCloudContrast: 0.58,
      skyAnti: '#a3beef', buildingAwayShade: '#8784ae', buildingAwaySunlight: 0.94, cloudSkylight: 0.25,
      cloudHalfToneWidth: 0.45,
      cloudAwayDeep: '#3c477b', cloudAwayShade: '#7185bd', cloudAwayMid: '#abb1d8',
      cloudAwayLit: '#ffd4b0', cloudAwayBounce: '#a7b7ed',
    };
    const saved = structuredClone(old);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('First light');
    expect(saved.fov).toBe(70);
    expect(saved.hazeProfile).not.toBe(SKIES['First light'].hazeProfile);
    for (const edit of [{ cloudAwayShade: '#406687' }, { buildingAwaySunlight: 0 }, { cloudHazeTintAmount: 0 },
      { hazeProfile: null }, { cloudRev: PALETTE_REV }]) {
      const custom = structuredClone({ ...old, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...old, ...edit });
    }
  });

  it('retunes an untouched revision 7 wall without overwriting custom shadows or paint', () => {
    const old = {
      ...structuredClone(CLEAR), cloudRev: 7, cloudPalette: 'Clear day', fov: 71,
      buildingBounce: 0.56, cloudShadowStrength: 0.53, localShadowDepth: 0.7,
    };
    const saved = structuredClone(old);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Clear day');
    expect(saved.fov).toBe(71);
    for (const edit of [{ buildingBounce: 0 }, { cloudShadowStrength: 0 }, { localShadowDepth: 0.4 }, { paintFilter: 2.5 }]) {
      const custom = structuredClone({ ...old, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...old, ...edit });
    }
  });

  it('restores facade bounce on existing looks and preserves a manual zero', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const { buildingBounce, ...old } = preset;
      expect(buildingBounce).toBeGreaterThan(0);
      expect(buildingBounce).toBeLessThanOrEqual(1);
      const saved = { ...old, cloudPalette, cloudRev: PALETTE_REV };
      upgradeLighting(saved);
      expect(saved).toMatchObject(preset);
      const custom = { ...saved, buildingBounce: 0, customHaze: null };
      upgradeLighting(custom);
      expect(custom.buildingBounce).toBe(0);
      expect(currentLook(custom)).toBe('');
      applyLook(custom, cloudPalette);
      expect(custom.buildingBounce).toBe(buildingBounce);
    }
  });

  it('updates the old paint radius on unedited presets and keeps manual visibility settings', () => {
    const oldFilters: Record<string, number> = {
      'High summer': 2, 'Storm light': 2, 'Morning mist': 3, 'Blue hour': 3, 'Wind garden': 1.5,
    };
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const { distantWisps, hazeHighlightFade, ...other } = preset;
      expect(distantWisps).toBeGreaterThan(0);
      expect(distantWisps).toBeLessThan(1);
      expect(hazeHighlightFade).toBeGreaterThan(0);
      expect(hazeHighlightFade).toBeLessThanOrEqual(1);
      const old = { ...other, cloudPalette, cloudRev: 6, paintFilter: oldFilters[cloudPalette] ?? 2.5 };
      const edited = { ...old, paintFilter: 0, distantWisps: 0, hazeHighlightFade: 0 };
      upgradeLighting(edited);
      expect(edited).toMatchObject({ paintFilter: 0, distantWisps: 0, hazeHighlightFade: 0 });
      upgradeLighting(old);
      expect(old).toMatchObject(preset);
    }
  });

  it('updates the old Clear day far tint only for an untouched preset', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    delete saved.directionalSky;
    delete saved.directionalHaze;
    const old = structuredClone(CLEAR.hazeProfile)!;
    old.keys.at(-1)!.tint!.amount = 0.9;
    saved.hazeProfile = old;
    const edited = { ...saved, skyAnti: '#8eaac6' };
    upgradeLighting(saved);
    expect(saved).toMatchObject(CLEAR);
    upgradeLighting(edited);
    expect(edited).toMatchObject({ skyAnti: '#8eaac6', hazeProfile: old });
    saved.hazeProfile = old;
    upgradeLighting(saved);
    expect(saved.hazeProfile).toEqual(old);
  });

  it('keeps height drop off optional in existing looks and restores the preset after edits', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    delete saved.hazeHeightDropOff;
    delete saved.hazeHalfHeight;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ hazeHeightDropOff: false, hazeHalfHeight: 1200 });
    const edits = { hazeHeightDropOff: true, hazeHalfHeight: 650 };
    const options = { ...structuredClone(CLEAR), ...edits, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null };
    upgradeLighting(options);
    expect(options).toMatchObject({ ...CLEAR, ...edits });
    expect(currentLook(options)).toBe('');
    applyLook(options, 'Clear day');
    expect(options).toMatchObject({ ...CLEAR, customHaze: null });
    applyLook(options, 'Last embers');
    expect(options.hazeHeightDropOff).toBe(true);
    options.hazeHeightDropOff = false;
    upgradeLighting(options);
    expect(options.hazeHeightDropOff).toBe(false);
  });

  it('adds cloud-top haze to existing looks and keeps edits separate from distance haze', () => {
    const saved: Record<string, unknown> = { ...v3.CLEAR, cloudPalette: 'Clear day', cloudRev: 3, skyFill: 3.5 };
    for (const key of Object.keys(CLOUD_HAZE)) delete saved[key];
    upgradeLighting(saved);
    expect(saved).toMatchObject(CLOUD_HAZE);
    const curve = hazeFromDensity(8, 4500);
    const edits = { cloudHazeOn: false, cloudHazeHeight: 520, cloudHazeFalloff: 0,
      cloudHazeNear: 90, cloudHazeFar: 1550, cloudHazeNearStrength: 0, cloudHazeFarStrength: 0.8,
      cloudHazeTint: '#ffeabb', cloudHazeTintAmount: 0.65 };
    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null, hazeProfile: curve, ...edits };
    upgradeLighting(options);
    expect(options).toMatchObject({ ...edits, hazeProfile: curve });
    expect(currentLook({ ...CLEAR, ...edits })).toBe('');
    applyLook(options, 'Morning mist');
    expect(options).toMatchObject({ ...SKIES['Morning mist'], customHaze: curve });
    expect(currentLook(options)).toBe('Morning mist');
  });

  it('supplies missing defaults and remembers garden and cloud edits separately', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    delete saved.gardens;
    delete saved.plantShadows;
    delete saved.cloudDryLight;
    delete saved.cloudSpecularOn;
    delete saved.cloudSpecular;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ gardens: true, plantShadows: false, cloudDryLight: 0.32, cloudSpecularOn: false, cloudSpecular: CLEAR.cloudSpecular });

    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null };
    for (const name of Object.keys(SKIES)) {
      options.gardens = false;
      options.plantShadows = true;
      applyLook(options, name);
      expect(options.gardens).toBe(true);
      expect(options.plantShadows).toBe(false);
      expect(options.cloudDryLight).toBeGreaterThan(0);
      expect(options.cloudSpecular).toBeGreaterThan(0);
      for (const edit of [{ gardens: false }, { plantShadows: true }, { cloudDryLight: 0 }, { cloudSpecularOn: !options.cloudSpecularOn }, { cloudSpecular: 0 }]) {
        const restored = { ...structuredClone(options), ...edit };
        upgradeLighting(restored);
        expect(restored).toEqual({ ...options, ...edit });
        expect(currentLook(restored)).toBe('');
      }
    }
  });

  it('enables gardens on unchanged revision 4 presets and preserves custom looks', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const gardens = cloudPalette === 'Wind garden' || cloudPalette === 'Apricot sky';
      const saved = { ...preset, cloudPalette, cloudRev: 4, gardens, fov: 72 };
      const edited = { ...saved, gardens: false, brushwork: 0.17 };
      upgradeLighting(saved);
      expect(saved).toMatchObject({ ...preset, gardens: true, fov: 72 });
      expect(currentLook(saved)).toBe(cloudPalette);
      upgradeLighting(edited);
      expect(edited).toMatchObject({ gardens: false, brushwork: 0.17 });
    }
  });

  it('keeps a saved cloud specular strength and enables the effect only for Rain', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudRev: PALETTE_REV, cloudSpecular: 0.47 };
    delete saved.cloudSpecularOn;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ cloudSpecularOn: false, cloudSpecular: 0.47 });
    for (const [name, look] of Object.entries(SKIES)) expect(look.cloudSpecularOn).toBe(name === 'Rain');
  });

  it.each(['Apricot sky', 'Last embers'])('upgrades neutral %s lighting once and preserves edits', name => {
    const old = { ...SKIES[name], ...ENVIRONMENT_LIGHT, ...presetViews(name), cloudPalette: name, cloudRev: 17 };
    const saved = { ...old, draw: 4100 };
    upgradeLighting(saved);
    expect(saved).toMatchObject({ ambientSource: 'Gradient', cloudRev: PALETTE_REV, draw: 4100 });
    expect(currentLook(saved)).toBe(name);
    for (const edit of [{ lightColour: '#abcdef' }, { ambientIntensity: 0 }, { sunHeight: 12 },
      { skyFlat: '#123456' }, { cloudRev: PALETTE_REV }]) {
      const custom = structuredClone({ ...old, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...old, ...edit, cloudRev: PALETTE_REV });
    }
  });

  it('gives an untouched revision 15 preset the stronger cloud shadows and keeps hand edits', () => {
    const before = { ...apricotV16(), cloudShadowStrength: 0.3 };
    const saved: Record<string, unknown> = { ...before, cloudRev: 15, volume: 0.35 };
    upgradeLighting(saved);
    expect(saved.cloudShadowStrength).toBe(0.8);
    expect(currentLook(saved as never)).toBe('Apricot sky');
    expect(saved.volume).toBe(0.35);
    for (const edit of [{ cloudShadowStrength: 0.45 }, { gradeSat: 0.16 }]) {
      const custom: Record<string, unknown> = { ...before, ...edit, cloudRev: 15, cloudPalette: 'Apricot sky' };
      upgradeLighting(custom);
      expect(custom.cloudShadowStrength).toBe(edit.cloudShadowStrength ?? 0.3);
    }
    for (const look of Object.values(SKIES)) expect(look.cloudShadowStrength).toBe(0.8);
  });

  it('restores colour and lighter shadows to untouched Rain saves while preserving custom paint and air', () => {
    const old = {
      ...SKIES.Rain, cloudRev: 13, cloudPalette: 'Rain', ...presetViews('Rain'), volume: 0.35,
      windowFadeDistance: 1490, edgeOpacity: 0.5, cloudHazeHeight: 560, cloudHazeFalloff: 0.51,
      cloudHazeNear: 60, cloudHazeFar: 780, cloudHazeNearStrength: 0.09, cloudHazeFarStrength: 0.68,
      awayHaze: { ...presetViews('Rain').awayHaze, cloudHazeHeight: 485, cloudHazeFalloff: 0.57,
        cloudHazeFar: 930, cloudHazeNearStrength: 0.07, cloudHazeFarStrength: 0.55 },
      cloudShadowStrength: 0.38, buildingSat: 0.21, gradeContrast: 1.08, gradeSat: 0.22, gradeTintAmount: 0.68,
      cloudAOAmount: 0.64, cloudBounceAmount: 0.52, cloudSkylight: 0.19,
      cloudAwayDeep: '#13243e', cloudAwayShade: '#304865', cloudAwayMid: '#577897',
      cloudColDeep: '#243957', cloudColShade: '#4a6885',
    };
    const saved = structuredClone(old);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Rain');
    expect(saved.gradeSat).toBeGreaterThan(old.gradeSat);
    expect(saved.cloudShadowStrength).toBe(SKIES.Rain.cloudShadowStrength);
    expect(saved.volume).toBe(old.volume);
    for (const edit of [{ gradeSat: 0.16 }, { specularity: 1.2 }, { upperAtmosphere: 0.4 },
      { awayHaze: { ...old.awayHaze, cloudHazeHeight: 320 } }]) {
      const custom = structuredClone({ ...old, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...old, ...edit });
    }
  });

  it('keeps weather controls independent through edits, reloads and look changes', () => {
    const settings = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null };
    applyLook(settings, 'Rain');
    expect(settings.rain).toBeGreaterThan(0);
    expect(settings.wetness).toBeGreaterThan(0);
    expect(settings.buildingSpecular).toBeGreaterThan(CLEAR.buildingSpecular);
    expect(settings.gradeSat).toBeLessThan(CLEAR.gradeSat);
    for (const edit of [{ rain: 0 }, { wetness: 0 }, { specularity: 0 }, { upperAtmosphere: 0.45 }, { upperAltitude: 0 }]) {
      const restored = structuredClone({ ...settings, ...edit });
      upgradeLighting(restored);
      expect(restored).toMatchObject({ ...settings, ...edit });
      expect(currentLook(restored)).toBe('');
      applyLook(restored, 'Rain');
      expect(currentLook(restored)).toBe('Rain');
    }
    applyLook(settings, 'Sunshower');
    expect(settings.rain).toBeGreaterThan(0);
    expect(settings.rain).toBeLessThan(SKIES.Rain.rain);
    expect(settings.wetness).toBeGreaterThan(settings.rain);
    expect(settings.sunSize).toBeGreaterThan(0);
    for (const name of Object.keys(SKIES)) {
      if (name === 'Rain' || name === 'Sunshower') continue;
      applyLook(settings, name);
      expect(settings).toMatchObject({ rain: 0, wetness: 0, specularity: 1, upperAtmosphere: 0, upperAltitude: 650 });
    }
  });

  it('loads earlier lighting defaults, keeps edited sliders including zeroes and resets them on preset selection', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    for (const key of Object.keys(LIGHT_AND_SHADE)) delete saved[key];
    delete saved.groundHaze;
    delete saved.groundHazeStart;
    delete saved.groundHazeCeiling;
    upgradeLighting(saved);
    expect(saved).toMatchObject(CLEAR);

    const edits = {
      groundHaze: 0, groundHazeStart: 1900, groundHazeCeiling: 770,
      sunIntensity: 0, buildingSpecular: 0, cloudShadowStrength: 0, cloudShadeMix: 0, skyHazeMix: 0, localShadowDepth: 0, localShadowStart: 2000,
      lightSkyFade: 5400, skyShadowContrast: 0, skyShadowFill: 0, hazeLiftLimit: 0,
    };
    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null, ...edits };
    upgradeLighting(options);
    expect(options).toMatchObject(edits);
    expect(currentLook(options)).toBe('');
    applyLook(options, 'Golden hour');
    expect(options).toMatchObject(SKIES['Golden hour']);
    expect(currentLook(options)).toBe('Golden hour');
  });

  it('upgrades every untouched revision 3 look and supplies missing lighting controls', () => {
    expect(CLEAR.distantSunlight).toBe(1);
    for (const [cloudPalette, preset] of Object.entries(v3.SKIES)) {
      for (const missing of [false, true]) {
        const saved: Record<string, unknown> = { ...structuredClone(preset), cloudPalette, cloudRev: 3, fov: 70 };
        delete saved.cloudShadeMix;
        delete saved.skyHazeMix;
        if (missing) delete saved.distantSunlight;
        upgradeLighting(saved);
        expect(saved).toMatchObject({ ...SKIES[cloudPalette], cloudPalette, fov: 70 });
        expect(saved.hazeProfile).not.toBe(SKIES[cloudPalette].hazeProfile);
        saved.cloudRev = PALETTE_REV;
        const reload = structuredClone(saved);
        upgradeLighting(reload);
        expect(reload).toEqual(saved);
      }
    }
    for (const edits of [{ distantSunlight: 0 }, { distantSunlight: 2.2 }, { sunIntensity: 0.7 }]) {
      const saved = { ...v3.CLEAR, cloudPalette: 'Clear day', cloudRev: 3, distantSunlight: undefined, ...edits };
      upgradeLighting(saved);
      expect(saved.distantSunlight).toBe(edits.distantSunlight ?? 0);
      expect(saved.cloudShadeMix).toBe(0);
      expect(saved.skyHazeMix).toBe(0);
    }
  });

  it('keeps revision 3 curve edits, sun tracking and hand-painted swatches after reload', () => {
    const options = { ...structuredClone(v3.SKIES['Morning mist']), cloudPalette: 'Morning mist', cloudRev: 3 };
    options.hazeProfile!.keys[2].opacity = 0.17;
    const original = structuredClone(options);
    upgradeLighting(options);
    expect(options).toEqual({ ...original, cloudPalette: 'v3:Morning mist', rain: 0, wetness: 0,
      ...GROUND_HAZE, ...ENVIRONMENT_LIGHT, ...SURFACE_SHADOWS,
      specularity: 1, upperAtmosphere: 0, upperAltitude: 650, ...textureDefaults, edgeOpacity: 0.5, ...HAZE_HEIGHT,
      ...BUILDING_LIGHT_DEFAULTS, ...CLOUD_LIGHT_DEFAULTS, ...awayColoursAt(original.sunHeight),
      directionalSky: 0, directionalHaze: 0, sunSpread: 60, horizonScale: 1, hazeHighlightFade: 0, buildingBounce: 0, distantWisps: 1 });
    options.cloudRev = PALETTE_REV;
    options.cloudColDeep = '#102030';
    upgradeLighting(options);
    setSunHeight(options, 38);
    expect(options).toMatchObject({ ...lookColours(38, 'v3:Morning mist'), cloudColDeep: '#102030' });
    setSunHeight(options, original.sunHeight);
    expect(options).toMatchObject({ ...original, cloudRev: PALETTE_REV, cloudPalette: 'v3:Morning mist', cloudColDeep: '#102030' });
  });

  it('updates the light controls only on a complete match for the earlier look', () => {
    const previous = {
      ...structuredClone(SKIES['Blue hour']), cloudRev: PALETTE_REV, cloudPalette: 'Blue hour', fov: 74,
      localShadowDepth: 0.14, skyShadowFill: 0.96, skyShadowDarkenFactor: 0.27, hazeLiftLimit: 0.08,
      lightSkyBlend: 0.12, cloudShadeMix: 0.62,
    };
    const saved = structuredClone(previous);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Blue hour');
    expect(saved.fov).toBe(74);

    const curve = structuredClone(previous.hazeProfile)!;
    curve.keys[1].opacity = 0.11;
    for (const edit of [{ hazeLiftLimit: 0 }, { cloudColShade: '#789bee' }, { hazeProfile: curve }]) {
      const custom = { ...previous, ...edit };
      const copy = structuredClone(custom);
      upgradeLighting(custom);
      expect(custom).toEqual(copy);
    }
  });

  it.each([
    { localShadowStart: 1500, localShadowFade: 3000 },
    { localShadowStart: 700, localShadowFade: 3200 },
    { cloudShadeMix: 0.74, localShadowDepth: 0.22, localShadowStart: 100, localShadowFade: 2600, hazeLiftLimit: 0.07 },
  ])('updates only untouched Clear day looks with the $localShadowStart m fade start', settings => {
    const previous = {
      ...structuredClone(CLEAR), cloudPalette: 'Clear day', cloudRev: PALETTE_REV, fov: 74,
      ambientBounceColour: '#96c5fa', ambientBounceMix: 0.52, cloudShadeMix: 0.3, localShadowDepth: 0.48,
      ...settings,
      hazeProfile: settings.localShadowStart === 1500 ? structuredClone(CLEAR.hazeProfile)! : presetHaze(
        [100, 0, '#91c1eb', 0], [540, 0.045, '#95c9f1', 0.25], [1350, 0.14, '#9acef1', 0.45],
        [3000, 0.27, '#acdbf3', 0.8], [5550, 0.4, '#aed7f1', 0.9]),
    };
    const saved = structuredClone(previous);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Clear day');
    expect(saved.fov).toBe(74);
    const curve = structuredClone(previous.hazeProfile);
    curve.keys[2].opacity = 0.03;
    for (const edit of [
      { ambientBounceColour: '#adbfe4' }, { ambientBounceMix: 0 }, { cloudShadeMix: 0 }, { localShadowDepth: 0.6 },
      { localShadowStart: 360 }, { localShadowFade: 4000 }, { hazeProfile: curve },
    ]) {
      const custom = structuredClone({ ...previous, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...previous, ...edit });
    }
  });

  it('corrects untouched revision 3 Clear day shadows and preserves custom lighting and haze', () => {
    const previous = {
      ...v3.CLEAR, cloudPalette: 'Clear day', cloudRev: 3, fov: 74,
      skyFill: 2.95, shadowEven: 0.75, skyShadowDarkenFactor: 0.14,
    };
    const saved = { ...previous };
    upgradeLighting(saved);
    expect(saved).toMatchObject(CLEAR);
    expect(saved.fov).toBe(74);
    const curve = hazeFromDensity(8, 3200);
    for (const edit of [{ skyFill: 3.5 }, { skyShadowDarkenFactor: 0 }, { hazeProfile: curve }]) {
      const custom = { ...previous, ...edit };
      upgradeLighting(custom);
      expect(custom).toEqual({ ...previous, ...edit, cloudPalette: 'v3:Clear day', rain: 0, wetness: 0,
        ...GROUND_HAZE, ...ENVIRONMENT_LIGHT, ...SURFACE_SHADOWS,
        specularity: 1, upperAtmosphere: 0, upperAltitude: 650, ...textureDefaults, edgeOpacity: 0.5, ...HAZE_HEIGHT,
        ...BUILDING_LIGHT_DEFAULTS, ...CLOUD_LIGHT_DEFAULTS, ...awayColoursAt(previous.sunHeight),
        directionalSky: 0, directionalHaze: 0, sunSpread: 60, horizonScale: 1, hazeHighlightFade: 0, buildingBounce: 0, distantWisps: 1 });
    }
    const disabled = { ...previous, hazeProfile: { ...curve, enabled: false } };
    upgradeLighting(disabled);
    expect(currentLook({ ...CLEAR, ...disabled })).toBe('');
    expect(disabled.hazeProfile).toEqual({ ...curve, enabled: false });
  });

  it('widens saved preset lines once and keeps custom widths', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved = { ...preset, cloudPalette, cloudRev: PALETTE_REV, edgeRev: 1, edgeWidth: 3 };
      const custom = { ...saved, edgeWidth: 4.2 };
      upgradeLighting(saved);
      expect(currentLook(saved)).toBe(cloudPalette);
      upgradeLighting(custom);
      expect(custom.edgeWidth).toBe(4.2);
      const edited = { ...saved, edgeRev: 2, edgeWidth: 3 };
      upgradeLighting(edited);
      expect(edited.edgeWidth).toBe(3);
    }
  });

  it('preserves a faded pencil on reload and restores the preset opacity on selection', () => {
    const saved = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, edgeOpacity: 0, customHaze: null };
    upgradeLighting(saved);
    expect(saved.edgeOpacity).toBe(0);
    expect(currentLook(saved)).toBe('');
    applyLook(saved, 'Clear day');
    expect(saved.edgeOpacity).toBe(0.36);
  });

  it('sets an entire look and honours hand edits when the sun moves', () => {
    const options = { ...CLEAR, cloudPalette: 'Clear day', customHaze: null, fov: 73, sound: false };
    for (const [name, preset] of Object.entries(SKIES)) {
      expect(Object.keys(preset).sort()).toEqual(Object.keys(CLEAR).sort());
      expect(preset).toMatchObject({
        edges: true, edgeDebug: false, edgeWidth: 5, edgeWobble: 0, cloudLine: true, cloudBrush: true,
        cloudBounce: true, shadows: true, shadowByHeight: true, matchShadowsToSky: true,
      });
      expect(preset.sunlightMix).toBeGreaterThan(0);
      expect(preset.ambientBounceMix).toBeGreaterThan(0);
      expect(preset.skyShadowDarkenFactor).toBeGreaterThan(0);
      expect(preset.localShadowFade).toBeLessThan(preset.draw);
      expect(preset).toMatchObject({ cloudStrokes: 0, cloudLitNoise: 0, cloudBounceTexture: 0, cloudHazeOn: true, skyHazeMix: 1 });
      expect(preset.cloudShadeMix).toBeGreaterThan(0);
      expect(preset.hazeShadows).toBeGreaterThan(0);
      expect(preset.cloudHazeFar).toBeGreaterThan(preset.cloudHazeNear);
      expect(preset.cloudHazeFarStrength).toBeGreaterThan(preset.cloudHazeNearStrength);
      expect(validHazeProfile(preset.hazeProfile)).toBe(true);
      expect(preset.hazeProfile!.enabled).toBe(true);
      const keys = preset.hazeProfile!.keys;
      expect(keys[0].opacity).toBe(0);
      expect(keys.at(-1)!.opacity).toBeGreaterThan(0);
      expect(keys.slice(1).every((key, i) => key.position > keys[i].position && key.opacity >= keys[i].opacity)).toBe(true);
      applyLook(options, name);
      expect(options).toMatchObject({ ...preset, cloudPalette: name, fov: 73, sound: false });
      expect(currentLook(options)).toBe(name);
      const home = lookColours(preset.sunHeight, name);
      for (const k of HOUR_KEYS) expect(home[k]).toBe(preset[k]);
      setSunHeight(options, -8);
      expect(CLOUD_KEYS.some(k => options[k] !== home[k])).toBe(true);
      expect(currentLook(options)).toBe('');
      options.skyGlow = '#123456';
      setSunHeight(options, preset.sunHeight);
      expect(options).toMatchObject({ ...preset, skyGlow: '#123456' });
    }
  });

  it('keeps edits to haze points out of the preset and remembers the last custom curve', () => {
    const options = { ...CLEAR, cloudPalette: 'Clear day', customHaze: null };
    applyLook(options, 'Morning mist');
    const haze = options.hazeProfile!;
    const original = structuredClone(haze);
    haze.keys[2].tint!.amount = 0.71;
    haze.keys[2].opacity = 0.35;
    expect(currentLook(options)).toBe('');
    applyLook(options, 'High summer');
    expect(options.hazeProfile).toEqual(SKIES['High summer'].hazeProfile);
    expect(options.customHaze).toEqual(haze);
    applyLook(options, 'Morning mist');
    expect(options.hazeProfile).toEqual(original);
    expect(options.customHaze).toEqual(haze);
    expect(currentLook(JSON.parse(JSON.stringify(options)))).toBe('Morning mist');
    options.hazeProfile!.enabled = false;
    expect(currentLook(options)).toBe('');
  });

  it('upgrades every untouched old look to a current choice without changing unrelated settings', () => {
    const names = new Set<string>();
    for (const [cloudPalette, previous] of Object.entries(legacy.SKIES)) {
      const saved = { ...previous, cloudRev: 2, cloudPalette, fov: 72, sound: false, hazeProfile: null };
      upgradeLighting(saved);
      expect(currentLook({ ...CLEAR, ...saved })).toBe(saved.cloudPalette);
      expect(saved).toMatchObject({ ...SKIES[saved.cloudPalette], fov: 72, sound: false });
      expect(saved).not.toMatchObject(previous);
      names.add(saved.cloudPalette);
    }
    expect(names.size).toBe(Object.keys(legacy.SKIES).length);
    expect(Object.keys(SKIES).filter(name => !names.has(name))).toEqual([
      'Blood dawn', 'Rain', 'Wind garden', 'Apricot sky', 'Porcelain', 'Jade tide', 'Wild rose', 'Moonstone',
      'Sunshower', 'Wisteria', 'Polar glow',
    ]);
  });

  it('keeps custom looks and their sun tracking, including those based on retired colours', () => {
    const hazeProfile = hazeFromDensity(10, 5400);
    for (const cloudPalette of ['Golden hour', 'Violet dusk']) {
      const previous = legacy.SKIES[cloudPalette];
      const saved = { ...previous, cloudPalette, cloudRev: 2, hazeProfile, cloudColDeep: '#bababa', sunlightMix: 0 };
      upgradeLighting(saved);
      expect(currentLook({ ...CLEAR, ...saved })).toBe('');
      expect(saved).toMatchObject({ ...previous, hazeProfile, cloudColDeep: '#bababa', sunlightMix: 0 });
      saved.cloudRev = PALETTE_REV;
      const restored = { ...CLEAR, ...structuredClone(saved) };
      upgradeLighting(restored);
      expect(restored).toEqual(saved);
      setSunHeight(restored, 21);
      expect(restored).toMatchObject({ ...legacy.lookColours(21, cloudPalette), cloudColDeep: '#bababa' });
    }
  });
});
