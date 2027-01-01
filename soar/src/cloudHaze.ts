import { SEA_RELIEF } from './puffs';
import { SEA_BASE, SEA_SIZE } from './world';

export const CLOUD_HAZE = {
  cloudHazeOn: true, cloudHazeHeight: 300, cloudHazeFalloff: 0.6,
  cloudHazeNear: 50, cloudHazeFar: 600, cloudHazeNearStrength: 0.2, cloudHazeFarStrength: 0.45,
  cloudHazeTint: '#c3e1ff', cloudHazeTintAmount: 0,
};
export type CloudHaze = typeof CLOUD_HAZE;

// The near volume must reach the start of the surface dissolve.
export const CLOUD_FADE_END = 56;

// Both strength sliders use the opacity of 500 m of air at the bottom of the layer.
export function cloudHazeDensity(strength: number) {
  return -Math.log(Math.max(1 - strength, 1e-5)) / 500;
}

// The camera crosses the same puff field that casts shadows on the city and the air.
export const PUFF_FIELD_GLSL = /* glsl */ `
  uniform highp sampler3D tPuff;
  uniform vec3 puffMin, puffMax;
  uniform float densityScale;
  const float SIGMA = 0.07;
`;

// These two lighting passes always take the same geometric series of
// samples. Bake the midpoints, lengths and mip levels into each shader so
// the texture reads are independent. Keep the original float step sizes.
// With a ceiling, the function is named groundTransmission and counts only
// cloud below it, fading out over the 100 m above (air.wgsl groundSunlight).
export function puffTransmissionGLSL(stride: number, growth: number, steps: number, ceiling?: number) {
  let at = 0, samples = '';
  for (let j = 0; j < steps; j++) {
    const mid = Math.fround(at + stride * 0.5);
    const lod = Math.log2(Math.max(stride / 22, 1));
    const low = ceiling === undefined ? '' : ` * belowCeiling(p.y + ray.y * ${mid.toFixed(8)})`;
    samples += `    od += puffDensity(origin + delta * ${mid.toFixed(8)}, ${lod.toFixed(8)}) * ${stride.toFixed(8)}${low};\n`;
    at = Math.fround(at + stride);
    stride = Math.fround(stride * Math.fround(growth));
  }
  if (ceiling !== undefined) return /* glsl */ `
  float belowCeiling(float y) { return 1.0 - smoothstep(${ceiling.toFixed(1)}, ${(ceiling + 100).toFixed(1)}, y); }
  float groundTransmission(vec3 p, vec3 ray) {
    vec3 invSpan = 1.0 / (puffMax - puffMin);
    vec3 origin = (p - puffMin) * invSpan, delta = ray * invSpan;
    float od = 0.0;
${samples}
    return exp(-od * SIGMA * densityScale);
  }`;
  return /* glsl */ `
  float puffDensity(vec3 uvw, float lod) {
    if (any(greaterThan(abs(uvw - 0.5), vec3(0.5)))) return 0.0;
    float puff = textureLod(tPuff, uvw.yxz, lod).r;
    return clamp((puff - 0.3) / 0.4, 0.0, 1.0);
  }
  float puffTransmission(vec3 p, vec3 ray) {
    vec3 invSpan = 1.0 / (puffMax - puffMin);
    vec3 origin = (p - puffMin) * invSpan, delta = ray * invSpan;
    float od = 0.0;
${samples}
    return exp(-od * SIGMA * densityScale);
  }`;
}

