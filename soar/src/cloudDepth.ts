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

/** Uses the pass's surfaceViewAt to reconstruct the neighbouring positions. */
export const SURFACE_SLOPE_GLSL = /* glsl */ `
  // At a ledge the two neighbours may be on different faces. Use the slope
  // with the smaller depth change on each axis to stay on the current face.
  vec3 surfaceSlope(vec2 uv, vec2 stepUV, vec3 centre, mat4 projInv) {
    vec3 a = centre - surfaceViewAt(uv - stepUV, readDepth(uv - stepUV), projInv);
    vec3 b = surfaceViewAt(uv + stepUV, readDepth(uv + stepUV), projInv) - centre;
    return abs(a.z) < abs(b.z) ? a : b;
  }`;

/** View-space position and geometric normal for contact shading and moving shadows. */
export const SURFACE_NORMAL_GLSL = /* glsl */ `
  vec3 surfaceViewAt(vec2 uv, float depth, mat4 projInv) {
    vec4 v = projInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    return v.xyz / v.w;
  }
  ${SURFACE_SLOPE_GLSL}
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
    #ifdef USE_REVERSED_DEPTH_BUFFER
      if (depth <= 0.0) return 1e9;
      vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, depth, 1.0);
      return -p.z / p.w;
    #elif defined(USE_LOGARITHMIC_DEPTH_BUFFER)
      if (depth >= 1.0) return 1e9;
      return exp2(depth * 2.0 / logDepthBufFC) - 1.0;
    #else
      if (depth >= 1.0) return 1e9;
      vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      return -p.z / p.w;
    #endif
  }
  float sceneDistance(vec2 uv) {
    vec3 ray = (uProjInv * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
    return sceneViewDepth(uv) * length(ray) / -ray.z;
  }`;

/** Separate the fading foreground from samples looking through to a deeper bank.
 * Both textures carry coverage-weighted distances through MSAA and filtering. */
export const CLOUD_LAYERS_GLSL = /* glsl */ `
  uniform highp sampler2D tCloudNear;
  // Distances in xy, shares of the covered samples in zw.
  vec4 splitCloud(vec4 cloud, vec2 close) {
    float other = cloud.a - close.y;
    float mean = cloud.x / max(cloud.a, 0.001);
    // Ignore sub-metre differences from half-float rounding.
    if (min(close.y, other) < 0.001 || abs(close.x - mean * close.y) < 0.25 * cloud.a)
      return vec4(mean, mean, 0.0, 1.0);
    return vec4(close.x / close.y, (cloud.x - close.x) / other, close.y / cloud.a, other / cloud.a);
  }
  vec4 cloudLayers(vec2 uv, vec4 cloud) {
    return splitCloud(cloud, textureLod(tCloudNear, uv, 0.0).rg);
  }
  float layerContact(vec4 layers, float here, float span) {
    vec2 coverage = clamp((here - layers.xy) / span, 0.0, 1.0);
    #ifdef CLOUD_VOLUME
      // A marched layer reports the mean distance of the droplets.
      // Some already cover the surface before it reaches that mean.
      // Keep the near field precise and resolve each bank separately.
      float width = clamp(0.09 * here, 1., 4. * span);
      vec2 volume = smoothstep(-width, width, here - layers.xy);
      coverage = mix(coverage, volume, smoothstep(60., 360., here));
    #endif
    return dot(layers.zw, coverage);
  }`;

/** For lines and particles drawn after the clouds. */
export const CLOUD_VISIBILITY_GLSL = /* glsl */ `
  ${SCENE_DEPTH_GLSL}
  ${CLOUD_LAYERS_GLSL}
  uniform highp sampler2D tCloudDist;
  float throughCloud(vec2 uv, float distanceToEye, float softness) {
    vec4 cloud = texture2D(tCloudDist, uv);
    if (cloud.a <= 0.01) return 1.0;
    vec4 layers = cloudLayers(uv, cloud);
    vec2 covered = smoothstep(vec2(-softness), vec2(softness), distanceToEye - layers.xy);
    return 1.0 - cloud.a * dot(layers.zw, covered);
  }`;
