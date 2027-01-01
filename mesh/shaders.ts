// The same GLSL runs on WebGL2 and is compiled offline for WebGPU.
import { dome, studio } from './lighting.ts';

export const vertex = /* glsl */ `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 color;
layout(location=3) in vec2 uv;
layout(location=4) in float part;
layout(location=5) in vec4 detailUV;
uniform mat4 uView;
uniform mat4 uProj;
uniform int uPass; // camera, sun, ambient visibility
out vec3 vPosition;
out vec3 vNormal;
out vec4 vColor;
out vec2 vUV;
out vec4 vDetailUV;
out float vDepth;
flat out uint vPart;
${dome}
void main() {
  if (uPass == 2) {
    // The normalized mesh fits inside each tile even at its widest diagonal.
    vec3 q = transpose(domeFrame(gl_InstanceID)) * position;
    vec2 xy = (domeTile(gl_InstanceID) + .5 + q.xy / domeSpan) / domeGrid;
    gl_Position = vec4(2. * xy - 1., -2. * q.z / domeSpan, 1.);
    vDepth = 4. - q.z;
  } else {
    vec4 cam = uView * vec4(position, 1.);
    gl_Position = uProj * cam;
    vDepth = -cam.z;
  }
  vPosition = position;
  vNormal = normal;
  vColor = color;
  vUV = uv;
  vDetailUV = detailUV;
  vPart = uint(part);
}`;

export const fragment = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform int uPass;
uniform sampler2D uMap;
uniform sampler2D uMetalRough;
uniform sampler2D uNormalMap;
uniform vec3 uMaterial; // wrap U/V, alpha cutoff
uniform vec4 uFinish;
uniform vec4 uDetailWrap;
in vec3 vPosition;
in vec3 vNormal;
in vec4 vColor;
in vec2 vUV;
in vec4 vDetailUV;
in float vDepth;
flat in uint vPart;
layout(location=0) out uvec4 hit;

