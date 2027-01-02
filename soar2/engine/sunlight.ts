import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute, ShaderPass } from 'postprocessing';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import { CLOUD_SUN_GLSL, PHASE_GLSL, SCATTER_LIGHT_GLSL, type CloudLight } from './cloudLight';
import { CITY_SHADOW_GLSL } from '../../soar/src/cityShadow';
import { AIR_COLUMN_GLSL } from '../../soar/src/hazeLighting';
import { HAZE_GLSL, UPPER_HAZE_GLSL } from '../../soar/src/haze';
import { optimized } from '../../soar/src/optimizations';
import { DISTANCE_FADE_GLSL } from '../../soar/src/paintsky';
import { SEA_BASE, SEA_SIZE } from '../../soar/src/world';
import { SEA_RELIEF } from '../../soar/src/puffs';
import type { Look } from '../../soar/src/looks';
import { pigment } from './pigment';

// Three textures store prefix integrals at the same four distances. Keep
// the samples independent of screen depth so light can be reconstructed
// on either side of a moving silhouette without temporal reprojection.
const ranges = /* glsl */ `
  ${AIR_COLUMN_GLSL}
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
    // Both shadow maps are orthographic. Project the view ray once, including
    // its depth slope so each comparison starts in shadow only past the caster.
    vec3 liveEye = (cityWideMatrix * vec4(eye, 1.)).xyz;
    vec3 bakedEye = (cityBakedMatrix * vec4(eye, 1.)).xyz;
    vec3 liveRay = mat3(cityWideMatrix) * ray;
    vec3 bakedRay = mat3(cityBakedMatrix) * ray;
    float through = 1., start = 0., previous = 0.;
    vec2 lit = vec2(0.);
    int samples = 4 + hazeSamples;
    vec4 light, loss, broad;
    for (int i = 0; i < 4; ++i) {
      float end = airEnds[i];
      float ds = (end - start) / float(samples);
      // Box filter along the segment's projection on the city maps. Keep
      // the near steps intact and limit wider gaps to 42 m (eight taps
      // across a 302 m step). Density and cloud light still run once.
      int taps = int(ceil(ds / 42.));
      float spacing = ds / float(taps);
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
        vec2 beam = vec2(1.);
        if (hazeShadowStrength > 0.) {
          float sun = 0.;
          for (int k = 0; k < taps; ++k) {
            float t = d + (float(k) + 0.5) * spacing - 0.5 * ds;
            sun += citySunAt(liveEye + t * liveRay, bakedEye + t * bakedRay, t);
          }
          vec2 light = vec2(sun / float(taps));
          if (sun > 0.) light *= cloudSun(p, sunWorld, lod);
          beam = mix(beam, light, hazeShadowStrength);
        }
        lit += through * (1. - stepT) * beam;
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

// The light a column of lit air adds to whatever stands behind it, and what
// it takes away. Linear in that colour, so a table of columns can hold it.
// Needs HAZE uniforms, sunWorld, ccProjInv, paint uniforms and skyBrushwork.
export const SHAFT_LIGHT_GLSL = /* glsl */ `
  #ifndef SHAFT_TEXEL
    #define SHAFT_TEXEL texelSize.y
  #endif
  uniform sampler2D tShaftPaint;
  uniform mat3 lightFrame;
  uniform bool luminous;
  uniform float keyShape;
  uniform vec3 lowSky, skyTint, sunTint, highSky;
  const vec3 luma = vec3(0.2126, 0.7152, 0.0722);

  ${PHASE_GLSL}

  // Fan the long side of the brush away from the sun. Its angle is
  // fixed in the light frame, so the marks stay on a shaft during a pan.
  // The integer wrap and explicit mip keep the seam and solar pole quiet.
  float shaftPaint(vec3 ray, float visibility, float light, float paint) {
    float edge = 4. * visibility * (1. - visibility);
    float load = paint * edge * smoothstep(0.0003, 0.006, light);
    if (load <= 0.) return 0.;
    vec3 pole = ray * lightFrame;
    float radius = length(pole.xy);
    if (radius < 0.04 || pole.z <= 0.) return 0.;
    float bearing = atan(pole.y, pole.x) / 6.2831853;
    vec2 fan = vec2(0.92 * length(ray - sunWorld), 3. * bearing);
    float lod = log2(max(2.4, 1024. * SHAFT_TEXEL * abs(ccProjInv[1][1]) / radius));
    vec4 daub = textureLod(tShaftPaint, fan, lod) - 0.502;
    float ink = clamp(dot(daub.rba, vec3(1.95, 0.84, 0.73)), -1., 1.);
    return load * smoothstep(0.04, 0.18, radius) * smoothstep(0., 0.57, pole.z) * ink;
  }

  vec3 shaftAir(vec3 c, vec3 ray, float wall, float fade, float cover, float mist, float light, float loss, float broad) {
    float mu = clamp(dot(ray, sunWorld), -1., 1.);
    // The cloud integral already includes forward scattering. Only the
    // unscattered light from the solar disc reaches the clear fraction.
    float aperture = fade * (1. - cover) + mist * cover;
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
    // Short illuminated segments in a dark column still catch the key.
    // Keep them in proportion to the measured integral, including at
    // the edges of the projected openings. A fully blocked ray stays dark.
    float focus = mix(visibility, 1., keyShape * 0.18);
    float shafts = visibility * focus * (1.70 * scatter + 0.87 * low * phase(mu, 0.43)) * light;
    // Retain a soft penumbra at the opening, with a more decisive
    // separation from the unlit column. Keep the ambient fill intact.
    float paint = min(1., 1.5 * skyBrushwork);
    // A beam grazing the horizon has a much longer path through
    // the mist. Ease the gain on open rays to keep the red half-tones.
    float gain = mix(0.51, 0.78, smoothstep(0.05, 0.155, sunWorld.y));
    // Keep the open sky smooth. A shaft can carry brush marks only
    // over the fraction of the pixel covered by a cloud or surface.
    float stroke = shaftPaint(ray, visibility, light, paint * (1. - aperture)) * 0.48 * (1. - 0.18 * cover);
    float opening = visibility + 0.22 * stroke;
    shafts *= 1. + paint * (gain * smoothstep(0.22, 0.86, opening) - 0.37)
      + 0.42 * stroke;
    // A long path through twilight haze scatters light more than
    // once. Away from the disc, a narrow tower should still shadow
    // the direct beam without cutting a stripe through the whole sky.
    float afterglow = 0.;
    if (sunWorld.y < 0.29) {
      float grazing = 1. - smoothstep(0.05, 0.29, sunWorld.y);
      float scatterWeight = 0.97 * grazing * smoothstep(-0.50, 0.22, ray.y);
      float beamCore = 0.004 / (1. + 0.004 - mu);
      shafts *= 1. - scatterWeight * (1. - 0.60 * beamCore);
      afterglow = 0.45 * scatterWeight * (0.82 * loss + 0.18 * broad) * phase(mu, 0.56);
    }
    // Bound the angular peak before bloom. Keep the disc on the sky.
    shafts /= 1. + 0.05 * shafts;
    float aureole = (0.11 + 0.13 * low) * phase(mu, 0.31) * broad;
    // Molecular scattering has a broad, symmetric phase. Light returned
    // by the surrounding sky still fills the shadowed part of the column.
    float rayleigh = 0.75 * (1. + mu * mu);
    float wide = aureole + 0.14 * rayleigh * broad + 0.10 * low * loss + afterglow;
    float ambient = (0.22 + 0.09 * low + 0.05 * (1. - visibility)) * loss;
    // Looking away from the sun, the hazed stone already carries
    // much of the sky return. Count less of that broad light a second
    // time on the middle row of towers. Fade back to the full horizon
    // through the far rows, and to the full mist over a covered wall.
    float separation = day * (0.74 + 0.26 * smoothstep(0.44, 0.76, sunWorld.y))
      * (1. - smoothstep(0.05, 0.93, mu));
    float middle = smoothstep(120., 790., wall) * (1. - smoothstep(1660., 4100., wall));
    float stone = separation * middle * paint * (1. - cover) * (1. - fade);
    vec3 fill = (diffuse * ambient + hazeBeam * wide) * (1. - 0.72 * stone);
    vec3 radiance = (fill + hazeBeam * shafts) / hazeExposure;
    // Scale optical depth, keeping transmittance positive. The underlying
    // aerial perspective already contains sky radiance. Preserve more of
    // it in thick mist to avoid extinguishing the horizon a second time.
    float transmittance = pow(max(0.0001, 1. - 0.97 * loss), amount);
    float overlap = 0.51 * (1. - exp(-2. * loss)) * (1. - stone);
    c = c * mix(transmittance, 1., overlap) + radiance * amount;
    // At a warm horizon, long paths catch the colour of the low sun.
    // The broad glow follows its bearing. Across the sky a cooler layer
    // of backscatter meets it. Use only the selected light and sky colours.
    float warm = smoothstep(0.19, 0.67, lowSky.r - lowSky.b);
    float dusk = warm * smoothstep(0.04, 0.24, sunWorld.y) * (1. - smoothstep(0.41, 0.68, sunWorld.y));
    if (dusk > 0. && !paintSingle) {
      float az = dot(ray.xz, sunWorld.xz) / max(0.2, length(ray.xz) * length(sunWorld.xz));
      float facing = smoothstep(-0.53, 1., az);
      float h = ray.y;
      float belt = exp(-38. * (h - 0.025) * (h - 0.025));
      float shoulder = exp(-26. * (h - 0.24) * (h - 0.24));
      float above = smoothstep(0.085, 0.39, h);
      vec3 gold = mix(lowSky, sunTint, 0.98 * facing);
      vec3 rose = mix(skyTint * skyTint, highSky, above);
      // Attenuate the short wavelengths on the long path. At higher
      // elevations let the sky's blue through the warm mist again.
      float weight = dusk * amount * keyShape;
      vec3 filterSky = lowSky * lowSky;
      vec3 absorb = belt * facing * (1. - filterSky) * vec3(0.08, 0.11, 0.50)
                  + above * facing * (1. - highSky) * vec3(0.86, 0.31, 0.);
      c *= exp(-absorb * aperture * weight);
      // In-scattering over distant stone builds up with the lit air
      // column. Behind a cloud only the unoccluded sky contributes.
      float reach = aperture + (1. - aperture) * broad * 0.48;
      vec3 veil = gold * gold * (belt * (0.47 + 0.52 * facing))
                + rose * (shoulder * (0.60 - 0.44 * facing));
      // In the upper air the skylight is cooler. Let a little of it
      // return through haze on the shaded stone and on the cloud deck.
      float skyPath = aperture * above + 0.18 * (1. - aperture) * loss;
      c += (veil * reach + highSky * (0.52 * skyPath)) * (weight / hazeExposure);
    }
    return c;
  }
