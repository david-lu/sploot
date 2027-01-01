/**
 * A splat is drawn as one instanced quad or a short run of dabs. The vertex shader projects the
 * splat's 3D covariance to screen space exactly as a Gaussian splatting
 * renderer would, then, instead of an ellipse, lays a brush stroke along it:
 * the stroke's width comes from the splat's extent across the stroke and its
 * length from the extent along it. The fragment shader paints the stroke
 * (tapered silhouette, ragged edges, bristle streaks, dry-brush gaps, relief).
 *
 * Each splat can get a different brush depending on how elongated it is in
 * 3D: round splats can become watercolour splotches and needle-like ones
 * pencil lines, with the main brush in between.
 *
 * Style ids: 0 flat, 1 round, 2 comet, 3 plain Gaussian, 4 watercolour, 5 pencil
 * head, 6-10 scanned (oil, sweep, dry, dab, splatter), 11 crosshatch, 12 scratch,
 * 13 cut-out, 14 hidden, 15 stamp.
 */

// Shared by the stroke and Gaussian passes. Use the longer of the two
// equivalent eigenvectors. On horizontal splats l1 - a is almost zero
// and rounding it before normalising can turn a line by 90 degrees.
const ellipseAxesGlsl = /* glsl */ `
  float mid = 0.5 * (a + d);
  float rad = length(vec2(0.5 * (a - d), b));
  float l1 = mid + rad;
  float l2 = max(mid - rad, 0.05);
  vec2 major = a >= d ? vec2(l1 - d, b) : vec2(b, l1 - a);
  major = dot(major, major) < 1e-12 ? vec2(1.0, 0.0) : normalize(major);
`;

// Project the peak opacity and draw its falloff with the same random mix.
// The index belongs to the original splat, before sorting or dab copies.
const gaussianMixGlsl = /* glsl */ `
float gaussianMix(float amount, float jitter, uint i, uint channel) {
  if (jitter <= 0.0) return amount;
  float r = float(hash(i ^ hash(channel * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu) / 16777216.0;
  return clamp(amount + (2.0 * r - 1.0) * jitter, 0.0, 1.0);
}
`;

const varyGlsl = /* glsl */ `vec3 vary(vec3 rgb, vec3 hsv) {
  float y = dot(rgb, vec3(0.299, 0.587, 0.114));
  vec2 iq = vec2(dot(rgb, vec3(0.596, -0.274, -0.322)), dot(rgb, vec3(0.211, -0.523, 0.312)));
  float c = cos(hsv.x), s = sin(hsv.x);
  iq = mat2(c, s, -s, c) * iq * (1.0 + hsv.y);
  y *= 1.0 + hsv.z;
  return clamp(vec3(y + 0.956 * iq.x + 0.621 * iq.y,
                    y - 0.272 * iq.x - 0.647 * iq.y,
                    y - 1.106 * iq.x + 1.703 * iq.y), 0.0, 1.0);
}`;

/**
 * Cast shadow (see FrameParams.castShadow), in both passes that read the
 * splats' colours (the strokes' and the Gaussian render's, which the strokes
 * take colour from), so it's the same in both. A shadow map: what casts it
 * (a character) drawn from the light into a depth texture, uShadowMat taking
 * the world into it. A splat whose centre is behind it, seen from the light,
 * has the colour blended over it.
 *
 * Soft as the light is wide, by the gap between the caster and the splat
 * (the blockers found round it first, their depth averaged), sharp where
 * they touch (the feet), softer further off; and never sharper than the
 * splat itself is wide, seen from the light, so a big splat on the edge is
 * shaded by how much of it is in the shadow, not all or nothing by its
 * centre. It gets lighter the further it falls from the caster, by as much
 * as asked by the length of the caster's own shadow (her head's), and fades
 * out over the second half of its reach past it.
 * The modes are CAST_SHADOW_BLENDS' (renderer.ts).
 */
/**
 * Distance detail (see detail.ts): each splat's region and set (near or
 * far), and each region's weight for each set this frame; a splat's opacity
 * is scaled by its weight. 1 everywhere with it off.
 */
const detailGlsl = /* glsl */ `
uniform highp usampler2D uDetail;
uniform highp sampler2D uDetailW;
uniform bool uDetailOn;
float detailWeight(uint i) {
  if (!uDetailOn) return 1.0;
  uint e = texelFetch(uDetail, ivec2(int(i & 4095u), int(i >> 12)), 0).r;
  uint k = (e & 0x7fffu) * 2u + (e >> 15);
  return texelFetch(uDetailW, ivec2(int(k & 4095u), int(k >> 12)), 0).r;
}

// Ease out the near side of the sky before the sorter cuts it away.
// Measure from the core so zooming out can't widen the transition.
// Evaluate for this view, even between sorts, in both drawing passes.
uniform vec4 uBackCore;
float backFade(uint flags, vec3 p) {
  if ((flags & 0x8000u) == 0u || uBackCore.w <= 0.0) return 1.0;
  vec3 toCore = uBackCore.xyz - p;
  float margin = (mat3(uView) * toCore).z + uBackCore.w;
  return smoothstep(0.0, 0.06 * max(length(toCore), uBackCore.w), margin);
}
`;

const castShadowGlsl = /* glsl */ `
uniform highp sampler2D uShadowMap;  // the caster's depth from the light (0-1)
uniform mat4 uShadowMat;    // world to the map's clip space (orthographic)
uniform vec4 uShadowColor;  // the colour, and its strength (0: off)
uniform vec4 uShadowB;      // world units the map's depth spans, and across it; the depth bias (world); the blend mode
uniform vec4 uShadowC;      // how much wider the soft edge gets per world unit past the caster; how far past it it reaches (world); how much lighter it gets (0-1); how far past it that's reached (world)
// A disc of taps (the centre, then two rings), turned a different way for
// each splat so the steps between them don't line up from one to the next.
const vec2 SHADOW_TAPS[13] = vec2[13](
  vec2(0.0, 0.0),
  vec2(0.5, 0.0), vec2(-0.25, 0.433), vec2(-0.25, -0.433),
  vec2(0.866, 0.5), vec2(0.0, 1.0), vec2(-0.866, 0.5), vec2(-0.866, -0.5), vec2(0.0, -1.0), vec2(0.866, -0.5),
  vec2(0.4, 0.69), vec2(-0.8, 0.0), vec2(0.4, -0.69));
// Photoshop's Color blend: a's hue and saturation at b's lightness.
vec3 shadowHueSat(vec3 a, vec3 b) {
  const vec3 W = vec3(0.3, 0.59, 0.11);
  float l = dot(b, W);
  vec3 r = a + (l - dot(a, W));
  float lo = min(r.r, min(r.g, r.b)), hi = max(r.r, max(r.g, r.b));
  if (lo < 0.0) r = l + (r - l) * l / max(l - lo, 1e-5);
  if (hi > 1.0) r = l + (r - l) * (1.0 - l) / max(hi - l, 1e-5);
  return r;
}
vec3 shadowBlend(vec3 b, vec3 s, int mode) {
  if (mode == 1) return b * s;                                              // multiply
  if (mode == 2) return min(b, s);                                          // darken
  if (mode == 3) return 1.0 - min(vec3(1.0), (1.0 - b) / max(s, vec3(1e-3)));  // colour burn
  if (mode == 4) return max(b + s - 1.0, 0.0);                              // linear burn
  if (mode == 5) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));  // overlay
  if (mode == 6) {                                                          // soft light (W3C)
    vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
    return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(0.5, s));
  }
  if (mode == 7) return shadowHueSat(s, b);                                 // colour
  if (mode == 8) return shadowHueSat(b, s);                                 // luminosity
  if (mode == 9) return 1.0 - (1.0 - b) * (1.0 - s);                        // screen
  if (mode == 10) return max(b, s);                                         // lighten
  return s;                                                                 // normal
}
// The splat at p, its 3D covariance packed in t1 (as the splats are), coloured c.
vec3 castShadow(vec3 p, uvec4 t1, vec3 c) {
  if (uShadowColor.a <= 0.0) return c;
  vec3 q = (uShadowMat * vec4(p, 1.0)).xyz * 0.5 + 0.5;
  if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) return c;
  float range = uShadowB.x, across = uShadowB.y;
  float z = q.z - uShadowB.z / range;
  float texel = 1.0 / float(textureSize(uShadowMap, 0).x);
  // How wide the splat is (about its longest spread: the trace is near its square), in the map.
  vec2 c0 = unpackHalf2x16(t1.x), c1 = unpackHalf2x16(t1.y), c2 = unpackHalf2x16(t1.z);
  float own = sqrt(max(c0.x + c1.y + c2.y, 0.0) * uCovScale) / across;
  float ang = 6.2831853 * fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  mat2 turn = mat2(cos(ang), sin(ang), -sin(ang), cos(ang));
  // The blockers: anything in front of the splat as wide round it as the
  // soft edge could be, their depth averaged.
  float search = min(max(own + uShadowC.x * uShadowC.y / across, 2.0 * texel), 0.25);
  float sum = 0.0, n = 0.0;
  for (int i = 0; i < 13; i++) {
    float d = textureLod(uShadowMap, q.xy + turn * SHADOW_TAPS[i] * search, 0.0).r;
    if (d < z) { sum += d; n += 1.0; }
  }
  if (n == 0.0) return c;
  float gap = (q.z - sum / n) * range;  // from the caster to the splat, world units
  // The soft edge as wide as the light makes it that far off, and at least the splat.
  float r = min(max(own + uShadowC.x * gap / across, 1.5 * texel), 0.25);
  float shade = 0.0;
  for (int i = 0; i < 13; i++) shade += step(textureLod(uShadowMap, q.xy + turn * SHADOW_TAPS[i] * r, 0.0).r, z);
  // Lighter the further it falls from the caster (darkest where they touch),
  // by uShadowC.z of its strength at uShadowC.w past it (her head's shadow);
  // gone over the second half of the reach.
  float t = min(gap / uShadowC.y, 1.0);
  float k = uShadowColor.a * shade / 13.0 * (1.0 - uShadowC.z * min(gap / uShadowC.w, 1.0)) * (1.0 - smoothstep(0.5, 1.0, t));
  if (k <= 0.0) return c;
  return mix(c, clamp(shadowBlend(c, uShadowColor.rgb, int(uShadowB.w + 0.5)), 0.0, 1.0), min(k, 1.0));
}
`;

// Projection, Gaussian colour sampling and painting share the visible surface.
// Row zero is at the bottom on both renderers. The Gaussian pass and WebGPU
// resolution bands may have a different pixel grid from the surface.
const surfaceRead = /* glsl */ `
uniform highp usampler2D uSurface;
uniform vec4 uClip; // raster to surface scale, depth tolerance, mode (0 off, 1 silhouette, 2 parts)
bool outsideSurface(vec2 owner) {
  uvec2 hit = texelFetch(uSurface, ivec2(gl_FragCoord.xy * uClip.xy), 0).xy;
  if (hit.x == 0u) return true;
  if (uClip.w < 2.0) return false;
  return float(hit.x) != owner.x || abs(uintBitsToFloat(hit.y) - owner.y) > uClip.z;
}
`;
const surfaceVertex = /* glsl */ `
uniform highp usampler2D uSurfacePoints;
uniform vec4 uClipAxis;
uniform vec4 uClip;
vec2 surfacePoint(ivec2 tc) {
  if (uClip.w < 2.0) return vec2(0.0);
  uvec4 point = texelFetch(uSurfacePoints, tc, 0);
  return vec2(float(point.w), dot(uClipAxis, vec4(uintBitsToFloat(point.xyz), 1.0)));
}
`;

/**
 * Pass 1, once per splat per frame: a fragment per splat (1024 per row)
 * projects it, picks its brush and works out its stroke in screen space,
 * then packs the result into two RGBA32UI textures:
 *   0: centre x, y (NDC, float bits), along-axis and across-axis NDC offsets (2 × half2)
 *   1: colour rgba8, tint rgb8 + style (4 bits) and brush slot (4 bits), size in px (half2), bend and blur radius in px (half2)
 * A size of 0 marks a culled splat.
 */
export const projectFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uSplats;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec2 uFocal;
uniform vec2 uViewport;
uniform float uCovScale;

uniform float uMinWidth;
uniform float uMaxWidth;
uniform float uSizes[8];
uniform int uSizeCount;
uniform float uMinAspect;
uniform float uMaxLength;
uniform int uShape;
uniform int uRuleCount;
// Brush rules, one entry per 'or' group of each rule, in order.
uniform int uRuleShape[16];
uniform int uRuleSlot[16];      // its rule's tip slot (1-8)
// (min, max) of the group's conditions on: ratio and opacity; rank and hue;
// saturation and brightness; lightness and random; screen angle and size.
uniform vec4 uRuleA[16];
uniform vec4 uRuleB[16];
uniform vec4 uRuleC[16];
uniform vec4 uRuleD[16];
uniform vec4 uRuleE[16];
uniform float uRulePx; // render pixels per CSS pixel
uniform bool uRuleAngle;
uniform float uPencilWidth;
uniform float uThin;
// 1 while Smooth colour is on: colour jitter is keyed on each splat's
// (smoothed) colour, so a patch smoothed to one colour shifts as one.
uniform float uJitterByColour;
// Animation, each stroke's largest change per step: turn (radians), move and
// curve (× its width), size (× itself); all 0 is off. And the step it's on.
uniform vec4 uBoil;
// ... and its colour: hue (radians), saturation and brightness (× themselves).
uniform vec3 uBoilColour;
uniform uint uBoilStep;
uniform vec3 uBoilPx;  // turn, move, size in render pixels. Each replaces its uBoil component.
// Each brush's own settings, per slot (1-8: the rules; 0: the default brush).
// Width and length multipliers, angle (radians), 1 = angle on screen /
// 0 = from the splat's direction.
uniform vec4 uTip[9];
uniform vec4 uFromGaussian[9]; // colour, opacity, colour jitter, opacity jitter
uniform vec4 uGaussianShape[9]; // length, width, angle, straightness
uniform vec4 uGaussianJitter[9];
uniform vec4 uGaussianPosition[9]; // position, position jitter, separate shape channels
uniform vec4 uTint[9];    // tint colour (rgb) and amount, Photoshop's Color blend
uniform vec4 uJitter[9];  // size, angle (radians), colour; bend
uniform vec4 uPaint[9];   // opacity, opacity curve, scatter extent, tint jitter

// The slot of the rule that picked this splat's brush (0 = none).
int slot = 0;
// The original projected ellipse, before the brush changes its pose.
vec4 gShape;
float gPosition;
vec2 gMajor, gRadii;
float gAlpha;

