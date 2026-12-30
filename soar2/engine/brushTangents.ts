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
  void onCloud(vec2 uv, vec2 px, vec3 ray, vec4 bank, float dist, vec2 contour, float slope,
               inout vec2 axis, inout float size, inout float pressure, inout vec4 paint) {
    float coverage = smoothstep(0.014, 0.68, bank.a);
    if (coverage <= 0.) { pressure = 0.; return; }
    float far = smoothstep(1450., 5100., dist);
    // Look for a turn first, before probing the volume or sampling a
    // wet brush. Smooth fields keep the colour of the ray march.
    vec2 spanPx = px * (6. + 5. * far);
    vec2 dx = textureLod(tCloudDist, uv + vec2(spanPx.x,0.), 0.).zw
            - textureLod(tCloudDist, uv - vec2(spanPx.x,0.), 0.).zw;
    vec2 dy = textureLod(tCloudDist, uv + vec2(0.,spanPx.y), 0.).zw
            - textureLod(tCloudDist, uv - vec2(0.,spanPx.y), 0.).zw;
    vec2 silhouette = vec2(dx.y, dy.y);
    vec2 sunlight = silhouette - vec2(dx.x, dy.x);
    float outline = length(silhouette), fold = length(sunlight);
    float accent = max(smoothstep(0.125, 0.55, max(outline, fold)), 0.94 * smoothstep(0.045, 0.16, slope));
    pressure *= coverage * smoothstep(0.025, 0.76, accent);
    if (pressure <= 0.) return;
    // A sunlit fold can move through a silhouette. Blend its tangent
    // into the rim continuously, including where the two have equal weight.
    if (dot(silhouette, sunlight) < 0.) sunlight = -sunlight;
    vec2 border = mix(silhouette, sunlight, smoothstep(-0.19, 0.19, fold - outline));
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
    // A tangent shared by the isodensity surface and the image plane
    // describes the arc around a billow. On a frontal cap fall back to
    // the projected cloud flow and the colour contour.
    vec3 arc = cross(normal, eyeRay);
    float bend = smoothstep(0.025, 0.23, length(grad)) * smoothstep(0.08, 0.61, length(arc));
    vec2 t = projectTangent(arc, ray);
    axis = turnTo(axis, t, 0.94 * bend * coverage * formFollow);
    axis = turnTo(axis, contour, 0.54 * smoothstep(0.05, 0.24, slope) * formFollow);
    axis = turnTo(axis, unit(vec2(-border.y, border.x)), 0.74 * smoothstep(0.105, 0.55, length(border)) * formFollow);
    pressure *= 1. - 0.24 * close;
    float load = min(1.26, textureStrength) * coverage * (1. - 0.49 * far);
    float rim = 1. - smoothstep(0.24, 0.97, bank.a);
    float wet = washPower * load * mix(0.48, 1., accent) * mix(foldWash, edgeWash.x, rim);
    float oil = oilPower * load * mix(0.075, 1., accent) * (1. - 0.57 * soft) * (1. - 0.32 * close);
    // Alpha of the reference is free. It stores how much relief the
    // oil may carry on this puff, independently of the brush pressure.
    paint.a = oil;
    float width = clamp(sqrt(textureScale), 0.68, 1.64);
    size *= mix(1., width * (0.98 + 0.13*soft - 0.04*far), min(1., wet + oil));
    if (wet <= 0.) return;
    // Two overlapping, world-locked deposits, longer across the fold
    // than down it. Mip levels suppress the individual fibres at range.
    vec3 w = p / (textureScale * (220. + 134. * high));
    float lod = 0.18 + soft * 0.41 + 1.62 * far;
    float pool = textureLod(tDabs, w * vec3(0.83, 1.47, 0.86), lod).r - 0.502;
    float stain = textureLod(tDabs, w.zxy * 1.94 + 0.11*normal, lod + 0.34).r - 0.502;
    vec2 side = vec2(-axis.y, axis.x);
    vec2 span = px * width * (6. + 4.*soft + 3.*far) * mix(0.55, 1., smoothstep(70., 760., dist));
    vec2 start = uv + span * (axis * (1.21*pool + 0.86*stain) + side * (0.71*pool - 0.19*stain));
    float depth = dist / length(ray);
    vec3 body = wetTap(start, paint.rgb, depth);
    vec3 a = wetTap(start - span*axis, paint.rgb, depth);
    vec3 b = wetTap(start + span*axis, paint.rgb, depth);
    vec3 c = wetTap(start + span*side*0.53, paint.rgb, depth);
    vec3 d = wetTap(start - span*side*0.53, paint.rgb, depth);
    vec3 wash = 0.36*body + 0.17*(a+b) + 0.15*(c+d);
    // More pigment settles on the receding darker lip of a wash.
    // Carry the difference between the neighbouring colours, leaving
    // the centre transparent. No dark line around the silhouette.
    vec3 join = (paint.rgb - 0.5*(c+d));
    vec3 edge = min(join, vec3(0.)) * (0.62 + 0.63*pool);
    vec3 tone = vec3(0.38,0.22,0.04)*pool + vec3(0.06,0.16,0.32)*stain;
    paint.rgb = max(vec3(0.), mix(paint.rgb, wash * (1. + tone * mix(0.14, 0.74, accent)) + edge, min(0.87, 1.15 * wet)));
  }
`;
