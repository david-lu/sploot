import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as classic from '../src/looks';
import { openSettingsCode, PERSONAL, settingsCode } from '../src/share';
import { validSkyStops } from '../src/skyGradient';
import { replacements } from '../../soar2/engine/presets';

let forward: typeof classic;
beforeAll(async () => {
  // Exercise the renderer override on the same site and with the same saves.
  vi.stubGlobal('location', new URL('https://example.test/soar/?renderer=soar2'));
  vi.resetModules();
  forward = await import('../src/looks');
});
afterAll(() => vi.unstubAllGlobals());

function saved(cloudPalette: string) {
  return {
    ...structuredClone(classic.SKIES[cloudPalette]), ...classic.presetViews(cloudPalette),
    cloudPalette, cloudRev: classic.PALETTE_REV, customHaze: null,
    ...PERSONAL, sharp: 1.5, draw: 5350, skyToward: null, skyFlat: null,
    cloudGradient: null, cloudBounceGradient: null, awayGradients: { cloudGradient: null, cloudBounceGradient: null },
  };
}

describe('Soar2 style presets', () => {
  it('keeps the two rooftop favourites first and preserves the original menu and link defaults', () => {
    expect(Object.keys(forward.SKIES).slice(0, 2)).toEqual(['Apricot sky', 'Wind garden']);
    expect(forward.CLEAR).toEqual(classic.CLEAR);
    for (const [name, target] of Object.entries(replacements)) {
      expect(classic.SKIES).toHaveProperty(name);
      expect(forward.SKIES).not.toHaveProperty(name);
      expect(forward.SKIES).toHaveProperty(target);
    }
  });

  it('keeps the original light and paint on the favourites and opens up the daylight shadows', () => {
    for (const name of ['Apricot sky', 'Wind garden']) {
      const look = forward.SKIES[name], old = classic.SKIES[name];
      for (const key of ['sunHeight', 'sunTurn', 'skyTint', 'lightColour', ...classic.HOUR_KEYS] as const) {
        expect(look[key]).toBe(old[key]);
      }
      expect(look.gradeContrast).toBeLessThan(old.gradeContrast);
    }
    const day = forward.SKIES['Clear day'];
    expect(day.exposureComp).toBeGreaterThan(classic.CLEAR.exposureComp);
    expect(day.ambientIntensity).toBeGreaterThan(classic.CLEAR.ambientIntensity);
    expect(day.gradeContrast).toBeLessThan(1);
  });

  it.each(Object.keys(classic.SKIES))('upgrades only the unedited original of %s', name => {
    const next = replacements[name] ?? name;
    const o = saved(name);
    forward.upgradeLighting(o);
    expect(o.cloudPalette).toBe(next);
    expect(forward.currentLook(o)).toBe(next);
    expect(o).toMatchObject({ sharp: 1.5, draw: 5350 });
    for (const edit of [{ brushwork: 0.13 }, { skyFlat: '#fedabc' }, { skyTint: '#cdeeff' }]) {
      const custom = { ...saved(name), ...edit };
      const before = structuredClone(custom);
      forward.upgradeLighting(custom);
      expect(custom).toEqual(before);
    }
  });

  it('keeps editable colours, independent haze curves and quality through reloads and shared links', async () => {
    const o = saved('Clear day');
    for (const [name, look] of Object.entries(forward.SKIES)) {
      forward.applyLook(o, name);
      expect(o).toMatchObject({ cloudPalette: name, sharp: 1.5, draw: 5350 });
      expect(validSkyStops(o.skyAway)).toBe(true);
      expect(forward.validViewHaze(o.awayHaze)).toBe(true);
      expect(o.hazeProfile).not.toBe(look.hazeProfile);
      expect(o.awayHaze.hazeProfile).not.toBe(o.hazeProfile);
      forward.upgradeLighting(o);
      expect(forward.currentLook(o)).toBe(name);
      const shared = await openSettingsCode(await settingsCode(o, true), () => true);
      expect(shared).not.toBeNull();
      expect(forward.currentLook(shared!)).toBe(name);
      expect(o).toMatchObject(shared!);
      const changed = { ...o, cloudColShade: '#123456' };
      forward.setSunHeight(changed, 35);
      forward.setSunHeight(changed, look.sunHeight);
      expect(changed.cloudColShade).toBe('#123456');
      expect(changed.cloudColLit).toBe(look.cloudColLit);
    }
  });
});
