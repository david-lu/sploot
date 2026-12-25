"""
The viewer's shaders (src/shaders.ts) for Blender's GPU module.

As there, each splat is projected as a Gaussian splatting renderer would
(3D covariance to a 2D one on screen) and a brush stroke is laid along it.
What differs is the plumbing: the viewer projects each splat once into a
texture and its quads read that back, while here the vertex shader does
both for each corner of an instanced quad; brush rules are evaluated on the
CPU (brush.py); and scans are read from blurred copies stacked as extra
layers (painter.py) in place of mipmaps, which Python can't ask for.

Style ids: 0 flat, 1 round, 2 comet, 3 plain Gaussian, 4 watercolour,
5 pencil head, 6-10 scanned (oil, sweep, dry, dab, splatter), 11 crosshatch,
12 scratch, 13 cut-out, 14 hidden, 15 stamp.
"""
from .brush import SLOT_FIELDS, SLOTS

# The uniform block: every field is a vec4 (or a mat4), so std140 packs it as plain floats.
PARAM_FIELDS = [
    ('view', 'mat4', 1),
    ('proj', 'mat4', 1),
    ('viewport', 'vec4', 1),    # width, height, focal x, focal y (px)
    ('frame', 'vec4', 1),       # 1: orthographic, near plane, 1: sample the Gaussian render, 1: occlusion
    ('limits', 'vec4', 1),      # min width, max width, min aspect, max length (px)
    ('limits2', 'vec4', 1),     # pencil width (px), thinning, 1: jitter by colour, brush size count
    ('sizes', 'vec4', 2),       # the brush set (px), ascending
    ('boil', 'vec4', 1),        # animation: turn (radians), move, size, curve
    ('boilColour', 'vec4', 1),  # ... hue (radians), saturation, brightness; the step
    ('boilPx', 'vec4', 1),      # ... turn, move, size in px
    ('sets', 'vec4', 4),        # scan layers (first, count): oil, sweep | dry, dab | splatter, - | graphite, bundles
    ('gauss', 'vec4', 1),       # Gaussian pass: default tip's width and length, blur (px squared)
    ('detail', 'vec4', 3),      # paint detail per slot
] + [(name, 'vec4', SLOTS) for name in SLOT_FIELDS]


def params_struct():
    lines = ['struct SplootParams {']
    for name, kind, count in PARAM_FIELDS:
        lines.append('  %s %s%s;' % (kind, name, '[%d]' % count if count > 1 else ''))
    lines.append('};')
    return '\n'.join(lines) + '\n'


def params_size():
    return sum((16 if kind == 'mat4' else 4) * count for _, kind, count in PARAM_FIELDS)


def params_offsets():
    out, o = {}, 0
    for name, kind, count in PARAM_FIELDS:
        size = (16 if kind == 'mat4' else 4) * count
        out[name] = (o, size)
        o += size
    return out


COMMON = r"""
uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du;
  x ^= x >> 15; x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}
float rnd(uint i, uint k) {
  return float(hash(i ^ hash(k * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu) / 16777216.0;
}
// Shift hue (radians), saturation and value (both relative) in YIQ space.
vec3 vary(vec3 rgb, vec3 hsv) {
  float y = dot(rgb, vec3(0.299, 0.587, 0.114));
  vec2 iq = vec2(dot(rgb, vec3(0.596, -0.274, -0.322)), dot(rgb, vec3(0.211, -0.523, 0.312)));
  float c = cos(hsv.x), s = sin(hsv.x);
  iq = vec2(c * iq.x - s * iq.y, s * iq.x + c * iq.y) * (1.0 + hsv.y);
  y *= 1.0 + hsv.z;
  return clamp(vec3(y + 0.956 * iq.x + 0.621 * iq.y,
                    y - 0.272 * iq.x - 0.647 * iq.y,
                    y - 1.106 * iq.x + 1.703 * iq.y), 0.0, 1.0);
}
"""

# A splat's four texels: position; covariance xx xy xz yy; yz zz; colour and opacity.
FETCH = r"""
ivec2 splatTexel(uint i) { return ivec2(int(i & 1023u) * 4, int(i >> 10)); }
uint orderAt(int k) { return uint(texelFetch(uOrder, ivec2(k & 4095, k >> 12), 0).r + 0.5); }
"""

# The longer of the two equivalent eigenvectors: on horizontal splats l1 - a
# is almost zero and rounding it before normalising can turn a line by 90 degrees.
ELLIPSE = r"""
  float mid = 0.5 * (a + d);
  float rad = length(vec2(0.5 * (a - d), b));
  float l1 = mid + rad;
  float l2 = max(mid - rad, 0.05);
  vec2 majorAx = a >= d ? vec2(l1 - d, b) : vec2(b, l1 - a);
  majorAx = dot(majorAx, majorAx) < 1e-12 ? vec2(1.0, 0.0) : normalize(majorAx);
"""

PROJECT = r"""
  vec3 p = t0.xyz;
  vec4 cam = P.view * vec4(p, 1.0);
  vec4 clip = P.proj * cam;
  bool ortho = P.frame.x > 0.5;
  float z = ortho ? 1.0 : -cam.z;
  // Depth for the occlusion tests: positive and growing with distance in either projection.
  float zd = ortho ? 1.0 + 100.0 * (clip.z / clip.w * 0.5 + 0.5) : -cam.z;
  mat3 Vrk = mat3(t1.x, t1.y, t1.z,
                  t1.y, t1.w, t2.x,
                  t1.z, t2.x, t2.y);
  vec2 focal = P.viewport.zw;
  mat3 J = ortho
    ? mat3(focal.x, 0.0, 0.0, 0.0, focal.y, 0.0, 0.0, 0.0, 0.0)
    : mat3(focal.x / z, 0.0, 0.0,
           0.0, focal.y / z, 0.0,
           focal.x * cam.x / (z * z), focal.y * cam.y / (z * z), 0.0);
  mat3 T = J * mat3(P.view[0].xyz, P.view[1].xyz, P.view[2].xyz);
  mat3 cov = T * Vrk * transpose(T);
"""

