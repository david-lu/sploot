import * as THREE from 'three';
import { SKY_TRANSMISSION, SkyMaterial, type AerialPerspectiveEffect } from '../../soar/src/takram';
import type { Look } from '../../soar/src/looks';
import { rotateSky } from './lighting';

// Sample the same atmospheric scattering tables as the view pass, without
// the solar disc. The disc is already accounted for by the direct light.
// Uniform azimuth and sin(elevation) give each texel equal solid angle.
const width = 128, height = 48;
const hemisphere = /* glsl */ `
  float phi = (vUv.x - 0.5) * 2.0 * PI;
  float h = vUv.y;
  float radius = sqrt(1.0 - h * h);
  vec3 rayDirection = normalize(mat3(worldToECEFMatrix) * vec3(radius * cos(phi), h, radius * sin(phi)));
`;

export class SkyEnvironment {
  private readonly target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping,
  });
  readonly texture = new THREE.Uniform(this.target.texture);
  readonly azimuth = new THREE.Uniform(0);
  private readonly material = new SkyMaterial({ sun: false, moon: false, ground: false, depthTest: false });
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
  private readonly samples = new Uint16Array(4 * width * height);
  private elevation = -Infinity;
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly energy = new THREE.Vector3();
  private readonly colour = new THREE.Vector3();
  private readonly measured = new THREE.SphericalHarmonics3();
  private readonly sh = new THREE.SphericalHarmonics3();
  private readonly basis = new Array<number>(9);
  private altitude = -Infinity;
  private revision = 0;
  private pending = false;
  private valid = false;

  get distribution() { return this.valid ? this.sh : undefined; }

  constructor(private readonly low: THREE.Vector3, private readonly high: THREE.Vector3) {
    this.quad.frustumCulled = false;
    this.material.uniforms.lowExtinctionRGB = new THREE.Uniform(this.low);
    this.material.uniforms.highExtinctionRGB = new THREE.Uniform(this.high);
    this.material.fragmentShader = this.material.fragmentShader
      .replace('uniform vec3 sunDirection;', SKY_TRANSMISSION + 'uniform mat4 worldToECEFMatrix;\nuniform vec3 sunDirection;')
      .replace('vec3 rayDirection = normalize(vRayDirection);', hemisphere)
      .replace('outputColor.a = 1.0;', 'outputColor.rgb *= skyTransmission(h);\n  outputColor.a = 1.0;');
  }

  setPalette(look: Look) {
    // Use a single pair of preset colours as filters. Neutral greys have
    // no effect. The existing sunset already supplies most of the colour.
    const day = THREE.MathUtils.smoothstep(look.sunHeight, 4, 16);
    const depth = THREE.MathUtils.clamp(look.haze / 9, 0, 1);
    const extinction = (hex: string, amount: number) => {
      const c = new THREE.Color(hex);
      const peak = Math.max(c.r, c.g, c.b);
      if (peak === 0) return new THREE.Vector3();
      // Use the missing fraction of each channel as optical depth. This
      // still transmits some light through very saturated swatches.
      return new THREE.Vector3(1 - c.r / peak, 1 - c.g / peak, 1 - c.b / peak).multiplyScalar(amount * day);
    };
    const low = extinction(look.skyHorizon, 1.76 * depth);
    const high = extinction(look.skyMid, 0.79);
    if (this.low.equals(low) && this.high.equals(high)) return;
    this.low.copy(low);
    this.high.copy(high);
    this.altitude = -Infinity;
  }

  update(r: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, air: AerialPerspectiveEffect, sun: THREE.Vector3) {
    if (!air.scatteringTexture) return;
    // Use the same rotation for the sky texture and the surface probe.
    // A change of bearing alone needs no render or GPU readback.
    const horizontal = Math.hypot(sun.x, sun.z);
    const angle = horizontal > 1e-8 ? Math.atan2(sun.z, sun.x) : 0;
    if (angle !== this.azimuth.value) {
      this.azimuth.value = angle;
      if (this.valid) rotateSky(this.sh, this.measured, angle);
    }
    const elevation = Math.atan2(sun.y, horizontal);
    const change = Math.abs(elevation - this.elevation);
    if (change < 1e-4 && Math.abs(this.altitude - camera.position.y) < 48) return;
    // Keep the current probe while crossing altitude intervals. A jump
    // to another time of day uses the analytical fill until the new sky arrives.
    if (change > 0.05) this.valid = false;
    this.elevation = elevation;
    this.altitude = camera.position.y;
    const revision = ++this.revision;
    const m = this.material;
    m.sunDirection.set(horizontal, sun.y, 0).transformDirection(air.worldToECEFMatrix);
    m.worldToECEFMatrix.copy(air.worldToECEFMatrix);
    m.transmittanceTexture = air.transmittanceTexture;
    m.scatteringTexture = air.scatteringTexture;
    m.irradianceTexture = air.irradianceTexture;
    m.singleMieScatteringTexture = air.singleMieScatteringTexture;
    m.higherOrderScatteringTexture = air.higherOrderScatteringTexture;
    const old = r.getRenderTarget();
    try {
      r.setRenderTarget(this.target);
      r.render(this.quad, camera);
    } finally {
      r.setRenderTarget(old);
    }
    // Keep at most one transfer in flight. The analytical sky probe is
    // available immediately on startup and during rapid changes of hour.
    if (!this.pending) {
      this.pending = true;
      r.readRenderTargetPixelsAsync(this.target, 0, 0, width, height, this.samples).then(() => {
        if (this.revision === revision) this.project();
      }).catch(() => { this.valid = false; }).finally(() => {
        this.pending = false;
        // A second update may have overtaken the transfer. Schedule a
        // fresh sample only in that case, never loop on a failed read.
        if (this.revision !== revision) this.altitude = -Infinity;
      });
    }
  }

  private project() {
    this.measured.zero();
    const v = new THREE.Vector3();
    const decode = THREE.DataUtils.fromHalfFloat;
    for (let y = 0; y < height; y++) {
      const h = (y + 0.5) / height, radius = Math.sqrt(1 - h * h);
      for (let x = 0; x < width; x++) {
        const phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
        v.set(radius * Math.cos(phi), h, radius * Math.sin(phi));
        const i = (y * width + x) * 4;
        this.colour.set(decode(this.samples[i]), decode(this.samples[i + 1]), decode(this.samples[i + 2]));
        THREE.SphericalHarmonics3.getBasisAt(v, this.basis);
        for (let j = 0; j < 9; j++) this.measured.coefficients[j].addScaledVector(this.colour, this.basis[j]);
      }
    }
    this.measured.scale(2 * Math.PI / (width * height));
    this.measured.getIrradianceAt(this.up, this.energy);
    rotateSky(this.sh, this.measured, this.azimuth.value);
    this.valid = this.energy.lengthSq() > 1e-14 && Number.isFinite(this.energy.lengthSq());
    this.energy.clampScalar(1e-9, Infinity);
  }

  // Replace the rotationally symmetric approximation of the upper sky
  // with the measured distribution. Preserve metered roof irradiance.
  apply(probe: THREE.SphericalHarmonics3) {
    if (!this.valid) return;
    probe.getIrradianceAt(this.up, this.colour);
    // A dense colour filter can remove most of a channel. Normalize
    // its shape, without changing the roof meter when the read arrives.
    this.colour.divide(this.energy).clampScalar(0, Infinity);
    for (let i = 0; i < 9; i++) probe.coefficients[i].copy(this.sh.coefficients[i]).multiply(this.colour);
  }
}
