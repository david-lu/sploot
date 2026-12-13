/**
 * 4x MSAA resolves the world's colour and coverage across all samples, but the depth can come from an
 * uncovered sample or a wall hidden by the cloud mask. For mixed pixels take the nearest surface
 * depth, keeping the pixel's own colour and coverage.
 */
export const SURFACE_DEPTH_GLSL = /* glsl */ `
  float surfaceDepth(vec2 uv, float d, float coverage) {
    if (coverage <= 0.0) return 1.0;
    if (coverage >= 1.0) return d;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      if (i != 0 || j != 0) d = min(d, readDepth(uv + vec2(i, j) * texelSize));
    }
    return d;
  }`;

/** View-space position and geometric normal for contact shading and moving shadows. */
export const SURFACE_NORMAL_GLSL = /* glsl */ `
  vec3 surfaceViewAt(vec2 uv, float depth, mat4 projInv) {
    vec4 v = projInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    return v.xyz / v.w;
  }
  // At a ledge the two neighbours may be on different faces. Use the slope
  // with the smaller depth change on each axis to stay on the current face.
  vec3 surfaceSlope(vec2 uv, vec2 stepUV, vec3 centre, mat4 projInv) {
    vec3 a = centre - surfaceViewAt(uv - stepUV, readDepth(uv - stepUV), projInv);
    vec3 b = surfaceViewAt(uv + stepUV, readDepth(uv + stepUV), projInv) - centre;
    return abs(a.z) < abs(b.z) ? a : b;
  }
  vec3 surfaceViewNormal(vec2 uv, float depth, mat4 projInv) {
    vec3 centre = surfaceViewAt(uv, depth, projInv);
    vec3 dx = surfaceSlope(uv, vec2(texelSize.x, 0.0), centre, projInv);
    vec3 dy = surfaceSlope(uv, vec2(0.0, texelSize.y), centre, projInv);
    return normalize(cross(dx, dy));
  }`;

/** Depth seen by the strokes, particles and streaks drawn outside the postprocessing passes. */
export const SCENE_DEPTH_GLSL = /* glsl */ `
  uniform highp sampler2D tSceneDepth;
  uniform mat4 uProjInv;
  float sceneViewDepth(vec2 uv) {
    float depth = texture2D(tSceneDepth, uv).r;
    if (depth >= 1.0) return 1e9;
    #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
      return exp2(depth * 2.0 / logDepthBufFC) - 1.0;
    #else
      vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      return -p.z / p.w;
    #endif
  }
  float sceneDistance(vec2 uv) {
    vec3 ray = (uProjInv * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
    return sceneViewDepth(uv) * length(ray) / -ray.z;
  }`;

/** For lines and particles drawn after the clouds. Filter distance and coverage together, then divide once. */
export const CLOUD_VISIBILITY_GLSL = /* glsl */ `
  ${SCENE_DEPTH_GLSL}
  uniform highp sampler2D tCloudDist;
  float throughCloud(vec2 uv, float distanceToEye, float softness) {
    vec4 cloud = texture2D(tCloudDist, uv);
    if (cloud.a <= 0.01) return 1.0;
    float front = cloud.x / cloud.a;
    return 1.0 - cloud.a * smoothstep(front - softness, front + softness, distanceToEye);
  }`;
