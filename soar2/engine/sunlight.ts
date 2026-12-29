import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute, ShaderPass } from 'postprocessing';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import { CLOUD_SUN_GLSL, PHASE_GLSL, SCATTER_LIGHT_GLSL, type CloudLight } from './cloudLight';
import { CITY_SHADOW_GLSL } from '../../soar/src/cityShadow';
import { HAZE_GLSL } from '../../soar/src/haze';
import { SEA_BASE, SEA_SIZE } from '../../soar/src/world';
import { SEA_RELIEF } from '../../soar/src/puffs';

// Three textures store prefix integrals at the same four distances. Keep
// the samples independent of screen depth so light can be reconstructed
// on either side of a moving silhouette without temporal reprojection.
const ranges = /* glsl */ `
  const vec4 ends = vec4(160., 580., 1580., 4600.);
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 sunWorld;
`;

const scatter = /* glsl */ `
  varying vec2 vUv;
  ${ranges}
  ${CITY_SHADOW_GLSL}
  ${SCATTER_LIGHT_GLSL}
  uniform bool singlePalette, seaOn;
  uniform float hazeBeta, hazeFar;
  uniform sampler2D tSea;
  uniform int hazeSamples;
  uniform vec4 cloudHazeLayer;
  uniform vec3 cloudHazePlayer;
  uniform vec2 cloudHazeRange;
  ${HAZE_GLSL}
  uniform float hazeShadowStrength;
  ${CLOUD_SUN_GLSL}
  layout(location = 1) out vec4 extinction;
  layout(location = 2) out vec4 scattered;

  vec2 directSun(vec3 p, float d, float lod) {
    if (hazeShadowStrength <= 0.) return vec2(1.);
    vec2 light = vec2(citySun(p, d));
    if (light.x > 0.) light *= cloudSun(p, sunWorld, lod);
    return mix(vec2(1.), light, hazeShadowStrength);
  }

  // Use the same bank height, player distance and density falloff as
  // the painted mist. Only droplets in the air above the deck scatter.
  float mistDensity(vec3 p) {
    float h = p.y - ${SEA_BASE.toFixed(1)};
    if (!seaOn || h < 0. || h > ${SEA_RELIEF.toFixed(1)} + cloudHazeLayer.z) return 0.;
    float top = ${SEA_RELIEF.toFixed(1)} * textureLod(tSea, p.xz / ${SEA_SIZE.toFixed(1)} + 0.5, 2.).r;
    float x = 1. - smoothstep(0., max(1., cloudHazeLayer.z), h - top);
    float far = smoothstep(cloudHazeRange.x, max(cloudHazeRange.x + 1., cloudHazeRange.y), distance(p, cloudHazePlayer));
    return mix(cloudHazeLayer.x, cloudHazeLayer.y, far) * mix(x, x*x*x, cloudHazeLayer.w);
  }

  void main() {
    vec3 view = (ccProjInv * vec4(vUv * 2. - 1., 0., 1.)).xyz;
    vec3 ray = mat3(ccViewInv) * normalize(view);
    vec3 eye = ccViewInv[3].xyz;
    float through = 1., start = 0., previous = 0.;
    vec2 lit = vec2(0.);
    int samples = 4 + hazeSamples;
    vec4 light, loss, broad;
    for (int i = 0; i < 4; ++i) {
      float end = ends[i];
      float ds = (end - start) / float(samples);
      // The projected length of one step determines the footprint on
      // the shadow map. Keep fine splits when looking along a shaft.
      vec2 footprint = (ray * lightFrame).xy * ds * vec2(textureSize(tCanopy, 0)) / vec2(19200., 12800.);
      float lod = log2(max(1., 0.37 * length(footprint)));
      float stop = min(hazeFar, end);
      float depth = hazeDepth(hazeSpan(stop, false), stop, hazeBeta, 1.);
      float air = min(0.0013, max(0., depth - previous) / (end - start));
      previous = depth;
      for (int j = 0; j < samples; ++j) {
        float d = start + (float(j) + 0.5) * ds;
        vec3 p = eye + ray * d;
        float density = air * exp(-max(p.y, 0.) * hazeHeightRate);
        density *= exp(-max(0., p.y - 620.) / 760.);
        float tau = ds * (density + 0.33 * mistDensity(p)) * (1. - smoothstep(0.9 * hazeFar, hazeFar, d));
        if (tau <= 0.) continue;
        float stepT = exp(-tau);
        lit += through * (1. - stepT) * directSun(p, d, lod);
        through *= stepT;
      }
      light[i] = lit.x;
      broad[i] = lit.y;
      loss[i] = 1. - through;
      start = end;
    }
    gl_FragColor = light;
    extinction = loss;
    scattered = broad;
  }
`;