`;

const resolve = /* glsl */ `
  ${ranges}
  ${UPPER_HAZE_GLSL}
  uniform vec3 hazeBeam, hazeFill, hazeBelow;
  uniform vec4 paintAmount;
  uniform vec2 paintSunShape;
  uniform float hazeExposure, hazeFar, inCloud;
  ${DISTANCE_FADE_GLSL}
  uniform sampler2D tCloudDist, tSunlight, tExtinction, tScattered;
  uniform float skyBrushwork;
  uniform bool paintSingle;
  ${SHAFT_LIGHT_GLSL}

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 result) {
    vec3 view = (ccProjInv * vec4(uv * 2. - 1., 0., 1.)).xyz;
    vec3 ray = mat3(ccViewInv) * normalize(view);
    float wall = depth >= 1. ? 60000. : -getViewZ(depth) * length(view);
    // Depth still contains the wall after the city has faded away.
    // Open the full column of air with the very same distance curve.
    float fade = distanceFade(wall);
    vec4 cloud = textureLod(tCloudDist, uv, 0.);
    float front = cloud.x / max(cloud.w, 0.001);
    float contact = smoothstep(-max(1., cloud.y), max(1., cloud.y), wall - front);
    float cover = cloud.w * (1. - distanceFade(front)) * mix(contact, 1., fade);
    // The shaft grid omits upper mist. As it hides a bank, approach
    // the open-sky column without revealing walls behind the cloud.
    float mist = 0.;
    if (cover > 0. && upperHaze.y > 0.)
      mist = 1. - exp(-upperHazePath(ccViewInv[3].y, ray.y, front).x);
    vec4 column = mix(airWeights(wall), airWeights(airEnds.w), fade);
    vec4 bank = mix(airWeights(min(wall, front)), airWeights(front), fade);
    vec4 w = mix(column, mix(bank, airWeights(airEnds.w), mist), cover);
    float loss = dot(w, textureLod(tExtinction, uv, 0.));
    float light = dot(w, textureLod(tSunlight, uv, 0.));
    float broad = dot(w, textureLod(tScattered, uv, 0.));
    vec3 c = shaftAir(inputColor.rgb, ray, wall, fade, cover, mist, light, loss, broad);
    result = vec4(c, inputColor.a);
  }
