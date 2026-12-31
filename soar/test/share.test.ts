import { describe, expect, it } from 'vitest';
import { newBounceGradient, newCloudGradient } from '../src/cloudGradient';
import { hazeFromDensity } from '../src/haze';
import { currentQuality, QUALITY_KEYS, QUALITY_PRESETS } from '../src/quality';
import { presetViews, SKIES } from '../src/looks';
import { openSettingsCode, openSettingsFile, PERSONAL, settingsCode, settingsFile, type InRange, type Options } from '../src/share';
import { initialSkyStops } from '../src/skyGradient';
import { ENVIRONMENT_FIELDS, ENVIRONMENT_LIGHT, SURFACE_SHADOW_FIELDS, SURFACE_SHADOWS } from '../src/environmentLight';

const range: InRange = (k, n) => k === 'edgeOpacity' || k === 'cloudRoundness' || k === 'cloudColourOpacity'
  ? n >= 0 && n <= 1 : k !== 'draw' || (n >= 1500 && n <= 16000);
function settings(cloudPalette = 'Apricot sky'): Options {
  const look = SKIES[cloudPalette];
  return {
    ...structuredClone(look), cloudPalette, ...PERSONAL, ...presetViews(cloudPalette),
    skyToward: null, skyFlat: null, cloudGradient: null, cloudBounceGradient: null,
    awayGradients: { cloudGradient: null, cloudBounceGradient: null },
  };
}

