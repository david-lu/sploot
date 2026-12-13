import { describe, expect, it } from 'vitest';
import { CLEAR, SKIES, lookColours, upgradeLighting } from '../src/legacyLooks';
import { CLOUD_KEYS } from '../src/lookColours';

// Actual saved values, independent of how the current presets are tuned.
const oldStorm = {
  sunHeight: 25, shadowStrength: 0.71, lightSoftness: 0.42, cloudDensity: 2, haze: 16, exposureComp: -0.55,
  buildingLight: 1.6, buildingTint: '#fff3e1', gradeTint: '#4f6f96', gradeTintAmount: 0.2,
  gradeContrast: 1.07, gradeSat: 0.99, gradeBright: 1.03, cloudColLit: '#fffaec', cloudColMid: '#d8def0',
  cloudColShade: '#b4c0e2', cloudColDeep: '#98a4cb', cloudBounceColour: '#dfdedd',
  skyFill: 3.2, shadowColour: 1.5, shadowTint: '#a6a8f0', shadowTintAmount: 1, shadowEven: 1,
};
describe('saved lighting up to palette revision 2', () => {
  it('updates Clear day clouds and glow once, preserving individual colour edits', () => {
    const previous = {
      ...CLEAR, cloudPalette: 'Clear day', cloudRev: 1, skyGlow: '#fff6db',
      cloudColLit: '#fff9e6', cloudColMid: '#e4ebf6', cloudColShade: '#b6cef1', cloudColDeep: '#89a4da',
    };
    const saved = { ...previous };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...CLEAR, cloudPalette: 'Clear day', cloudRev: 1 });
    const edits = { cloudColLit: '#ffffff', cloudColShade: '#cceeff', skyGlow: '#f7fcff', fov: 71 };
    const custom = { ...previous, ...edits };
    upgradeLighting(custom);
    expect(custom).toEqual({ ...saved, ...edits });
    const chosen = { ...previous, cloudRev: 2 };
    upgradeLighting(chosen);
    expect(chosen).toEqual({ ...previous, cloudRev: 2 });
  });

  it('recognises the previous Clear day colours with the sun at 40 degrees', () => {
    const saved = {
      ...CLEAR, cloudPalette: 'Clear day', cloudRev: 1, sunHeight: 40, ...lookColours(40),
      cloudColLit: '#fff9e7', cloudColMid: '#e2e8f5', cloudColShade: '#b6cbed', cloudColDeep: '#8da4d7',
      skyGlow: '#f3f2e0',
    };
    upgradeLighting(saved);
    expect(saved).toMatchObject(lookColours(40));
  });

  it('strengthens every preset once and keeps manual shadow settings', () => {
    const previous: Record<string, number> = {
      'Clear day': 0.62, 'Morning mist': 0.4, 'Golden hour': 0.62, 'Sunset fire': 0.55,
      'Violet dusk': 0.42, 'Storm light': 0.71, 'Dreamscape': 0.46, 'Emerald world': 0.57,
    };
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const shadowStrength = previous[cloudPalette];
      expect(preset.shadows).toBe(true);
      expect(preset.shadowStrength).toBeGreaterThan(shadowStrength);
      const old = { ...preset, cloudPalette, shadowStrength };
      const saved = { ...old };
      upgradeLighting(saved);
      expect(saved).toEqual({ ...preset, cloudPalette });
      for (const edit of [{ shadowStrength: 0 }, { shadowStrength: 0.27, shadows: false }, { shadowRev: 1 }]) {
        const custom = { ...old, ...edit };
        upgradeLighting(custom);
        expect(custom).toEqual({ ...old, ...edit });
      }
    }
  });

  it('lifts the previous cloud colours once and keeps hand-picked swatches and sky colours', () => {
    const gold = SKIES['Golden hour'];
    const previous = {
      ...gold, cloudPalette: 'Golden hour', cloudColDeep: '#696fa6', cloudColShade: '#a7b4da',
      cloudBounceColour: '#ffb886', fov: 74,
    };
    const saved = { ...previous };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...gold, cloudPalette: 'Golden hour', fov: 74 });
    const edits = { cloudColDeep: '#563454', cloudBounceColour: '#fff542', skyMid: '#efa857', cloudBounceAmount: 0 };
    const custom = { ...previous, ...edits };
    upgradeLighting(custom);
    expect(custom).toEqual({ ...saved, ...edits });
    const chosen = { ...previous, cloudRev: 1 };
    upgradeLighting(chosen);
    expect(chosen).toEqual({ ...previous, cloudRev: 1 });
  });

  it('restores a complete drawing for every preset', () => {
    for (const preset of Object.values(SKIES)) {
      expect(Object.keys(preset).sort()).toEqual(Object.keys(CLEAR).sort());
      expect(preset).toMatchObject({ edges: true, edgeDebug: false, cloudLine: true, cloudBrush: true });
      expect(preset.edgeWobble).toBe(0);
      expect(preset.edgeWidth).toBe(3);
      expect(preset.cloudBounce).toBe(true);
      expect(preset.cloudBounceTexture).toBe(0);
      expect(preset.cloudBounceAmount).toBeGreaterThanOrEqual(0.8);
      expect(preset.edgeReach).toBeGreaterThan(0);
    }
    const mist = SKIES['Morning mist'], storm = SKIES['Storm light'];
    for (const k of ['edgeSketch', 'cloudOutlineWidth', 'brushwork'] as const) {
      expect(mist[k]).toBeLessThan(storm[k]);
    }
  });

  it('updates the previous line width once and preserves custom widths', () => {
    const mist = { ...SKIES['Morning mist'], cloudPalette: 'Morning mist', edgeWidth: 1.8 };
    const saved = { ...mist };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...mist, edgeWidth: 3 });
    for (const edit of [{ edgeWidth: 4.2 }, { edgeRev: 1 }]) {
      const custom = { ...mist, ...edit };
      upgradeLighting(custom);
      expect(custom).toEqual({ ...mist, ...edit });
    }
  });

  it('adds each look’s brushwork to older saves and keeps custom brushwork independent of bounce texture', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...preset, cloudPalette };
      delete saved.brushwork;
      upgradeLighting(saved);
      expect(saved).toEqual({ ...preset, cloudPalette });
      for (const brushwork of [0, 0.34, 1]) {
        const custom = { ...saved, brushwork, cloudBounceTexture: 0.1 };
        upgradeLighting(custom);
        expect(custom).toEqual({ ...saved, brushwork, cloudBounceTexture: 0.1 });
      }
    }
  });

  it('starts the wash at building width and preserves custom sizes and zero strength', () => {
    const previous: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day' };
    delete previous.washWidth;
    delete previous.washStrength;
    upgradeLighting(previous);
    expect(previous).toMatchObject({ washWidth: 1, washStrength: 0.8 });
    const custom = { ...previous, washWidth: 1.25, washStrength: 0 };
    upgradeLighting(custom);
    expect(custom).toEqual({ ...previous, washWidth: 1.25, washStrength: 0 });
  });

  it('extends the local shadow fade in older looks and keeps a chosen distance with sky blend off', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...preset, cloudPalette };
      delete saved.localShadowFade;
      upgradeLighting(saved);
      expect(saved).toEqual({ ...preset, cloudPalette, localShadowFade: 1500 });
      const custom = { ...saved, matchShadowsToSky: false, localShadowFade: 780 };
      upgradeLighting(custom);
      expect(custom).toMatchObject({ matchShadowsToSky: false, localShadowFade: 780 });
    }
  });

  it('replaces the fixed sky shadow amount with distance and keeps the independent light blend', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...preset, cloudPalette };
      delete saved.matchShadowsToSky;
      delete saved.lightSkyBlend;
      delete saved.shadowByHeight;
      upgradeLighting(saved);
      expect(saved).toEqual({ ...preset, cloudPalette });
      expect(saved).toMatchObject({ localShadowFade: 1500, lightSkyBlend: 0, shadowByHeight: true });
      const previous: Record<string, unknown> = { ...saved, matchShadowsToSky: false, shadowSkyBlend: 0.72 };
      delete previous.lightSkyBlend;
      upgradeLighting(previous);
      expect(previous).toMatchObject({ matchShadowsToSky: false, lightSkyBlend: 0 });
      expect(previous).not.toHaveProperty('shadowSkyBlend');
      for (const edit of [
        { matchShadowsToSky: false, localShadowFade: 720, lightSkyBlend: 0.15 },
        { localShadowFade: 20000, lightSkyBlend: 1, shadowByHeight: false },
      ]) {
        const custom = { ...saved, ...edit };
        upgradeLighting(custom);
        expect(custom).toEqual({ ...saved, ...edit });
      }
    }
  });

  it('keeps original lighting on old saves and round-trips custom sunlight and bounce independently', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...preset, cloudPalette };
      for (const k of ['sunlightColour', 'sunlightMix', 'ambientBounceColour', 'ambientBounceMix']) delete saved[k];
      upgradeLighting(saved);
      expect(saved).toEqual({ ...preset, cloudPalette, sunlightMix: 0, ambientBounceMix: 0 });
      const custom = { sunlightColour: '#ffbd77', sunlightMix: 0.72, ambientBounceColour: '#cbc1ff', ambientBounceMix: 0.35 };
      Object.assign(saved, custom);
      upgradeLighting(saved);
      expect(saved).toMatchObject(custom);
    }
  });

  it('replaces the old shadow palette and keeps independent opacity and darkening settings', () => {
    for (const [cloudPalette, preset] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = {
        ...preset, cloudPalette, shadowColour: 2, shadowTint: '#ff0033', shadowTintAmount: 0.8,
        localShadowFade: 20000, shadowSkyBlend: 0.62, lightSkyBlend: 0.13,
      };
      delete saved.localShadowOpacity;
      delete saved.skyShadowDarkenFactor;
      upgradeLighting(saved);
      expect(saved).toEqual({
        ...preset, cloudPalette, localShadowFade: 20000, lightSkyBlend: 0.13,
        localShadowOpacity: 1, skyShadowDarkenFactor: 0,
      });
      const edits = { localShadowOpacity: 0, skyShadowDarkenFactor: 0.65, matchShadowsToSky: false };
      Object.assign(saved, edits);
      upgradeLighting(saved);
      expect(saved).toMatchObject(edits);
    }
  });

  it('starts existing saves with smooth bounce light and keeps a chosen texture on reload', () => {
    const previous: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudBounceAmount: 0.7 };
    delete previous.cloudBounceTexture;
    upgradeLighting(previous);
    expect(previous).toMatchObject({ cloudBounceAmount: 0.7, cloudBounceTexture: 0 });
    const custom = { ...previous, cloudBounceTexture: 0.31 };
    upgradeLighting(custom);
    expect(custom).toEqual({ ...previous, cloudBounceTexture: 0.31 });
  });

  it('updates the last pencil and bounce settings together and keeps hand-edited looks', () => {
    const preset = SKIES['Storm light'];
    const previous = { ...preset, cloudPalette: 'Storm light', edgeWidth: 2.8, edgeWobble: 0.36, cloudBounceAmount: 0.35, fov: 70 };
    const saved = { ...previous };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...preset, cloudPalette: 'Storm light', fov: 70 });
    expect(saved.edgeWidth).toBeGreaterThan(previous.edgeWidth);
    expect(saved.cloudBounceAmount).toBeGreaterThan(previous.cloudBounceAmount);
    for (const edit of [{ edgeWobble: 0.01 }, { cloudBounceAmount: 0 }, { cloudColDeep: '#455678' }]) {
      const custom = { ...previous, ...edit };
      upgradeLighting(custom);
      expect(custom).toEqual({ ...previous, ...edit });
    }
  });

  it('adopts the new drawing on an unchanged colour preset and leaves a custom drawing alone', () => {
    const gold = SKIES['Golden hour'];
    const previous = {
      ...gold, cloudPalette: 'Golden hour', fov: 71, edgeWidth: 2, edgeWobble: 0.3, edgeSketch: 1, edgeReach: 300,
      buildingSat: 0.55, ao: 1, aoRadius: 2, hazeShadows: 1, cloudOutlineWidth: 2, cloudOutlineGrain: 0.5,
      cloudStrokes: 5, cloudStrokeSoft: 0.6, cloudEdgeSoft: 0.6, cloudBrushAmount: 0.45, cloudBrushSoft: 1.55,
      cloudBounceAmount: 0.5,
    };
    const saved = { ...previous };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...gold, cloudPalette: 'Golden hour', fov: 71 });
    const custom = { ...previous, edgeWidth: 4.2 };
    upgradeLighting(custom);
    expect(custom).toEqual({ ...previous, edgeWidth: 4.2 });
  });

  it('carries custom pencil and cloud settings through the earlier lighting migration', () => {
    const edits = { edgeWidth: 4.2, edgeSketch: 0, cloudLine: false, shadows: false };
    const saved = { ...oldStorm, ...edits };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...SKIES['Storm light'], cloudPalette: 'Storm light', ...edits });
  });

  it('updates an unchanged old preset and preserves unrelated options', () => {
    const storm = SKIES['Storm light'];
    const saved: Record<string, unknown> = { ...oldStorm, gradeContrast: 1.15, gradeSat: 0.8, gradeBright: 1, shadows: false, fov: 71 };
    delete saved.shadowStrength;
    delete saved.lightSoftness;
    upgradeLighting(saved);
    expect(saved).toEqual({ ...storm, cloudPalette: 'Storm light', shadows: false, fov: 71 });
  });

  it('ignores retired shadow swatches when upgrading old looks and preserves cloud edits', () => {
    for (const edit of [{}, { shadowTint: '#77ccee' }, { shadowTintAmount: 0 }]) {
      const saved = { ...oldStorm, ...edit };
      upgradeLighting(saved);
      expect(saved).toEqual({ ...SKIES['Storm light'], cloudPalette: 'Storm light' });
    }
    const custom = { ...oldStorm, cloudColMid: '#ccccff' };
    upgradeLighting(custom);
    expect(custom.cloudColMid).toBe('#ccccff');
    expect(custom).not.toHaveProperty('cloudPalette');
    expect(custom).not.toHaveProperty('shadowTint');
  });

  it('tracks the sun from each preset’s own pigments without a separate shadow palette', () => {
    for (const [name, preset] of Object.entries(SKIES)) {
      const original = lookColours(preset.sunHeight, name);
      for (const key of CLOUD_KEYS) expect(original[key]).toBe(preset[key]);
      const dusk = lookColours(-8, name);
      expect(CLOUD_KEYS.some(key => dusk[key] !== original[key])).toBe(true);
      for (const key of ['shadowColour', 'shadowTint', 'shadowTintAmount']) expect(preset).not.toHaveProperty(key);
    }
  });

  it('keeps a custom grade when supplying the missing lighting for that hour', () => {
    const mist = SKIES['Morning mist'];
    const custom = { sunHeight: mist.sunHeight, gradeSat: 0.73, buildingTint: '#d2e7fa' };
    const saved = { ...custom };
    upgradeLighting(saved);
    expect(saved).toEqual({ ...custom, shadowStrength: mist.shadowStrength, lightSoftness: mist.lightSoftness });
  });

  it('keeps deliberate zeroes when reopening the scene', () => {
    const saved = { ...CLEAR, shadowStrength: 0, lightSoftness: 0 };
    upgradeLighting(saved);
    expect(saved).toMatchObject({ shadowStrength: 0, lightSoftness: 0 });
  });
});
