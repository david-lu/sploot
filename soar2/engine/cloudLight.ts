import * as THREE from 'three';
import { ShaderPass } from 'postprocessing';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import { PUFF_FIELD_GLSL } from '../../soar/src/cloudHaze';
import { puffSoftness } from './cloudSoftness';
import { optimized } from '../../soar/src/optimizations';
import { SUN_WALK_GLSL, SunVolume } from './sunVolume';

// Both the suspended haze and droplets scatter the same directional
// light. Near towers use the live shadow map and far ones use the cache.
export const SCATTER_LIGHT_GLSL = /* glsl */ `
  uniform highp sampler2DShadow tCityWide;
  uniform bool cityWideOn;
  uniform mat4 cityWideMatrix;
  uniform float cityWideBias;
  float citySun(vec3 p, float d) {
    vec3 q = (cityWideMatrix * vec4(p, 1.)).xyz;
    float edge = max(abs(q.x - 0.5), abs(q.y - 0.5));
    float local = cityWideOn && q.z > 0. && q.z < 1. ? 1. - smoothstep(0.38, 0.49, edge) : 0.;
    float sun = local < 1. ? 1. - bakedCover(p, d) : 1.;
    if (local > 0.) sun = mix(sun, texture(tCityWide, vec3(q.xy, q.z + cityWideBias)), local);
    return sun;
  }
`;

export const PHASE_GLSL = /* glsl */ `
  // Henyey-Greenstein, normalized to unit mean over the sphere.
  float phase(float mu, float g) {
    float f = 1. + g*g - 2.*g*mu;
    return (1. - g*g) / (f * sqrt(f));
  }
`;

