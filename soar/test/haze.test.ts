import { describe, expect, it } from 'vitest';
import { cloudHazeDensity } from '../src/cloudHaze';
import { DistanceHaze, HAZE_BETA, MAX_HAZE_POINTS, hazeFromDensity, sampleHaze, validHazeProfile, type HazeProfile } from '../src/haze';

describe('cloud-top haze', () => {
  it('calibrates strength at 500 m and keeps both ends of the slider finite', () => {
    for (const strength of [0, 0.25, 0.8, 1]) {
      const density = cloudHazeDensity(strength);
      expect(Number.isFinite(density)).toBe(true);
      expect(1 - Math.exp(-500 * density)).toBeCloseTo(strength, 4);
    }
  });
});

describe('haze by distance', () => {
  it('fades ground haze only as the player climbs, including after live edits', () => {
    const effect = new DistanceHaze();
    const layer = effect.uniforms.groundHaze.value;
    effect.setGroundHaze(0.86, 950, 1150);
    for (const [altitude, fraction] of [
      [600, 0], [1150, 0], [1400, 7 / 27], [1525, 0.5], [1650, 20 / 27], [1900, 1], [3000, 1], [1150, 0],
    ]) {
      effect.setPlayerAltitude(altitude);
      expect(layer.x).toBe(950);
      expect(layer.y).toBeCloseTo(-Math.log(0.14) * fraction);
    }
    effect.setGroundHaze(1, 1250, 600);
    expect(layer.y).toBeGreaterThan(1);
    expect(Number.isFinite(layer.y)).toBe(true);
    effect.setGroundHaze(0, 1250, 600);
    expect(layer.y).toBeCloseTo(0);
  });

  it('keeps upper air independent of distance and height falloff, including at full strength', () => {
    const effect = new DistanceHaze();
    const upper = effect.uniforms.upperHaze.value;
    for (const strength of [0, 0.4, 1]) {
      effect.setUpperAtmosphere(strength, 450);
      effect.setHeight({ hazeHeightDropOff: true, hazeHalfHeight: 1200 });
      effect.set(hazeFromDensity(5, 7000), c => c);
      expect(upper.x).toBe(450);
      expect(Number.isFinite(upper.y)).toBe(true);
      expect(1 - Math.exp(-2000 * upper.y)).toBeCloseTo(strength, 4);
    }
  });

  it('keeps the height rate independent of curve edits and restores full strength when disabled', () => {
    const effect = new DistanceHaze();
    const rate = effect.uniforms.hazeHeightRate;
    expect(rate.value).toBe(0);
    effect.setHeight({ hazeHeightDropOff: true, hazeHalfHeight: 1000 });
    effect.set(hazeFromDensity(5, 7000), c => c);
    expect(Math.exp(-1000 * rate.value)).toBeCloseTo(0.5);
    effect.setHeight({ hazeHeightDropOff: true, hazeHalfHeight: 500 });
    effect.set(null, c => c);
    expect(Math.exp(-1000 * rate.value)).toBeCloseTo(0.25);
    effect.setHeight({ hazeHeightDropOff: false, hazeHalfHeight: 500 });
    expect(rate.value).toBe(0);
  });

  it('starts on the current density curve with no tint or blur', () => {
    for (const density of [0, 7, 16, 100]) {
      const v = hazeFromDensity(density, 7000);
      expect(validHazeProfile(JSON.parse(JSON.stringify(v)))).toBe(true);
      for (const k of v.keys) {
        const s = sampleHaze(v, k.position);
        expect(s.opacity).toBeCloseTo(1 - Math.exp(-HAZE_BETA * density * k.position * v.range), 8);
        expect(s.amount).toBe(0);
        expect(s.blur).toBe(0);
      }
    }
  });

  const curve = (): HazeProfile => ({
    enabled: true, range: 20000, blend: 'linear',
    keys: [
      { position: 0.75, opacity: 1, tint: { color: '#ff8040', amount: 0.8 }, blur: 0.4 },
      { position: 0.25, opacity: 0, tint: null, blur: 0 },
    ],
  });

  it('holds the outer values, eases all channels together and steps at the chosen distance', () => {
    const v = curve();
    expect(sampleHaze(v, 0).opacity).toBe(0);
    expect(sampleHaze(v, 1).opacity).toBe(1);
    expect(sampleHaze(v, 0.375)).toMatchObject({ opacity: 0.25, amount: 0.2, blur: 0.1 });
    v.blend = 'smooth';
    expect(sampleHaze(v, 0.375).opacity).toBe(0.15625);
    v.blend = 'step';
    expect(sampleHaze(v, 0.74999).opacity).toBe(0);
    expect(sampleHaze(v, 0.75).opacity).toBe(1);
  });

  it('sends sorted metre distances to the renderer and switches blur off with the curve', () => {
    const v = curve(), effect = new DistanceHaze();
    const u = effect.uniforms;
    effect.set(v, c => c);
    expect(u.hazePoints.value[0].toArray()).toEqual([5000, 0, 0, 0]);
    expect(u.hazePoints.value[1].toArray()).toEqual([15000, 1, 0.4, 0.8]);
    expect(u.hazeHasBlur.value).toBe(true);
    expect(v.keys[0].position).toBe(0.75);
    v.enabled = false;
    effect.set(v, c => c);
    expect(u.hazeCount.value).toBe(0);
    expect(u.hazeHasBlur.value).toBe(false);
  });

  it('rejects invalid or oversized profiles in saved settings', () => {
    const v = curve();
    expect(validHazeProfile(null)).toBe(false);
    expect(validHazeProfile({ ...v, range: 0 })).toBe(false);
    expect(validHazeProfile({ ...v, keys: [] })).toBe(false);
    expect(validHazeProfile({ ...v, keys: Array(MAX_HAZE_POINTS + 1).fill(v.keys[0]) })).toBe(false);
    expect(validHazeProfile({ ...v, keys: [{ ...v.keys[1], opacity: NaN }] })).toBe(false);
  });
});
