import { describe, expect, it } from 'vitest';
import { hazeFromDensity, validHazeProfile } from '../src/haze';
import * as legacy from '../src/legacyLooks';
import { LIGHT_AND_SHADE } from '../src/shadowColour';
import {
  applyLook, CLEAR, CLOUD_KEYS, currentLook, HOUR_KEYS, lookColours, PALETTE_REV,
  setSunHeight, SKIES, upgradeLighting,
} from '../src/looks';

describe('painted presets', () => {
  it('supplies missing defaults and remembers garden and cloud edits separately', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    delete saved.gardens;
    delete saved.cloudDryLight;
    delete saved.cloudSpecularOn;
    delete saved.cloudSpecular;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ gardens: false, cloudDryLight: 0, cloudSpecularOn: false, cloudSpecular: CLEAR.cloudSpecular });

    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null };
    for (const name of ['Wind garden', 'Apricot sky']) {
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
    applyLook(options, 'Clear day');
    expect(options).toMatchObject({ gardens: false, cloudDryLight: 0 });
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
      sunIntensity: 0, buildingSpecular: 0, cloudShadowStrength: 0, localShadowDepth: 0, localShadowStart: 2000,
      lightSkyFade: 5400, skyShadowContrast: 0, skyShadowFill: 0, hazeLiftLimit: 0,
    };
    const options = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null, ...edits };
    upgradeLighting(options);
    expect(options).toMatchObject(edits);
    expect(currentLook(options)).toBe('');
    applyLook(options, 'Golden hour');
    expect(options).toMatchObject(LIGHT_AND_SHADE);
    expect(currentLook(options)).toBe('Golden hour');
  });

  it('adds distant sunlight to Clear day while preserving saved lighting choices', () => {
    expect(CLEAR.distantSunlight).toBe(1);
    for (const [name, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...preset, cloudPalette: name, cloudRev: PALETTE_REV };
      delete saved.distantSunlight;
      upgradeLighting(saved);
      expect(saved.distantSunlight).toBe(name === 'Clear day' ? 1 : 0);
    }
    for (const edits of [{ distantSunlight: 0 }, { distantSunlight: 2.2 }, { sunIntensity: 0.7 }]) {
      const saved = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, distantSunlight: undefined, ...edits };
      upgradeLighting(saved);
      expect(saved.distantSunlight).toBe(edits.distantSunlight ?? 0);
    }
  });

  it('corrects untouched Clear day shadows and preserves custom lighting and haze', () => {
    const previous = {
      ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, fov: 74,
      skyFill: 2.95, shadowEven: 0.75, skyShadowDarkenFactor: 0.14,
    };
    const saved = { ...previous };
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Clear day');
    expect(saved.fov).toBe(74);
    const curve = hazeFromDensity(8, 3200);
    for (const edit of [{ skyFill: 3.5 }, { skyShadowDarkenFactor: 0 }, { hazeProfile: curve }]) {
      const custom = { ...previous, ...edit };
      upgradeLighting(custom);
      expect(custom).toEqual({ ...previous, ...edit });
    }
    const disabled = { ...previous, hazeProfile: { ...curve, enabled: false } };
    upgradeLighting(disabled);
    expect(currentLook(disabled)).toBe('Clear day');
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
      if (preset.hazeProfile) expect(validHazeProfile(preset.hazeProfile)).toBe(true);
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
    expect(options.hazeProfile).toBeNull();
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
