import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0);
const LUMA = new THREE.Vector3(0.2126, 0.7152, 0.0722);
const sky = new THREE.Vector3(), deck = new THREE.Vector3();

/** Shape the two hemispheres of the daylight probe after metering. All
 * Lambert materials already evaluate these harmonics in world space. */
export function shapeSkyFill(sh: THREE.SphericalHarmonics3, sun: THREE.Vector3, even: number) {
  sh.getIrradianceAt(UP, sky).clampScalar(0, Infinity);
  sh.getIrradianceAt(DOWN, deck).clampScalar(0, Infinity);
  // Keep the roof constant as Even shadows brings the other planes up to
  // it. Retain the cloud deck's warmer hue in the reflected light.
  const amount = 1 - THREE.MathUtils.clamp(even, 0, 1) ** 2;
  const above = sky.dot(LUMA), below = deck.dot(LUMA);
  // A bright cloud sea wraps around the horizon. Give its excess light
  // to vertical surfaces without making the underside brighter than the top.
  const horizon = amount * THREE.MathUtils.clamp(0.32 * (below / Math.max(above, 1e-6) - 1), 0, 1);
  if (below > 1e-6) deck.multiplyScalar(above / below);
  else deck.copy(sky);
  deck.lerp(sky, 1 - amount).multiplyScalar(1 - 0.7 * amount);

  // A broad patch of open sky to one side of the sun. Fade the horizontal
  // component near the zenith, where the sun has no preferred azimuth.
  // Bound the lateral swing by the light in the two poles and band.
  // This keeps each channel positive even at grazing angles.
  const bandStrength = 1.3 * horizon;
  const swing = 0.95 * Math.sqrt(1 + 2 * bandStrength);
  const side = swing * amount / Math.max(0.2, Math.hypot(sun.x, sun.z));
  const c = sh.coefficients, [mean, y, z, x] = c;
  // Three evaluates the constant term with 0.886227 and the linear ones
  // with 1.023328. The vertical pair reconstructs sky and deck exactly.
  mean.addVectors(sky, deck).multiplyScalar(0.5 / 0.886227);
  y.subVectors(sky, deck).multiplyScalar(0.5 / 1.023328);
  // Base the sideways swing on the geometric mean of the two hemispheres.
  // It falls away as either light source disappears.
  x.set(Math.sqrt(sky.x * deck.x), Math.sqrt(sky.y * deck.y), Math.sqrt(sky.z * deck.z))
    .multiplyScalar(side / 1.023328);
  z.copy(x).multiplyScalar(sun.x);
  x.multiplyScalar(-sun.z);

  // Project the horizon band (1 - normal.y²) onto Three's constant and
  // quadratic terms. It vanishes at both poles, preserving the haze inputs.
  const band = c[8].copy(mean).multiplyScalar(0.886227 * bandStrength);
  mean.addScaledVector(band, (2 / 3) / 0.886227);
  c[6].copy(band).multiplyScalar(0.5 / 0.743125);
  band.multiplyScalar(0.5 / 0.429043);
}