// The low-resolution Gaussian render (see occludeVert): per pixel, its
// opacity and the mean and spread of the depth it sits at, and its colour.
uniform highp sampler2D uDepth;
uniform highp sampler2D uGauss;
uniform vec2 uDepthSize;
uniform int uOcclude;
// Ambient occlusion (see aoFrag), and how much it darkens (0: off).
uniform sampler2D uAO;
uniform float uAOStrength;
uniform float uVolBlurPx;  // the volumetric blur's radius at 1, px
// Volumetric: opacity and tint by distance from the camera (see
// volumetric.ts), looked up by view depth × uVolScale (0: off): row 0 the
// tint colour and amount, row 1 the opacity (multiplying the splat's own).
uniform sampler2D uVol;
uniform float uVolScale;
vec4 volTint(float z) { return texture(uVol, vec2(clamp(z * uVolScale, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.25)); }
float volOpacity(float z) { return texture(uVol, vec2(clamp(z * uVolScale, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.75)).r; }
float volBlur(float z) { return texture(uVol, vec2(clamp(z * uVolScale, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.75)).g; }
// See-through (see FrameParams.seeThrough): splats reaching into the cone
// from the camera to a point (view space; w: the cone's radius there, 0:
// off) fade to opacity uSeeEnd.y, up to uSeeEnd.x of the way there. "reach":
// how far the splat reaches from its centre (its strokes are as long), so a
// long one centred just outside (a trunk) fades too.
uniform vec4 uSee;
uniform vec2 uSeeEnd;
float seeThrough(vec3 c, float reach) {
  if (uSee.w <= 0.0) return 1.0;
  float t = dot(c, uSee.xyz) / dot(uSee.xyz, uSee.xyz);
  if (t <= 0.0 || t >= uSeeEnd.x) return 1.0;
  float r = uSee.w * t, d = max(length(c - t * uSee.xyz) - reach, 0.0);
  float inside = (1.0 - smoothstep(0.6 * r, r, d)) * (1.0 - smoothstep(0.8 * uSeeEnd.x, uSeeEnd.x, t));
  return 1.0 - (1.0 - uSeeEnd.y) * inside;
}
${castShadowGlsl}
${detailGlsl}
// Fade strokes by how much the surfaces in front let through (occlusion on).
uniform int uHide;
// Last frame's occlusion per splat (see below), and the weight of this frame's.
uniform highp usampler2D uPrevSeen;
uniform float uSeenK;

uniform int uCount;

layout(location = 0) out uvec4 o0;
layout(location = 1) out uvec4 o1;
layout(location = 2) out uvec4 o2;

uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du;
  x ^= x >> 15; x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}
float rnd(uint i, uint k) {
  return float(hash(i ^ hash(k * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu) / 16777216.0;
}
${gaussianMixGlsl}
// Smooth value noise over colour space, 0-1: the same colour always gets the
// same value, and close colours close values (no jumps inside a patch whose
// colours differ by a hair). Rescaled so its spread is near a uniform's.
float colourRnd(vec3 c, uint k) {
  vec3 p = c * 6.0, f = fract(p), w = f * f * (3.0 - 2.0 * f);
  uvec3 b = uvec3(ivec3(floor(p)) + 64);
  float v = 0.0;
  for (int n = 0; n < 8; n++) {
    uvec3 o = uvec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
    uvec3 q = b + o;
    float r = rnd(hash(q.x ^ hash(q.y ^ hash(q.z))), k);
    vec3 s = mix(1.0 - w, w, vec3(o));
    v += r * s.x * s.y * s.z;
  }
  return clamp(0.5 + (v - 0.5) * 1.8, 0.0, 1.0);
}

void cull() { o0 = uvec4(0u); o1 = uvec4(0u); }

uniform highp usampler2D uSurface;
uniform highp usampler2D uSurfacePoints;
uniform vec4 uClip;
uint surfaceId;
// How much of a point at depth z at this NDC position shows through in the
// Gaussian render: 1 minus the opacity in front of it, modelling the
// pixel's opacity as spread normally around its mean depth. Also returns
// the Gaussian render's colour there (rgb, and its opacity in a).
float visible(vec2 ndc, float z, out vec4 colour) {
  colour = vec4(0.0);
  // Past the screen's edge, the nearest pixel on it (the occluder buffer
  // clamps): treating off-screen as "seen" made strokes at the edge blink
  // as their samples crossed it.
  vec2 uv = ndc * 0.5 + 0.5;
  if (uClip.w >= 2.0) {
    // A bilinear tap on a seam can pick up another part's paint. Match
    // the sample at the Gaussian texel's centre to its actual owner.
    ivec2 p = clamp(ivec2(uv * uDepthSize), ivec2(0), ivec2(uDepthSize) - 1);
    ivec2 q = ivec2((vec2(p) + 0.5) * vec2(textureSize(uSurface, 0)) / uDepthSize);
    if (texelFetch(uSurface, q, 0).x != surfaceId) return 0.0;
    colour = texelFetch(uGauss, p, 0);
  } else colour = texture(uGauss, uv);
  vec4 m = texture(uDepth, uv);
  if (m.a < 0.01) return 1.0;
  // Mean and spread of the pixel's inverse depth (see occludeFrag).
  float mean = m.r / m.a;
  // Floor on the spread: a surface is never thinner than a sliver of depth.
  float sd = sqrt(max(m.g / m.a - mean * mean, 0.0) + (0.003 * mean) * (0.003 * mean));
  // How much of the pixel's opacity is in front of z (normal CDF, approx.;
  // nearer is larger in inverse depth).
  float inFront = 1.0 / (1.0 + exp(-1.7 * (mean - 1.0 / z) / max(sd, 1e-9)));
  return 1.0 - min(m.a, 1.0) * inFront;
}

// How much of a point at depth z at this NDC position the Gaussian render
// lets through: 1 minus the opacity clearly in front of it. Opacity within
// a couple of spreads of z is the surface the point itself is part of, so a
// splat on the visible surface counts as fully shown.
float shown(vec2 ndc, float z) {
  vec4 m = texture(uDepth, ndc * 0.5 + 0.5);
  if (m.a < 0.01) return 1.0;
  float mean = m.r / m.a;
  float sd = sqrt(max(m.g / m.a - mean * mean, 0.0) + (0.003 * mean) * (0.003 * mean));
  float inFront = 1.0 / (1.0 + exp(-1.7 * ((mean - 1.0 / z) / max(sd, 1e-9) - 2.0)));
  return 1.0 - min(m.a, 1.0) * inFront;
}

// The Gaussian render's colour at an NDC point (normalised by its opacity).
vec3 gaussColor(vec2 ndc) {
  vec4 g = texture(uGauss, ndc * 0.5 + 0.5);
  return g.rgb / max(g.a, 1e-3);
}
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

// Orient a brush with an axis that has two equally valid directions. The
// projection is unchanged when the axis flips. Keeping part of the original
// direction avoids a sudden reversal as it crosses perpendicular.
vec2 followAxis(vec2 dir, vec2 axis, float amount) {
  return normalize(mix(dir, dot(dir, axis) * axis, amount));
}

// A round stamp is a unit disc mapped onto the projected ellipse. Rotate
// its texture inside the disc, before stretching it. Negating both ellipse
// axes also negates the two dot products, leaving the same mark.
mat2 stampAxes(vec2 x, vec2 y, vec2 uv) {
  return mat2(x * uv.x + y * uv.y, y * uv.x - x * uv.y);
}

// Thinning: a splat enlarged to a stroke much bigger than itself is kept
// with probability ~ uThin⁻¹ × (its own area / the stroke's area). Instead of
// a hard cut (strokes blinking in and out while zooming), a stroke fades in
// over the first 50% past its own random threshold.
float thinFade(uint i, float ratio) {
  if (uThin <= 0.0) return 1.0;
  return smoothstep(1.0, 1.5, ratio / max(rnd(i, 14u) * uThin, 1e-6));
}

uint pack8(vec4 c) {
  uvec4 b = uvec4(clamp(c, 0.0, 1.0) * 255.0 + 0.5);
  return b.x | (b.y << 8) | (b.z << 16) | (b.w << 24);
}

// Photoshop's Color blend: the tint's hue and saturation at c's lightness.
vec3 colorBlend(vec3 tint, vec3 c) {
  const vec3 W = vec3(0.3, 0.59, 0.11);
  float l = dot(c, W);
  vec3 r = tint + (l - dot(tint, W));
  float lo = min(r.r, min(r.g, r.b)), hi = max(r.r, max(r.g, r.b));
  if (lo < 0.0) r = l + (r - l) * l / max(l - lo, 1e-5);
  if (hi > 1.0) r = l + (r - l) * (1.0 - l) / max(hi - l, 1e-5);
  return r;
}

vec3 vary(vec3 rgb, vec3 hsv);

// This splat's volumetric blur, px: the stroke is drawn as if blurred by it
// (see strokeFrag), wider by it all round.
float gBlur = 0.0;
// Volumetric blur thins strokes out: blurred by b px, a stroke covers far
// more pixels, so only this share of them is drawn (by the splat, so always
// the same ones), each that much stronger (up to fully opaque). Enough still
// overlap (about four anywhere) to blend into one soft blur, and the pixels
// drawn stay near what the sharp strokes cover.
float blurKeep(vec2 size, float b) {
  return b > 0.0 ? min(1.0, 4.0 * size.x * size.y / ((size.x + 2.0 * b) * (size.y + 2.0 * b))) : 1.0;
}

void emit(vec4 clip, vec2 alongPx, vec2 acrossPx, vec4 color, vec3 tint, int style, vec2 size, float bend) {
  vec2 k = 2.0 / uViewport;
  vec2 centre = clip.xy / clip.w;
  vec2 restAlong = alongPx;
  // Animation: every step, each stroke is redrawn a little differently, like
  // hand-drawn frames. Each change is uniformly random between minus and plus
  // its setting, new every step and always from the stroke's own pose (so
  // strokes shake in place, never drift). (Not the plain Gaussian splats.)
  if (style != 3 && (any(greaterThan(uBoil, vec4(0.0))) || any(greaterThan(uBoilColour, vec3(0.0))) || any(greaterThan(uBoilPx, vec3(0.0))))) {
    uint i = uint(gl_FragCoord.y) * 1024u + uint(gl_FragCoord.x);
    uint h = i ^ hash(uBoilStep * 0x632be5abu + 0x2545f491u);
    vec2 dirA = normalize(alongPx + vec2(1e-9, 0.0)), dirC = normalize(acrossPx + vec2(0.0, 1e-9));
    centre += (dirA * (rnd(h, 22u) * 2.0 - 1.0) + dirC * (rnd(h, 23u) * 2.0 - 1.0)) * (uBoil.y * size.y + uBoilPx.y) * k;
    // Measure both changes at the longer axis's tip, before either transform.
    // The transverse axis can be longer, especially for rotated stamps.
    float invRadius = 2.0 / max(max(size.x, size.y), 1e-5);
    float turn = rnd(h, 20u) * 2.0 - 1.0;
    float c, s;
    if (uBoilPx.x > 0.0) {
      // A tip moving by d traces a chord d = 2r sin(angle/2). Recover
      // cos and sin directly, limiting tiny strokes to a quarter turn.
      float halfSin = turn * min(0.5 * uBoilPx.x * invRadius, 0.70710678);
      c = 1.0 - 2.0 * halfSin * halfSin;
      s = 2.0 * halfSin * sqrt(1.0 - halfSin * halfSin);
    } else {
      c = cos(turn * uBoil.x);
      s = sin(turn * uBoil.x);
    }
    float scale = min(uBoil.z + uBoilPx.z * invRadius, 0.95);
    float grow = 1.0 + (rnd(h, 21u) * 2.0 - 1.0) * scale;
    mat2 R = mat2(c, s, -s, c);
    alongPx = R * alongPx * grow;
    acrossPx = R * acrossPx * grow;
    size *= grow;
    // Curve: bend is the bow at the middle in half-widths, so × 2 for widths.
    // (Only brushes that bend: the procedural ones and the long scans.)
    if (style != 4 && (style != 5 || uJitter[slot].w > 0.0) && (style <= 8 || style == 12 || style == 15)) {
      bend = clamp(bend + (rnd(h, 24u) * 2.0 - 1.0) * 2.0 * uBoil.w, -2.5, 2.5);
    }
    // Colour: hue turned, saturation and brightness scaled, the same for the
    // stroke's second tint so the two keep their difference.
    if (any(greaterThan(uBoilColour, vec3(0.0)))) {
      vec3 shift = (vec3(rnd(h, 25u), rnd(h, 26u), rnd(h, 27u)) * 2.0 - 1.0) * uBoilColour;
      color.rgb = vary(color.rgb, shift);
      tint = vary(tint, shift);
    }
  }
  if (any(greaterThan(gShape.xyz, vec3(0.0)))) {
    // Choose the nearer end of the ellipse from the resting stroke.
    // Using the animated axis here flips the tip whenever it crosses 90°.
    vec2 target = dot(restAlong, gMajor) < 0.0 ? -gMajor : gMajor;
    vec2 dir = normalize(mix(alongPx * (2.0 / size.x), target, gShape.z));
    size = mix(size, 2.0 * gRadii, gShape.xy);
    alongPx = dir * (0.5 * size.x);
    acrossPx = vec2(-dir.y, dir.x) * (0.5 * size.y);
    // Undo fading for size limits and thinning as the stroke returns to
    // its natural footprint. Keep scene visibility and volume attenuation.
    color.a = mix(color.a, gAlpha, min(gShape.x, gShape.y));
  }
  centre = mix(centre, clip.xy / clip.w, gPosition);
  bend *= 1.0 - gShape.w;
  if (color.a < 1.0 / 255.0) { cull(); return; }
  if (gBlur > 0.0 && style != 3) {
    uint i = uint(gl_FragCoord.y) * 1024u + uint(gl_FragCoord.x);
    // Jittered, by the splat (so steady): each stroke blurred by its own
    // amount, from 0.35× to 1.65× the volumetric blur, and moved by about
    // half of it in any direction, so neighbours' soft edges don't line up
    // into one even smear along a shape's outline.
    gBlur *= 0.35 + 1.3 * rnd(i, 30u);
    float ang = 6.2831853 * rnd(i, 31u);
    centre += vec2(cos(ang), sin(ang)) * (rnd(i, 32u) + rnd(i, 33u)) * 0.5 * gBlur * k;
    // A tiny zoom can carry a blurred patch across its thinning threshold.
    // Centre a fade on it so the expected coverage stays the same.
    float keep = blurKeep(size, gBlur);
    if (keep < 1.0) {
      float band = min(0.1 * keep, 1.0 - keep);
      float margin = keep - rnd(i, 29u);
      if (margin <= -band) { cull(); return; }
      color.a *= smoothstep(-band, band, margin);
    }
  }
  // Off screen only if the whole quad is (with room for padding, bend and
  // ragged edges), so big strokes don't pop in at the edges while panning.
  vec2 ext = (size.y * abs(uPaint[slot].z) + abs(alongPx) * 1.6 + abs(acrossPx) * 3.5 + 4.0 + gBlur) * k;
  if (any(greaterThan(abs(centre) - ext, vec2(1.0)))) { cull(); return; }
  o0 = uvec4(floatBitsToUint(centre.x), floatBitsToUint(centre.y),
             packHalf2x16(alongPx * k), packHalf2x16(acrossPx * k));
  o1 = uvec4(pack8(color), pack8(vec4(tint, 0.0)) | (uint(style) << 24) | (uint(slot) << 28),
             packHalf2x16(size), packHalf2x16(vec2(bend, gBlur)));
}

// Shift hue (radians), saturation and value (both relative) in YIQ space.
${varyGlsl}

void main() {
  o2 = uvec4(packHalf2x16(vec2(-1.0, 0.0)), 0u, 0u, 0u);  // no occlusion this frame
  uint i = uint(gl_FragCoord.y) * 1024u + uint(gl_FragCoord.x);
  if (i >= uint(uCount)) { cull(); return; }
  // Distance detail: this splat's share this frame (none: not drawn at all).
  float detail = detailWeight(i);
  if (detail <= 0.0) { cull(); return; }
  ivec2 tc = ivec2(int((i & 1023u) << 1), int(i >> 10));
  uvec4 t0 = texelFetch(uSplats, tc, 0);
  uvec4 t1 = texelFetch(uSplats, tc + ivec2(1, 0), 0);

  vec3 p = uintBitsToFloat(t0.xyz);
  vec4 cam = uView * vec4(p, 1.0);
  vec4 clip = uProj * cam;
  // A large ellipse can still cover the screen with its centre well
  // outside it. Ease out the coarse cull before testing the footprint in emit().
  float offset = max(abs(clip.x), abs(clip.y));
  if (clip.w <= 0.0 || clip.z < -clip.w || clip.z > clip.w || offset >= 3.5 * clip.w) { cull(); return; }

  vec4 col = vec4(float(t0.w & 0xffu), float((t0.w >> 8) & 0xffu),
                  float((t0.w >> 16) & 0xffu), float(t0.w >> 24)) / 255.0;
  vec3 own = col.rgb;
  // Project the 3D covariance to a 2D one in pixels (EWA splatting).
  vec2 c0 = unpackHalf2x16(t1.x);
  vec2 c1 = unpackHalf2x16(t1.y);
  vec2 c2 = unpackHalf2x16(t1.z);
  mat3 Vrk = mat3(c0.x, c0.y, c1.x,
                  c0.y, c1.y, c2.x,
                  c1.x, c2.x, c2.y) * uCovScale;
  float z = -cam.z;
  mat3 J = mat3(uFocal.x / z, 0.0, 0.0,
                0.0, uFocal.y / z, 0.0,
                uFocal.x * cam.x / (z * z), uFocal.y * cam.y / (z * z), 0.0);
  mat3 T = J * mat3(uView);
  mat3 cov = T * Vrk * transpose(T);
  float a = cov[0][0] + 0.3;
  float b = cov[0][1];
  float d = cov[1][1] + 0.3;

${ellipseAxesGlsl}

  // Test the original projected ellipse before the brush can change it.
  // All other inputs, including the random slice, are fixed per splat.
  int style = uShape;
  if (style != 3 && uRuleCount > 0) {
    vec2 er = unpackHalf2x16(t1.w);
    float ratio = abs(er.x); // the sign flags the back layer
    float draw = rnd(i, 60u);
    float screenAngle = 0.0;
    if (uRuleAngle) {
      screenAngle = major.x == 0.0 ? 90.0 : degrees(atan(major.y, major.x));
      if (screenAngle < 0.0) screenAngle += 180.0;
    }
    // Diameter at two standard deviations, without the pixel filter.
    float screenSize = 4.0 * sqrt(max(l1 - 0.3, 0.0)) / uRulePx;
    // Colour as on a colour picker (HSV; hue in degrees, -1 for greys) and lightness (luma).
    float mx = max(max(col.r, col.g), col.b), mn = min(min(col.r, col.g), col.b), dl = mx - mn;
    float hue = -1.0;
    if (dl > 1.0 / 255.0) {
      hue = mx == col.r ? mod((col.g - col.b) / dl + 6.0, 6.0) : mx == col.g ? (col.b - col.r) / dl + 2.0 : (col.r - col.g) / dl + 4.0;
      hue *= 60.0;
    }
    float sat = mx > 0.0 ? dl / mx : 0.0;
    float lum = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
    for (int k = 0; k < 16; k++) {
      if (k >= uRuleCount) break;
      vec4 A = uRuleA[k], B = uRuleB[k], C = uRuleC[k], D = uRuleD[k], E = uRuleE[k];
      // Hue: no condition, or (not grey and) inside, wrapping past red if low > high.
      bool hueOk = (B.z < -1e8 && B.w > 1e8) ||
        (hue >= 0.0 && (B.z <= B.w ? hue > B.z && hue < B.w : hue > B.z || hue < B.w));
      if (ratio > A.x && ratio < A.y && col.a > A.z && col.a < A.w &&
          er.y > B.x && er.y < B.y && hueOk &&
          sat > C.x && sat < C.y && mx > C.z && mx < C.w &&
          lum > D.x && lum < D.y && draw > D.z && draw < D.w &&
          screenAngle > E.x && screenAngle < E.y &&
          screenSize > E.z && screenSize < E.w) { style = uRuleShape[k]; slot = uRuleSlot[k]; break; }
    }
  }
  // The 'none' brush: not painted at all.
  if (style == 14) { cull(); return; }
  // The cast shadow (after the brush is picked, by the splat's own colour,
  // so a splat keeps its brush as the shadow passes over it).
  col.rgb = castShadow(p, t1, col.rgb);
  // Volumetric opacity and tint (after the brush is picked, by the splat's own).
  float volume = 1.0;
  if (uVolScale > 0.0) {
    vec4 vt = volTint(-cam.z);
    col.rgb = mix(col.rgb, vt.rgb, vt.a);
    volume = volOpacity(-cam.z);
    gBlur = volBlur(-cam.z) * uVolBlurPx;
  }

  vec4 paint = uPaint[slot];
  vec4 jit = uJitter[slot];
  vec4 sampling = uFromGaussian[slot];
  float opacityMix = gaussianMix(sampling.y, sampling.w, i, 51u);
  // Dissolve strokes approaching the near plane instead of cutting them.
  float near = uProj[3][2] / (uProj[2][2] - 1.0);
  float fade = volume * detail * smoothstep(near, near * 20.0, -cam.z);
  fade *= backFade(t1.w, p);
  fade *= 1.0 - smoothstep(2.5 * clip.w, 3.5 * clip.w, offset);
  float alpha = mix(min(pow(col.a, paint.y) * paint.x, 1.0), col.a, opacityMix) * fade;
  if (alpha < 1.0 / 255.0) { cull(); return; }

  // (Reaching about two of its longest spreads: the trace is near its square.)
  float see = seeThrough(cam.xyz, 2.0 * sqrt(max(Vrk[0][0] + Vrk[1][1] + Vrk[2][2], 0.0)));
  alpha *= see;
  if (alpha < 1.0 / 255.0) { cull(); return; }

  // Colour from the Gaussian render. Overlapping transparent splats average
  // into one even colour in the Gaussian render, but painted one by one as
  // strokes, each shows its own colour, as blotches. So each stroke takes
  // (its brush's sampleColor of) the colour the Gaussian render has where the
  // splat shows: its centre and 1 sigma out along both axes, weighted by how
  // much of the splat shows there.
  vec2 prevLine = vec2(-1.0);
  float lineSeen = 1.0;
  if (uOcclude == 1) {
    vec2 k = 2.0 / uViewport;
    vec2 c = clip.xy / clip.w;
    vec2 e1 = major * sqrt(l1) * k;
    vec2 e2 = vec2(-major.y, major.x) * sqrt(l2) * k;
    // Colour sampling (this brush's sampleColor; 0 with it turned off).
    float colorMix = gaussianMix(sampling.x, sampling.z, i, 50u);
    if (colorMix > 0.0) {
      if (uClip.w >= 2.0) surfaceId = texelFetch(uSurfacePoints, ivec2(int(i & 1023u), int(i >> 10)), 0).w;
      vec4 g0, g1, g2, g3, g4;
      float v0 = visible(c, z, g0);
      float v1 = 0.6 * visible(c + e1, z, g1);
      float v2 = 0.6 * visible(c - e1, z, g2);
      float v3 = 0.6 * visible(c + e2, z, g3);
      float v4 = 0.6 * visible(c - e2, z, g4);
      // Each sample counts by how much of the splat shows there, plus a floor,
      // so the colour never hinges on one sample flipping between seen and
      // hidden as the camera moves (strokes would flicker). Normalised by the
      // render's opacity there, so paper doesn't bleed in; where the render is
      // nearly empty, the splat keeps its own colour.
      vec4 g = (v0 + 0.25) * g0 + (v1 + 0.15) * g1 + (v2 + 0.15) * g2 + (v3 + 0.15) * g3 + (v4 + 0.15) * g4;
      col.rgb = mix(col.rgb, g.rgb / max(g.a, 1e-3), colorMix * smoothstep(0.0, 0.05, g.a));
    }
    // Ambient occlusion at the splat's centre: creases and corners darker.
    if (uAOStrength > 0.0) col.rgb *= mix(1.0, texture(uAO, c * 0.5 + 0.5).r, uAOStrength);
    // Occlusion: a stroke is as opaque as the Gaussian render shows its
    // splat: its own opacity times what the surfaces in front of it let
    // through, over its footprint. Otherwise a splat the render barely shows
    // (a sky shell behind thin rock, say) would paint at full strength
    // wherever the strokes in front leave a gap, or fade past the size limits.
    float seen = 1.0;
    if (uHide == 1) seen = (2.0 * shown(c, z) + shown(c + e1, z) + shown(c - e1, z) + shown(c + e2, z) + shown(c - e2, z)) / 6.0;
    // Both eased from last frame's. Five samples can't say exactly how much
    // of a big stroke the surfaces in front leave showing: a splat at or just
    // behind the surface is a hair from in front of it or behind, and as the
    // camera moves, other splats drift through the sample pixels and tip it.
    // Unsmoothed, whole strokes' opacity and colour jump from frame to frame.
    uvec2 pp = texelFetch(uPrevSeen, ivec2(gl_FragCoord.xy), 0).xy;
    vec2 prev = unpackHalf2x16(pp.x);
    bool valid = prev.x >= 0.0 && uSeenK < 1.0;
    if (style < 3) {
      // Lines also need their edge trim. Store it as a negative value in
      // place of red, so a brush change can't misread the other format.
      // Ten bits per colour fit the other word without a larger texture.
      if (valid && prev.y < 0.0) {
        prevLine = vec2(prev.x, -1.0 - prev.y);
        vec3 rgb = vec3(uvec3(pp.y, pp.y >> 10, pp.y >> 20) & 1023u) / 1023.0;
        col.rgb = mix(rgb, col.rgb, uSeenK);
      }
      uvec3 rgb = uvec3(clamp(col.rgb, 0.0, 1.0) * 1023.0 + 0.5);
      o2.y = rgb.r | (rgb.g << 10) | (rgb.b << 20);
      lineSeen = seen;
    } else {
      if (valid && prev.y >= 0.0) {
        seen = mix(prev.x, seen, uSeenK);
        col.rgb = mix(vec3(prev.y, unpackHalf2x16(pp.y)), col.rgb, uSeenK);
      }
      o2 = uvec4(packHalf2x16(vec2(seen, col.r)), packHalf2x16(col.gb), 0u, 0u);
      alpha *= seen;
      if (alpha < 1.0 / 255.0) { cull(); return; }
    }
  }

  // The brush tip's tint.
  float tintAmount = mix(uTint[slot].a, rnd(i, 42u), paint.w);
  col.rgb = mix(col.rgb, colorBlend(uTint[slot].rgb, col.rgb), tintAmount);

  // Per-stroke colour variation (hue, saturation, value), plus a second,
  // slightly different tint that the fragment shader streaks through the
  // bristles like paint that wasn't fully mixed.
  // With Smooth colour on, the shift is keyed on the splat's own colour
  // instead, so every stroke of a smoothed patch gets the same one.
  float j = jit.z;
  bool byColour = uJitterByColour > 0.5;
  vec3 r6 = byColour ? vec3(colourRnd(own, 6u), colourRnd(own, 7u), colourRnd(own, 8u)) : vec3(rnd(i, 6u), rnd(i, 7u), rnd(i, 8u));
  vec3 r9 = byColour ? vec3(colourRnd(own, 9u), colourRnd(own, 11u), colourRnd(own, 12u)) : vec3(rnd(i, 9u), rnd(i, 11u), rnd(i, 12u));
  vec3 hsv = (r6 - 0.5) * vec3(0.9, 0.8, 0.5) * j;
  vec3 hsv2 = hsv + (r9 - 0.5) * vec3(0.6, 0.5, 0.3) * j;
  vec4 color = vec4(vary(col.rgb, hsv), alpha);
  vec3 tint = vary(col.rgb, hsv2);
  vec2 minor = vec2(-major.y, major.x);

  vec4 pos = uGaussianPosition[slot];
  vec4 variation = uGaussianJitter[slot];
  gShape = uGaussianShape[slot];
  gPosition = pos.x;
  if (pos.y > 0.0 || any(greaterThan(variation, vec4(0.0)))) {
    // A single Shape jitter keeps the parts together until customised.
    uint separate = uint(pos.z);
    // Shared Shape jitter stays in 0..1. For customised dimensions,
    // normalise to that interval before jittering, then restore 0..2.
    float extent = 1.0 + pos.z;
    gShape.x = extent * gaussianMix(gShape.x / extent, variation.x / extent, i, 52u);
    gShape.y = extent * gaussianMix(gShape.y / extent, variation.y / extent, i, 52u + separate);
    gShape.z = gaussianMix(gShape.z, variation.z, i, 52u + 2u * separate);
    gShape.w = gaussianMix(gShape.w, variation.w, i, 52u + 3u * separate);
    gPosition = gaussianMix(gPosition, pos.y, i, 52u + 4u * separate);
  }
  gAlpha = alpha * lineSeen;
  gMajor = major;
  if (style == 3 || any(greaterThan(gShape.xyz, vec3(0.0)))) {
    // Beyond 100% scale the Gaussian axis itself. Extrapolating the
    // blend with the original brush could shrink a broad tip or flip it.
    gRadii = min(3.0 * sqrt(vec2(l1, l2)), vec2(1024.0)) * max(gShape.xy, vec2(1.0));
    gShape.xy = min(gShape.xy, vec2(1.0));
  }
  if (style == 3 || all(greaterThanEqual(gShape, vec4(1.0)))) {
    // Same three-sigma quad as the reference render. Painted tips retain
    // their own colour and ink, with no brush stretch or random direction.
    if (style == 3) { color = vec4(col.rgb, col.a * see * fade); tint = col.rgb; }
    emit(clip, gRadii.x * major, gRadii.y * minor, color, tint, style, 2.0 * gRadii, 0.0);
    return;
  }

  // A repeatable texture direction for each splat.
  vec2 anchor = vec2(rnd(i, 0u), rnd(i, 1u)) * 2.0 - 1.0;
  vec2 rd = dot(anchor, anchor) > 1e-30 ? normalize(anchor) : vec2(1.0, 0.0);
  float aniso = smoothstep(1.15, 1.8, sqrt(l1 / l2));

  if (style == 4) {
    // Watercolour splotch: the splat's own ellipse, spread a little wider.
    float spread = uTip[slot].x * 1.15 * exp2(jit.x * (rnd(i, 4u) * 2.0 - 1.0) * 0.5);
    vec2 uv = vec2(dot(rd, major), dot(rd, minor));
    float wa = uTip[slot].z + (rnd(i, 3u) * 2.0 - 1.0) * jit.y;
    major = vec2(cos(wa) * major.x - sin(wa) * major.y, sin(wa) * major.x + cos(wa) * major.y);
    minor = vec2(-major.y, major.x);
    float r1 = 2.0 * sqrt(l1) * spread * (uTip[slot].y / 1.1);
    float r2 = 2.0 * sqrt(l2) * spread;
    float over = 2.0 * r1 / uMaxWidth;
    if (over > 1.0) { alpha /= over * over; r1 /= over; r2 /= over; }
    float natural = r1 * r2;
    r1 = max(r1, uMinWidth);
    r2 = max(r2, uMinWidth);
    alpha *= thinFade(i, natural / (r1 * r2));
    color.a = alpha;
    mat2 axes = stampAxes(r1 * major, r2 * minor, uv);
    emit(clip, axes[0], axes[1], color, tint, 4, vec2(2.0 * r1, 2.0 * r2), 0.0);
    return;
  }

  // Where the picture has an edge (a trunk against the ground, say), round splats
  // follow it instead, like a painter's strokes along a form: the direction
  // across the Gaussian render's brightness gradient at the splat's scale.
  // A random direction would cross the edge and stick out past it.
  // (Not for scanned brushes, which are sized and turned by the splat alone.)
  if (uOcclude == 1 && style < 6 && aniso < 1.0) {
    vec2 c = clip.xy / clip.w;
    vec2 k = 2.0 / uViewport;
    float gap = max(sqrt(l1), uViewport.x / uDepthSize.x);
    vec2 sx = vec2(gap, 0.0) * k;
    vec2 sy = vec2(0.0, gap) * k;
    vec2 grad = vec2(luma(gaussColor(c + sx)) - luma(gaussColor(c - sx)),
                     luma(gaussColor(c + sy)) - luma(gaussColor(c - sy)));
    float edge = smoothstep(0.04, 0.15, length(grad));
    if (edge > 0.0) {
      vec2 along = normalize(vec2(-grad.y, grad.x));
      rd = followAxis(rd, along, 0.75 * edge * (1.0 - aniso));
    }
  }
  // Dabs and splatters use the actual ellipse. A locked brush has its
  // own direction, as do the long strokes.
  bool stamp = (style == 9 || style == 10) && uTip[slot].w == 0.0;
  vec2 dir = stamp ? major : followAxis(rd, major, aniso * 0.90);

  // The crosshatch brush lays round splats' strokes at 45° on screen.
  vec2 hatchDir = vec2(0.70710678);
  if (dot(hatchDir, dir) < 0.0) hatchDir = -hatchDir;

  // The brush tip's angle: turned from the splat's direction, or set on
  // screen (counter-clockwise from the right), or partway from one to the
  // other by the lock (strokes run both ways, so by the shorter turn).
  vec4 tip = uTip[slot];
  float lock = tip.w;
  bool onScreen = lock > 0.999;
  vec2 fixedDir = vec2(cos(tip.z), sin(tip.z));
  dir = vec2(cos(tip.z) * dir.x - sin(tip.z) * dir.y, sin(tip.z) * dir.x + cos(tip.z) * dir.y);
  if (onScreen) dir = fixedDir;
  else if (lock > 0.0) {
    float turn = atan(dir.x * fixedDir.y - dir.y * fixedDir.x, dot(dir, fixedDir));
    // A sampled tip has a definite top and bottom. Lock over the full
    // circle so the same asymmetric mark never lands upside down.
    if (style != 15) turn -= 3.14159265 * round(turn / 3.14159265);
    turn *= lock;
    dir = vec2(cos(turn) * dir.x - sin(turn) * dir.y, sin(turn) * dir.x + cos(turn) * dir.y);
  }

  float ang = (rnd(i, 3u) * 2.0 - 1.0) * jit.y;
  dir = vec2(cos(ang) * dir.x - sin(ang) * dir.y, sin(ang) * dir.x + cos(ang) * dir.y);
  vec2 perp = vec2(-dir.y, dir.x);

  // Splat extent along and across the stroke direction (2 sigma).
  mat2 S = mat2(a, b, b, d);
  float sAlong = 2.0 * sqrt(max(dot(dir, S * dir), 0.0));
  float sAcross = 2.0 * sqrt(max(dot(perp, S * perp), 0.0)) * tip.x;
  sAlong *= tip.y;

  float sizeJitter = exp2(jit.x * (rnd(i, 4u) * 2.0 - 1.0));

  if (style >= 5) {
    // Scanned brushes and pencils: the scan stretched straight over the
    // splat's 2 sigma ellipse. Strokes past the size limits shrink (keeping
    // their shape) and fade; ones below the minimum width grow to it and fade
    // by as much.
    vec2 sd = dir;
    float hw = sAcross * sizeJitter;
    float hl = sAlong;
    if (style == 5) {
      // Start with a round point at Shape 0. Undo the scan length bias.
      // emit() blends each axis independently toward the projected splat.
      float radius = min(2.0 * sqrt(l2), 0.5 * uPencilWidth) * sizeJitter;
      hl = radius * (tip.y / 1.1);
      hw = radius * tip.x;
    } else if (style == 11 && aniso < 0.5) {
      // Crosshatch on a round splat: laid at 45°, the same way
      // across the picture, over the whole ellipse. (Long ones keep their
      // own direction, or they'd become big squares.)
      sd = onScreen ? dir : vec2(cos(tip.z) * hatchDir.x - sin(tip.z) * hatchDir.y, sin(tip.z) * hatchDir.x + cos(tip.z) * hatchDir.y);
      vec2 sp = vec2(-sd.y, sd.x);
      hl = 2.0 * sqrt(max(dot(sd, S * sd), 0.0)) * tip.y;
      hw = 2.0 * sqrt(max(dot(sp, S * sp), 0.0)) * sizeJitter * tip.x;
    }
    float over = max(2.0 * hw / uMaxWidth, 2.0 * hl / uMaxLength);
    if (over > 1.0) { alpha /= over * over; hw /= over; hl /= over; }
    float natural = max(hw * hl, 0.01);
    hw = max(hw, 0.5 * uMinWidth);
    hl = max(hl, 0.5 * uMinWidth);
    alpha *= thinFade(i, natural / (hw * hl));
    float bend = style <= 8 || style == 12 || style == 15 ? clamp(jit.w * (rnd(i, 5u) * 2.0 - 1.0) * 0.25 * hl / hw, -1.0, 1.0) : 0.0;
    color.a = alpha;
    vec2 uv = stamp ? vec2(dot(rd, major), dot(rd, minor)) : vec2(1.0, 0.0);
    mat2 axes = stampAxes(hl * sd, hw * vec2(-sd.y, sd.x), uv);
    emit(clip, axes[0], axes[1], color, tint, style, vec2(2.0 * hl, 2.0 * hw), bend);
    return;
  }

  float w = 2.0 * sAcross * sizeJitter;
  if (uSizeCount > 0) {
    float lw = log(w);
    float best = uSizes[0];
    float bd = 1e9;
    for (int k = 0; k < 8; k++) {
      if (k >= uSizeCount) break;
      float dd = abs(log(uSizes[k]) - lw);
      if (dd < bd) { bd = dd; best = uSizes[k]; }
    }
    w = best;
  }
  w = clamp(w, uMinWidth, uMaxWidth);

  // Splats far larger on screen than the biggest allowed stroke (typically
  // faint floaters right in front of the camera) fade out instead of
  // becoming huge solid strokes.
  float over = max(2.0 * sAcross / uMaxWidth, 2.0 * sAlong / uMaxLength);
  if (over > 1.0) alpha /= over * over;

  float halfW = 0.5 * w;
  float halfL = max(sAlong, halfW * uMinAspect);
  halfL = max(min(halfL, 0.5 * uMaxLength), halfW);

  // A stroke much longer than its splat (round splats, minAspect) stops short
  // of a colour change: if the Gaussian render differs at either end from the
  // middle, the stroke shrinks back toward the splat's own length.
  float natural = max(2.0 * sAcross, 0.3) * max(2.0 * sAlong, 0.3);
  float ownLength = min(halfL, max(sAlong, halfW));
  float trim = 0.0;
  if (uOcclude == 1 && halfL > ownLength) {
    vec2 c = clip.xy / clip.w;
    vec2 tip = dir * halfL * (2.0 / uViewport);
    vec3 mid = gaussColor(c);
    float change = max(distance(gaussColor(c + tip), mid), distance(gaussColor(c - tip), mid));
    trim = smoothstep(0.1, 0.25, change);
  }

  // A tip crossing a colour boundary changes whether a line is kept
  // as well as its length. Ease both before culling, even for hidden lines.
  float keep = thinFade(i, natural / (w * 2.0 * mix(halfL, ownLength, trim)));
  vec2 line = vec2(lineSeen * keep, trim);
  if (prevLine.x >= 0.0) line = mix(prevLine, line, uSeenK);
  if (uOcclude == 1) o2.x = packHalf2x16(vec2(line.x, -1.0 - line.y));
  halfL = mix(halfL, ownLength, line.y);
  alpha *= line.x;

  // Bend is relative to the stroke length, expressed in half-widths.
  float bend = clamp(jit.w * (rnd(i, 5u) * 2.0 - 1.0) * 0.25 * halfL / halfW, -2.5, 2.5);
  color.a = alpha;
  emit(clip, halfL * dir, halfW * perp, color, tint, style, vec2(2.0 * halfL, w), bend);
}
`;

/**
 * Pass 2 draws each splat's quads together in sorted order, 128 quads per instance
 * (tiny 4-vertex instances run poorly on many GPUs). Each corner reads its
 * splat's index from the sorted order, then the stroke packed by pass 1.
 */
export const projectVert = /* glsl */ `#version 300 es
in vec2 aCorner;
void main() { gl_Position = vec4(aCorner, 0.0, 1.0); }
`;

export const strokeVert = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uStroke0;
${surfaceVertex}
flat out vec3 vSurface; // part, view depth, WebGPU resolution blend
uniform usampler2D uStroke1;
uniform usampler2D uOrder;
#ifdef S_DABS
uniform int uCopies;
uniform vec4 uControl[9], uDabControl[9], uPose[9], uDepthRange[9];
uniform bool uUseDabs;
uniform vec4 uDab[9], uShapeDynamics[9], uFlip[9], uHead[9], uTransfer[9], uColorDynamics[9], uFinish[9];
#ifdef T_ANY
flat out vec4 vDabOffset;
flat out vec2 vStrokePattern;
#endif
#endif
uniform int uDrawCount;
// This draw's share of the strokes, [uFirst, uLast) in drawing order; with
// uReverse that order is front to back (the sorted order backwards).
uniform int uFirst;
uniform int uLast;
uniform bool uReverse;
uniform vec4 uPaintA[9];  // per brush slot: bristles, bristle density, roughness, dryness
uniform ivec2 uBrushSet[5];  // first layer and count: oil, sweep, dry (long); dab, splatter (round)
uniform ivec2 uPencilSet[2];  // first layer and count: graphite tips, bundles
uniform vec4 uFromGaussian[9]; // colour, opacity, colour jitter, opacity jitter
uniform vec4 uTextureA[9];  // per brush slot: texture kind, mode, scale, angle (see strokeFrag)
uniform vec4 uTextureB[9];  // per brush slot: texture depth, angle from the screen
uniform vec2 uViewport;

out vec2 vUV;
flat out float vFalloff;
#ifdef V_SLIM
// The stroke's index: the fragment shader reads its colour, size, style and
// the rest from pass 1's output itself (see unpackStroke in strokeFrag), as
// every value handed on per vertex costs every pixel of the stroke.
flat out uint vIdx;
#else
out vec4 vColor;
out vec3 vTint;
out vec2 vSize;
out float vSeed;
out float vBend;
flat out int vStyle;
flat out int vSlot;
flat out float vWhole;
flat out float vBlur;  // volumetric blur, px (see strokeFrag)
flat out float vGain;  // how much stronger, for the blurred strokes thinned out (see blurKeep)
#endif
#if !defined(V_SLIM) || defined(S_SCANNED) || defined(S_PENCIL)
// The scan layers this stroke draws (see scanned and pencil): picked once a
// stroke here rather than at every pixel, as the pick (a modulo) is slow there.
flat out vec2 vLayer;
#endif
#if !defined(V_SLIM) || defined(T_ANY)
// The texture stage's values that hold over the whole stroke (see textured):
// cos and sin of its angle, pitch in pixels, size fade; with T_DERIV, cos and
// sin over the pitch, how much of it is plain coverage (big) and its softness.
flat out vec4 vTexture;
#endif
#if defined(T_DERIV) && defined(T_ANY)
// The texture coordinates' change per pixel across and up the screen (in
// pitches): the quad is flat on screen, so they're the same all over it.
flat out vec4 vTexGrad;
#endif
// Volumetric blur thins strokes out: blurred by b px, a stroke covers far
// more pixels, so only this share of them is drawn (by the splat, so always
// the same ones), each that much stronger (up to fully opaque). Enough still
// overlap (about four anywhere) to blend into one soft blur, and the pixels
// drawn stay near what the sharp strokes cover.
float blurKeep(vec2 size, float b) {
  return b > 0.0 ? min(1.0, 4.0 * size.x * size.y / ((size.x + 2.0 * b) * (size.y + 2.0 * b))) : 1.0;
}

uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du;
  x ^= x >> 15; x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}

${gaussianMixGlsl}
vec4 unpack8(uint u) {
  return vec4(float(u & 0xffu), float((u >> 8) & 0xffu), float((u >> 16) & 0xffu), float(u >> 24)) / 255.0;
}

#ifdef S_DABS
float response(float control, float pressure, vec3 pose, int index) {
  if (control < 0.0) return max(0.0, 1.0 + float(index) / control);
  if (control == 1.0) return pressure;
  if (control == 2.0) return pose.x;
  if (control == 3.0) return pose.y;
  if (control == 4.0) return pose.z;
  return 1.0;
}
float random01(uint h, uint k) {
  return float(hash(h ^ (k * 0x9e3779b9u)) & 65535u) / 65536.0;
}
${varyGlsl}
#endif
void main() {
  int quad = gl_InstanceID * 128 + (gl_VertexID >> 2);
#ifdef S_DABS
  int copyIndex = quad % uCopies;
  quad /= uCopies;
#endif
  int k = uFirst + quad;
  if (k >= uLast) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  int slot = uReverse ? uDrawCount - 1 - k : k;
  vec2 aCorner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  uvec2 entry = texelFetch(uOrder, ivec2(slot & 4095, slot >> 12), 0).rg;
  if (entry.g == 0xffffffffu) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }  // left out by the GPU sort
  uint aIndex = entry.r;
  ivec2 tc = ivec2(int(aIndex & 1023u), int(aIndex >> 10));
  uvec4 a = texelFetch(uStroke0, tc, 0);
  vSurface = vec3(surfacePoint(tc), 0.0);
  uvec4 b = texelFetch(uStroke1, tc, 0);
  vec2 size = unpackHalf2x16(b.z);
  if (!(size.y > 0.0)) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  int style = int((b.y >> 24) & 15u);
  int brushSlot = int(b.y >> 28);
  vec4 sampling = uFromGaussian[brushSlot];
  vFalloff = gaussianMix(sampling.y, sampling.w, aIndex, 51u);
  float uRoughness = uPaintA[brushSlot].z;
  vec2 bendBlur = unpackHalf2x16(b.w);
  float bend = bendBlur.x;
  float blur = style == 3 ? 0.0 : bendBlur.y;
  vec2 centre = uintBitsToFloat(a.xy);
  vec2 axisX = unpackHalf2x16(a.z), axisY = unpackHalf2x16(a.w);
  float seed = float(hash(aIndex ^ hash(10u * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu) / 16777216.0;
  uint h = uint(seed * 16777216.0);
#ifdef S_DABS
  vec4 dab = uDab[brushSlot], head = uHead[brushSlot];
  vec4 colour = unpack8(b.x);
  vec3 tint = unpack8(b.y).rgb;
  vec2 offset = vec2(0.0);
  vec2 originalSize = size;
  float strokeSeed = seed;
  uint strokeHash = h;
  float depthFactor = 1.0;
  vec2 signs = vec2(1.0);
  if (uUseDabs && style != 3) {
    // Lay dabs along the projected major axis. At zero spacing one tip
    // covers the entire ellipse, exactly as in pre-library presets.
    vec4 controls = uControl[brushSlot], pose = uPose[brushSlot], inputs = uDabControl[brushSlot];
    float pressure = pose.x >= 0.0 ? pose.x : colour.a;
    vec3 sensors = vec3(pose.yz, inputs.w);
    int count = int(dab.y);
    float diameter = min(size.x, size.y * head.z);
    float run = max(size.x - diameter, 0.0);
    int steps = dab.x > 0.0 ? min(int(head.w) / count, 1 + int(floor(run / max(diameter * dab.x, 0.01)))) : 1;
    if (copyIndex >= count * steps) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    int stepIndex = copyIndex / count;
    if (count > 1) {
      float amount = response(inputs.z, pressure, sensors, stepIndex);
      amount *= 1.0 - dab.w * random01(h, uint(stepIndex) + 1u);
      if (copyIndex % count >= max(1, int(round(dab.y * amount)))) {
        gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return;
      }
    }
    if (copyIndex != 0) {
      h = hash(h ^ (uint(copyIndex) * 0x9e3779b9u)) & 0xffffffu;
      seed = float(h) / 16777216.0;
    }
    if (dab.x > 0.0) {
      float gap = steps > 1 ? max(diameter * dab.x, run / float(steps)) : 0.0;
      offset.x = (float(stepIndex) - 0.5 * float(steps - 1)) * gap;
      // Extend dense runs if the real-time dab budget was reached.
      size.x = max(diameter, size.x - gap * float(steps - 1));
      if (steps == 1 && run > 0.0 && diameter * dab.x > run) size.x = diameter;
      offset.y += 0.5 * size.y * bend * (pow(abs(2.0 * offset.x / originalSize.x), 2.0) - 0.3333);
      bend = 0.0;
    }
    if (dab.z != 0.0) {
      vec2 delta = vec2(random01(h, 2u), random01(h, 3u)) * 2.0 - 1.0;
      if (dab.z > 0.0) delta.x = 0.0;
      offset += delta * abs(dab.z) * size.y * response(inputs.y, pressure, sensors, stepIndex);
    }
    centre += 2.0 * (axisX * offset.x / originalSize.x + axisY * offset.y / originalSize.y);
    // Rotate the individual tip in pixels, keeping the path of the stroke.
    if (inputs.x != 0.0) {
      float turn = 6.2831853 * (1.0 - response(inputs.x, pressure, sensors, stepIndex));
      float c = cos(turn), s = sin(turn);
      mat2 rotate = mat2(c, s, -s, c);
      axisX = rotate * (axisX * uViewport) / uViewport;
      axisY = rotate * (axisY * uViewport) / uViewport;
    }
    vec4 dynamics = uShapeDynamics[brushSlot];
    float diameterControl = response(controls.x, pressure, sensors, stepIndex);
    size *= max(0.01, mix(dynamics.w, 1.0, diameterControl));
    float roundness = dynamics.x * mix(dynamics.z, 1.0, response(controls.y, pressure, sensors, stepIndex));
    depthFactor = response(uDepthRange[brushSlot].w, pressure, sensors, stepIndex);
    if (dynamics.y > 0.0) roundness *= max(dynamics.z, 1.0 - dynamics.y * random01(h, 4u));
    size.y *= max(roundness, 0.01);
    vec4 flip = uFlip[brushSlot];
    signs = (1.0 - 2.0 * flip.xy) * (1.0 - 2.0 * flip.zw * step(vec2(0.5), vec2(random01(h, 5u), random01(h, 6u))));
    axisX *= signs.x * size.x / originalSize.x;
    axisY *= signs.y * size.y / originalSize.y;
    vec4 transfer = uTransfer[brushSlot];
    float flow = transfer.x * (1.0 - transfer.y * random01(h, 7u));
    flow *= mix(uFinish[brushSlot].w, 1.0, response(controls.w, pressure, sensors, stepIndex));
    float opacity = 1.0 - transfer.z * random01(h, 8u);
    opacity *= mix(transfer.w, 1.0, response(controls.z, pressure, sensors, stepIndex));
    if (uFinish[brushSlot].z > 0.5) flow = 1.0 - pow(1.0 - flow * colour.a, 2.0);
    colour.a *= flow * opacity;
    vec4 cd = uColorDynamics[brushSlot];
    if (any(notEqual(cd, vec4(0.0)))) {
      uint colourSeed = pose.w > 0.5 ? h : strokeHash;
      vec3 variation = cd.xyz * (vec3(random01(colourSeed, 9u), random01(colourSeed, 10u), random01(colourSeed, 11u)) * 2.0 - 1.0);
      variation.y += cd.w;
      colour.rgb = vary(colour.rgb, variation);
      tint = vary(tint, variation);
    }
  } else if (copyIndex > 0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
#ifdef T_ANY
  vDabOffset = vec4(offset, signs);
  vStrokePattern = vec2(strokeSeed, depthFactor);
#endif
#endif
  // Quad padding (room for bends, ragged edges and anti-aliasing, and the
  // blur all round), as in pass 1's units.
  vec2 pad;
  if (style == 3) pad = vec2(1.0);
  else if (style == 4) pad = vec2(1.0 + uRoughness * 0.39 + 2.0 / size.y);
  else if (style >= 5) pad = vec2(1.0, 1.0 + abs(bend) * 0.7);
  else pad = vec2(1.0 + 1.5 / size.x, 1.0 + abs(bend) * 0.7 + uRoughness * 0.45 + 1.5 / size.y);
  pad += 2.0 * blur / size;
  gl_Position = vec4(centre + aCorner.x * pad.x * axisX + aCorner.y * pad.y * axisY, 0.0, 1.0);
  vUV = style == 3 ? aCorner * 3.0 : aCorner * pad;
#ifdef V_SLIM
  vIdx = aIndex;
#else
  vBlur = blur;
  vGain = 1.0 / blurKeep(size, blur);
#ifdef S_DABS
  vColor = colour;
  vTint = tint;
#else
  vColor = unpack8(b.x);
  vTint = unpack8(b.y).rgb;
#endif
  vSize = size;
  vSeed = seed;
  vBend = bend;
  vStyle = style;
  vSlot = brushSlot;
  // Halftone, small: the whole stroke or nothing, by its opacity against a
  // number of its own, faded over a range of opacity so it never blinks.
  float hu = float(hash(h ^ 0x68e31da4u) & 0xffffu) / 65536.0;
  vWhole = smoothstep(hu - 0.12, hu + 0.12, vColor.a);
#endif
#if !defined(V_SLIM) || defined(S_SCANNED) || defined(S_PENCIL)
  ivec2 set = style >= 6 && style <= 10 ? uBrushSet[style - 6] : uPencilSet[style == 5 ? 0 : 1];
  vLayer = vec2(float(set.x + int(h % uint(set.y))), float(set.x + int((h * 747796405u + 2891336453u) % uint(set.y))));
#endif
#if !defined(V_SLIM) || defined(T_ANY)
  // The texture's angle, from the stroke or from the screen. From the screen
  // it's turned back by the angle the stroke's p.x grows in, on screen: the
  // gradient of the quad's x corner coordinate, from the inverse of its axes in pixels.
  vec4 ta = uTextureA[brushSlot];
  float angle = ta.w;
  vec2 ax = axisX * uViewport, ay = axisY * uViewport;
  float det = ax.x * ay.y - ay.x * ax.y;
  if (uTextureB[brushSlot].y > 0.5) angle -= atan(-ay.x * sign(det), ay.y * sign(det));
  float pitch = max(ta.z * size.y, 3.0);
  // Strokes too small for the texture (under ~2.5 cells across) take it as a whole.
  float sizeFade = ta.x == 6.0 || ta.z > 0.4 ? smoothstep(1.0, 3.0, size.y) : smoothstep(2.0 * pitch, 3.0 * pitch, size.y);
  float co = cos(angle), si = sin(angle);
#if defined(T_DERIV) && defined(T_ANY)
  // What textured() would take from dFdx and dFdy of its texture coordinates
  // at every pixel, once for the stroke: vUV over the quad is an affine map
  // of the screen, so its change per pixel is the inverse of the quad's axes
  // in pixels (per unit of vUV).
  float uvPx = style == 3 ? 1.0 / 3.0 : 1.0;  // vUV is 3× the corner coordinate for the Gaussians
  mat2 toUV = inverse(mat2(ax, ay) * uvPx);
  vec2 toP = size * (style == 3 ? 1.0 / 6.0 : 0.5);  // p = vUV * toP
  vec2 px = toUV[0] * toP, py = toUV[1] * toP;  // stroke pixels (p in textured) per screen pixel
  vec2 qx = vec2(co * px.x + si * px.y, -si * px.x + co * px.y) / pitch;
  vec2 qy = vec2(co * py.x + si * py.y, -si * py.x + co * py.y) / pitch;
  vTexGrad = vec4(qx, qy);
  int kind = int(ta.x + 0.5);
  float texels = max(length(qx), length(qy)) * (kind == 4 ? 512.0 / 16.0 : kind == 5 ? 256.0 / 40.0 : 2.0);
  float blurred = smoothstep(0.5, 3.0, blur);
  vTexture = vec4(co / pitch, si / pitch, max(sizeFade, blurred), max(0.5 * smoothstep(0.75, 2.5, texels), 0.5 * blurred));
#else
  vTexture = vec4(co, si, pitch, sizeFade);
#endif
#endif
}
`;

/** The stroke vertex shader with these defines (see strokeFragWith). */
export function strokeVertWith(defines: string[]) {
  return strokeVert.replace('#version 300 es\n', `#version 300 es\n${defines.map((d) => `#define ${d}\n`).join('')}`);
}

/**
 * The stroke fragment shader with only the brushes and textures in use
 * compiled in (see strokeFeatures in renderer.ts): one shader holding every
 * brush is slower for all of them, the paths it never takes included. And
 * V_SLIM (see vIdx in strokeVert) and T_DERIV (see vTexGrad).
 */
export function strokeFragWith(defines: string[]) {
  return strokeFrag.replace('#version 300 es\n', `#version 300 es\n${defines.map((d) => `#define ${d}\n`).join('')}`);
}

export const strokeFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${surfaceRead}
flat in vec3 vSurface;

// Each brush's paint, by slot (1-8: the rules; 0: the default brush).
uniform vec4 uPaintA[9];  // bristles, bristle density, roughness, dryness
uniform vec4 uPaintB[9];  // impasto, softness, watercolour wash, rim
uniform float uDetail[9];  // paint detail inside strokes: 1 on, 0 off
uniform vec4 uTextureA[9];  // texture: kind (0 none, 1 dots, 2 squares, 3 lines, 4 charcoal, 5 noise), mode (halftone, and, subtract, multiply), scale (of the stroke's width), angle
uniform vec4 uTextureB[9];  // texture: depth, angle from the screen (1) or the stroke (0); the cut-out brush's shape (1-4)
// This stroke's, set at the top of main().
float uBristles, uBristleDensity, uRoughness, uDryness, uImpasto, uSoftness, uWash, uRim;
int uTexture;
uniform sampler2D uNoise;
uniform mediump sampler2DArray uLongBrush;
uniform mediump sampler2DArray uRoundBrush;
uniform mediump sampler2DArray uPencilBrush;
uniform mediump sampler2D uCharcoal;  // scanned threshold maps for the textures
uniform mediump sampler2D uGrain;
uniform mediump sampler2DArray uMasks;
uniform vec4 uHead[9]; // sampled mask layer (-1 for computed), hardness, aspect, max dabs
uniform vec4 uFinish[9];
uniform vec4 uPattern[9]; // invert, brightness, contrast, texture each tip
uniform vec4 uDepthRange[9];
#if defined(S_DABS) && defined(T_ANY)
flat in vec4 vDabOffset;
flat in vec2 vStrokePattern;
#endif

in vec2 vUV;
flat in float vFalloff;
#ifdef V_SLIM
// The stroke's own values, read from pass 1's output by its index (see
// unpackStroke) instead of handed on by the vertex shader.
precision highp usampler2D;
uniform usampler2D uStroke1;
flat in uint vIdx;
vec4 vColor;
vec3 vTint;
vec2 vSize;
float vSeed;
float vBend;
int vStyle;
int vSlot;
float vWhole;
float vBlur;
float vGain;
#else
in vec4 vColor;
in vec3 vTint;
in vec2 vSize;
in float vSeed;
in float vBend;
flat in int vStyle;
flat in int vSlot;
flat in float vWhole;  // halftone: whether a small stroke shows, by its opacity (see strokeVert)
// Volumetric blur, px: each brush draws its stroke as if blurred by about
// this much (edges widened and softened, scans read from a coarser mip,
// bristle detail and textures smoothed away).
flat in float vBlur;
flat in float vGain;
#endif
#if !defined(V_SLIM) || defined(S_SCANNED) || defined(S_PENCIL)
flat in vec2 vLayer;  // scan layers, picked per stroke (see strokeVert)
#else
const vec2 vLayer = vec2(0.0);
#endif
#if !defined(V_SLIM) || defined(T_ANY)
flat in vec4 vTexture;  // texture values for the whole stroke (see strokeVert)
#else
const vec4 vTexture = vec4(0.0);
#endif
#if defined(T_DERIV) && defined(T_ANY)
flat in vec4 vTexGrad;  // texture coordinates' change per pixel (see strokeVert)
#endif

out vec4 fragColor;

float h1(float n) { return fract(sin(n * 12.9898 + 78.233) * 43758.5453); }
uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du;
  x ^= x >> 15; x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}
#ifdef V_SLIM
float blurKeep(vec2 size, float b) {
  return b > 0.0 ? min(1.0, 4.0 * size.x * size.y / ((size.x + 2.0 * b) * (size.y + 2.0 * b))) : 1.0;
}
vec4 unpack8(uint u) {
  return vec4(float(u & 0xffu), float((u >> 8) & 0xffu), float((u >> 16) & 0xffu), float(u >> 24)) / 255.0;
}
// The stroke's values as strokeVert works them out (every fragment of the
// stroke reads the same texel, so it's a cache hit).
void unpackStroke() {
  uint i = vIdx;
  uvec4 b = texelFetch(uStroke1, ivec2(int(i & 1023u), int(i >> 10)), 0);
  vSize = unpackHalf2x16(b.z);
  vStyle = int((b.y >> 24) & 15u);
  vSlot = int(b.y >> 28);
  vec2 bendBlur = unpackHalf2x16(b.w);
  vBend = bendBlur.x;
  vBlur = vStyle == 3 ? 0.0 : bendBlur.y;
  vGain = 1.0 / blurKeep(vSize, vBlur);
  vColor = unpack8(b.x);
  vTint = unpack8(b.y).rgb;
  vSeed = float(hash(i ^ hash(10u * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu) / 16777216.0;
  uint h = uint(vSeed * 16777216.0);
  float hu = float(hash(h ^ 0x68e31da4u) & 0xffffu) / 65536.0;
  vWhole = smoothstep(hu - 0.12, hu + 0.12, vColor.a);
}
#endif
// Value noise with smoothstep interpolation from one lookup into a 256²
// table of random values (hardware-filtered at the smoothed coordinate).
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  return texture(uNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 256.0).r;
}
float vnoise(float x) { return n2(vec2(x, 17.0)); }
float coverage(float dPx, float soft) { return 1.0 - smoothstep(-soft - 0.5, 0.5, dPx); }
// The share of [x - b, x + b] inside [-w, w]: across a box w either side of
// its centre, blurred by b (a box filter that wide either side). Its total
// stays the box's, however wide the blur.
float blurredBox(float x, float w, float b) {
  return clamp((min(x + b, w) - max(x - b, -w)) / (2.0 * b), 0.0, 1.0);
}
// A stroke blurred far past its own size: its shape no longer shows, only
// a soft patch of its paint, the stroke's box blurred (at a typical brush's
// fill).
vec4 blob() {
  vec2 p = vUV * vSize * 0.5;
  float b = vBlur + 0.5;
  float a = vColor.a * 0.6 * blurredBox(p.x, vSize.x * 0.5, b) * blurredBox(p.y, vSize.y * 0.5, b);
  if (a < 1.0 / 255.0) discard;
  return vec4(vColor.rgb * a, a);
}
// For a blurred scan: 1 inside its square (uv within ±1), fading to 0 over
// the blur outside it.
float outsideFade(vec2 uv) {
  vec2 o = max(abs(uv) - 1.0, 0.0) * vSize * 0.5;
  return 1.0 - smoothstep(0.0, vBlur + 1.0, max(o.x, o.y));
}

// Transparent wash with a wobbly outline, pigment pooled at the edge,
// soft blooms inside and granulation from the paper.
vec4 watercolor() {
  vec2 p = vUV;
  float seed = vSeed * 157.0;
  float d = length(p);
  float px = 2.0 / max(vSize.y, 1.0);
  float blurUV = vBlur * px;
  if (d > 1.0 + 0.39 * uRoughness + px + blurUV) discard;  // outside even the most ragged edge
  vec2 dir = d > 1e-4 ? p / d : vec2(1.0, 0.0);
  float edgeR = 1.0 + uRoughness * 0.55 * (n2(dir * 1.6 + seed) - 0.5)
                    + uRoughness * 0.22 * (n2(dir * 4.5 + seed * 1.9) - 0.5);
  // A wide, eased fade (about a third of the radius) instead of a cut edge;
  // the pooled pigment sits just inside it and fades out with it.
  float feather = px + 0.3 + uSoftness * 0.3 + blurUV;
  float inside = 1.0 - smoothstep(edgeR - feather, edgeR + px + blurUV, d);
  if (inside <= 0.0) discard;
  if (uTexture == 0) {
    float a = vColor.a * inside;
    if (a < 1.0 / 255.0) discard;
    return vec4(vColor.rgb * a, a);
  }
  float rim = smoothstep(edgeR - feather - 0.15, edgeR - feather * 0.4, d) * inside * uRim;
  float bloom = n2(p * 1.8 + seed * 3.0);
  float gran = n2(gl_FragCoord.xy * 0.45 + seed);
  float wash = uWash * (0.7 + 0.45 * bloom) * (0.85 + 0.3 * gran);
  float a = vColor.a * inside * min(wash + rim * uWash * 0.8, 1.0);
  if (a < 1.0 / 255.0) discard;
  vec3 rgb = mix(vColor.rgb, vTint, smoothstep(0.3, 0.8, bloom)) * (1.0 - 0.25 * rim);
  return vec4(clamp(rgb, 0.0, 1.0) * a, a);
}

// A scanned brush stroke (opacity and all, from the scan), picked and
// mirrored per splat. It's drawn in the stroke's own coordinates, so it
// moves with the stroke and never swims against it.
vec4 scanned() {
  float u = vUV.x;
  float v = vUV.y - vBend * (u * u - 0.3333);
  uint h = uint(vSeed * 16777216.0);
  float layer = vLayer.x;
  vec2 uv = vec2((h & 0x100000u) != 0u ? -u : u, (h & 0x200000u) != 0u ? -v : v) * 0.5 + 0.5;
  // Blurred: a coarser mip, about vBlur px a texel; past the scan's edge
  // (its border texels have ink at coarse mips) faded out over the blur.
#ifdef SCAN_SHARP
  const float bias = 0.0;
#else
  float bias = log2(1.0 + vBlur);
#endif
  float ink = vStyle >= 9 ? texture(uRoundBrush, vec3(uv, layer), bias).r : texture(uLongBrush, vec3(uv, layer), bias).r;
#ifndef SCAN_SHARP
  if (vBlur > 0.0) ink *= outsideFade(vec2(u, v));
#endif
  float a = vColor.a * ink;
  if (a < 1.0 / 255.0) discard;
  return vec4(vColor.rgb * a, a);
}

// The pencil head deposits a round, grainy dab in the splat's colour.
// Scratch and crosshatch use scanned bundles of strokes.
float pencilInk(vec2 uv, float layer, uint h) {
  float fade = vBlur > 0.0 ? outsideFade(uv) : 1.0;
  uv = vec2((h & 0x100000u) != 0u ? -uv.x : uv.x, (h & 0x200000u) != 0u ? -uv.y : uv.y);
  return texture(uPencilBrush, vec3(uv * 0.5 + 0.5, layer), log2(1.0 + vBlur)).r * fade;
}
vec4 pencil() {
  float u = vUV.x;
  float v = vUV.y - vBend * (u * u - 0.3333);
  uint h = uint(vSeed * 16777216.0);
  float ink;
  if (vStyle == 11) {
    // The second set turned a right angle in pixels, so it crosses squarely.
    vec2 q = vUV * vSize * 0.5;
    vec2 across = vec2(q.y, -q.x) / (vSize * 0.5);
    float lum = dot(vColor.rgb, vec3(0.299, 0.587, 0.114));
    ink = max(pencilInk(vUV, vLayer.x, h), pencilInk(across, vLayer.y, h * 747796405u + 2891336453u) * (1.0 - smoothstep(0.35, 0.6, lum)));
  } else {
    ink = pencilInk(vec2(u, v), vLayer.x, h);
  }
  vec3 rgb = vColor.rgb;
  float a = vColor.a * ink;
  if (a < 1.0 / 255.0) discard;
  if (uTexture != 0) {
    // The side of a pencil leaves neighbouring tracks of uneven pressure.
    // Work in the bent tip's frame so the grain travels with the mark.
    vec2 p = vec2(u, v) * vSize * 0.5;
    float seed = vSeed * 157.0;
    float tooth = n2(p * 0.9 + seed) - 0.5;
    float across = p.y + 0.75 * (n2(p * 0.12 + seed) - 0.5);
    float track = n2(vec2(p.x * 0.06, across * 0.65) + seed) - 0.5;
    float sharp = (1.0 - smoothstep(0.3, 2.0, vBlur)) * smoothstep(1.0, 4.0, vSize.x);
    float pressure = sharp * (uRoughness * tooth + uDryness * track);
    a *= clamp(1.0 + pressure, 0.0, 1.0);
    rgb = mix(rgb, vTint, sharp * uDryness * (track + 0.5));
    rgb = clamp(rgb * (1.0 - 0.42 * pressure), 0.0, 1.0);
  }
  return vec4(rgb * a, a);
}

float clusterDistance(vec2 uv, uint h) {
    // A few ellipses: one big, the rest smaller, all inside the quad.
    float f = 1e9;
    for (int k = 0; k < 6; k++) {
      uint hk = hash(h + uint(k) * 0x9e3779b9u);
      float r = k == 0 ? 0.42 + 0.12 * float(hk & 255u) / 255.0 : 0.08 + 0.26 * float(hk & 255u) / 255.0;
      vec2 c = (vec2(float((hk >> 8) & 255u), float((hk >> 16) & 255u)) / 127.5 - 1.0) * (0.96 - r);
      f = min(f, length(uv - c) - r);
    }
    return f;
}

// Cut-outs: a flat circle, square, cluster or soft blob (its texture stage
// makes it solid: a halftone by default).
vec4 cutout() {
  uint h = uint(vSeed * 16777216.0);
  int cut = int(uTextureB[vSlot].z + 0.5);  // 1 circle, 2 square, 3 cluster, 4 blob
  vec2 uv = vUV;
  float a = vColor.a;
  float f;  // signed distance to the edge, in uv (negative inside)
  if (cut == 2) {
    f = max(abs(uv.x), abs(uv.y)) - 0.94;
  } else if (cut == 3) {
    f = clusterDistance(uv, h);
  } else {
    f = length(uv) - (cut == 4 ? 1.0 : 0.96);
  }
  if (cut == 4) {
    // The blob: soft and grainy, fading out toward its edge.
    float r = length(uv);
    float grain = n2(uv * 2.2 + vSeed * 97.0) + 0.5 * n2(uv * 6.0 + vSeed * 53.0) - 0.75;
    a *= clamp((1.0 - smoothstep(0.15, 1.0, r)) * (1.0 + 0.9 * grain), 0.0, 1.0);
  }
  // Blurred: the edge spread over twice the blur (f is in half-sizes).
  float edge = fwidth(f) + 4.0 * vBlur / min(vSize.x, vSize.y);
  float alpha = a * clamp(-f / max(edge, 1e-5) + 0.5, 0.0, 1.0);
  if (alpha < 1.0 / 255.0) discard;
  return vec4(vColor.rgb * alpha, alpha);
}

// For heads the white channel means paint. For patterns it means a high
// point on the paper. Stored PNG rows run down, stroke coordinates run up.
float stampMask(vec2 uv, float layer, float hardness) {
  if (layer < 0.0) {
    float r = length(uv);
    float aa = 0.5 * fwidth(r) + vBlur * 2.0 / min(vSize.x, vSize.y);
    return 1.0 - smoothstep(hardness - max(aa, 0.001), 1.0 + aa, r);
  }
  vec2 st = uv * vec2(0.5, -0.5) + 0.5;
  vec2 border = min(vec2(0.49), max(fwidth(st) * (1.0 + vBlur), vec2(0.5 / 512.0)));
  float mask = texture(uMasks, vec3(clamp(st, border, 1.0 - border), layer), log2(1.0 + vBlur)).r;
  return mask * outsideFade(uv);
}

// Work in coverage, never adding paint outside the primary mark.
float maskBlend(float a, float b, int mode) {
  if (mode == 4) return min(a, b);
  if (mode == 5) return min(a, a < 0.5 ? 2.0 * a * b : 1.0 - 2.0 * (1.0 - a) * (1.0 - b));
  if (mode == 6) return max(0.0, 1.0 - (1.0 - a) / max(b, 0.0001));
  if (mode == 7) return max(0.0, a + b - 1.0);
  if (mode == 8) return a * step(1.0, a + b);
  if (mode == 9) return a * smoothstep(0.0, 1.0, a + b - 0.5);
  if (mode == 10) return a * clamp(a + b - 0.5, 0.0, 1.0);
  return a * b;
}

#ifdef S_DUAL
uniform vec4 uDual[9];      // style, mask layer, blend, relative size
uniform vec4 uDualDab[9];   // spacing, count, scatter (negative for both axes), flip
uniform vec4 uDualTip[9];   // angle, roundness, hardness, cut-out id
uniform ivec2 uBrushSet[5];
uniform ivec2 uPencilSet[2];

float secondMask(vec2 p, vec4 d, vec4 tip, uint h) {
  int style = int(d.x);
  if (style == 15) return stampMask(p, d.y, tip.z);
  if (style >= 5 && style <= 12) {
    bool pencil = style == 5 || style >= 11;
    ivec2 layers = pencil ? uPencilSet[style == 5 ? 0 : 1] : uBrushSet[style - 6];
    vec3 uv = vec3(p * 0.5 + 0.5, float(layers.x + int(h % uint(layers.y))));
    float ink = pencil ? texture(uPencilBrush, uv).r :
      style >= 9 ? texture(uRoundBrush, uv).r : texture(uLongBrush, uv).r;
    return ink * outsideFade(p);
  }
  if (style == 13 && tip.w == 4.0) return 1.0 - smoothstep(0.15, 1.0, length(p));
  if (style == 13 && tip.w == 3.0) return 1.0 - smoothstep(-0.02, 0.02, clusterDistance(p, h));
  if (style == 4) return 1.0 - smoothstep(0.55, 1.0, length(p));
  if (style == 2) p.y /= max(0.06, 0.55 - p.x * 0.45);
  float r = style == 0 || (style == 13 && tip.w == 2.0) ? max(abs(p.x), abs(p.y)) : length(p);
  float aa = max(fwidth(r), 0.01);
  return 1.0 - smoothstep(0.96 - aa, 0.96 + aa, r);
}

vec4 dualBrush(vec4 col) {
  vec4 d = uDual[vSlot];
  if (d.w == 0.0) return col;
  vec4 dab = uDualDab[vSlot], tip = uDualTip[vSlot];
  float c = cos(tip.x), s = sin(tip.x);
  vec2 p = mat2(c, -s, s, c) * vUV / d.w;
  if (dab.w > 0.5) p.x = -p.x;
  p.y /= tip.y;
  float ink = 0.0;
  // Repeat at each spacing interval. Sample the nearest mark and its
  // neighbours for overlapping tips instead of looping over the whole line.
  float centre = dab.x > 0.0 ? round(p.x / (2.0 * dab.x)) : 0.0;
  int reach = dab.x > 0.0 && dab.x < 1.0 ? 1 : 0;
  for (int k = -reach; k <= reach; k++) {
    float cell = centre + float(k);
    for (int j = 0; j < int(dab.y); j++) {
      uint h = hash(uint(vSeed * 16777216.0) ^ uint(int(cell) * 37 + j));
      vec2 q = p - vec2(cell * 2.0 * dab.x, 0.0);
      vec2 scatter = vec2(float(h & 255u), float((h >> 8) & 255u)) / 127.5 - 1.0;
      if (dab.z >= 0.0) scatter.x = 0.0;
      float m = secondMask(q - scatter * abs(dab.z) * 2.0, d, tip, h);
      ink += (1.0 - ink) * m;
    }
  }
  float a = maskBlend(col.a, ink, int(d.z));
  return col * (a / max(col.a, 1e-6));
}
#endif

// Each brush's texture, like Photoshop's brush Texture: a threshold map laid
// in the stroke's own coordinates (so it moves with it), its pitch a share of
// the stroke's width (bigger strokes, bigger marks), combined with the
// brush's coverage by a mode:
// - halftone: the map is a threshold; a pixel is inked, solid, where the
//   coverage beats it, so marks grow with opacity (dots meet in a checker,
//   then become holes). Strokes too narrow for a few cells show whole or not
//   at all, at a rate of their opacity.
// - and: only on the texture's marks (their size is the depth);
// - subtract: everywhere but on them;
// - multiply: the texture darkens the coverage by the depth.
// Threshold maps are 0-1: the marks below t cover about t of the area
// (squares and lines exactly; the dots are the classic cosine screen; the
// charcoal and noise scans are equalised so it holds for them too).
// q is in pitches; qx/qy its screen derivatives (taken outside any branch).
float textureAt(vec2 q, vec2 qx, vec2 qy, int kind) {
  // Charcoal: a tile spans 16 pitches, so the size slider sets the grain of
  // the hatching. Noise: about six grains a pitch.
#ifdef T_CHARCOAL
  if (kind == 4) return textureGrad(uCharcoal, q / 16.0, qx / 16.0, qy / 16.0).r;
#endif
#ifdef T_NOISE
  if (kind == 5) return textureGrad(uGrain, q / 40.0, qx / 40.0, qy / 40.0).r;
#endif
#ifdef T_CUSTOM
  if (kind == 6) {
    vec2 scale = vec2(1.0, -uDepthRange[vSlot].z);
    return 1.0 - textureGrad(uMasks, vec3(q * scale, uTextureB[vSlot].w), qx * scale, qy * scale).r;
  }
#endif
  vec2 c = fract(q) - 0.5;
#ifdef T_SQUARES
  if (kind == 2) return (2.0 * max(abs(c.x), abs(c.y))) * (2.0 * max(abs(c.x), abs(c.y)));  // squares
#endif
#ifdef T_LINES
  if (kind == 3) return 2.0 * abs(c.y);  // lines
#endif
  return 0.5 - 0.25 * (cos(6.2831853 * q.x) + cos(6.2831853 * q.y));  // round dots
}
vec4 textured(vec4 col) {
#ifndef T_ANY
  return col;
#endif
  vec4 pa = uTextureA[vSlot], pb = uTextureB[vSlot];
  int kind = int(pa.x + 0.5);
  if (kind == 0 || col.a <= 0.0) return col;
  int mode = int(pa.y + 0.5);
  float depth = pb.x;
  vec4 pattern = uPattern[vSlot];
  if (pattern.w > 0.5) {
    vec2 range = uDepthRange[vSlot].xy;
    float factor = 1.0 - range.y * fract(vSeed * 23.13);
#if defined(S_DABS) && defined(T_ANY)
    factor *= vStrokePattern.y;
#endif
    depth = mix(min(depth, range.x), depth, factor);
  }
  // Pixels in the stroke's own frame, turned to the texture's angle (worked
  // out once a stroke, see strokeVert).
  vec2 p = vUV * vSize * (vStyle == 3 ? 1.0 / 6.0 : 0.5);
  float a = col.a;
  vec3 rgb = col.rgb / a;
  // Scanned maps start at a place of the stroke's own, so neighbours differ.
  float patternSeed = vSeed;
#if defined(S_DABS) && defined(T_ANY)
  if (pattern.w < 0.5) {
    p = p * vDabOffset.zw + vDabOffset.xy;
    patternSeed = vStrokePattern.x;
  }
#endif
  vec2 start = kind >= 4 ? vec2(fract(patternSeed * 7.31), fract(patternSeed * 3.17)) * 128.0 : vec2(0.0);
#ifdef T_DERIV
  // Worked out once for the stroke (see vTexGrad in strokeVert).
  float c = vTexture.x, s = vTexture.y;  // over the pitch
  vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y) + start;
  vec2 qx = vTexGrad.xy, qy = vTexGrad.zw;
  float big = vTexture.z, soft = vTexture.w;
#else
  float pitch = vTexture.z;
  float c = vTexture.x, s = vTexture.y;
  vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y) / pitch + start;
  vec2 qx = dFdx(q), qy = dFdy(q);
#endif
#ifdef SKIP_UNUSED_HALFTONE
  // Both factors are flat across a stroke. At either endpoint the
  // threshold contributes zero, so omit the charcoal lookup but keep
  // the same coverage, derivatives and rounding in the blend below.
  float t = 0.5;
  if (!(mode == 0 && (big == 0.0 || soft == 0.5))) t = textureAt(q, qx, qy, kind);
#else
  float t = textureAt(q, qx, qy, kind);
#endif
  if (pattern.x > 0.5) t = 1.0 - t;
  if (pattern.y != 0.0 || pattern.z != 0.0) t = clamp((t - 0.5) * exp2(3.0 * pattern.z) + 0.5 - pattern.y, 0.0, 1.0);
  // Everything here changes gradually with the stroke's size and opacity,
  // which shift as the camera moves: a hard switch would make strokes or
  // whole patches of them pop in and out.
  //
  // The texture's finest detail per pixel (charcoal 512 and noise 256 texels
  // a tile, the procedural ones two a cell). Past about one, mipmapping
  // averages it toward flat grey, and a hard cut against that flips large
  // areas at once, so the cut softens into plain coverage instead.
#ifndef T_DERIV
  float texels = max(length(qx), length(qy)) * (kind == 4 ? 512.0 / 16.0 : kind == 5 ? 256.0 / 40.0 : 2.0);
  // Blurred strokes take plain coverage too.
  float blurred = smoothstep(0.5, 3.0, vBlur);
  float soft = max(0.5 * smoothstep(0.75, 2.5, texels), 0.5 * blurred);
  // Strokes too small for the texture (under ~2.5 cells across) take it as a
  // whole, blended in over 2-3 cells.
  float big = max(vTexture.w, blurred);
#endif
  float alpha = a;
#ifdef M_HALFTONE
  if (mode == 0) {
    // Small: the whole stroke or nothing (see vWhole).
    float whole = vWhole * clamp((a - 0.5 * vColor.a) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0);
    float d = a * 1.004 - t;
    float tex = clamp(d / max(max(fwidth(d), soft), 1e-4) + 0.5, 0.0, 1.0);
    alpha = mix(whole, mix(tex, a, 2.0 * soft), big);
  }
#endif
#ifdef M_MULTIPLY
  if (mode == 3) alpha = a * (1.0 - depth * (kind == 6 ? t : mix(0.5, mix(t, 0.5, 2.0 * soft), big)));
#endif
#ifdef M_BLEND
  if (mode > 3) alpha = mix(a, maskBlend(a, 1.0 - t, mode), depth);
#endif
#ifdef M_MARKS
  if (mode == 1 || mode == 2) {
    float d = depth - t;
    float mark = mix(depth, mix(clamp(d / max(max(fwidth(d), soft), 1e-4) + 0.5, 0.0, 1.0), depth, 2.0 * soft), big);
    alpha = a * (mode == 1 ? mark : 1.0 - mark);
  }
#endif
  if (alpha < 1.0 / 255.0) discard;
  return vec4(rgb * alpha, alpha);
}

// The brush itself: its colour, premultiplied by its coverage.
vec4 paint() {
#ifdef S_STAMP
  if (vStyle == 15) {
    vec2 uv = vUV;
    uv.y -= vBend * (uv.x * uv.x - 0.3333);
    float a = vColor.a * stampMask(uv, uHead[vSlot].x, uHead[vSlot].y);
    if (a < 1.0 / 255.0) discard;
    return vec4(vColor.rgb * a, a);
  }
#endif
#ifdef S_GAUSS
  if (vStyle == 3) {
    float g = vColor.a * exp(-0.5 * dot(vUV, vUV));
    if (g < 1.0 / 255.0) discard;
    return vec4(vColor.rgb * g, g);
  }
#endif
#ifdef S_WATERCOLOR
  if (vStyle == 4) return watercolor();
#endif
#ifdef S_CUTOUT
  if (vStyle == 13) return cutout();
#endif
#ifdef S_PENCIL
  if (vStyle == 5 || vStyle >= 11) return pencil();
#endif
#ifdef S_SCANNED
  if (vStyle >= 6) return scanned();
#endif
#ifndef S_PROCEDURAL
  discard;
#else

  float lenPx = vSize.x;
  float widPx = vSize.y;
  float seed = vSeed * 157.0;

  float u = vUV.x;                                   // -1 start .. 1 end
  float v = vUV.y - vBend * (u * u - 0.3333);        // across, in half-widths
  float t = u * 0.5 + 0.5;

  // Quick reject of the quad's padding before any noise: ragged edges reach
  // at most (1 + 0.45 roughness) half-widths, anti-aliasing half a pixel.
  if (abs(u) * lenPx > lenPx + 1.0 + 2.0 * vBlur ||
      (abs(v) - 1.0 - 0.45 * uRoughness) * widPx > 1.0 + 2.0 * vBlur) discard;

  float prof;
  if (vStyle == 0) {
    prof = sqrt(max(1.0 - pow(abs(u), 6.0), 0.0));                       // flat: square-ish ends
  } else if (vStyle == 1) {
    prof = pow(max(1.0 - u * u, 0.0), 0.45);                              // round: tapers both ends
  } else {
    prof = mix(1.0, 0.06, pow(t, 1.2)) * sqrt(smoothstep(0.0, 0.14, t)); // comet: blunt head, thin tail
  }

  // Ragged edges, with features sized in pixels so they look the same on every stroke.
  float edgeN = (vnoise(u * lenPx * 0.07 + seed) - 0.5)
              + 0.5 * (vnoise(u * lenPx * 0.22 + seed * 1.7) - 0.5);
  float hw = max(prof * (1.0 + uRoughness * edgeN * 0.6), 0.0);
  float endN = vnoise(v * widPx * 0.18 + seed * 2.3);
  float endLimit = 1.0 - uRoughness * 0.2 * endN;

  float soft = uSoftness * widPx * 0.5;
  float dSide = (abs(v) - hw) * widPx * 0.5;
  float dEnd = (abs(u) - endLimit) * lenPx * 0.5;
  // Blurred: the outline box-blurred (centred where its soft edge was).
  float shape = vBlur > 0.0
    ? blurredBox(abs(v) * widPx * 0.5, hw * widPx * 0.5 - soft * 0.5, vBlur + soft * 0.5 + 0.5) *
      blurredBox(abs(u) * lenPx * 0.5, endLimit * lenPx * 0.5 - soft * 0.25, vBlur + soft * 0.25 + 0.5)
    : coverage(dSide, soft) * coverage(dEnd, soft * 0.5);
  if (shape <= 0.0) discard;

  // Bristles, dry brush, relief and unmixed tint only show on strokes a few
  // pixels wide; small strokes (most of a large scene) skip their noise.
  // A blur of a few px smooths it all away.
  float sharp = 1.0 - smoothstep(0.5, 3.0, vBlur);
  float bristleVis = uBristles * smoothstep(2.5, 8.0, widPx) * sharp;
  float dryVis = smoothstep(1.5, 5.0, widPx) * step(0.001, uDryness) * sharp;
  float streak = 1.0, paint = 1.0, shade = 1.0;
  vec3 rgb = vColor.rgb;
  if (uTexture == 1 && (bristleVis > 0.0 || dryVis > 0.0 || widPx > 2.0)) {
    // Bristle streaks run along the stroke.
    float nb = max(2.0, widPx * uBristleDensity);
    float across = v * 0.5 * nb;
    float br = 0.65 * vnoise(across + seed * 3.1 + u * 0.4)
             + 0.35 * vnoise(across * 2.3 + seed * 5.7);
    streak = mix(1.0, smoothstep(0.1, 0.55, br), bristleVis * 0.6);

    // Dry brush: paint runs out toward the end, leaving gaps between bristles.
    if (dryVis > 0.0) {
      float load = uDryness * (smoothstep(-0.1, 1.0, t) + 0.35 * (vnoise(u * lenPx * 0.04 + seed * 4.0) - 0.5));
      paint = mix(1.0, smoothstep(load - 0.12, load + 0.12, br), dryVis);
    }

    // Fake relief: bristle grooves plus a lit ridge along one edge.
    float side = v / max(hw, 1e-3);
    float ridge = 0.2 * smoothstep(0.45, 1.0, abs(side)) * (side > 0.0 ? 1.0 : -0.7);
    shade = 1.0 + uImpasto * ((br - 0.5) * 0.4 * bristleVis + ridge * smoothstep(3.0, 8.0, widPx) * sharp);

    // Unmixed paint: streaks of the stroke's second tint run along the bristles.
    if (widPx > 2.0) {
      float mixN = vnoise(across * 0.6 + seed * 9.1 + u * 0.8);
      rgb = mix(vColor.rgb, vTint, smoothstep(0.35, 0.75, mixN) * smoothstep(2.0, 6.0, widPx) * sharp);
    }
  }

  float alpha = vColor.a * shape * streak * paint;
  if (alpha < 1.0 / 255.0) discard;
  return vec4(clamp(rgb * shade, 0.0, 1.0) * alpha, alpha);
#endif
}

void main() {
  if (uClip.w > 0.0 && outsideSurface(vSurface.xy)) discard;
#ifdef SCAN_SHARP
  // Only scanned tips, with neither volumetric blur nor dab effects.
  fragColor = textured(paint());
#else
#ifdef V_SLIM
  unpackStroke();
#endif
  vec4 pa = uPaintA[vSlot], pb = uPaintB[vSlot];
  uBristles = pa.x; uBristleDensity = pa.y; uRoughness = pa.z; uDryness = pa.w;
  uImpasto = pb.x; uSoftness = pb.y; uWash = pb.z; uRim = pb.w;
  uTexture = uDetail[vSlot] > 0.5 ? 1 : 0;
  // Blurred past about its own size, a stroke turns into its blurred box.
  float toBlob = vBlur > 0.0 ? smoothstep(0.25, 1.0, vBlur / max(min(vSize.x, vSize.y), 1.0)) : 0.0;
  vec4 c = toBlob > 0.999 ? blob() : paint();
  if (toBlob > 0.0 && toBlob <= 0.999) c = mix(c, blob(), toBlob);
  // Thinned out by the blur: stronger.
  if (vGain > 1.0) {
    float a = min(c.a * vGain, 1.0);
    c = vec4(c.rgb / max(c.a, 1e-6) * a, a);
  }
#ifdef S_DUAL
  c = dualBrush(c);
#endif
#ifdef S_FINISH
  if (uFinish[vSlot].x > 0.5) c *= 0.45 + 0.55 * n2(vUV * vSize * 0.45 + vSeed * 91.0);
  if (uFinish[vSlot].y > 0.5) {
    float rim = smoothstep(0.6, 1.0, length(vUV));
    c *= mix(0.6, 1.0, rim);
    c.rgb *= 1.0 - 0.3 * rim;
  }
#endif
  fragColor = textured(c);
#endif
  // Fade the actual ink (including textures) at the edges. At full Shape
  // the brush coordinates span ±3 standard deviations on each axis.
  if (vFalloff > 0.0) fragColor *= mix(1.0, exp(-4.5 * dot(vUV, vUV)), vFalloff);
}
`;

// A bilateral blur of any radius for 25 taps. The taps are a 5×5 B-spline
// spread over the blur's reach, read from a copy of the picture shrunk until
// they sit about a texel apart, so that between them they still see all of
// it (see surfaceHalveFrag). Each is weighed by how far the pixels it stands
// for are from this pixel's own colour at full size, which keeps edges as
// sharp as they were. The weight reaches zero at the threshold, including at
// edges of equal luminance.
// (Blurring one axis at a time with the taps spread out costs about the
// same, but each pixel then only averages along its own row and column,
// which combs edges and streaks texture.)
const surfaceBlur = /* glsl */ `
uniform sampler2D uCoarse;
uniform vec4 uBlur; // tap spacing in uCoarse's texels, inverse squared colour cutoff, strength, 1 if uCoarse is shrunk
#define TAP(dx, dy, kernel) c = texture(uCoarse, vUV + vec2(dx, dy) * stepUV); d = c.rgb - center.rgb; w = max(0.0, 1.0 - (dot(d, d) + c.a * uBlur.w) * uBlur.y); w *= w * kernel; sum += c.rgb * w; weight += w;
vec4 smoothSurface(vec4 center) {
  vec2 stepUV = uBlur.x / vec2(textureSize(uCoarse, 0));
  vec3 sum = center.rgb * 36.0, d;
  float weight = 36.0, w;
  vec4 c;
  TAP(-2.0, -2.0, 1.0) TAP(-1.0, -2.0, 4.0) TAP(0.0, -2.0, 6.0) TAP(1.0, -2.0, 4.0) TAP(2.0, -2.0, 1.0)
  TAP(-2.0, -1.0, 4.0) TAP(-1.0, -1.0, 16.0) TAP(0.0, -1.0, 24.0) TAP(1.0, -1.0, 16.0) TAP(2.0, -1.0, 4.0)
  TAP(-2.0, 0.0, 6.0) TAP(-1.0, 0.0, 24.0) TAP(1.0, 0.0, 24.0) TAP(2.0, 0.0, 6.0)
  TAP(-2.0, 1.0, 4.0) TAP(-1.0, 1.0, 16.0) TAP(0.0, 1.0, 24.0) TAP(1.0, 1.0, 16.0) TAP(2.0, 1.0, 4.0)
  TAP(-2.0, 2.0, 1.0) TAP(-1.0, 2.0, 4.0) TAP(0.0, 2.0, 6.0) TAP(1.0, 2.0, 4.0) TAP(2.0, 2.0, 1.0)
  return vec4(mix(center.rgb, sum / weight, uBlur.z), center.a);
}
`;

/**
 * Halves a picture for the surface blur's taps: each texel is the mean of
 * four, with their mean squared distance from it in alpha (uSpread.x 1: plus
 * the spread they each already carry, from the halving before). A mean
 * alone can't tell a flat patch from fine detail that averages to the same
 * colour, and the blur would wash thin strokes into what is around them.
 * The blur reads between these texels, and halfway from one flat colour to
 * the next is a colour that is in neither. So the last halving (uSpread.y 1)
 * also counts a quarter of the squared distance to the most different
 * texel beside it, as much as a blend of the two can hide.
 */
export const surfaceHalveFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uScene;
uniform vec2 uSpread;
in vec2 vUV;
out vec4 fragColor;
void main() {
  vec2 h = 0.5 / vec2(textureSize(uScene, 0));
  vec4 a = texture(uScene, vUV - h), b = texture(uScene, vUV + vec2(h.x, -h.y));
  vec4 c = texture(uScene, vUV + vec2(-h.x, h.y)), d = texture(uScene, vUV + h);
  vec3 mean = (a.rgb + b.rgb + c.rgb + d.rgb) * 0.25;
  vec3 da = a.rgb - mean, db = b.rgb - mean, dc = c.rgb - mean, dd = d.rgb - mean;
  float spread = dot(da, da) + dot(db, db) + dot(dc, dc) + dot(dd, dd) + uSpread.x * (a.a + b.a + c.a + d.a);
  if (uSpread.y > 0.5) {
    // (Halfway between two source texels, a tap is the mean of the four that make the texel beside this one.)
    vec2 x = vec2(4.0 * h.x, 0.0), y = vec2(0.0, 4.0 * h.y);
    da = texture(uScene, vUV - x).rgb - mean, db = texture(uScene, vUV + x).rgb - mean;
    dc = texture(uScene, vUV - y).rgb - mean, dd = texture(uScene, vUV + y).rgb - mean;
    spread += max(max(dot(da, da), dot(db, db)), max(dot(dc, dc), dot(dd, dd)));
  }
  fragColor = vec4(mean, 0.25 * spread);
}
`;

// A blur applies the next colour table in the same pass. Only the last pass
// blends in the previous frame while the picture settles.
function gradeShader(blur: boolean) {
  return /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler3D;
uniform sampler2D uScene;
uniform sampler3D uLut;
uniform float uLutSize;
uniform int uUseLut;
uniform sampler2D uPrev;
uniform float uFade;
in vec2 vUV;
out vec4 fragColor;
${blur ? surfaceBlur : ''}
void main() {
  vec4 c = texture(uScene, vUV);
  ${blur ? 'c = smoothSurface(c);' : ''}
  if (uUseLut == 1) c.rgb = texture(uLut, c.rgb * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize).rgb;
  if (uFade > 0.0) c = mix(c, texture(uPrev, vUV), uFade);
  fragColor = c;
}
`;
}
export const gradeFrag = gradeShader(false);
export const surfaceBlurFrag = gradeShader(true);

/**
 * Front-to-back strokes (see drawStrokes in renderer.ts): marks the depth
 * buffer wherever the strokes drawn so far are already opaque, so the depth
 * test turns away every stroke fragment behind them before it's shaded.
 * Drawn at the strokes' depth, into a framebuffer with only the depth buffer.
 */
export const markOpaqueFrag = /* glsl */ `#version 300 es
precision highp float;
uniform highp sampler2D uLayer;
uniform float uOpaque;
void main() {
  if (texelFetch(uLayer, ivec2(gl_FragCoord.xy), 0).a < uOpaque) discard;
}
`;

export const paperVert = /* glsl */ `#version 300 es
in vec2 aCorner;
out vec2 vUV;
void main() {
  vUV = aCorner * 0.5 + 0.5;
  gl_Position = vec4(aCorner, 0.0, 1.0);
}
`;

/**
 * Paper: the colour, or an equirectangular sky (uSkyMode 1: a picture as it
 * is; 2: linear HDR, exposed and tone mapped), with grain and a vignette.
 */
export const paperFrag = /* glsl */ `#version 300 es
precision highp float;
uniform vec3 uColor;
uniform float uGrain;
uniform vec2 uViewport;
uniform sampler2D uSky;
uniform int uSkyMode;
uniform mat3 uSkyRay;
uniform float uSkyExposure;
uniform float uSkyTurn;
in vec2 vUV;
out vec4 fragColor;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), u.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), u.x), u.y);
}
// ACES filmic curve (Narkowicz's fit).
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec2 px = vUV * uViewport;
  vec3 base = uColor;
  if (uSkyMode > 0) {
    vec3 d = normalize(uSkyRay * vec3(vUV * 2.0 - 1.0, 1.0));
    vec2 st = vec2(fract(atan(d.x, -d.z) * 0.15915494 + 0.5 - uSkyTurn), acos(clamp(d.y, -1.0, 1.0)) * 0.31830989);
    // (Level 0 only: mip selection would draw a seam where the panorama wraps.)
    vec3 s = textureLod(uSky, st, 0.0).rgb * uSkyExposure;
    base = uSkyMode == 2 ? pow(aces(s), vec3(1.0 / 2.2)) : min(s, 1.0);
  }
  float g = 0.5 * n2(px * 0.6) + 0.3 * n2(px * 0.15) + 0.2 * n2(px * vec2(0.02, 0.4));
  float vig = 1.0 - 0.18 * pow(length(vUV - 0.5) * 1.4, 2.5);
  vec3 c = base * (1.0 + uGrain * (g - 0.5) * 0.12) * mix(1.0, vig, uGrain);
  fragColor = vec4(c, 1.0);
}
`;

/**
 * Occluder pass, before pass 1: the plain Gaussian render at low resolution,
 * back to front (or front to back, "under": the same sums). Besides the colour, it accumulates where along each pixel's
 * ray the opacity sits: premultiplied (w·u, w·u², 0, w), where u = 1/depth
 * and w is each splat's visible share (opacity × what's left in front of
 * it). That gives the pixel's total opacity and the mean and spread of the
 * (inverse) depth it comes from. Pass 1 uses both to deal with splats the Gaussian render hides,
 * whose strokes, being bigger, would poke out past the surface in front.
 * Back-layer splats (sky, background) hide nothing and are left out of the
 * depth.
 */
export const occludeVert = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uSplats;
uniform usampler2D uOrder;
uniform int uDrawCount;
// This draw's share of the order (see drawOccluders), and whether it's
// taken from the back (front to back).
uniform int uFirst;
uniform int uLast;
uniform bool uReverse;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec2 uFocal;
uniform vec2 uViewport;
uniform float uCovScale;
uniform float uThickness;
uniform float uLength;
uniform float uMaxWidth;
uniform float uMaxLength;
uniform float uBlur;
// Volumetric: opacity and tint by distance from the camera (see
// volumetric.ts), looked up by view depth × uVolScale (0: off): row 0 the
// tint colour and amount, row 1 the opacity (multiplying the splat's own).
uniform sampler2D uVol;
uniform float uVolScale;
vec4 volTint(float z) { return texture(uVol, vec2(clamp(z * uVolScale, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.25)); }
float volOpacity(float z) { return texture(uVol, vec2(clamp(z * uVolScale, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.75)).r; }
float volBlur(float z) { return texture(uVol, vec2(clamp(z * uVolScale, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.75)).g; }
// See-through (see FrameParams.seeThrough): splats reaching into the cone
// from the camera to a point (view space; w: the cone's radius there, 0:
// off) fade to opacity uSeeEnd.y, up to uSeeEnd.x of the way there. "reach":
// how far the splat reaches from its centre (its strokes are as long), so a
// long one centred just outside (a trunk) fades too.
uniform vec4 uSee;
uniform vec2 uSeeEnd;
float seeThrough(vec3 c, float reach) {
  if (uSee.w <= 0.0) return 1.0;
  float t = dot(c, uSee.xyz) / dot(uSee.xyz, uSee.xyz);
  if (t <= 0.0 || t >= uSeeEnd.x) return 1.0;
  float r = uSee.w * t, d = max(length(c - t * uSee.xyz) - reach, 0.0);
  float inside = (1.0 - smoothstep(0.6 * r, r, d)) * (1.0 - smoothstep(0.8 * uSeeEnd.x, uSeeEnd.x, t));
  return 1.0 - (1.0 - uSeeEnd.y) * inside;
}
${castShadowGlsl}
${detailGlsl}

out vec2 vUV;
out float vAlpha;
out float vWhole;
out float vZ;
out vec3 vColor;
flat out int vBack;
${surfaceVertex}
flat out vec2 vOwner;

void main() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  int nth = uFirst + gl_InstanceID * 128 + (gl_VertexID >> 2);
  if (nth >= uLast) return;
  int slot = uReverse ? uDrawCount - 1 - nth : nth;
  uvec2 entry = texelFetch(uOrder, ivec2(slot & 4095, slot >> 12), 0).rg;
  if (entry.g == 0xffffffffu) return;  // left out by the GPU sort
  uint i = entry.r;
  vOwner = surfacePoint(ivec2(int(i & 1023u), int(i >> 10)));
  float detail = detailWeight(i);
  if (detail <= 0.0) return;
  ivec2 tc = ivec2(int((i & 1023u) << 1), int(i >> 10));
  uvec4 t0 = texelFetch(uSplats, tc, 0);
  uvec4 t1 = texelFetch(uSplats, tc + ivec2(1, 0), 0);
  vBack = (t1.w & 0x8000u) != 0u ? 1 : 0;
  vColor = vec3(float(t0.w & 0xffu), float((t0.w >> 8) & 0xffu), float((t0.w >> 16) & 0xffu)) / 255.0;

  vec4 cam = uView * vec4(uintBitsToFloat(t0.xyz), 1.0);
  vec4 clip = uProj * cam;
  float z = -cam.z;
  if (clip.w <= 0.0 || clip.z < -clip.w || clip.z > clip.w) return;
  // Same fade toward the near plane as the strokes get.
  float near = uProj[3][2] / (uProj[2][2] - 1.0);
  vColor = castShadow(uintBitsToFloat(t0.xyz), t1, vColor);
  float opacity = float(t0.w >> 24) / 255.0 * detail;
  if (uVolScale > 0.0) {
    vec4 vt = volTint(z);
    vColor = mix(vColor, vt.rgb, vt.a);
    opacity *= volOpacity(z);
  }
  float alpha = opacity * smoothstep(near, near * 20.0, z);
  alpha *= backFade(t1.w, uintBitsToFloat(t0.xyz));

  vec2 c0 = unpackHalf2x16(t1.x);
  vec2 c1 = unpackHalf2x16(t1.y);
  vec2 c2 = unpackHalf2x16(t1.z);
  mat3 Vrk = mat3(c0.x, c0.y, c1.x,
                  c0.y, c1.y, c2.x,
                  c1.x, c2.x, c2.y) * uCovScale;
  alpha *= seeThrough(cam.xyz, 2.0 * sqrt(max(Vrk[0][0] + Vrk[1][1] + Vrk[2][2], 0.0)));
  mat3 J = mat3(uFocal.x / z, 0.0, 0.0,
                0.0, uFocal.y / z, 0.0,
                uFocal.x * cam.x / (z * z), uFocal.y * cam.y / (z * z), 0.0);
  mat3 T = J * mat3(uView);
  mat3 cov = T * Vrk * transpose(T);
  float b = cov[0][1];
  // Anti-aliasing: blurred by uBlur more than the usual 0.3 px², with
  // opacity scaled to keep the splat's total.
  float det0 = (cov[0][0] + 0.3) * (cov[1][1] + 0.3) - b * b;
  float a = cov[0][0] + 0.3 + uBlur;
  float d = cov[1][1] + 0.3 + uBlur;
  float blurKeep = sqrt(max(det0, 1e-12) / max(a * d - b * b, 1e-12));
${ellipseAxesGlsl}

  alpha *= blurKeep;
  // Splats far bigger than the biggest stroke fade out in pass 1. Faint ones
  // (haze and floaters in front of the camera) hide nothing here either, so
  // the scene behind them still paints. Solid ones (ground or a bush the
  // camera is right up against) still hide what's behind them: else that
  // would paint through the gap their faded strokes leave.
  // (The whole render, unfaded, is kept too: it's what the scene shows,
  // for underpainting the holes the strokes leave; see gapCompositeFrag.)
  float whole = alpha;
  float over = max(4.0 * sqrt(l2) * uThickness / uMaxWidth, 4.0 * sqrt(l1) * uLength / uMaxLength);
  if (over > 1.0) alpha /= mix(over * over, 1.0, smoothstep(0.35, 0.75, opacity));
  if (whole < 1.0 / 255.0) return;

  vec2 k = 2.0 / uViewport;
  vec2 ax1 = major * min(3.0 * sqrt(l1), 1024.0) * k;
  vec2 ax2 = vec2(-major.y, major.x) * min(3.0 * sqrt(l2), 1024.0) * k;
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vUV = corner * 3.0;
  vAlpha = alpha;
  vWhole = whole;
  vZ = z;
  gl_Position = vec4(clip.xy / clip.w + corner.x * ax1 + corner.y * ax2, 0.0, 1.0);
}
`;