STROKE_VERT = COMMON + FETCH + r"""
float gaussianMix(float amount, float jitter, uint i, uint channel) {
  if (jitter <= 0.0) return amount;
  float r = float(hash(i ^ hash(channel * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu) / 16777216.0;
  return clamp(amount + (2.0 * r - 1.0) * jitter, 0.0, 1.0);
}
// Smooth value noise over colour space, 0-1: the same colour always gets the
// same value, and close colours close values.
float colourRnd(vec3 c, uint k) {
  vec3 q = c * 6.0, f = fract(q), w = f * f * (3.0 - 2.0 * f);
  ivec3 b = ivec3(floor(q)) + 64;
  float v = 0.0;
  for (int n = 0; n < 8; n++) {
    ivec3 o = ivec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
    uvec3 u = uvec3(b + o);
    float r = rnd(hash(u.x ^ hash(u.y ^ hash(u.z))), k);
    vec3 s = mix(1.0 - w, w, vec3(o));
    v += r * s.x * s.y * s.z;
  }
  return clamp(0.5 + (v - 0.5) * 1.8, 0.0, 1.0);
}
// How much of a point at depth z at this NDC position shows through in the
// Gaussian render: 1 minus the opacity in front of it, modelling the pixel's
// opacity as spread normally around its mean (inverse) depth. Also gives the
// Gaussian render's colour there (premultiplied, its opacity in a).
float visibleAt(vec2 ndc, float z, out vec4 colour) {
  vec2 uv = ndc * 0.5 + 0.5;
  colour = texture(uGauss, uv);
  vec4 m = texture(uDepth, uv);
  if (m.a < 0.01) return 1.0;
  float mean = m.r / m.a;
  float sd = sqrt(max(m.g / m.a - mean * mean, 0.0) + (0.003 * mean) * (0.003 * mean));
  float inFront = 1.0 / (1.0 + exp(-1.7 * (mean - 1.0 / z) / max(sd, 1e-9)));
  return 1.0 - min(m.a, 1.0) * inFront;
}
// ... and how much the render lets through: opacity within a couple of
// spreads of z is the surface the point itself is part of.
float shownAt(vec2 ndc, float z) {
  vec4 m = texture(uDepth, ndc * 0.5 + 0.5);
  if (m.a < 0.01) return 1.0;
  float mean = m.r / m.a;
  float sd = sqrt(max(m.g / m.a - mean * mean, 0.0) + (0.003 * mean) * (0.003 * mean));
  float inFront = 1.0 / (1.0 + exp(-1.7 * ((mean - 1.0 / z) / max(sd, 1e-9) - 2.0)));
  return 1.0 - min(m.a, 1.0) * inFront;
}
vec3 gaussColor(vec2 ndc) {
  vec4 g = texture(uGauss, ndc * 0.5 + 0.5);
  return g.rgb / max(g.a, 1e-3);
}
// Thinning: a splat enlarged to a stroke much bigger than itself is kept with
// probability ~ its own area / the stroke's, fading in past its threshold.
float thinFade(uint i, float ratio) {
  float thin = P.limits2.y;
  if (thin <= 0.0) return 1.0;
  return smoothstep(1.0, 1.5, ratio / max(rnd(i, 14u) * thin, 1e-6));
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
float response(float control, float pressure, vec3 sensors, int index) {
  if (control < 0.0) return max(0.0, 1.0 + float(index) / control);
  if (control == 1.0) return pressure;
  if (control == 2.0) return sensors.x;
  if (control == 3.0) return sensors.y;
  if (control == 4.0) return sensors.z;
  return 1.0;
}
float random01(uint h, uint k) {
  return float(hash(h ^ (k * 0x9e3779b9u)) & 65535u) / 65536.0;
}

struct Stroke {
  bool ok;
  vec2 centre;  // NDC
  vec2 axisX;   // half the stroke along it, NDC
  vec2 axisY;   // ... and across
  vec4 color;
  vec3 tint;
  int style;
  vec2 size;    // px
  float bend;
};
// The original projected ellipse, before the brush changes its pose.
struct Ellipse {
  vec4 shape;
  float position;
  vec2 majorAx;
  vec2 radii;
  float alpha;
};

void emit(inout Stroke s, Ellipse g, uint i, int slot, vec4 clip, vec2 alongPx, vec2 acrossPx,
          vec4 color, vec3 tint, int style, vec2 size, float bend) {
  vec2 k = 2.0 / P.viewport.xy;
  vec2 centre = clip.xy / clip.w;
  vec2 restAlong = alongPx;
  // Animation: every step, each stroke is redrawn a little differently, like
  // hand-drawn frames, always from the stroke's own pose (so strokes shake
  // in place, never drift). (Not the plain Gaussian splats.)
  vec3 boilPx = P.boilPx.xyz;
  if (style != 3 && (any(greaterThan(P.boil, vec4(0.0))) || any(greaterThan(P.boilColour.xyz, vec3(0.0))) || any(greaterThan(boilPx, vec3(0.0))))) {
    uint h = i ^ hash(uint(P.boilColour.w) * 0x632be5abu + 0x2545f491u);
    vec2 dirA = normalize(alongPx + vec2(1e-9, 0.0)), dirC = normalize(acrossPx + vec2(0.0, 1e-9));
    centre += (dirA * (rnd(h, 22u) * 2.0 - 1.0) + dirC * (rnd(h, 23u) * 2.0 - 1.0)) * (P.boil.y * size.y + boilPx.y) * k;
    float invRadius = 2.0 / max(max(size.x, size.y), 1e-5);
    float turn = rnd(h, 20u) * 2.0 - 1.0;
    float c, sn;
    if (boilPx.x > 0.0) {
      // A tip moving by d traces a chord d = 2r sin(angle/2).
      float halfSin = turn * min(0.5 * boilPx.x * invRadius, 0.70710678);
      c = 1.0 - 2.0 * halfSin * halfSin;
      sn = 2.0 * halfSin * sqrt(1.0 - halfSin * halfSin);
    } else {
      c = cos(turn * P.boil.x);
      sn = sin(turn * P.boil.x);
    }
    float scale = min(P.boil.z + boilPx.z * invRadius, 0.95);
    float grow = 1.0 + (rnd(h, 21u) * 2.0 - 1.0) * scale;
    alongPx = vec2(c * alongPx.x - sn * alongPx.y, sn * alongPx.x + c * alongPx.y) * grow;
    acrossPx = vec2(c * acrossPx.x - sn * acrossPx.y, sn * acrossPx.x + c * acrossPx.y) * grow;
    size *= grow;
    if (style != 4 && (style != 5 || P.jitter[slot].w > 0.0) && (style <= 8 || style == 12 || style == 15)) {
      bend = clamp(bend + (rnd(h, 24u) * 2.0 - 1.0) * 2.0 * P.boil.w, -2.5, 2.5);
    }
    if (any(greaterThan(P.boilColour.xyz, vec3(0.0)))) {
      vec3 shift = (vec3(rnd(h, 25u), rnd(h, 26u), rnd(h, 27u)) * 2.0 - 1.0) * P.boilColour.xyz;
      color.rgb = vary(color.rgb, shift);
      tint = vary(tint, shift);
    }
  }
  if (any(greaterThan(g.shape.xyz, vec3(0.0)))) {
    // Choose the nearer end of the ellipse from the resting stroke.
    vec2 target = dot(restAlong, g.majorAx) < 0.0 ? -g.majorAx : g.majorAx;
    vec2 dir = normalize(mix(alongPx * (2.0 / size.x), target, g.shape.z));
    size = mix(size, 2.0 * g.radii, g.shape.xy);
    alongPx = dir * (0.5 * size.x);
    acrossPx = vec2(-dir.y, dir.x) * (0.5 * size.y);
    // Undo fading for size limits and thinning as the stroke returns to its natural footprint.
    color.a = mix(color.a, g.alpha, min(g.shape.x, g.shape.y));
  }
  centre = mix(centre, clip.xy / clip.w, g.position);
  bend *= 1.0 - g.shape.w;
  if (color.a < 1.0 / 255.0) return;
  // Off screen only if the whole quad is (with room for padding, bend and ragged edges).
  vec2 ext = (size.y * abs(P.paint[slot].z) + abs(alongPx) * 1.6 + abs(acrossPx) * 3.5 + 4.0) * k;
  if (any(greaterThan(abs(centre) - ext, vec2(1.0)))) return;
  s.ok = true;
  s.centre = centre;
  s.axisX = alongPx * k;
  s.axisY = acrossPx * k;
  s.color = color;
  s.tint = tint;
  s.style = style;
  s.size = size;
  s.bend = bend;
}

void project(inout Stroke s, uint i, out int slotOut) {
  ivec2 tc = splatTexel(i);
  vec4 t0 = texelFetch(uSplats, tc, 0);
  vec4 t1 = texelFetch(uSplats, tc + ivec2(1, 0), 0);
  vec4 t2 = texelFetch(uSplats, tc + ivec2(2, 0), 0);
  vec4 col = texelFetch(uSplats, tc + ivec2(3, 0), 0);
  int meta = int(texelFetch(uMeta, ivec2(int(i & 4095u), int(i >> 12)), 0).r * 255.0 + 0.5);
  int style = meta & 15;
  int slot = meta >> 4;
  slotOut = slot;
  if (style == 14) return;
""" + PROJECT + r"""
  // Coarse cull on the centre; emit() culls on the stroke's full extent.
  float lim = 3.0 * clip.w;
  if (clip.w <= 0.0 || clip.z < -clip.w || clip.z > clip.w ||
      clip.x < -lim || clip.x > lim || clip.y < -lim || clip.y > lim) return;
  vec3 own = col.rgb;

  vec4 paint = P.paint[slot];
  vec4 jit = P.jitter[slot];
  vec4 sampling = P.fromGaussian[slot];
  float opacityMix = gaussianMix(sampling.y, sampling.w, i, 51u);
  float alpha = mix(min(pow(col.a, paint.y) * paint.x, 1.0), col.a, opacityMix);
  // Dissolve strokes approaching the near plane instead of cutting them.
  if (!ortho) alpha *= smoothstep(P.frame.y, P.frame.y * 5.0, -cam.z);
  if (alpha < 1.0 / 255.0) return;

  float a = cov[0][0] + 0.3;
  float b = cov[0][1];
  float d = cov[1][1] + 0.3;
""" + ELLIPSE + r"""
  // Colour from the Gaussian render. Overlapping transparent splats average
  // into one even colour there, but painted one by one as strokes, each
  // shows its own colour, as blotches. So each stroke takes (its brush's
  // sampleColor of) the colour the Gaussian render has where the splat
  // shows: its centre and 1 sigma out along both axes.
  bool occlude = P.frame.z > 0.5;
  if (occlude) {
    vec2 k = 2.0 / P.viewport.xy;
    vec2 c = clip.xy / clip.w;
    vec2 e1 = majorAx * sqrt(l1) * k;
    vec2 e2 = vec2(-majorAx.y, majorAx.x) * sqrt(l2) * k;
    float colorMix = gaussianMix(sampling.x, sampling.z, i, 50u);
    if (colorMix > 0.0) {
      vec4 g0, g1, g2, g3, g4;
      float v0 = visibleAt(c, zd, g0);
      float v1 = 0.6 * visibleAt(c + e1, zd, g1);
      float v2 = 0.6 * visibleAt(c - e1, zd, g2);
      float v3 = 0.6 * visibleAt(c + e2, zd, g3);
      float v4 = 0.6 * visibleAt(c - e2, zd, g4);
      vec4 g = (v0 + 0.25) * g0 + (v1 + 0.15) * g1 + (v2 + 0.15) * g2 + (v3 + 0.15) * g3 + (v4 + 0.15) * g4;
      col.rgb = mix(col.rgb, g.rgb / max(g.a, 1e-3), colorMix * smoothstep(0.0, 0.05, g.a));
    }
    // Occlusion: a stroke is as opaque as the Gaussian render shows its splat.
    if (P.frame.w > 0.5) {
      float seen = (2.0 * shownAt(c, zd) + shownAt(c + e1, zd) + shownAt(c - e1, zd) + shownAt(c + e2, zd) + shownAt(c - e2, zd)) / 6.0;
      alpha *= seen;
      if (alpha < 1.0 / 255.0) return;
    }
  }

  // The brush tip's tint.
  float tintAmount = mix(P.tint[slot].a, rnd(i, 42u), paint.w);
  col.rgb = mix(col.rgb, colorBlend(P.tint[slot].rgb, col.rgb), tintAmount);

  // Per-stroke colour variation (hue, saturation, value), plus a second,
  // slightly different tint that the fragment shader streaks through the
  // bristles like paint that wasn't fully mixed.
  float j = jit.z;
  bool byColour = P.limits2.z > 0.5;
  vec3 r6 = byColour ? vec3(colourRnd(own, 6u), colourRnd(own, 7u), colourRnd(own, 8u)) : vec3(rnd(i, 6u), rnd(i, 7u), rnd(i, 8u));
  vec3 r9 = byColour ? vec3(colourRnd(own, 9u), colourRnd(own, 11u), colourRnd(own, 12u)) : vec3(rnd(i, 9u), rnd(i, 11u), rnd(i, 12u));
  vec3 hsv = (r6 - 0.5) * vec3(0.9, 0.8, 0.5) * j;
  vec3 hsv2 = hsv + (r9 - 0.5) * vec3(0.6, 0.5, 0.3) * j;
  vec4 color = vec4(vary(col.rgb, hsv), alpha);
  vec3 tint = vary(col.rgb, hsv2);
  vec2 minorAx = vec2(-majorAx.y, majorAx.x);

  vec4 pos = P.gaussianPosition[slot];
  vec4 variation = P.gaussianJitter[slot];
  Ellipse g;
  g.shape = P.gaussianShape[slot];
  g.position = pos.x;
  g.radii = vec2(0.0);
  if (pos.y > 0.0 || any(greaterThan(variation, vec4(0.0)))) {
    // A single Shape jitter keeps the parts together until customised.
    uint separate = uint(pos.z);
    float extent = 1.0 + pos.z;
    g.shape.x = extent * gaussianMix(g.shape.x / extent, variation.x / extent, i, 52u);
    g.shape.y = extent * gaussianMix(g.shape.y / extent, variation.y / extent, i, 52u + separate);
    g.shape.z = gaussianMix(g.shape.z, variation.z, i, 52u + 2u * separate);
    g.shape.w = gaussianMix(g.shape.w, variation.w, i, 52u + 3u * separate);
    g.position = gaussianMix(g.position, pos.y, i, 52u + 4u * separate);
  }
  g.alpha = alpha;
  g.majorAx = majorAx;
  if (style == 3 || any(greaterThan(g.shape.xyz, vec3(0.0)))) {
    // Beyond 100% scale the Gaussian axis itself.
    g.radii = min(3.0 * sqrt(vec2(l1, l2)), vec2(1024.0)) * max(g.shape.xy, vec2(1.0));
    g.shape.xy = min(g.shape.xy, vec2(1.0));
  }
  if (style == 3 || all(greaterThanEqual(g.shape, vec4(1.0)))) {
    // Same three-sigma quad as the reference render.
    if (style == 3) { color = vec4(col.rgb, col.a); tint = col.rgb; }
    emit(s, g, i, slot, clip, g.radii.x * majorAx, g.radii.y * minorAx, color, tint, style, 2.0 * g.radii, 0.0);
    return;
  }

  float minWidth = P.limits.x, maxWidth = P.limits.y, minAspect = P.limits.z, maxLength = P.limits.w;
  vec4 tip = P.tip[slot];
  if (style == 4) {
    // Watercolour splotch: the splat's own ellipse, spread a little wider.
    float spread = tip.x * 1.15 * exp2(jit.x * (rnd(i, 4u) * 2.0 - 1.0) * 0.5);
    float wa = tip.z + (rnd(i, 3u) * 2.0 - 1.0) * jit.y;
    majorAx = vec2(cos(wa) * majorAx.x - sin(wa) * majorAx.y, sin(wa) * majorAx.x + cos(wa) * majorAx.y);
    minorAx = vec2(-majorAx.y, majorAx.x);
    float r1 = 2.0 * sqrt(l1) * spread * (tip.y / 1.1);
    float r2 = 2.0 * sqrt(l2) * spread;
    float over = 2.0 * r1 / maxWidth;
    if (over > 1.0) { alpha /= over * over; r1 /= over; r2 /= over; }
    float natural = r1 * r2;
    r1 = max(r1, minWidth);
    r2 = max(r2, minWidth);
    alpha *= thinFade(i, natural / (r1 * r2));
    color.a = alpha;
    emit(s, g, i, slot, clip, r1 * majorAx, r2 * minorAx, color, tint, 4, vec2(2.0 * r1, 2.0 * r2), 0.0);
    return;
  }

  // Round splats have no stable major axis, so they get a fixed random
  // world-space direction that stays put as the camera moves.
  vec3 rw = vec3(rnd(i, 0u), rnd(i, 1u), rnd(i, 2u)) * 2.0 - 1.0;
  vec2 rd = (T * rw).xy;
  rd = dot(rd, rd) > 1e-12 ? normalize(rd) : vec2(1.0, 0.0);
  if (dot(rd, majorAx) < 0.0) majorAx = -majorAx;
  float aniso = smoothstep(1.15, 1.8, sqrt(l1 / l2));
  vec2 dir = normalize(mix(rd, majorAx, aniso));

  // The crosshatch brush lays round splats' strokes at 45 degrees on screen.
  vec2 hatchDir = vec2(0.70710678);
  if (dot(hatchDir, dir) < 0.0) hatchDir = -hatchDir;

  // The brush tip's angle: turned from the splat's direction, or set on
  // screen, or by the lock a blend of the two directions.
  float lock = tip.w;
  bool onScreen = lock > 0.999;
  vec2 fixedDir = vec2(cos(tip.z), sin(tip.z));
  dir = vec2(cos(tip.z) * dir.x - sin(tip.z) * dir.y, sin(tip.z) * dir.x + cos(tip.z) * dir.y);
  if (lock > 0.0) dir = normalize(mix(dir, fixedDir, lock) + vec2(1e-6, 0.0));

  float ang = (rnd(i, 3u) * 2.0 - 1.0) * jit.y;
  dir = vec2(cos(ang) * dir.x - sin(ang) * dir.y, sin(ang) * dir.x + cos(ang) * dir.y);
  vec2 perp = vec2(-dir.y, dir.x);

  // Splat extent along and across the stroke direction (2 sigma).
  vec2 Sdir = vec2(a * dir.x + b * dir.y, b * dir.x + d * dir.y);
  vec2 Sperp = vec2(a * perp.x + b * perp.y, b * perp.x + d * perp.y);
  float sAlong = 2.0 * sqrt(max(dot(dir, Sdir), 0.0));
  float sAcross = 2.0 * sqrt(max(dot(perp, Sperp), 0.0)) * tip.x;
  sAlong *= tip.y;

  float sizeJitter = exp2(jit.x * (rnd(i, 4u) * 2.0 - 1.0));

  if (style >= 5) {
    // Scanned brushes and pencils: the scan stretched straight over the
    // splat's 2 sigma ellipse. Strokes past the size limits shrink (keeping
    // their shape) and fade; ones below the minimum width grow to it and
    // fade by as much.
    vec2 sd = dir;
    float hw = sAcross * sizeJitter;
    float hl = sAlong;
    if (style == 5) {
      // Start with a round point at Shape 0. emit() blends each axis toward the projected splat.
      float radius = min(2.0 * sqrt(l2), 0.5 * P.limits2.x) * sizeJitter;
      hl = radius * (tip.y / 1.1);
      hw = radius * tip.x;
    } else if (style == 11 && aniso < 0.5) {
      // Crosshatch on a round splat: laid at 45 degrees, the same way across the picture.
      sd = onScreen ? dir : vec2(cos(tip.z) * hatchDir.x - sin(tip.z) * hatchDir.y, sin(tip.z) * hatchDir.x + cos(tip.z) * hatchDir.y);
      vec2 sp = vec2(-sd.y, sd.x);
      hl = 2.0 * sqrt(max(dot(sd, vec2(a * sd.x + b * sd.y, b * sd.x + d * sd.y)), 0.0)) * tip.y;
      hw = 2.0 * sqrt(max(dot(sp, vec2(a * sp.x + b * sp.y, b * sp.x + d * sp.y)), 0.0)) * sizeJitter * tip.x;
    }
    float over = max(2.0 * hw / maxWidth, 2.0 * hl / maxLength);
    if (over > 1.0) { alpha /= over * over; hw /= over; hl /= over; }
    float natural = max(hw * hl, 0.01);
    hw = max(hw, 0.5 * minWidth);
    hl = max(hl, 0.5 * minWidth);
    alpha *= thinFade(i, natural / (hw * hl));
    float bend = style <= 8 || style == 12 || style == 15 ? clamp(jit.w * (rnd(i, 5u) * 2.0 - 1.0) * 0.25 * hl / hw, -1.0, 1.0) : 0.0;
    color.a = alpha;
    emit(s, g, i, slot, clip, hl * sd, hw * vec2(-sd.y, sd.x), color, tint, style, vec2(2.0 * hl, 2.0 * hw), bend);
    return;
  }

  float w = 2.0 * sAcross * sizeJitter;
  int sizeCount = int(P.limits2.w + 0.5);
  if (sizeCount > 0) {
    // The brush set (ascending): the nearest size, in log space, easing from
    // one to the next over the middle of the way between them.
    float lw = log(w);
    float lo = log(P.sizes[0].x);
    float snapped = lo;
    for (int n = 1; n < 8; n++) {
      if (n >= sizeCount) break;
      float hi = log(P.sizes[n >> 2][n & 3]);
      snapped = mix(snapped, hi, smoothstep(0.35, 0.65, (lw - lo) / max(hi - lo, 1e-5)));
      lo = hi;
    }
    w = exp(snapped);
  }
  w = clamp(w, minWidth, maxWidth);

  // Splats far larger on screen than the biggest allowed stroke (typically
  // faint floaters right in front of the camera) fade out.
  float over = max(2.0 * sAcross / maxWidth, 2.0 * sAlong / maxLength);
  if (over > 1.0) alpha /= over * over;

  float halfW = 0.5 * w;
  float halfL = max(sAlong, halfW * minAspect);
  halfL = max(min(halfL, 0.5 * maxLength), halfW);

  // A stroke much longer than its splat stops short of a colour change.
  if (occlude) {
    vec2 c = clip.xy / clip.w;
    vec2 end = dir * halfL * (2.0 / P.viewport.xy);
    vec3 mid3 = gaussColor(c);
    float change = max(distance(gaussColor(c + end), mid3), distance(gaussColor(c - end), mid3));
    float ownLength = max(sAlong, halfW);
    halfL = mix(halfL, min(halfL, ownLength), smoothstep(0.1, 0.25, change));
  }

  float natural = max(2.0 * sAcross, 0.3) * max(2.0 * sAlong, 0.3);
  alpha *= thinFade(i, natural / (w * 2.0 * halfL));

  // Bend is relative to the stroke length, expressed in half-widths.
  float bend = clamp(jit.w * (rnd(i, 5u) * 2.0 - 1.0) * 0.25 * halfL / halfW, -2.5, 2.5);
  color.a = alpha;
  emit(s, g, i, slot, clip, halfL * dir, halfW * perp, color, tint, style, vec2(2.0 * halfL, w), bend);
}

void main() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  vUV = vec2(0.0);
  vColor = vec4(0.0); vTint = vec3(0.0); vSize = vec2(1.0); vSeed = 0.0; vBend = 0.0;
  vStyle = 14; vSlot = 0; vWhole = 0.0; vFalloff = 0.0; vLayer = vec2(0.0); vLod = vec2(0.0);
  vTexture = vec4(0.0); vDabOffset = vec4(0.0); vStrokePattern = vec2(0.0);

  uint aIndex = orderAt(gl_InstanceID);
  Stroke s;
  s.ok = false;
  int brushSlot = 0;
  project(s, aIndex, brushSlot);
  if (!s.ok) return;

  int style = s.style;
  vec2 size = s.size;
  float bend = s.bend;
  vec2 centre = s.centre, axisX = s.axisX, axisY = s.axisY;
  vec4 sampling = P.fromGaussian[brushSlot];
  vFalloff = gaussianMix(sampling.y, sampling.w, aIndex, 51u);
  float roughness = P.paintA[brushSlot].z;
  float seed = float(hash(aIndex ^ hash(10u * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu) / 16777216.0;
  uint h = uint(seed * 16777216.0);

  // The tip's own dynamics (one dab a splat): scatter, roundness, flips, flow and colour.
  vec4 dab = P.dab[brushSlot];
  vec4 colour = s.color;
  vec3 tint = s.tint;
  vec2 offset = vec2(0.0);
  vec2 originalSize = size;
  float depthFactor = 1.0;
  vec2 signs = vec2(1.0);
  vec2 viewport = P.viewport.xy;
  if (style != 3) {
    vec4 controls = P.control[brushSlot], pose = P.pose[brushSlot], inputs = P.dabControl[brushSlot];
    float pressure = pose.x >= 0.0 ? pose.x : colour.a;
    vec3 sensors = vec3(pose.yz, inputs.w);
    if (dab.z != 0.0) {
      vec2 delta = vec2(random01(h, 2u), random01(h, 3u)) * 2.0 - 1.0;
      if (dab.z > 0.0) delta.x = 0.0;
      offset += delta * abs(dab.z) * size.y * response(inputs.y, pressure, sensors, 0);
    }
    centre += 2.0 * (axisX * offset.x / originalSize.x + axisY * offset.y / originalSize.y);
    // Rotate the individual tip in pixels, keeping the path of the stroke.
    if (inputs.x != 0.0) {
      float turn = 6.2831853 * (1.0 - response(inputs.x, pressure, sensors, 0));
      float c = cos(turn), sn = sin(turn);
      vec2 ax = axisX * viewport, ay = axisY * viewport;
      axisX = vec2(c * ax.x - sn * ax.y, sn * ax.x + c * ax.y) / viewport;
      axisY = vec2(c * ay.x - sn * ay.y, sn * ay.x + c * ay.y) / viewport;
    }
    vec4 dynamics = P.shapeDynamics[brushSlot];
    size *= max(0.01, mix(dynamics.w, 1.0, response(controls.x, pressure, sensors, 0)));
    float roundness = dynamics.x * mix(dynamics.z, 1.0, response(controls.y, pressure, sensors, 0));
    depthFactor = response(P.depthRange[brushSlot].w, pressure, sensors, 0);
    if (dynamics.y > 0.0) roundness *= max(dynamics.z, 1.0 - dynamics.y * random01(h, 4u));
    size.y *= max(roundness, 0.01);
    vec4 flip = P.flip[brushSlot];
    signs = (1.0 - 2.0 * flip.xy) * (1.0 - 2.0 * flip.zw * step(vec2(0.5), vec2(random01(h, 5u), random01(h, 6u))));
    axisX *= signs.x * size.x / originalSize.x;
    axisY *= signs.y * size.y / originalSize.y;
    vec4 transfer = P.transfer[brushSlot];
    float flow = transfer.x * (1.0 - transfer.y * random01(h, 7u));
    flow *= mix(P.finish[brushSlot].w, 1.0, response(controls.w, pressure, sensors, 0));
    float opacity = 1.0 - transfer.z * random01(h, 8u);
    opacity *= mix(transfer.w, 1.0, response(controls.z, pressure, sensors, 0));
    if (P.finish[brushSlot].z > 0.5) flow = 1.0 - pow(1.0 - flow * colour.a, 2.0);
    colour.a *= flow * opacity;
    vec4 cd = P.colorDynamics[brushSlot];
    if (any(notEqual(cd, vec4(0.0)))) {
      vec3 variation = cd.xyz * (vec3(random01(h, 9u), random01(h, 10u), random01(h, 11u)) * 2.0 - 1.0);
      variation.y += cd.w;
      colour.rgb = vary(colour.rgb, variation);
      tint = vary(tint, variation);
    }
  }
  vDabOffset = vec4(offset, signs);
  vStrokePattern = vec2(seed, depthFactor);

  // Quad padding: room for bends, ragged edges and anti-aliasing.
  vec2 pad;
  if (style == 3) pad = vec2(1.0);
  else if (style == 4) pad = vec2(1.0 + roughness * 0.39 + 2.0 / size.y);
  else if (style >= 5) pad = vec2(1.0, 1.0 + abs(bend) * 0.7);
  else pad = vec2(1.0 + 1.5 / size.x, 1.0 + abs(bend) * 0.7 + roughness * 0.45 + 1.5 / size.y);
  gl_Position = vec4(centre + aCorner.x * pad.x * axisX + aCorner.y * pad.y * axisY, 0.0, 1.0);
  vUV = style == 3 ? aCorner * 3.0 : aCorner * pad;
  vColor = colour;
  vTint = tint;
  vSize = size;
  vSeed = seed;
  vBend = bend;
  vStyle = style;
  vSlot = brushSlot;
  // Halftone, small: the whole stroke or nothing, by its opacity against a
  // number of its own, faded over a range of opacity so it never blinks.
  float hu = float(hash(h ^ 0x68e31da4u) & 0xffffu) / 65536.0;
  vWhole = smoothstep(hu - 0.12, hu + 0.12, vColor.a);

  // The scan layers this stroke draws, and how coarse a copy of them it reads.
  vec2 setOf = vec2(0.0, 1.0);
  vec2 scanSize = vec2(384.0, 96.0);
  if (style == 6) setOf = P.sets[0].xy;
  else if (style == 7) setOf = P.sets[0].zw;
  else if (style == 8) setOf = P.sets[1].xy;
  else if (style == 9) { setOf = P.sets[1].zw; scanSize = vec2(192.0); }
  else if (style == 10) { setOf = P.sets[2].xy; scanSize = vec2(192.0); }
  else if (style == 5) setOf = P.sets[3].xy;
  else if (style == 11 || style == 12) setOf = P.sets[3].zw;
  else if (style == 15) scanSize = vec2(160.0);
  uint setCount = uint(max(setOf.y, 1.0));
  vLayer = vec2(setOf.x + float(h % setCount), setOf.x + float((h * 747796405u + 2891336453u) % setCount));
  vLod.x = log2(max(max(scanSize.x / max(size.x, 1e-3), scanSize.y / max(size.y, 1e-3)), 1.0));

  // The texture stage's values that hold over the whole stroke: the texture's
  // angle, from the stroke or from the screen, its pitch and its change per pixel.
  vec4 ta = P.textureA[brushSlot];
  float angle = ta.w;
  vec2 ax = axisX * viewport, ay = axisY * viewport;
  float det = ax.x * ay.y - ay.x * ax.y;
  float sdet = det < 0.0 ? -1.0 : 1.0;
  if (P.textureB[brushSlot].y > 0.5) angle -= atan(-ay.x * sdet, ay.y * sdet);
  float pitch = max(ta.z * size.y, 3.0);
  // Strokes too small for the texture (under ~2.5 cells across) take it as a whole.
  float sizeFade = ta.x == 6.0 || ta.z > 0.4 ? smoothstep(1.0, 3.0, size.y) : smoothstep(2.0 * pitch, 3.0 * pitch, size.y);
  float co = cos(angle), si = sin(angle);
  // vUV over the quad is an affine map of the screen, so its change per
  // pixel is the inverse of the quad's axes in pixels (per unit of vUV).
  float uvPx = style == 3 ? 1.0 / 3.0 : 1.0;
  vec2 m0 = ax * uvPx, m1 = ay * uvPx;
  float mdet = m0.x * m1.y - m1.x * m0.y;
  mdet = abs(mdet) < 1e-12 ? 1e-12 : mdet;
  vec2 inv0 = vec2(m1.y, -m0.y) / mdet, inv1 = vec2(-m1.x, m0.x) / mdet;
  vec2 toP = size * (style == 3 ? 1.0 / 6.0 : 0.5);
  vec2 px = inv0 * toP, py = inv1 * toP;
  vec2 qx = vec2(co * px.x + si * px.y, -si * px.x + co * px.y) / pitch;
  vec2 qy = vec2(co * py.x + si * py.y, -si * py.x + co * py.y) / pitch;
  int kind = int(ta.x + 0.5);
  float texels = max(length(qx), length(qy)) * (kind == 4 ? 512.0 / 16.0 : kind == 5 ? 256.0 / 40.0 : 2.0);
  vTexture = vec4(co / pitch, si / pitch, sizeFade, 0.5 * smoothstep(0.75, 2.5, texels));
  vLod.y = log2(max(texels, 1.0));
}
"""

