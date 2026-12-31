import * as THREE from 'three';
import { skyline } from './skyline';
import { FOOTING_LIGHT, RoofFootings } from './roofFootings';
import type { Quality } from '../../soar/src/quality';
import { BED_HEIGHT, BED_WIDTH, CAST_DEPTH, CAST_HEIGHT, CAST_WIDTH, castMap, weatherMap } from './concreteMaps';

const surface = /* glsl */ `
  uniform highp sampler2DArray tCast, tWeather;
  uniform bool deepRelief;
  ${FOOTING_LIGHT}

  #if defined(USE_SHADOWMAP) && defined(SHADOWMAP_TYPE_PCF) && NUM_DIR_LIGHT_SHADOWS > 1
    // Pair adjacent weights of a sliding 1,2,1 tent. Four hardware
    // comparisons reconstruct the entire tent, even on the penumbra.
    float roofTent(highp sampler2DShadow map, vec2 size, vec4 coord, float bias, vec2 level) {
      vec3 sc = coord.xyz / coord.w;
      #ifdef USE_REVERSED_DEPTH_BUFFER
        const float sense = -1.;
      #else
        const float sense = 1.;
      #endif
      vec2 f = fract(sc.xy * size - 0.5);
      vec2 a = 3. - 2. * f, b = 1. + 2. * f;
      vec2 left = ((2. - f) / a - 1. - f) / size;
      vec2 right = (1. + f / b - f) / size;
      float sum = 0.;
      for (int y = 0; y < 2; ++y) for (int x = 0; x < 2; ++x) {
        vec2 stepUV = vec2(x == 0 ? left.x : right.x, y == 0 ? left.y : right.y);
        float weight = (x == 0 ? a.x : b.x) * (y == 0 ? a.y : b.y);
        // At sunset the next texel can sample the same slab much
        // closer to the sun. Only relax comparisons on that side.
        float room = clamp(-sense * dot(level, stepUV), 0., 0.0002);
        sum += weight * texture(map, vec3(sc.xy + stepUV, sc.z + sense * (bias - room)));
      }
      return sum * 0.0625;
    }
  #endif

  // Pull shadow colour diagonally along the roof's own axes. Take
  // derivatives before branching so mip selection holds on narrow edges.
  float roofCover(float cover, float load) {
    vec2 sheet = vec2(dot(vWallX, vConcrete.xz), dot(vec2(-vWallX.y, vWallX.x), vConcrete.xz));
    vec2 uv = mat2(0.94, 0.342, -0.342, 0.94) * sheet / vec2(4.7, 3.1);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    if (load <= 0. || cover <= 0.027 || cover >= 0.973) return cover;
    vec4 daub = textureGrad(tWeather, vec3(uv, 1.), dx, dy) - 0.502;
    float paint = dot(daub.rba, vec3(1.22, 0.81, 0.32));
    // Preserve both ends of the ramp. Limiting the shift to less
    // than a quarter keeps coverage monotone through the turn.
    float t = (cover - 0.027) / 0.946;
    float moved = t + 4. * t * (1. - t) * clamp(paint, -0.226, 0.226);
    float width = 0.37 + 0.17 * daub.g;
    float pressed = mix(moved, smoothstep(0.5 - width, 0.5 + width, moved), 0.47);
    return mix(cover, 0.027 + 0.946 * pressed, load);
  }

  struct ConcreteSample {
    vec3 slope;
    vec3 pigment;
    float roughness;
    float sun;
    float cavity;
    float moisture;
    float moss;
    float tips;
    vec4 paint;
  };

  // Find the first crossing along the eye ray, then interpolate within
  // that interval. Keep the original gradients across divergent rays.
  vec2 concreteHit(vec2 uv, vec2 ray, vec2 dx, vec2 dy, float cosine, float layer) {
    float steps = mix(19., 5., cosine);
    float ds = 1. / steps;
    float gap = textureGrad(tCast, vec3(uv, layer), dx, dy).a;
    for (int i = 1; i <= 19; i++) {
      float z = float(i) * ds;
      float next = textureGrad(tCast, vec3(uv + ray * z, layer), dx, dy).a - z;
      if (next <= 0.) return uv + ray * (z + ds * next / max(gap - next, 1e-6));
      gap = next;
    }
    return uv + ray;
  }

  // The deck is a series of pours in the frame of the building. Keep
  // the relief of the cement paste even on presets without parallax.
  void finishCast(inout ConcreteSample s, vec2 pos, vec3 u, vec3 v, vec2 uv,
                  vec2 dx, vec2 dy, vec2 span, float layer, float range, vec4 pour, vec4 skin) {
    float local = 1. - smoothstep(9., 36., range);
    if (local <= 0. || !paintConcrete) return;
    bool roof = layer > 0.5;
    vec2 metresX = dx * span, metresY = dy * span;
    float foot = max(length(metresX), length(metresY));
    // Follow the shallow ripples left by the float. Break up damp
    // patches with finer mineral deposits and sparse shrinkage cracks.
    vec2 size = roof ? vec2(5.8, 4.6) : vec2(4.4, 8.3);
    vec4 lime = textureGrad(tWeather, vec3(pos / size + 0.033 * pour.gb, 0.), metresX / size, metresY / size);
    float detail = (1. - smoothstep(0.013, 0.072, foot)) * (1. - smoothstep(12., 21., range));
    if (!deepRelief && detail > 0.) {
      skin = textureGrad(tCast, vec3(uv + 0.055 * (pour.gb - 0.5), layer), dx, dy);
    }
    float mixTone = 0.54 * (pour.g - 0.5) + 0.31 * (lime.g - 0.5) + 0.15 * (lime.b - 0.5);
    float loss = smoothstep(0.02, 0.22, -mixTone + 0.22 * (lime.b - 0.5));
    float mineral = smoothstep(-0.02, 0.17, mixTone);
    float sand = detail * (skin.b - 0.53);
    float voids = detail * smoothstep(0.215, 0.58, skin.a);
    float crack = lime.a * (0.26 + 0.74 * detail);
    float wet = roof ? loss : smoothstep(0.37, 0.76, 0.64 * lime.r + 0.36 * pour.r);
    float load = 1.27 * local * (deepRelief ? 0.66 : 1.);
    vec3 tone = vec3(0.14, 0.105, 0.054) * mineral - vec3(0.182, 0.143, 0.106) * wet;
    tone += 0.13 * (lime.g - 0.5) + 0.13 * (lime.b - 0.5) + (0.83 + 1.07 * loss) * sand;
    s.pigment *= 1. + load * clamp(tone, vec3(-0.47), vec3(0.39));
    s.cavity *= 1. - load * min(0.53, 0.44 * voids + 0.69 * crack + 0.05 * loss);
    s.roughness = clamp(s.roughness + load * (0.092 * mineral - 0.082 * wet + 0.25 * voids), 0.32, 0.94);
    vec2 grit = detail * ((skin.rg * 255. - 128.) / 48.);
    vec2 swell = 0.061 * (lime.bg - 0.5) + 0.029 * (pour.gb - 0.5);
    vec2 incline = swell + clamp(grit, -0.24, 0.24) * (0.41 + 0.29 * loss);
    s.slope += load * (u * incline.x + v * incline.y);

    // A shallow control cut with two worn shoulders. Integrate over
    // the projected footprint so a thin joint recedes without flashing.
    if (!roof || vWallExtent.y < 3. || min(vWallExtent.x, vWallExtent.z) < 5.) return;
    vec2 x = vWallX, z = vec2(-x.y, x.x);
    vec2 slab = (vShelter.xz - 0.5) * vWallExtent.xz;
    vec2 spacing = vec2(4.85, 3.74);
    vec2 seam = (fract(slab / spacing + vec2(0.28, 0.55)) - 0.5) * spacing;
    bool first = abs(seam.x) < abs(seam.y);
    float delta = first ? seam.x : seam.y;
    if (abs(delta) > 0.16) return;
    vec2 axis = first ? x : z;
    vec2 tangent = vec2(axis.x, -axis.y);
    float width = max(0.003, 0.6 * (abs(dot(metresX, tangent)) + abs(dot(metresY, tangent))));
    // A trowel dragged along the damp shoulder leaves raised flecks
    // of cement. A different mix of grains breaks the exposed edge.
    vec2 rail = vec2(-tangent.y, tangent.x);
    mat2 pull = mat2(rail.x, tangent.x, rail.y, tangent.y);
    vec2 stroke = vec2(2.8, 1.37);
    vec4 mark = textureGrad(tWeather, vec3(pull * pos / stroke, 1.),
      pull * metresX / stroke, pull * metresY / stroke) - 0.502;
    float rake = min(1., 1.45 * brushwork) * clamp(2.45 * mark.r + 2.2 * mark.b + mark.a, -1., 1.);
    float chips = smoothstep(0.51, 0.87, lime.b + 0.68 * sand - 0.21 * rake);
    float reach = abs(delta + 0.006 * (lime.b - 0.5) + 0.002 * rake);
    float lip = 0.005 + 0.010 * chips;
    float trough = clamp((lip + width - reach) / (2. * width), 0., min(1., lip / width));
    float rim = 1. - smoothstep(0.0, 0.028 + 0.04 * chips + width, reach);
    float joint = 0.79 * local * (1. - smoothstep(0.024, 0.108, width));
    float scuff = 1. - smoothstep(0.012, 0.141, reach);
    float limeEdge = smoothstep(0.09, 0.54, rake + 0.41 * (lime.b - 0.5));
    vec3 dry = vec3(0.27, 0.22, 0.17) * limeEdge;
    s.pigment *= 1. + joint * scuff * (dry - vec3(0.092, 0.074, 0.055) * (1. + chips));
    joint *= 1. - 0.42 * limeEdge - 0.19 * (lime.g - 0.5);
    float bevel = joint * rim * (1. - trough);
    s.slope -= (u * tangent.x + v * tangent.y) * (0.39 * bevel * delta / max(width, reach));
    s.cavity *= 1. - 0.49 * joint * trough;
    s.pigment *= 1. + (0.18 + 0.21 * chips) * bevel - 0.33 * joint * trough;
  }

  ConcreteSample sampleConcrete(vec3 p, vec3 n) {
    vec3 eye = cameraPosition - p;
    float range = length(eye);
    ConcreteSample result = ConcreteSample(vec3(0.), vec3(1.), 0.8, 1., 1., 0., 0., 0., vec4(0.));
    // Project in world metres. Repeated instances can be rotated and
    // stretched independently, even within one continuous wall.
    vec3 X = vec3(1., 0., 0.), Y = X.zxy, Z = X.yzx;
    bool roof = abs(n.y) > 0.72;
    float layer = roof ? 1. : 0.;
    // Keep the same projection when a 45 degree face turns in view space.
    vec3 a = roof || abs(n.z) + 0.0001 > abs(n.x) ? X : -Z;
    vec3 b = roof ? -Z : Y;
    vec2 pos = vec2(dot(p, a), dot(p, b));
    vec2 span = vec2(${CAST_WIDTH}, ${CAST_HEIGHT.toFixed(1)});
    vec2 uv = pos / span + vec2(0.13, 0.07);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    result.pigment = vec3(1.19, 1.20, 1.17);
    // A single oblique impression on grazing planes. The actual
    // silhouette gets its broken edge from the depth-aware brush.
    float wet = min(1., 1.45 * brushwork);
    float skim = 1. - smoothstep(0.12, 0.51, abs(dot(n, eye)) / max(0.001, range));
    float load = wet * skim * (1. - smoothstep(65., 290., range));
    if (load > 0.) {
      mat2 along = roof ? mat2(0.84, 0.54, -0.54, 0.84) : mat2(0., 1., -1., 0.);
      vec2 face = along * pos + dot(p, cross(a, b)) * vec2(0.26, 0.46);
      vec2 fx = along * (dx * span), fy = along * (dy * span);
      vec2 size = roof ? vec2(12., 8.) : vec2(44., 21.);
      result.paint = load * (textureGrad(tWeather, vec3(face / size, 1.), fx / size, fy / size) - 0.502);
      result.pigment *= 1. + vec3(0.36, 0.015, -0.35) * result.paint.g + 0.27 * result.paint.r;
    }
    // The ruin kit batches service pipes and broken edges with walls.
    // On those faces use the kit's vertex colours and aggregate texture
    // to leave exposed aggregate on the fractures and enamel on pipes.
    if (vServicePipe > 0.5 || vRubble.x + vRubble.y > 0.) {
      if (vServicePipe > 0.5) {
        vec2 size = vec2(1.8, 4.8);
        vec4 wear = textureGrad(tWeather, vec3(pos / size, 0.), dx * span / size, dy * span / size);
        float rust = smoothstep(0.61, 0.88, 0.62 * wear.g + 0.38 * wear.r);
        result.pigment = mix(vec3(0.71, 0.88, 0.96), vec3(0.74, 0.32, 0.13), rust);
        result.roughness = 0.38 + 0.18 * wear.b + 0.29 * rust;
      } else result.pigment = vec3(1.19, 1., 0.91);
      return result;
    }
    if (range >= 1850.) return result;
    // Gradients along the surface for a unit change in each projected
    // coordinate. This also works on a battered wall or a sloping cap.
    vec3 u = a - n * dot(a, n), v = b - n * dot(b, n);
    if (!deepRelief) {
      // One broad measure of weathering on fast presets. Pores, scuffs
      // and multiple layers of runoff cannot all read at this scale.
      vec2 scale = span / (roof ? vec2(13.) : vec2(22., 38.));
      vec4 grain = textureGrad(tWeather, vec3(uv * scale, 0.), dx * scale, dy * scale);
      float age = 1. - smoothstep(110., 420., range);
      result.moisture = age * (0.33 + 0.32 * (grain.r - grain.g));
      result.pigment *= vec3(0.91, 0.93, 0.96) + age * (0.21 * (grain.g - 0.5));
      result.roughness = 0.74 - 0.17 * result.moisture;
      result.slope = 0.046 * age * (u * (grain.g - 0.5) + v * (grain.b - 0.5));
      finishCast(result, pos, u, v, uv, dx, dy, span, layer, range, grain, vec4(0.));
      return result;
    }
    eye /= max(range, 1.e-4);
    float cosine = clamp(dot(n, eye), 0., 1.);
    // On the fast presets keep the colour, pores and normal response
    // but skip both height-field ray walks, including their self shadows.
    float relief = deepRelief ? (1. - smoothstep(4., 21., range)) * smoothstep(0.035, 0.22, cosine) : 0.;
    // Different physical scales break up the small repeating cast.
    // Water travels down walls and pools in the low spots on a roof.
    vec2 scale = span / (roof ? vec2(8.3) : vec2(9.7, 10.3));
    vec4 weather = textureGrad(tWeather, vec3(uv * scale, 0.), dx * scale, dy * scale);
    vec2 small = span / 4.73;
    vec4 lime = textureGrad(tWeather, vec3(uv * small, 0.), dx * small, dy * small);
    vec2 large = span / (roof ? vec2(19.8) : vec2(36.7, 41.6));
    vec4 pour = textureGrad(tWeather, vec3(uv * large, 0.), dx * large, dy * large);
    // Metre-scale variations in the pour survive the loss of the fine
    // aggregate. Let runoff follow a wandering path over the whole face.
    vec2 wall = pos / (roof ? vec2(23.) : vec2(13.6, 32.));
    vec2 wx = dx * span / (roof ? vec2(23.) : vec2(13.6, 32.));
    vec2 wy = dy * span / (roof ? vec2(23.) : vec2(13.6, 32.));
    wall += 0.036 * (pour.gb - 0.5);
    vec4 mineral = textureGrad(tWeather, vec3(wall, 0.), wx, wy);
    // Offset the pore pattern slightly with the low-frequency part of
    // the pour. The fine cast follows a continuous surface across faces.
    uv += 0.053 * (vec2(pour.g, pour.b) - 0.5);
    vec2 depth = ${CAST_DEPTH} / span;
    if (relief > 0.) {
      vec2 ray = -vec2(dot(eye, u), dot(eye, v)) * depth / max(0.16, cosine);
      uv = concreteHit(uv, ray * relief, dx, dy, cosine, layer);
    }
    vec4 skin = vec4(0.);
    if (range < 21.) skin = textureGrad(tCast, vec3(uv, layer), dx, dy);
    // Trace up out of a recess toward the light. The city shadow maps
    // still supply all occlusion by other objects, including the flyer.
    float light = dot(n, shadowSun);
    if (relief > 0. && light > 0. && skin.a > 0.26) {
      vec2 ray = vec2(dot(shadowSun, u), dot(shadowSun, v)) * depth / max(0.08, light);
      float occlusion = 0.;
      for (int i = 1; i <= 4; i++) {
        float stepUp = skin.a * (float(i) * 0.22);
        float blocker = textureGrad(tCast, vec3(uv + ray * stepUp, layer), dx, dy).a;
        occlusion = max(occlusion, smoothstep(0.04, 0.19, skin.a - stepUp - blocker));
      }
      result.sun -= 0.54 * relief * occlusion * smoothstep(0.26, 0.49, skin.a);
    }
    vec2 slope = (skin.rg * 255. - 128.) / 48.;
    float fine = 1. - smoothstep(4., 21., range);
    float age = 1. - smoothstep(470., 1850., range);
    float pit = smoothstep(0.22, 0.68, skin.a) * fine;
    float fracture = max(lime.a, 0.61 * weather.a) * smoothstep(0.25, 0.63, weather.g);
    float pools = 0.56 * (1. - weather.g) + 0.28 * (1. - lime.g) + 0.16 * pour.b;
    float stain = 0., damp;
    if (roof) {
      damp = smoothstep(0.38, 0.78, pools);
    } else {
      // Reserve the extra weather sample for vertical runoff on walls.
      const vec2 run = vec2(1.77, 0.47);
      float streak = textureGrad(tWeather, vec3(wall * run, 0.), wx * run, wy * run).r;
      stain = smoothstep(0.32, 0.67, 0.42 * streak + 0.30 * mineral.r + 0.28 * weather.r);
      float tracks = 0.61 * weather.r + 0.24 * pour.r + 0.15 * lime.r;
      float runoff = smoothstep(0.31, 0.73, tracks);
      damp = 0.54 * runoff + 0.46 * smoothstep(0.39, 0.75, pools);
    }
    float moisture = clamp(0.68 * damp + 0.49 * stain + 0.28 * pit + 0.36 * fracture, 0., 1.);
    result.moisture = age * moisture;

    // Irregular hydration and thin islands of laitance. Keep the broad
    // variations visible after the grain disappears with distance.
    float cloud = 0.56 * weather.g + 0.29 * lime.g + 0.15 * lime.b;
    float washed = smoothstep(0.54, 0.67, cloud);
    float chalk = roof ? 0. : (1. - smoothstep(0.08, 0.23, weather.r));
    float exposed = smoothstep(0.48, 0.75, 0.5 * mineral.g + 0.28 * weather.b + 0.22 * pour.g);
    float value = 1.06 + 0.46 * (cloud - 0.5) + 0.55 * (pour.g - 0.5)
      + 0.21 * (washed - 0.3) + 0.21 * chalk + 0.32 * (mineral.g - 0.5);
    value *= 1. - 0.42 * moisture;
    value *= 1. - 0.68 * fracture;
    value *= mix(1., max(0.2, 1. + (skin.b - 0.53) * 2.7), fine);
    vec3 tint = mix(vec3(0.85, 0.93, 1.05), vec3(1.16, 1.045, 0.88), exposed);
    tint *= vec3(1.) - vec3(0.18, 0.093, 0.03) * moisture;
    // Let the colour of the pour show through, but group the pinholes
    // and weathering into the ground colour between strokes.
    result.pigment *= mix(vec3(1.), mix(value * tint, vec3(0.94, 0.96, 0.98), 0.78 * wet), age);
    // The cast stores physical slopes. Sample a coarser octave as well
    // so a grazing reflection breaks up across a slab from flight distance.
    vec2 wide = vec2(0.17, 0.12);
    vec2 reliefSlope = vec2(0.);
    if (range < 240.) reliefSlope = textureGrad(tCast, vec3(uv * wide, layer), dx * wide, dy * wide).rg;
    float middle = 1. - smoothstep(32., 240., range);
    slope = slope * fine * (1.26 + exposed) + (reliefSlope * 255. - 128.) / 75. * middle;
    vec2 turn = 0.17 * (vec2(mineral.b, weather.g) - 0.5) + 0.095 * (pour.gb - 0.5);
    slope += turn * age;
    result.slope = (u * slope.x + v * slope.y) * (1. - 0.86 * wet)
      + 0.14 * (u * result.paint.b + v * result.paint.a);
    result.cavity = 1. - age * (0.35 * pit + 0.30 * fracture + 0.13 * moisture);
    float roughness = (roof ? 0.66 : 0.69) + 0.32 * (lime.b - 0.5) + 0.16 * pit + 0.12 * exposed - 0.33 * moisture;
    result.roughness = mix(0.76, clamp(roughness, 0.32, 0.94), age);
    finishCast(result, pos, u, v, uv, dx, dy, span, layer, range, pour, skin);
    return result;
  }

  // Moss projects above the concrete surface. Trace down
  // from the top of the bed. Use the first intersection to avoid pulling
  // a hidden lobe through the side of a cushion at a grazing angle.
  vec2 mossHit(vec2 uv, vec2 ray, vec2 dx, vec2 dy) {
    float ds = deepRelief ? 0.1 : 1. / 6.;
    float gap = 1. - textureGrad(tCast, vec3(uv + ray, 2.), dx, dy).a;
    for (int i = 1; i <= 10; i++) {
      float h = 1. - float(i) * ds;
      float next = h - textureGrad(tCast, vec3(uv + ray * h, 2.), dx, dy).a;
      if (next <= 0.) return uv + ray * (h - ds * next / max(gap - next, 1e-6));
      gap = next;
    }
    return uv;
  }

  // The damp stone under a bank of moss cuts the sky return and
  // the direct beam separately. Pick out the dry side with a broken
  // warm stroke in the roof frame. Only sample the patch boundary.
  void mossMargin(inout ConcreteSample s, inout vec3 colour, inout float cover,
                  vec3 p, vec3 n, vec3 px, vec3 py, float growth, vec3 drift) {
    if (!paintConcrete || brushwork <= 0. || n.y <= 0.86 || growth <= 0.026 || growth >= 0.79
        || vServicePipe > 0.5 || vRubble.x + vRubble.y > 0.) return;
    float amount = min(1., 1.45 * brushwork) * smoothstep(0.86, 0.985, n.y)
      * (1. - smoothstep(7., 24., length(vViewPosition)));
    if (amount <= 0.) return;
    amount *= smoothstep(0.026, 0.16, growth) * (1. - smoothstep(0.44, 0.79, growth));
    const vec2 size = vec2(5.1, 3.4);
    // Pull across the roof at 22 degrees and filter in that same frame.
    vec2 along = vWallX * mat2(0.929, -0.37, 0.37, 0.929);
    mat2 sheet = mat2(along.x, -along.y, along.y, along.x);
    vec2 uv = sheet * p.xz / size;
    vec4 daub = textureGrad(tWeather, vec3(uv, 1.),
      sheet * px.xz * (1.35 / size), sheet * py.xz * (1.35 / size)) - 0.502;
    float drag = dot(daub.rba, vec3(0.97, 0.68, 0.47));
    float edge = growth + 0.27 * drift.r + 0.18 * drift.g + 0.38 * drag;
    float pad = amount * smoothstep(0.14, 0.40, edge);
    float lip = amount * (1. - smoothstep(0.027, 0.144, abs(edge - 0.20)));
    s.sun *= 1. - 0.31 * pad + 0.30 * lip;
    s.cavity *= 1. - 0.18 * pad + 0.06 * lip;
    colour *= 1. - vec3(0.19, 0.10, 0.) * pad + vec3(0.045, 0.11, 0.02) * lip;
    // Shift only partial coverage. Bare stone and full cushions stay put.
    cover += amount * clamp(4.6 * drag, -1., 1.) * cover * (1. - cover);
  }

  vec3 growMoss(inout ConcreteSample s, vec3 p, vec3 n, vec3 px, vec3 py, vec3 drift,
                float cover, float growth, float foot) {
    bool roof = abs(n.y) > 0.72;
    vec3 X = vec3(1.,0.,0.), Z = X.yzx;
    vec3 a = roof || abs(n.z) + 0.0001 > abs(n.x) ? X : -Z;
    vec3 b = roof ? -Z : X.zxy;
    vec3 u = a - n * dot(a, n), v = b - n * dot(b, n);
    mat2x3 plane = mat2x3(a, b);
    const float span = ${BED_WIDTH};
    const float height = ${BED_HEIGHT};
    vec2 uv = (p * plane + 0.087 * p.yz) / span + 0.048 * s.paint.ba;
    vec2 dx = (px * plane + 0.087 * px.yz) / span;
    vec2 dy = (py * plane + 0.087 * py.yz) / span;
    vec3 eye = normalize(cameraPosition - p);
    float cosine = max(0., dot(n, eye));
    float relief = deepRelief ? (1. - smoothstep(0.018, 0.064, foot)) * smoothstep(0.04, 0.23, cosine) : 0.;
    if (relief > 0.) {
      vec2 ray = vec2(dot(eye, u), dot(eye, v)) * (height / span) / max(0.19, cosine);
      uv = mossHit(uv, ray * relief * smoothstep(0., 0.54, cover), dx, dy);
    }
    vec4 bed = textureGrad(tCast, vec3(uv, 2.), dx, dy);
    const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
    vec4 bud = textureGrad(tCast, vec3(turn * uv * 2.37, 2.), turn * dx * 2.37, turn * dy * 2.37);
    vec2 slope = ((bed.rg * 255. - 128.) + 0.19 * ((bud.rg * 255. - 128.) * turn)) / 72.;
    float crest = 0.73 * bed.a + 0.27 * bud.a;
    float leaf = bed.b - 0.28 + 0.24 * (bud.b - 0.28);
    float wet = min(1., 1.45 * brushwork);
    leaf = mix(leaf, 0.22 * leaf + 0.58 * s.paint.r, wet);
    float clump = crest - 0.41 + 0.27 * leaf + 0.18 * s.paint.g;
    // Let moisture and pockets in the concrete shape the perimeter.
    // Retain the garden footprint under the existing stems.
    float edge = cover + 0.96 * clump + 0.32 * s.moisture + 0.26 * (1. - s.cavity);
    float fringe = smoothstep(0., 0.24, cover);
    float amount = smoothstep(0.29, 0.54, edge) * smoothstep(0., 0.18, growth) * fringe;
    if (vServicePipe > 0.5) amount *= smoothstep(0.61, 1.08, edge) * 0.68;
    float sun = dot(n, shadowSun), shade = 0.;
    if (relief > 0. && sun > 0.) {
      vec2 ray = vec2(dot(shadowSun, u), dot(shadowSun, v)) * (height / span);
      for (int i = 1; i <= 4; i++) {
        float d = 0.068 * float(i * i);
        float blocker = textureGrad(tCast, vec3(uv + d * ray, 2.), dx, dy).a;
        shade = max(shade, smoothstep(0.035, 0.18, blocker - bed.a - sun * d));
      }
    }
    float crown = smoothstep(0.10, 0.85, crest + 0.29 * leaf);
    float tone = 1.24 * drift.r + 0.62 * drift.g + 0.11 * (growth - 0.67) - 0.22 * s.moisture
      + 0.42 * s.paint.g;
    vec3 base = mix(vec3(0.024, 0.077, 0.042), vec3(0.090, 0.158, 0.043), smoothstep(-0.24, 0.12, tone));
    vec3 shoots = mix(vec3(0.066, 0.226, 0.054), vec3(0.266, 0.365, 0.062), smoothstep(-0.19, 0.21, tone));
    float tip = smoothstep(0.23, 0.82, bed.b);
    vec3 moss = mix(base, shoots, clamp(0.24 + 0.67 * crown + 0.38 * leaf, 0., 1.));
    moss *= vec3(0.67, 0.84, 0.92) * (0.66 + 0.45 * crown + 0.65 * leaf);
    // Damp margins and the contact beneath raised cushions.
    float contact = smoothstep(0., 0.37, edge) * fringe;
    s.cavity *= 1. - 0.38 * contact;
    s.sun *= 1. - 0.29 * contact * smoothstep(0., 0.27, crest);
    s.tips = max(tip, crown);
    s.moss = amount;
    s.roughness = mix(s.roughness, 0.94, amount);
    s.slope = mix(s.slope, (1.38 - 0.87 * wet) * (u * slope.x + v * slope.y)
      + 0.28 * (u * s.paint.r + v * s.paint.g), amount);
    s.sun = mix(s.sun, 1. - relief * shade * 0.59, amount);
    s.cavity = mix(s.cavity, 0.72 + 0.28 * crown, amount);
    return moss;
  }

  // Rooftop fittings use the same kit as the towers. The extent is flat
  // across the instance, so tall storeys can skip even the derivatives.
  void fittingLight(vec3 n, vec3 sun, float facing, float wall, float distanceM,
                    float shelter, vec3 bounce, inout vec3 direct, inout vec3 indirect) {
    if (!paintConcrete || brushwork <= 0. || vWallExtent.y >= 8.) return;
    vec3 dx = dFdx(vShelter), dy = dFdy(vShelter);
    float load = min(1., 1.45 * brushwork) * wall * (1. - smoothstep(8., 24., distanceM))
      * (1. - smoothstep(4., 8., vWallExtent.y));
    if (load <= 0. || vServicePipe > 0.5 || vRubble.x + vRubble.y > 0.) return;

    // Tilt the warm plane towards the sun. A recess lowers the reach
    // of that light. Work in the cabinet's frame, independent of the eye.
    vec2 across = vec2(-n.z, n.x);
    vec2 tangent = across * mat2(vWallX, vec2(-vWallX.y, vWallX.x));
    float slant = 0.20 + 0.44 * dot(across, sun.xz);
    float run = dot(tangent, vShelter.xz - 0.5);
    float turn = vShelter.y + slant * run - 0.40 - 0.37 * shelter + 0.12 * facing;
    float foot = 1. - smoothstep(0.035, 0.22, vShelter.y);
    float drag = 0.;
    // Only the turn and the plinth need bristles. The possible shift
    // is at most 0.15, including the last tips of the raised edge.
    if ((turn > -0.23 && turn < 0.34) || foot > 0.) {
      vec2 size = vec2(2.48, 1.72);
      vec2 span = tangent * vWallExtent.xz;
      mat3x2 pull = mat3x2(vec2(1., slant) * span.x, vec2(0., vWallExtent.y), vec2(1., slant) * span.y);
      vec2 uv = pull * (vShelter - vec3(0.5, 0., 0.5)) / size;
      // Average the finest bristles as they shrink on a turning face.
      // Keep the broad division between sun and shadow in panel space.
      vec2 px = pull * dx / size, py = pull * dy / size;
      float fine = smoothstep(1.e-6, 1.6e-5, max(dot(px, px), dot(py, py)));
      float mip = 1. + 0.85 * fine;
      vec4 daub = textureGrad(tWeather, vec3(uv, 1.), px * mip, py * mip) - 0.502;
      drag = clamp(dot(daub.rba, vec3(1.18, 0.72, 0.38)), -0.5, 0.5) * (1. - 0.29 * fine);
    }
    float ridge = turn + 0.30 * drag;
    float light = 0.55 * smoothstep(-0.30, 0.32, turn) + 0.45 * smoothstep(-0.071, 0.085, ridge);
    float lip = 1. - smoothstep(0.013, 0.125, abs(ridge - 0.06));
    float shade = min(1., shelter + 0.22 * foot);
    // Scale the beam after cast and cloud shadows. Only the return
    // from below can lift the cool foot of a fully shaded panel.
    direct *= 1. + load * (mix(vec3(-0.44, -0.47, -0.29), vec3(0.32, 0.37, 0.42), light)
      + 0.34 * lip - 0.37 * shade + 0.26 * foot * drag);
    indirect *= 1. + load * (mix(vec3(-0.11, 0.11, 0.44), vec3(0.36, 0.30, 0.18), light)
      + 0.18 * lip - 0.43 * shade);
    indirect += load * bounce * vec3(0.012, 0.017, 0.042) * (1. - light) * (0.32 + 0.60 * foot);
  }

  // GGX distribution with correlated Smith visibility. The underlying
  // concrete is a dielectric. The rain film is lit separately.
  vec3 concreteReflection(vec3 n, vec3 eye, vec3 beam, vec3 sun, float roughness) {
    vec3 h = normalize(sun + eye);
    float nl = max(0., dot(n, sun)), nv = max(0., dot(n, eye));
    float nh = clamp(dot(n, h), 0., 1.);
    float a = roughness * roughness, a2 = a * a;
    float den = 1. + nh * nh * (a2 - 1.);
    float d = a2 / (PI * den * den);
    float vis = 0.5 / max(1.e-4, nl * sqrt(nv * nv * (1. - a2) + a2)
                              + nv * sqrt(nl * nl * (1. - a2) + a2));
    float f = 0.04 + 0.96 * pow(1. - clamp(dot(eye, h), 0., 1.), 5.);
    return beam * (nl * d * vis * f);
  }
`;

