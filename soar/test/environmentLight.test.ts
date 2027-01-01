import { Color, DirectionalLight, SphericalHarmonics3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ENVIRONMENT_LIGHT, type EnvironmentLight } from '../src/environmentLight';
import { EnvironmentLighting, rotateSky } from '../../soar2/engine/lighting';

function illuminate(settings: Partial<EnvironmentLight>, measured?: SphericalHarmonics3) {
  const light = new EnvironmentLighting();
  light.set({ ...ENVIRONMENT_LIGHT, ...settings });
  const sh = new SphericalHarmonics3();
  sh.coefficients[0].setScalar(0.5);
  sh.coefficients[3].setScalar(0.25);
  const sun = new Color(1, 0.8, 0.6);
  light.apply(sun, sh, 1, measured);
  const at = (x: number, y: number, z: number) => sh.getIrradianceAt(new Vector3(x, y, z), new Vector3());
  return { sh, sun, at };
}

describe('forward environment lighting', () => {
  it('cools both shaded sides of a tower equally and preserves flat or disabled light', () => {
    const rig = new EnvironmentLighting();
    const light = new DirectionalLight();
    const shape = (x: number, y: number, source: EnvironmentLight['ambientSource']) => {
      rig.set({ ...ENVIRONMENT_LIGHT, ambientSource: source });
      const sh = new SphericalHarmonics3();
      sh.coefficients[0].setScalar(1);
      light.intensity = 1;
      rig.shape(light, sh, new Vector3(x, y, 0).normalize(), y);
      return (nx: number, ny: number, nz: number) => sh.getIrradianceAt(new Vector3(nx, ny, nz), new Vector3());
    };
    // A return leaning to one side of the sun made neighbouring faces navy
    // and brown. Every wall must receive the same cool fill.
    for (const x of [1, -1]) {
      const at = shape(x, 0.3, 'Gradient');
      const wall = at(0, 0, 1);
      expect(wall.z).toBeGreaterThan(wall.x);
      for (const [nx, nz] of [[0, -1], [1, 0], [-1, 0]]) expect(at(nx, 0, nz).distanceTo(wall)).toBeLessThan(1e-6);
      expect(at(0, 1, 0).z).toBeGreaterThan(at(0, -1, 0).z);
    }
    const flat = shape(1, 0.3, 'Colour');
    expect(flat(0, 1, 0).distanceTo(flat(0, -1, 0))).toBe(0);
    const night = shape(1, -0.1, 'Gradient')(0, 0, 1);
    expect(night.x).toBe(night.z);
    expect(light.intensity).toBe(1);
  });

  it('keeps equally exposed sides of a tower symmetric about the sun after metering', () => {
    const rig = new EnvironmentLighting();
    const sun = new DirectionalLight();
    const measured = new SphericalHarmonics3();
    measured.coefficients[0].setScalar(1);
    measured.coefficients[3].set(0.5, 0.3, 0.1);
    for (const source of ['Gradient', 'Atmosphere', 'Colour'] as const) {
      rig.set({ ...ENVIRONMENT_LIGHT, ambientSource: source });
      for (const angle of [0, 0.8, Math.PI]) {
        const sky = new SphericalHarmonics3();
        rotateSky(sky, measured, angle);
        const sh = sky.clone();
        rig.apply(sun.color, sh, 1, sky);
        sun.intensity = 1;
        const direction = new Vector3(Math.cos(angle), 0.3, Math.sin(angle)).normalize();
        rig.shape(sun, sh, direction, 0.3);
        const wall = (a: number) => sh.getIrradianceAt(
          new Vector3(Math.cos(a), 0, Math.sin(a)), new Vector3());
        // Same incidence on either side of the solar plane, including
        // walls facing away from the key and walls in a cast shadow.
        for (const offset of [0.6, Math.PI / 2, 2.4]) {
          expect(wall(angle + offset).distanceTo(wall(angle - offset))).toBeLessThan(1e-6);
        }
        const contrast = wall(angle).x - wall(angle + Math.PI).x;
        if (source === 'Colour') expect(contrast).toBe(0);
        else expect(contrast).toBeGreaterThan(0);
      }
    }
  });

  it('bounces sunlight onto the walls facing away from it, evenly on both sides', () => {
    const rig = new EnvironmentLighting();
    const sun = new DirectionalLight(new Color(1, 0.6, 0.3), 2);
    const bounce = (direction: Vector3, source: EnvironmentLight['ambientSource'] = 'Gradient') => {
      rig.set({ ...ENVIRONMENT_LIGHT, ambientSource: source });
      const sh = new SphericalHarmonics3();
      rig.bounceSunlight(sun, sh, direction);
      return (x: number, y: number, z: number) => sh.getIrradianceAt(new Vector3(x, y, z), new Vector3());
    };
    const at = bounce(new Vector3(3, 1, 0));
    expect(at(1, 0, 0).length()).toBeLessThan(1e-6);
    expect(at(0, 0, 1).distanceTo(at(0, 0, -1))).toBeLessThan(1e-6);
    expect(at(-1, 0, 0).x).toBeGreaterThan(at(0, 0, 1).x);
    expect(at(-1, 0, 0).x).toBeGreaterThan(at(-1, 0, 0).z);
    // The shade must stay far below the light that reaches it.
    expect(at(-1, 0, 0).x).toBeLessThan(0.05 * sun.color.r * sun.intensity);
    for (const dark of [bounce(new Vector3(0, 1, 0)), bounce(new Vector3(1, -0.1, 0)), bounce(new Vector3(3, 1, 0), 'Colour')])
      expect(dark(-1, 0, 0).length()).toBe(0);
  });

  it('returns daylight to shade without changing the light on an open roof or an underside', () => {
    const rig = new EnvironmentLighting();
    const sun = new DirectionalLight(new Color(1.7, 1.4, 1.1), 1.3);
    const sh = new SphericalHarmonics3();
    sh.coefficients[0].set(0.14, 0.24, 0.53);
    const sky = (y: number) => sh.getIrradianceAt(new Vector3(1 - Math.abs(y), y, 0), new Vector3());
    const beam = () => new Vector3().setFromColor(sun.color).multiplyScalar(sun.intensity * 0.75);
    const lit = sky(1).add(beam()), shade = sky(1), wall = sky(0), below = sky(-1);
    rig.scatterDaylight(sun, sh, 0.75);
    expect(sky(1).add(beam()).distanceTo(lit)).toBeLessThan(1e-6);
    expect(sky(-1).distanceTo(below)).toBeLessThan(1e-6);
    const fill = sky(1).sub(shade);
    expect(sky(0).sub(wall).distanceTo(fill.clone().multiplyScalar(0.5))).toBeLessThan(1e-6);
    // The shadow used to be predominantly blue. Check every channel
    // against the sunlit side as well as the colour of the returned light.
    expect(sky(1).x / sky(1).z).toBeGreaterThan(0.8);
    expect(fill.normalize().distanceTo(beam().normalize())).toBeLessThan(1e-6);
    for (const channel of ['x', 'y', 'z'] as const) {
      expect(sky(1)[channel]).toBeGreaterThan(shade[channel]);
      expect(sky(1)[channel]).toBeLessThan(lit[channel]);
    }
  });

  it('leaves manual ambient colours, disabled fill and twilight alone', () => {
    const rig = new EnvironmentLighting();
    const cases: [Partial<EnvironmentLight>, number][] = [
      [{ ambientSource: 'Colour' }, 0.8], [{ ambientSource: 'Gradient' }, 0.8],
      [{ ambientIntensity: 0 }, 0.8], [{ skyTint: '#0000ff' }, 0.8], [{}, 0.05],
    ];
    for (const [settings, elevation] of cases) {
      rig.set({ ...ENVIRONMENT_LIGHT, ...settings });
      const sun = new DirectionalLight();
      const sh = new SphericalHarmonics3();
      rig.scatterDaylight(sun, sh, elevation);
      expect(sun.intensity).toBe(1);
      expect(sh.equals(new SphericalHarmonics3())).toBe(true);
    }
  });

  it('turns the entire sky with the sun, preserving roof energy and the original sample', () => {
    const sky = new SphericalHarmonics3();
    sky.coefficients.forEach((v, i) => v.set(Math.cos(i), Math.sin(i), (i - 3) / 7));
    const original = sky.clone(), rotated = new SphericalHarmonics3();
    const axis = new Vector3(0, 1, 0);
    for (const angle of [0.31, Math.PI / 2, -0.8, Math.PI, 2 * Math.PI, 0]) {
      rotateSky(rotated, sky, angle);
      for (let i = 0; i <= 48; ++i) {
        const y = i / 24 - 1, radius = Math.sqrt(1 - y * y);
        const normal = new Vector3(radius * Math.cos(i), y, radius * Math.sin(i));
        const turned = normal.clone().applyAxisAngle(axis, -angle);
        const before = original.getIrradianceAt(normal, new Vector3());
        const after = rotated.getIrradianceAt(turned, new Vector3());
        // Three uses rounded basis weights in getIrradianceAt.
        expect(after.distanceTo(before)).toBeLessThan(0.000005);
      }
    }
    expect(sky.equals(original)).toBe(true);
    expect(rotated.equals(original)).toBe(true);
  });

  it('preserves the sampled sky by default and filters sunlight independently', () => {
    const original = illuminate({});
    const { sun, sh } = illuminate({ lightColour: '#00ff00' });
    expect(original.sun.toArray()).toEqual([1, 0.8, 0.6]);
    expect(sun.toArray()).toEqual([0, 0.8, 0]);
    expect(sh.equals(original.sh)).toBe(true);
    expect(sh.coefficients[3].x).toBe(0.25);
    expect(illuminate({ skyTint: '#0000ff' }).sh.coefficients[3].toArray()).toEqual([0, 0, 0.25]);
  });

  it('uses the gradient alone until a measured sky is ready', () => {
    const { at } = illuminate({ ambientSource: 'Gradient' });
    const check = (sample: Vector3, hex: string) =>
      expect(sample.distanceTo(new Vector3().setFromColor(new Color(hex)))).toBeLessThan(1e-6);
    check(at(0, 1, 0), ENVIRONMENT_LIGHT.ambientSky);
    check(at(1, 0, 0), ENVIRONMENT_LIGHT.ambientEquator);
    check(at(0, 0, -1), ENVIRONMENT_LIGHT.ambientEquator);
    check(at(0, -1, 0), ENVIRONMENT_LIGHT.ambientGround);
  });

  it('keeps the measured light around a tower without changing gradient ring averages', () => {
    const measured = new SphericalHarmonics3();
    measured.coefficients[0].setScalar(1);
    measured.coefficients[3].set(0.4, 0.2, 0.1);
    measured.coefficients[4].setScalar(0.2);
    measured.coefficients[6].setScalar(0.13);
    measured.coefficients[7].setScalar(-0.1);
    measured.coefficients[8].setScalar(0.2);
    const base = illuminate({ ambientSource: 'Gradient' });
    const lit = illuminate({ ambientSource: 'Gradient' }, measured);
    expect(lit.at(1, 0, 0).x).toBeGreaterThan(lit.at(-1, 0, 0).x);
    for (const y of [-1, -0.6, 0, 0.6, 1]) {
      const r = Math.sqrt(1 - y * y), mean = new Vector3();
      for (let i = 0; i < 16; ++i) {
        const phi = i * Math.PI / 8;
        mean.addScaledVector(lit.at(r * Math.cos(phi), y, r * Math.sin(phi)), 1 / 16);
      }
      expect(mean.distanceTo(base.at(r, y, 0))).toBeLessThan(1e-6);
    }
    const flat = illuminate({ ambientSource: 'Colour' }, measured);
    expect(flat.at(1, 0, 0)).toEqual(flat.at(-1, 0, 0));
  });

  it('bounds directional light on dark sloping faces even with a concentrated sky', () => {
    const measured = new SphericalHarmonics3();
    measured.coefficients[0].setScalar(2);
    for (let i = 2; i < 9; ++i) measured.coefficients[i].set(1, -0.4, i % 2 ? -1 : 0.45);
    const { at } = illuminate({ ambientSource: 'Gradient', ambientSky: '#fff604',
      ambientEquator: '#422738', ambientGround: '#3f00bb' }, measured);
    for (let i = 0; i <= 64; i++) {
      const a = i * Math.PI / 64;
      for (let j = 0; j < 24; j++) {
        const b = j * Math.PI / 12;
        const v = at(Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b));
        expect(Math.min(...v.toArray())).toBeGreaterThan(-1e-6);
      }
    }
  });

  it('keeps even extreme gradients nonnegative on slopes', () => {
    const { at } = illuminate({ ambientSource: 'Gradient', ambientSky: '#ff0000',
      ambientEquator: '#0000ff', ambientGround: '#00ff00' });
    for (let i = 0; i <= 100; i++) {
      const t = Math.PI * i / 100;
      expect(Math.min(...at(Math.sin(t), Math.cos(t), 0).toArray())).toBeGreaterThan(-1e-6);
    }
  });

  it('can switch off indirect light or apply one colour to every normal', () => {
    const { at } = illuminate({ ambientSource: 'Colour', ambientColour: '#ff0000', ambientIntensity: 2 });
    expect(at(1, 0, 0).x).toBeCloseTo(2);
    expect(at(1, 0, 0)).toEqual(at(0, -1, 0));
    expect(illuminate({ ambientIntensity: 0 }).at(0, 1, 0).length()).toBe(0);
  });
});
