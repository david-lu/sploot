import { CLOUD_SUN_GLSL } from './cloudLight';
import { LEVEL_SHADE_GLSL } from './wallShade';

// Eight opposite pairs keep the centre of the shadow fixed. Spread the
// pairs over equal areas of a disc, rotating by a golden fraction of π.
const pairs = Array.from({ length: 8 }, (_, i) => {
  const angle = i * Math.PI * (3 - Math.sqrt(5)) / 2;
  const r = Math.sqrt((i + 0.5) / 8);
  return `vec2(${(r * Math.cos(angle)).toFixed(6)}, ${(r * Math.sin(angle)).toFixed(6)})`;
});

// Share the footprint with the contact pass, which also uses the
// remaining beam to tint surfaces and estimate light in the haze.
export const SOFT_ACTORS_GLSL = /* glsl */ `
  uniform vec3 castCentre;
  uniform mat4 soleLines;
  uniform vec4 playerCast;
  uniform float playerCastFront;

  // Measure from the nearest point on the posed boot, including its
  // height above the ground when Fey lifts a foot.
  vec4 soleOffset(vec3 p, vec3 heel, vec4 span) {
    vec3 offset = p - heel;
    float t = clamp(dot(offset.xz, span.xz) * span.w, -0.15, 1.30);
    return vec4(offset - t * span.xyz, t);
  }

  float softActors(vec3 p) {
    float load = min(1., 2. * brushwork * shadowBrushAmount);
    if (load <= 0.) return pastActors(p);
    float crew = pastSoldiers(p);
    vec3 sc = (playerViewProj * vec4(p, 1.)).xyz * 0.5 + 0.5;
    if (any(lessThan(sc, vec3(0.))) || any(greaterThan(sc, vec3(1.)))) return crew;
    float texel = 1. / float(textureSize(tPlayer, 0).x);
    // No tap of the widest filter reaches her cast from here, or the
    // surface is nearer the sun than she is.
    float far = max(4. * texel, texel + (0.20 / 16.) * shadowBrushSoft) + 0.5 * texel;
    vec2 at = clamp(sc.xy * 0.5, far, 0.5 - far);
    if (any(lessThan(at, playerCast.xy - far)) || any(greaterThan(at, playerCast.zw + far)) || sc.z - playerBias < playerCastFront) return crew;

    // The movement park has no posed sole lines. Use the player's
    // centre there and allow for the height of the hips.
    float gap;
    if (soleLines[0].w > 0.) {
      vec3 a = soleOffset(p, soleLines[0].xyz, soleLines[1]).xyz;
      vec3 b = soleOffset(p, soleLines[2].xyz, soleLines[3]).xyz;
      gap = max(0., sqrt(min(dot(a, a), dot(b, b))) - 0.09);
    } else gap = max(0., distance(p, castCentre) - 0.89);

    // One texel at contact. Open continuously along the cast, easing
    // towards a limit for very low sun. Half the atlas spans 8 metres.
    float spread = gap / (gap + 2.4);
    float radius = mix(4. * texel, texel + (0.20 / 16.) * shadowBrushSoft * spread, load);
    float margin = radius + 0.5 * texel;
    vec2 centre = clamp(sc.xy * 0.5, margin, 0.5 - margin);
    const vec2 taps[8] = vec2[8](${pairs.join(', ')});
    float lit = 0.;
    for (int i = 0; i < 8; i++) {
      vec2 delta = radius * taps[i];
      lit += texture(tPlayer, vec3(centre + delta, sc.z - playerBias));
      lit += texture(tPlayer, vec3(centre - delta, sc.z - playerBias));
    }
    return min(crew, lit / 16.);
  }
`;