export const occludeFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${surfaceRead}
flat in vec2 vOwner;
in vec2 vUV;
in float vAlpha;
in float vWhole;
in float vZ;
in vec3 vColor;
flat in int vBack;
layout(location = 0) out vec4 oDepth;
layout(location = 1) out vec4 oColor;
#ifndef OMIT_UNDERPAINT
layout(location = 2) out vec4 oWhole;
#endif
void main() {
  if (uClip.w > 0.0 && outsideSurface(vOwner)) discard;
  float g = exp(-0.5 * dot(vUV, vUV));
  float w = vAlpha * g;
  float ww = vWhole * g;
  if (ww < 1.0 / 255.0) discard;
#ifndef OMIT_UNDERPAINT
  oWhole = vec4(ww * vColor, ww);
#endif
  // The back layer (sky, background) hides nothing, but is part of the picture.
  // Moments of inverse depth: what's far away sits near 0, so a sliver of
  // distant sky behind a near surface barely moves them (in plain depth it
  // dragged the mean far back and let splats behind the surface through).
  float u = 1.0 / vZ;
  oDepth = vBack == 1 ? vec4(0.0) : vec4(w * u, w * u * u, 0.0, w);
  oColor = vec4(w * vColor, w);
}
`;

/**
 * Ambient occlusion (FrameParams.ao), on the low-resolution Gaussian render's
 * depth: volumetric obscurance. Of a sphere of radius uRadius round the
 * point, how much lies behind the surface the render shows, from 12 depths
 * round it: a flat surface leaves half, a crease or corner more (darker),
 * an edge less (not lightened). Needs no normals, which splat depth makes
 * noisy. Depths far in front (another object) and empty pixels count as
 * flat, so nothing gets a dark halo from what passes in front of it.
 */
export const aoFrag = /* glsl */ `#version 300 es
precision highp float;
uniform highp sampler2D uDepth;
uniform vec2 uInvFocal;  // 1 / the projection's x and y scale
uniform float uRadius;   // world units
uniform vec2 uSize;      // the buffer, px
in vec2 vUV;
out vec4 ao;
// The depth the render shows at uv (from its mean inverse depth), 0 if empty.
float depthAt(vec2 uv) {
  vec4 m = textureLod(uDepth, uv, 0.0);
  return m.a > 0.05 && m.r > 0.0 ? m.a / m.r : 0.0;
}
void main() {
  float z = depthAt(vUV);
  if (z <= 0.0) { ao = vec4(1.0); return; }
  // The radius on screen, px; at most a quarter of the buffer's height.
  float px = uRadius * 0.5 * uSize.x / (uInvFocal.x * z);
  if (px < 1.0) { ao = vec4(1.0); return; }
  px = min(px, 0.25 * uSize.y);
  float R = px * 2.0 * uInvFocal.x * z / uSize.x;
  // Samples on a golden-angle spiral, turned per pixel (interleaved gradient
  // noise; the blur after takes the pattern out).
  float turn = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float filled = 0.0, total = 0.0;
  for (int i = 0; i < 12; i++) {
    float r = sqrt((float(i) + 0.5) / 12.0);
    float a = turn + float(i) * 2.3999632;
    float zs = depthAt(vUV + vec2(cos(a), sin(a)) * r * px / uSize);
    float h = sqrt(max(1.0 - r * r, 0.0)) * R;  // half the sphere's depth there
    // Behind the surface counts as solid.
    float f = zs <= 0.0 || z - zs > 2.0 * R ? h : clamp(z + h - max(zs, z - h), 0.0, 2.0 * h);
    filled += f;
    total += 2.0 * h;
  }
  ao = vec4(clamp(2.0 - 2.0 * filled / max(total, 1e-9), 0.0, 1.0));
}
`;

// The occlusion blurred over 5 x 5 pixels, among those at about the same depth.
export const aoBlurFrag = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uAO;
uniform highp sampler2D uDepth;
out vec4 ao;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uAO, 0) - 1;
  vec4 m0 = texelFetch(uDepth, p, 0);
  float u0 = m0.a > 0.05 ? m0.r / m0.a : 0.0;
  float sum = 0.0, w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    ivec2 q = clamp(p + ivec2(x, y), ivec2(0), last);
    vec4 m = texelFetch(uDepth, q, 0);
    float u = m.a > 0.05 ? m.r / m.a : 0.0;
    float k = u0 > 0.0 && u > 0.0 ? exp(-abs(u - u0) / (0.05 * u0)) : (u0 > 0.0 || u > 0.0 ? 0.0 : 1.0);
    k *= float((3 - abs(x)) * (3 - abs(y)));
    sum += k * texelFetch(uAO, q, 0).r;
    w += k;
  }
  ao = vec4(w > 0.0 ? sum / w : 1.0);
}
`;

