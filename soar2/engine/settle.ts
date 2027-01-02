import { STROKE_DEPTH_GLSL } from './brushTangents';

// Reproject the painted scene before the final filter. Keep the current
// alpha and never accumulate history on the player. Each guide holds signed
// view distance: negative for clouds and sky, positive for the city.
const paint = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D inputBuffer, tLastPaint, tGuide, tLastGuide, tActors, tEdgePaint, tPencil, tRef;
  uniform mat4 clipToView, toLastClip, viewToWorld;
  uniform bool reset;
  uniform vec3 edgePlayer;
  uniform float pressure, oilPower, textureStrength;
  uniform vec2 invSize, pixel;
  ${STROKE_DEPTH_GLSL}

  // The short chain keeps square roots, in ten bits.
  vec3 lastPaint(vec2 at) {
    vec3 c = textureLod(tLastPaint, at, 0.).rgb;
    #ifdef SHORT
      c *= c;
    #endif
    return c;
  }

  float solidDepth(vec2 at) {
    float z = textureLod(tGuide, at, 0.).z;
    return z > 0. ? z : 65504.;
  }

  vec3 edgeLoad(vec2 uv, float t) {
    return mix(textureLod(tEdgePaint, uv, 1.60 + t).rgb,
               textureLod(tEdgePaint, 0.5 * uv, 0.60 + t).rgb, smoothstep(0., 1., t));
  }

  // Keep the marks in metres. Blend between two scales rather than
  // stretching a single tiling with every shift of the eye.
  vec3 edgeDab(vec3 position, float metres, float vertical) {
    float scale = log2(max(0.001, metres * 245.));
    vec3 q = position * exp2(-floor(scale));
    vec2 plane = vec2(q.x + 0.71 * q.z, q.y + 0.04 * q.z);
    vec2 along = plane * vec2(1., 0.50), across = plane.yx * vec2(1., 0.50);
    float t = fract(scale);
    return mix(edgeLoad(along, t), edgeLoad(across, t), vertical) - 0.502;
  }

  // A thick stroke holds its colour to the lip of the cloud. Sample
  // along the bristles at display resolution. Move along the measured
  // colour change, leaving the two endpoints and flat washes alone.
  void cloudLip(inout vec3 colour, vec2 axis, float depth, vec2 contrast) {
    float oil = textureLod(tRef, vUv, 0.).a;
    // A lit crest can sit just inside the silhouette. Follow the break
    // in light there, keeping the strongest pressure on the oil marks.
    float edge = smoothstep(0.044, 0.193, length(contrast));
    float ridge = 0.37 * edge * min(1., oilPower * textureStrength);
    // Stop concentrating the rim when it recedes into the horizon wash.
    float load = max(smoothstep(0.015, 0.4, oil), ridge) * min(1., pressure) * (1. - smoothstep(3150., 4350., depth));
    if (load <= 0.) return;
    vec2 n = axis / max(0.36, length(axis));
    if (dot(n, contrast) < 0.) n = -n;
    vec2 tap = 3.85 * pixel * mix(n, contrast / max(0.04, length(contrast)), edge);
    vec3 flank = textureLod(inputBuffer, vUv - tap, 0.).rgb;
    vec3 gap = textureLod(inputBuffer, vUv + tap, 0.).rgb - flank;
    float power = dot(gap, gap);
    float t = clamp(dot(colour - flank, gap) / max(0.0001, power), 0., 1.);
    load *= smoothstep(0.0004, 0.005, power);
    // Widen the transition when a bristle spans only a few texels.
    float tip = mix(0.21, 0.386, smoothstep(0.75, 1.46, pixel.y / invSize.y));
    colour += 0.46 * load * (smoothstep(tip, 1. - tip, t) - t) * gap;
  }

  // Hold the two sides of a distant cornice apart. Project the current
  // colour onto the wall / air interval and change the coverage along
  // that interval. Only the broken ends leave a streak of pigment.
  vec3 stoneEdge(vec3 colour, vec2 n, vec3 dab, float silhouette) {
    float stroke = clamp(dot(dab, vec3(3.2, 0.9, 3.7)), -1., 1.);
    vec2 edge = 1.86 * pixel * n;
    vec2 flick = pixel * vec2(-n.y, n.x) * stroke;
    vec3 under = textureLod(inputBuffer, vUv + edge, 0.).rgb;
    vec3 stone = textureLod(inputBuffer, vUv - edge + flick, 0.).rgb;
    vec3 delta = stone - under;
    float energy = dot(delta, delta);
    float t = clamp(dot(colour - under, delta) / max(energy, 1.e-5), 0., 1.);
    // Keep fractional coverage for a cornice narrower than a pixel.
    float tip = mix(0.19, 0.32, smoothstep(0.75, 1.46, pixel.y / invSize.y));
    float mark = smoothstep(tip, 1. - tip, t + 0.39 * stroke);
    float load = min(1., pressure) * silhouette * smoothstep(0.001, 0.011, energy);
    vec3 line = stone * (0.70 * dab.b + vec3(1., 0.06, -0.98) * 0.43 * dab.g);
    float broken = smoothstep(0.11, 0.34, abs(dab.r) + abs(dab.b));
    return max(vec3(0.), colour + load * ((mark - t) * delta + line * mark * broken));
  }

  float figureAt(vec2 uv) {
    vec2 gb = textureLod(tActors, uv, 0.).gb;
    // Bilinear filtering between a green prop and a blue leaf is
    // never cyan. Count only the part that belongs to both passes.
    return max(0., gb.x + gb.y - 1.);
  }

  // The half-size depth guide can miss a thin tusk or a flipper tip.
  // Protect the adjoining scene pixels even when a scenery brush
  // sees only sky or a colour change running in the other direction.
  bool touchesFigure() {
    vec2 x = vec2(invSize.x, 0.), y = vec2(0., invSize.y);
    return figureAt(vUv - x) > 0.5 || figureAt(vUv + x) > 0.5 ||
           figureAt(vUv - y) > 0.5 || figureAt(vUv + y) > 0.5;
  }

  // Find an actual scene texel across the silhouette. Opposite edges
  // can cancel in a gradient at a tip, a tight turn or a one-pixel gap.
  // Test each side independently, nearest first.
  vec2 pencilEdge(float width) {
    float diagonal = 1.;
    for (float r = 1.; r < width + 1.; r += 1.) {
      vec2 x = vec2(r, 0.), y = x.yx;
      if (figureAt(vUv + x * invSize) < 0.5) return x;
      if (figureAt(vUv - x * invSize) < 0.5) return -x;
      if (figureAt(vUv + y * invSize) < 0.5) return y;
      if (figureAt(vUv - y * invSize) < 0.5) return -y;
      // Visit a diagonal only when it is closer than the next axis tap.
      if (diagonal * sqrt(2.) >= min(width, r) + 1.) continue;
      vec2 a = vec2(diagonal), b = vec2(diagonal, -diagonal);
      if (figureAt(vUv + a * invSize) < 0.5) return a;
      if (figureAt(vUv - a * invSize) < 0.5) return -a;
      if (figureAt(vUv + b * invSize) < 0.5) return b;
      if (figureAt(vUv - b * invSize) < 0.5) return -b;
      diagonal += 1.;
    }
    return vec2(0.);
  }

  // Hard coloured pencil, entirely on the figure side of the edge.
  void figureStroke(inout vec3 colour, vec3 direction) {
    float depth = distanceAt(vUv);
    float metres = 2. * depth * pixel.y * clipToView[1][1];
    if (depth <= 0. || metres >= 0.055 || pressure <= 0.) return;
    // Project a 14.5 mm point with a smooth limit near 1.5 page pixels
    // in close-ups. Only the last fraction of a texel gets partial coverage.
    float width = pixel.y / invSize.y * 0.0145 * inversesqrt(metres * metres + 0.0095 * 0.0095);
    vec2 edge = pencilEdge(width);
    if (edge == vec2(0.)) return;
    float coverage = min(1., width + 1. - length(edge));

    // Read the graphite along the centre of the pencil strokes. Anchor
    // the tooth to the rider and keep a continuous core under the grain.
    vec3 offset = edgePlayer - viewToWorld[3].xyz;
    vec3 point = length(offset) * normalize(direction) - offset;
    vec2 paper = vec2(dot(point, viewToWorld[0].xyz), point.y);
    vec2 pencil = vec2(dot(paper, vec2(0.39, 0.25)), 0.125);
    float grain = textureLod(tPencil, pencil, 1.).a;
    float fade = 1. - smoothstep(0.014, 0.055, metres);
    // The stencil resolves to one side, but the adjacent colour can
    // still be part flipper and part sky. Pick up the full scene RGB.
    // Limit the deposit to the fraction of that colour already visible
    // next door so the edge cannot jump past it and leave a second rim.
    vec2 pickup = vUv + edge * invSize;
    vec2 beyond = pickup + sign(edge) * invSize;
    vec3 adjacent = textureLod(inputBuffer, pickup, 0.).rgb;
    vec3 paint = figureAt(beyond) < 0.5 ? textureLod(inputBuffer, beyond, 0.).rgb : adjacent;
    vec3 gap = paint - colour;
    float visible = dot(adjacent - colour, gap) / max(dot(gap, gap), 1.e-5);
    // Ease pressure over high contrast so bright clouds cannot bleach
    // a shaded edge. Grain and pressure affect coverage alone.
    float contrast = abs(dot(gap, vec3(0.2126, 0.7152, 0.0722)));
    float amount = (0.57 + 0.19 * grain) * min(1., pressure) * fade * coverage / (1. + 4. * contrast);
    colour += clamp(visible, 0., amount) * gap;
  }

  // Pull a loaded brush across the actual boundary. The fore and back
  // samples come from this frame, including when the camera cuts.
  float overpaint(inout vec3 colour, vec3 ray, vec4 guide, vec2 contrast, vec3 actors, vec3 feather) {
    vec3 direction = mat3(viewToWorld) * (ray / -ray.z);
    if (min(actors.g, actors.b) > 0.5) {
      figureStroke(colour, direction);
      return 1.;
    }
    float z = guide.z;
    vec2 reach = 4.6 * pixel;
    vec4 depths = vec4(solidDepth(vUv - vec2(reach.x,0.)), solidDepth(vUv + vec2(reach.x,0.)),
                       solidDepth(vUv - vec2(0.,reach.y)), solidDepth(vUv + vec2(0.,reach.y)));
    float front = min(z > 0. ? z : 65504., min(min(depths.x,depths.y),min(depths.z,depths.w)));
    if (front > 3600.) {
      if (z < 0. && z > -4350. && (guide.w > 0.01 || dot(contrast, contrast) > 0.044 * 0.044)) {
        if (touchesFigure()) return 1.;
        cloudLip(colour, guide.xy, -z, contrast);
      }
      return 0.;
    }
    vec4 back = smoothstep(0.04, 0.16, depths / front - 1.);
    vec2 normal = back.yw - back.xz;
    float silhouette = min(length(normal), 1.);
    // Also catch panel seams and changes of plane inside a prop.
    float seam = (1. - smoothstep(8., 40., front))
      * smoothstep(0.14, 0.34, length(contrast));
    if (max(silhouette, seam) <= 0.01) return 0.;
    vec2 n = silhouette > 0.01 ? normalize(normal) : normalize(contrast);
    // On either side of the coverage transition there may be two
    // plausible tangents. Let the colour guide the final orientation.
    vec2 slope = contrast * (dot(contrast, n) < 0. ? -1. : 1.);
    n = normalize(n + 0.72 * slope / max(0.10, length(slope)));
    vec3 surface = textureLod(tActors, vUv - 0.87 * reach * n, 0.).rgb;
    // Allow half a depth-guide texel beyond the reach of the probe.
    if (surface.g + surface.b > 1. || figureAt(vUv - (reach + invSize) * n) > 0. || touchesFigure()) return 1.;
    float metal = step(0.5, surface.g) * (1. - step(0.5, surface.r));
    float overlap = silhouette * (1. - step(65000., max(max(depths.x, depths.y), max(depths.z, depths.w))));
    vec3 point = viewToWorld[3].xyz + front * direction;
    float metres = 2. * front * pixel.y * clipToView[1][1];
    vec3 dab = edgeDab(point, metres, n.x * n.x);
    // Crossfade in metres. On the skyline skip the wide three-tap
    // pickup and feather, which can swallow a pier or a whole spire.
    float tower = smoothstep(65., 235., front);
    vec3 stone = colour;
    if (tower > 0.) {
      stone = stoneEdge(colour, n, dab, silhouette);
      if (tower >= 1.) {
        colour = stone;
        return 0.;
      }
    }
    // Signed pressure alternates a stroke of foreground into the sky
    // with a shorter cut back into the object. Pull along the tangent
    // as well, with less paint reaching the far ends of the stroke.
    float load = clamp(4.1 * dab.b + 3.4 * dab.r + 0.36, -1., 1.);
    float width = mix(1.8, 4.05, silhouette) * (1. + 0.13 * smoothstep(20., 210., front));
    float close = 1. - smoothstep(5., 75., front);
    width *= (1. - 0.31 * close - 0.20 * metal) * (1. - 0.27 * overlap);
    vec2 tangent = pixel * vec2(-n.y,n.x) * (1. - 0.27 * close + 0.28 * metal);
    vec2 offset = width * load * n * pixel;
    vec2 start = vUv - offset;
    vec3 mid = textureLod(inputBuffer, start, 0.).rgb;
    vec3 tail = textureLod(inputBuffer, start + 2.25 * tangent + 0.38 * offset, 0.).rgb;
    vec3 tip = textureLod(inputBuffer, start - 2.65 * tangent + 0.25 * offset, 0.).rgb;
    // Keep a defined centre on short strokes. A long three-tap average
    // tends to turn a row of petals or strands of hair into a soft band.
    float focus = 1. - smoothstep(8., 150., front);
    vec3 paint = mid + (0.28 - 0.115 * focus) * (tip + tail - 2. * mid);
    paint *= 1. + 0.21 * dab.r + vec3(0.23,0.03,-0.16) * dab.g;
    float coverage = max(silhouette, 0.78 * seam) * smoothstep(0., 0.74, abs(load));
    // Split a little colour into the neighbouring bristles. Cut back
    // on carry across narrow gaps and at the ends of wisps.
    float agreement = 1. - 0.61 * smoothstep(0.10, 0.58, length(tip - tail));
    float carry = 0.83 * pressure * coverage * agreement;
    carry *= 1. - focus * (0.16 * silhouette + 0.36 * (1. - silhouette));
    colour = mix(colour, paint, clamp(carry, 0., 0.76));
    colour = mix(colour, feather, min(0.34, 0.372 * pressure) * (1. - 0.84 * focus) * smoothstep(0.035, 0.18, length(contrast)));
    colour = mix(colour, stone, tower);
    return 0.;
  }

  void main() {
    vec4 now = textureLod(inputBuffer, vUv, 0.);

    // A single bright texel on a moving leaf or distant window can
    // alternate between lit and unlit. Soften only local extrema, even
    // on disocclusion, where no reprojected sample is safe to use.
    vec2 x = vec2(invSize.x, 0.), y = vec2(0., invSize.y);
    vec3 a = textureLod(inputBuffer, vUv - x, 0.).rgb;
    vec3 b = textureLod(inputBuffer, vUv + x, 0.).rgb;
    vec3 c = textureLod(inputBuffer, vUv - y, 0.).rgb;
    vec3 d = textureLod(inputBuffer, vUv + y, 0.).rgb;
    vec3 lo = min(min(a,b), min(c,d));
    vec3 hi = max(max(a,b), max(c,d));
    now.rgb = mix(now.rgb, clamp(now.rgb, lo - 0.025, hi + 0.025), 0.52);
    // Narrow ink lines can occupy less than one pixel. Estimate
    // coverage from the four current neighbours, leaving flat colour
    // and linear ramps alone. Never trail a previous pose behind Fey.
    vec3 residual = 0.25 * (a + b + c + d) - now.rgb;
    vec3 energy = abs(residual);
    float detail = max(energy.r, max(energy.g, energy.b));
    // A line or glint can have a large residual across a single pixel.
    // Keep the continuous side of an edge where opposing neighbours
    // carry a strong gradient, even on the current-frame-only figure.
    vec3 span = max(abs(a - b), abs(c - d));
    float slope = max(span.r, max(span.g, span.b));
    float isolated = smoothstep(0.04, 0.17, detail - 0.23 * slope);
    vec4 guide = textureLod(tGuide, vUv, 0.);
    float focus = guide.z > 0. ? 1. - smoothstep(24., 190., guide.z) : 0.;
    float soften = mix(0.32 - 0.25 * focus, 0.51, isolated);
    now.rgb += soften * smoothstep(0.012, 0.136, detail) * residual;
    vec3 ray = (clipToView * vec4(vUv * 2. - 1., 0., 1.)).xyz;
    vec3 actors = textureLod(tActors, vUv, 0.).rgb;
    vec2 contrast = vec2(dot(b - a, vec3(0.25,0.6,0.15)), dot(d - c, vec3(0.25,0.6,0.15)));
    float moving = overpaint(now.rgb, ray, guide, contrast, actors, 0.25 * (a + b + c + d));
    gl_FragColor = now;
    // Quiet cloud faces need stable colour even where no brush was
    // loaded. An accent entering or leaving a pixel is not a camera cut.
    if (reset || actors.g > 0.5 || moving > 0.5) return;
    vec4 p = toLastClip * vec4(ray * (abs(guide.z) / -ray.z), 1.);
    if (p.w <= 0.) return;
    vec2 uv = 0.5 + 0.5 * p.xy / p.w;
    if (any(greaterThanEqual(abs(uv - 0.5), vec2(0.5)))) return;
    vec4 old = textureLod(tLastGuide, uv, 0.);
    // The nearest guide texel can jump between a cornice and the sky.
    // During a pure turn the same world ray lands on the same old
    // pixel at either depth. Keep rejecting nearby moving objects.
    bool same = sign(old.z) == sign(guide.z);
    float z = abs(old.z);
    float dz = abs(z - p.w) / max(p.w, 0.1);
    float keep = same ? 1. - smoothstep(0.02, guide.z < 0. ? 0.28 : 0.085, dz) : 0.;
    float wall = smoothstep(90., 235., min(z, p.w)) * step(0., max(old.z, guide.z));
    if (!same && wall <= 0.) return;
    if (keep < 1.) {
      // Translation separates those rays. A solid silhouette needs
      // tighter agreement than two estimates of translucent cloud depth.
      vec4 travel = toLastClip[3];
      vec2 pixels = (travel.xy - (2. * uv - 1.) * travel.w) * 0.5 / invSize;
      float shift = length(pixels) * abs(1. / p.w - 1. / max(0.1, z));
      if (same && guide.z < 0.) keep = max(keep, 1. - smoothstep(0.12, 0.95, shift));
      else keep = max(keep, 0.90 * wall * (1. - smoothstep(0.04, 0.40, shift)));
    }
    // Light, wind and translucent effects can move without any depth
    // change. Bound the old paint by today's local range and reject
    // large changes entirely, including a bright sky behind a dark wing.
    lo = min(lo, now.rgb);
    hi = max(hi, now.rgb);
    vec3 history = lastPaint(uv);
    vec3 delta = abs(history - now.rgb);
    // Alternating sun and shadow on a thin pier can span a wider
    // range. The depth test above still gates the previous sample.
    keep *= 1. - smoothstep(0.10 + 0.09 * wall, 0.29 + 0.13 * wall, max(delta.x, max(delta.y, delta.z)));
    vec3 safe = clamp(history, lo - 0.016, hi + 0.016);
    // Release old colour quickly once the camera comes to rest.
    vec2 shift = (uv - vUv) / invSize;
    float motion = smoothstep(0., 0.50, length(shift));
    // Bilinear history already softens the bristles between texels.
    // Give the current deposit a little more weight at those phases.
    vec2 phase = fract(shift);
    float blur = dot(phase, 1. - phase) * 2.;
    float weight = mix(0.48, 0.80 - 0.01 * wall, motion) * keep;
    if (guide.z < 0.) weight = mix(0.62, 0.86, motion) * keep;
    gl_FragColor.rgb = mix(now.rgb, safe, weight * (1. - (0.13 - 0.025 * wall) * blur));
  }
`;

/** `short` writes and reads back square roots, for a target with ten bits a channel. */
export const settle = (short: boolean) => !short ? paint : '#define SHORT\n' + paint.replace('void main()', 'void settlePaint()') + /* glsl */ `
  void main() {
    settlePaint();
    gl_FragColor = vec4(sqrt(max(vec3(0.), gl_FragColor.rgb)), 1.);
  }
`;