export const DROPLETS_GLSL = /* glsl */ `
  uniform highp sampler3D tShape, tDetail, tPuffSoft;
  const float lowExtinction = 0.173;
  const float upperExtinction = 0.018;
  // Only the continuous wet shoulder reaches beyond the dense core.
  const float emptyField = 0.26;

  // The dense lower deck has taller, more strongly wind-sheared
  // heads. The smaller tips drift with their parent on both levels.
  vec4 eddy(vec3 p, float growth, float lowDeck, out float pull) {
    vec4 drift = textureLod(tDetail, p.zxy / mix(vec3(610.), vec3(594., 644., 794.), lowDeck), 0.);
    vec3 q = p + 58. * (drift.bag - 0.5);
    float lean = mix(0.23, 0.45, lowDeck);
    q.x -= lean * q.y;
    vec4 rise = textureLod(tShape,
      q / mix(vec3(584., 461., 692.), vec3(437., 921., 476.), lowDeck), 0.) - vec4(0.465, vec3(128. / 255.));
    vec4 tip = textureLod(tShape,
      q.zxy / mix(vec3(171., 201., 159.), vec3(201., 209., 174.), lowDeck)
      + 0.084 * drift.gba, 0.) - vec4(0.465, vec3(128. / 255.));
    float split = smoothstep(-0.18, 0.16, 0.22 * rise.r + drift.r - 0.5);
    float bite = mix(0.52, 1.0, split);
    vec4 dab;
    dab.r = (0.24 * rise.r + 0.128 * bite * tip.r + 0.24 * (drift.r - 0.50)) * growth;
    // The dab slopes point outwards and the drift gradient points in.
    // Undo the zxy permutation and the shear before lighting the lip.
    dab.gba = (rise.gba + 0.64 * bite * tip.bag - 0.52 * (drift.bag - 0.5)) * growth;
    dab.b -= lean * dab.g;
    pull = 3.4 * (drift.r - 0.5) - 1.1 * rise.r;
    return dab;
  }

  float eddyGrowth(float f, float soft) {
    return smoothstep(0.16, 0.34, f) * (1. - 0.45 * soft) * (1. - smoothstep(0.58, 0.82, f));
  }

  vec4 eddies(vec3 p, float growth, out float pull) {
    if (p.y <= 286.) return eddy(p, growth, 1., pull);
    if (p.y >= 493.) return eddy(p, growth, 0., pull);
    float a, b;
    float w = smoothstep(286., 493., p.y);
    vec4 lowDab = eddy(p, growth, 1., a);
    vec4 highDab = eddy(p, growth, 0., b);
    pull = mix(a, b, w);
    return mix(lowDab, highDab, w);
  }

  // The boundary once its displacement is known.
  float wetEdge(vec3 p, float f, float detail, float soft, float pull, vec4 dab, out vec2 mark) {
    float v = f + dab.r;
    float wet = smoothstep(-0.39, 0.37, pull + 0.64 * (soft - 0.34));
    float width = mix(0.022, 0.154, wet) + 0.028 * soft + 0.038 * (1. - detail);
    float centre = 0.534 + 0.023 * soft + 0.043 * wet;

    // The small end of the brush breaks the dry lip. Keep its footprint
    // in metres and let the distant wash take over before it sparkles.
    float dry = (1. - wet) * detail;
    if (dry > 0. && abs(v - centre) < width + 0.065) {
      vec3 tip = vec3(p.x - 0.35 * p.y, p.y + 3. * pull, p.z);
      float bristles = textureLod(tShape, tip / vec3(109., 153., 116.), 0.).r;
      v += 0.112 * dry * (bristles - 0.465);
    }
    float core = smoothstep(centre - width, centre + width, v);
    core *= smoothstep(emptyField, 0.35, f);
    // Grow the wash from the same displaced surface for a continuous rim.
    float wash = smoothstep(0.30, 0.59, v) * smoothstep(emptyField, 0.39, f);
    float rho = core + (1. - core) * 0.31 * wet * wash;
    mark = vec2(pull, 1. - wet);
    return rho;
  }

  // Shape the boundary in world metres for both the view and the city
  // shadow. Brush pressure in the colour pass never changes the density.
  float water(vec3 p, float f, float detail, float soft, out vec2 mark, out vec4 dab) {
    dab = vec4(0.);
    mark = vec2(0.);
    if (f <= emptyField) return 0.;
    if (f >= 0.82) return 1.;
    float pull;
    // Fade the two displacements, never their sampling coordinates.
    // Changing pitch with height would stretch the field far from the
    // origin. Only a head that crosses this band needs both profiles.
    dab = eddies(p, eddyGrowth(f, soft), pull);
    return wetEdge(p, f, detail, soft, pull, dab, mark);
  }

  // Let the undersides of high clouds turn into thin travelling
  // veils. Height is relative to the parent bank, in units of 354 m.
  // Reuse the same cutoff in the view ray and the sun projection.
  float veil(vec3 p, float height, float rise, out float base) {
    float above = height - 0.475;
    float upper = smoothstep(900., 1400., p.y);
    base = upper * (1. - smoothstep(0.04, 0.37, above));
    if (upper <= 0.) return 1.;
    float drift = textureLod(tDetail, p / vec3(1210., 2040., 1340.), 0.).r;
    float shelf = above + 0.86 * (drift - 0.5) + 0.33 * rise;
    return mix(1., smoothstep(-0.14, 0.14, shelf), upper);
  }

  // Use the same extinction in the sun projection and the view march,
  // in inverse metres. The upper layer still breaks into thin sheets.
  float highExtinction(vec3 p) {
    float fold = textureLod(tDetail, p / vec3(432., 750., 510.), 0.).r;
    return upperExtinction * exp2(2.45 * (fold - 0.55));
  }
`;

export const CANOPY_GLSL = /* glsl */ `
  uniform sampler2D tCanopy;
  uniform float keyShape;
  uniform mat3 lightFrame;
  // R follows the narrow beam. G includes light scattered through small
  // angles, which can still light a surface but cannot form a sharp ray.
  vec2 canopyTransmission(vec3 p, float lod) {
    vec2 uv = (p * lightFrame).xy / vec2(19200., 12800.) + 0.5;
    vec3 bank = textureLod(tCanopy, uv, lod).rgb;
    float above = smoothstep(0., 220., 1000. * bank.b / max(bank.r, 0.001) - p.y);
    float fade = 1. - smoothstep(0.44, 0.5, max(abs(uv.x - 0.5), abs(uv.y - 0.5)));
    return 1. - bank.rg * (above * fade);
  }
  // Alpha is a second projection, looking straight up. Filter a broad
  // footprint for ambient light. It stays put as the sun travels.
  float skyObstruction(vec3 p) {
    vec2 uv = p.xz / 19200. + 0.5;
    float fade = 1. - smoothstep(0.42, 0.5, max(abs(uv.x - 0.5), abs(uv.y - 0.5)));
    float cover = textureLod(tCanopy, uv, 6.3).a;
    return cover * fade * (1. - smoothstep(950., 2500., p.y));
  }
`;

