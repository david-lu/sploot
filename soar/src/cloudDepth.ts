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