// Use the shared cascade and actor coverage for direct light. Keep the
// irradiance of the sky probe independent of the sun visibility test.
const lighting = /* glsl */ `
  #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0
    vec3 n = geometryNormal * mat3(viewMatrix);
    vec3 eye = geometryViewDir * mat3(viewMatrix);
    vec3 sun = normalize(shadowSun);
    float distanceM = length(vViewPosition);
    float shelter = max(wallShelter, slabShelter());
    // A fully exposed point needs neither slice of the opening map.
    if (shelter > 0.) shelter *= 1. - 0.88 * openSide();
    float fade = smoothstep(0.35, 1., distanceM / max(1., windowFadeDistance));
    float access = 1. - mix(windowDepth, 0.46, fade) * shelter;
    vec3 occlusion = wallAO * wallAO * (access * stone.cavity);
    vec3 sky = max(shGetIrradianceAt(n, lightProbe), 0.) * skyAccess;
    // Open surfaces see a broad, coloured sky. The sheltered concrete
    // under a ledge receives softer light reflected off the cloud deck.
    vec3 below = max(shGetIrradianceAt(vec3(0., -1., 0.), lightProbe), 0.);
    vec3 indirect = reflectedLight.indirectDiffuse * occlusion * (0.76 + 0.24 * access);
    indirect += diffuseColor.rgb * RECIPROCAL_PI * below * (0.23 * shelter * stone.cavity);
    float facing = dot(planeNormal, sun);
    float visibility = smoothstep(0., 0.085, facing) * stone.sun;
    // Shadow projection is clamped near sunset for stability. Shade the
    // surface with the visible sun, even when it is lower than that.
    // Shift only the penumbra. A fully blocked beam stays blocked.
    float penumbra = soarCast + soarCast * (1. - soarCast) * clamp(2.4 * stone.paint.b, -0.9, 0.9) * (1. - roofLoad);
    vec3 beam = directionalLights[0].color * visibility * (1. - penumbra);
    // Rough diffuse reflection with retroreflection at grazing light.
    float nl = max(0., dot(n, sun));
    float grazing = max(0., dot(eye, sun) - dot(n, eye) * nl);
    float variance = stone.roughness * stone.roughness;
    float diffuseLobe = 1. - 0.5 * variance / (variance + 0.33)
      + 0.45 * variance / (variance + 0.09) * grazing / max(0.18, max(nl, dot(n, eye)));
    vec3 direct = diffuseColor.rgb * beam * (RECIPROCAL_PI * nl * diffuseLobe);
    // Sunlit stone holds a little warmth. Cool the sky return under
    // overhangs, leaving the moss and its transmitted light distinct.
    float mineral = 1. - 0.72 * stone.moss;
    indirect *= 1. - vec3(0.31, 0.21, 0.09) * (roofShade * smoothstep(0., 0.24, sun.y) * mineral);
    direct *= 1. + vec3(0.11, 0.075, 0.018) * (roofLoad * mineral);
    float nv = clamp(dot(n, eye), 0., 1.);
    float edge = pow(1. - nv, 5.);
    // A velvety fibre sheen on the raised tips replaces the hard mineral
    // reflection. Let grazing sunlight penetrate the ends of the leaves.
    float soft = 0.28 * stone.moss;
    direct = mix(direct, diffuseColor.rgb * beam * RECIPROCAL_PI
      * max(0., 0.64 * facing + 0.36 * dot(n, sun)), soft);
    vec3 sheen = stone.moss * stone.tips * (0.012 + 0.095 * edge) * vec3(0.78, 1., 0.46);
    direct += sheen * beam * max(0., dot(n, sun)) * RECIPROCAL_PI;
    vec3 spec = vec3(0.);
    float gain = surfaceSpecularity * buildingSpecular * (1. - stone.moss);
    if (gain > 0.) {
      float rough = stone.roughness;
      float fresnel = 0.043 + (0.957 - rough * 0.88) * edge;
      vec3 reflected = reflect(-eye, n);
      vec3 env = max(shGetIrradianceAt(reflected, lightProbe), 0.) * skyAccess;
      if (paintConcrete && brushwork > 0. && planeNormal.y > 0.76 && distanceM < 36.
          && vServicePipe < 0.5 && vRubble.x + vRubble.y == 0.) {
        // Collect small reflections into the raised side of a brush mark.
        // The sky and the film of rain still reflect off the original bump.
        float top = smoothstep(0.76, 0.94, planeNormal.y) * (1. - smoothstep(9., 36., distanceM));
        float coat = min(1., 1.45 * brushwork) * top * (1. - 0.85 * min(1., surfaceWetness));
        float ridge = smoothstep(-0.055, 0.20, stone.paint.a + 0.52 * stone.paint.r);
        vec3 tilt = vec3(stone.paint.b, 0., -stone.paint.a);
        vec3 facet = normalize(mix(n, planeNormal + 0.26 * tilt, 0.84 * coat));
        // As the reflection swings into view, spread its peak across
        // the stroke so that the bristles do not flash one by one.
        float peak = smoothstep(0.86, 1., dot(reflect(-eye, planeNormal), sun));
        float width = mix(rough, 0.79 - (0.13 - 0.07 * peak) * ridge, coat);
        spec = concreteReflection(facet, eye, beam, sun, width);
        // Dry concrete scatters the beam. Keep its grazing lobe broad
        // and reserve the mirror-bright streaks for the wet film.
        spec *= 1. + coat * ((1.04 - 0.55 * peak) * ridge - 0.59);
      } else {
        spec = concreteReflection(n, eye, beam, sun, rough);
      }
      spec *= 1. + 1.7 * stone.moisture;
      spec += mix(env, sky, rough * rough) * RECIPROCAL_PI * fresnel * occlusion * (1. + stone.moisture);
      spec *= gain * (1. - 0.43 * min(1., 1.45 * brushwork) + 0.77 * stone.paint.a);
      if (surfaceWetness > 0.) {
        float film = 0.32 + 1.25 * (1. - rough);
        if (n.y > 0.85 && distanceM < 55.) film *= roofGloss(vConcrete.xz, distanceM);
        spec += wetReflection(n, eye, sky * occlusion, beam, film * (1. - stone.moss), 0.);
      }
    }
    // In sunlight, the cloud deck can fill a whole wall with
    // reflected sky. Separate that broad plane from the sunlit stone
    // while it is still in front of the pale horizon. Keep the colours
    // of both incident lights and the actual visibility of the beam.
    float rangeWeight = mix(0.47, 1., smoothstep(40., 305., distanceM)) * (1. - smoothstep(1600., 3500., distanceM));
    float wall = 1. - smoothstep(0.22, 0.71, abs(planeNormal.y));
    float daylight = smoothstep(0., 0.32, luminance(directionalLights[0].color));
    float plane = rangeWeight * wall * daylight * mix(0.73, 1., smoothstep(0.39, 0.74, sun.y));
    indirect *= 1. - vec3(0.70, 0.61, 0.44) * plane;
    direct *= 1. + 0.55 * plane;
    spec *= 1. - 0.60 * plane;
    fittingLight(planeNormal, sun, facing, wall * bareConcrete, distanceM, shelter,
      below * RECIPROCAL_PI * occlusion, direct, indirect);
    footingLight(vConcrete.xyz, planeNormal, distanceM, diffuseColor.rgb * beam * (RECIPROCAL_PI * nl),
      direct, indirect, spec);
    outgoingLight = (direct + indirect) * (1. - 0.035 * min(1., gain)) + spec + totalEmissiveRadiance;
  #endif
  outgoingLight = mix(outgoingLight, skylineLight, skylineMix) * towerGlaze;
  dab.z = towerAlpha;
  if (wallMask) outgoingLight = wallGray ? vec3(luminance(wallAO)) : wallAO;
  #include <opaque_fragment>`;

