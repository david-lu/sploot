import * as THREE from 'three';
import type { EnvironmentLight } from '../../soar/src/environmentLight';

// The atmosphere is symmetric about the vertical. Sample with the sun
// in the +X half-plane, then turn its diffuse projection to the actual
// azimuth. Always start from the measured coefficients to avoid drift.
export function rotateSky(target: THREE.SphericalHarmonics3, measured: THREE.SphericalHarmonics3, azimuth: number) {
  const c = Math.cos(azimuth), s = Math.sin(azimuth);
  const c2 = c * c - s * s, s2 = 2 * c * s;
  const a = measured.coefficients, b = target.copy(measured).coefficients;
  const k = Math.sqrt(3) / 2;
  for (const i of ['x', 'y', 'z'] as const) {
    // X/Z and XY/YZ rotate once per turn.
    b[3][i] = c * a[3][i] - s * a[2][i];
    b[2][i] = s * a[3][i] + c * a[2][i];
    b[4][i] = c * a[4][i] - s * a[5][i];
    b[5][i] = s * a[4][i] + c * a[5][i];
    // X²-Z² and 2XZ rotate twice. Change only this component of
    // Three's two diagonal quadratics, keeping 3Y²-1 invariant.
    const diagonal = 0.5 * a[8][i] - k * a[6][i];
    const delta = (c2 - 1) * diagonal - s2 * a[7][i];
    b[6][i] -= k * delta;
    b[8][i] += 0.5 * delta;
    b[7][i] = s2 * diagonal + c2 * a[7][i];
  }
}

// Fit irradiance E(y) = equator + linear*y + curve*y² to the three
// directions in Three's diffuse SH basis. y is the world normal's height.
// With very different poles a quadratic can dip below zero. The limiting
// parabola touches zero between them and has midpoint (√top - √bottom)²/4.
function gradient(sh: THREE.SphericalHarmonics3, floor: THREE.Vector3, top: THREE.Color, side: THREE.Color, bottom: THREE.Color) {
  sh.zero();
  const c = sh.coefficients;
  for (const channel of ['r', 'g', 'b'] as const) {
    const axis = channel === 'r' ? 'x' : channel === 'g' ? 'y' : 'z';
    const a = top[channel], b = bottom[channel];
    const equator = Math.max(side[channel], 0.25 * (Math.sqrt(a) - Math.sqrt(b)) ** 2);
    const curve = (a + b) / 2 - equator;
    const slope = (a - b) / 2;
    // Darkest point of the gradient, including a possible minimum on a slope.
    floor[axis] = curve > 0 && Math.abs(slope) < 2 * curve
      ? Math.max(0, equator - slope * slope / (4 * curve)) : Math.min(a, b);
    c[0][axis] = (equator + curve / 3) / 0.886227;
    c[1][axis] = slope / 1.023328;
    c[6][axis] = -curve / (2 * 0.743125);
    c[8][axis] = -curve / (2 * 0.429043);
  }
}

