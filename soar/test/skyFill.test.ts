import { SphericalHarmonics3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { shapeSkyFill } from '../src/skyFill';

const up = new Vector3(0, 1, 0), down = new Vector3(0, -1, 0);
const sun = new Vector3(1, 1, 0).normalize();
const sample = (sh: SphericalHarmonics3, n: Vector3) => sh.getIrradianceAt(n, new Vector3());

function probe(top = new Vector3(0.6, 0.8, 1), bottom = new Vector3(2, 1.5, 1)) {
  const sh = new SphericalHarmonics3();
  sh.coefficients[0].addVectors(top, bottom).multiplyScalar(0.5 / 0.886227);
  sh.coefficients[1].subVectors(top, bottom).multiplyScalar(0.5 / 1.023328);
  return sh;
}

describe('sky fill in shade', () => {
  it('keeps roof exposure fixed and blends every face to it at full Even shadows', () => {
    const original = probe(), roof = sample(original, up);
    for (const even of [0, 0.5, 1]) {
      const sh = original.clone();
      shapeSkyFill(sh, sun, even);
      expect(sample(sh, up).distanceTo(roof)).toBeLessThan(1e-6);
      if (even === 1) {
        for (const n of [down, sun, new Vector3(0, 0, -1)]) {
          expect(sample(sh, n).distanceTo(roof)).toBeLessThan(1e-6);
        }
      } else {
        const underside = sample(sh, down);
        expect(underside.length()).toBeLessThan(roof.length());
        expect(underside.x / underside.z).toBeGreaterThan(roof.x / roof.z);
      }
    }
  });

  it('turns the bright side with the sun and loses the side preference at noon', () => {
    const sh = probe(), front = new Vector3(0, 0, 1), back = new Vector3(0, 0, -1);
    const difference = (dir: Vector3) => {
      const copy = sh.clone();
      shapeSkyFill(copy, dir, 0.6);
      return sample(copy, front).length() - sample(copy, back).length();
    };
    expect(difference(sun)).toBeGreaterThan(0);
    expect(difference(sun.clone().negate())).toBeCloseTo(-difference(sun));
    expect(difference(up)).toBeCloseTo(0);
  });

  it('keeps grazing light finite and nonnegative for dark skies and bright cloud banks', () => {
    for (const level of [0, 0.02, 1, 5]) {
      const sh = probe(new Vector3(level, 0.01 * level, 0), new Vector3(0.1, 1, 4));
      shapeSkyFill(sh, sun, 0);
      for (let i = 0; i <= 180; i++) {
        const angle = i * Math.PI / 180;
        const light = sample(sh, new Vector3(0, Math.cos(angle), -Math.sin(angle)));
        expect(Math.min(light.x, light.y, light.z)).toBeGreaterThanOrEqual(-1e-6);
        expect(Number.isFinite(light.length())).toBe(true);
      }
    }
  });
});
