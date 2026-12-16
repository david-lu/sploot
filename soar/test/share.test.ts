import { describe, expect, it } from 'vitest';
import { newBounceGradient, newCloudGradient } from '../src/cloudGradient';
import { hazeFromDensity } from '../src/haze';
import { presetViews, SKIES } from '../src/looks';
import { openSettingsCode, openSettingsFile, PERSONAL, settingsCode, settingsFile, type InRange, type Options } from '../src/share';
import { initialSkyStops } from '../src/skyGradient';

const range: InRange = (k, n) => k === 'edgeOpacity' ? n >= 0 && n <= 1 : k !== 'draw' || (n >= 1500 && n <= 16000);
function settings(cloudPalette = 'Apricot sky'): Options {
  const look = SKIES[cloudPalette];
  return {
    ...structuredClone(look), cloudPalette, ...PERSONAL, ...presetViews(cloudPalette),
    skyToward: null, skyFlat: null, cloudGradient: null, cloudBounceGradient: null,
    awayGradients: { cloudGradient: null, cloudBounceGradient: null },
  };
}

describe('sharing Soar settings', () => {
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
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    delete file.soar.look.rain;
    delete file.soar.look.wetness;
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    for (const weather of [{ rain: 0, wetness: 0.5 }, { rain: 0.17, wetness: 0 }, { specularity: 0 },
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

  it('defaults older files to pencil strength and round-trips line opacity', async () => {
    const source = settings();
    const file = JSON.parse(settingsFile(source, true));
    delete file.soar.look.edgeOpacity;
    expect(openSettingsFile(JSON.stringify(file), range)).toEqual(source);
    for (const edgeOpacity of [0, 0.25, 0.75, 1]) {
      const edited = { ...source, edgeOpacity };
      expect(await openSettingsCode(await settingsCode(edited, true), range)).toEqual(edited);
      expect(openSettingsFile(settingsFile(edited, true), range)).toEqual(edited);
    }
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
      (s: Options) => { s.wallPigment = 'constructor'; },
      (s: Options) => { s.skyAnti = 'grey'; },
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