/**
 * Gap filling (BrushSettings.fillGaps), on the painted layer before it goes
 * over the paper: the paper between strokes, up to about the gap size
 * across, is filled with the paint's average colour round it, under the
 * strokes. How much is gap, and the colour, both come from the layer's
 * mipmaps (see gapCompositeFrag). Two options need distances, from a jump
 * flood at a quarter of the resolution: only gaps closed all the way round
 * (enclosedOnly), and the background interpolation.
 */

// Seeds: each painted pixel (mostly covered at the flood's mip level) is its own seed.
export const gapSeedFrag = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uLayer;
uniform float uLevel;
in vec2 vUV;
out ivec4 seed;
void main() {
  bool painted = textureLod(uLayer, vUV, uLevel).a > 0.5;
  seed = painted ? ivec4(ivec2(gl_FragCoord.xy), 0, 0) : ivec4(-1);
}
`;

// One jump-flood step: keep the nearest seed among the 3x3 at uStep px.
export const jumpFloodFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp isampler2D;
uniform isampler2D uSeeds;
uniform int uStep;
out ivec4 seed;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(uSeeds, 0);
  ivec2 best = ivec2(-1);
  float bestD = 1e20;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 q = p + ivec2(x, y) * uStep;
    if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
    ivec2 s = texelFetch(uSeeds, q, 0).xy;
    if (s.x < 0) continue;
    vec2 d = vec2(s - p);
    float dd = dot(d, d);
    if (dd < bestD) { bestD = dd; best = s; }
  }
  seed = ivec4(best, 0, 0);
}
`;