// The sun is a disc, so a shadow is crisp beside its caster and opens with
// distance. Find how far away the caster is, then filter by that much. The
// map only answers comparisons: move the lookup towards the sun until the
// caster falls behind it. Every tap is fixed, without noise or history.
export const SOFT_SUN_GLSL = /* glsl */ `
  uniform float sunSoftness;
  uniform bool shadowExits;
  const vec2 sunDisc[16] = vec2[16](${pairs.flatMap(p => [p, '-' + p]).join(', ')});
  float softSun(highp sampler2DShadow map, mat4 m, vec3 sc, float bias, vec3 n, vec3 sun, float metres) {
    vec3 u = vec3(m[0][0], m[1][0], m[2][0]), v = vec3(m[0][1], m[1][1], m[2][1]), w = vec3(m[0][2], m[1][2], m[2][2]);
    // Follow the receiving plane, so that a wide filter never shades a
    // slope with itself. Limit it where the beam only grazes the surface.
    vec3 perMetre = vec3(length(u), length(v), length(w));
    vec3 facing = n * mat3(u / perMetre.x, v / perMetre.y, w / perMetre.z);
    float turn = facing.z < 0. ? min(facing.z, -0.12) : max(facing.z, 0.12);
    vec2 slope = -facing.xy / turn * perMetre.z;
    float towards = dot(w, sun);
    float texel = 1. / (float(textureSize(map, 0).x) * perMetre.x);
    float size = 0.018 * sunSoftness * (1. - smoothstep(55., 100., metres));
    float reach = max(1.2 * texel, min(1.5, 80. * size));
    float ref = sc.z + bias;
    float centre = texture(map, vec3(sc.xy, ref));
    float lit = 0.;
    int shaded = 0;
    for (int i = 0; i < 8; i++) {
      vec2 d = reach * sunDisc[2 * i + (i & 1)];
      float tap = texture(map, vec3(sc.xy + d * perMetre.xy, ref + dot(d, slope)));
      lit += tap;
      if (tap < 1.) shaded |= 1 << i;
    }
    if (lit <= 0. && centre <= 0.) return 0.;
    if (lit >= 8. && centre >= 1.) return 1.;
    // Halve the range of distances, from 0.2 to 100 metres, five times.
    // Coverage only falls on the way to the sun. So taps that start lit stay
    // lit, and every distance short of the crisp one gives the same narrowest filter.
    float lo = -2.3, hi = 6.7, covered = 8. - lit, crisp = -100.;
    if (shadowExits) crisp = size > 0. ? log2(1.2 * texel / size) : 100.;
    else shaded = 255;
    for (int j = 0; j < 5 && covered > 0. && hi > crisp; j++) {
      float mid = 0.5 * (lo + hi), past = ref + towards * exp2(mid), left = 0.;
      // The next step up is as crisp, so this one cannot matter.
      if (j < 4 && 0.5 * (mid + hi) <= crisp) { lo = mid; continue; }
      for (int i = 0; i < 8; i++) {
        if ((shaded & (1 << i)) == 0) continue;
        vec2 d = reach * sunDisc[2 * i + (i & 1)];
        left += 1. - texture(map, vec3(sc.xy + d * perMetre.xy, past + dot(d, slope)));
      }
      if (left > 0.5 * covered) lo = mid;
      else hi = mid;
    }
    float radius = clamp(exp2(0.5 * (lo + hi)) * size, 1.2 * texel, reach);
    if (covered <= 0.) radius = 1.2 * texel;
    float sum = 0.;
    for (int i = 0; i < 16; i++) {
      vec2 d = radius * sunDisc[i];
      sum += texture(map, vec3(sc.xy + d * perMetre.xy, ref + dot(d, slope)));
    }
    return sum / 16.;
  }
`;