// Share the same height map and optical depth between the cloud composite and the wisps.
export const CLOUD_HAZE_GLSL = /* glsl */ `
  ${PUFF_FIELD_GLSL}
  uniform float inCloud;
  uniform bool fogInReach;
  // Sample the full stretch where the surface dissolves. Stopping partway
  // through it exposes the next bank, then hides it again on entering fog.
  // Taper the far end so a new billow enters the integral gradually.
  float cloudFogAmount(vec3 eye, vec3 ray, float metres) {
    float path = 1.0 - exp(-metres / 60.0);
    if (!fogInReach) return inCloud * path;
    const float reach = ${CLOUD_FADE_END.toFixed(1)};
    const int steps = 7;
    float stride = min(metres, reach) / float(steps);
    float od = 0.0;
    for (int i = 0; i < steps; ++i) {
      float t = (float(i) + 0.5) * stride;
      vec3 uvw = (eye + ray * t - puffMin) / (puffMax - puffMin);
      float puff = textureLod(tPuff, uvw.yxz, 0.0).r;
      od += smoothstep(0.30, 0.70, puff) * (1.0 - smoothstep(0.6 * reach, reach, t));
    }
    float through = exp(-od * stride * SIGMA * densityScale);
    float fog = mix(0.90 * (1.0 - through), 1.0, inCloud);
    return fog * path;
  }

  uniform bool seaOn;
  uniform sampler2D tSea;
  uniform vec4 cloudHazeLayer; // near and far density per metre, height in metres, falloff
  uniform vec2 cloudHazeRange;
  uniform vec3 cloudHazePlayer;
  const float seaSize = ${SEA_SIZE.toFixed(1)}, seaBase = ${SEA_BASE.toFixed(1)}, relief = ${SEA_RELIEF.toFixed(1)};

  uniform vec4 awayHazeLayer;
  uniform vec2 awayHazeRange;
  // Height relative to the bank directly below this point. Smooth the small
  // folds over distance to keep the mist continuous across distant banks.
  float heightAboveBank(vec3 origin, vec3 delta, float t, vec4 layer) {
    vec3 p = origin + delta * t;
    float lod = min(5.5, log2(2.0 + t * 0.012));
    float top = relief * textureLod(tSea, p.xy, lod).r;
    return (p.z - top) / layer.z;
  }

  // Integral of smoothstep(0, 1, t). Average the transition across each
  // segment so even a narrow near-to-far blend moves smoothly during flight.
  float blendArea(float t) {
    float x = clamp(t, 0.0, 1.0);
    return x*x*x * (1.0 - 0.5*x) + max(t - 1.0, 0.0);
  }
  float playerDensity(float d0, float d1, vec4 layer, vec2 limits) {
    vec2 t = (vec2(d0, d1) - limits.x) / max(limits.y - limits.x, 1.0);
    if (min(t.x, t.y) >= 1.0) return layer.y;
    if (max(t.x, t.y) <= 0.0) return layer.x;
    float w = abs(t.y - t.x) < 0.001 ? smoothstep(0.0, 1.0, (t.x + t.y) * 0.5)
        : (blendArea(t.y) - blendArea(t.x)) / (t.y - t.x);
    return mix(layer.x, layer.y, clamp(w, 0.0, 1.0));
  }

  // Between two samples assume a straight slope. Integrate only the part
  // above the bank and below the ceiling, even for a thin layer seen from high up.
  // With s = 1 - height, the slider blends linear density s with s cubed.
  vec2 bankSegment(float h0, float h1, float d0, float d1, float start, float end, vec4 layer, vec2 limits) {
    if (min(h0, h1) >= 1.0 || max(h0, h1) < 0.0) return vec2(0.0);
    float a = 1.0 - clamp(h0, 0.0, 1.0), b = 1.0 - clamp(h1, 0.0, 1.0);
    float from = 0.0, to = 1.0;
    if (abs(h1 - h0) > 1e-5) {
      from = (clamp(h0, 0.0, 1.0) - h0) / (h1 - h0);
      to = (clamp(h1, 0.0, 1.0) - h0) / (h1 - h0);
    }
    float density = min(d0, d1) >= max(limits.x + 1.0, limits.y) ? layer.y
        : playerDensity(mix(d0, d1, from), mix(d0, d1, to), layer, limits);
    // Integrate density and t * density over the clipped segment, t = 0..1.
    // The middle of the original step can lie completely outside a thin bank.
    float mean = (a + b) * 0.5;
    float mass = mix(mean, mean * (a*a + b*b) * 0.5, layer.w);
    float moment = mix((a + 2.0*b) / 6.0, (a*a*(a + 2.0*b) + b*b*(3.0*a + 4.0*b)) / 20.0, layer.w);
    float lengthInBank = (end - start) * (to - from);
    return density * lengthInBank * vec2(mass, mix(start, end, from) * mass + lengthInBank * moment);
  }

  // Optical depth and its first moment along the ray. The latter places
  // the light probe inside the mist even when the camera is well above it.
  vec2 bankMistPath(vec3 eye, vec3 ray, float metres, float side) {
    vec4 layer = mix(cloudHazeLayer, awayHazeLayer, side);
    vec2 distances = mix(cloudHazeRange, awayHazeRange, side);
    if (!seaOn || max(layer.x, layer.y) <= 0.0) return vec2(0.0);
    // Clip to the full range of possible bank heights before sampling.
    float ceiling = seaBase + relief + layer.z;
    float endY = eye.y + ray.y * metres;
    if (min(eye.y, endY) >= ceiling || max(eye.y, endY) <= seaBase) return vec2(0.0);
    float start = 0.0, end = metres;
    if (abs(ray.y) > 1e-6) {
      vec2 limits = (vec2(seaBase, ceiling) - eye.y) / ray.y;
      start = max(start, min(limits.x, limits.y));
      end = min(end, max(limits.x, limits.y));
    }
    vec3 relativeEye = eye - cloudHazePlayer;
    float closest = -dot(relativeEye, ray);
    // Trace in map coordinates, with z in metres above the sea datum.
    vec3 origin = vec3(eye.xz / seaSize + 0.5, eye.y - seaBase);
    vec3 delta = vec3(ray.xz / seaSize, ray.y);
    #ifdef ANALYTIC_MIST
    // Fit two slopes through the clipped bank. Each slope has an exact
    // integral for the linear/cubic falloff, including its light centre.
    // Ease the join toward closest approach on long camera orbits so
    // the near density still reaches the player between the endpoints.
    float inside = min(closest - start, end - closest);
    float mid = mix(0.5 * (start + end), closest, smoothstep(0.0, max(0.25 * (end - start), 1.0), inside));
    float h0 = heightAboveBank(origin, delta, start, layer);
    float h1 = heightAboveBank(origin, delta, mid, layer);
    float h2 = heightAboveBank(origin, delta, end, layer);
    float d0 = length(relativeEye + ray * start);
    float d1 = length(relativeEye + ray * mid);
    float d2 = length(relativeEye + ray * end);
    return bankSegment(h0, h1, d0, d1, start, mid, layer, distances)
         + bankSegment(h1, h2, d1, d2, mid, end, layer, distances);
    #else
    // Fixed distances from entry keep the near samples still as the exit
    // moves past a roof or the horizon. Eleven growing steps cover 16 km.
    float stride = 64.0, stopAt = start + stride;
    float prev = heightAboveBank(origin, delta, start, layer);
    vec2 sum = vec2(0.0);
    float d0 = length(relativeEye + ray * start);
    for (int i = 0; i < 12; ++i) {
      float next = min(stopAt, end);
      if (closest > start) next = min(next, closest);
      float h = heightAboveBank(origin, delta, next, layer);
      float d1 = length(relativeEye + ray * next);
      sum += bankSegment(prev, h, d0, d1, start, next, layer, distances);
      if (next >= end) break;
      start = next;
      prev = h;
      d0 = d1;
      if (next >= stopAt) {
        stride *= 1.6;
        stopAt += stride;
      }
    }
    return sum;
    #endif
  }

  // Both layers use the bank's directional colour and lighting. Combine
  // their moments before sampling light, including on open sky and wisps.
  vec2 cloudHazePath(vec3 eye, vec3 ray, float metres, float side) {
    return bankMistPath(eye, ray, metres, side) + groundHazePath(eye.y, ray.y, metres);
  }
`;