float address(float t, float mode) {
  return mode == 1. ? fract(t) : mode == 2. ? abs(t - 2. * floor((t + 1.) * .5)) : clamp(t, 0., 1.);
}
vec2 mapped(vec2 uv, vec2 mode) {
  return vec2(address(uv.x, mode.x), address(uv.y, mode.y));
}
uint packRGB(vec3 rgb) {
  uvec3 c = uvec3(clamp(rgb, 0., 1.) * 255. + .5);
  return c.x | (c.y << 8) | (c.z << 16);
}
// Two octahedral normals fit in one word. Crease detection still sees
// the original geometry even on heavily textured materials.
uint packNormal(vec3 n) {
  vec2 p = n.xy / max(1e-7, dot(abs(n), vec3(1.)));
  if (n.z < 0.) p = (1. - abs(p.yx)) * (step(0., p) * 2. - 1.);
  uvec2 q = uvec2(clamp(p * .5 + .5, 0., 1.) * 255. + .5);
  return q.x | (q.y << 8);
}
vec3 mappedNormal(vec3 n) {
  if (uFinish.z == 0. && uFinish.w == 0.) return n;
  // Recover the tangent frame from the actual transformed normal-map UVs.
  vec3 dx = dFdx(vPosition), dy = dFdy(vPosition);
  vec2 du = dFdx(vDetailUV.zw), dv = dFdy(vDetailUV.zw);
  vec3 t = dx * dv.y - dy * du.y;
  vec3 b = dy * du.x - dx * dv.x;
  float orient = sign(du.x * dv.y - dv.x * du.y);
  t -= n * dot(t, n);
  if (orient == 0. || dot(t, t) < 1e-20) return n;
  t = normalize(t) * orient;
  b = cross(n, t) * sign(dot(cross(n, t), b)) * orient;
  vec3 map = textureLod(uNormalMap, mapped(vDetailUV.zw, uDetailWrap.zw), 0.).rgb * 2. - 1.;
  return normalize(mat3(t, b, n) * vec3(map.xy * uFinish.zw, max(.001, map.z)));
}
void main() {
  vec2 uv = mapped(vUV, uMaterial.xy);
  if (uPass != 0) {
    if (uMaterial.z > 0. && vColor.a * textureLod(uMap, uv, 0.).a < uMaterial.z) discard;
    hit = uvec4(floatBitsToUint(vDepth), 0u, 0u, 0u);
    return;
  }
  vec4 color = vColor * textureLod(uMap, uv, 0.);
  vec3 n = normalize(vNormal);
  vec3 detail = mappedNormal(n);
  if (color.a < uMaterial.z) discard;
  vec2 rm = uFinish.xy * textureLod(uMetalRough, mapped(vDetailUV.xy, uDetailWrap.xy), 0.).gb;
  uvec2 finish = uvec2(clamp(rm, 0., 1.) * 15. + .5);
  uint pigment = packRGB(color.rgb) | (finish.x << 24) | (finish.y << 28);
  hit = uvec4(vPart, floatBitsToUint(vDepth), pigment, packNormal(n) | (packNormal(detail) << 16));
}`;

export const composite = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D uHits;
uniform highp sampler2D uPaint;
uniform highp usampler2D uShadow;
uniform mat4 uWorld;
uniform mat4 uLightView;
uniform vec4 uLighting; // intensity, shadow strength, specular strength, shadow map span
uniform vec4 uInk;
uniform vec3 uEdge; // width in pixels, crease strength, pixel size at unit depth
uniform vec4 uPencil; // pressure variation, wobble, grain, pixels per CSS pixel
uniform float uBase;
uniform int uShow; // paint, source, lines
uniform bool uClipPaint;
out vec4 fragColor;

vec3 unpackRGB(uint x) { return vec3(uvec3(x, x >> 8, x >> 16) & 255u) / 255.; }
uvec4 at(ivec2 p) {
  return texelFetch(uHits, clamp(p, ivec2(0), textureSize(uHits, 0) - 1), 0);
}
vec3 surfacePosition(vec2 pixel, float z) {
  vec2 ndc = pixel * (2. / vec2(textureSize(uHits, 0))) - 1.;
  return (uWorld * vec4(vec3(ndc, -1.) * z, 1.)).xyz;
}

${dome}
${studio}

// Three independent channels for the pressure and the two axes of drift.
// Keep the long waves on the model so that the marks follow an orbit.
vec3 lattice(ivec3 c) {
  uint h = uint(c.x) * 73856093u ^ uint(c.y) * 19349663u ^ uint(c.z) * 83492791u;
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
  return vec3(uvec3(h, h >> 10, h >> 20) & 1023u) / 511.5 - 1.;
}
vec3 noisePlane(ivec3 i, vec2 f) {
  return mix(mix(lattice(i), lattice(i + ivec3(1, 0, 0)), f.x),
             mix(lattice(i + ivec3(0, 1, 0)), lattice(i + ivec3(1, 1, 0)), f.x), f.y);
}
vec3 noiseField(vec3 p) {
  ivec3 i = ivec3(floor(p));
  vec3 f = smoothstep(vec3(0.), vec3(1.), fract(p));
  return mix(noisePlane(i, f.xy), noisePlane(i + ivec3(0, 0, 1), f.xy), f.z);
}

// Classify both sides separately so an interior line can move to either
// side of the boundary. Opposite depth differences cancel planar slopes.
vec2 crossing(uvec4 hit, vec3 n, uvec4 a, uvec4 b, float run) {
  vec2 ink = vec2(a.x != hit.x, b.x != hit.x) * .88;
  if (a.x == hit.x && b.x == hit.x) {
    float z = uintBitsToFloat(hit.y);
    vec2 dz = vec2(uintBitsToFloat(a.y), uintBitsToFloat(b.y)) - z;
    float jump = abs(dz.x + dz.y) / max(z * uEdge.z * run, 1e-7);
    float depth = smoothstep(4., 10., jump);
    ink = abs(dz.x) > abs(dz.y) ? vec2(depth, 0.) : vec2(0., depth);
  }
  if (uEdge.y > 0.) {
    vec2 turn = 1. - vec2(dot(n, unpackNormal(a.w)), dot(n, unpackNormal(b.w)));
    float threshold = mix(.85, .08, uEdge.y);
    ink = max(ink, smoothstep(.65 * threshold, 1.2 * threshold, turn) * sqrt(uEdge.y));
  }
  if (a.x == 0u) ink.x = 1.;
  if (b.x == 0u) ink.y = 1.;
  return ink;
}

// Search opposing rays for the nearest contour. Summing the directions
// that cross it gives a local normal for displacing the pencil sideways.
float pencil(ivec2 p, uvec4 hit) {
  float z = uintBitsToFloat(hit.y);
  vec3 n = unpackNormal(hit.w);
  float scale = uPencil.w;
  float drift = min(2.4 * scale, uEdge.x) * uPencil.y;
  float reach = uEdge.x * (1. + .72 * uPencil.x) + drift + 1.;
  float dist = reach, weight = 0.;
  float edgeDepth = z;
  vec2 normal = vec2(0.);
  bool outer = false;
  for (int r = 1; float(r) - .5 < dist; r++) {
    for (int i = 0; i < 4; i++) {
      ivec2 axis = i == 0 ? ivec2(1, 0) : i == 1 ? ivec2(0, 1) : i == 2 ? ivec2(1, 1) : ivec2(1, -1);
      float len = i < 2 ? 1. : 1.414214;
      uvec4 a = at(p + r * axis), b = at(p - r * axis);
      vec2 ink = crossing(hit, n, a, b, float(r) * len);
      float d = float(r) * len - .5;
      float k = max(ink.x, ink.y);
      if (k > 0. && d < reach) {
        normal += vec2(axis) / len * (ink.x - ink.y);
        bool silhouette = a.x == 0u || b.x == 0u;
        bool stronger = k > weight || (k == weight && d < dist);
        if (silhouette != outer ? silhouette : stronger) {
          dist = d;
          weight = k;
          outer = silhouette;
          edgeDepth = outer ? z : min(z, uintBitsToFloat(ink.x > ink.y ? a.y : b.y));
        }
      }
    }
  }
  if (weight == 0.) return 0.;

  // Both sides of a seam get the pressure of the foreground contour.
  normal /= max(1., length(normal));
  if (edgeDepth == z && dist > 1.) {
    uvec4 nearEdge = at(p + ivec2(round((dist - .5) * normal)));
    if (nearEdge.x == hit.x) edgeDepth = uintBitsToFloat(nearEdge.y);
  }
  vec3 anchor = surfacePosition(gl_FragCoord.xy + dist * normal, edgeDepth);
  vec3 slow = noiseField(anchor * 8. + 17.3);
  vec3 fast = noiseField(anchor * 24. + 3.7);
  float press = uPencil.x * clamp(1.35 * slow.x + .48 * fast.x, -1., 1.);
  vec2 wander = .85 * slow.yz + fast.yz + .32 * noiseField(anchor * 52.).yz;
  float offset = drift * clamp(dot(wander, normal), -1., 1.);
  float width = uEdge.x * (1. + .72 * press);

  // The silhouette has only one drawable side. Inset its centre and
  // let it lift off the boundary a little without painting outside it.
  float radius = (outer ? .47 : .55) * width;
  float inset = outer ? radius + .28 * drift : 0.;
  float across = dist - inset - clamp(offset, -.85 * radius, .85 * radius);

  // Graphite catches in slanted paper fibres and skips over finer pits.
  vec2 px = gl_FragCoord.xy / scale;
  vec2 tooth = vec2(.94 * px.x + .34 * px.y, .94 * px.y - .34 * px.x) * vec2(.87, .27);
  float grain = noisePlane(ivec3(ivec2(floor(tooth)), 11), fract(tooth)).x;
  grain = .65 * grain + .35 * lattice(ivec3(ivec2(floor(px * 1.5)), 5)).x;
  float textureAmount = uPencil.z * smoothstep(.6, 2.5, width / scale);
  float inside = radius - abs(across) + .55 * scale * textureAmount * grain;
  float feather = 1. + textureAmount * .65 * scale;
  float coverage = clamp(inside / feather + .5, 0., min(1., 2. * radius / feather));
  // A face seen edge-on may be a single pixel wide. Leave a light
  // trace there even when the centre of the stroke wanders inwards.
  if (outer) coverage = max(coverage, .5 * clamp(min(width, scale) + .5 - dist, 0., 1.));
  float graphite = smoothstep(-.6, .6, grain + .2 * press);
  float density = mix(1., .48 + .52 * graphite, textureAmount) * (1. + .3 * min(0., press));
  return weight * coverage * density;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  uvec4 hit = at(p);
  vec4 paint = texelFetch(uPaint, p, 0);
  if (hit.x == 0u) {
    if (uShow == 2) discard;
    vec4 loose = uClipPaint || uShow != 0 ? vec4(0.) : paint;
    fragColor = loose + (1. - loose.a) * groundShadow();
    return;
  }
  vec4 base = vec4(unpackRGB(hit.z), 1.);
  vec4 color = uShow == 1 ? base : uShow == 2 ? vec4(0.) : paint + (1. - paint.a) * uBase * base;
  if (color.a > .0001 && uLighting.x > 0.) {
    vec3 world = surfacePosition(gl_FragCoord.xy, uintBitsToFloat(hit.y));
    color.rgb = illuminate(color.rgb / color.a, hit, world) * color.a;
  }
  if (uShow == 1) { fragColor = color; return; }
  if (uInk.a > 0.) {
    float alpha = uInk.a * pencil(p, hit);
    color = mix(color, vec4(uInk.rgb, 1.), alpha);
  }
  fragColor = color;
}`;
