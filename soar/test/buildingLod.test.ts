import { describe, expect, it } from 'vitest';
import { BAND, BUILDING_DEFAULTS, buildingLevels, detailShare, LOD_LIMITS, usesFarWalls } from '../src/buildingLod';

describe('building mesh transitions', () => {
  it('uses far walls by default and skips them for full or medium detail alone', () => {
    expect(usesFarWalls(buildingLevels(1, 35))).toBe(true);
    for (const buildingReduction of ['Off', '40%', '40% → 80%', '80%'] as const) {
      const levels = buildingLevels(1, 100, { ...BUILDING_DEFAULTS, buildingReduction });
      expect(usesFarWalls(levels)).toBe(buildingReduction === '40% → 80%' || buildingReduction === '80%');
    }
  });

  it('keeps the look scale and both existing distance presets', () => {
    expect(buildingLevels(1, 100)).toEqual({ near: 900, far: 2600, next: 1 });
    expect(buildingLevels(1, 35)).toEqual({ near: 315, far: expect.closeTo(910, 6), next: 1 });
    expect(buildingLevels(0.5, 35)).toEqual({ near: 157.5, far: expect.closeTo(455, 6), next: 1 });
    expect(buildingLevels(1, 60)).toEqual({ near: 540, far: 1560, next: 1 });
  });

  it('takes each manual distance in metres regardless of mode', () => {
    const manual = { ...BUILDING_DEFAULTS, simplifyAt: 150, lowPolyAt: 540 };
    expect(buildingLevels(1, 35, manual)).toEqual({ near: 150, far: 540, next: 1 });
    expect(buildingLevels(2, 100, manual)).toEqual(buildingLevels(1, 35, manual));
    expect(buildingLevels(1, 35, { ...manual, simplifyAt: 0 }).near).toBe(315);
    expect(buildingLevels(1, 35, { ...manual, lowPolyAt: 0 }).far).toBeCloseTo(910, 6);
  });

  it('keeps the two dissolves separate when distances cross', () => {
    for (const simplifyAt of [1, 99, 320, 1000, LOD_LIMITS.simplifyAt]) {
      const { near, far } = buildingLevels(1, 35, { ...BUILDING_DEFAULTS, simplifyAt, lowPolyAt: 1 });
      expect(near * (1 + BAND)).toBeLessThanOrEqual(far * (1 - BAND));
      expect(far).toBeLessThanOrEqual(LOD_LIMITS.lowPolyAt);
      expect(detailShare(near, near)).toBeCloseTo(0.5, 6);
      expect(detailShare(near * (1 + BAND), near)).toBe(0);
      expect(detailShare(near * (1 + BAND), far)).toBe(1);
    }
  });

  it('allows one transition directly to either baked mesh, or none', () => {
    const manual = { ...BUILDING_DEFAULTS, simplifyAt: 120, lowPolyAt: 600 };
    for (const buildingReduction of ['40%', '80%'] as const) {
      const levels = buildingLevels(1, 35, { ...manual, buildingReduction });
      expect(levels.next).toBe(buildingReduction === '40%' ? 1 : 2);
      expect(levels.near).toBe(120);
      expect(detailShare(16000, levels.far)).toBe(1);
    }
    const full = buildingLevels(1, 35, { ...manual, buildingReduction: 'Off' });
    expect(detailShare(16000, full.near)).toBe(1);
  });
});