// Shared by Lambert scenery, concrete, characters and vegetation. The
// material still has the diffuse, specular and emissive terms available
// separately when these visibility functions are evaluated.
export const SURFACE_LIGHT_GLSL = /* glsl */ `
  #define SOAR_SKY_ACCESS
  ${LEVEL_SHADE_GLSL}
  ${CLOUD_SUN_GLSL}
  uniform vec3 beamDirection;
  #if defined(USE_SHADOWMAP) && defined(SHADOWMAP_TYPE_PCF) && NUM_DIR_LIGHT_SHADOWS > 1
    #define SOAR_SOFT_SUN
    uniform mat4 directionalShadowMatrix[NUM_DIR_LIGHT_SHADOWS];
    ${SOFT_SUN_GLSL}
  #endif
  #ifdef SOAR_CAST_RECEIVER
    ${SOFT_ACTORS_GLSL}
    // A real filtered edge contributes cover * (1 - cover). Distance
    // fades can also make coverage partial, but supply no boundary.
    // Keep pressure constant across a real edge to avoid a second rim.
    float castPressure(float cover, float boundary) {
      return min(1., boundary / max(1.e-5, cover * (1. - cover)));
    }

    // Lay a translucent wash and a shorter, loaded brush over the same
    // footprint. Each pulls a different amount of shade across the
    // contour. Both leave the solid colours and cloud light untouched.
    float washCast(float cover, float pool, float stroke, float edgeWidth, float load) {
      float soft = shadowBrushSoft;
      float wet = soft + soft * (1. - soft) * shadowBrushVariation * clamp(7. * (stroke - pool), -1., 1.);
      float edge = 4. * cover * (1. - cover) * shadowBrushVariation;
      float wash = cover + edge * clamp(1.65 * pool, -0.23, 0.23);
      // Move the tip across the wash with each dab. Reserve enough
      // room on both sides to finish the stroke within the penumbra.
      float width = min(0.5, max(0.065 + 0.19 * wet * wet, 0.68 * edgeWidth));
      float pull = clamp(4. * pool + 6.5 * stroke, -1., 1.);
      float centre = 0.5 - (0.5 - width) * shadowBrushVariation * pull;
      float tip = smoothstep(centre - width, centre + width, cover);
      return mix(cover, mix(tip, wash, 0.11 + 0.62 * wet), min(1., load));
    }

    // Compress the lookup along the shadow ray. On a curved receiver
    // this stretches the wash along the ray's tangent projection, with
    // round marks at normal incidence and no seams at changes of plane.
    float objectCast(float cover, float boundary, vec3 p, float range) {
      float load = 1.86 * brushwork * shadowBrushAmount * castPressure(cover, boundary)
        * (1. - smoothstep(11., 42., range));
      float edgeWidth = fwidth(cover);
      vec3 dx = dFdx(p), dy = dFdy(p);
      if (load <= 0.) return cover;
      mat3 frame = (mat3(1.) - 0.82 * outerProduct(beamDirection, beamDirection)) * (2.1 / max(0.25, shadowBrushSize));
      vec3 q = frame * p, sx = frame * dx, sy = frame * dy;
      float pool = textureGrad(tDabs, q * 0.37, sx * 0.37, sy * 0.37).r - 0.502;
      float stroke = textureGrad(tDabs, q, sx, sy).r - 0.502;
      return washCast(cover, 0.60 * pool, stroke, edgeWidth, load);
    }
  #endif
  #ifdef CONCRETE_RELIEF
    // The skyline blend, close material and neighbouring strip see the
    // same column of cloud. Trace it at most once per concrete fragment.
    float stoneTransmission = -1.;
  #endif
  float sunTransmission(vec3 p) {
    #ifdef CONCRETE_RELIEF
      if (stoneTransmission < 0.) stoneTransmission = cloudSun(p, beamDirection, 0.7).y;
      return stoneTransmission;
    #else
      return cloudSun(p, beamDirection, 0.7).y;
    #endif
  }
  float skyTransmissionAt(vec3 p) {
    return cloudSky(p, beamDirection.y);
  }

  // The material supplies a signed polish map in its own coordinates.
  // Neutral paint returns to the dry finish as the texture mips out.
  float mappedRoughness(float base, float polish) {
    return clamp(base - polish, 0.32, 0.96);
  }

  // A broad Blinn lobe for painted surfaces. Normalise relative to
  // roughness 0.5 (power 10) so a wider highlight also has a lower peak.
  float paintedHighlight(vec3 n, vec3 v, vec3 l, float roughness) {
    vec3 h = v + l;
    float nh = dot(n, h) * inversesqrt(max(1.e-6, dot(h, h)));
    float power = 2.5 / (roughness * roughness);
    return (power + 2.) / 12. * pow(clamp(nh, 0., 1.), power);
  }

  #if defined(CHARCOAL_PLAYER) || defined(GARDEN_SURFACE)
    #define SOAR_FIBRES
    // Thin surfaces scatter light through the back as well as
    // reflecting it. Return a rough sheen and a forward lobe in
    // inverse steradians. The caller supplies the fibre colour.
    vec2 fibreResponse(vec3 n, vec3 v, vec3 l, float roughness) {
      vec3 h = v + l;
      float nh = dot(n, h) * inversesqrt(max(0.0001, dot(h, h)));
      float nl = max(0., dot(n, l));
      float nv = clamp(abs(dot(n, v)), 0., 1.);
      // Charlie sheen. The transmitted light is independent of the nap.
      float inv = 1. / roughness;
      float d = (2. + inv) * 0.159155 * pow(max(0., 1. - nh * nh), 0.5 * inv);
      // The normal-incidence reflectance is low for dyed cloth. Keep
      // the underlying pigment visible in front light.
      float hv = clamp(0.5 * length(h), 0., 1.);
      float fresnel = 0.045 + 0.955 * pow(1. - hv, 5.);
      float sheen = fresnel * d * nl / max(0.01, 4. * (nl + nv - nl * nv));
      float f = max(0.16, 1.36 + 1.20 * dot(v, l));
      float through = 0.05093 / (f * sqrt(f));
      #ifdef CHARCOAL_HAIR
        // Foreshortened locks project into the same small patch of
        // silver. Group their sharpest reflections and let the broader
        // painted edge carry the light when looking towards the sun.
        float footprint = max(length(dFdx(vPaper.xy)), length(dFdy(vPaper.xy)));
        float fine = smoothstep(0.01, 0.073, footprint);
        float overlap = min(1., 1.35 * brushwork) * smoothstep(0.41, 0.85, -dot(v, l));
        float veil = overlap * (0.38 + 0.52 * fine);
        through *= 1. - veil;
        sheen *= 1. - 0.7 * veil;
      #endif
      return vec2(sheen, through);
    }
  #endif
  #ifdef GARDEN_SURFACE
    // Drag a mark from the cup towards the lip. Only the outside of a
    // broad tip can turn translucent. Keep the overlapping bases closed.
    vec2 petalStroke(float t, float side, float pressure, inout float alpha) {
      vec2 uv = vec2(0.52 * t, 0.155 * side) + vStroke.w * vec2(0.37, 0.61);
      vec2 ink = textureLod(leafPaint, uv, max(0., log2(72. / vRoot.z))).rg - 0.502;
      float bristle = clamp(0.48 + 1.6 * ink.r - 1.1 * ink.g, 0., 1.);
      float margin = max(abs(side), 2.7 * t - 1.7);
      // Round the two corners by different amounts. Keep enough of
      // the wash for the thin ends of the brush to stay connected.
      float corner = smoothstep(0.69, 1., t) * side * side;
      float rim = margin + (0.16 + 0.05 * side) * corner;
      float notch = smoothstep(0.91, 1., rim + 0.15 * (bristle - 0.5));
      alpha *= 1. - 0.98 * pressure * notch * smoothstep(0.52, 0.84, t) * smoothstep(8., 28., vRoot.z);
      return ink;
    }

    // The two strips of a stalk carry the same light across their join.
    // Let the sunlit plane widen toward the leaves and lose it at the root.
    void stemLight(float t, float widthCoord, float load, vec3 incident, inout vec3 direct, inout vec3 indirect) {
      float wet = load * keyShape * smoothstep(1.3, 6., vRoot.z);
      if (wet <= 0.) return;
      // The projected width is shared by the two crossed ribbons.
      // At front light the solar tilt vanishes. Keep the soft sides
      // of the cylinder and tuck its neck under the flower.
      float across = clamp(widthCoord, -1., 1.);
      float ink = 0.;
      if (vRoot.z > 6.) {
        vec2 uv = vec2(0.91 * t + 0.07, 0.103 * across + 0.54);
        vec2 mark = textureLod(leafPaint, uv, max(0., log2(78. / vRoot.z))).rg - 0.502;
        ink = (mark.r - 0.63 * mark.g) * smoothstep(6., 17., vRoot.z);
      }
      float turn = smoothstep(-0.13, 0.26, vStroke.w + 0.12 * (t - 0.55) + 0.19 * ink);
      float lift = (0.42 + 0.58 * smoothstep(0.06, 0.63, t)) * turn;
      float side = smoothstep(0.23, 0.82, abs(across) - 0.26 * ink);
      float bud = smoothstep(0.79, 0.983, t - 0.09 * ink);
      float shade = 0.37 * side + 0.48 * bud * (1. - 0.59 * side);
      float roll = smoothstep(0.56, 0.86, lift - 0.27 * side - 0.36 * bud + 0.38 * ink);
      direct *= 1. + wet * (1.05 * lift - 0.50 - 0.49 * shade + 0.46 * roll);
      indirect *= 1. + wet * (vec3(-0.32, -0.21, 0.03) + lift * vec3(0.73, 0.47, -0.05)
        - shade * vec3(0.78, 0.56, 0.014) + roll * vec3(0.27, 0.21, -0.08));
      direct += incident * (wet * (0.036 * lift + 0.073 * roll));
    }

    // Model the light across the entire flower centre. It rolls over
    // the dome, with a broken edge where the crest turns into the cup.
    void centreLight(float load, vec3 incident, inout vec3 direct, inout vec3 indirect) {
      float radius = -vRoot.z;
      float wet = load * keyShape * smoothstep(4., 15., radius);
      if (wet <= 0.) return;
      float radial = dot(vRoot.xy, vRoot.xy);
      vec2 ink = vec2(0.);
      if (radius > 12.) {
        vec2 uv = vec2(0.21, 0.16) + vRoot.xy * vec2(0.095, 0.19);
        uv.y += 0.05 * radial + 0.04 * uv.x;
        ink = (textureLod(leafPaint, uv, max(0., log2(92. / radius))).rg - 0.502)
          * smoothstep(12., 35., radius);
      }
      float ridge = 0.44 * vStroke.w - 0.29 * radial + 0.17 * (ink.r - 0.41 * ink.g);
      float key = smoothstep(-0.32, 0.16, ridge);
      float cap = smoothstep(0.006, 0.19, ridge + 0.06 * ink.g);
      float foot = smoothstep(0.31, 1.14, radial + 0.07 * ink.g);
      direct *= 1. + wet * (0.71 * key + 0.16 * cap - 0.83);
      indirect *= 1. + wet * (mix(vec3(-0.46, -0.36, 0.06), vec3(0.12, 0.08, 0.16), key)
        + 0.31 * vec3(-0.56, -0.35, 0.18) * foot);
      direct += wet * cap * incident * vec3(0.011, 0.004, 0.0003);
    }

    void gardenLight(vec3 n, vec3 v, vec3 l, vec2 stroke, float pressure, float tilt,
                     inout vec2 fibre, inout vec3 direct, inout vec3 indirect) {
      float t = clamp(vStroke.x, 0., 1.), side = clamp(vStroke.y, -1., 1.);
      float along = dot(n, l), back = max(0., -dot(v, l));
      // At high sun the direct and transmitted light can bleach the
      // same strip. Reserve the brightest colour for the exposed tips.
      float highSun = smoothstep(0.40, 0.78, beamDirection.y);
      if (vStroke.z < 1.5) {
        // The cross-section runs left to right. The folded half on
        // the left faces a light arriving from the right, and vice versa.
        // Only break up the join once the blade resolves a few bristles.
        float edge = 1. - stroke.r;
        float pull = (stroke.g - 0.5) * smoothstep(6., 23., vRoot.z);
        float cheek = side + 0.37 * (0.5 - smoothstep(0., 0.68, t)) + 0.07 * (vStroke.w - 1.5);
        float open = smoothstep(0.18, 0.64, t + 0.08 * edge + 0.25 * pull);
        float fold = -clamp(tilt, -1., 1.) * cheek + 0.16 * (along - beamDirection.y);
        float tip = smoothstep(0.51, 0.92, t + 0.19 * edge + 0.41 * pull);
        float plane = smoothstep(-0.15, 0.19, fold + 0.39 * pull);
        float light = 0.75 * open * plane + 0.44 * tip;
        float wet = keyShape * pressure;
        direct *= 1. + wet * (light * 1.29 - 0.47);
        indirect *= 1. + wet * (vec3(-0.24, -0.125, 0.11) + vec3(0.68, 0.39, -0.15) * light);
        fibre.y *= 1. + wet * (light * 1.54 - 0.53);
        fibre.x += wet * light * (0.11 + 0.24 * back) * (0.24 + 0.76 * max(0., along));
        float foldShade = wet * highSun * (1. - 0.51 * light);
        indirect *= 1. - foldShade * vec3(0.31, 0.18, 0.014);
        direct *= 1. - foldShade * vec3(0.57, 0.47, 0.29);
        fibre.y *= 1. - foldShade * 0.25;
        // Low leaves lose the key where they meet the moss. Let a little
        // warm reflected light return on the open half of the same fold.
        if (vRoot.x < 0.23) {
          float joinAt = t + 0.47 * pull + 0.066 * cheek;
          float rooted = (1. - smoothstep(0.04, 0.23, vRoot.x)) * wet;
          float bed = rooted * (1. - smoothstep(0.10, 0.51, joinAt));
          float bounce = rooted * 0.78 * (1. - smoothstep(0.24, 0.63, joinAt))
            * smoothstep(0.08, 0.32, joinAt) * (0.45 + 0.55 * plane);
          direct *= 1. - bed * 0.41;
          fibre.y *= 1. - bed * 0.29;
          indirect *= 1. + bed * vec3(-0.21, -0.085, 0.18) + bounce * vec3(0.60, 0.40, -0.04);
        }
        return;
      }

      // Measure the tilt away from a level petal under the same sun.
      // The stroke shifts where the cool cup opens into the light.
      bool spike = vStroke.z > 4.5;
      // Let reflected colour reach the pollen at the bottom of a cup.
      if (!spike) pressure *= 0.48 + 0.52 * smoothstep(0.08, 0.39, t);
      float slope = along - beamDirection.y;

      // The inside of a cup opens toward the opposite bank of petals.
      // Spikelets turn away from a common stem and share its wash.
      float high = smoothstep(0.52, 0.90, vRoot.y) - 0.51;
      float bank = (spike ? 0.70 * vRoot.x + 1.18 * high : -0.48 * vRoot.x) * keyShape;
      float shoulder = 0.93 * t + 0.076 * side + 0.49 * stroke.r + 0.27 * stroke.g;
      float turn = shoulder + 0.16 * bank + (spike ? 0.35 : 0.94) * slope;
      float opening = smoothstep(0.24, 0.49, turn);
      float curl = smoothstep(0.48, 0.74, turn);
      float facing = smoothstep(-0.18, 0.13, slope + 0.24 * bank + 0.31 * stroke.g);
      float light = mix(opening, curl, 0.67) * (0.66 + 0.34 * facing);
      float lip = smoothstep(0.80, 0.98, t + 0.18 * abs(side) + 0.67 * stroke.g + 0.19 * stroke.r + 0.45 * slope);
      float tip = smoothstep(0.852, 0.978, t + 0.43 * stroke.r - 0.33 * stroke.g) * (0.36 + 0.64 * facing);
      light = light * (0.91 + 0.20 * bank - 0.09 * abs(side)) + 0.22 * lip;

      // The florets along a spike receive a broader sky wash. Confine
      // bristle variation to its transition, even when lit from behind.
      vec3 deep = spike ? vec3(0.76, 0.68, 0.89) : vec3(0.64, 0.55, 0.79);
      vec3 bright = spike ? vec3(1.26, 1.28, 1.08) : vec3(1.06, 1.04, 1.12);
      float sky = spike ? smoothstep(0.28, 0.87, shoulder + 0.27 * bank + 0.58 * stroke.r + 0.31 * stroke.g) : light;
      indirect *= mix(vec3(1.), mix(deep, bright, sky), pressure);
      if (spike) {
        vec3 variation = 0.37 * stroke.r + vec3(0.37, 0.27, -0.11) * stroke.g;
        indirect *= 1. + pressure * variation * (4. * sky * (1. - sky));
      }
      indirect *= 1. + pressure * bank * vec3(0.32, 0.21, -0.065);

      // Carry the sun just over the folded lip in two ragged strokes.
      float rim = t + 0.13 * abs(side) + 0.37 * stroke.r - 0.46 * stroke.g;
      float broken = smoothstep(0.83, 0.98, rim) * (0.44 + 0.56 * smoothstep(-0.12, 0.11, stroke.r + 0.37 * stroke.g));
      float overhead = pressure * keyShape * highSun;
      float rimLight = (pressure * keyShape - 0.30 * overhead) * broken * (spike ? 0.44 : 1. - 0.53 * bank);
      indirect *= 1. + rimLight * vec3(0.32, 0.22, -0.034);
      fibre.x += rimLight * (0.42 + 0.26 * back);
      fibre.y *= 1. + 0.62 * rimLight;
      direct *= 1. + pressure * (spike ? 1.18 * light - 0.52 : 1.12 * light - 0.79);
      direct *= 1. + rimLight * vec3(0.39, 0.25, 0.09);
      fibre.y *= 1. + pressure * (1.22 * light - 0.67);
      fibre.x += pressure * lip * (0.065 + 0.12 * back * back) * smoothstep(0.01, 0.44, along);
      fibre.x += pressure * tip * 0.35 * max(0., along);
      // Keep the petal's local pink or violet under the white of the
      // turned lip. The same dry mark cuts through both layers.
      direct *= 1. - overhead * (1. - 0.48 * tip) * vec3(0.43, 0.51, 0.30);
      fibre *= 1. - overhead * vec2(0.47, 0.22);
    }
  #endif
`;