/** Put this before CLOUD_SUN_GLSL, and recompile when the switch changes. */
export const sunVolumeDefine = () => optimized('sunVolume') ? '#define SUN_VOLUME\n' : '';

// Visibility between a receiver and the sun, in the air or on the ground.
// Short cones use the low cloud field. The projected column takes over at
// the base of the upper layer, so the same droplets never block both rays.
export const CLOUD_SUN_GLSL = /* glsl */ `
  ${CANOPY_GLSL}
  #ifndef CHARCOAL_FISH
    ${PUFF_FIELD_GLSL}
    uniform float cloudShade;
  #endif
  #ifdef SUN_VOLUME
    uniform highp sampler3D tSunVolume;
    uniform vec3 sunVolumeMin, sunVolumeScale;
  #else
    ${SUN_WALK_GLSL}
  #endif
  float cloudSky(vec3 p, float elevation) {
    // Cloud cover replaces part of the open hemisphere with a diffuse
    // emitter. Twilight already includes the glowing deck.
    float day = smoothstep(-0.02, 0.13, elevation);
    return 1. - 0.64 * day * cloudShade * skyObstruction(p);
  }
  vec2 cloudSun(vec3 p, vec3 ray, float lod) {
    if (cloudShade <= 0. || densityScale <= 0.) return vec2(1.);
    vec2 light = canopyTransmission(p, lod);
    #ifdef SUN_VOLUME
      if (p.y < 1100.)
        light *= textureLod(tSunVolume, (p.xzy - sunVolumeMin) * sunVolumeScale, 0.).rg;
    #else
      if (p.y < 1100. && light.y > 0.001) light *= sunWalk(p, ray);
    #endif
    return mix(vec2(1.), light, cloudShade);
  }
`;

// The upper banks are several kilometres from the low ones. Project their
// optical depth once per sun position. Sampling the same columns from all
// points in the air keeps the shafts attached to the gaps between billows.
const project = /* glsl */ `
  varying vec2 vUv;
  uniform mat3 lightFrame;
  ${DROPLETS_GLSL}
  ${PUFF_FIELD_GLSL}

  float overhead() {
    vec2 uv = ((vUv - 0.5) * 19200. - puffMin.xz) / (puffMax.xz - puffMin.xz);
    if (any(greaterThan(abs(uv - 0.5), vec2(0.5)))) return 0.;
    float ds = (puffMax.y - 1000.) / 20.;
    float depth = 0.;
    for (int i = 0; i < 20; ++i) {
      float h = 1000. + (float(i) + 0.5) * ds;
      float v = (h - puffMin.y) / (puffMax.y - puffMin.y);
      float f = textureLod(tPuff, vec3(v, uv), 1.).r;
      depth += smoothstep(0.30, 0.69, f);
    }
    return 1. - exp(-0.37 * upperExtinction * densityScale * ds * depth);
  }

  void main() {
    vec3 base = lightFrame * vec3((vUv - 0.5) * vec2(19200., 12800.), 0.);
    vec3 sun = lightFrame[2];
    vec3 low = puffMin;
    low.y = max(low.y, 1000.);
    if (low.y >= puffMax.y) { gl_FragColor = vec4(0.); return; }
    float cover = overhead();
    // Clip the light column to the upper cloud field. At grazing angles
    // it can cross the whole map long before reaching the top.
    vec3 inv = 1. / mix(sun, vec3(0.000001), lessThan(abs(sun), vec3(0.000001)));
    vec3 a = (low - base) * inv, b = (puffMax - base) * inv;
    vec3 first = min(a, b), last = max(a, b);
    float start = max(first.x, max(first.y, first.z));
    float end = min(last.x, min(last.y, last.z));
    float tau = 0., moment = 0.;
    if (end <= start) { gl_FragColor = vec4(0., 0., 0., cover); return; }
    int steps = int(clamp(ceil((end - start) / 53.), 1., 256.));
    float stride = (end - start) / float(steps);
    for (int i = 0; i < steps; ++i) {
      float d = start + (float(i) + 0.5) * stride;
      vec3 p = base + sun * d;
      vec3 q = (p - puffMin) / (puffMax - puffMin);
      float puff = textureLod(tPuff, q.yxz, 0.).r;
      if (puff <= emptyField) continue;
      vec2 region = textureLod(tPuffSoft, q.yxz, 0.).rg;
      float soft = region.r;
      vec2 unused;
      vec4 dab;
      float amount = water(p, puff, 0., soft, unused, dab) * highExtinction(p) * smoothstep(1000., 1450., p.y) * stride;
      float baseVeil;
      amount *= veil(p, region.g, dab.r, baseVeil);
      tau += amount;
      moment += amount * p.y;
    }
    // Exponentiate before filtering. Both cones collect forward scatter:
    // the narrow one keeps the shafts, the wider one lights surfaces.
    vec2 opacity = 1. - exp(-densityScale * tau * vec2(0.39, 0.039));
    float height = moment * 0.001 / max(tau, 0.001);
    gl_FragColor = vec4(opacity, height * opacity.x, cover);
  }
`;