// Keep the lighting variation *around* each ring of the measured sky.
// The gradient sets the mean of every ring, including both poles. In
// Three's basis the only terms with a nonzero azimuthal mean are 0,1,6,8.
// The last two also contain a multiple of x²-z² which we extract explicitly.
function addSkyDetail(target: THREE.SphericalHarmonics3, measured: THREE.SphericalHarmonics3,
  roof: THREE.Color, floor: THREE.Vector3) {
  const c = measured.coefficients, t = target.coefficients;
  const detail = [2, 3, 4, 5, 7, 8].map(() => new THREE.Vector3());
  for (const axis of ['x', 'y', 'z'] as const) {
    const top = 0.886227 * c[0][axis] + 1.023328 * c[1][axis] - 0.247708 * c[6][axis] - 0.429043 * c[8][axis];
    if (top <= 1e-9) continue;
    const quadrupole = (0.429043 * c[8][axis] - 0.743125 * c[6][axis]) / 2;
    // Bound the variation on *any* normal. The xz and xy/yz terms reach
    // half their amplitude. Protect dark swatches without clipping the SH.
    const bound = 1.023328 * Math.hypot(c[2][axis], c[3][axis])
      + 0.429043 * Math.hypot(c[4][axis], c[5][axis])
      + Math.hypot(quadrupole, 0.429043 * c[7][axis]);
    const gain = Math.min(roof[axis === 'x' ? 'r' : axis === 'y' ? 'g' : 'b'] / top,
      0.8 * floor[axis] / Math.max(bound, 1e-9));
    [2, 3, 4, 5, 7].forEach((i, k) => { detail[k][axis] = gain * c[i][axis]; });
    detail[5][axis] = gain * quadrupole;
  }
  // The swatches choose the hue of the shade. Scaling each channel by its
  // own sky turned one side of a tower navy and the next one brown. Carry
  // the variation mostly as brightness of the darkest swatch, which also
  // keeps the bound above, and let a third of the sky's own hue through.
  const level = floor.dot(LUMA);
  for (const d of detail) {
    const value = level > 1e-9 ? d.dot(LUMA) / level : 0;
    d.multiplyScalar(SKY_HUE).addScaledVector(floor, (1 - SKY_HUE) * value);
  }
  [2, 3, 4, 5, 7].forEach((i, k) => t[i].add(detail[k]));
  t[6].addScaledVector(detail[5], -1.5 / 0.743125);
  t[8].addScaledVector(detail[5], 0.5 / 0.429043);
}

/** Edit the incident light before the city, actors, clouds and haze use
 * it. The automatic exposure meter still sees the unfiltered scene. */
export class EnvironmentLighting {
  private readonly beam = new THREE.Color();
  readonly tint = new THREE.Vector3(1, 1, 1);
  private readonly manual = new THREE.SphericalHarmonics3();
  private readonly roof = new THREE.Color();
  private readonly floor = new THREE.Vector3();
  private source: EnvironmentLight['ambientSource'] = 'Atmosphere';
  private intensity = 1;

  set(look: EnvironmentLight) {
    this.beam.set(look.lightColour);
    this.tint.setFromColor(new THREE.Color(look.skyTint));
    this.source = look.ambientSource;
    this.intensity = look.ambientIntensity;
    if (this.source === 'Atmosphere') return;
    if (this.source === 'Colour') {
      this.manual.zero();
      this.manual.coefficients[0].setFromColor(new THREE.Color(look.ambientColour)).divideScalar(0.886227);
    } else {
      gradient(this.manual, this.floor, this.roof.set(look.ambientSky), new THREE.Color(look.ambientEquator), new THREE.Color(look.ambientGround));
    }
  }

  // Art direction in incident light. The meter has already seen the physical
  // sky, so a change in key to fill survives auto exposure.
  // A flat ambient swatch must stay flat, including between the poles.
  readonly directionality = new THREE.Uniform(0);
  strength = 1;
  private readonly returnLight = new THREE.Vector3();
  private readonly returnAxis = new THREE.Vector3();

  shape(sun: THREE.DirectionalLight, probe: THREE.SphericalHarmonics3, direction: THREE.Vector3, elevation: number) {
    const day = THREE.MathUtils.smoothstep(elevation, 0.005, 0.17);
    const power = this.strength * day * THREE.MathUtils.smoothstep(sun.intensity, 0, 0.65)
      * THREE.MathUtils.smoothstep(Math.max(sun.color.r, sun.color.g, sun.color.b), 0, 0.08);
    this.directionality.value = power;
    if (!power) return;
    const high = THREE.MathUtils.smoothstep(elevation, 0.4, 0.8);
    sun.intensity *= 1 + power * (0.27 - 0.15 * high);
    const c = probe.coefficients;
    if (this.source === 'Colour') {
      probe.scale(1 - power * 0.12);
      return;
    }
    // Sample the open sky to one side of the sun for the cool return.
    const axis = this.returnAxis.copy(direction).normalize();
    axis.set(-0.44 * axis.x - 0.898 * axis.z, 0.54, 0.898 * axis.x - 0.44 * axis.z).normalize();
    const back = probe.getIrradianceAt(axis, this.returnLight).max(ZERO);
    probe.scale(1 - power * (0.35 - 0.07 * high));
    // Leave a cool opening high in the shade. Reuse the selected sky's
    // channels so an artist can still remove any of them entirely.
    back.multiply(COOL).multiplyScalar(0.205 * power);
    c[0].addScaledVector(back, 1 / 0.886227);
    c[1].addScaledVector(back, axis.y / 1.023328);
    // Spread it evenly around the horizon. Leaning it to one side made the
    // two shaded faces of a tower different colours for no visible reason.
  }

