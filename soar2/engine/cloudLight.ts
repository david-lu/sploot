import * as THREE from 'three';
import { ShaderPass } from 'postprocessing';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import { PUFF_FIELD_GLSL } from '../../soar/src/cloudHaze';
import { puffSoftness } from './cloudSoftness';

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
  uniform highp sampler3D tShape, tDetail, tCloudWash, tPuffSoft;
  uniform float skyBrushwork, textureScale, textureStrength;
  const float lowExtinction = 0.173;
  const float upperExtinction = 0.019;
  const float emptyField = 0.16;

  // Smooth maximum of two signed offsets. Only their join rounds
  // over. Away from it each lobe keeps its own slope and silhouette.
  float joinRolls(float a, float b) {
    const float width = 0.13;
    float overlap = max(width - abs(a - b), 0.);
    return max(a, b) + overlap * overlap / (4. * width);
  }

  // brush.xyz carries the stroke direction and reach in metres.
  // Its signed load in w moves both the boundary and its lighting.
  float water(vec3 p, float f, float detail, float soft, out vec4 brush) {
    brush = vec4(0.);
    if (f <= emptyField) return 0.;
    if (f > 0.90) return 1.;
    // The detail volume stores its three slopes in GBA. Undo the
    // coordinate permutation to bend both scales in world space.
    vec4 drift = textureLod(tDetail, p.zxy / 465., 0.);
    vec3 flow = drift.bag - 0.5;
    vec3 q = p + 57. * flow;
    float roll = textureLod(tShape, q / 396., 0.).r;
    vec4 curl = textureLod(tDetail, (q + 125. * (roll - 0.48) * flow) / 142., 0.);
    float shoulder = 0.50 * (roll - 0.505);
    float edge = 0.29 * (curl.r - 0.58) + 0.26 * shoulder;
    float v = f - 0.029 + (drift.r - 0.5) * 0.22 + joinRolls(shoulder, edge);
    float paint = min(1.5, skyBrushwork * textureStrength);
    if (paint > 0.) {
      vec3 s = (q + 23. * (curl.gba - 0.5) + vec3(6., 7., -9.) * (roll - 0.47)) / textureScale;
      // Cross two oblique strokes. Switch their dominance as the
      // form turns so a streak cannot run through an entire bank.
      vec3 sweep = vec3(dot(s, vec3(0.8, 0.6, 0.)), dot(s, vec3(-0.48, 0.64, 0.6)), dot(s, vec3(0.36, -0.48, 0.8)));
      float lod = 0.48 * soft + 0.40 * (1. - detail);
      float broad = textureLod(tCloudWash, sweep / 268., lod).r;
      float trace = textureLod(tCloudWash, (sweep.zxy + vec3(5., 2., 7.) * broad) / 143., lod).r;
      float wash = mix(broad, trace, smoothstep(0.23, 0.80, drift.r + flow.z)) - 0.5;
      vec3 turn = flow + 0.62 * (curl.gba - 0.5);
      float stroke = paint * wash * (1. - smoothstep(0.72, 0.90, f));
      brush = vec4(vec3(3., 3., -2.) + cross(turn, vec3(33., 0., 66.)), stroke);
      v += 0.059 * stroke;
    }
    if (detail > 0.) {
      vec3 tip = q.yzx + 9. * (curl.bag - 0.5);
      v += (textureLod(tDetail, tip / 55., 0.).r - 0.51) * 0.097 * detail;
    }
    float width = 0.038 + 0.078 * soft + 0.075 * (1. - detail);
    float centre = 0.505 + 0.040 * soft;
    return smoothstep(centre - width, centre + width, mix(v, f, smoothstep(0.61, 0.90, f)));
  }
  // Use the same extinction in the sun projection and the view march,
  // in inverse metres. The upper layer still breaks into thin sheets.
  float highExtinction(vec3 p) {
    float fold = textureLod(tDetail, p / vec3(432., 750., 510.), 0.).r;
    float fine = textureLod(tDetail, p.zxy / vec3(207., 316., 251.), 0.).r;
    return upperExtinction * exp2(2.5 * (fold - 0.55) + 1.3 * (fine - 0.55));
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

// Visibility between a receiver and the sun, in the air or on the ground.
// Short cones use the low cloud field. The projected column takes over at
// the base of the upper layer, so the same droplets never block both rays.
export const CLOUD_SUN_GLSL = /* glsl */ `
  ${CANOPY_GLSL}
  #ifndef CHARCOAL_FISH
    ${PUFF_FIELD_GLSL}
    uniform float cloudShade;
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
    if (p.y < 1100. && light.y > 0.001) {
      vec3 span = 1. / (puffMax - puffMin);
      float stepM = 34., path = 0., tau = 0.;
      for (int i = 0; i < 6; ++i) {
        vec3 q = p + ray * (path + 0.5 * stepM);
        if (q.y >= 1100.) break;
        vec3 uvw = (q - puffMin) * span;
        if (all(lessThan(abs(uvw - 0.5), vec3(0.5)))) {
          float f = textureLod(tPuff, uvw.yxz, log2(stepM / 30.)).r;
          tau += stepM * smoothstep(0.30, 0.69, f) * (1. - smoothstep(850., 1100., q.y));
        }
        path += stepM;
        stepM *= 1.8;
      }
      light *= exp(-tau * densityScale * SIGMA * vec2(1., 0.24));
    }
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
      vec4 stroke;
      float soft = textureLod(tPuffSoft, q.yxz, 0.).r;
      float amount = water(p, puff, 0., soft, stroke) * highExtinction(p) * smoothstep(1000., 1450., p.y) * stride;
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
  private readonly paint = new THREE.Vector2(-1, -1);
  private readonly softness = new THREE.Data3DTexture();
  readonly uniforms = {
    keyShape: new THREE.Uniform(0),
    tPuffSoft: new THREE.Uniform(this.softness),
    lightFrame: new THREE.Uniform(new THREE.Matrix3()),
    tCanopy: new THREE.Uniform(this.target.texture),
  };
  readonly visibility: Record<string, THREE.Uniform>;

  constructor(private readonly clouds: CloudsEffect, directionality: THREE.Uniform<number>) {
    this.uniforms.keyShape = directionality;
    this.softness.format = THREE.RedFormat;
    this.softness.minFilter = this.softness.magFilter = THREE.LinearFilter;
    this.softness.unpackAlignment = 1;
    const u = clouds.uniforms;
    this.visibility = {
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
        tCloudWash: clouds.puffSettings.tWash, skyBrushwork: u.get('skyBrushwork')!,
        textureScale: u.get('textureScale')!, textureStrength: u.get('textureStrength')!,
        tDetail: clouds.field.uniforms.tDetail, tPuff: u.get('tPuff')!,
        densityScale: u.get('densityScale')!,
        puffMin: u.get('puffMin')!, puffMax: u.get('puffMax')!,
      },
    }));
  }

  update(renderer: THREE.WebGLRenderer) {
    const sun = this.clouds.uniforms.get('sunWorld')!.value as THREE.Vector3;
    const version = (this.clouds.uniforms.get('tPuff')!.value as THREE.Texture).version;
    const u = this.clouds.uniforms;
    const paint = u.get('skyBrushwork')!.value * u.get('textureStrength')!.value;
    const scale = u.get('textureScale')!.value as number;
    const density = u.get('densityScale')!.value as number;
    if (version === this.revision && density === this.density && this.axis.distanceToSquared(sun) < 1e-10 &&
        paint === this.paint.x && scale === this.paint.y) return;
    if (version !== this.revision) {
      this.softness.dispose();
      this.softness.image = puffSoftness(this.clouds.field);
      this.softness.needsUpdate = true;
    }
    this.paint.set(paint, scale);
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
    this.softness.dispose();
    this.target.dispose();
    this.pass.dispose();
  }
}