export class CloudLight {
  private readonly target = new THREE.WebGLRenderTarget(1152, 768, {
    minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true,
    type: THREE.HalfFloatType, depthBuffer: false,
  });
  private readonly pass: ShaderPass;
  private readonly axis = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private revision = -1;
  private density = -1;
  private readonly softness = new THREE.Data3DTexture();
  private readonly sunVolume: SunVolume;
  readonly uniforms = {
    keyShape: new THREE.Uniform(0),
    tPuffSoft: new THREE.Uniform(this.softness),
    lightFrame: new THREE.Uniform(new THREE.Matrix3()),
    tCanopy: new THREE.Uniform(this.target.texture),
  };
  readonly visibility: Record<string, THREE.Uniform>;

  constructor(private readonly clouds: CloudsEffect, directionality: THREE.Uniform<number>) {
    this.uniforms.keyShape = directionality;
    this.softness.format = THREE.RGFormat;
    this.softness.minFilter = this.softness.magFilter = THREE.LinearFilter;
    this.softness.unpackAlignment = 1;
    const u = clouds.uniforms;
    this.sunVolume = new SunVolume(clouds);
    this.visibility = {
      ...this.sunVolume.uniforms,
      keyShape: directionality,
      lightFrame: this.uniforms.lightFrame, tCanopy: this.uniforms.tCanopy,
      tPuff: u.get('tPuff')!, densityScale: u.get('densityScale')!,
      puffMin: u.get('puffMin')!, puffMax: u.get('puffMax')!,
      cloudShade: u.get('cloudShade')!, beamDirection: u.get('sunWorld')!,
    };
    this.pass = new ShaderPass(new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: project,
      uniforms: {
        lightFrame: this.uniforms.lightFrame, tPuffSoft: this.uniforms.tPuffSoft, tShape: clouds.field.uniforms.tShape,
        tDetail: clouds.field.uniforms.tDetail, tPuff: u.get('tPuff')!,
        densityScale: u.get('densityScale')!,
        puffMin: u.get('puffMin')!, puffMax: u.get('puffMax')!,
      },
    }));
  }

  update(renderer: THREE.WebGLRenderer) {
    if (optimized('sunVolume')) this.sunVolume.update(renderer);
    const sun = this.clouds.uniforms.get('sunWorld')!.value as THREE.Vector3;
    const version = (this.clouds.uniforms.get('tPuff')!.value as THREE.Texture).version;
    const u = this.clouds.uniforms;
    const density = u.get('densityScale')!.value as number;
    if (version === this.revision && density === this.density && this.axis.distanceToSquared(sun) < 1e-10) return;
    if (version !== this.revision) {
      this.softness.dispose();
      this.softness.image = puffSoftness(this.clouds.field);
      this.softness.needsUpdate = true;
    }
    this.revision = version;
    this.density = density;
    this.axis.copy(sun);
    const side = this.side.set(sun.z, 0, -sun.x);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const up = this.up.crossVectors(sun, side);
    this.uniforms.lightFrame.value.set(
      side.x, up.x, sun.x,
      side.y, up.y, sun.y,
      side.z, up.z, sun.z,
    );
    this.pass.render(renderer, null, this.target);
  }

  dispose() {
    this.sunVolume.dispose();
    this.softness.dispose();
    this.target.dispose();
    this.pass.dispose();
  }
}
