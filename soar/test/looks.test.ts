import { describe, expect, it } from 'vitest';
import { CLEAR, SKIES, upgradeLighting } from '../src/looks';

describe('saved lighting', () => {
  it('updates an unchanged old preset and preserves unrelated options', () => {
    const storm = SKIES['Storm light'];
    const saved: Record<string, unknown> = { ...storm, gradeContrast: 1.15, gradeSat: 0.8, gradeBright: 1, shadows: false, fov: 71 };
    delete saved.shadowStrength;
    delete saved.lightSoftness;
    upgradeLighting(saved);
    expect(saved).toEqual({ ...storm, shadows: false, fov: 71 });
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