describe('sharing Soar settings', () => {
  it('round-trips surface shadow controls and supplies them for older files', async () => {
    const source = { ...settings(), shadowLift: 0, shadowSkyNear: 0.15, shadowSkyFar: 1, shadowFadeStart: 120, shadowFadeEnd: 780 };
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
    const file = JSON.parse(settingsFile(source, true));
    for (const key of SURFACE_SHADOW_FIELDS) delete file.soar.look[key];
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual({ ...source, ...SURFACE_SHADOWS });
    file.soar.look.shadowLift = 0.5;
    expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
    for (const edit of [{ shadowLift: -0.1 }, { shadowSkyFar: 1.1 }, { shadowSkyNear: 2 },
      { shadowFadeEnd: 20001 }, { shadowFadeStart: 770 }, { shadowFadeEnd: 40 }]) {
      expect(openSettingsFile(settingsFile({ ...source, ...edit }, true), range)).toBeNull();
    }
  });

  it('shares the forward lighting controls and opens older files with the natural sky', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    for (const field of ENVIRONMENT_FIELDS) delete file.soar.look[field];
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual({ ...source, ...ENVIRONMENT_LIGHT });
    Object.assign(source, { ambientSource: 'Gradient', ambientIntensity: 1.7, lightColour: '#fedcba',
      skyTint: '#aabbff', ambientSky: '#deebff', ambientEquator: '#66aaff', ambientGround: '#ffccaa' });
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
  });

  it('keeps colour strokes optional and remembers opacity independently of contours', async () => {
    const source = settings();
    for (const look of Object.values(SKIES)) {
      expect(look).toMatchObject({ cloudColourStrokes: false, cloudColourOpacity: 0.4 });
    }
    const file = JSON.parse(settingsFile(source, true));
    delete file.soar.look.cloudColourStrokes;
    delete file.soar.look.cloudColourOpacity;
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    for (const cloudColourOpacity of [0, 0.4, 1]) {
      const edited = { ...source, cloudColourStrokes: true, cloudWatercolour: false, cloudColourOpacity };
      expect(await openSettingsCode(await settingsCode(edited, true), range)).toEqual(edited);
      expect(openSettingsFile(settingsFile(edited, true), range)).toEqual(edited);
    }
    file.soar.look.cloudColourStrokes = true;
    expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
    file.soar.look.cloudColourOpacity = 1.01;
    expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
  });

  it.each(Object.keys(SKIES))('opens %s from a link or a complete file', async name => {
    const source = settings(name);
    const code = await settingsCode(source, true);
    expect(code.length).toBeLessThan(2000);
    expect(await openSettingsCode(code, range)).toEqual(source);
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
  });

  it('carries both sets of gradients, haze, mist and edits to the base preset', async () => {
    const source = settings();
    source.wallAO = 'Smooth';
    source.wallPigment = 'Burnt sienna';
    source.cloudHazeHeight = 250;
    source.awayHaze.cloudHazeHeight = 710;
    source.hazeProfile = null;
    source.awayHaze.hazeProfile = hazeFromDensity(12, 2800);
    source.skyToward = initialSkyStops(0.8);
    source.skyAway = initialSkyStops(1);
    source.skyToward[0].colour = '#eaa908';
    source.skyAway[1].colour = '#86cdef';
    source.skyFlat = '#acb3c4';
    source.cloudGradient = newCloudGradient();
    source.cloudGradient.enabled = true;
    source.cloudBounceGradient = newBounceGradient();
    source.awayGradients.cloudGradient = newCloudGradient(0.7);
    source.awayGradients.cloudBounceGradient = newBounceGradient();
    source.awayGradients.cloudBounceGradient.enabled = true;
    source.awayGradients.cloudBounceGradient.stops[1].away = '#dafadf';
    source.fov = 70;
    source.diveStrength = 0.25;
    source.flareStrength = 1.5;
    source.sound = false;
    source.ambientSound = 'Rain';
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
  });

  it('opens older dry looks and preserves independent weather edits in a link', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    delete file.soar.look.specularity;
    delete file.soar.look.upperAtmosphere;
    delete file.soar.look.upperAltitude;
    delete file.soar.look.groundHaze;
    delete file.soar.look.groundHazeStart;
    delete file.soar.look.groundHazeCeiling;
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    delete file.soar.look.rain;
    delete file.soar.look.wetness;
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    for (const weather of [{ rain: 0, wetness: 0.5 }, { rain: 0.17, wetness: 0 }, { specularity: 0 },
      { groundHaze: 0 }, { groundHazeStart: 1650 }, { groundHazeCeiling: 850 },
      { upperAltitude: 0 }, { upperAtmosphere: 1 }, { rain: 0.7, wetness: 1, specularity: 1.8, upperAtmosphere: 0.6, upperAltitude: 840 }]) {
      const custom = { ...source, ...weather };
      expect(await openSettingsCode(await settingsCode(custom, true), range)).toEqual(custom);
      expect(openSettingsFile(settingsFile(custom, true), range)).toEqual(custom);
    }
  });

  it('opens files saved before facade contrast and shares an explicit zero', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, false));
    delete file.soar.look.facadeContrast;
    expect(openSettingsFile(JSON.stringify(file), range)?.facadeContrast).toBe(source.facadeContrast);
    source.facadeContrast = 0;
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
  });

  it('leaves plant shadows off in older saves and shares an explicit opt-in', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    delete file.soar.look.plantShadows;
    expect(openSettingsFile(JSON.stringify(file), range)?.plantShadows).toBe(false);
    source.plantShadows = true;
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
  });

  it('defaults earlier files to half roundness and shares the entire range', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    delete file.soar.look.cloudRoundness;
    expect(openSettingsFile(JSON.stringify(file), range)?.cloudRoundness).toBe(0.5);
    for (const cloudRoundness of [0, 0.27, 0.5, 0.78, 1]) {
      const edited = { ...source, cloudRoundness };
      expect(await openSettingsCode(await settingsCode(edited, true), range)).toEqual(edited);
      expect(openSettingsFile(settingsFile(edited, true), range)).toEqual(edited);
    }
  });

  it('ignores the retired texture setting while keeping the rest of the look', () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    file.soar.cityTexture = 'Gouache';
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
  });

  it('defaults older files to pencil strength and round-trips line opacity', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    delete file.soar.look.edgeOpacity;
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual({ ...source, edgeOpacity: 0.5 });
    for (const edgeOpacity of [0, 0.25, 0.5, 0.75, 1]) {
      const edited = { ...source, edgeOpacity };
      expect(await openSettingsCode(await settingsCode(edited, true), range)).toEqual(edited);
      expect(openSettingsFile(settingsFile(edited, true), range)).toEqual(edited);
    }
  });

  it('shares optional building controls with personal settings and accepts earlier links', async () => {
    const source = settings();
    const lod = { buildingReduction: '80%', simplifyAt: 150, lowPolyAt: 450 };
    Object.assign(source, lod);
    expect(await openSettingsCode(await settingsCode(source, true), range)).toMatchObject(lod);
    const file = JSON.parse(settingsFile(source, true));
    for (const key of Object.keys(lod)) delete file.soar.personal[key];
    const previous = openSettingsFile(JSON.stringify(file), range);
    expect(previous).not.toBeNull();
    const lookOnly = openSettingsFile(settingsFile(source, false), range);
    for (const key of Object.keys(lod)) {
      expect(previous).not.toHaveProperty(key);
      expect(lookOnly).not.toHaveProperty(key);
    }
    for (const bad of [{ buildingReduction: '99%' }, { simplifyAt: -1 }, { simplifyAt: 0.5 }, { lowPolyAt: 17000 }]) {
      file.soar.personal = { ...file.soar.personal, ...lod, ...bad };
      expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
    }
  });

  it('round trips individual quality choices only with personal settings', async () => {
    const source = settings();
    expect(currentQuality(source)).toBe('Medium');
    expect(source.quality).toMatchObject({ fullShading: true, perPixelAir: false });
    expect(source.adaptiveSharpness).toBe(true);
    const styleOnly = settingsFile(source, false);
    source.adaptiveSharpness = false;
    source.nearCloudRange = 973;
    source.quality = { ...QUALITY_PRESETS.Medium, perPixelAir: true, fishLight: true, hazeLight: 4, distantClouds: 8,
      longBuildings: 62, fullEdges: 70, wallFiltering: 5, longProps: 980, propDetail: 111,
      longPlants: 66, denseFish: 81, longWisps: 73, npcDetail: 11 };
    Object.assign(source, { draw: 4300, sharp: 0.75, cloudSharp: true, wispDraw: 1200, shadowReach: 400, detail: 0.8 });
    expect(settingsFile(source, false)).toEqual(styleOnly);
    const code = await settingsCode(source, true);
    expect(await openSettingsCode(code, range)).toEqual(source);
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
    expect(openSettingsFile(settingsFile(source, false), range)).not.toHaveProperty('quality');
    const file = JSON.parse(settingsFile(source, true));
    for (const bad of [{ hazeLight: 1 }, { hazeLight: true }, { npcDetail: 16.5 }, { effectAA: 3 },
      { propDetail: '90' }, { longPlants: 97 }, { fullEdges: 0 }]) {
      file.soar.personal.quality = { ...source.quality, ...bad };
      expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
    }
    file.soar.personal.quality = { ...source.quality };
    for (const distance of [0, 200, 400, 800, 1000, 1600, 2000]) {
      file.soar.personal.nearCloudRange = distance;
      expect(openSettingsFile(JSON.stringify(file), range)?.nearCloudRange).toBe(distance);
    }
    for (const distance of [-1, 1.5, '1000', 2001]) {
      file.soar.personal.nearCloudRange = distance;
      expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
    }
    delete file.soar.personal.nearCloudRange;
    expect(openSettingsFile(JSON.stringify(file), range)?.quality).toEqual(source.quality);
    file.soar.personal.quality.smaa = 'false';
    expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
    delete file.soar.personal.quality.smaa;
    expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
  });

  it('keeps earlier quality files on detailed lighting and saves the performance option', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    delete file.soar.personal.quality.fullShading;
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    source.quality = { ...source.quality, fullShading: false };
    expect(openSettingsFile(settingsFile(source, true), range)).toEqual(source);
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
  });

  it('preserves both historic WebGPU lighting modes and round-trips the split High preset', async () => {
    const source = settings();
    for (const fullShading of [false, true]) {
      const file = JSON.parse(settingsFile(source, true));
      file.soar.personal.quality.fullShading = fullShading;
      delete file.soar.personal.quality.perPixelAir;
      expect(openSettingsFile(JSON.stringify(file), range)?.quality).toMatchObject({ fullShading, perPixelAir: fullShading });
    }
    source.quality = { ...QUALITY_PRESETS.High };
    expect(source.quality).toMatchObject({ fullShading: true, perPixelAir: false, richPaint: true, smaa: true });
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
  });

  it('opens older flag settings at the matching slider endpoints', async () => {
    const source = settings();
    source.quality = { ...QUALITY_PRESETS.Low, hazeLight: 6, longProps: 1250, npcDetail: 16 };
    const file = JSON.parse(settingsFile(source, true));
    file.soar.personal.quality = Object.fromEntries(QUALITY_KEYS.map(k => [k, ['hazeLight', 'longProps', 'npcDetail'].includes(k)]));
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    expect(await openSettingsCode(await settingsCode(source, true), range)).toEqual(source);
  });

  it('migrates both old performance modes and accepts earlier personal settings', () => {
    const file = JSON.parse(settingsFile(settings(), true));
    delete file.soar.personal.quality;
    const previous = openSettingsFile(JSON.stringify(file), range);
    expect(previous).toHaveProperty('fov', 62);
    expect(previous).not.toHaveProperty('quality');
    for (const mode of [false, true]) {
      file.soar.personal.performanceMode = mode;
      expect(openSettingsFile(JSON.stringify(file), range)?.quality)
        .toEqual(mode ? QUALITY_PRESETS.Low : QUALITY_PRESETS.High);
    }
    file.soar.personal.performanceMode = 'false';
    expect(openSettingsFile(JSON.stringify(file), range)).toBeNull();
  });

  it('leaves pitch and ambient sound choices alone when opening older personal settings', () => {
    const file = JSON.parse(settingsFile(settings(), true));
    delete file.soar.personal.diveStrength;
    delete file.soar.personal.flareStrength;
    delete file.soar.personal.ambientSound;
    const restored = openSettingsFile(JSON.stringify(file), range);
    expect(restored).toHaveProperty('fov', 62);
    expect(restored).not.toHaveProperty('diveStrength');
    expect(restored).not.toHaveProperty('flareStrength');
    expect(restored).not.toHaveProperty('ambientSound');
  });

  it('keeps local history and unknown fields private and can leave out personal settings', async () => {
    const source = { ...settings(), fov: 88, customHaze: hazeFromDensity(15, 1900), debug: 'local' };
    source.awayHaze.customHaze = source.customHaze;
    const file = settingsFile(source, false);
    expect(file).not.toMatch(/"customHaze"|"debug"|"fov"|"personal"/);
    const look = await openSettingsCode(await settingsCode(source, false), range);
    expect(look).toEqual(openSettingsFile(file, range));
    expect(look).not.toHaveProperty('fov');
    expect(look).not.toHaveProperty('diveStrength');
    expect(look).not.toHaveProperty('flareStrength');
    expect(look).not.toHaveProperty('ambientSound');
    expect(look).not.toHaveProperty('debug');
    expect(look?.awayHaze.customHaze).toBeNull();
    expect(look?.hazeProfile).not.toBe(look?.awayHaze.hazeProfile);
    expect(look?.hazeProfile).not.toBe(SKIES['Apricot sky'].hazeProfile);
  });

  it('rejects invalid values and foreign files before applying any changes', async () => {
    const file = settingsFile(settings(), true);
    for (const apply of [
      (s: Options) => { s.draw = 90000; },
      (s: Options) => { s.edgeOpacity = 1.01; },
      (s: Options) => { s.cloudRoundness = -0.01; },
      (s: Options) => { s.wallPigment = 'constructor'; },
      (s: Options) => { s.skyAnti = 'grey'; },
      (s: Options) => { s.ambientSky = 'navy'; },
      (s: Options) => { s.ambientIntensity = 3.1; },
      (s: Options) => { Object.assign(s, { ambientSource: 'invalid' }); },
      (s: Options) => { s.skyAway = []; },
      (s: Options) => { s.awayHaze.cloudHazeFar = 0; },
      (s: Options) => { s.hazeProfile!.keys = []; },
      (s: Options) => { s.awayGradients.cloudGradient = { ...newCloudGradient(), blends: [] }; },
      (s: Options) => { s.volume = 5; },
      (s: Options) => { Object.assign(s, { ambientSound: 'invalid' }); },
      (s: Options) => { s.diveStrength = 0.24; },
      (s: Options) => { s.flareStrength = 1.51; },
    ]) {
      const source = settings();
      apply(source);
      expect(openSettingsFile(settingsFile(source, true), range)).toBeNull();
      expect(await openSettingsCode(await settingsCode(source, true), range)).toBeNull();
    }
    expect(openSettingsFile(file.replace('"v": 1', '"v": 2'), range)).toBeNull();
    expect(openSettingsFile(file.replace('"look": {', '"look": {"__proto__": {},'), range)).toBeNull();
    expect(openSettingsFile('{}', range)).toBeNull();
    expect(openSettingsFile('{', range)).toBeNull();
    expect(await openSettingsCode('ztruncated', range)).toBeNull();
  });
});
