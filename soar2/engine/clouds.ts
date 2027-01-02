import { CloudMesh } from './cloudMesh';
import { CloudFill, cloudScreen, PACKED_VERTEX } from './cloudFill';
import { CloudChords } from './cloudChords';
import * as THREE from 'three';
import { ShaderPass } from 'postprocessing';
import { cloudBody } from './cloudBody';
import { cloudImpressions } from './cloudBrush';
import { random, SEA_BASE, SEA_SIZE } from '../../soar/src/world';
import { SEA_RELIEF } from '../../soar/src/puffs';
import type { CloudsEffect, VolumeRenderer } from '../../soar/src/cloudvol';
import { layout } from '../../soar/src/mobile';
import { optimized } from '../../soar/src/optimizations';
import type { Quality } from '../../soar/src/quality';
import { PUFF_FIELD_GLSL } from '../../soar/src/cloudHaze';
import { WALL_COVER_GLSL } from './simple/wallCover';
import { CLOUD_SHADOW_GLSL } from '../../soar/src/cloudLighting';
import { CITY_SHADOW_GLSL } from '../../soar/src/cityShadow';
import { CANOPY_GLSL, DROPLETS_GLSL, PHASE_GLSL, SCATTER_LIGHT_GLSL, type CloudLight } from './cloudLight';

