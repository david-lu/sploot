import { describe, expect, it } from 'vitest';
import { CLOUD_HAZE } from '../src/cloudHaze';
import { HAZE_HEIGHT, hazeFromDensity, presetHaze, validHazeProfile } from '../src/haze';
import * as v3 from '../src/looksV3';
import * as legacy from '../src/legacyLooks';
import { LIGHT_AND_SHADE } from '../src/shadowColour';
import {
  applyLook, CLEAR, CLOUD_KEYS, currentLook, HOUR_KEYS, lookColours, PALETTE_REV,
  setSunHeight, SKIES, upgradeLighting,
} from '../src/looks';

describe('painted presets', () => {
  const textureDefaults = {
    wallAO: 'Painted', wallStrength: 0.72, wallReach: 0.67, wallBrush: 1.18, wallBrushSize: 1.24, wallPigment: 'Indigo',
    shadowBrush: true, shadowBrushAmount: 0.8, shadowBrushSize: 1, shadowBrushSoft: 0.65, shadowBrushVariation: 0.9,
    cloudTextureStrength: 1, cloudTextureSize: 1, cloudWatercolour: true,
    cloudEdgeWash: 1, cloudBleed: 0.07, cloudBleedJitter: 0.55, cloudFoldWash: 0.58,
    cloudEdgeTextureSize: 1.12, cloudEdgeSizeJitter: 1, cloudEdgeBlur: 0.12, cloudEdgeBlurJitter: 0.36, cloudWashVariation: 0.86,
  };

  it.each([
    { cloudEdgeWash: 0.9, cloudBleed: 0.65, cloudBleedJitter: 0.9 },
    { cloudEdgeWash: 0.61, cloudBleed: 0.17, cloudBleedJitter: 1 },
  ])('updates untouched presets with bleed $cloudBleed and preserves custom looks', oldWash => {
    for (const [name, preset] of Object.entries(SKIES)) {
      expect(preset).toMatchObject({ ...textureDefaults, cloudDryLight: 0.32, cloudSharp: false, cloudSpecularOn: false, cloudSpecular: 0.22 });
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
    delete saved.cloudDryLight;
    delete saved.cloudSpecularOn;
    delete saved.cloudSpecular;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ gardens: true, cloudDryLight: 0.32, cloudSpecularOn: false, cloudSpecular: CLEAR.cloudSpecular });

    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null };
    for (const name of Object.keys(SKIES)) {
      options.gardens = false;
      applyLook(options, name);
      expect(options.gardens).toBe(true);
      expect(options.cloudDryLight).toBeGreaterThan(0);
      expect(options.cloudSpecular).toBeGreaterThan(0);
      for (const edit of [{ gardens: false }, { cloudDryLight: 0 }, { cloudSpecularOn: true }, { cloudSpecular: 0 }]) {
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

  it('keeps a saved cloud specular strength while leaving the effect off until enabled', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudRev: PALETTE_REV, cloudSpecular: 0.47 };
    delete saved.cloudSpecularOn;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ cloudSpecularOn: false, cloudSpecular: 0.47 });
    for (const look of Object.values(SKIES)) expect(look.cloudSpecularOn).toBe(false);
  });

  it('loads earlier lighting defaults, keeps edited sliders including zeroes and resets them on preset selection', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    for (const key of Object.keys(LIGHT_AND_SHADE)) delete saved[key];
    upgradeLighting(saved);
    expect(saved).toMatchObject(CLEAR);

    const edits = {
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
    expect(options).toEqual({ ...original, cloudPalette: 'v3:Morning mist', ...textureDefaults, ...HAZE_HEIGHT });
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
      expect(custom).toEqual({ ...previous, ...edit, cloudPalette: 'v3:Clear day', ...textureDefaults, ...HAZE_HEIGHT });
    }
    const disabled = { ...previous, hazeProfile: { ...curve, enabled: false } };
    upgradeLighting(disabled);
    expect(currentLook({ ...CLEAR, ...disabled })).toBe('');
    expect(disabled.hazeProfile).toEqual({ ...curve, enabled: false });
  });

  it('sets an entire look and honours hand edits when the sun moves', () => {
    const options = { ...CLEAR, cloudPalette: 'Clear day', customHaze: null, fov: 73, sound: false };
    for (const [name, preset] of Object.entries(SKIES)) {
      expect(Object.keys(preset).sort()).toEqual(Object.keys(CLEAR).sort());
      expect(preset).toMatchObject({
        edges: true, edgeDebug: false, edgeWidth: 3, edgeWobble: 0, cloudLine: true, cloudBrush: true,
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
    expect(Object.keys(SKIES).filter(name => !names.has(name))).toEqual(['Wind garden', 'Apricot sky']);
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