// How far each pixel is from the paint, as a share of uR (the background
// interpolation's reach, FillOptions.backgroundBlend), up to 1. Smooth when
// scaled up, from the floods' quarter resolution.
export const gapNearFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp isampler2D;
uniform isampler2D uSeeds;
uniform float uR;
out vec4 near;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 s = texelFetch(uSeeds, p, 0).xy;
  near = vec4(s.x < 0 ? 1.0 : min(length(vec2(s - p)) / uR, 1.0));
}
`;

// Pixels farther than uR from any paint: what the grown painted area leaves
// out. They seed the second flood.
export const gapFarFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp isampler2D;
uniform isampler2D uSeeds;
uniform float uR;
out ivec4 seed;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 s = texelFetch(uSeeds, p, 0).xy;
  bool far = s.x < 0 || length(vec2(s - p)) > uR;
  seed = far ? ivec4(p, 0, 0) : ivec4(-1);
}
`;

// Gaps the paint closes all the way round (FillOptions.enclosedOnly): open
// paper (the far pixels) spreads through bare paper, never through paint; a
// gap it reaches has a way out and isn't filled. In uReach: 0 paint, 0.5
// bare paper, 1 reached.
export const gapReachInitFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp isampler2D;
uniform sampler2D uLayer;
uniform float uLevel;
uniform isampler2D uFar;
in vec2 vUV;
out vec4 reach;
void main() {
  bool painted = textureLod(uLayer, vUV, uLevel).a > 0.5;  // as gapSeedFrag
  bool far = texelFetch(uFar, ivec2(gl_FragCoord.xy), 0).x >= 0;
  reach = vec4(painted ? 0.0 : far ? 1.0 : 0.5);
}
`;

// One step: bare paper is reached if, up, down, left or right, reached paper
// lies within uK px with no paint in between (4-connected, so paint touching
// only at corners still closes a gap).
export const gapReachFrag = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uReach;
uniform int uK;
out vec4 reach;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(uReach, 0);
  float v = texelFetch(uReach, p, 0).r;
  if (v < 0.25 || v > 0.75) { reach = vec4(v); return; }
  const ivec2 dirs[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  for (int d = 0; d < 4; d++) {
    for (int s = 1; s <= uK; s++) {
      ivec2 q = p + dirs[d] * s;
      if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) break;
      float t = texelFetch(uReach, q, 0).r;
      if (t < 0.25) break;
      if (t > 0.75) { reach = vec4(1.0); return; }
    }
  }
  reach = vec4(0.5);
}
`;