STROKE_FRAG = COMMON + r"""
#define LEVELS 6.0
// A scan read from the copy as coarse as the stroke is small (see painter.py:
// each layer's copies follow it, `count` layers apart).
float longInk(vec2 uv, float layer, float lod) {
  float l = clamp(lod, 0.0, LEVELS - 1.0), l0 = floor(l), f = l - l0;
  float a = texture(uLong, vec3(uv, layer + l0 * P.sets[2].z)).r;
  if (f > 0.02) a = mix(a, texture(uLong, vec3(uv, layer + min(l0 + 1.0, LEVELS - 1.0) * P.sets[2].z)).r, f);
  return a;
}
float roundInk(vec2 uv, float layer, float lod) {
  float l = clamp(lod, 0.0, LEVELS - 1.0), l0 = floor(l), f = l - l0;
  float a = texture(uRound, vec3(uv, layer + l0 * P.sets[2].w)).r;
  if (f > 0.02) a = mix(a, texture(uRound, vec3(uv, layer + min(l0 + 1.0, LEVELS - 1.0) * P.sets[2].w)).r, f);
  return a;
}
float pencilScan(vec2 uv, float layer, float lod) {
  float count = P.sets[3].x + P.sets[3].y + P.sets[3].w;
  float l = clamp(lod, 0.0, LEVELS - 1.0), l0 = floor(l), f = l - l0;
  float a = texture(uPencil, vec3(uv, layer + l0 * count)).r;
  if (f > 0.02) a = mix(a, texture(uPencil, vec3(uv, layer + min(l0 + 1.0, LEVELS - 1.0) * count)).r, f);
  return a;
}
float maskScan(vec2 uv, float layer, float lod) {
  float l = clamp(lod, 0.0, LEVELS - 1.0), l0 = floor(l), f = l - l0;
  float a = texture(uMasks, vec3(uv, layer + l0 * 8.0)).r;
  if (f > 0.02) a = mix(a, texture(uMasks, vec3(uv, layer + min(l0 + 1.0, LEVELS - 1.0) * 8.0)).r, f);
  return a;
}
float charcoalMap(vec2 uv, float lod) {
  float l = clamp(lod, 0.0, LEVELS - 1.0), l0 = floor(l), f = l - l0;
  float a = texture(uCharcoal, vec3(uv, l0)).r;
  if (f > 0.02) a = mix(a, texture(uCharcoal, vec3(uv, min(l0 + 1.0, LEVELS - 1.0))).r, f);
  return a;
}
float grainMap(vec2 uv, float lod) {
  float l = clamp(lod, 0.0, LEVELS - 1.0), l0 = floor(l), f = l - l0;
  float a = texture(uGrain, vec3(uv, l0)).r;
  if (f > 0.02) a = mix(a, texture(uGrain, vec3(uv, min(l0 + 1.0, LEVELS - 1.0))).r, f);
  return a;
}

// Value noise with smoothstep interpolation from one lookup into a 256 by
// 256 table of random values (hardware-filtered at the smoothed coordinate).
float n2(vec2 q) {
  vec2 i = floor(q), f = fract(q);
  return texture(uNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 256.0).r;
}
float vnoise(float x) { return n2(vec2(x, 17.0)); }
float coverage(float dPx, float soft) { return 1.0 - smoothstep(-soft - 0.5, 0.5, dPx); }
// 1 inside the scan's square (uv within 1 either way), fading out just past it.
float outsideFade(vec2 uv) {
  vec2 o = max(abs(uv) - 1.0, 0.0) * vSize * 0.5;
  return 1.0 - smoothstep(0.0, 1.0, max(o.x, o.y));
}

// Transparent wash with a wobbly outline, pigment pooled at the edge, soft
// blooms inside and granulation from the paper.
vec4 watercolor(float roughness, float softness, float wash, float rim0, bool detail) {
  vec2 q = vUV;
  float seed = vSeed * 157.0;
  float d = length(q);
  float px = 2.0 / max(vSize.y, 1.0);
  if (d > 1.0 + 0.39 * roughness + px) discard;
  vec2 dir = d > 1e-4 ? q / d : vec2(1.0, 0.0);
  float edgeR = 1.0 + roughness * 0.55 * (n2(dir * 1.6 + seed) - 0.5)
                    + roughness * 0.22 * (n2(dir * 4.5 + seed * 1.9) - 0.5);
  float feather = px + 0.3 + softness * 0.3;
  float inside = 1.0 - smoothstep(edgeR - feather, edgeR + px, d);
  if (inside <= 0.0) discard;
  if (!detail) {
    float a = vColor.a * inside;
    if (a < 1.0 / 255.0) discard;
    return vec4(vColor.rgb * a, a);
  }
  float rim = smoothstep(edgeR - feather - 0.15, edgeR - feather * 0.4, d) * inside * rim0;
  float bloom = n2(q * 1.8 + seed * 3.0);
  float gran = n2(gl_FragCoord.xy * 0.45 + seed);
  float w = wash * (0.7 + 0.45 * bloom) * (0.85 + 0.3 * gran);
  float a = vColor.a * inside * min(w + rim * wash * 0.8, 1.0);
  if (a < 1.0 / 255.0) discard;
  vec3 rgb = mix(vColor.rgb, vTint, smoothstep(0.3, 0.8, bloom)) * (1.0 - 0.25 * rim);
  return vec4(clamp(rgb, 0.0, 1.0) * a, a);
}

// A scanned brush stroke (opacity and all, from the scan), picked and
// mirrored per splat, drawn in the stroke's own coordinates.
vec4 scanned() {
  float u = vUV.x;
  float v = vUV.y - vBend * (u * u - 0.3333);
  uint h = uint(vSeed * 16777216.0);
  vec2 uv = vec2((h & 0x100000u) != 0u ? -u : u, (h & 0x200000u) != 0u ? -v : v) * 0.5 + 0.5;
  float ink = vStyle >= 9 ? roundInk(uv, vLayer.x, vLod.x) : longInk(uv, vLayer.x, vLod.x);
  ink *= outsideFade(vec2(u, v));
  float a = vColor.a * ink;
  if (a < 1.0 / 255.0) discard;
  return vec4(vColor.rgb * a, a);
}

// The pencil head deposits a round, grainy dab in the splat's colour.
// Scratch and crosshatch use scanned bundles of strokes.
float pencilInk(vec2 uv, float layer, uint h) {
  float fade = outsideFade(uv);
  uv = vec2((h & 0x100000u) != 0u ? -uv.x : uv.x, (h & 0x200000u) != 0u ? -uv.y : uv.y);
  return pencilScan(uv * 0.5 + 0.5, layer, vLod.x) * fade;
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
  float a = vColor.a * ink;
  if (a < 1.0 / 255.0) discard;
  return vec4(vColor.rgb * a, a);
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
  int cut = int(P.textureB[vSlot].z + 0.5);  // 1 circle, 2 square, 3 cluster, 4 blob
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
    float r = length(uv);
    float grain = n2(uv * 2.2 + vSeed * 97.0) + 0.5 * n2(uv * 6.0 + vSeed * 53.0) - 0.75;
    a *= clamp((1.0 - smoothstep(0.15, 1.0, r)) * (1.0 + 0.9 * grain), 0.0, 1.0);
  }
  float edge = fwidth(f);
  float alpha = a * clamp(-f / max(edge, 1e-5) + 0.5, 0.0, 1.0);
  if (alpha < 1.0 / 255.0) discard;
  return vec4(vColor.rgb * alpha, alpha);
}

// For heads the white channel means paint. Stored rows run down, stroke coordinates run up.
float stampMask(vec2 uv, float layer, float hardness, float lod) {
  if (layer < 0.0) {
    float r = length(uv);
    float aa = 0.5 * fwidth(r);
    return 1.0 - smoothstep(hardness - max(aa, 0.001), 1.0 + aa, r);
  }
  vec2 st = uv * vec2(0.5, -0.5) + 0.5;
  vec2 border = min(vec2(0.49), max(fwidth(st), vec2(0.5 / 512.0)));
  float m = maskScan(clamp(st, border, 1.0 - border), layer, lod);
  return m * outsideFade(uv);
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

// The second tip of a dual brush, as coverage at q (in its own half-sizes).
float secondMask(vec2 q, vec4 d, vec4 tip, uint h, float lod) {
  int style = int(d.x);
  if (style == 15) return stampMask(q, d.y, tip.z, lod);
  if (style >= 5 && style <= 12) {
    vec2 uv = q * 0.5 + 0.5;
    float ink;
    if (style == 5) ink = pencilScan(uv, P.sets[3].x + float(h % uint(max(P.sets[3].y, 1.0))), lod);
    else if (style >= 11) ink = pencilScan(uv, P.sets[3].z + float(h % uint(max(P.sets[3].w, 1.0))), lod);
    else {
      vec2 setOf = style == 6 ? P.sets[0].xy : style == 7 ? P.sets[0].zw : style == 8 ? P.sets[1].xy : style == 9 ? P.sets[1].zw : P.sets[2].xy;
      float layer = setOf.x + float(h % uint(max(setOf.y, 1.0)));
      ink = style >= 9 ? roundInk(uv, layer, lod) : longInk(uv, layer, lod);
    }
    return ink * outsideFade(q);
  }
  if (style == 13 && tip.w == 4.0) return 1.0 - smoothstep(0.15, 1.0, length(q));
  if (style == 13 && tip.w == 3.0) return 1.0 - smoothstep(-0.02, 0.02, clusterDistance(q, h));
  if (style == 4) return 1.0 - smoothstep(0.55, 1.0, length(q));
  if (style == 2) q.y /= max(0.06, 0.55 - q.x * 0.45);
  float r = style == 0 || (style == 13 && tip.w == 2.0) ? max(abs(q.x), abs(q.y)) : length(q);
  float aa = max(fwidth(r), 0.01);
  return 1.0 - smoothstep(0.96 - aa, 0.96 + aa, r);
}

vec4 dualBrush(vec4 col) {
  vec4 d = P.dual[vSlot];
  if (d.w == 0.0) return col;
  vec4 dab = P.dualDab[vSlot], tip = P.dualTip[vSlot];
  float c = cos(tip.x), s = sin(tip.x);
  vec2 q = vec2(c * vUV.x + s * vUV.y, -s * vUV.x + c * vUV.y) / d.w;
  if (dab.w > 0.5) q.x = -q.x;
  q.y /= tip.y;
  int style = int(d.x);
  vec2 scanSize = style == 15 ? vec2(160.0) : style == 9 || style == 10 ? vec2(192.0) : vec2(384.0, 96.0);
  float lod = log2(max(max(scanSize.x / max(vSize.x * d.w, 1e-3), scanSize.y / max(vSize.y * d.w * tip.y, 1e-3)), 1.0));
  float ink = 0.0;
  // Repeat at each spacing interval: the nearest mark and its neighbours.
  float centre = dab.x > 0.0 ? floor(q.x / (2.0 * dab.x) + 0.5) : 0.0;
  int reach = dab.x > 0.0 && dab.x < 1.0 ? 1 : 0;
  for (int k = -reach; k <= reach; k++) {
    float cell = centre + float(k);
    for (int j = 0; j < int(dab.y); j++) {
      uint h = hash(uint(vSeed * 16777216.0) ^ uint(int(cell) * 37 + j));
      vec2 at = q - vec2(cell * 2.0 * dab.x, 0.0);
      vec2 scatter = vec2(float(h & 255u), float((h >> 8) & 255u)) / 127.5 - 1.0;
      if (dab.z >= 0.0) scatter.x = 0.0;
      float m = secondMask(at - scatter * abs(dab.z) * 2.0, d, tip, h, lod);
      ink += (1.0 - ink) * m;
    }
  }
  float a = maskBlend(col.a, ink, int(d.z));
  return col * (a / max(col.a, 1e-6));
}

// Each brush's texture, like Photoshop's brush Texture: a threshold map laid
// in the stroke's own coordinates, its pitch a share of the stroke's width,
// combined with the brush's coverage by a mode (halftone, and, subtract,
// multiply and the mask blends). q is in pitches.
float textureAt(vec2 q, int kind) {
  // Charcoal: a tile spans 16 pitches. Noise: about six grains a pitch.
  if (kind == 4) return charcoalMap(q / 16.0, vLod.y);
  if (kind == 5) return grainMap(q / 40.0, vLod.y);
  vec2 c = fract(q) - 0.5;
  if (kind == 2) return (2.0 * max(abs(c.x), abs(c.y))) * (2.0 * max(abs(c.x), abs(c.y)));  // squares
  if (kind == 3) return 2.0 * abs(c.y);  // lines
  return 0.5 - 0.25 * (cos(6.2831853 * q.x) + cos(6.2831853 * q.y));  // round dots
}
vec4 textured(vec4 col) {
  vec4 pa = P.textureA[vSlot], pb = P.textureB[vSlot];
  int kind = int(pa.x + 0.5);
  if (kind == 0 || col.a <= 0.0) return col;
  int mode = int(pa.y + 0.5);
  float depth = pb.x;
  vec4 pattern = P.pattern[vSlot];
  if (pattern.w > 0.5) {
    vec2 range = P.depthRange[vSlot].xy;
    float factor = (1.0 - range.y * fract(vSeed * 23.13)) * vStrokePattern.y;
    depth = mix(min(depth, range.x), depth, factor);
  }
  // Pixels in the stroke's own frame, turned to the texture's angle.
  vec2 q0 = vUV * vSize * (vStyle == 3 ? 1.0 / 6.0 : 0.5);
  float a = col.a;
  vec3 rgb = col.rgb / a;
  float patternSeed = vSeed;
  if (pattern.w < 0.5) {
    q0 = q0 * vDabOffset.zw + vDabOffset.xy;
    patternSeed = vStrokePattern.x;
  }
  // Scanned maps start at a place of the stroke's own, so neighbours differ.
  vec2 start = kind >= 4 ? vec2(fract(patternSeed * 7.31), fract(patternSeed * 3.17)) * 128.0 : vec2(0.0);
  float c = vTexture.x, s = vTexture.y;  // over the pitch
  vec2 q = vec2(c * q0.x + s * q0.y, -s * q0.x + c * q0.y) + start;
  float big = vTexture.z, soft = vTexture.w;
  float t = textureAt(q, kind);
  if (pattern.x > 0.5) t = 1.0 - t;
  if (pattern.y != 0.0 || pattern.z != 0.0) t = clamp((t - 0.5) * exp2(3.0 * pattern.z) + 0.5 - pattern.y, 0.0, 1.0);
  float alpha = a;
  if (mode == 0) {
    // Small: the whole stroke or nothing (see vWhole).
    float whole = vWhole * clamp((a - 0.5 * vColor.a) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0);
    float d = a * 1.004 - t;
    float tex = clamp(d / max(max(fwidth(d), soft), 1e-4) + 0.5, 0.0, 1.0);
    alpha = mix(whole, mix(tex, a, 2.0 * soft), big);
  } else if (mode == 3) {
    alpha = a * (1.0 - depth * mix(0.5, mix(t, 0.5, 2.0 * soft), big));
  } else if (mode > 3) {
    alpha = mix(a, maskBlend(a, 1.0 - t, mode), depth);
  } else {
    float d = depth - t;
    float mark = mix(depth, mix(clamp(d / max(max(fwidth(d), soft), 1e-4) + 0.5, 0.0, 1.0), depth, 2.0 * soft), big);
    alpha = a * (mode == 1 ? mark : 1.0 - mark);
  }
  if (alpha < 1.0 / 255.0) discard;
  return vec4(rgb * alpha, alpha);
}

// The brush itself: its colour, premultiplied by its coverage.
vec4 brushPaint() {
  vec4 pa = P.paintA[vSlot], pb = P.paintB[vSlot];
  float bristles = pa.x, bristleDensity = pa.y, roughness = pa.z, dryness = pa.w;
  float impasto = pb.x, softness = pb.y;
  bool detail = P.detail[vSlot >> 2][vSlot & 3] > 0.5;
  if (vStyle == 15) {
    vec2 uv = vUV;
    uv.y -= vBend * (uv.x * uv.x - 0.3333);
    float a = vColor.a * stampMask(uv, P.head[vSlot].x, P.head[vSlot].y, vLod.x);
    if (a < 1.0 / 255.0) discard;
    return vec4(vColor.rgb * a, a);
  }
  if (vStyle == 3) {
    float g = vColor.a * exp(-0.5 * dot(vUV, vUV));
    if (g < 1.0 / 255.0) discard;
    return vec4(vColor.rgb * g, g);
  }
  if (vStyle == 4) return watercolor(roughness, softness, pb.z, pb.w, detail);
  if (vStyle == 13) return cutout();
  if (vStyle == 5 || vStyle >= 11) return pencil();
  if (vStyle >= 6) return scanned();

  float lenPx = vSize.x;
  float widPx = vSize.y;
  float seed = vSeed * 157.0;

  float u = vUV.x;                                   // -1 start .. 1 end
  float v = vUV.y - vBend * (u * u - 0.3333);        // across, in half-widths
  float t = u * 0.5 + 0.5;

  // Quick reject of the quad's padding before any noise.
  if (abs(u) * lenPx > lenPx + 1.0 || (abs(v) - 1.0 - 0.45 * roughness) * widPx > 1.0) discard;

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
  float hw = max(prof * (1.0 + roughness * edgeN * 0.6), 0.0);
  float endN = vnoise(v * widPx * 0.18 + seed * 2.3);
  float endLimit = 1.0 - roughness * 0.2 * endN;

  float soft = softness * widPx * 0.5;
  float dSide = (abs(v) - hw) * widPx * 0.5;
  float dEnd = (abs(u) - endLimit) * lenPx * 0.5;
  float shape = coverage(dSide, soft) * coverage(dEnd, soft * 0.5);
  if (shape <= 0.0) discard;

  // Bristles, dry brush, relief and unmixed tint only show on strokes a few pixels wide.
  float bristleVis = bristles * smoothstep(2.5, 8.0, widPx);
  float dryVis = smoothstep(1.5, 5.0, widPx) * step(0.001, dryness);
  float streak = 1.0, load = 1.0, shade = 1.0;
  vec3 rgb = vColor.rgb;
  if (detail && (bristleVis > 0.0 || dryVis > 0.0 || widPx > 2.0)) {
    // Bristle streaks run along the stroke.
    float nb = max(2.0, widPx * bristleDensity);
    float across = v * 0.5 * nb;
    float br = 0.65 * vnoise(across + seed * 3.1 + u * 0.4)
             + 0.35 * vnoise(across * 2.3 + seed * 5.7);
    streak = mix(1.0, smoothstep(0.1, 0.55, br), bristleVis * 0.6);

    // Dry brush: paint runs out toward the end, leaving gaps between bristles.
    if (dryVis > 0.0) {
      float left = dryness * (smoothstep(-0.1, 1.0, t) + 0.35 * (vnoise(u * lenPx * 0.04 + seed * 4.0) - 0.5));
      load = mix(1.0, smoothstep(left - 0.12, left + 0.12, br), dryVis);
    }

    // Fake relief: bristle grooves plus a lit ridge along one edge.
    float side = v / max(hw, 1e-3);
    float ridge = 0.2 * smoothstep(0.45, 1.0, abs(side)) * (side > 0.0 ? 1.0 : -0.7);
    shade = 1.0 + impasto * ((br - 0.5) * 0.4 * bristleVis + ridge * smoothstep(3.0, 8.0, widPx));

    // Unmixed paint: streaks of the stroke's second tint run along the bristles.
    if (widPx > 2.0) {
      float mixN = vnoise(across * 0.6 + seed * 9.1 + u * 0.8);
      rgb = mix(vColor.rgb, vTint, smoothstep(0.35, 0.75, mixN) * smoothstep(2.0, 6.0, widPx));
    }
  }

  float alpha = vColor.a * shape * streak * load;
  if (alpha < 1.0 / 255.0) discard;
  return vec4(clamp(rgb * shade, 0.0, 1.0) * alpha, alpha);
}

void main() {
  if (vStyle == 14) discard;
  vec4 c = brushPaint();
  c = dualBrush(c);
  vec4 finish = P.finish[vSlot];
  if (finish.x > 0.5) c *= 0.45 + 0.55 * n2(vUV * vSize * 0.45 + vSeed * 91.0);
  if (finish.y > 0.5) {
    float rim = smoothstep(0.6, 1.0, length(vUV));
    c *= mix(0.6, 1.0, rim);
    c.rgb *= 1.0 - 0.3 * rim;
  }
  c = textured(c);
  // Fade the actual ink (including textures) at the edges. At full Shape
  // the brush coordinates span 3 standard deviations either way on each axis.
  if (vFalloff > 0.0) c *= mix(1.0, exp(-4.5 * dot(vUV, vUV)), vFalloff);
  fragColor = c;
}
"""