// Only allocate the mip chains when the city first draws. The park
// and gallery can use the same renderer without paying for these maps.
export class Concrete {
  readonly footings = new RoofFootings();
  private cast?: THREE.DataArrayTexture;
  private weather?: THREE.DataArrayTexture;
  private readonly detailed = new THREE.Uniform(false);
  private filtering = 1;

  setQuality(quality: Pick<Quality, 'wallRelief' | 'wallFiltering'>) {
    this.detailed.value = quality.wallRelief;
    // Low-frequency paint and soil already use analytically projected
    // gradients. The kit's high-frequency base map keeps the user setting.
    this.filtering = quality.wallRelief ? quality.wallFiltering : 1;
    for (const map of [this.cast, this.weather]) {
      if (!map || map.anisotropy === this.filtering) continue;
      map.anisotropy = this.filtering;
      map.needsUpdate = true;
    }
  }

  readonly bind = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    shader.uniforms.tCast = { value: this.cast ??= castMap() };
    shader.uniforms.tWeather = { value: this.weather ??= weatherMap() };
    this.cast.anisotropy = this.weather.anisotropy = this.filtering;
    shader.uniforms.deepRelief = this.detailed;
    shader.uniforms.footingCount = this.footings.count;
    shader.uniforms.footings = this.footings.bases;
    const pipe = 'varying float vServicePipe;\n';
    shader.vertexShader = 'attribute float servicePipe;\n' + pipe + shader.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n    vServicePipe = servicePipe;');
    shader.fragmentShader = '#define CONCRETE_RELIEF\n' + pipe + shader.fragmentShader
      .replace('#include <map_fragment>', skyline + '\n#include <map_fragment>')
      .replace('#include <opaque_fragment>', lighting)
      .replace('void main() {', surface + '\nvoid main() {');
  };
}
