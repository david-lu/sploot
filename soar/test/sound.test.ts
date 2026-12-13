import { describe, expect, it } from 'vitest';
import { windMix, type Hearing } from '../src/sound';

const wind = (speed: number, overrides: Partial<Hearing> = {}) =>
  windMix({ speed, mode: 'flying', altitude: 800, brake: 0, ...overrides });

describe('flight wind', () => {
  it('keeps building past 90 m/s and dominates the ambient wind in a dive', () => {
    const glide = wind(60), fast = wind(90), dive = wind(140);
    expect(fast.roar.level).toBeGreaterThan(glide.roar.level);
    expect(dive.roar.level).toBeGreaterThan(fast.roar.level);
    expect(dive.roar.hz).toBeGreaterThan(fast.roar.hz);
    expect(dive.roar.rate).toBeGreaterThan(fast.roar.rate);
    expect(dive.roar.level).toBeGreaterThan(2 * dive.bed.level);
    expect(wind(500)).toEqual(wind(180));
  });

  it('carries speed into free fall and low passes, then drops the rush on contact', () => {
    expect(wind(120, { mode: 'air' }).roar).toEqual(wind(120).roar);
    expect(wind(120, { altitude: 1 }).roar).toEqual(wind(120).roar);
    for (const mode of ['ground', 'crashed'] as const) {
      const landed = wind(120, { mode, brake: 1 });
      expect(landed.roar.level).toBe(0);
      expect(landed.rush.level).toBe(0);
      expect(landed.bed.level).toBeGreaterThan(0);
    }
  });

  it('responds to the air brake without wind from a standing jump', () => {
    expect(wind(60, { brake: 1 }).rush.level).toBeGreaterThan(wind(60).rush.level);
    expect(wind(7, { mode: 'air', brake: 1 }).roar.level).toBe(0);
    expect(wind(7, { mode: 'air', brake: 1 }).rush.level).toBe(0);
  });
});