# The plain Gaussian render at low resolution, back to front. Besides the
# colour, it accumulates where along each pixel's ray the opacity sits:
# premultiplied (w u, w u^2, 0, w), where u = 1 / depth and w is each splat's
# visible share, which gives the pixel's total opacity and the mean and
# spread of the (inverse) depth it comes from.
GAUSS_VERT = FETCH + r"""
void main() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  gUV = vec2(0.0); gAlpha = 0.0; gZ = 1.0; gColor = vec3(0.0);
  uint i = orderAt(gl_InstanceID);
  ivec2 tc = splatTexel(i);
  vec4 t0 = texelFetch(uSplats, tc, 0);
  vec4 t1 = texelFetch(uSplats, tc + ivec2(1, 0), 0);
  vec4 t2 = texelFetch(uSplats, tc + ivec2(2, 0), 0);
  vec4 col = texelFetch(uSplats, tc + ivec2(3, 0), 0);
""" + PROJECT + r"""
  if (clip.w <= 0.0 || clip.z < -clip.w || clip.z > clip.w) return;
  float opacity = col.a;
  float alpha = opacity;
  if (!ortho) alpha *= smoothstep(P.frame.y, P.frame.y * 5.0, -cam.z);
  float b = cov[0][1];
  // Anti-aliasing: blurred more than the usual 0.3 px squared, with opacity
  // scaled to keep the splat's total.
  float blur = P.gauss.z;
  float det0 = (cov[0][0] + 0.3) * (cov[1][1] + 0.3) - b * b;
  float a = cov[0][0] + 0.3 + blur;
  float d = cov[1][1] + 0.3 + blur;
  float keep = sqrt(max(det0, 1e-12) / max(a * d - b * b, 1e-12));
""" + ELLIPSE + r"""
  alpha *= keep;
  // Splats far bigger than the biggest stroke fade out in the strokes. Faint
  // ones hide nothing here either; solid ones still hide what's behind them.
  float over = max(4.0 * sqrt(l2) * P.gauss.x / P.limits.y, 4.0 * sqrt(l1) * P.gauss.y / P.limits.w);
  if (over > 1.0) alpha /= mix(over * over, 1.0, smoothstep(0.35, 0.75, opacity));
  if (alpha < 1.0 / 255.0) return;
  vec2 k = 2.0 / P.viewport.xy;
  vec2 ax1 = majorAx * min(3.0 * sqrt(l1), 1024.0) * k;
  vec2 ax2 = vec2(-majorAx.y, majorAx.x) * min(3.0 * sqrt(l2), 1024.0) * k;
  gUV = aCorner * 3.0;
  gAlpha = alpha;
  gZ = zd;
  gColor = col.rgb;
  gl_Position = vec4(clip.xy / clip.w + aCorner.x * ax1 + aCorner.y * ax2, 0.0, 1.0);
}
"""

