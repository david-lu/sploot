import { describe, expect, it } from 'vitest';
import { apricotV16 } from './apricot';
import { Color } from 'three';
import { addCloudStop, newCloudGradient, readAwayGradients } from '../src/cloudGradient';
import { CloudBandPalette } from '../src/cloudGradientShader';
import { DistanceHaze, MAX_HAZE_POINTS, presetHaze } from '../src/haze';
import { applyLook, copyViewHaze, currentLook, presetViews, setSunHeight, SKIES, upgradeLighting, validViewHaze } from '../src/looks';
import { PaintedSky } from '../src/paintsky';
import { initialSkyStops, moveSkyStop, SKY_STOP_LIMIT, validSkyStops, type SkyStop } from '../src/skyGradient';

const preset = SKIES['Apricot sky'];
const settings = () => ({ ...structuredClone(preset), cloudPalette: 'Apricot sky', customHaze: null,
  ...presetViews('Apricot sky'), skyToward: null as SkyStop[] | null });

describe('direction controls', () => {
  it('previews the two sides of each unedited look without overriding its sky', () => {
    const sky = new PaintedSky();
    for (const look of Object.values(SKIES)) {
      const { skyToward, skyAway } = sky.setColours(look);
      expect(skyToward.sample(0)).not.toBe(skyAway.sample(0));
      expect(skyToward.sample(90)).toBe(skyAway.sample(90));
      expect(sky.uniforms.get('paintRamps')!.value.toArray()).toEqual([0, 0, 1]);
      expect(skyToward.stops).not.toBe(skyAway.stops);
    }
  });

  it('keeps the two sky searches independent as stops are added and removed', () => {
    const sky = new PaintedSky();
    const stops = (n: number): SkyStop[] => Array.from({ length: n }, (_, i) => {
      const angle = Math.round(i * 90 / (n - 1));
      return { angle, source: angle, colour: i === 0 ? '#84aacc' : null };
    });
    const cuts: Float32Array = sky.uniforms.get('paintCuts')!.value;
    const width = cuts.length / 2;
    for (let n = 2; n <= SKY_STOP_LIMIT; n++) {
      const skyToward = stops(n), skyAway = stops(SKY_STOP_LIMIT + 2 - n);
      sky.setColours({ ...preset, skyToward, skyAway });
      expect(sky.uniforms.get('paintRamps')!.value.toArray()).toEqual([n, skyAway.length, 1]);
      for (const [side, ramp] of [skyToward, skyAway].entries()) {
        const boundaries = cuts.slice(side * width, (side + 1) * width);
        expect(Array.from(boundaries).filter(a => a <= 90)).toEqual(ramp.slice(1, -1).map(s => s.angle));
      }
    }
    sky.setColours(preset);
    expect(cuts.every(a => a > 90)).toBe(true);
  });

  it('skips fully linked sky stops until an anchor is moved or recoloured', () => {
    const sky = new PaintedSky(), skyToward = initialSkyStops(1);
    const count = () => sky.uniforms.get('paintRamps')!.value.x;
    sky.setColours({ ...preset, skyToward });
    expect(count()).toBe(0);
    moveSkyStop(skyToward, 1, skyToward[1].angle + 1);
    sky.setColours({ ...preset, skyToward });
    expect(count()).toBe(skyToward.length);
    skyToward[1].angle = skyToward[1].source;
    skyToward[0].colour = '#84aacc';
    sky.setColours({ ...preset, skyToward });
    expect(count()).toBe(skyToward.length);
  });

  it.each(Object.keys(SKIES))('loads independent sky, haze and mist for %s without sharing mutable stops', name => {
    const a = settings(), b = settings();
    for (const look of [a, b]) applyLook(look, name);
    expect(currentLook(JSON.parse(JSON.stringify(a)))).toBe(name);
    expect(validSkyStops(a.skyAway)).toBe(true);
    expect(validViewHaze(a.awayHaze)).toBe(true);
    expect(a.awayHaze.hazeProfile).not.toEqual(a.hazeProfile);
    expect(a.awayHaze.cloudHazeTint).not.toBe(a.cloudHazeTint);
    const bank = { cloudHazeHeight: 335, cloudHazeFalloff: 0.83, cloudHazeNear: 60, cloudHazeFar: 500,
      cloudHazeNearStrength: 0.24, cloudHazeFarStrength: 0.73 };
    expect(a).toMatchObject({ ...bank, windowFadeDistance: 440, edgeOpacity: 0.36 });
    expect(a.awayHaze).toMatchObject(bank);
    a.awayHaze.cloudHazeNearStrength = 0;
    expect(a.cloudHazeNearStrength).toBe(0.24);
    expect(b.awayHaze.cloudHazeNearStrength).toBe(0.24);
    a.awayHaze.cloudHazeNearStrength = 0.24;
    const keys = a.awayHaze.hazeProfile!.keys;
    expect(keys.slice(1).every((k, i) => k.position > keys[i].position && k.opacity >= keys[i].opacity)).toBe(true);
    const sky = new PaintedSky();
    const base = sky.setColours(SKIES[name]);
    const chosen = sky.setColours(a);
    expect(chosen.skyAway.sample(0)).not.toEqual(base.skyAway.sample(0));
    expect(chosen.skyAway.sample(90)).toBe(chosen.skyToward.sample(90));
    for (let i = 0; i <= 90; i += 5) expect(chosen.skyToward.sample(i)).toBe(base.skyToward.sample(i));
    a.skyAway[0].preset!.colour = '#acba91';
    keys[2].opacity = 0.001;
    expect(currentLook(a)).toBe('');
    expect(currentLook(b)).toBe(name);
    applyLook(a, name);
    expect(a.awayHaze.customHaze?.keys[2].opacity).toBe(0.001);
    expect(currentLook(a)).toBe(name);
  });

  it('keeps the warm Apricot horizon separate from violet mist and cool upper sky', () => {
    const look = settings();
    const sky = new PaintedSky().setColours(look).skyAway;
    const rgb = (colour: string) => new Color(colour).convertLinearToSRGB().toArray();
    const [r, g, b] = rgb(sky.sample(0));
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    expect(sky.stops.map(s => s.angle)).toEqual([0, 10, 29, 90]);
    expect(sky.swatches.slice(0, 3)).toEqual(['#f0a698', '#e58b94', '#7d8db0']);
    for (const colour of [sky.sample(29), look.awayHaze.cloudHazeTint, look.cloudAwayShade]) {
      const [red, green, blue] = rgb(colour);
      expect(blue).toBeGreaterThan(Math.max(red, green) + 0.12);
    }
    expect(look.awayHaze).toMatchObject({
      directionalHaze: 0.26, hazeShadows: 0.5, hazeHeightDropOff: true,
      cloudHazeHeight: 335, cloudHazeNearStrength: 0.24, cloudHazeFarStrength: 0.73,
    });
  });

  it('lights the unedited Apricot sky while preserving custom clouds, sun and horizon', () => {
    const old = apricotV16();
    const saved = { ...old, fov: 82 };
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Apricot sky');
    expect(saved.fov).toBe(82);
    expect(saved.sunHeight).toBeGreaterThan(old.sunHeight);
    expect(saved.cloudDensity).toBeLessThan(old.cloudDensity);
    expect(saved.cloudSkylight).toBeGreaterThan(old.cloudSkylight);
    const skyAway = structuredClone(old.skyAway);
    skyAway[0].colour = '#c39982';
    for (const edit of [{ sunHeight: 11 }, { cloudAOAmount: 0 }, { skyAway },
      { awayHaze: { ...old.awayHaze, cloudHazeHeight: 700 } }]) {
      const custom = structuredClone({ ...old, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...old, ...edit, cloudRev: saved.cloudRev });
    }
  });

  const apricotV14 = {
    ...apricotV16(),
    cloudShadowStrength: 0.3, windowFadeDistance: 2130, edgeOpacity: 0.5, cloudHazeHeight: 320, cloudHazeFalloff: 0.54,
    cloudHazeNear: 95, cloudHazeFar: 810, cloudHazeNearStrength: 0.05, cloudHazeFarStrength: 0.49,
  };
  it('adds bank mist to an untouched saved sky without changing quality or overwriting hand edits', () => {
    const old = settings();
    const previous = { ...old, ...apricotV14, cloudRev: 14, sharp: 0.75, draw: 3200,
      awayHaze: { ...old.awayHaze, cloudHazeHeight: 1125, cloudHazeFalloff: 0.59, cloudHazeNear: 95,
        cloudHazeFar: 980, cloudHazeNearStrength: 0.8, cloudHazeFarStrength: 0.12, customHaze: preset.hazeProfile } };
    const saved = structuredClone(previous);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Apricot sky');
    expect(saved).toMatchObject({ sharp: 0.75, draw: 3200, awayHaze: { customHaze: preset.hazeProfile } });
    for (const edit of [{ edgeOpacity: 0 }, { cloudHazeOn: false }, { windowFadeDistance: 1600 },
      { awayHaze: { ...previous.awayHaze, cloudHazeHeight: 300 } }]) {
      const custom = structuredClone({ ...previous, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...previous, ...edit });
    }
  });

  it('updates the complete revision 12 Apricot sky and leaves custom views alone', () => {
    const previous = {
      ...settings(), ...apricotV14, cloudRev: 12, fov: 76,
      buildingAwayLit: '#ffeed3', buildingAwayShade: '#746faa', buildingAwaySunlight: 0.79,
      buildingAwayBounce: 0.54, buildingAwaySpecular: 0.82, buildingAwayWindowDepth: 0.68,
      cloudAwayMid: '#d99baf', cloudAwayLit: '#ffe69d',
      skyAway: [0, 5, 11, 22, 39, 62, 90].map((angle, i) => {
        const colour = ['#ffddb1', '#ffb99c', '#dfa8bc', '#7f97d0', '#507abd'][i];
        return { angle, source: angle, colour: null, ...(colour && { preset: { colour, sunHeight: 17 } }) };
      }),
      awayHaze: {
        ...copyViewHaze(preset), directionalHaze: 0.17, hazeProfile: presetHaze(
          [130, 0, '#bab0ec', 0], [620, 0.027, '#888dd0', 0.58], [1450, 0.105, '#9287c9', 0.8],
          [2680, 0.34, '#cb90ac', 0.67], [5450, 0.86, '#ffd5b8', 0.19]),
        cloudHazeHeight: 265, cloudHazeFalloff: 0.65, cloudHazeNear: 95, cloudHazeFar: 980,
        cloudHazeNearStrength: 0.04, cloudHazeFarStrength: 0.32, cloudHazeTint: '#8792e0', cloudHazeTintAmount: 0.86,
        customHaze: preset.hazeProfile,
      },
    };
    const saved = structuredClone(previous);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Apricot sky');
    expect(saved.fov).toBe(76);
    expect(saved.awayHaze.customHaze).toEqual(preset.hazeProfile);
    for (const edit of [{ skyAway: initialSkyStops(1) }, { skyToward: initialSkyStops(1) },
      { buildingAwayLit: '#ffc899' }, { cloudAwayMid: '#fca095' },
      { awayHaze: { ...previous.awayHaze, cloudHazeHeight: 300 } }]) {
      const custom = structuredClone({ ...previous, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...previous, ...edit });
    }
  });

  it('moves an untouched revision 11 look to the new sky and air together, preserving manual edits', () => {
    const previous = {
      ...structuredClone(preset), ...apricotV14, cloudPalette: 'Apricot sky', cloudRev: 11, fov: 76,
      buildingAwayLit: '#ffefc8', buildingAwayShade: '#747da0', buildingAwaySunlight: 0.7, buildingAwayBounce: 0.46,
      cloudAwayDeep: '#394277', cloudAwayShade: '#787ba5', cloudAwayMid: '#e9af8e', cloudAwayLit: '#ffe599',
      cloudAwayBounce: '#f2b28d', cloudAwaySoftness: 0.52, skyAway: null, awayHaze: copyViewHaze({ ...preset, ...apricotV14 }),
    };
    const saved = structuredClone(previous);
    upgradeLighting(saved);
    expect(currentLook(saved)).toBe('Apricot sky');
    expect(saved.fov).toBe(76);
    expect(saved.skyAway).toEqual(presetViews('Apricot sky').skyAway);
    expect(saved.awayHaze).toEqual(presetViews('Apricot sky').awayHaze);
    for (const edit of [{ skyAway: initialSkyStops(1) }, { cloudAwayLit: '#ffae64' },
      { awayHaze: { ...previous.awayHaze, cloudHazeHeight: 400 } },
      { awayHaze: { ...previous.awayHaze, hazeProfile: null } }]) {
      const custom = structuredClone({ ...previous, ...edit });
      upgradeLighting(custom);
      expect(custom).toEqual({ ...previous, ...edit });
    }
  });

  it('protects horizon and zenith, keeps stops ordered and rejects broken saved skies', () => {
    for (let i = 40; i <= 180; i++) expect(validSkyStops(initialSkyStops(i / 100))).toBe(true);
    const stops = initialSkyStops(1);
    moveSkyStop(stops, 0, 5);
    moveSkyStop(stops, 1, 88);
    moveSkyStop(stops, stops.length - 1, 23);
    expect(stops[1]).toMatchObject({ source: 9, angle: stops[2].angle - 2 });
    expect(validSkyStops(stops)).toBe(true);
    for (const input of [[], [null], stops.slice(1), stops.slice(0, -1), [...stops].reverse(),
      [stops[0], stops[0], stops.at(-1)], [{ ...stops[0], colour: '#xyz' }, stops.at(-1)]]) {
      expect(validSkyStops(input)).toBe(false);
    }
  });

  it('limits paint to adjacent intervals and keeps manual colours as the sun moves', () => {
    const look = settings(), sky = new PaintedSky();
    const initial = sky.setColours(look);
    look.skyAway[0].colour = '#84aacc';
    const next = sky.setColours(look);
    expect(next.skyAway.sample(0)).toBe('#84aacc');
    for (let i = 0; i <= 90; i++) {
      expect(next.skyToward.sample(i)).toBe(initial.skyToward.sample(i));
      if (i >= look.skyAway[1].angle) expect(next.skyAway.sample(i)).toBe(initial.skyAway.sample(i));
    }
    expect(currentLook(look)).toBe('');
    setSunHeight(look, 38);
    const noon = sky.setColours(look);
    expect(noon.skyAway.swatches[0]).toBe('#84aacc');
    expect(noon.skyAway.swatches[1]).not.toBe(next.skyAway.swatches[1]);
    sky.setColours({ ...look, skyFlat: '#443388' }, true);
    sky.update(true, 0.2, (c: Color, out: Color) => out.copy(c));
    expect(sky.uniforms.get('paintMid')!.value.getHexString()).toBe('443388');
    expect(sky.setColours(look).skyAway.swatches).toEqual(noon.skyAway.swatches);
    applyLook(look, 'Golden hour');
    expect(look.skyAway).toEqual(presetViews('Golden hour').skyAway);
    expect(look.skyAway[0].colour).toBeNull();
    expect(currentLook(look)).toBe('Golden hour');
  });

  it('isolates both distance curves, their blur and mist settings across reload and preset changes', () => {
    const look = settings(), away = look.awayHaze;
    expect(currentLook(look)).toBe('Apricot sky');
    expect(away.hazeProfile!.keys[1]).not.toBe(look.hazeProfile!.keys[1]);
    away.cloudHazeHeight += 100;
    expect(currentLook(look)).toBe('');
    away.hazeProfile!.keys[1].blur = 0.5;
    away.hazeProfile!.range = 1100;
    const haze = new DistanceHaze();
    haze.set(look.hazeProfile, c => c, away);
    const u = haze.uniforms;
    expect(u.hazeHasBlur.value).toBe(true);
    expect(u.hazePoints.value[MAX_HAZE_POINTS + 1].z).toBe(0.5);
    expect(u.hazePoints.value[1].z).toBe(0);
    expect(validViewHaze(JSON.parse(JSON.stringify(away)))).toBe(true);
    expect(validViewHaze({ ...away, cloudHazeNear: away.cloudHazeFar })).toBe(false);
    expect(validViewHaze({ ...away, hazeShadows: NaN })).toBe(false);
    applyLook(look, 'Blue hour');
    expect(look.awayHaze.customHaze?.range).toBe(1100);
    expect(look.customHaze).toBeNull();
    expect(currentLook(look)).toBe('Blue hour');
    expect(look.awayHaze.hazeProfile).not.toBe(look.hazeProfile);
    haze.set(null, c => c);
    expect(u.hazeAwayCount.value).toBe(-1);
    expect(u.hazeHasBlur.value).toBe(false);
  });

  it('splits old cloud stops and brush settings without sharing subsequent edits', () => {
    const cloudGradient = newCloudGradient();
    cloudGradient.enabled = true;
    cloudGradient.stops[2].away = '#908bcb';
    const awayGradients = readAwayGradients({ cloudGradient });
    const away = awayGradients.cloudGradient!;
    expect(away).toEqual(cloudGradient);
    addCloudStop(away, preset, 0.47);
    away.blends[0].size = 3;
    const look = { ...settings(), cloudGradient, awayGradients };
    const p = new CloudBandPalette();
    p.set(look);
    expect(p.uniforms.bandCount.value).toBe(4);
    expect(p.uniforms.awayBandCount.value).toBe(5);
    expect(p.uniforms.bandStyle.value[0].w).toBe(1);
    expect(p.uniforms.awayBandStyle.value[0].w).toBe(3);
    cloudGradient.enabled = false;
    expect(currentLook(look)).toBe('');
    applyLook(look, 'Clear day');
    expect(away.enabled).toBe(false);
    expect(currentLook(look)).toBe('Clear day');
  });
});