// Render the field independently of scene depth. All four coverage samples
// on a building edge can then share the same background and cloud front.
export const march = /* glsl */ `
  varying vec2 vUv;
  #ifdef CHORDS
  uniform sampler2D tChords;
  #endif
  #ifdef CLOUD_MESH
  uniform sampler2D tBank0, tBank1, tBank2;
  #endif
  #ifdef TRACED
  uniform highp sampler3D tClearance;
  uniform float fieldMetres; // across the whole range of the puff field
  ${WALL_COVER_GLSL}
  #endif
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 sunWorld, hazeBeam, hazeFill, hazeBelow;
  uniform vec3 toonRamp[4];
  uniform float cloudBounce, bounceTexture;
  uniform vec3 bounceColour;
  uniform float skyBrushwork;
  uniform float hazeExposure, hazeShadowStrength, cloudShade, hazeFar;
  ${DROPLETS_GLSL}
  ${CITY_SHADOW_GLSL}
  ${SCATTER_LIGHT_GLSL}
  ${PHASE_GLSL}
  ${CLOUD_SHADOW_GLSL}
  uniform bool detailed;
  uniform bool seaOn;
  uniform sampler2D tSea;
  uniform float stepScale;
  ${PUFF_FIELD_GLSL}
  ${CANOPY_GLSL}
  #ifdef SPARSE_RAYS
  uniform int rayStep;
  #endif
  #ifdef PACKED_RAYS
  uniform highp sampler2D tRays;
  #endif
  layout(location=1) out vec4 depths;
  layout(location=2) out vec4 foreground;

  // Each texel at mip level four of the existing height map spans
  // about 270 m, enough to cover a group of neighbouring folds.
  float bankHeight(vec2 xz) {
    vec2 uv = xz / ${SEA_SIZE.toFixed(1)} + 0.5;
    return ${SEA_BASE.toFixed(1)} + ${SEA_RELIEF.toFixed(1)} * textureLod(tSea, uv, 4.).r;
  }

  // A broad source of bounced light shared by all the folds of a ridge.
  // Compare the height of a ray headed toward the sun against the next
  // shoulder. The highest folds get an extra glint on the rim.
  vec3 deckLight(vec3 p) {
    float h = bankHeight(p.xz);
    float relief = p.y - h;
    float high = smoothstep(-60., 175., h + 0.58 * relief);
    float clearance = h + 0.55 * relief + 186. * sunWorld.y - bankHeight(p.xz + 186. * sunWorld.xz);
    float open = smoothstep(-36., 139., clearance);
    float beam = (0.22 + 0.78 * high) * (0.12 + 0.88 * open);
    float tip = smoothstep(8., 133., relief) * high;
    return vec3(beam, tip, (1. - high) * (1. - 0.27 * open));
  }

  float field(vec3 p, float lod) {
    vec3 coord = (p - puffMin) / (puffMax - puffMin);
    if (any(greaterThan(abs(coord - 0.5), vec3(0.5)))) return 0.;
    return textureLod(tPuff, coord.yxz, lod).r;
  }

  #ifdef TRACED
  float clearance(vec3 p) {
    vec3 at = (p - puffMin) / (puffMax - puffMin);
    return CLEARANCE_RANGE * textureLod(tClearance, at.yxz, 0.).r;
  }
  #endif

  // Integrate the beam through the broad mass. The first two probes
  // resolve the light at the surface, then the cone widens rapidly.
  // Reuse two of its samples for the slope of the whole shoulder.
  vec3 sunDepth(vec3 p, float high, vec2 lip) {
    // Each interval doubles. Its midpoint is (1.5 * 2^i - 1)
    // initial strides from p. Issue independent probes together so a
    // texture read need not wait for the preceding loop iteration.
    float stepM = mix(detailed ? 5. : 8., 14., high);
    vec3 stride = sunWorld * stepM;
    // Keep the first contacts sharp. Farther into the cone, one tiny
    // curl shouldn't put an entire interval in darkness. Let the bank
    // share its shadow across the adjoining heads.
    vec4 nearMass = vec4(field(p + 0.5 * stride, 0.), field(p + 2. * stride, 0.),
                         field(p + 5. * stride, 0.), field(p + 11. * stride, 1.));
    vec3 farMass = vec3(field(p + 23. * stride, 1.), field(p + 47. * stride, 2.), 0.);
    if (detailed) farMass.z = field(p + 95. * stride, 3.);
    // Continue the local brush slope over just the first two probes.
    // Otherwise the newly raised lip would float in front of its shadow.
    nearMass.xy += (lip.x - lip.y * vec2(0.16, 0.55)) * vec2(0.97, 0.72) * (1. - 0.34 * high);
    vec2 slope = detailed ? vec2(nearMass.w, farMass.x) : nearMass.zw;
    float shoulder = dot(slope, vec2(0.62, 0.38));
    float sigma = mix(lowExtinction, upperExtinction, high);
    vec4 inner = stepM * vec4(1., 2., 4., 8.) * smoothstep(0.389, 0.625, nearMass) * sigma;
    vec3 outer = stepM * vec3(16., 32., 64.) * smoothstep(0.30, 0.75, farMass) * sigma;
    float optical = inner.x + inner.y + inner.z + inner.w + outer.x + outer.y + outer.z;
    // Occlusion just outside this lobe. Keep the broad depth for the
    // transmitted light and a shorter baseline for the sunward slope.
    float contact = dot(nearMass.xyz, vec3(0.14, 0.58, 0.28));
    return vec3(densityScale * optical, shoulder, contact);
  }

  void main() {
    gl_FragColor = vec4(0.);
    depths = vec4(0.);
    foreground = vec4(0.);
    if (densityScale <= 0.) return;
    #ifdef SPARSE_RAYS
      // A wider grid of the same rays, see cloudFill.ts.
      ivec2 pixel = ivec2(gl_FragCoord.xy);
      #ifdef PACKED_RAYS
        pixel = ivec2(texelFetch(tRays, pixel, 0).rg);
        if (pixel.x < 0) return;
      #endif
      pixel = min(rayStep * pixel, textureSize(tBank0, 0) - 1);
      vec2 pair = texelFetch(tBank0, pixel, 0).rg;
      if (max(pair.x, pair.y) == 0.) return;
      vec2 rayUv = (vec2(pixel) + 0.5) / vec2(textureSize(tBank0, 0));
    #else
      vec2 rayUv = vUv;
    #endif
    vec3 view = (ccProjInv * vec4(rayUv * 2. - 1., 0., 1.)).xyz;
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
    float paint = min(1., 1.45 * skyBrushwork);
    // At sunset the path straight toward the sun can be opaque
    // while the sky above the same shoulder is still luminous.
    float sunset = day * (1. - smoothstep(0.044, 0.30, sunWorld.y));
    float lowSky = sunset * (0.095 + 0.905 * smoothstep(0.14, 0.95, mu));
    float highSun = smoothstep(0.39, 0.74, sunWorld.y);
    float overhead = highSun * illum * paint;
    // Let the cooler, high-sun palettes retain their own local colour.
    float colourLoad = paint * keyShape * day * (1. - 0.75 * highSun);
    vec3 hemisphere = mix(bounceLight, skylight, 0.5 + 0.5 * ray.y);
    // Use the same exposure-corrected bounce pigment as the mesh clouds.
    // Keep some of the local half-tone in the light returned by the deck.
    float warmth = (halfTone.r - halfTone.b) / max(0.001, halfTone.r + halfTone.b);
    float returnLight = smoothstep(0.16, 0.43, warmth) * smoothstep(0.08, 0.32, sunWorld.y);
    float returnGain = min(2., cloudBounce) * illum * day * (0.51 + 0.49 * returnLight);
    vec3 deckInk = mix(halfTone * halfTone, min(bounceColour, crest * crest), 0.6);
    vec3 reflected = mix(halfTone * halfTone, crest * crest, 0.24 * returnLight);
    vec3 skyInk = mix(skylight, reflected, 0.32);
    vec3 coolInk = mix(vec3(0.71, 0.82, 1.13), vec3(1.), 0.18 + 0.32 * returnLight);
    vec3 glowInk = mix(deckInk, crest * crest, 0.31) * (0.40 + 0.60 * returnLight);
    glowInk *= mix(vec3(1.), vec3(1.22, 0.84, 0.61), returnLight);
    float through = 1., distanceSum = 0., shade = 0., first = -1.;
    vec2 close = vec2(0.);
    vec2 brush = vec2(0.);
    // Keep the near surface legible through the light scattered behind it.
    vec4 face = vec4(0.);
    vec3 planes = vec3(0.);
    float folds = 0.;
    float castSum = 0., drySum = 0., fibres = 0.;
    vec3 colour = vec3(0.);
    #ifdef CLOUD_MESH
    #ifndef SPARSE_RAYS
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    #endif
    vec2 entryExit[3] = vec2[3](texelFetch(tBank0, pixel, 0).rg,
      texelFetch(tBank1, pixel, 0).rg, texelFetch(tBank2, pixel, 0).rg);
    // The peeled surfaces give actual interval lengths. Split the visible
    // skin more finely than the interior. Each band gets one lighting solve
    // at the centre of absorption of four fixed quadrature points.
    const int bands = 12;
    const float edges[bands + 1] = float[bands + 1](
      0., 16., 32., 48., 68., 94., 130., 182., 263., 420., 700., 1100., 1e5);
    // The last peel reaches the farthest exit, across every gap between
    // the banks on the way. Cross a gap with single density reads and
    // start the bands again at the next bank. Leaving the whole distance
    // to the last band steps over entire banks and paints a far one.
    int peel = -1, band = bands;
    float frontD = 0., backD = 0., reach = 1.;
    bool gap = false;
    for (int i = 0; i < 6 * bands; ++i) {
      if (through < 0.004) break;
      if (peel == 2 && (gap || band == bands - 1)) {
        float d = frontD + reach * edges[band], clear = d;
        bool found = false;
        for (int k = 0; k < 128 && d < backD; ++k) {
          float base = field(eye + ray * d, 0.);
          found = base > emptyField;
          if (found) break;
          clear = d;
          // The same stride through empty air as the full march.
          d += mix(6., 41. + 43. * smoothstep(550., 4300., d), 1. - smoothstep(0.042, 0.254, base));
        }
        if (!found) break;
        // Settle on the skin, or the bands shift with each new stride.
        for (int k = 0; k < 4 && d > clear; ++k) {
          float middle = 0.5 * (clear + d);
          if (field(eye + ray * middle, 0.) > emptyField) d = middle;
          else clear = middle;
        }
        frontD = d;
        reach = mix(1., 2.5, smoothstep(850., 1520., eye.y + ray.y * frontD));
        band = 0;
        gap = false;
      } else if (band == bands) {
        if (++peel == 3) break;
        vec2 pair = entryExit[peel];
        if (max(pair.x, pair.y) == 0.) break;
        // The third back face stores ordinary depth to include all
        // remaining folds. A back face before the next front means the
        // camera or the previous peel ended inside the bank.
        float nearD = peel == 0 ? t : max(t, 32. / max(entryExit[peel - 1].y, 1e-6));
        backD = peel == 2 && pair.y > 0. ? pair.y : 32. / max(pair.y, 1e-6);
        frontD = 32. / max(pair.x, 1e-6);
        frontD = frontD > backD ? nearD : max(nearD, frontD);
        backD = min(end, backD);
        if (frontD >= end) break;
        reach = mix(1., 2.5, smoothstep(850., 1520., eye.y + ray.y * frontD));
        band = 0;
      }
      float startD = frontD + reach * edges[band];
      float stopD = min(backD, frontD + reach * edges[band + 1]);
      ++band;
      if (stopD <= startD) { band = bands; gap = false; if (peel == 2) break; continue; }
      gap = true;
      float ds = (stopD - startD) * 0.25;
      vec4 density = vec4(0.), pigment = vec4(0.), slopes = vec4(0.);
      vec2 veilSum = vec2(0.);
      float bandWeight = 0.;
      for (int k = 0; k < 4; ++k) {
        float d = startD + (float(k) + 0.5) * ds;
        vec3 p = eye + ray * d;
        float base = field(p, 0.);
        if (base <= emptyField) continue;
        gap = false;
    #elif defined(TRACED)
    // Cross the clear air in strides no longer than the distance to the
    // nearest cloud, then take short steps through its skin. Each stretch of
    // skin has a single lighting solve, and so has what lies past a gap.
    float beforeD = 0., beforeField = -1., skin = 0.;
    // Clouds and walls blend over the last 21 m in front of a wall and the
    // same distance behind it. A cloud that starts past that never shows.
    float hidden = wallCover() + 24.;
    int budget = TRACED;
    for (int surface = 0; surface < 12; ++surface) {
      if (through < 0.004 || t >= end || budget <= 0) break;
      if (t > hidden && through == 1.) return;
      vec4 density = vec4(0.), pigment = vec4(0.), slopes = vec4(0.);
      vec2 veilSum = vec2(0.);
      float bandWeight = 0., ds = 1.;
      int taken = 0;
      for (; budget > 0; --budget) {
        if (t >= end || through < 0.004 || (taken >= 6 && bandWeight > 0.05)) break;
        if (t > hidden && through == 1.) return;
        float far = smoothstep(500., 5200., t);
        float highBank = smoothstep(850., 1520., eye.y + t * ray.y);
        float fineStep = (mix(3.5, 7., smoothstep(30., 260., t)) + 27. * far) * (1. + 1.5 * highBank);
        // Once inside the skin, widen step by step. A step that followed the
        // density would move every later sample, which shows as ripples.
        if (skin > 0.) {
          ds = min(skin, end - t);
          skin = min(1.3 * skin, 4. * fineStep);
        } else {
          // Search close banks in half steps. Long ones step over thin mist
          // at a grazing angle, which leaves dark smudges that jump as the
          // eye moves.
          ds = min(mix(0.5, 1., smoothstep(400., 1100., t)) * fineStep, end - t);
        }
        float d = t + 0.5 * ds;
        vec3 p = eye + ray * d;
        float base = field(p, 0.);
        if (base <= emptyField) {
          // The field measures the last metres, the clearance everything
          // beyond. Where neither does, the cloud is still 20 m away.
          float gap = base > 0.004 ? (emptyField - base) * fieldMetres : max(0.9 * clearance(p), 0.23 * fieldMetres);
          beforeD = d;
          beforeField = base;
          t = d + max(0.45 * fineStep, gap);
          skin = 0.;
          // Never light two surfaces as one. Their mean depth falls in the
          // clear air between them, which leaves bright specks that flicker
          // as the view turns.
          if (bandWeight > 0.002) break;
          continue;
        }
        if (beforeField >= 0.) {
          // Start every ray at the same depth in the skin.
          t = mix(beforeD, d, (emptyField - beforeField) / (base - beforeField));
          beforeField = -1.;
          continue;
        }
        t += ds;
        taken++;
    #elif defined(PUFF_SHELLS)
    vec4 hits = texelFetch(tChords, ivec2(gl_FragCoord.xy), 0);
    if (hits.x == 0.) return;
    vec4 hit = min(vec4(end), 1. / max(hits, vec4(1e-8)));
    // Integrate around the four crossings, using finite optical lengths
    // so a gap between two banks cannot make a thin wisp opaque.
    float upper = smoothstep(780., 1540., eye.y + ray.y * hit.x);
    float reach = mix(1., 2.5, upper);
    float outer = max(t,hit.x-7.);
    float mid = max(hit.y,outer+8.);
    float inner = max(hit.z,mid+9.);
    float core = max(hit.w,inner+11.);
    float nodes[7] = float[7](outer, mid, inner, core, core+16.*reach,core+45.*reach,core+112.*reach);
    for(int i=0;i<6;++i) {
      if(through < 0.004 || nodes[i]>=end)break;
      float ds = min(nodes[i+1],end)-nodes[i];
      if(ds<=0.)continue;
      if(i<3)ds=min(ds,32.*reach);
      float d = nodes[i] + 0.5*ds;
      vec3 p = eye + ray*d;
      float base = field(p,0.);
      if(base<=emptyField)continue;
    #elif defined(CHORDS)
    vec4 chords = texelFetch(tChords, ivec2(gl_FragCoord.xy), 0);
    if (chords.r <= 0.) return;
    // Snap the interval starts outward on the same grid for every puff.
    // Crossing between two overlapping bounds mustn't move a visible sample.
    float spacing = 8.;
    vec3 starts = floor((1. / max(chords.rgb, vec3(1e-7)) - 2.) / spacing) * spacing;
    t = max(t, starts.x);
    end = min(end, chords.a + 4.);
    for (int i = 0; i < 192; ++i) {
      if (t >= 1000.) t = max(t, starts.z);
      else if (t >= 200.) t = max(t, starts.y);
      if (t >= end || through < 0.004) break;
      float distant = smoothstep(1250., 4200., t);
      float highBank = smoothstep(800., 1630., eye.y + t * ray.y) * smoothstep(125., 790., t);
      float ds = spacing * (1. + distant) * (1. + highBank);
      ds *= 1. + 1.74 * (1. - smoothstep(0., 0.60, through));
      ds = min(ds, end - t);
      float d = t + ds * 0.5;
      vec3 p = eye + ray * d;
      float base = field(p, 0.);
      t += ds;
      if (base <= emptyField) {
        float skip = (4. + 4. * distant) * (1. - smoothstep(0.03, 0.24, base));
        t += floor(skip) * spacing;
        continue;
      }
    #else
    for (int i = 0; i < 280; ++i) {
      if (t >= end || through < 0.004) break;
      // The upper sheets have a much longer mean free path. Grow the
      // step there so shallow rays can reach distant banks even on High.
      // Preserve the fine steps through nearby wisps at any altitude.
      float far = smoothstep(550., 4300., t);
      float thin = smoothstep(700., 1580., eye.y + t * ray.y) * smoothstep(125., 790., t);
      float ds = stepScale * (4.1 + 15. * far) * (1. + 1.14 * thin);
      // Keep the original spacing through the visible rim. Integrate
      // wider intervals behind it as the foreground becomes opaque.
      ds *= 1. + 1.74 * (1. - smoothstep(0., 0.60, through));
      ds = min(ds, end - t);
      // The same world ray must hit the same probes during a pan.
      // Pixel-indexed jitter also perturbed every following empty step.
      float d = t + ds * 0.5;
      vec3 p = eye + ray * d;
      float base = field(p, 0.);
      // Travel farther through empty air. Ease back to the exact
      // optical interval as we approach the first damp layer.
      if (base <= emptyField) {
        float gap = (41. + 43. * far) * max(1., stepScale);
        float extra = max(0., gap - ds) * (1. - smoothstep(0.042, 0.254, base));
        t += ds + extra;
        continue;
      }
      t += ds;
    #endif
      vec2 region = textureLod(tPuffSoft, ((p - puffMin) / (puffMax - puffMin)).yxz, 0.).rg;
      float soft = region.r;
      float detail = 1. - smoothstep(700., 2350., d);
      vec4 dab;
      vec2 mark;
      float rho = water(p, base, detail, soft, mark, dab);
      float pull = mark.x;
      rho *= smoothstep(2., 16., d);
      #ifdef TRACED
        // The lip is narrower than a step. Go back and find it, so that
        // neighbouring rays meet it at the same depth.
        if (skin == 0. && rho > 0.12) {
          t -= ds;
          skin = 0.28 * fineStep;
          taken = 0;
          continue;
        }
      #endif
      if (rho < 0.001) continue;
      float baseVeil;
      float moisture = veil(p, region.g, dab.r, baseVeil);
      rho *= moisture;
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
    #if defined(CLOUD_MESH) || defined(TRACED)
        bandWeight += weight;
        density += weight * vec4(d, base, rho, pocket);
        slopes += weight * dab;
        pigment += weight * vec4(mark, soft, interior);
        veilSum += weight * vec2(baseVeil, moisture);
      }
      float weight = bandWeight;
      if (weight < 1e-6) continue;
      density /= weight;
      pigment /= weight;
      vec4 dab = slopes / weight;
      vec2 mark = pigment.xy;
      float pull = mark.x, soft = pigment.z, interior = pigment.w;
      float baseVeil = veilSum.x / weight, moisture = veilSum.y / weight;
      float d = density.x, base = density.y, rho = density.z, pocket = density.w;
      vec3 p = eye + ray * d;
      float detail = 1. - smoothstep(700., 2350., d);
      float high = smoothstep(850., 1520., p.y);
      float altitude = smoothstep(385., 1060., p.y);
    #endif
      vec2 lip = vec2(dab.r, dot(dab.gba, sunWorld));
      vec3 depth = sunDepth(p, high, lip);
      // The first part of the beam crosses the same thin layer.
      float tau = depth.x * (1. - 0.72 * baseVeil * (1. - moisture));
      // The sunward slope modulates even the bright area of a crown.
      // A shoulder normal taken over tens of metres keeps the turn
      // continuous across small undulations of the density boundary.
      float relief = (1. - 0.7 * soft) * (0.42 + 0.58 * detail);
      // Broad planes in the body, short accents on a thinning edge.
      float tooth = relief * (1. - 0.72 * rho) * clamp(0.4 * lip.x + 0.75 * lip.y, -0.21, 0.21);
      float facing = smoothstep(-0.21, 0.39, base - depth.y + tooth);
      float turn = 1. - facing;
      float pressure = overhead * (1. - altitude) * (1. - interior) * (1. - 0.38 * soft);
      float valley = pressure * turn;
      float cityEdge = 0.;
      float visible = hazeShadowStrength > 0. ? citySun(p, d) : 1.;
      // A single comparison makes a tower shadow a staircase in
      // the downsampled volume. Integrate along the segment close up.
      // Across the deck, open the footprint across the projected shadow.
      if (hazeShadowStrength > 0. && d < 2050. && p.y < 850.) {
        float cone = smoothstep(160., 560., d);
        vec3 offset = 0.30 * ds * ray + lightFrame[0] * (cone * min(5.15, d * 0.00464));
        float startLit = citySun(p - offset, d), endLit = citySun(p + offset, d);
        float ends = startLit + endLit;
        float fade = (1. - smoothstep(1200., 2050., d)) * (1. - smoothstep(640., 850., p.y));
        visible += fade * (ends - 2. * visible) * 0.25;
        // Move the partial footprint along the tuft in world space.
        // Preserve clear sky and full cover at both ends of the ramp.
        float edge = visible * (1. - visible);
        cityEdge = max(fade * abs(startLit - endLit), 4. * edge);
        float tuft = clamp(0.74 * pull + 1.8 * lip.y + 0.53 * dab.b, -1., 1.);
        float loaded = visible + edge * 0.69 * tuft;
        visible = mix(visible, smoothstep(0.14, 0.86, loaded), fade * paint * relief * 0.58);
      }
      castSum += weight * cityEdge;
      vec2 transmission = vec2(visible);
      if (p.y < 1100.) {
        float shadeWeight = cloudShade * (1. - smoothstep(850., 1100., p.y));
        transmission *= mix(vec2(1.), canopyTransmission(p, 0.7), shadeWeight);
      }
      transmission = mix(vec2(1.), transmission, hazeShadowStrength);
      // The tower still cuts the direct beam. Scattered light reaches
      // into its shadow from a wider range of angles.
      transmission.y += (1. - transmission.y) * (0.18 * returnLight);
      // Multiple scattering carries more light through the upper layer.
      vec3 throughBank = exp(-tau * mix(vec3(1., 0.213, 0.070), vec3(1., 0.18, 0.052), high));
      float direct = transmission.x * throughBank.x;
      float bounce = (secondPhase * 0.29 * throughBank.y + thirdPhase * 0.115 * throughBank.z)
        * (1. - high * 0.33) * (0.14 + 0.86 * transmission.y);
      float form = keyShape * (1. - high) * (1. - interior);
      direct *= mix(1., 0.48 + 0.79 * facing, form);
      bounce *= (1. - 0.51 * valley) * mix(1., 0.72 + 0.32 * facing, form);
      float deck = seaOn ? form * day * (1. - smoothstep(225., 390., p.y)) : 0.;
      vec3 ridge = vec3(1., 0., 0.);
      if (deck > 0.) {
        ridge = deckLight(p);
        // Height alone lights the entire side of a tall puff. The short
        // scattering path picks out its exposed lip. The longer path can
        // still carry warm light around the turn into the half-tone.
        ridge.y *= smoothstep(0.19, 0.81, throughBank.y);
        float sharedLight = (0.062 + ridge.x * (0.14 + 0.38 * facing))
          * (0.38 + 0.62 * throughBank.z) * (0.16 + 0.84 * transmission.y);
        bounce = mix(bounce, sharedLight, deck * (0.67 - 0.42 * ridge.y));
        direct *= mix(1., 0.12 + 0.79 * ridge.x + 0.81 * ridge.y, deck);
      }
      // Suppress broad warm fill where the sun is behind a shoulder.
      float openness = smoothstep(0.26, 0.81, facing) * throughBank.y;
      bounce *= mix(1., 0.53 + 0.60 * openness, 0.94 * form);
      float ceiling = field(p + vec3(0., 55., 0.), 1.);
      float sky = exp(-4.4 * ceiling - 1.25 * field(p + vec3(0., 139., 0.), 2.));
      // Let the upper part of the forward scattering cone reach
      // exposed crests. The city still occludes this wide path.
      if (lowSky > 0. && form > 0.) {
        float arc = smoothstep(0.15, 0.87, 0.43 * (1. - ceiling) + 0.31 * sky + 0.26 * facing);
        float opening = mix(throughBank.z, sky, 0.91 * arc);
        bounce += lowSky * form * transmission.y * opening * arc * (0.45 + 2.91 * secondPhase);
      }
      float light = direct * mix(lowPhase, highPhase, high) + bounce;
      // Optical depth, overhead clearance and multiple scattering pick
      // a point in that one palette. Forward scattering can still lift the
      // thin, sunlit rim above the crest, independently of its opacity.
      // Direct sunlight and broad skylight have different paths through
      // the cloud. Gather sky visibility in a cone above the lit sample.
      // The central samples alone miss neighbouring overhangs.
      if (detailed && keyShape > 0.) {
        vec3 side = 66. * lightFrame[0];
        vec3 top = p + vec3(0., 67., 0.);
        float sideSky = exp(-3.4 * (field(top + side, 1.) + field(top - side, 1.)));
        sky = mix(sky, sky * (0.79 + 0.21 * sideSky), keyShape);
        light *= mix(1., 0.85 + 0.15 * throughBank.y, keyShape);
      }
      sky *= 1. - 0.48 * deck * (1. - ridge.x);
      // The broad ridge sets a shared light level. The local sunward
      // slope and sky opening pull the warm half-tone across its folds.
      float hollow = deck * paint * (1. - 0.81 * lowSky) * (1. - 0.54 * highSun);
      float neck = 0.47 * facing + 0.20 * throughBank.x + 0.33 * sky;
      float roll = smoothstep(0.26, 0.92, neck + 0.56 * (ridge.x - 0.5) + 0.15 * pull);
      light *= mix(1., mix(0.52, 1.25, roll), hollow);
      float energy = max(0., light * (0.22 * (1. - day) + illum));
      float warm = 1. - exp(-2.42 * energy);
      // Group the shaded planes, half-tone and sunlit cap. Preserve
      // some continuous lighting inside each colour as in Soar's ramps.
      float open = mix(sky, smoothstep(0.18, 0.76, sky), 0.43);
      float washSky = open * (1. - 0.46 * valley);
      float shoulderLight = 0.58 * facing + 0.42 * smoothstep(-0.18, 0.38, base - ceiling);
      vec3 shadow = cloudShadowRoot(deep, shadeInk, halfTone, washSky, illum);
      // Keep the deepest pigment in the creases, even under a tower.
      shadow = mix(shadow, deep, 0.50 * paint * (1. - washSky) * illum * (1. - 0.72 * shoulderLight));
      // Place the colour break on the sunward shoulder of the whole bank.
      // The same wind that shapes the silhouette carries the turn through
      // the half-tone. Keep its ends fixed at full shade and full light.
      float glaze = paint * form * (1. - 0.56 * soft);
      float lean = 0.09 * (shoulderLight - 0.65) + 0.053 * clamp(pull, -1., 1.);
      warm += 4. * warm * (1. - warm) * glaze * lean;
      // The high side of a tuft takes warm light. Keep both ends
      // fixed so the brush cannot paint a highlight in full shade.
      float paintTurn = clamp(0.86 * dab.b + lip.y - 0.2 * lip.x, -0.27, 0.27);
      warm += 4. * warm * (1. - warm) * glaze * relief * 0.23 * paintTurn;
      // Let adjoining pigments overlap through dense cloud. Hold a
      // shorter colour turn only where the beam grazes a thin curl.
      float curl = (1. - rho) * glaze * relief;
      float feather = 0.226 + 0.052 * soft - 0.113 * curl;
      float shoulder = mix(smoothstep(0.046, 0.74, warm),
        smoothstep(0.414 - feather, 0.414 + feather, warm), 0.31 + 0.44 * curl);
      vec3 tint = mix(shadow, halfTone, shoulder);
      float white = smoothstep(0.78 - feather, 0.78 + feather, warm - 0.028 * glaze) * (0.36 + 0.64 * sky);
      tint = mix(tint, crest, white * (1. - 0.14 * pressure - 0.62 * valley));
      // Integrate a second view of the same droplets, weighted toward
      // the eye. The midpoint transmittance gives an exact integral
      // of T dT, so this stays independent of the march step length.
      float front = weight * (through + 0.5 * weight);
      float local = clamp(0.52 * dab.b + dot(dab.gba, sunWorld), -0.36, 0.36);
      float turnUp = shoulderLight + relief * (0.48 * local + 0.085 * pull);
      // Keep the light through a fold in the same gradient as its
      // diffuse fill. Reserve white for surfaces open to both.
      float opening = mix(throughBank.y, throughBank.x, high * 0.63);
      face += front * vec4(turnUp, opening * transmission.y,
        (1. - interior) * (1. - 0.54 * soft), high);
      // Integrate the visible skin with more weight than the interior.
      // A fold catching skylight may still be underneath another head.
      float localSun = smoothstep(-0.18, 0.32, base - depth.z + 0.62 * tooth);
      float over = field(p + vec3(0., 39., 0.), 0.);
      float skyward = smoothstep(-0.21, 0.34, base - over + 0.21 * dab.b);
      // Look across the flanks of a high bank. A steep probe here
      // repeats the overhead sample and joins the caps into one stripe.
      float rise = mix(36., -58. * sunWorld.y, high);
      float side = field(p + sunWorld * 83. + vec3(0., rise, 0.), 0.);
      float hollowAt = smoothstep(0.32, 0.82, 0.48 * over + 0.32 * side + 0.20 * depth.y);
      float recess = hollowAt * (1. - 0.65 * throughBank.x);
      planes += front * vec3(localSun, skyward, recess);
      // Give the nearest folds more say than the scattered light
      // behind them. Integrate T^3 dT exactly, even on long steps.
      float flank = smoothstep(-0.26, 0.38, base - side + 0.58 * (lip.x + lip.y));
      float incoming = through + weight;
      float foldWeight = 0.5 * front * (incoming * incoming + through * through);
      // In overhead light, measure the turn across the crest before
      // softening it. This leaves a dip between two overlapping caps.
      float rollLight = 0.46 * flank + 0.34 * localSun + 0.20 * skyward;
      float ridgeLight = base - mix(side, over, mix(0.42, 0.27, highSun));
      float crestSlope = 1.10 * lip.y + 0.26 * dab.b + 0.42 * lip.x;
      float curlLight = smoothstep(-0.14, 0.30, ridgeLight + crestSlope);
      // Let an exposed cap turn away from the light before its parent
      // does. On a sheltered flank keep the shared shade between folds.
      float capFace = smoothstep(-0.125, 0.18, 0.37 * ridgeLight + lip.x + lip.y + 0.58 * dab.b);
      curlLight = mix(curlLight, capFace, 0.68 * relief * smoothstep(-0.30, 0.11, ridgeLight));
      folds += foldWeight * mix(rollLight, curlLight, highSun * (0.67 + 0.27 * detail));
      float rim = (1. - rho) * smoothstep(0.025, 0.67, direct);
      // The lower banks retain their palette. In the upper layer the
      // thin wisps receive more of the unfiltered sun and open sky.
      vec3 diffuse = cloudDiffuse(skylight, bounceLight, washSky);
      diffuse *= 0.84 + 0.16 * throughBank.y;
      vec3 lit = diffuse + sun * (1.76 * light + 0.48 * direct * sky);
      // The vertical slope of the whole bank separates a broad crown
      // from its underside, even where several small puffs overlap.
      float body = smoothstep(0.18, 0.76, base) * (1. - 0.6 * soft);
      float up = base - ceiling + relief * (0.73 * lip.x + 0.66 * dab.b);
      float lift = smoothstep(-0.25, 0.42, up);
      lift = mix(lift, smoothstep(0.10, 0.59, up), deck);
      vec3 bank = cloudRadiance(tint, lit, day, altitude * (1. - 0.64 * body));
      // The ramp encodes a painted colour at reference exposure. Return
      // that colour to the local light field before integrating radiance.
      // Occluded valleys see only the sky cone and diffuse interreflection.
      float crown = smoothstep(0.075, 0.61, light) * (0.67 + 0.33 * sky);
      vec3 diffuseGain = vec3(0.22, 0.28, 0.42) + vec3(0.31, 0.34, 0.38) * sky;
      vec3 response = mix(diffuseGain, vec3(1.38, 1.27, 1.12), crown);
      bank *= mix(vec3(1.), response, 0.23 * keyShape * (1. - 0.64 * altitude));
      // Retain a cool sky return in the recesses while the open cap
      // catches the key. Avoid extra deposits within the volume.
      bank *= mix(vec3(1.), mix(vec3(0.48,0.61,0.86), vec3(1.24,1.15,1.03),
        0.48 * facing + 0.34 * lift + 0.18 * openness), form);
      // High banks catch a lot of diffuse light. Hold the underside
      // together and let the white break over just the sunward shoulder.
      // Keep the wispy rim and the distant haze open.
      float plane = smoothstep(0.32, 0.73, 0.64 * shoulderLight + 0.36 * lift);
      float mass = high * paint * keyShape * body * detail * day;
      float turnLight = mix(lift, 2.1 * plane - 0.62, mass);
      bank *= 1. + (0.33 * turnLight - 0.16) * (0.43 + 0.57 * high) * (1. - interior);
      // Deep in a cloud the direct beam fades away. The remaining broad
      // glow follows the sky above, the deck below and the nearer openings.
      if (interior > 0.) {
        vec3 ambient = (hemisphere * 0.62 + sun * (0.22 * secondPhase * transmission.y)) * day;
        bank = mix(bank, (bank + ambient) * (1.10 - 0.49 * pocket), interior);
      }
      // Brighten the translucent rim without changing the alpha or turning
      // a dense cloud core into a second solar disc.
      float lining = rim * (0.14 + 0.33 * silver / (1. + 0.08 * silver));
      lining *= 1. + min(1., skyBrushwork * 1.5) * 0.44 * (1. - soft);
      vec3 scatter = sun * (lining + (0.10 + 0.48 * rim) * max(0., energy - 0.65));
      // Carry the sun's colour into the thin half-tone of an open rim.
      scatter += sun * (0.67 * lowSky * sky * form * transmission.y * throughBank.z * secondPhase);
      vec3 drop = bank * (0.91 + 0.22 * sky) + scatter;
      if (deck > 0.) {
        // A flat wash hid the shadows cast across the valley. Keep the
        // broad shape, but carry the city's filtered shadow into the
        // wet pigment. Exposed folds receive more of the warm half-tone.
        float sunPath = throughBank.y * transmission.y;
        vec3 wash = mix(shadeInk, halfTone, 0.10 + 0.17 * ridge.x + 0.54 * sunPath);
        float pool = 0.72 * deck * ridge.z;
        drop = mix(drop, wash * wash * (0.35 + 0.96 * transmission.y), pool);
        float sunlit = smoothstep(0.064, 0.57, light);
        vec3 shadeGain = mix(vec3(0.52, 0.62, 0.88), vec3(0.78, 0.81, 1.04), sky);
        drop *= mix(vec3(1.), mix(shadeGain, vec3(1.19, 1.08, 1.), sunlit), deck);
        drop += sun * (2.5 * deck * ridge.y * light * sky * transmission.x);
      }
      // Keep the large shadow plane cool. Overlap a warmer middle
      // glaze with a narrower light on exposed folds of the same ridge.
      float windowLight = mix(shoulderLight, ridge.x, 0.56 * deck);
      float litEdge = smoothstep(0.38, 0.95, warm) * (0.11 + 0.89 * windowLight);
      vec3 shadeWash = mix(coolInk, vec3(1.18, 0.85, 0.88), shoulder);
      vec3 stain = mix(shadeWash, vec3(1.33, 1.08, 0.75), litEdge);
      drop *= mix(vec3(1.), stain, colourLoad * (1. - interior) * (1. - 0.58 * high));
      // Hold enough blue in the broad sun-facing planes for the
      // warm rim to stand out at midday. Lift only the open crest.
      if (overhead > 0.) {
        float opening = 0.57 * litEdge + 0.43 * crown;
        vec3 blue = vec3(0.175, 0.29, 0.48);
        vec3 pearl = vec3(0.385, 0.37, 0.355);
        vec3 summer = mix(blue, pearl, smoothstep(0.38, 0.94, opening));
        // Let the colour open back into haze behind the tall
        // buildings. Keep their profiles against the distant sky.
        drop *= mix(vec3(1.), summer, pressure * keyShape * detail);
      }
      float rimSlope = clamp(0.55 * dab.b + 1.4 * lip.y, -0.31, 0.31);
      drop *= 1. + glaze * relief * 0.46 * rimSlope * (0.33 + 0.67 * warm);
      // The thinner veil transmits more light along the lower rim.
      float transmitted = min(1., 1. - moisture + 0.58 * smoothstep(0.25, 0.71, throughBank.y));
      vec3 underwash = mix(vec3(0.33, 0.44, 0.63), vec3(1.64, 1.38, 1.10), transmitted);
      drop *= mix(vec3(1.), underwash, baseVeil * 0.70);
      // The same recess still sees diffuse light from overhead.
      float notch = hollow * (1. - roll);
      drop *= 1. - 0.22 * notch * vec3(1., 0.75, 0.20);
      drop += 0.10 * notch * (0.31 + 0.69 * sky) * (0.76 + 0.24 * lift) * (diffuse + shadeInk * shadeInk);
      // The tower can hide the sun while the roll still sees sky and
      // nearby clouds. Use the broad field slopes, without the lip's
      // bristle normals. Only the artist's bounce texture bends the wash.
      if (returnGain * form > 0.) {
        float slope = smoothstep(-0.10, 0.44, base - ceiling);
        float face = smoothstep(-0.21, 0.39, base - depth.y);
        float bend = 0.08 * bounceTexture * paint * relief * clamp(pull, -1., 1.);
        float exposed = smoothstep(0.21, 0.84, 0.50 * sky + 0.26 * slope + 0.24 * face + bend);
        // Reuse the long scattering paths to spread the light inside
        // the fold. Their difference from the direct path peaks in a
        // translucent shoulder and vanishes in clear air and dense core.
        float reach = mix(throughBank.y, throughBank.z, 0.48);
        float diffuseTurn = mix(exposed, reach, 0.20);
        float wrap = (throughBank.z - throughBank.x) * (0.32 + 0.68 * exposed);
        float below = (1. - slope) * (0.36 + 0.64 * face) * throughBank.z;
        vec3 fill = skyInk * (0.078 + 0.30 * diffuseTurn) + deckInk * (0.017 * wrap + 0.046 * below);
        // Roll off by luminance so all three channels fade together.
        // At gain <= 2 even the steepest part preserves light ordering.
        const vec3 y = vec3(0.2126, 0.7152, 0.0722);
        float room = max(0., 1. - 0.25 * dot(y, drop) / max(0.0001, dot(y, fill)));
        // Where the beam has died but the shorter scattered path still
        // reaches the shoulder, carry a warm glow just under the skin.
        float inside = throughBank.y - throughBank.x;
        float glow = inside * (0.34 + 0.66 * throughBank.y) * (0.32 + 0.68 * transmission.y);
        glow *= 0.54 * (0.24 + 0.76 * exposed);
        drop += (fill * (room * room) + glowInk * glow) * (returnGain * form);
      }
      colour += weight * drop;
      distanceSum += weight * d;
      // A direct ray can vanish before the last reflected light on
      // the shoulder. Carry that light to the brush only where the
      // city leaves the broad path open.
      shade += weight * (1. - min(1., max(direct, (0.19 * shoulder) * transmission.y)));
      // Keep the broad warp and the individual puff's firmness at
      // the same optical depth as the colour. No per-step atlas taps.
      brush += weight * vec2(pull, 1. - 0.72 * soft);
      drySum += weight * mark.y;
      // Average fine breaks in the wet brush over the same droplets as
      // the colour. A single depth at a thin rim jumps between banks.
      if (through > 0.16 && mark.y < 0.98)
        fibres += weight * (1. - mark.y) * (textureLod(tShape, p / 154., 0.).r - 0.465);
      // Preserve a translucent foreground separately. A wall between
      // banks should be veiled only by the droplets in front of it.
      if (first < 0. && through < 0.985) first = d;
      if (first < 0. || d - first < 95.) close += weight * vec2(d, 1.);
    }
    float alpha = 1. - through;
    if (alpha < 0.001) return;
    face /= alpha * (1. - 0.5 * alpha);
    // Let whole groups share the cool pigment. Two overlapping fields
    // of light follow the broken front plane and the longer sun path.
    float distanceM = distanceSum / alpha;
    float pressure = paint * keyShape * day * smoothstep(0.37, 0.93, alpha) * face.z;
    float strength = pressure * (1. - smoothstep(820., 3660., distanceM));
    float lightAt = 0.52 * face.x + 0.48 * face.y;
    // Carry a cooler half-tone into the light. Overlap the two
    // transitions inside a bank, leaving thin curls alone.
    float wet = smoothstep(0.74, 0.98, alpha) * (0.24 + 0.76 * face.w);
    float shoulder = smoothstep(0.36 - 0.072 * wet, 0.71 + 0.14 * wet, lightAt);
    float cap = smoothstep(0.63 - 0.04 * wet, 0.83 + 0.17 * wet, lightAt);
    // Sunlight that passes through several layers has less contrast
    // than the unbroken beam along a thin edge.
    float incident = 1. - shade / alpha;
    float throughLight = smoothstep(0.14, 0.68, incident);
    vec3 lit = colour / alpha;
    vec3 shadeBase = mix(deep, shadeInk, 0.28 + 0.52 * shoulder);
    vec3 pearl = mix(halfTone, crest, 0.52 * cap);
    vec3 pigment = mix(shadeBase, pearl, 0.62 * shoulder + 0.38 * cap);
    // Keep the sky's return through the shade and the local hue in
    // sunset light. Avoid pushing a silver lining past the crest.
    vec3 onFace = clamp(pigment * pigment, 0.22 * lit, 1.65 * lit);
    colour = mix(colour, alpha * onFace, strength * (0.72 + 0.09 * face.w));
    vec3 excess = max(vec3(0.), colour - alpha * shadeInk * shadeInk);
    colour -= strength * face.w * (0.56 - 0.63 * throughLight) * excess;
    // A cool shared underside, a separate half-tone, and a much
    // smaller sunlit cap. Keep the long path glow at the wispy rim.
    planes /= alpha * (1. - 0.5 * alpha);
    float openFace = 0.46 * planes.x + 0.26 * planes.y + 0.28 * face.y;
    float level = 0.66 * openFace + 0.34 * lightAt;
    // Normalise by (1 - T^4) / 4. Keep a shared shadow under the
    // projecting folds and soften the turn on more translucent puffs.
    folds *= 4. / (alpha * (1. + through) * (1. + through * through));
    float highBank = face.w * (1. - smoothstep(1650., 5200., distanceM));
    float daylight = highBank * highSun;
    float turn = 0.53 * folds + 0.21 * level + 0.26 * face.y - 0.086 * planes.z;
    // A crest can catch light independently of the shadow across its
    // parent. Keep the broader sky and sun gradients under that turn.
    turn = mix(turn, 0.66 * folds + 0.18 * planes.x + 0.11 * face.y + 0.05 * planes.y, highSun);
    level = mix(level, turn, highBank);
    float centre = mix(0.54, 0.52 + 0.12 * highSun, highBank);
    float width = mix(0.12, 0.08 + 0.21 * (1. - face.z), highBank);
    width *= 1. - 0.46 * daylight;
    float breakLight = smoothstep(centre - width, centre + width, level);
    // A short, loaded edge where one head crosses another. The rest
    // of the fold runs into the half-tone with the puff’s own softness.
    float bodyTurn = smoothstep(0.10, 0.62, face.y) * (1. - 0.68 * planes.z);
    float brushLoad = smoothstep(0.53, 0.84, face.z) * smoothstep(0.27, 0.71, planes.x);
    float edgeWidth = mix(0.11, 0.03, brushLoad);
    float edgeMid = 0.59 + 0.072 * (1. - bodyTurn);
    float foldLight = smoothstep(edgeMid - edgeWidth, edgeMid + edgeWidth, level);
    breakLight = mix(breakLight, foldLight, 0.82 * daylight);
    // Reserve white for a fold exposed to both sun and skylight.
    float bright = smoothstep(mix(0.72, 0.65, highBank), 0.94, mix(openFace, level, highBank))
      * smoothstep(0.16, 0.65, incident);
    float trough = planes.z * (1. - breakLight);
    vec3 shadowWash = mix(shadeInk, deep, 0.19 + 0.36 * trough + 0.13 * highBank);
    // Let the blue shade run across several heads. Soften the half-tone
    // underneath the shorter white turn, keeping warm palettes warm.
    float skyReturn = clamp(0.38 * planes.y + 0.42 * level + 0.20 * face.y, 0., 1.);
    float halfTurn = 0.21 * skyReturn + 0.18 * openFace + 0.61 * level;
    float waterLight = smoothstep(0.08, 0.92, halfTurn);
    float wash = smoothstep(0.22 - 0.11 * daylight, 0.53 + 0.12 * daylight, level);
    float halfMix = mix(0.44 - 0.18 * highBank + 0.28 * breakLight, 0.05 + 0.72 * waterLight, daylight);
    vec3 grey = mix(shadeInk, halfTone, halfMix);
    shadowWash.g += daylight * 0.32 * max(0., shadowWash.b - shadowWash.g);
    grey.g += daylight * 0.02 * max(0., grey.b - grey.g);
    vec3 sunlit = mix(halfTone, crest, mix(0.10 + 0.77 * bright, 0.04 + 0.64 * bright, daylight));
    breakLight *= 1. - daylight * 0.85 * (1. - smoothstep(0.06, 0.26, incident));
    wash = mix(wash, 0.20 + 0.80 * smoothstep(0.02, 0.78, halfTurn), daylight);
    vec3 layer = mix(shadowWash, grey, wash);
    layer = mix(layer, sunlit, 0.89 * breakLight);
    // Soft sky return across the large shadow, keeping a little of the
    // pressure averaged through the same droplets as the colour.
    float air = 0.24 * face.y + 0.42 * planes.x + 0.34 * planes.y;
    float pigmentAt = clamp(brush.x / alpha, -1., 1.);
    float quiet = daylight * (1. - smoothstep(0.13, 0.51, level));
    vec3 pale = mix(shadeInk, halfTone, 0.03 + 0.48 * air);
    vec3 pool = mix(pale, deep, 0.07 + 0.30 * planes.z);
    layer = mix(layer, pool, 0.11 * quiet);
    layer *= 1. + 0.10 * quiet * pigmentAt * smoothstep(120., 640., distanceM);

    float model = strength * mix(0.37, 1.06, face.w);
    // Low sun needs more of the warm light transmitted through the bank.
    float load = mix(0.72 * model, pressure * highBank * (0.56 + 0.44 * highSun), face.w);
    colour = mix(colour, alpha * layer * layer, min(load * (1. + 0.23 * daylight), 1.));
    colour *= 1. + model * (0.08 * bright - 0.19 * trough - 0.14 * (1. - planes.x));
    gl_FragColor = vec4(colour, alpha);
    depths = vec4(distanceSum, 21. * alpha, shade, alpha);
    // Use local pressure at the silhouette. Keep the existing pigment
    // guide inside the cloud and the cast-shadow range above one.
    brush.y = mix(drySum, brush.y, smoothstep(0.78, 0.995, alpha));
    brush.x += 1.75 * fibres * (1. - smoothstep(0.62, 0.92, alpha));
    // Only the city shadow drives this mark. Hold the two sides
    // of a cast edge apart after integration through several folds.
    // The ordinary firmness fits below one. A loaded edge continues
    // the same ramp above one without spending a new texture channel.
    float cityCover = clamp(castSum / alpha, 0., 1.);
    float edge = smoothstep(0.01, 0.46, cityCover) * hazeShadowStrength * paint;
    brush.y = mix(brush.y, 2. * alpha, edge);
    foreground = vec4(close, brush);
  }
`;

