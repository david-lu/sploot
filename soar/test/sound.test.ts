import { describe, expect, it } from 'vitest';
import { AMBIENT_SOUNDS, windMix, type Hearing } from '../src/sound';

const wind = (speed: number, overrides: Partial<Hearing> = {}) =>
  windMix({ speed, mode: 'flying', altitude: 800, brake: 0, ...overrides });

describe('ambient sound', () => {
  const hearing: Hearing = { mode: 'flying', speed: 95, altitude: 400, brake: 0 };

  it('blends in rain as rainfall increases and restores the original wind when it clears', () => {
    const dry = windMix(hearing), light = windMix(hearing, 'Auto', 0.2), heavy = windMix(hearing, 'Auto', 1);
    expect(dry).toEqual(windMix(hearing, 'Wind', 1));
    expect(dry.rain.level).toBe(0);
    expect(light.rain.level).toBeGreaterThan(0);
    expect(heavy.rain.level).toBeGreaterThan(light.rain.level);
    expect(heavy.bed.level).toBeLessThan(light.bed.level);
    expect(light.bed.level).toBeLessThan(dry.bed.level);
  });

  it('keeps an explicit choice across weather changes and preserves flight audio even with ambience off', () => {
    const dry = windMix(hearing);
    for (const name of AMBIENT_SOUNDS) {
      const mix = windMix(hearing, name, 1);
      if (name !== 'Auto') expect(mix).toEqual(windMix(hearing, name, 0));
      expect(mix.rush).toEqual(dry.rush);
      expect(mix.roar).toEqual(dry.roar);
    }
    expect(windMix(hearing, 'Off')).toMatchObject({ bed: { level: 0 }, rain: { level: 0 } });
    expect(windMix(hearing, 'Rain').bed.level).toBe(0);
    expect(windMix(hearing, 'Rain').rain.level).toBeGreaterThan(0);
  });
});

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
