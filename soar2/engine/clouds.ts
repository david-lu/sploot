import * as THREE from 'three';
import { ShaderPass } from 'postprocessing';
import type { CloudsEffect, VolumeRenderer } from '../../soar/src/cloudvol';
import type { Quality } from '../../soar/src/quality';
import { PUFF_FIELD_GLSL } from '../../soar/src/cloudHaze';
import { CLOUD_SHADOW_GLSL } from '../../soar/src/cloudLighting';
import { CITY_SHADOW_GLSL } from '../../soar/src/cityShadow';
import { CANOPY_GLSL, DROPLETS_GLSL, PHASE_GLSL, SCATTER_LIGHT_GLSL, type CloudLight } from './cloudLight';
import { pigment } from './pigment';

// Render the field independently of scene depth. All four coverage samples
// on a building edge can then share the same background and cloud front.
const march = /* glsl */ `
  varying vec2 vUv;
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 sunWorld, hazeBeam, hazeFill, hazeBelow;
  uniform vec3 toonRamp[4];
  uniform sampler2D tBankPaint;
  uniform float hazeExposure, hazeShadowStrength, cloudShade, hazeFar;
  ${DROPLETS_GLSL}
  ${CITY_SHADOW_GLSL}
  ${SCATTER_LIGHT_GLSL}
  ${PHASE_GLSL}
  ${CLOUD_SHADOW_GLSL}
  uniform bool detailed;
  uniform float stepScale;
  ${PUFF_FIELD_GLSL}
  ${CANOPY_GLSL}
  layout(location=1) out vec4 depths;
  layout(location=2) out vec4 foreground;

  float field(vec3 p) {
    vec3 coord = (p - puffMin) / (puffMax - puffMin);
    if (any(greaterThan(abs(coord - 0.5), vec3(0.5)))) return 0.;
    return textureLod(tPuff, coord.yxz, 0.).r;
  }

  // The low bank and the upper veil need different brush sizes. Bend
  // both with the bank's own distance field. The two slanted projections
  // keep the marks visible when flying straight down or looking up.
  vec3 bankPaint(vec3 p, float shape, float soft, float d, vec3 bend) {
    float amount = min(1.3, 1.65 * skyBrushwork * textureStrength);
    if (amount <= 0.) return vec3(0.);
    vec3 q = (p + 0.34 * bend) / max(0.1, textureScale);
    float close = 1. - smoothstep(240., 1250., d);
    float lod = 0.18 + 0.64 * soft + 0.75 * close + 1.69 * smoothstep(1100., 3800., d);
    vec2 wide = vec2(0.81 * q.x + 0.58 * q.z, q.y + 0.38 * q.x - 0.27 * q.z);
    vec2 curl = vec2(-0.67 * q.x + 0.74 * q.z, q.y - 0.3 * q.x - 0.46 * q.z);
    vec3 block = textureLod(tBankPaint, wide / vec2(540., 382.) + vec2(0., 0.24 * shape), lod).rgb - 0.502;
    vec3 scumble = textureLod(tBankPaint, curl / vec2(164., 133.) + vec2(0., 0.37 * shape), lod + 0.95).rgb - 0.502;
    float far = smoothstep(1250., 3500., d);
    return mix(block, scumble, 0.19 + 0.11 * close - 0.16 * far)
      * (0.61 * amount * (1. - 0.40 * soft) * (1. - 0.53 * far) * (1. - 0.53 * close));
  }

  // Carry two scales from the same march towards the sun. The first
  // includes the curls at the surface. The second measures the larger
  // shoulder of cloud that shades a whole group of curls.
  vec2 sunDepth(vec3 p, float high, float soft) {
    float optical = 0.;
    float shoulder = 0.;
    float ds = mix(detailed ? 4.5 : 7.5, 19., high);
    float at = 0.;
    int count = detailed ? 8 : 7;
    for (int j = 0; j < count; ++j) {
      vec3 probe = p + sunWorld * (at + 0.5 * ds);
      float f = field(probe);
      // About 35 and 70 metres into the low bank across quality levels.
      int offset = j - (detailed ? 3 : 2);
      shoulder += f * (offset == 0 ? 0.62 : offset == 1 ? 0.38 : 0.);
      if (f > emptyField) {
        // Resolve curls at the surface. The wider probes measure
        // the body of the bank and would undersample that detail.
        vec4 stroke;
        float rho = j == 0 ? water(probe, f, 1., soft, stroke) : smoothstep(0.32, 0.72, f);
        float sigma = high > 0. ? mix(lowExtinction, highExtinction(probe), high) : lowExtinction;
        optical += ds * rho * sigma;
      }
      at += ds;
      ds *= 1.78;
    }
    return vec2(densityScale * optical, shoulder);
  }

  void main() {
    gl_FragColor = vec4(0.);
    depths = vec4(0.);
    foreground = vec4(0.);
    if (densityScale <= 0.) return;
    vec3 view = (ccProjInv * vec4(vUv * 2. - 1., 0., 1.)).xyz;
    vec3 ray = mat3(ccViewInv) * normalize(view);
    vec3 eye = ccViewInv[3].xyz;
    vec3 inv = 1. / mix(ray, vec3(0.000001), lessThan(abs(ray), vec3(0.000001)));
    vec3 a = (puffMin - eye) * inv, b = (puffMax - eye) * inv;
    vec3 nearBox = min(a, b), farBox = max(a, b);
    float t = max(2., max(nearBox.x, max(nearBox.y, nearBox.z)));
    float end = min(hazeFar, min(farBox.x, min(farBox.y, farBox.z)));
    if (end <= t) return;

    float mu = clamp(dot(ray, sunWorld), -1., 1.);
    float lowPhase = 0.49 * phase(mu, 0.665) + 0.22 * phase(mu, -0.25) + 0.29;
    float highPhase = 0.49 * lowPhase + 0.055 * phase(mu, 0.88);
    // Each successive scattering order is less directional and samples
    // a larger neighbourhood. These phase functions are fixed per ray.
    float secondPhase = 0.46 + 0.54 * phase(mu, 0.42);
    float thirdPhase = 0.65 + 0.35 * phase(mu, 0.21);
    float silver = phase(mu, 0.82);
    float extinction = densityScale * lowExtinction;
    // The four colours are solved through the active tone curve by the
    // same palette as Soar. Interpolate in square-root radiance so a
    // bright crest cannot bleach out the pink and blue half tones.
    vec3 deep = sqrt(max(toonRamp[0], 0.));
    vec3 shadeInk = sqrt(max(toonRamp[1], 0.));
    vec3 halfTone = sqrt(max(toonRamp[2], 0.));
    vec3 crest = sqrt(max(toonRamp[3], 0.));
    float day = smoothstep(-0.06, 0.10, sunWorld.y);
    vec3 sun = hazeBeam / hazeExposure;
    vec3 skylight = max(hazeFill, vec3(0.)) / hazeExposure;
    vec3 bounceLight = max(hazeBelow, vec3(0.)) / hazeExposure;
    float illum = cloudIllumination(hazeBeam);
    float overhead = smoothstep(0.39, 0.74, sunWorld.y) * illum * min(1., 1.45 * skyBrushwork);
    vec3 hemisphere = mix(bounceLight, skylight, 0.5 + 0.5 * ray.y);
    float through = 1., distanceSum = 0., shade = 0., first = -1.;
    vec2 close = vec2(0.);
    vec3 strokeSum = vec3(0.);
    vec3 colour = vec3(0.);
    for (int i = 0; i < 280; ++i) {
      if (t >= end || through < 0.004) break;
      // The upper sheets have a much longer mean free path. Grow the
      // step there so shallow rays can reach distant banks even on High.
      // Preserve the fine steps through nearby wisps at any altitude.
      float far = smoothstep(550., 4300., t);
      float thin = smoothstep(700., 1580., eye.y + t * ray.y) * smoothstep(125., 790., t);
      float ds = stepScale * (4.1 + 15. * far) * (1. + 1.14 * thin);
      ds = min(ds, end - t);
      // The same world ray must hit the same probes during a pan.
      // Pixel-indexed jitter also perturbed every following empty step.
      float d = t + ds * 0.5;
      vec3 p = eye + ray * d;
      float base = field(p);
      if (base <= emptyField) {
        // Ease into short steps before entering the cloud. An abrupt
        // stride change shifts all subsequent samples across the rim.
        float gap = (27. + 34. * far) * max(1., stepScale);
        t += mix(gap, ds, smoothstep(0.065, emptyField, base));
        continue;
      }
      t += ds;
      vec4 stroke;
      float soft = textureLod(tPuffSoft, ((p - puffMin) / (puffMax - puffMin)).yxz, 0.).r;
      float detail = 1. - smoothstep(700., 2350., d);
      float rho = water(p, base, detail, soft, stroke);
      rho *= smoothstep(2., 16., d);
      if (rho < 0.001) continue;
      float high = smoothstep(850., 1520., p.y);
      float altitude = smoothstep(385., 1060., p.y);
      float sigma = high > 0. ? mix(extinction, densityScale * highExtinction(p), high) : extinction;
      // Inside a bank the stored distance saturates. Vary the local mean
      // free path at world-locked scales instead of rendering solid fog.
      float interior = smoothstep(0.55, 0.91, base) * (1. - smoothstep(24., 120., d));
      float pocket = 0.5;
      if (interior > 0.) {
        float a = textureLod(tShape, p / 153., 0.).r;
        float b = textureLod(tDetail, p.zxy / 49., 0.).r;
        pocket = smoothstep(0.22, 0.78, 0.68 * a + 0.32 * b);
        sigma *= mix(1., 0.28 + 0.67 * pocket, interior);
      }
      float loss = 1. - exp(-sigma * rho * ds);
      float weight = through * loss;
      through *= 1. - loss;
      // Carry illumination along the brush instead of stamping a
      // brightness pattern over the rendered cloud.
      float drag = stroke.w * (1. - 0.36 * soft) * (0.45 + 0.55 * detail);
      vec3 ink = bankPaint(p, base, soft, d, stroke.xyz);
      vec3 pull = ink.b * vec3(0.81, 0.31, 0.58) + ink.r * vec3(-0.67, 0.56, 0.74)
        + 0.035 * ink.g * stroke.xyz;
      strokeSum += weight * pull;
      vec3 fold = p + stroke.xyz * drag + 19. * pull;
      vec2 depth = sunDepth(fold, high, soft);
      float tau = depth.x;
      // A tall crown can stay bright while the valley below it takes
      // one blue wash. Drag this turn along the same brush as the light
      // sample. Leave the upper wisps and the interior alone.
      float turn = 1. - smoothstep(0.065, 0.43, base - depth.y + 0.16 * ink.b);
      float pressure = overhead * (1. - altitude) * (1. - interior) * (1. - 0.38 * soft);
      float valley = pressure * turn;
      float visible = hazeShadowStrength > 0. ? citySun(p, d) : 1.;
      // A single shadow test for a whole step can leave parallel strips
      // of shade across a nearby cloud. Integrate the light over the
      // segment, with the same sun and shadow maps as the central tap.
      if (hazeShadowStrength > 0. && d < 390.) {
        vec3 offset = 0.33 * ds * ray;
        float ends = citySun(p - offset, d) + citySun(p + offset, d);
        visible += (1. - smoothstep(180., 390., d)) * (ends - 2. * visible) / 3.;
      }
      vec2 transmission = vec2(visible);
      if (p.y < 1100.) {
        float shadeWeight = cloudShade * (1. - smoothstep(850., 1100., p.y));
        transmission *= mix(vec2(1.), canopyTransmission(p, 0.7), shadeWeight);
      }
      transmission = mix(vec2(1.), transmission, hazeShadowStrength);
      // Multiple scattering carries more light through the upper layer.
      vec3 throughBank = exp(-tau * mix(vec3(1., 0.213, 0.070), vec3(1., 0.18, 0.052), high));
      float direct = transmission.x * throughBank.x;
      float bounce = (secondPhase * 0.29 * throughBank.y + thirdPhase * 0.115 * throughBank.z)
        * (1. - high * 0.33) * (0.14 + 0.86 * transmission.y);
      bounce *= 1. - 0.59 * valley;
      float light = direct * mix(lowPhase, highPhase, high) + bounce;
      float ceiling = field(fold + vec3(0., 55., 0.));
      float sky = exp(-4.4 * ceiling - 1.25 * field(p + vec3(0., 139., 0.)));
      // Optical depth, overhead clearance and multiple scattering pick
      // a point in that one palette. Forward scattering can still lift the
      // thin, sunlit rim above the crest, independently of its opacity.
      // Direct sunlight and broad skylight have different paths through
      // the cloud. Gather sky visibility in a cone above the lit sample.
      // The central samples alone miss neighbouring overhangs.
      if (keyShape > 0.) {
        vec3 side = 66. * lightFrame[0];
        vec3 top = fold + vec3(0., 67., 0.);
        float sideSky = exp(-3.4 * (field(top + side) + field(top - side)));
        sky = mix(sky, sky * (0.79 + 0.21 * sideSky), keyShape);
        light *= mix(1., 0.85 + 0.15 * throughBank.y, keyShape);
      }
      float energy = max(0., light * (0.22 * (1. - day) + illum));
      float warm = 1. - exp(-2.55 * energy * max(0.18, 1. + 0.77 * drag + 1.22 * ink.r));
      float washSky = clamp(sky + (0.36 * drag + 0.38 * ink.b) * (1. - 0.60 * sky), 0., 1.);
      washSky *= 1. - 0.46 * valley;
      vec3 shadow = cloudShadowRoot(deep, shadeInk, halfTone, washSky, illum);
      // Carry a little more of the deep swatch up the shaded face.
      // The open crown still receives the full skylight and direct beam.
      float paint = min(1., 1.45 * skyBrushwork);
      shadow = mix(shadow, deep, 0.34 * paint * (1. - washSky) * illum);
      float feather = 0.072 * soft + 0.05 * (1. - detail);
      vec3 tint = mix(shadow, halfTone, smoothstep(0.29 - feather, 0.54 + feather, warm));
      float white = smoothstep(0.72 - feather, 0.90 + feather, warm) * (0.36 + 0.64 * sky);
      tint = mix(tint, crest, white * (1. - 0.14 * pressure - 0.62 * valley));
      float rim = (1. - rho) * smoothstep(0.025, 0.67, direct);
      // The lower banks retain their palette. In the upper layer the
      // thin wisps receive more of the unfiltered sun and open sky.
      vec3 diffuse = cloudDiffuse(skylight, bounceLight, washSky);
      diffuse *= 0.84 + 0.16 * throughBank.y;
      vec3 lit = diffuse + sun * (1.76 * light + 0.48 * direct * sky);
      // The vertical slope of the whole bank separates a broad crown
      // from its underside, even where several small puffs overlap.
      float body = smoothstep(0.18, 0.76, base) * (1. - 0.6 * soft);
      float lift = smoothstep(-0.25, 0.42, base - ceiling + 0.28 * drag);
      vec3 bank = cloudRadiance(tint, lit, day, altitude * (1. - 0.64 * body));
      // The ramp encodes a painted colour at reference exposure. Return
      // that colour to the local light field before integrating radiance.
      // Occluded valleys see only the sky cone and diffuse interreflection.
      float crown = smoothstep(0.03, 0.64, light) * (0.67 + 0.33 * sky);
      vec3 diffuseGain = vec3(0.22, 0.28, 0.42) + vec3(0.31, 0.34, 0.38) * sky;
      vec3 response = mix(diffuseGain, vec3(1.38, 1.27, 1.12), crown);
      bank *= mix(vec3(1.), response, 0.23 * keyShape * (1. - 0.64 * altitude));
      // Broken colour is visible even in diffuse shade, where there is
      // no direct beam to drag. Keep each pigment's gain positive.
      bank *= max(vec3(0.55), 1. + 0.58 * ink.r + vec3(0.63, 0.05, -0.60) * ink.g);
      bank *= 1. + (0.33 * lift - 0.16) * (0.43 + 0.57 * high) * (1. - interior);
      // Deep in a cloud the direct beam fades away. The remaining broad
      // glow follows the sky above, the deck below and the nearer openings.
      if (interior > 0.) {
        vec3 ambient = (hemisphere * 0.62 + sun * (0.22 * secondPhase * transmission.y)) * day;
        bank = mix(bank, (bank + ambient) * (1.10 - 0.49 * pocket), interior);
      }
      // Brighten the translucent rim without changing the alpha or turning
      // a dense cloud core into a second solar disc.
      float lining = rim * (0.14 + 0.33 * silver / (1. + 0.08 * silver));
      lining *= 1. + min(1., skyBrushwork * 1.5) * (0.44 + 0.68 * ink.r) * (1. - soft);
      vec3 scatter = sun * (lining + (0.10 + 0.48 * rim) * max(0., energy - 0.65));
      colour += weight * (bank * (0.91 + 0.22 * sky) + scatter);
      distanceSum += weight * d;
      shade += weight * (1. - direct);
      // Preserve a translucent foreground separately. A wall between
      // banks should be veiled only by the droplets in front of it.
      if (first < 0. && through < 0.985) first = d;
      if (first < 0. || d - first < 95.) close += weight * vec2(d, 1.);
    }
    float alpha = 1. - through;
    if (alpha < 0.001) return;
    gl_FragColor = vec4(colour, alpha);
    depths = vec4(distanceSum, 21. * alpha, shade, alpha);
    // Project once, after integrating the brush with the same opacity
    // weights as the colour. The foreground depth pair stays independent.
    foreground = vec4(close, (strokeSum * mat3(ccViewInv)).xy);
  }
`;