  // Sunlit towers and the lit side of the cloud banks face away from the
  // sun's half of the sky, so they light the shaded walls that look at them.
  // One diffuse return: E(n) = albedo * share * sun * (1 + dot(n, axis)) / 2,
  // symmetric about the sun. Only surfaces receive it. The deck's own return
  // is already in the probe for the clouds and the air.
  bounceSunlight(sun: THREE.DirectionalLight, probe: THREE.SphericalHarmonics3, direction: THREE.Vector3) {
    if (this.source === 'Colour') return;
    const length = direction.length(), horizontal = Math.hypot(direction.x, direction.z);
    if (!(direction.y > 0) || horizontal < 1e-6) return;
    // An upright face turned to the sun receives cos(elevation) of the beam.
    const light = this.returnLight.setFromColor(sun.color)
      .multiplyScalar(0.5 * STONE_RETURN * sun.intensity * horizontal / length);
    const c = probe.coefficients;
    c[0].addScaledVector(light, 1 / 0.886227);
    c[2].addScaledVector(light, -direction.z / horizontal / 1.023328);
    c[3].addScaledVector(light, -direction.x / horizontal / 1.023328);
  }

  // Return part of the high sun as diffuse daylight of the same colour.
  // E(n) = E(up) * (1 + n.y) / 2 keeps the total on a sunlit roof
  // constant, gives walls half the return and leaves undersides alone.
  // Manual ambient colours and the twilight palette supply their own fill.
  scatterDaylight(sun: THREE.DirectionalLight, probe: THREE.SphericalHarmonics3, elevation: number) {
    if (this.source !== 'Atmosphere') return;
    // Only the neutral part of the sky filter admits the whole sun colour.
    // A saturated filter must still be able to switch a channel off.
    const share = 0.38 * THREE.MathUtils.smoothstep(elevation, 0.12, 0.55)
      * Math.min(1, this.intensity, this.tint.x, this.tint.y, this.tint.z);
    if (!share) return;
    const scattered = sun.intensity * share;
    const light = this.returnLight.setFromColor(sun.color).multiplyScalar(0.5 * elevation * scattered);
    sun.intensity -= scattered;
    probe.coefficients[0].addScaledVector(light, 1 / 0.886227);
    probe.coefficients[1].addScaledVector(light, 1 / 1.023328);
  }

  filterBeam(sun: THREE.Color) {
    return sun.multiply(this.beam);
  }

  apply(sun: THREE.Color, sky: THREE.SphericalHarmonics3, daylight: number, measured?: THREE.SphericalHarmonics3) {
    this.filterBeam(sun);
    if (this.source === 'Atmosphere') {
      for (const c of sky.coefficients) c.multiply(this.tint);
    } else {
      // The meter gives a white swatch the same reference as a sunlit
      // roof at this hour. Custom colours follow sunset and exposure.
      sky.copy(this.manual);
      if (this.source === 'Gradient' && measured) addSkyDetail(sky, measured, this.roof, this.floor);
      sky.scale(daylight);
    }
    sky.scale(this.intensity);
  }
}

const ZERO = new THREE.Vector3();
const LUMA = new THREE.Vector3(0.2126, 0.7152, 0.0722);
// Share of the measured sky's hue, against its brightness, in the variation around a wall.
const SKY_HUE = 0.33;
// Concrete returns about a quarter of the light. Roughly an eighth of what a wall sees is another sunlit one.
const STONE_RETURN = 0.25 * 0.13;
const COOL = new THREE.Vector3(0.45, 0.73, 1);
