// The brush guide and the full-resolution figure contour use the same
// conversion from resolved world depth to view-space metres.
export const STROKE_DEPTH_GLSL = /* glsl */ `
  uniform sampler2D tOpaque;
  #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
    uniform float logFar;
  #endif
  float distanceAt(vec2 uv) {
    float z = textureLod(tOpaque, uv, 0.).r;
    #ifdef USE_REVERSED_DEPTH_BUFFER
      z = 1. - z;
    #endif
    if (z >= 1.) return 0.;
    #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
      // Three writes log2(1 + view distance) / log2(1 + far).
      // The pass camera is orthographic. Use the gameplay camera's far.
      return exp2(z * logFar) - 1.;
    #else
      vec4 p = clipToView * vec4(uv * 2. - 1., 2. * z - 1., 1.);
      return -p.z / p.w;
    #endif
  }
`;

// Tangents are world directions projected into pixels, not world normals
// projected as if they lay on the canvas. Subtracting the ray contribution
// includes foreshortening at the sides of a wide field of view.
export const FORM_GLSL = /* glsl */ `
  uniform highp sampler3D tPuff, tSoftness, tDabs;
  uniform vec3 puffMin, puffMax, edgeWash;
  uniform float formFollow, textureScale, textureStrength, foldWash, washPower, oilPower;

  vec2 projectTangent(vec3 t, vec3 ray) {
    vec3 v = t * mat3(viewToWorld);
    return unit(v.xy + ray.xy * v.z);
  }
  vec2 turnTo(vec2 old, vec2 t, float amount) {
    if (dot(t, old) < 0.) t = -t;
    return unit(mix(old, t, amount * min(1., dot(t,t))));
  }
  vec3 cut(vec2 uv, vec2 tap, float z, vec3 ray, inout float rim) {
    float a = distanceAt(uv - tap), b = distanceAt(uv + tap);
    float lo = a <= 0. ? 1.e7 : abs(a-z);
    float hi = b <= 0. ? 1.e7 : abs(b-z);
    // A plane receding from the eye changes depth on both sides. Only
    // count the discontinuity left after subtracting that slope.
    rim = max(rim, smoothstep(0.018, 0.095, abs(a + b - 2. * z) / z));
    // Use the neighbour on this surface. If neither belongs to it, a
    // front-facing estimate is safer than a line to a distant tower.
    float dz = min(lo,hi) < 0.045*z ? (lo < hi ? z-a : b-z) : 0.;
    float stepZ = z + (lo < hi ? -dz : dz);
    return ray * dz + 2. * vec3(tap.x * clipToView[0][0], tap.y * clipToView[1][1], 0.) * stepZ;
  }
  vec2 onSolid(vec2 uv, vec2 px, float z, vec3 ray, out float rim) {
    rim = 0.;
    vec3 dx = cut(uv, vec2(px.x*1.5, 0.), z, ray, rim);
    vec3 dy = cut(uv, vec2(0., px.y*1.5), z, ray, rim);
    vec3 n = mat3(viewToWorld) * normalize(cross(dx, dy));
    // Gravity on upright planes, a diagonal on level planes. In each
    // case reject the component normal to the actual surface.
    vec3 grain = mix(vec3(0., 1., 0.), vec3(0.94, 0., -0.34), smoothstep(0.50, 0.91, abs(n.y)));
    vec3 t = grain - n * dot(n, grain);
    return projectTangent(t, ray);
  }

  float density(vec3 q) { return textureLod(tPuff, q.yxz, 0.).r; }
  // Differentiate the same volume the ray marcher uses. Equal distances
  // in metres on the axes account for the non-cubic density grid.
  vec3 puffSlope(vec3 q, vec3 h) {
    return vec3(density(q-vec3(h.x,0.,0.)) - density(q+vec3(h.x,0.,0.)),
                density(q-vec3(0.,h.y,0.)) - density(q+vec3(0.,h.y,0.)),
                density(q-vec3(0.,0.,h.z)) - density(q+vec3(0.,0.,h.z)));
  }

  // Keep the wash off solid silhouettes and sample the same lit cloud
  // on both sides of a bend. Each stroke carries the local wet colour.
  vec3 wetTap(vec2 uv, vec3 c, float depth) {
    float solid = distanceAt(uv);
    if (solid > 0. && solid < depth + 3.) return c;
    return textureLod(inputBuffer, uv, 0.).rgb;
  }
  // Divide out coverage before comparing adjacent banks. A change in
  // opacity alone should never turn a continuous surface into an overlap.
  vec2 bankCut(vec2 uv, vec2 stepUV, float dist) {
    vec4 a = textureLod(tCloudDist, uv - stepUV, 0.);
    vec4 b = textureLod(tCloudDist, uv + stepUV, 0.);
    float jump = (b.x * a.w - a.x * b.w) / max(95., dist);
    return vec2(b.w - a.w, clamp(jump, -1., 1.));
  }

  void onCloud(vec2 uv, vec2 px, vec3 ray, vec4 bank, float dist, float firmness,
               inout vec2 axis, inout float size, inout float pressure, inout vec4 paint) {
    float coverage = smoothstep(0.014, 0.68, bank.a);
    if (coverage <= 0.) { pressure = 0.; return; }
    float far = smoothstep(1450., 5100., dist);
    vec2 spanPx = px * (3.6 + 2.6 * far);
    vec2 x = vec2(spanPx.x, 0.), y = vec2(0., spanPx.y);
    vec2 dx = bankCut(uv, x, dist);
    vec2 dy = bankCut(uv, y, dist);
    vec2 silhouette = vec2(dx.x, dy.x);
    vec2 overlap = vec2(dx.y, dy.y);
    float outline = smoothstep(0.11, 0.65, length(silhouette));
    float lip = smoothstep(0.10, 0.38, length(overlap));
    float accent = max(outline, lip);
    pressure *= coverage * accent;
    // No marks for albedo variation, ripples or a gentle lighting ramp.
    // Stop here before the six normal probes and the wet colour pickup.
    if (pressure <= 0.005) { pressure = 0.; return; }
    vec2 border = turnTo(unit(overlap), unit(silhouette), smoothstep(0., 0.5, outline));
    vec3 eyeRay = normalize(mat3(viewToWorld) * ray);
    vec3 p = viewToWorld[3].xyz + eyeRay * dist;
    vec3 q = (p - puffMin) / (puffMax - puffMin);
    if (any(greaterThan(abs(q-0.5),vec3(0.5)))) return;
    float soft = textureLod(tSoftness, q.yxz, 0.).r;
    float high = smoothstep(780., 1700., p.y);
    float close = 1. - smoothstep(100., 410., dist);
    float radius = (10. + 13.*soft + 9.*far) * (1. + 1.85*high);
    vec3 grad = puffSlope(q, vec3(radius) / (puffMax - puffMin));
    vec3 normal = grad * inversesqrt(max(0.00001, dot(grad,grad)));
    // Run the long axis through the change in light. A white rim
    // against a white sky has little value contrast, so fall back to
    // the change in coverage or the projected slope of the puff.
    vec2 gradient = vec2(valueAt(uv + x) - valueAt(uv - x), valueAt(uv + y) - valueAt(uv - y));
    vec2 slope = projectTangent(normal, ray);
    axis = turnTo(axis, turnTo(slope, border, accent), formFollow);
    axis = turnTo(axis, unit(gradient), smoothstep(0.004, 0.032, length(gradient)));
    // Where a wisp meets open sky, pull across the silhouette even
    // when sidelight runs along it. Inside the puff keep following light.
    float fringe = smoothstep(0.06, 0.32, length(silhouette)) * (1. - smoothstep(0.46, 0.86, bank.a));
    axis = turnTo(axis, unit(silhouette), fringe);
    pressure *= 1. - 0.24 * close;
    float load = min(1.26, textureStrength) * coverage * (1. - 0.49 * far);
    float rim = 1. - smoothstep(0.24, 0.97, bank.a);
    float wet = washPower * load * mix(0.48, 1., accent) * mix(foldWash, edgeWash.x, rim);
    float oil = oilPower * load * mix(0.24, 1.49, accent) * (1. - 0.43 * soft) * (1. - 0.32 * close);
    float width = clamp(sqrt(textureScale), 0.68, 1.64);
    size *= mix(1., width * (0.98 + 0.13*soft - 0.04*far), min(1., wet + oil));
    if (wet <= 0. && oil <= 0.) return;
    // Two overlapping, world-locked deposits, longer across the fold
    // than down it. Mip levels suppress the individual fibres at range.
    vec3 w = p / (textureScale * (220. + 134. * high));
    float lod = 0.18 + soft * 0.41 + 1.62 * far;
    float pool = textureLod(tDabs, w * vec3(0.83, 1.47, 0.86), lod).r - 0.502;
    float stain = textureLod(tDabs, w.zxy * 1.94 + 0.11*normal, lod + 0.34).r - 0.502;
    // The oil catches in small groups where the wash collects. Leave
    // quieter stretches between them, even on a sunlit silhouette.
    float firm = smoothstep(-0.16, 0.17, pool + 0.45 * stain + 0.12 * (0.5 - soft));
    // A loaded tip puts down a shorter, sharper stroke. Lifted
    // wisps get a wide, light wash. Leave interior folds alone.
    float lipLoad = outline * (1. - far) * (1. - 0.60 * close);
    firm = mix(firm, smoothstep(0.24, 0.78, firmness), 0.82 * lipLoad);
    size *= mix(1., mix(1.38, 0.56, firm), lipLoad);
    oil *= mix(1., mix(0.05, 1.34, firm), lipLoad);
    // Share the oil load between the strips and the display pass.
    // An unloaded texel keeps the zero alpha set by the caller.
    // At the open sky, carry colour from just inside a loaded lip.
    // Overlaps keep the lighter pickup so the two banks stay separate.
    float crest = outline * (1. - 0.52 * far) * (1. - 0.7 * close);
    paint.a = min(1., oil * (mix(0.24, 1.68, firm) + crest * firm));
    pressure = min(1., pressure * mix(0.94, 1.27 + 0.39 * crest, firm));
    if (wet <= 0.) return;
    // Pick up colour inside the arc, towards higher coverage at a sky
    // edge or the nearer puff at an overlap. Sampling across both sides
    // can drag blue sky back over a bright crest.
    vec2 inside = unit(mix(-overlap, silhouette, smoothstep(0., 0.5, outline)));
    vec2 span = px * width * (3.75 + 3.3 * soft + 2. * far) * mix(0.55, 1., smoothstep(70., 760., dist));
    float depth = dist / length(ray);
    // A brush has two ends. Keep the pickup in place even if the
    // projected direction changes sign as the camera turns.
    float inward = dot(inside, axis);
    vec2 reach = span * axis;
    vec2 start = uv + reach * inward * (0.55 * pool + 0.35 * stain);
    vec3 inner = wetTap(start + reach * inward * 0.79, paint.rgb, depth);
    vec3 wash = mix(paint.rgb, inner, 0.12 + 0.53 * crest);
    if (firm < 0.97) {
      // Smudge in both directions through the light. Reversing the axis swaps
      // the weights so the smudge keeps its direction through a turn.
      vec2 trail = reach * 0.76;
      vec3 a = wetTap(start - trail, paint.rgb, depth);
      vec3 b = wetTap(start + trail, paint.rgb, depth);
      vec3 carry = mix(a, b, 0.5 + inward * (0.21 + 0.42 * stain));
      wash = mix(mix(carry, inner, 0.51), wash, smoothstep(0.03, 0.97, firm));
    }
    vec3 tone = vec3(0.38,0.22,0.04)*pool + vec3(0.06,0.16,0.32)*stain;
    paint.rgb = max(vec3(0.), mix(paint.rgb, wash * (1. + tone * mix(0.14, 0.74, accent)), min(0.87, 1.15 * wet)));
  }
`;