GAUSS_FRAG = r"""
void main() {
  float w = gAlpha * exp(-0.5 * dot(gUV, gUV));
  if (w < 1.0 / 255.0) discard;
  // Moments of inverse depth: what's far away sits near 0, so a sliver of
  // distant sky behind a near surface barely moves them.
  float u = 1.0 / gZ;
  oDepth = vec4(w * u, w * u * u, 0.0, w);
  oColor = vec4(w * gColor, w);
}
"""

SCREEN_VERT = r"""
void main() {
  vUV = aCorner * 0.5 + 0.5;
  gl_Position = vec4(aCorner, 0.0, 1.0);
}
"""

# The finished picture: paper (its colour, with grain and a vignette), the
# Gaussian render under the strokes if asked for, the strokes, then the
# colour effects' lookup table.
PRESENT_FRAG = r"""
float h2(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
float pn2(vec2 q) {
  vec2 i = floor(q), f = fract(q);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), u.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((max(c, vec3(0.0)) + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
void main() {
  // uPaper: colour and grain. uOut: size in px (xy), 1: scene linear, 1: transparent.
  // uMix: underpaint, 1: use the lookup table, the grain's scale.
  vec2 uv = vUV;
  vec4 layer = texture(uLayer, uv);
  vec4 under = texture(uUnder, uv) * uMix.x;
  under.a = min(under.a, 1.0);
  vec4 paint = vec4(layer.rgb + under.rgb * (1.0 - layer.a), layer.a + under.a * (1.0 - layer.a));
  vec2 px = uv * uOut.xy / max(uMix.z, 1e-3);
  float g = 0.5 * pn2(px * 0.6) + 0.3 * pn2(px * 0.15) + 0.2 * pn2(px * vec2(0.02, 0.4));
  float vig = 1.0 - 0.18 * pow(length(uv - 0.5) * 1.4, 2.5);
  vec3 paper = uPaper.rgb * (1.0 + uPaper.a * (g - 0.5) * 0.12) * mix(1.0, vig, uPaper.a);
  bool clear = uOut.w > 0.5;
  float alpha = clear ? clamp(paint.a, 0.0, 1.0) : 1.0;
  vec3 c = clear ? paint.rgb / max(paint.a, 1e-4) : paint.rgb + paper * (1.0 - paint.a);
  c = clamp(c, 0.0, 1.0);
  if (uMix.y > 0.5) c = texture(uLut, c * (32.0 / 33.0) + 0.5 / 33.0).rgb;
  if (uOut.z > 0.5) c = toLinear(c);
  fragColor = vec4(c * alpha, alpha);
}
"""