`;

export class Sunlight extends Effect {
  private readonly pass: ShaderPass;
  private readonly shafts: THREE.WebGLRenderTarget;

  setPalette(look: Look) {
    this.uniforms.get('lowSky')!.value.set(look.skyHorizon);
    this.uniforms.get('highSky')!.value.set(look.skyMid);
    this.uniforms.get('skyTint')!.value.set(look.skyTint);
    this.uniforms.get('sunTint')!.value.set(look.lightColour);
  }

  constructor(clouds: CloudsEffect, luminous: THREE.Uniform<boolean>, canopy: CloudLight) {
    const shafts = new THREE.WebGLRenderTarget(1, 1, { count: 3, type: THREE.HalfFloatType, depthBuffer: false });
    const use = (...names: string[]) => Object.fromEntries(names.map(name => [name, clouds.uniforms.get(name)!]));
    const view = use('ccProjInv', 'ccViewInv', 'sunWorld');
    super('Sunlight', resolve, {
      attributes: EffectAttribute.DEPTH, blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>(Object.entries({
        ...view,
        skyBrushwork: clouds.uniforms.get('skyBrushwork')!, tShaftPaint: new THREE.Uniform(pigment()),
        ...use('paintAmount', 'paintSunShape', 'paintSingle', 'hazeBeam', 'hazeFill', 'hazeBelow', 'hazeExposure',
          'hazeFar', 'inCloud', 'tCloudDist', 'upperHaze'),
        lowSky: new THREE.Uniform(new THREE.Color()), highSky: new THREE.Uniform(new THREE.Color()),
        skyTint: new THREE.Uniform(new THREE.Color()), sunTint: new THREE.Uniform(new THREE.Color()),
        keyShape: canopy.uniforms.keyShape, lightFrame: canopy.uniforms.lightFrame,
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
        ...canopy.visibility, ...canopy.uniforms, ...view, ...clouds.haze.uniforms,
        ...use('tCityWide', 'cityWideOn', 'cityWideMatrix', 'cityWideBias', 'tCityBaked', 'cityBakedOn',
          'cityBakedMatrix', 'cityBakedRange', 'cityBakedBias', 'cloudHazeLayer', 'cloudHazeRange', 'cloudHazePlayer',
          'hazeBeta', 'hazeFar', 'hazeShadowStrength', 'seaOn', 'tSea', 'hazeSamples', 'cloudShade', 'tPuff', 'puffMin', 'puffMax', 'densityScale'),
      },
    }));
  }

  resizeShafts(width: number, height: number, pixelRatio: number, adaptive: boolean) {
    // Sample only the low-frequency air column more sparsely on adaptive
    // Low and Medium. The resolve still uses each physical pixel's own
    // cloud and wall depths. Keep every step towards the sun along a ray.
    const stride = (adaptive ? 6 : 4) * Math.max(1, pixelRatio);
    this.shafts.setSize(Math.ceil(width / stride), Math.ceil(height / stride));
  }

  setGrid(width: number, height: number) { this.shafts.setSize(width, height); }

  // The atmosphere and the later shaft resolve consume the same columns.
  // Fill them before either pass, once per draw, even during fast turns.
  prepare(renderer: THREE.WebGLRenderer) {
    const material = this.pass.fullscreenMaterial as THREE.ShaderMaterial;
    if (optimized('sunVolume') !== 'SUN_VOLUME' in material.defines) {
      if (optimized('sunVolume')) material.defines.SUN_VOLUME = '1';
      else delete material.defines.SUN_VOLUME;
      material.needsUpdate = true;
    }
    // A clear spares a tile GPU from loading last frame's columns.
    renderer.setRenderTarget(this.shafts);
    renderer.clear(true, false, false);
    this.pass.render(renderer, null, this.shafts);
  }

  override dispose() {
    this.pass.dispose();
    this.shafts.dispose();
    super.dispose();
  }
}
