// Work in the isolated cloud buffer, before fog, scenery or rim strokes.
// As in Soar's colourBoundary, compare unpremultiplied square-root
// radiance at equal coverage and carry the shadow fraction with the dye.
export const cloudBody = /* glsl */ `
  varying vec2 vUv;
  uniform highp sampler2D tCur, tCurDist, tFront, tStreaks;
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 brushOrigin, sunWorld;
  uniform float skyBrushwork, textureStrength, textureScale, colourWidth;

  // Compare a neighbour only to the same bank. An unrelated colour
  // has zero influence even on the direction of the brush. Keep the
  // signed rise along the brush. The neighbour's depth is premultiplied
  // by its coverage, so the rise needs no division at a wispy edge.
  vec4 difference(vec2 uv, vec2 layer, vec4 centre, out float rise) {
    vec4 other = textureLod(tCurDist, uv, 0.);
    float gap = other.x - layer.x * other.a;
    float span = other.y + layer.y * other.a;
    float same = 1. - smoothstep(0.5, 1.5, abs(gap) / max(0.001, span));
    rise = same * gap;
    vec4 sampleInk = vec4(textureLod(tCur, uv, 0.).rgb, other.z) / max(other.a, 0.001);
    return other.a * same * (vec4(sqrt(sampleInk.rgb), sampleInk.a) - centre);
  }

  // Each field is painted twice, on crossing planes in world space.
  // Prefer the stroke whose long side runs from shade towards light.
  // Squaring the cross-stroke component makes the two directions of
  // the gradient equivalent, including at the top of a curl.
  vec4 swath(vec2 a, vec2 b, vec2 span, float foot, float weight, float fold) {
    // The paint grid spans up to two samples per optical texel.
    float lod = log2(max(1.14, 0.44 * foot * float(textureSize(tStreaks, 0).x) / span.y));
    vec4 left = textureLod(tStreaks, a / span + brushOrigin.xy + vec2(0., fold), lod);
    vec4 right = textureLod(tStreaks, b / span + brushOrigin.zy - vec2(0., fold), lod);
    return mix(left, right, weight) - 128. / 255.;
  }

  vec4 brush(vec3 p, vec3 axis, float footprint, float distanceM, float warp, float fold) {
    float scale = max(0.25, textureScale);
    vec3 q = p / scale;
    const vec3 acrossA = vec3(0.37, 0.73, 0.48);
    const vec3 acrossB = vec3(-0.65, 0.69, 0.35);
    vec2 a = vec2(dot(q.xz, vec2(0.79, -0.61)), dot(q, acrossA));
    vec2 b = vec2(dot(q.xz, vec2(0.48, 0.88)), dot(q, acrossB));
    // The bend in the density field carries both the short loaded
    // corner and the tail of the stroke around the same billow.
    a += vec2(4., 8.) * warp;
    b += vec2(8., -9.) * warp;
    // Back off where both projections cut across the form.
    float da = dot(axis, acrossA), db = dot(axis, acrossB);
    float weight = smoothstep(-0.34, 0.34, da * da - db * db);
    float follow = 1. - 0.64 * smoothstep(0.14, 0.65, min(abs(da), abs(db)));
    float foot = footprint / scale;
    float far = smoothstep(210., 990., distanceM);
    // Give each size its own fixed bend. Distance changes the mix,
    // never the brush coordinates during an approach.
    vec4 fine = vec4(0.);
    if (far < 1.) fine = swath(a, b, vec2(117.9, 78.), foot, weight, 0.037 * fold);
    vec4 broad = swath(a, b, vec2(372.2, 241.), foot, weight, 0.050 * fold);
    return follow * mix(fine, broad, 0.12 + 0.88 * far);
  }

  void main() {
    vec4 bank = textureLod(tCurDist, vUv, 0.);
    // Store only the signed change to radiance and shadow. The original
    // depth, coverage and foreground textures go straight to composite.
    gl_FragColor = vec4(0.);
    float d = bank.x / max(0.01, bank.a);
    vec3 view = (ccProjInv * vec4(vUv * 2. - 1., 0., 1.)).xyz;
    vec3 direction = normalize(view);
    vec3 ray = mat3(ccViewInv) * direction;
    vec3 p = ccViewInv[3].xyz + ray * d;
    float widthM = fwidth(d);
    // Estimate the face before any lane in the derivative quad returns.
    vec3 surface = cross(dFdx(p), dFdy(p));
    // Do not drag the colour of a bright neighbour across the
    // fully shaded side of a building shadow.
    float beam = max(0., 1. - bank.z / max(0.01, bank.a));
    float sunward = smoothstep(0.001, 0.036, beam);
    float loadBrush = min(1., skyBrushwork * 1.5) * min(1., textureStrength);
    float pressure = loadBrush * sunward;
    if (bank.a < 0.5 || loadBrush <= 0. || (pressure <= 0. && bank.x >= 770. * bank.a)) return;
    vec3 raw = textureLod(tCur, vUv, 0.).rgb;
    vec4 centre = vec4(sqrt(raw / bank.a), bank.z / bank.a);
    vec2 size = vec2(textureSize(tCur, 0));
    vec2 uv = vUv;
    float reach = clamp(size.y / 92., 1.75, 4.6) * mix(1., colourWidth, smoothstep(0., 0.12, centre.a));
    vec4 foreground = textureLod(tFront, vUv, 0.);
    float warp = clamp(foreground.z / bank.a, -1., 1.);
    float high = smoothstep(850., 1580., p.y);
    // High sheets scatter over a longer path than the dense low deck.
    // Give adjacent samples in a single sheet room to share pigment.
    vec2 layer = vec2(d, (bank.y / bank.a) * (1. + 3.5 * high));
    float distanceFade = smoothstep(260., 1750., d);
    vec2 stepUV = (1.48 - 0.37 * distanceFade + 0.41 * warp) * reach / size;
    vec4 slope;
    // A thin, wet wash across the whole near face, even in shade.
    // Don't project it onto a mean depth between separate banks.
    vec3 bloom = vec3(0.);
    if (d < 770. && foreground.w > 0.) {
      float nearWet = smoothstep(18., 93., d) * (1. - smoothstep(330., 770., d));
      float footM = 2. * d * abs(ccProjInv[1][1]) / size.y;
      float plain = smoothstep(0.82, 0.98, foreground.y)
        * (1. - smoothstep(0.45, 3.6, widthM / max(0.1, footM)));
      float firm = min(1., foreground.w / bank.a);
      vec2 pitch = vec2(112., 180.) * max(0.25, textureScale);
      float mip = log2(max(4.1 - 1.4 * firm, 0.74 * (footM + 0.38 * widthM) * float(textureSize(tStreaks, 0).x) / pitch.x));
      // Pick up the wash on the broad faces, fading away the projection
      // that goes edge-on and pulls the bristles into long parallel lines.
      vec3 weights = surface * surface;
      weights *= weights;
      weights /= max(1.e-12, weights.x + weights.y + weights.z);
      vec2 shift = vec2(-1.3, 2.5) * warp;
      vec3 zy = textureLod(tStreaks, (p.zy + shift) / pitch + brushOrigin.zy, mip).rgb;
      vec3 xz = textureLod(tStreaks, (p.xz - shift) / pitch + brushOrigin.xz, mip).rgb;
      vec3 yx = textureLod(tStreaks, (p.yx + shift) / pitch + brushOrigin.yx, mip).rgb;
      vec3 daub = weights.x * zy + weights.y * xz + weights.z * yx - 128. / 255.;
      float value = 0.16 * daub.r + 0.064 * firm * daub.b;
      vec3 tint = daub.g * vec3(0.13, 0.02, -0.09);
      bloom = loadBrush * nearWet * plain * 0.69 * (value + tint);
      gl_FragColor = vec4(raw * bloom, 0.);
    }
    if (pressure <= 0.) return;
    vec4 l = difference(uv - vec2(stepUV.x, 0.), layer, centre, slope.x);
    vec4 r = difference(uv + vec2(stepUV.x, 0.), layer, centre, slope.y);
    vec4 b = difference(uv - vec2(0., stepUV.y), layer, centre, slope.z);
    vec4 t = difference(uv + vec2(0., stepUV.y), layer, centre, slope.w);
    vec4 dark = min(vec4(0.), min(min(l, r), min(b, t)));
    vec4 light = max(vec4(0.), max(max(l, r), max(b, t)));
    vec3 range = light.rgb - dark.rgb;
    float extent = length(range);
    float contrast = extent / max(0.001, length(2. * centre.rgb + light.rgb + dark.rgb));
    float turn = smoothstep(0.010, 0.061, contrast);
    if (turn <= 0.) return;

    vec3 tone = vec3(0.24, 0.64, 0.12);
    vec2 gradient = vec2(dot((r-l).rgb, tone), dot((t-b).rgb, tone));
    vec2 flow = gradient * inversesqrt(1.e-6 + dot(gradient, gradient));
    // Lift the light gradient onto the sloping face. The difference
    // in depth along the stroke supplies its component along the ray.
    vec3 axis = mat3(ccViewInv) * vec3(flow, 0.);
    axis -= ray * dot(ray, axis);
    float span = 4. * d * stepUV.y * abs(ccProjInv[1][1]) * abs(direction.z);
    axis += ray * (dot(flow, slope.yw - slope.xz) / max(0.1, span));
    axis *= inversesqrt(0.01 + dot(axis, axis));
    // A mean depth between layers can travel across the sky in one
    // pixel. Only put paint on a contiguous foreground.
    float coherence = smoothstep(0.59 - 0.22 * high, 0.95 - 0.22 * high, foreground.y / bank.a);
    // Only a foreground puff can carry pigment. A bare colour break
    // still follows the signed pull, without picking up a second wash.
    float pigment = smoothstep(0., 0.25, foreground.w / bank.a);
    float firmness = mix(clamp(foreground.w / bank.a, 0., 1.), 1., 0.42 * high * pigment) * coherence;
    float foot = 2. * d * abs(ccProjInv[1][1]) / size.y;
    // A slit between overlapping banks can span kilometres. Filter
    // before the projected stroke becomes narrower than a sample.
    float stretch = widthM / max(0.1, foot);
    foot += min(1.75 * foot, 0.64 * widthM);
    firmness *= 1. - smoothstep(0.81, 4.65, stretch);
    vec4 ink = vec4(0.);
    if (firmness > 0.) {
      // Draw the bristles through the light, keeping the bend
      // bounded even on a bright silver lining.
      float luma = dot(centre.rgb, tone);
      float fold = (luma - 0.3) / (luma + 0.3);
      ink = brush(p, axis, foot, d, warp, fold);
    }
    // Carry the wet colour farther than the broken corner. A short
    // deposit on the trailing side can return some of the underpaint.
    // A longer wash in shadow. Save the loaded end of the brush for
    // turns that still receive some direct light through the bank.
    float glaze = smoothstep(0.006, 0.115, beam);
    float wet = ink.r * 4.91;
    float oil = (ink.b - ink.r + 0.86 * ink.a) * (1.68 + 0.64 * glaze);
    float drag = clamp(warp * (1. - 0.84 * firmness) + firmness * (wet + oil), -1., 1.);
    drag = mix(drag, sign(drag) * smoothstep(0.11, 0.84, abs(drag)), (0.29 + 0.35 * glaze) * firmness);
    float load = pressure * smoothstep(0.5, 0.94, bank.a) * turn
      * mix(0.78, 1.14 + 0.31 * glaze, firmness) * (1. - 0.25 * smoothstep(420., 1930., d));
    // Ease out at a local maximum or minimum. Carrying the extreme
    // value a full brush width tends to trace a ring around the crest.
    float balance = min(length(light.rgb), length(dark.rgb)) / max(0.001, extent);
    load *= mix(0.44 + 0.20 * distanceFade, 1., smoothstep(0., 0.25, balance));
    // Deep folds can pick up more light from a neighbouring crest
    // than reaches the same fold in sunlight. Keep the underpaint.
    load *= 1. - 0.54 * smoothstep(0.84, 1., centre.a);
    // Sample both ends of a shorter stroke along the light gradient.
    // The broad probes bound the colour range. Only the two tips
    // transfer pigment, with the same depth test at each end.
    vec2 tips = stepUV * flow * mix(0.62, 0.39, firmness);
    float rise;
    vec4 lowEnd = difference(uv - tips, layer, centre, rise);
    vec4 highEnd = difference(uv + tips, layer, centre, rise);
    vec4 picked = drag > 0. ? highEnd : lowEnd;
    vec4 dye = picked * (abs(drag) * min(0.94, 0.133 / max(0.001, contrast)));
    // A strong division already has a firm edge. Pull less paint
    // across it as it crosses a sample during a turn.
    float split = smoothstep(0.13, 0.38, contrast);
    // Strong changes of colour within one bank can still be wet.
    // Save the broken edge for a silhouette, an overlap or a cast
    // shadow. The thinner upper banks carry a longer wash.
    float cityCover = smoothstep(0.02, 0.76, foreground.w / bank.a - 1.);
    float wash = pigment * (1. - cityCover) * mix(0.47, 0.88, high);
    float seam = max(1. - smoothstep(0.70, 0.99, bank.a), 1. - coherence);
    float contour = max(seam, (1. - wash) * smoothstep(0.11, 0.30, contrast));
    float middle = (1. - contour) * pressure;
    load *= 1. - 0.68 * middle;
    float dry = (0.61 - 0.26 * split) * firmness * (1. - 0.45 * abs(drag));
    dye -= dry * contour * (lowEnd + highEnd) * 0.5;
    // Ease the warm pigment out at deep violet shadow boundaries.
    dye.rgb += range * (1. - 0.79 * split) * (firmness * ink.g) * 1.22 * vec3(1., 0.07, -1.);
    dye.rgb += centre.rgb * (1. - 0.65 * split) * (firmness * (0.17 + 0.34 * glaze) * (ink.b + ink.a));
    // At the lit turn, the broken end of the brush catches
    // more light than the wet stroke beneath it. Leave an adjacent
    // cool edge where a ridge casts into the wash. Both come from
    // the existing pigment on the bank, lifted clear of the peaks.
    float bristle = ink.b - ink.r + 1.35 * ink.a;
    float crest = smoothstep(0.022, 0.122, bristle);
    float under = smoothstep(0.03, 0.164, -bristle);
    float body = firmness * (1. - 0.58 * split)
      * (0.21 + 0.79 * glaze) * smoothstep(0.018, 0.21, balance);
    dye.rgb += body * range * (vec3(0.65, 0.60, 0.44) * crest
      - vec3(0.46, 0.40, 0.26) * under);
    // A tower cuts across several depths. Give its shadow a narrower
    // middle value and pull the broken edge along the change in light.
    // Project only onto colours present on this bank. Keep both ends
    // fixed, even along a pale strip between two towers.
    float turnAt = clamp(-dot(dark.rgb, tone) / max(1.e-5, dot(range, tone)), 0., 1.);
    if (cityCover > 0.) {
      // Pull the loaded edge along the projected tower. Use the
      // long axis of the sun trace, turning across it with the billow.
      vec2 along = -sunWorld.xz / max(0.08, length(sunWorld.xz));
      vec2 across = vec2(-along.y, along.x);
      vec2 uvCast = vec2(dot(p, -sunWorld), dot(p.xz, across) + 1.4 * warp);
      vec2 pitch = vec2(282., 133.) * max(0.25, textureScale);
      float mip = log2(max(1.14, 0.57 * foot * float(textureSize(tStreaks, 0).x) / pitch.y));
      vec4 mark = textureLod(tStreaks, uvCast / pitch + brushOrigin.xy, mip) - 128. / 255.;
      float nib = clamp(6.40 * (mark.b + 0.58 * mark.r + 0.7 * mark.a) + 0.29 * warp, -1., 1.);
      float dragged = turnAt + turnAt * (1. - turnAt) * nib * 1.36;
      float cut = smoothstep(0.34, 0.66, dragged);
      float strength = cityCover * coherence * (1. - high) * smoothstep(0.008, 0.15, balance);
      dye.rgb = mix(dye.rgb, (cut - turnAt) * range, strength);
      dye.a *= 1. - strength;
      load = mix(load, pressure * turn * 0.93, strength);
    }
    // Pull the two sides of a colour break together in the half-tone.
    // Limit the stroke to the shadow and light already on this fold.
    float corner = turnAt * (1. - turnAt) * (1. - 0.66 * split);
    float nib = clamp(0.45 * warp + firmness * (5.32 * ink.b + 3.5 * ink.a), -1., 1.);
    float stepAt = turnAt + corner * nib * 0.83;
    float cutAt = smoothstep(0.27, 0.73, stepAt);
    float pressureAt = pressure * turn * smoothstep(0.57, 0.94, bank.a)
      * (1. - cityCover) * (0.77 + 0.23 * coherence);
    vec3 wetMix = mix(lowEnd.rgb, highEnd.rgb, 0.5 + 0.11 * drag);
    wetMix *= middle * (1. - cityCover) * pigment * (0.31 + 0.24 * wash);
    // Inside a firm upper fold, shorten the wash through the half-tone.
    // Keep both ends fixed and let soft or distant rolls blend as before.
    float fold = high * (1. - smoothstep(1450., 3800., d)) * firmness * (1. - contour) * (1. - split);
    float foldTurn = smoothstep(0.25, 0.75, turnAt);
    float change = (cutAt - turnAt) * contour + (foldTurn - turnAt) * fold;
    vec3 relief = range * pressureAt * change + wetMix * (1. - 0.7 * fold);
    vec3 lo = max(-0.28 * centre.rgb, dark.rgb - 0.072 * range);
    vec3 hi = min(0.36 * centre.rgb, light.rgb + 0.072 * range);
    vec3 shift = clamp((0.76 * load) * dye.rgb + relief, lo, hi);
    // (c + shift)^2 - c^2, exactly zero in unpainted areas.
    vec3 dyeLight = shift * (2. * centre.rgb + shift);
    // The brush can take away some of the received light at a
    // half-tone, but it must leave the ambient wash underneath.
    // Under a grazing sun we mostly see light scattered into the
    // shade. The darker tip can take only its share of the direct
    // beam. At noon the white crown needs a longer transition.
    float low = 1. - smoothstep(0.07, 0.34, sunWorld.y);
    float width = 0.175 + (0.23 - 0.175) * smoothstep(0.47, 0.72, sunWorld.y);
    float budget = mix(smoothstep(0.002, width, beam), min(1., beam * 0.82), low);
    vec3 bound = (raw / bank.a) * budget;
    // Apply that same tint to the full painted light, including the
    // pickup. Its multiplier stays positive and independent of the sun.
    vec3 pickedUp = max(-bound, dyeLight);
    gl_FragColor = bank.a * vec4(pickedUp + (pickedUp + raw / bank.a) * bloom, clamp(load * dye.a, dark.a, light.a));
  }
`;