// Only gaps the paint closes all the way round (FillOptions.enclosedOnly):
// none where open paper reached, or next to it (so the mask, scaled up,
// doesn't fringe the paint along it), softly over the 3 x 3 round each pixel.
export const gapMaskFrag = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uReach;
out vec4 mask;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uReach, 0) - 1;
  float open = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (texelFetch(uReach, clamp(p + ivec2(x, y), ivec2(0), last), 0).r > 0.75) open += 1.0;
  }
  mask = vec4(1.0 - smoothstep(0.0, 3.0, open));
}
`;

// The painted layer over the paper, with its gaps filled.
//
// How much of a pixel is gap comes from how covered the paper is round it:
// the paint's coverage averaged over about uGap px (from the layer's mip
// level of that size, sampled 3 x 3 with tent weights, so it changes
// smoothly). Paper between strokes up to about uGap px apart is mostly
// covered round about, so it's filled; open paper isn't, so it stays
// paper; between the two the fill fades out (over more with uSoft), along
// the paint's own outline rather than in round-edged patches. The fill is
// the paint's average colour over about uR px (the same samples, when uR
// is uGap), thinned (uOpacity) and broken up by a grainy texture (uTexture).
//
// Paper left beyond the gaps, where the Gaussian render (uGauss, the
// occluders' unfaded one) shows a solid surface, is a hole: the strokes
// there were hidden by a rule, faded by the size limits, or too faint one
// by one though the scene is solid. It is underpainted with the Gaussian
// render's own colour, as solid as the render is there, so empty areas
// (open sky, the scene's edges) stay paper.
//
// Background interpolation (uBlend px, 0 off): what's still empty after
// that fades from the colour of the paint beside it, averaged over about
// its distance from the paint (so smoother farther out), into whatever is
// behind (the paper colour or the sky), gone uBlend px out.
export const gapCompositeFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D uSurface;
uniform vec4 uClip;
uint part;
uniform sampler2D uLayer;
uniform sampler2D uMask;  // with uEnclosed: what enclosedOnly allows (see gapMaskFrag)
uniform bool uEnclosed;
uniform sampler2D uGauss;
uniform int uBackfill;
uniform float uGap;      // px, the gap size
uniform float uSoft;     // FillOptions.softness
uniform float uR;        // px, how far to average colours
uniform float uMaxLevel;
uniform float uOpacity;
uniform float uTexture;
uniform float uPx;       // device px per CSS px
uniform sampler2D uNear; // distance from the paint, × uBlend
uniform float uBlend;    // px, the background interpolation's reach (0 off)
in vec2 vUV;
out vec4 fragColor;

float hash2(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1, 0)), f.x), mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), f.x), f.y);
}

// The paint within about r px, from the layer's mip level of that size,
// 3 x 3 with tent weights (summing to 16) so it changes smoothly.
// Premultiplied: its alpha / 16 is how covered the paper is round about.
vec4 tent(float r) {
  // Mip levels already mix the two sides of a boundary. In part mode
  // gather from the original paint, rejecting other owners before mixing.
  if (uClip.w >= 2.0) {
    vec4 same = vec4(0.0);
    ivec2 hi = textureSize(uSurface, 0) - 1;
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      ivec2 p = clamp(ivec2(gl_FragCoord.xy + vec2(x, y) * (0.5 * r)), ivec2(0), hi);
      if (texelFetch(uSurface, p, 0).x != part) continue;
      float w = float((3 - abs(x)) * (3 - abs(y)));
      same += w * texelFetch(uLayer, p, 0);
    }
    return same * (16.0 / 81.0);
  }
  vec2 px = 1.0 / vec2(textureSize(uLayer, 0));
  float level = min(log2(max(r, 1.0)), uMaxLevel);
  vec4 sum = vec4(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    float w = float((2 - abs(x)) * (2 - abs(y)));
    sum += w * textureLod(uLayer, vUV + vec2(x, y) * r * px, level);
  }
  return sum;
}
// The paint's average colour within about r px; where that finds almost
// none, twice as far (twice more).
vec4 paintAround(float r) {
  vec4 sum = vec4(0.0);
  for (int pass = 0; pass < 3; pass++) {
    sum = tent(r);
    if (sum.a > 0.05 * 16.0) break;
    r *= 2.0;
  }
  return sum;
}

void main() {
  if (uClip.w > 0.0) {
    part = texelFetch(uSurface, ivec2(gl_FragCoord.xy), 0).x;
    if (part == 0u) discard;
  }
  vec4 layer = textureLod(uLayer, vUV, 0.0);
  // Covered: nothing to fill.
  if (layer.a > 254.5 / 255.0) { fragColor = layer; return; }
  vec4 round = tent(uGap);
  float cover = round.a / 16.0;
  // (A gap uGap across, between solid paint, is about 0.55 covered; open
  // paper at the paint's straight edge 0.5, half uGap out 0.28.)
  float gap = smoothstep(mix(0.3, 0.12, uSoft), 0.44, cover);
  if (uEnclosed) gap *= texture(uMask, vUV).r;
  float m = gap * (1.0 - layer.a) * uOpacity;
  if (uTexture > 0.0 && m > 0.0) {
    // Dry-brush scumble: streaky grain, stretched a little sideways, that
    // lets more paper through the more texture.
    vec2 q = gl_FragCoord.xy / uPx * vec2(0.09, 0.22);
    float n = 0.55 * vnoise(q) + 0.3 * vnoise(q * 2.7 + 7.1) + 0.15 * vnoise(q * 7.3 + 3.7);
    float t = uTexture * 0.75;
    m *= mix(1.0, smoothstep(t - 0.12, t + 0.12, n), min(uTexture * 2.0, 1.0));
  }
  vec4 fill = vec4(0.0);
  if (m > 1.0 / 255.0) {
    vec4 sum = uR == uGap ? round : tent(uR);
    if (sum.a < 0.02 * 16.0) sum = round;  // (closer than the gap: little paint that near)
    fill = vec4(sum.rgb / sum.a, 1.0) * m;
  }
  vec4 back = vec4(0.0);
  if (uBackfill == 1) {
    vec4 g = texture(uGauss, vUV);
    if (uClip.w >= 2.0) {
      ivec2 size = textureSize(uGauss, 0);
      ivec2 p = min(ivec2(vUV * vec2(size)), size - 1);
      ivec2 q = ivec2((vec2(p) + 0.5) * vec2(textureSize(uSurface, 0)) / vec2(size));
      g = texelFetch(uSurface, q, 0).x == part ? texelFetch(uGauss, p, 0) : vec4(0.);
    }
    // Where gap and hole meet, the gap fill (at uOpacity) fades out as this
    // fades in: their sum steps evenly from uOpacity to whole, no paler seam.
    float left = (1.0 - layer.a) * (1.0 - gap);
    // Wholly from a fifth covered up: scans are often thin right in front of
    // and under the capture path (a road the camera walked down, say), and
    // over paper that reads as a hole where a dark backdrop hid it. Next to
    // empty (open sky, past the scene's edges) stays paper.
    float solid = smoothstep(0.02, 0.2, g.a);
    if (left * solid > 1.0 / 255.0) back = vec4(g.rgb / max(g.a, 1e-3), 1.0) * left * solid;
  }
  vec4 toBack = vec4(0.0);
  if (uBlend > 0.0) {
    // What the paint, gaps and underpaint leave (a gap thinned by Opacity stays a wash).
    float left = max((1.0 - layer.a) * (1.0 - gap) - back.a, 0.0);
    float d = texture(uNear, vUV).r;
    // How much: the paint's coverage blurred over about uBlend (a half at a
    // long straight edge, falling to none about uBlend out), so it's smooth
    // everywhere and a lone fleck hardly glows; and nothing past uBlend.
    float c = tent(uBlend * 0.5).a / 16.0;
    float a = smoothstep(0.0, 0.45, c) * (1.0 - smoothstep(0.85, 1.0, d));
    if (left * a > 1.0 / 255.0) {
      vec4 sum = paintAround(max(d * uBlend * 1.5, 4.0 * uPx));
      if (sum.a > 1e-4) toBack = vec4(sum.rgb / sum.a, 1.0) * left * a;
    }
  }
  fragColor = layer + fill + back + toBack;
}
`;