export class CloudVolume implements VolumeRenderer {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    count: 3, type: THREE.HalfFloatType, depthBuffer: false,
  });
  private readonly pass: ShaderPass;
  private readonly chords?: CloudChords;
  private readonly analytic?: ShaderPass;
  private readonly mode = new URLSearchParams(location.search).get('clouds');
  private mesh?: CloudMesh;
  private surface?: ShaderPass;
  private fill?: CloudFill;
  private sparse?: ShaderPass;
  private readonly screen = cloudScreen();
  private packed?: THREE.ShaderMaterial;
  useMesh = false;
  useChords = false;
  private readonly body: ShaderPass;
  private readonly paint = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  readonly colourShift = this.paint.texture;
  private readonly stepScale = new THREE.Uniform(1);
  private readonly detailed = new THREE.Uniform(false);
  private scale = 0.5;

  private readonly brushOrigin = new THREE.Vector3();
  private readonly streaks: THREE.DataTexture;
  private lastSeed?: number;

  constructor(private readonly clouds: CloudsEffect, private readonly canopy: CloudLight) {
    const vertexShader = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
    const { data, size } = cloudImpressions();
    const strokes = this.streaks = new THREE.DataTexture(data, size, size);
    strokes.name = 'Soar2 · cloud washes';
    strokes.wrapS = strokes.wrapT = THREE.RepeatWrapping;
    strokes.magFilter = THREE.LinearFilter;
    strokes.minFilter = THREE.LinearMipmapLinearFilter;
    strokes.generateMipmaps = strokes.needsUpdate = true;
    this.body = new ShaderPass(new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false, vertexShader, fragmentShader: cloudBody,
      uniforms: {
        tCur: { value: this.target.textures[0] }, tCurDist: { value: this.target.textures[1] },
        tFront: { value: this.target.textures[2] }, colourWidth: clouds.uniforms.get('colourWidth')!,
        tStreaks: { value: strokes }, brushOrigin: { value: this.brushOrigin },
        sunWorld: clouds.uniforms.get('sunWorld')!,
        ccProjInv: clouds.uniforms.get('ccProjInv')!, ccViewInv: clouds.uniforms.get('ccViewInv')!,
        textureScale: clouds.uniforms.get('textureScale')!,
        skyBrushwork: clouds.uniforms.get('skyBrushwork')!, textureStrength: clouds.uniforms.get('textureStrength')!,
      },
    }));
    const original = new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false, vertexShader,
      fragmentShader: march,
      uniforms: {
        ...Object.fromEntries(clouds.uniforms), ...canopy.uniforms,
        tShape: clouds.field.uniforms.tShape, tDetail: clouds.field.uniforms.tDetail,
        stepScale: this.stepScale, detailed: this.detailed,
      },
    });
    this.pass = new ShaderPass(original);
    const mode = this.mode;
    if (mode === 'chords' || mode === 'shells') {
      this.useChords = true;
      const shells = mode === 'shells';
      this.chords = new CloudChords(clouds, shells);
      this.analytic = new ShaderPass(new THREE.ShaderMaterial({
        depthWrite: false, depthTest: false, vertexShader, fragmentShader: march,
        defines: shells ? { CHORDS: 1, PUFF_SHELLS: 1 } : { CHORDS: 1 },
        uniforms: { ...original.uniforms, tChords: { value: this.chords.texture } },
      }));
    }
  }

  private releaseMesh() {
    this.mesh?.dispose();
    this.surface?.dispose();
    this.fill?.dispose();
    this.sparse?.dispose();
    this.packed?.dispose();
    this.mesh = undefined;
    this.surface = undefined;
    this.fill = undefined;
  }

  private readonly rayStep = new THREE.Uniform(1);

  private surfaceMarch(defines: Record<string, number>, vertexShader?: string) {
    const [a, b, c] = this.mesh!.textures;
    const original = this.pass.fullscreenMaterial as THREE.ShaderMaterial;
    return new THREE.ShaderMaterial({
      depthWrite: false, depthTest: false, vertexShader: vertexShader ?? original.vertexShader,
      fragmentShader: march, defines: { CLOUD_MESH: 1, ...defines },
      uniforms: { ...original.uniforms, tBank0: { value: a }, tBank1: { value: b }, tBank2: { value: c },
        rayStep: this.rayStep, ...this.fill!.uniforms },
    });
  }

  setQuality(quality: Quality) {
    // High and Ultra use the same detailed cloud grid. Compact mobile
    // layouts keep the smaller memory footprint of the original pass.
    this.useMesh = this.mode === 'mesh' ||
      (this.mode === null && !layout && quality.cloudMesh && quality.cloudLight);
    if (!this.useMesh && this.mesh) this.releaseMesh();
    if (this.useMesh && !this.mesh) {
      this.mesh = new CloudMesh(this.clouds);
      this.fill = new CloudFill(this.mesh.textures[0]);
      this.surface = new ShaderPass(this.surfaceMarch({}));
      this.sparse = new ShaderPass(this.surfaceMarch({ SPARSE_RAYS: 1 }));
      this.packed = this.surfaceMarch({ SPARSE_RAYS: 1, PACKED_RAYS: 1 }, PACKED_VERTEX);
    }
    // Reduce the number of rays on the fast presets. The paint pass
    // still follows the density gradient at the full guide resolution.
    this.scale = quality.cloudMesh ? (quality.cloudLight ? 0.67 : 0.4375) : 0.3125;
    this.stepScale.value = quality.cloudLight ? 0.76 : quality.cloudMesh ? 1 : 1.45;
    this.detailed.value = quality.cloudLight;
  }

  render(renderer: THREE.WebGLRenderer, width: number, height: number) {
    const seed = this.clouds.field.paintSeed;
    if (seed !== this.lastSeed) {
      const rng = random(seed);
      this.brushOrigin.set(rng(), rng(), rng());
      this.lastSeed = seed;
    }
    this.canopy.update(renderer);
    const w = Math.ceil(width * this.scale), h = Math.ceil(height * this.scale);
    // Increase only the colour resolution. No extra optical rays or
    // resampling of depth. Limit the small stroke buffer to page size.
    this.paint.setSize(Math.min(width, 2 * w), Math.min(height, 2 * h));
    const filled = this.useMesh && optimized('cloudSparseRays');
    const target = filled ? this.screen : this.target;
    target.setSize(w, h);
    const tex = (this.body.fullscreenMaterial as THREE.ShaderMaterial).uniforms;
    [tex.tCur.value, tex.tCurDist.value, tex.tFront.value] = target.textures;
    if (filled) this.marchFilled(renderer);
    else if (this.useMesh && this.mesh && this.surface) {
      this.mesh.draw(renderer, w, h);
      this.surface.render(renderer, null, target);
    } else if (this.useChords && this.chords && this.analytic) {
      this.chords.draw(renderer, w, h);
      this.analytic.render(renderer, null, target);
    } else this.pass.render(renderer, null, target);
    this.body.render(renderer, null, this.paint);
    return target;
  }

  /** March every fourth ray, then every second, then all, each time only
   * where the last grid doesn't already show the cloud. See cloudFill.ts. */
  private marchFilled(renderer: THREE.WebGLRenderer) {
    const fill = this.fill!, { width, height } = this.screen;
    this.mesh!.draw(renderer, width, height);
    fill.setSize(width, height);
    this.rayStep.value = 4;
    this.sparse!.render(renderer, null, fill.coarse);
    this.rayStep.value = 2;
    fill.render(renderer, fill.middle, fill.coarse, 2, this.packed!);
    this.rayStep.value = 1;
    fill.render(renderer, this.screen, fill.middle, 1, this.packed!);
  }

  dispose() {
    this.canopy.dispose();
    this.releaseMesh();
    this.chords?.dispose();
    this.analytic?.dispose();
    this.pass.dispose();
    this.target.dispose();
    this.screen.dispose();
    this.paint.dispose();
    this.body.dispose();
    this.streaks.dispose();
  }
}