export class CloudVolume implements VolumeRenderer {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    count: 3, type: THREE.HalfFloatType, depthBuffer: false,
  });
  private readonly pass: ShaderPass;
  private readonly stepScale = new THREE.Uniform(1);
  private readonly detailed = new THREE.Uniform(false);
  private scale = 0.5;

  constructor(clouds: CloudsEffect, private readonly canopy: CloudLight) {
    this.pass = new ShaderPass(new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: march,
      uniforms: {
        ...Object.fromEntries(clouds.uniforms), ...canopy.uniforms,
        tShape: clouds.field.uniforms.tShape, tDetail: clouds.field.uniforms.tDetail,
        tCloudWash: clouds.puffSettings.tWash,
        tBankPaint: { value: pigment() },
        stepScale: this.stepScale, detailed: this.detailed,
      },
    }));
  }

  setQuality(quality: Quality) {
    // Keep the same march through the cloud, including thin rims.
    // Reduce the number of rays on the fast presets. The paint pass
    // still follows the density gradient at the full guide resolution.
    this.scale = quality.cloudMesh ? (quality.cloudLight ? 0.67 : 0.4375) : 0.3125;
    this.stepScale.value = quality.cloudLight ? 0.76 : quality.cloudMesh ? 1 : 1.45;
    this.detailed.value = quality.cloudLight;
  }

  render(renderer: THREE.WebGLRenderer, width: number, height: number) {
    this.canopy.update(renderer);
    this.target.setSize(Math.ceil(width * this.scale), Math.ceil(height * this.scale));
    this.pass.render(renderer, null, this.target);
    return this.target;
  }

  dispose() {
    this.canopy.dispose();
    this.pass.dispose();
    this.target.dispose();
  }
}