/**
 * Counting the strokes drawn (StrokeRenderer.countStrokes): a point for
 * each one strokeVert draws (in the order, not culled), added up in a
 * 64 x 64 float target, a cell per 4096th of them, so no one cell takes
 * them all. The CPU sums the cells.
 */
export const countVert = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uStroke1;
uniform usampler2D uOrder;
uniform int uDrawCount;
void main() {
  int slot = gl_VertexID;
  gl_PointSize = 1.0;
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);  // off the target: not counted
  if (slot >= uDrawCount) return;
  uvec2 entry = texelFetch(uOrder, ivec2(slot & 4095, slot >> 12), 0).rg;
  if (entry.g == 0xffffffffu) return;  // left out by the GPU sort
  uint i = entry.r;
  uvec4 b = texelFetch(uStroke1, ivec2(int(i & 1023u), int(i >> 10)), 0);
  if (!(unpackHalf2x16(b.z).y > 0.0)) return;  // culled (as strokeVert)
  vec2 cell = vec2(float(slot & 63), float((slot >> 6) & 63)) + 0.5;
  gl_Position = vec4(cell / 32.0 - 1.0, 0.0, 1.0);
}
`;

export const countFrag = /* glsl */ `#version 300 es
precision highp float;
out vec4 o;
void main() { o = vec4(1.0); }
`;

/**
 * Where each layer part goes in the splats' order (see layers.ts): one pixel
 * per part, the count of splats drawn before it back to front, found by a
 * binary search of the current order. A splat comes first if it's in the
 * back layer (sorted first) or farther than the part; one the GPU sort left
 * out (key 0xffffffff, at the end) comes after. The order is sorted that way,
 * so the search needs only its depths at the probes, taken from the packed
 * splats as the sorts take them.
 */
export const layerSplitFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uOrder;   // R32UI (worker) or RG32UI (GPU sort: key in .g)
uniform usampler2D uSplats;
uniform int uDrawCount;
uniform vec4 uAxis;          // view-space -z: depth = dot(uAxis.xyz, p) + uAxis.w
uniform bool uLayered;
uniform vec4 uDepths[64];    // each part's depth, four to a vec4
out uvec4 o;
bool before(int slot, float d) {
  uvec2 entry = texelFetch(uOrder, ivec2(slot & 4095, slot >> 12), 0).rg;
  if (entry.g == 0xffffffffu) return false;
  int i = int(entry.r);
  ivec2 tc = ivec2((i & 1023) << 1, i >> 10);
  if (uLayered && (texelFetch(uSplats, tc + ivec2(1, 0), 0).w & 0x8000u) != 0u) return true;
  return dot(uAxis.xyz, uintBitsToFloat(texelFetch(uSplats, tc, 0).xyz)) + uAxis.w > d;
}
void main() {
  int part = int(gl_FragCoord.x);
  float d = uDepths[part >> 2][part & 3];
  int lo = 0, hi = uDrawCount;
  for (int n = 0; n < 32 && lo < hi; n++) {
    int mid = (lo + hi) >> 1;
    if (before(mid, d)) lo = mid + 1; else hi = mid;
  }
  o = uvec4(uint(lo), 0u, 0u, 1u);
}
`;