const resolve = /* glsl */ `
  ${ranges}
  uniform vec3 hazeBeam, hazeFill, hazeBelow;
  uniform vec4 paintAmount;
  uniform vec2 paintSunShape;
  uniform float hazeExposure, inCloud;
  uniform sampler2D tCloudDist, tSunlight, tExtinction, tScattered;
  uniform bool luminous;
  const vec3 luma = vec3(0.2126, 0.7152, 0.0722);

  vec4 column(float d) {
    vec4 starts = vec4(0., ends.xyz);
    vec4 w = clamp((d - starts) / (ends - starts), 0., 1.);
    return w - vec4(w.yzw, 0.);
  }

  ${PHASE_GLSL}

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 result) {
    vec3 view = (ccProjInv * vec4(uv * 2. - 1., 0., 1.)).xyz;
    vec3 ray = mat3(ccViewInv) * normalize(view);
    float wall = depth >= 1. ? 60000. : -getViewZ(depth) * length(view);
    vec4 cloud = textureLod(tCloudDist, uv, 0.);
    float front = cloud.x / max(cloud.w, 0.001);
    float cover = cloud.w * smoothstep(-max(1., cloud.y), max(1., cloud.y), wall - front);
    vec3 c = inputColor.rgb;
    vec4 w = mix(column(wall), column(min(wall, front)), cover);
    float loss = dot(w, textureLod(tExtinction, uv, 0.));
    float light = dot(w, textureLod(tSunlight, uv, 0.));
    float broad = dot(w, textureLod(tScattered, uv, 0.));
    float mu = clamp(dot(ray, sunWorld), -1., 1.);
    // The cloud integral already includes forward scattering. Only the
    // unscattered light from the solar disc reaches the clear fraction.
    float aperture = depth >= 1. ? 1. - cover : 0.;
    float halo = aperture * smoothstep(0., 0.01, paintSunShape.x) * paintAmount.w * paintSunShape.y;
    float scatter = 0.59 * phase(mu, 0.68) + 0.16 * phase(mu, 0.87)
      + 0.065 * phase(mu, 0.946) * halo;
    float day = smoothstep(0., 0.27, dot(hazeBeam, luma));
    float amount = (luminous ? 1.18 : 0.90) * (1. - inCloud) * day;
    // The narrow lobe sees the actual gaps in the bank. Light that has
    // already scattered in the cloud has a much wider angular response.
    // Use the unoccluded fraction of the column as a smooth estimate of
    // how much of the narrow, coherent lobe survives along the view ray.
    vec3 diffuse = mix(hazeBelow, hazeFill, 0.5 + 0.5 * ray.y);
    float low = (1. - smoothstep(0.42, 0.88, sunWorld.y)) / (1. + 17. * ray.y * ray.y);
    float visibility = clamp(light / max(loss, 0.0001), 0., 1.);
    float shafts = visibility * visibility * (1.70 * scatter + 0.87 * low * phase(mu, 0.43)) * light;
    // Bound the angular peak before bloom. Keep the disc on the sky.
    shafts /= 1. + 0.05 * shafts;
    float aureole = (0.11 + 0.13 * low) * phase(mu, 0.31) * broad;
    // Molecular scattering has a broad, symmetric phase. Light returned
    // by the surrounding sky still fills the shadowed part of the column.
    float rayleigh = 0.75 * (1. + mu * mu);
    float wide = aureole + 0.14 * rayleigh * broad + 0.10 * low * loss;
    float ambient = (0.22 + 0.09 * low + 0.05 * (1. - visibility)) * loss;
    vec3 radiance = (diffuse * ambient + hazeBeam * (shafts + wide)) / hazeExposure;
    // Scale optical depth, keeping transmittance positive. The underlying
    // aerial perspective already contains sky radiance. Preserve more of
    // it in thick mist to avoid extinguishing the horizon a second time.
    float transmittance = pow(max(0.0001, 1. - 0.97 * loss), amount);
    float overlap = 0.51 * (1. - exp(-2. * loss));
    c = c * mix(transmittance, 1., overlap) + radiance * amount;
    result = vec4(c, inputColor.a);
  }
`;

export class Sunlight extends Effect {
  private readonly pass: ShaderPass;
  private readonly shafts: THREE.WebGLRenderTarget;

  constructor(clouds: CloudsEffect, luminous: THREE.Uniform<boolean>, canopy: CloudLight) {
    const shafts = new THREE.WebGLRenderTarget(1, 1, { count: 3, type: THREE.HalfFloatType, depthBuffer: false });
    const use = (...names: string[]) => Object.fromEntries(names.map(name => [name, clouds.uniforms.get(name)!]));
    const view = use('ccProjInv', 'ccViewInv', 'sunWorld');
    super('Sunlight', resolve, {
      attributes: EffectAttribute.DEPTH, blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>(Object.entries({
        ...view,
        ...use('paintAmount', 'paintSunShape', 'hazeBeam', 'hazeFill', 'hazeBelow', 'hazeExposure', 'inCloud', 'tCloudDist'),
        luminous, tSunlight: new THREE.Uniform(shafts.textures[0]), tExtinction: new THREE.Uniform(shafts.textures[1]),
        tScattered: new THREE.Uniform(shafts.textures[2]),
      })),
    });
    this.shafts = shafts;
    this.pass = new ShaderPass(new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: scatter,
      uniforms: {
        ...canopy.uniforms, ...view, ...clouds.haze.uniforms,
        ...use('tCityWide', 'cityWideOn', 'cityWideMatrix', 'cityWideBias', 'tCityBaked', 'cityBakedOn',
          'cityBakedMatrix', 'cityBakedRange', 'cityBakedBias', 'cloudHazeLayer', 'cloudHazeRange', 'cloudHazePlayer',
          'hazeBeta', 'hazeFar', 'hazeShadowStrength', 'seaOn', 'tSea', 'hazeSamples', 'cloudShade', 'tPuff', 'puffMin', 'puffMax', 'densityScale'),
      },
    }));
  }

  override setSize(width: number, height: number) {
    this.shafts.setSize(Math.ceil(width / 4), Math.ceil(height / 4));
  }

  override update(renderer: THREE.WebGLRenderer) {
    this.pass.render(renderer, null, this.shafts);
  }

  override dispose() {
    this.pass.dispose();
    this.shafts.dispose();
    super.dispose();
  }
}
