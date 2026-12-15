import { describe, expect, it } from 'vitest';
import type { Color, Uniform } from 'three';
import { cloudColoursAt, skyColoursAt } from '../src/lookColours';
import { applyLook, CLEAR, currentLook, PALETTE_REV, SKIES, setSunHeight, skyLook, upgradeLighting } from '../src/looks';
import { hourlySky, PaintedSky, SKY_COLOURS, SKY_GRADIENT } from '../src/paintsky';

describe('sky palettes', () => {
  it('pairs the Clear day clouds with a blue gradient and a warm sun', () => {
    expect(CLEAR).toMatchObject({
      cloudColLit: '#fffcef', cloudColMid: '#e8f1fa', cloudColShade: '#bdd8f1', cloudColDeep: '#89a9d1',
    });
    const sky = skyLook(CLEAR.sunHeight);
    expect(sky.skySun).toBe('#fff4bf');
    for (const key of SKY_GRADIENT) {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(sky[key].slice(i, i + 2), 16));
      expect(b).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(r);
    }
  });

  it('gives every look its own sky and horizon at its chosen hour', () => {
    const looks = Object.values(SKIES);
    for (const key of SKY_COLOURS) {
      expect(new Set(looks.map(look => look[key])).size).toBe(looks.length);
    }
    for (const [name, look] of Object.entries(SKIES)) {
      const sky = skyLook(look.sunHeight, name);
      for (const key of SKY_COLOURS) {
        expect(sky[key]).toMatch(/^#[0-9a-f]{6}$/);
        expect(sky[key]).toBe(look[key]);
      }
    }
  });

  it('adds missing colours to saved presets and respects custom colours and the saved sun height', () => {
    for (const [cloudPalette, look] of Object.entries(SKIES)) {
      const saved: Record<string, unknown> = { ...look, cloudPalette, cloudRev: PALETTE_REV, fov: 74 };
      delete saved.skySingle;
      for (const key of SKY_COLOURS) delete saved[key];
      const custom = { ...saved, sunHeight: 5, skySingle: true, skyHorizon: '#543210', skyMid: '#000000' };
      upgradeLighting(saved);
      expect(saved).toEqual({ ...look, cloudPalette, cloudRev: PALETTE_REV, fov: 74 });
      const expected = { ...skyLook(5, cloudPalette), ...custom };
      upgradeLighting(custom);
      upgradeLighting(custom);
      expect(custom).toEqual(expected);
    }
  });

  it('moves only unedited sky and cloud colours with the sun', () => {
    const cloudPalette = 'Golden hour', preset = SKIES[cloudPalette];
    const look = { ...preset, cloudPalette, skyAnti: '#778855', cloudColLit: '#ffeecc' };
    const original = { ...look };
    setSunHeight(look, -8);
    expect(look.skyMid).toBe(hourlySky(Math.sin(-8 * Math.PI / 180)).skyMid);
    expect(look.skyHorizon).not.toBe(preset.skyHorizon);
    expect(look.skySun).not.toBe(preset.skySun);
    expect(look.cloudColDeep).not.toBe(preset.cloudColDeep);
    expect(look).toMatchObject({ skyAnti: original.skyAnti, cloudColLit: original.cloudColLit });
    setSunHeight(look, preset.sunHeight);
    expect(look).toEqual(original);
  });

  it('refreshes the old sunset palettes at the saved hour and preserves hand-picked colours', () => {
    const oldColours = {
      'Golden hour': { skyAnti: '#d3aba2', cloudColShade: '#948da5' },
      'Last embers': { skyAnti: '#80567d', cloudColShade: '#665273' },
      'Apricot sky': { skyAnti: '#eb9eac', cloudColShade: '#b08ba7' },
    };
    for (const [cloudPalette, swatches] of Object.entries(oldColours)) {
      const preset = SKIES[cloudPalette], old = { ...preset, ...swatches };
      const saved = { ...old, cloudPalette, cloudRev: 5 };
      upgradeLighting(saved);
      expect(currentLook(saved)).toBe(cloudPalette);

      const sunHeight = preset.sunHeight + 4;
      const edits = { skyMid: '#123456', cloudColLit: '#fedcba', directionalHaze: 0 };
      const custom = { ...old, cloudPalette, cloudRev: 4, sunHeight,
        ...skyColoursAt(sunHeight, old), ...cloudColoursAt(sunHeight, old), ...edits };
      upgradeLighting(custom);
      setSunHeight(custom, preset.sunHeight);
      expect(custom).toMatchObject({ ...preset, ...edits });

      // Choosing a former default by hand in the new editor must still work.
      const manual = { ...old, cloudPalette, cloudRev: PALETTE_REV };
      upgradeLighting(manual);
      expect(manual).toMatchObject(swatches);
    }
  });

  it('updates revision 7 Golden hour colours at the saved height and leaves manual colours and lighting intact', () => {
    const cloudPalette = 'Golden hour', preset = SKIES[cloudPalette];
    const old = { ...preset, skyMid: '#3777b9', skyAnti: '#94c4ee', cloudColDeep: '#263c62', cloudColShade: '#6886ac', cloudColMid: '#e9bd9a' };
    const sunHeight = preset.sunHeight + 4;
    const edits = { skyAnti: '#93a5b8', cloudColShade: '#8299a3', buildingBounce: 0.31 };
    const custom = { ...old, cloudPalette, cloudRev: 7, sunHeight,
      ...skyColoursAt(sunHeight, old), ...cloudColoursAt(sunHeight, old), ...edits };
    upgradeLighting(custom);
    setSunHeight(custom, preset.sunHeight);
    expect(custom).toMatchObject({ ...preset, ...edits });
  });

  it('restores a missing sun at the saved height and keeps a custom disc independent of the glow', () => {
    const cloudPalette = 'Last embers';
    const saved: Record<string, unknown> = {
      ...SKIES[cloudPalette], cloudRev: PALETTE_REV, cloudPalette, sunHeight: 15, skyGlow: '#f6eabc',
    };
    delete saved.skySun;
    upgradeLighting(saved);
    expect(saved.skySun).toBe(skyLook(15, cloudPalette).skySun);
    const look = { ...CLEAR, ...saved, cloudPalette, skySun: '#ef90a2' };
    upgradeLighting(look);
    setSunHeight(look, 42);
    expect(look).toMatchObject({ skySun: '#ef90a2', skyGlow: '#f6eabc', sunlightColour: SKIES[cloudPalette].sunlightColour });
  });

  it('gives old saves a visible sun and keeps manual size and glow until a preset is selected', () => {
    const saved: Record<string, unknown> = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV };
    delete saved.sunSize;
    delete saved.sunGlow;
    upgradeLighting(saved);
    expect(saved).toMatchObject({ sunSize: 1, sunGlow: 1 });
    const look = { ...CLEAR, cloudPalette: 'Clear day', cloudRev: PALETTE_REV, customHaze: null, sunSize: 2.5, sunGlow: 0 };
    upgradeLighting(look);
    expect(currentLook(look)).toBe('');
    setSunHeight(look, 8);
    expect(look).toMatchObject({ sunSize: 2.5, sunGlow: 0 });
    applyLook(look, 'Golden hour');
    expect(look).toMatchObject({ sunSize: 1.25, sunGlow: 1.5 });
    expect(currentLook(look)).toBe('Golden hour');
  });

  it('scales the disc and sunset fade together and lets the glow turn off independently', () => {
    const sky = new PaintedSky();
    const sample = (sunSize: number, sunGlow: number, height = 30) => {
      sky.setColours({ ...CLEAR, sunSize, sunGlow });
      sky.update(true, Math.sin(height * Math.PI / 180), (target, out) => out.copy(target));
      const { x: radius, y: glow } = sky.uniforms.get('paintSunShape')!.value;
      const { z: halo, w: opacity } = sky.uniforms.get('paintAmount')!.value;
      return { diameter: 4 * Math.asin(radius / 2) * 180 / Math.PI, glow, halo, opacity };
    };
    expect(sample(1, 1).diameter).toBeCloseTo(1.7);
    expect(sample(3, 0)).toMatchObject({ glow: 0, halo: 0, opacity: 1 });
    expect(sample(3, 2).diameter).toBeCloseTo(5.1);
    expect(sample(3, 2).halo).toBeCloseTo(2 * sample(1, 1).halo);
    expect(sample(0, 1)).toMatchObject({ diameter: 0, halo: 0, opacity: 0 });
    expect(sample(1, 1, -1).opacity).toBe(0);
    expect(sample(3, 1, -1).opacity).toBeGreaterThan(0);
  });

  it('shares the horizon height and the sunward half angle with both haze layers', () => {
    const sky = new PaintedSky(), air = new Map<string, Uniform>(), clouds = new Map<string, Uniform>();
    sky.share(air);
    sky.share(clouds);
    const band = air.get('paintBand')!;
    expect(band).toBe(clouds.get('paintBand'));
    for (const { sunSpread, horizonScale } of Object.values(SKIES)) {
      sky.setColours({ ...CLEAR, sunSpread, horizonScale });
      expect(band.value.x * horizonScale).toBeCloseTo(1);
      const x = Math.cos(sunSpread * Math.PI / 180);
      expect(x / (band.value.y * (1 - x) + x)).toBeCloseTo(0.5);
    }
    sky.setColours({ ...CLEAR, horizonScale: 0, sunSpread: 0 });
    expect(band.value.x).toBeCloseTo(2.5);
    expect(Number.isFinite(band.value.y)).toBe(true);
    sky.setColours({ ...CLEAR, horizonScale: undefined, sunSpread: undefined });
    expect(band.value.x).toBe(1);
    expect(band.value.y).toBeCloseTo(1);
  });

  it('shares the chosen colours with the atmosphere and cloud haze across mode switches', () => {
    const sky = new PaintedSky(), aerial = new Map<string, Uniform>(), clouds = new Map<string, Uniform>();
    sky.share(aerial);
    sky.share(clouds);
    const copy = (target: Color, out: Color) => out.copy(target);
    const colours = () => ['paintZenith', 'paintMid', 'paintHorizon', 'paintGlow', 'paintAnti'].map(key => {
      expect(aerial.get(key)).toBe(clouds.get(key));
      return '#' + aerial.get(key)!.value.getHexString();
    });
    const look = { ...CLEAR, skyMid: '#cb3471', skySun: '#f89551' };
    const sun = aerial.get('paintSun')!;
    expect(sun).toBe(clouds.get('paintSun'));
    sky.setColours(look, true);
    sky.update(true, 0.5, copy);
    expect(aerial.get('paintSunShape')).toBe(clouds.get('paintSunShape'));
    expect('#' + sun.value.getHexString()).toBe(look.skySun);
    sky.update(true, -0.14, copy);
    expect(colours()).toEqual([look.skyMid, look.skyMid, look.skyMid, look.skyGlow, look.skyMid]);
    expect(clouds.get('paintDay')!.value).toBe(1);
    expect(clouds.get('paintSingle')!.value).toBe(true);
    sky.setColours(look, false);
    sky.update(true, 0.5, copy);
    expect('#' + sun.value.getHexString()).toBe(look.skySun);
    expect(aerial.get('paintSingle')!.value).toBe(false);
    expect(colours()).toEqual([look.skyZenith, look.skyMid, look.skyHorizon, look.skyGlow, look.skyAnti]);
  });
});
