import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import { CITY_CASCADE_GLSL } from '../../soar/src/pcf';
import { CITY_SHADOW_GLSL } from '../../soar/src/cityShadow';
import { TOWER_SHADOW_GLSL } from './skyline';
import { SOFT_ACTORS_GLSL } from './surfaceLight';
import { ACTOR_SHADOW_GLSL } from '../../soar/src/actorShadows';
import type { CloudsEffect, CloudShadowEffect } from '../../soar/src/cloudvol';
import type { OcclusionEffect } from '../../soar/src/takram';
import { CLOUD_SUN_GLSL, type CloudLight } from './cloudLight';

/** Horizon-based occlusion on the indirect light. Keep one horizon per
 * direction so a continuous wall doesn't block the same light three times.
 * Sample the painted surface at that horizon for a little reflected colour. */
export class ContactLight extends Effect {
  readonly soles: THREE.Matrix4;
  readonly rider: Float32Array;

  constructor(camera: THREE.PerspectiveCamera, controls: OcclusionEffect, clouds: CloudsEffect,
    luminous: THREE.Uniform<boolean>, private readonly shadows: CloudShadowEffect, canopy: CloudLight) {
    const casts = ['tActorMask', 'tPlayer', 'playerViewProj', 'soldierViewProj', 'playerOn', 'soldiersOn',
      'playerBias', 'sunShare', 'shadowBrushSoft', 'shadowBrushAmount',
      'tCityNear', 'cityNearOn', 'cityNearBias', 'cityNearNormalBias',
      'cityNearMatrix', 'tCityWide', 'cityWideOn', 'cityWideBias', 'cityWideNormalBias', 'cityWideMatrix'];
    const baked = ['tCityBaked', 'cityBakedOn', 'cityBakedRange', 'cityBakedMatrix', 'cityBakedBias'];
    const soles = new THREE.Matrix4();
    const rider = new Float32Array(10 * 4);
    super('ContactLight', /* glsl */ `
      uniform mat4 clipToView, worldToView, viewToWorld;
      uniform vec3 sunWorld, directLight;
      uniform vec3 skyLight[9];
      uniform float shadowStrength;
      uniform float aoIntensity, aoRadius;
      uniform vec4 riderJoints[10];
      uniform float brushwork, shadowBrushSoft, shadowBrushAmount;
      uniform bool luminous;
      // Every horizon and contact tap uses the same perspective camera.
      // Only x and y scale with screen position. Keep the off-axis offsets
      // and use conventional depth here even when the world draws reversed.
      vec3 surfaceViewAt(vec2 uv, float depth, mat4 projInv) {
        vec2 scale = vec2(projInv[0][0], projInv[1][1]);
        vec4 v = vec4((uv * 2.0 - 1.0) * scale + projInv[3].xy, projInv[3].z,
                      projInv[2].w * (depth * 2.0 - 1.0) + projInv[3].w);
        return v.xyz / v.w;
      }

      // At a silhouette use the neighbour closest in depth. Inside a
      // bend the resolved MSAA sample can sit slightly ahead of both
      // neighbours. Measure across the pair there, so that one sample
      // can't reverse the normal and draw a dotted shadow on the enamel.
      vec3 tangentAt(vec2 uv, vec2 stepUV, vec3 centre, float pixel, inout float bend, out vec2 pairDepth) {
        pairDepth = vec2(readDepth(uv - stepUV), readDepth(uv + stepUV));
        vec3 a = centre - surfaceViewAt(uv - stepUV, pairDepth.x, clipToView);
        vec3 b = surfaceViewAt(uv + stepUV, pairDepth.y, clipToView) - centre;
        vec3 side = abs(a.z) < abs(b.z) ? a : b;
        if (pixel <= 0.) return side;
        float change = abs(a.z - b.z);
        float continuous = 1. - smoothstep(4. * pixel, 8. * pixel, change);
        bend = max(bend, change * continuous);
        return mix(side, 0.5 * (a + b), continuous);
      }

      ${ACTOR_SHADOW_GLSL}
      ${SOFT_ACTORS_GLSL}
      ${CLOUD_SUN_GLSL}
      ${CITY_CASCADE_GLSL}
      ${CITY_SHADOW_GLSL}
      ${TOWER_SHADOW_GLSL}
      uniform float cityWideNormalBias;

      // The direct share feeds both the contact light and the aerial
      // perspective. Match the material even outside the live maps.
      float surfaceVisibility(vec3 world, vec3 n, float metres) {
        float wide = cityNearOn ? cityWideShare(metres) : 1.;
        float close = 1.;
        if (wide < 1.) {
          vec3 sc = (cityNearMatrix * vec4(world + n * cityNearNormalBias, 1.)).xyz;
          close = texture(tCityNear, vec3(sc.xy, sc.z + cityNearBias));
          if (wide == 0.) return close;
        }
        float shade;
        if (cityWideOn) {
          vec3 sc = (cityWideMatrix * vec4(world + n * cityWideNormalBias, 1.)).xyz;
          vec3 eye = (cityWideMatrix * viewToWorld[3]).xyz;
          shade = towerShadow(tCityWide, sc, eye, cityWideBias, world, n, metres);
        } else {
          shade = bakedCover(world + n * cityBakedBias.y, metres);
        }
        return mix(close, 1. - shade, wide);
      }

      // Same cosine convolution as Three's irradiance probe in the forward
      // materials. Resolve only the relative light on the geometric normal.
      vec3 skyAt(vec3 n) {
        return max(vec3(0.), 0.886227 * skyLight[0]
          + 1.023328 * (n.y * skyLight[1] + n.z * skyLight[2] + n.x * skyLight[3])
          + 0.858086 * (n.x * n.y * skyLight[4] + n.y * n.z * skyLight[5] + n.x * n.z * skyLight[7])
          + (0.743125 * n.z * n.z - 0.247708) * skyLight[6]
          + 0.429043 * (n.x * n.x - n.y * n.y) * skyLight[8]);
      }

      // The screen-space horizon loses the narrow gap under a planted
      // foot. Follow the posed sole, fading the heel and toe independently
      // as they rise. The compact core opens into a softer sky shadow.
      float soleShade(vec3 p, vec3 heel, vec4 span) {
        vec3 offset = p - heel;
        if (dot(offset, offset) > 0.25) return 0.;
        vec4 delta = soleOffset(p, heel, span);
        float support = 1. - smoothstep(0.016, 0.13, abs(delta.y));
        float radius = 0.135 + 0.043 * delta.w;
        float x = dot(delta.xz, delta.xz) / (radius * radius);
        float broad = 1. - smoothstep(0.05, 1., x);
        float core = 1. - smoothstep(0.02, 0.31, x);
        return support * (0.42 * broad + 0.58 * core);
      }

      // A tapered capsule follows each limb in world space. Let the shade
      // spread over the hide and fade as the limb lifts away. Take the
      // strongest contact so overlapping joints never double the shadow.
      float limbShade(vec3 p, vec4 a, vec4 b) {
        vec3 span = b.xyz - a.xyz;
        float t = clamp(dot(p - a.xyz, span) / max(dot(span, span), 1.e-6), 0., 1.);
        vec4 joint = mix(a, b, t);
        return 1. - smoothstep(0.6 * joint.w, 3.2 * joint.w + 0.045, distance(p, joint.xyz));
      }

      float riderShade(vec3 p) {
        float cover = limbShade(p, riderJoints[0], riderJoints[5]);
        for (int i = 0; i < 10; i += 5) {
          cover = max(cover, limbShade(p, riderJoints[i], riderJoints[i+1]));
          cover = max(cover, limbShade(p, riderJoints[i+1], riderJoints[i+2]));
          cover = max(cover, limbShade(p, riderJoints[i+2], riderJoints[i+3]));
          cover = max(cover, limbShade(p, riderJoints[i+4], riderJoints[i+4]));
        }
        return cover;
      }

      // A short, fixed ray fills the shadow-map bias at feet, leaves
      // and narrow ledges. Quantize taps to texel centres and reject a
      // surface behind the local horizon or too far in front of the ray.
      float contact(vec3 p, vec3 n, float pixel) {
        vec3 sun = mat3(worldToView) * sunWorld;
        float facing = dot(n, sun);
        if (shadowStrength <= 0. || sunWorld.y <= 0. || facing <= 0.05 || p.z < -35.) return 0.;
        float block = 0.;
        vec2 scale = 0.5 / vec2(clipToView[0][0], clipToView[1][1]);
        // The sun map handles longer shadows. Concentrate six taps at the
        // join and widen the depth interval as the gaps between taps grow.
        float reach = min(0.67, 0.18 + pixel * 14.);
        const float stepT = 1. / 7.;
        for (int i = 1; i < 7; i++) {
          float t = float(i) * stepT;
          vec3 q = p + sun * (reach * t * t + pixel);
          if (q.z > -0.10) break;
          vec2 uv = 0.5 + scale * q.xy / -q.z;
          if (any(lessThan(uv, vec2(0.))) || any(greaterThanEqual(uv, vec2(1.)))) break;
          uv = (floor(uv * resolution) + 0.5) * texelSize;
          vec3 hit = surfaceViewAt(uv, readDepth(uv), clipToView);
          float dz = hit.z - q.z;
          float thickness = 0.085 + 3. * pixel + t * t * 0.27;
          float above = smoothstep(0.45 * pixel, 1.8 * pixel, dot(hit - p, n));
          float overlap = smoothstep(-0.012 - 0.048 * t * t, max(pixel, 0.024 * t), dz)
                        * (1. - smoothstep(0.35 * thickness, thickness, dz));
          block = max(block, overlap * above * (1. - t * t));
          // Even complete coverage at the next tap cannot win.
          if (block >= 1. - (t + stepT) * (t + stepT)) break;
        }
        return block * smoothstep(0.05, 0.44, facing) * smoothstep(0., 0.14, sunWorld.y)
          * (1. - smoothstep(17., 35., -p.z)) * shadowStrength;
      }

      // A convex turn in the actual depth field exposes the neighbouring
      // face to the light. Reject silhouette gaps and coplanar triangles.
      // Work in metres, with a pixel footprint for subpixel corners.
      vec3 roll(vec3 p, vec3 n, vec2 uv, float width) {
        vec3 d = surfaceViewAt(uv, readDepth(uv), clipToView) - p;
        float lengthD = max(1e-5, length(d));
        float slope = dot(n, d) / lengthD;
        float edge = smoothstep(0.10, 0.73, -slope) * (1. - smoothstep(2., 6., lengthD / width));
        return edge * (d / lengthD - n * slope);
      }

      // Light returned by a nearby bright bank. Sample the same volume
      // used for clouds and their shadows, along a broad downward cone.
      float nearbyBank(vec3 p, vec3 n) {
        vec3 uv = (p - puffMin) / (puffMax - puffMin);
        vec3 d = (0.68 * n - vec3(0., 0.92, 0.)) / (puffMax - puffMin);
        float close = textureLod(tPuff, (uv + 62. * d).yxz, 1.).r;
        float far = textureLod(tPuff, (uv + 208. * d).yxz, 2.7).r;
        return smoothstep(0.09, 0.52, max(close, far)) * clamp(densityScale, 0., 1.);
      }

      void mainImage(const in vec4 colour, const in vec2 uv, const in float depth, out vec4 result) {
        result = colour;
        // In the resolved HDR buffer the lower half of alpha stores
        // coverage. Fully covered surfaces have the upper half free
        // for the direct share of their lighting, through to litHaze.
        result.a *= 0.5;
        if (depth >= 1.0 || colour.a < 1.) return;
        vec3 p = surfaceViewAt(uv, depth, clipToView);
        float distanceM = length(p);
        if (distanceM >= 4200.) return;
        float metres = max(0.001, -p.z * clipToView[1][1] * 2.0 * texelSize.y);
        float radius = min(aoRadius / metres, 0.1 * resolution.y);
        vec3 mask = texelFetch(tActorMask, ivec2(gl_FragCoord.xy), 0).rgb;
        // Leaves receive the sky, sun, cast shadows and root wash in
        // the material. Depth slopes across intersecting strips turn
        // them into black seams. Leave the roof under them on the full
        // path so a stem still blocks the light reaching the moss.
        if (mask.b > 0.5 && mask.g < 0.5) return;
        // Remember white NPCs before giving them the same lighting as green charcoal.
        bool npc = mask.b > 0.5 && mask.r > 0.5;
        if (npc) mask.rb = vec2(0.);
        bool fey = mask.b > 0.5;
        bool ambient = radius >= 1.5 && aoIntensity > 0. && -p.z < 400.;
        float footprint = mask.g > 0.5 && mask.r < 0.5 && !fey ? metres : 0.;
        float bend = 0.;
        vec2 xPair, yPair;
        vec3 dx = tangentAt(uv, vec2(texelSize.x, 0.), p, footprint, bend, xPair);
        vec3 dy = tangentAt(uv, vec2(0., texelSize.y), p, footprint, bend, yPair);
        vec3 n = normalize(cross(dx, dy));
        vec3 world = (viewToWorld * vec4(p, 1.)).xyz;
        vec3 normal = mat3(viewToWorld) * n;
        // Unlit attachments are the only geometry without a shadow receiver.
        if (playerOn > 0.5 && mask.r > 0.5) {
          float light = pastSoldiers(world) * cloudSun(world, sunWorld, 0.7).y;
          result.rgb *= 1. - (1. - light) * sunShare;
        }
        // Reject shallow self-occlusion where the two slopes disagree.
        // A deep recess can still intercept the light at the same joint.
        float threshold = 0.06 + 0.46 * smoothstep(0.12 * metres, 0.75 * metres, bend);
        float reach = metres * radius;
        float shade = 0.0;
        vec3 reflected = vec3(0.0);
        vec3 sky = skyAt(normal);
        vec3 bent = vec3(0.);
        // Fixed opposed spokes, with closer spacing near the point of contact.
        // No jitter or history to trail the wings during a fast turn.
        vec2 axis = vec2(0.9659258, 0.258819);
        for (int i = 0; ambient && i < 6; ++i) {
          float horizon = 0.0;
          vec2 source = uv;
          // Keep the three inner samples in place. The outer ring at
          // the full radius had just 1.7% weight at that distance,
          // often less after following the depth down a sloping face.
          for (int j = 1; j <= 3; ++j) {
            float fraction = float(j) * 0.25;
            float stride = max(float(j), radius * fraction * fraction * fraction);
            vec2 offset = round(axis * stride);
            vec2 tap = uv + offset * texelSize;
            if (any(lessThanEqual(tap, vec2(0.0))) || any(greaterThanEqual(tap, vec2(1.0)))) continue;
            // The inner ring often lands on an axial neighbour
            // already read for the normal. Keep the exact depth,
            // including at a discontinuity. Diagonals and longer
            // strides still sample their own texel.
            float prior;
            if (j == 1 && abs(offset.x) + abs(offset.y) == 1.) {
              prior = offset.x == 0. ? (offset.y < 0. ? yPair.x : yPair.y)
                                    : (offset.x < 0. ? xPair.x : xPair.y);
            } else prior = readDepth(tap);
            vec3 ray = surfaceViewAt(tap, prior, clipToView) - p;
            float d = max(length(ray), 0.001);
            float elevation = max((dot(n, ray) - 0.25 * metres) / d - threshold, 0.0);
            float block = elevation * (1.0 - smoothstep(0.06 * reach, 1.08 * reach, d));
            if (block > horizon) {
              // Even the closest tap traces a dark outline around the rider.
              // Reject Fey on every ring, retaining the NPC's self-shading.
              if (!fey) {
                vec3 tag = texelFetch(tActorMask, ivec2(gl_FragCoord.xy + offset), 0).rgb;
                if (tag.g + tag.b > 1. && (!npc || tag.r < 0.5)) continue;
              }
              horizon = block;
              source = tap;
            }
          }
          shade += horizon;
          if (horizon > 0.0) {
            vec4 hit = textureLod(inputBuffer, source, 0.0);
            bent -= horizon * vec3(axis, 0.);
            // Compare the neighbour's actual outgoing radiance to the sky
            // that it replaces. Never reflect across a mixed-coverage edge.
            vec3 incoming = max(hit.rgb, 0.) * 3.141593;
            // A single diffuse return, bounded to keep a hot specular
            // texel from lighting a whole crevice. Keep its hue by
            // compressing all channels with the same luminance ratio.
            const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
            float energy = max(1.e-6, dot(incoming + sky, luma));
            reflected += horizon * step(0.999, hit.a) * incoming / energy;
          }
          axis = mat2(0.5, 0.8660254, -0.8660254, 0.5) * axis;
        }
        float cosine = max(dot(sunWorld, normal), 0.);
        // At skyline distances the material already integrated the broad
        // sky and key. Fade the micro-glints before one sample spans
        // several changes of plane, particularly on lit tower ribs.
        float fade = 1. - smoothstep(360., 1040., distanceM);
        // The material already turns the light across the figure and
        // equipment. Four screen-space bevel taps here would draw bright
        // triangle boundaries down a curved pipe or through a face.
        vec3 turn = vec3(0.);
        if (!fey && mask.g < 0.5 && metres < 0.36) {
          vec2 width = vec2(clamp(0.065 / metres, 1., 7.), 0.);
          float span = width.x * metres;
          turn = roll(p, n, uv + width * texelSize, span) + roll(p, n, uv - width * texelSize, span)
               + roll(p, n, uv + width.yx * texelSize, span) + roll(p, n, uv - width.yx * texelSize, span);
          // Once the bevel is a fraction of a pixel, a one-pixel probe
          // would widen it into a flashing line across distant storeys.
          turn *= 1. - smoothstep(0.13, 0.36, metres);
        }
        float rounded = min(1., length(turn)) / (1. + 3. * metres);
        vec3 face = mat3(viewToWorld) * normalize(n + 1.35 * turn);
        float incidence = max(dot(sunWorld, face), 0.);
        float visibility = 1.;
        bool figure = !fey && playerOn > 0.5 && mask.g > 0.5 && brushwork > 0. && cosine > 0.;
        if ((cosine > 0. || rounded > 0.01) && shadowStrength > 0.) {
          visibility = surfaceVisibility(world, normal, distanceM);
          // A blocked beam cannot be further screened by actors or clouds.
          if (visibility > 0. && playerOn > 0.5 && mask.g < 0.5) visibility = min(visibility, softActors(world));
          if (visibility > 0.) visibility *= cloudSun(world, sunWorld, 0.7).y;
          // The materials return the rest of a weak shadow as skylight.
          visibility = mix(1., visibility, shadowStrength * (2. - shadowStrength));
        }
        // The contact ray only attenuates the remaining beam. Trace it
        // under Fey's boots, but keep her face free of depth creases.
        float contactShadow = fey || visibility <= 0. ? 0. : contact(p, n, metres);
        vec3 beam = directLight * cosine * visibility;
        float weight = smoothstep(1.5, 5.0, radius) * (1.0 - smoothstep(250.0, 400.0, -p.z));
        // Enough occlusion to group the locks and folds, without letting
        // individual depth triangles redraw the painted eye sockets.
        if (fey) weight *= 0.53;
        vec3 loss = vec3(shade) - reflected * (luminous ? 0.80 : 0.64);
        vec3 blocked = clamp(loss * ((fey ? 2.6 : 3.05) / 6.0) * weight * aoIntensity, -0.16, 0.87);
        // A surface in cast shadow receives the whole neighbour
        // response. Only the uncovered beam bypasses the horizon.
        vec3 skyFraction = sky / max(0.5 * beam + sky, vec3(1e-6));
        vec3 beamFraction = beam / max(beam + sky, vec3(1e-6));
        vec3 occlusion = (1. - blocked * skyFraction) * (1. - 0.87 * contactShadow * beamFraction);
        if (!fey && ambient && playerOn > 0.5 && distanceM < 18.) {
          float strength = min(1., aoIntensity) * (1. - smoothstep(8., 18., distanceM));
          if (npc && riderJoints[0].w > 0. && distance(world, riderJoints[0].xyz) < 1.6) {
            occlusion *= 1. - 0.60 * strength * riderShade(world) * skyFraction * vec3(1., 0.94, 0.83);
          } else if (!npc && soleLines[0].w > 0. && normal.y > 0.55) {
            float planted = max(soleShade(world, soleLines[0].xyz, soleLines[1]),
                                soleShade(world, soleLines[2].xyz, soleLines[3]));
            float ground = planted * smoothstep(0.55, 0.90, normal.y) * strength;
            occlusion *= 1. - 0.82 * ground * (0.49 + 0.40 * skyFraction) * vec3(1., 0.94, 0.83);
          }
        }
        if (shade > 0.) {
          vec3 open = normalize(normal + 0.38 * mat3(viewToWorld) * bent);
          vec3 returnLight = skyAt(open) / max(sky, vec3(1e-6));
          occlusion *= mix(vec3(1.), clamp(returnLight, 0.55, 1.35), weight * min(1., shade) * skyFraction);
        }
        // Let sunlit corners catch a thin highlight. A recess, a flat
        // painted detail or an isolated silhouette casts no such light.
        float rim = pow(1. - clamp(dot(-normalize(p), n), 0., 1.), 4.);
        if (fade > 0.) {
          vec3 edge = directLight * max(0., incidence - cosine) * visibility;
          edge += max(vec3(0.), skyAt(face) - sky);
          vec3 reflectedSky = skyAt(reflect(mat3(viewToWorld) * normalize(p), face));
          float bank = normal.y < 0.95 ?
            nearbyBank(world, normal) * (1. - smoothstep(0.05, 0.95, normal.y)) : 0.;
          vec3 under = skyAt(vec3(0., -1., 0.));
          vec3 upper = skyAt(vec3(0., 1., 0.));
          // Nearby clouds add to the deck light already in the probe.
          // Limit the return by the surface colour so dark paint and
          // contact shadows can't pick up a flat patch of cloud radiance.
          vec3 bounce = bank * min(0.06 * mix(under, upper, 0.32), 0.15 * max(result.rgb, 0.));
          vec3 glint = edge * (0.078 * rounded) + reflectedSky * (0.016 * rim + 0.008 * rounded);
          result.rgb += ((fey ? vec3(0.) : glint) + bounce) * fade;
        }
        result.rgb *= occlusion;

        // A light stroke inside the silhouette. Look toward the sun and
        // to either side of it. The brush presses down on the shoulders
        // of a curve and lifts as the light runs parallel to the edge.
        if (figure && visibility > 0.) {
          vec3 key = mat3(worldToView) * sunWorld;
          float facing = smoothstep(-0.14, 0.77, dot(normalize(p), key));
          vec2 towards = key.xy / max(0.26, length(key.xy));
          vec2 radiusUV = texelSize * clamp(0.010 / metres, 1., 3.5);
          vec2 offset = towards * radiusUV;
          vec2 fan = vec2(-towards.y, towards.x) * radiusUV * 2.;
          float inside = textureLod(tActorMask, uv - 1.55 * offset, 0.).g;
          float contour = 1. - 0.68 * textureLod(tActorMask, uv + 0.78 * offset, 0.).g
                             - 0.32 * textureLod(tActorMask, uv + 1.64 * offset, 0.).g;
          vec2 centre = uv + 1.4 * offset;
          float openArc = 1. - 0.5 * (textureLod(tActorMask, centre + fan, 0.).g
                                    + textureLod(tActorMask, centre - fan, 0.).g);
          // Leave gaps between the locks. A grazing normal alone can't
          // distinguish an exposed outline from the side of a tiny fold.
          // The lower sun can hold a longer stroke of amber. Keep the
          // stronger high key just on the turns that face it directly.
          float highSun = smoothstep(0.36, 0.77, sunWorld.y);
          float lift = smoothstep(0.10 + 0.19 * highSun, 0.96, openArc);
          float glancing = rim * smoothstep(-0.32, 0.58, dot(n, key));
          float catchLight = max(contour * (0.17 + 0.69 * lift), glancing * (0.12 + 0.42 * lift));
          catchLight *= 0.29 + 0.71 * inside;
          float touch = facing * min(1., 1.6 * brushwork) * visibility * (1. - contactShadow)
                      * smoothstep(0., 0.32, cosine);
          float strength = 0.146 - 0.09 * highSun;
          result.rgb += directLight * (strength * touch * catchLight) * occlusion;
        }

        // Estimate the visible beam's share before aerial scattering.
        // Filter out the residual skylight in penumbrae and ease into
        // the far skyline as the depth normals lose precision.
        const vec3 y = vec3(0.2126, 0.7152, 0.0722);
        float power = dot(beam, y);
        if (power > 0.) {
          float sun = power / max(1e-6, power + dot(sky, y));
          sun *= visibility * (1. - contactShadow) * (1. - smoothstep(1950., 4200., distanceM));
          result.a += 0.5 * sun;
          // Return only the coloured part of the incident light.
          // Neutral illumination is unchanged, and no channel loses
          // energy when the sun comes out from behind a cloud.
          float peak = max(directLight.r, max(directLight.g, directLight.b));
          vec3 tint = directLight / max(peak, 1e-6);
          float neutral = min(tint.r, min(tint.g, tint.b));
          float strength = mix(0.54, 1.10, smoothstep(1.5, 12., distanceM)) * (0.37 + 0.63 * fade);
          result.rgb *= 1. + (tint - neutral) * (strength * sun);
        }
      }`, {
      blendFunction: BlendFunction.SRC,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['worldToView', new THREE.Uniform(camera.matrixWorldInverse)],
        ['soleLines', new THREE.Uniform(soles)],
        ['riderJoints', new THREE.Uniform(rider)],
        ['viewToWorld', new THREE.Uniform(camera.matrixWorld)],
        ['directLight', new THREE.Uniform(new THREE.Vector3())],
        ['skyLight', new THREE.Uniform(new THREE.SphericalHarmonics3().coefficients)],
        ...casts.map(name => [name, shadows.u(name)] as const),
        ...baked.map(name => [name, clouds.uniforms.get(name)!] as const),
        ...Object.entries(canopy.visibility),
        ['sunWorld', clouds.uniforms.get('sunWorld')!],
        ['brushwork', clouds.uniforms.get('skyBrushwork')!],
        ['shadowStrength', clouds.uniforms.get('hazeShadowStrength')!],
        ['clipToView', new THREE.Uniform(camera.projectionMatrixInverse)],
        ['aoIntensity', controls.uniforms.get('aoIntensity')!],
        ['aoRadius', controls.uniforms.get('aoRadius')!],
        ['luminous', luminous],
      ]),
    });
    this.soles = soles;
    this.rider = rider;
    shadows.useSurfaceMask();
  }

  setLight(sun: THREE.DirectionalLight, sky: THREE.LightProbe) {
    this.uniforms.get('directLight')!.value.setFromColor(sun.color).multiplyScalar(sun.intensity);
    this.uniforms.get('skyLight')!.value = sky.sh.coefficients;
  }

  override setDepthTexture(depth: THREE.Texture | null) { this.shadows.setDepthTexture(depth); }
  override update(renderer: THREE.WebGLRenderer) { this.shadows.update(renderer); }
}
