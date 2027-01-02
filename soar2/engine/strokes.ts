import * as THREE from 'three';
import { fresh } from './targets';
import { optimized } from '../../soar/src/optimizations';
import type { CloudLight } from './cloudLight';
import { GrowthField } from './growth';
import { pigment } from './pigment';
import { settle } from './settle';
import { FORM_GLSL, STROKE_DEPTH_GLSL } from './brushTangents';
import { ShaderPass } from 'postprocessing';
import type { CloudsEffect, CloudShadowEffect } from '../../soar/src/cloudvol';
import { BRUSH_SHEETS, subjectBrush } from './subjectBrush';
import { EDGE_UNIFORMS } from '../../soar/src/city';
import { STROKE_ROWS } from '../../soar/src/brushstroke';

// A continuous change in screen-space brush size and detail. The half
// distance is shorter for architecture than for the high cloud banks.
const scaleByDepth = /* glsl */ `
  uniform float depthWeight;
  float remoteness(float z) {
    float d = abs(z);
    float f = d / (d + (z > 0. ? 225. : 840.));
    // Zero holds size, spacing and refinement at a middle value for
    // comparison. Local changes of medium and edge detail remain.
    return mix(0.34, f, depthWeight);
  }
`;

// Capture the lit scene before making any marks. The second attachment is
// the reference painting for both layers. The first holds a projected
// tangent (its length is brush size), signed view depth and opacity.
// Positive depths are surfaces, negative depths are clouds / open sky.
const analyse = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D inputBuffer, tCloudDist, tCloudNear, tActors;
  uniform sampler2D tGrowth;
  uniform bool havePlants;
  uniform float closePaint, growthWeight;
  uniform vec2 pixel;
  ${scaleByDepth}
  uniform mat4 clipToView, viewToWorld;
  layout(location=1) out vec4 reference;
  ${STROKE_DEPTH_GLSL}
  float valueAt(vec2 uv) {
    return sqrt(max(0., dot(textureLod(inputBuffer, uv, 0.).rgb, vec3(0.2126, 0.7152, 0.0722))));
  }
  vec2 unit(vec2 d) { return d * inversesqrt(max(1.e-8, dot(d, d))); }
  ${FORM_GLSL}
  // Petals and moss can have the same value on either side of a fold.
  // Integrate colour gradients at two scales in a structure tensor.
  // Its smaller eigenvector follows a stem or the rim of a leaf. Keep
  // the surface direction where the signal is weak or changes rapidly.
  vec3 tensor(vec2 at, vec2 r) {
    vec3 dx = textureLod(inputBuffer, at + vec2(r.x, 0.), 0.).rgb
            - textureLod(inputBuffer, at - vec2(r.x, 0.), 0.).rgb;
    vec3 dy = textureLod(inputBuffer, at + vec2(0., r.y), 0.).rgb
            - textureLod(inputBuffer, at - vec2(0., r.y), 0.).rgb;
    return vec3(dot(dx, dx), dot(dx, dy), dot(dy, dy));
  }
  void main() {
    // Measure turns and the wet reach in page units. A pacing step
    // must not double the extent of a wash in the finished picture.
    vec2 px = max(pixel, 0.65 / vec2(textureSize(inputBuffer, 0)));
    vec2 uv = vUv;
    float z = distanceAt(uv);
    vec3 ray = (clipToView * vec4(uv * 2. - 1., 0., 1.)).xyz;
    ray /= -ray.z;
    vec4 bank = textureLod(tCloudDist, uv, 0.);
    float range = bank.x / max(0.001, bank.w);
    float alpha = 1.;
    float size = 1.;
    vec2 axis;
    vec4 front = textureLod(tCloudNear, uv, 0.);
    // Opaque depth still contains towers hidden inside the bank. Paint
    // the nearer layer once droplets dominate the ray. Use the same
    // distance for motion and for the density normal.
    float frontRange = mix(range, front.x / max(0.001, front.y), smoothstep(0.006, 0.065, front.y));
    float opaque = z * length(ray);
    if (z > 0. && bank.a > 0.54 && frontRange + 3. < opaque &&
        (front.y > 0.53 || range + 3. < opaque)) z = 0.;
    float rim = 0.;
    if (z > 0.) {
      axis = onSolid(uv, px, z, ray, rim);
      size = mix(0.41, 1.69, remoteness(opaque));
      // A large footprint covers the same pixel with many broad
      // strokes. Thin their paint as they grow so distant cornices
      // and the cool plane of each facade still show through.
      alpha = 0.88 * smoothstep(5., 16., z) * (1. - 0.76 * smoothstep(42., 245., z));
      if (z > 11. && rim > 0.) {
        // A guide texel covers four display pixels. Unload the brush
        // where those pixels straddle a distant roofline, so the
        // resolved outline can show through the larger marks.
        vec2 h = px * 0.5;
        vec2 a = vec2(distanceAt(uv - h), distanceAt(uv + h));
        vec2 b = vec2(distanceAt(uv + vec2(-h.x, h.y)), distanceAt(uv + vec2(h.x, -h.y)));
        vec2 gap = max(abs(a - z), abs(b - z));
        float contour = smoothstep(0.035, 0.16, max(gap.x, gap.y) / z);
        alpha *= 1. - 0.76 * contour * smoothstep(11., 42., z);
      }
    } else {
      vec2 horizon = vec2(viewToWorld[1].y, -viewToWorld[0].y);
      axis = unit(horizon + vec2(0.13, 0.13));
      // Opacity interpolates inverse depth. Thin wisps then track the
      // bank in parallax instead of jumping back and forth to the sky.
      z = -1. / mix(1. / 15000., length(ray) / max(2., frontRange), smoothstep(0., 0.63, bank.w));
      float solidBank = smoothstep(0.015, 0.27, bank.a);
      size = mix(1.05, mix(0.47, 1.66, remoteness(-frontRange)), solidBank);
      alpha = mix(0.38, 1., smoothstep(0., 0.64, bank.w));
    }
    reference = vec4(textureLod(inputBuffer, uv, 0.).rgb, 0.);
    if (z < 0.) {
      onCloud(uv, px, ray, bank, frontRange, front.w / max(0.001, bank.a), axis, size, alpha, reference);
      gl_FragColor = vec4(axis * size, z, alpha);
      return;
    }
    // Only a real cut can load the brush on the city. Within arm's
    // reach also pick up the strongest seams and the tips of plants.
    if ((rim <= 0. && z >= 42.) || (z < 42. && textureLod(tActors, uv, 0.).g > 0.5)) {
      gl_FragColor = vec4(axis * size, z, 0.);
      return;
    }
    vec2 r = px * 2.4;
    vec2 g = vec2(valueAt(uv + vec2(r.x, 0.)) - valueAt(uv - vec2(r.x, 0.)),
                  valueAt(uv + vec2(0., r.y)) - valueAt(uv - vec2(0., r.y)));
    vec2 tangent = unit(vec2(-g.y, g.x));
    axis = turnTo(axis, tangent, 0.78 * smoothstep(0.04, 0.19, length(g)));
    float interest = rim;
    if (z < 42. && closePaint > 0.) {
      float close = closePaint * (1. - smoothstep(11., 42., z));
      vec3 m = tensor(uv, 1.55 * px) + 0.63 * tensor(uv, 3.55 * px);
      float trace = m.x + m.z;
      vec2 doubleAngle = vec2(m.z - m.x, -2. * m.y);
      float coherence = length(doubleAngle) / max(0.0001, trace);
      float angle = 0.5 * atan(doubleAngle.y, doubleAngle.x + 1.e-9);
      vec2 leaf = vec2(cos(angle), sin(angle));
      if (dot(leaf, axis) < 0.) leaf = -leaf;
      float turn = coherence * smoothstep(0.003, 0.031, trace);
      axis = unit(mix(axis, leaf, 0.86 * close * turn));
      // Equal-value colour changes also deserve a mark. Leave a quiet
      // face alone and turn the brush on its side at narrow seams.
      interest = max(interest, 0.44 * close * turn * smoothstep(0.12, 0.40, trace));
      size *= 1. - 0.17 * close * smoothstep(0.03, 0.43, trace);
      if (havePlants && growthWeight > 0.) {
        vec4 plant = textureLod(tGrowth, uv, 0.);
        // Test the guide against the opaque depth before admitting a
        // direction. A leaf behind a parapet must never paint the wall.
        float gap = abs(plant.z - z);
        float same = 1. - smoothstep(0.009, 0.035, gap / max(0.2, z));
        float follows = growthWeight * close * same * smoothstep(0.25, 0.5, length(plant.xy));
        if (follows > 0.) {
          vec2 stem = unit(plant.xy);
          if (dot(axis, stem) < 0.) axis = -axis;
          axis = unit(mix(axis, stem, follows));
          float width = length(plant.xy);
          size = mix(size, 0.34 + 0.22 * width - 0.11 * plant.w, follows);
          interest = max(interest, follows * smoothstep(0.74, 0.97, plant.w));
          // Negative reference alpha encodes a stroke from root to tip.
          reference.a = -follows * (0.60 + 0.40 * plant.w);
        }
      }
      alpha = mix(alpha, 0.93, close);
    }
    size *= 0.78 + 0.22 * smoothstep(4., 70., z);
    alpha *= interest;
    gl_FragColor = vec4(axis * size, z, alpha);
  }
`;

// Use the same seed coordinates in the update and draw passes.
const jitter = /* glsl */ `
  vec2 jitter(uvec2 p) {
    uvec2 h = (p ^ (p.yx * 1597334677u)) * 2246822519u;
    h = (h ^ (h >> 16u)) * 3266489917u;
    return vec2(h ^ (h >> 13u)) * (1. / 4294967296.);
  }
`;

// Move the mark, its brush direction and its load together. These
// textures are indexed by seed, so their size is the grid, not the screen.
const advance = /* glsl */ `
  uniform sampler2D inputBuffer, tGuide, tRef, tPrevious, tOldBrush, tOldPigment;
  uniform mat4 moveClip, previousInverse;
  uniform bool reset, fine, still;
  uniform vec2 grid;
  layout(location=1) out vec4 brush;
  layout(location=2) out vec4 pigment;
  ${scaleByDepth}
  ${jitter}
  void main() {
    ivec2 id = ivec2(gl_FragCoord.xy);
    vec2 dice = jitter(uvec2(id));
    vec2 home = (vec2(id) + dice) / grid;
    vec2 offset = vec2(0.);
    float life = mix(0.11, 0.25, jitter(uvec2(id) + uvec2(79u, 101u)).y);
    bool follow = false;
    float motion = 0.;
    float drift = 0.;
    if (!reset) {
      vec4 last = texelFetch(tPrevious, id, 0);
      vec2 old = home + last.xy;
      vec2 next = old;
      float distanceZ = abs(last.z);
      if (!still) {
        vec3 ray = (previousInverse * vec4(2. * old - 1., 0., 1.)).xyz;
        vec4 p = moveClip * vec4(ray * (distanceZ / -ray.z), 1.);
        next = 0.5 + 0.5 * p.xy / max(0.001, p.w);
        distanceZ = p.w;
      }
      vec2 shift = abs(next - home);
      float z = textureLod(tGuide, next, 0.).z;
      follow = all(lessThan(abs(next - 0.5), vec2(0.5))) && max(shift.x, shift.y) < life &&
               sign(z) == sign(last.z) && abs(abs(z) - distanceZ) < (z < 0. ? 0.45 : 0.12) * abs(z);
      if (follow) offset = still ? last.xy : next - home;
      float travel = length(next - old);
      drift = smoothstep(0.00022, 0.0021, travel);
      motion = smoothstep(0.003, 0.036, travel);
    }
    vec2 uv = home + offset;
    vec4 guide = textureLod(tGuide, uv, 0.);
    float z = guide.z;
    // Keep an empty seed in motion for the next frame, without doing
    // colour reconstruction. Fade surviving deposits over the boundary.
    if (guide.w == 0. && (!follow || texelFetch(tOldBrush, id, 0).z < 0.012)) {
      brush = vec4(guide.xy, 0., 0.);
      pigment = vec4(0.);
      gl_FragColor = vec4(offset, z, 0.);
      return;
    }
    // The filter footprint often straddles a roof or a moving leaf.
    // Interpolate colour and direction only on this side of the edge.
    ivec2 size = textureSize(tGuide, 0);
    vec2 at = uv * vec2(size) - 0.5;
    vec2 frac = fract(at);
    vec4 ink = vec4(0.);
    vec3 shape = vec3(0.);
    float sum = 0.;
    for (int i = 0; i < 4; i++) {
      ivec2 corner = ivec2(i & 1, i >> 1);
      ivec2 tap = clamp(ivec2(floor(at)) + corner, ivec2(0), size - 1);
      vec4 g = texelFetch(tGuide, tap, 0);
      vec2 w = mix(1. - frac, frac, vec2(corner));
      float gap = abs(g.z - z) / max(abs(z), 0.1);
      float k = w.x * w.y * (1. - smoothstep(0.025, z < 0. ? 0.55 : 0.12, gap));
      if (dot(g.xy, guide.xy) < 0.) g.xy = -g.xy;
      shape += vec3(g.xy, g.w) * k;
      ink += texelFetch(tRef, tap, 0) * k;
      sum += k;
    }
    shape /= max(0.001, sum);
    ink /= max(0.001, sum);
    if (ink.a >= -0.2 && dice.y <= 0.5) shape.xy = -shape.xy;
    if (fine) {
      // Spend the short strokes where the broad ones lost detail.
      vec3 err = textureLod(inputBuffer, uv, 0.).rgb - ink.rgb;
      float far = remoteness(z);
      shape.z *= smoothstep(0.006 + 0.019*far, 0.057 + 0.066*far, length(err)) * (1. - 0.82*far);
    }
    // During fast pans broad highlights travel multiple bristle widths
    // each frame. Ease their contrast while retaining the painted edges.
    shape.z *= 1. - 0.48 * motion;
    // A cloud tip can cross a translucent depth transition even on a
    // slow turn. Ease the new deposit before mixing it with the tracked
    // stroke so pressure returns gradually as the camera settles.
    if (z < 0.) shape.z *= 1. - 0.6 * drift;
    float age = reset ? 1. : 0.;
    if (follow) {
      vec4 prior = texelFetch(tOldBrush, id, 0);
      vec4 oldInk = texelFetch(tOldPigment, id, 0);
      // A tangent and its negative describe the same line, but swapping
      // them flips the coloured tip and the lit face of the bristles.
      if (dot(shape.xy, prior.xy) < 0.) shape.xy = -shape.xy;
      if (prior.w > 0.) {
        shape = mix(prior.xyz, shape, z < 0. ? 0.23 : 0.32);
        if (guide.w == 0.) shape.z *= 0.55;
      }
      // Follow slow shading changes. Release a new light or silhouette
      // immediately rather than dragging pigment from the previous view.
      if (prior.w > 0.) ink = mix(oldInk, ink, mix(0.28, 1., smoothstep(0.065, 0.28, length(oldInk.rgb - ink.rgb))));
      age = min(1., prior.w + 0.25);
    }
    vec2 shift = abs(offset);
    float fade = 1. - smoothstep(0.72 * life, life, max(shift.x, shift.y));
    brush = vec4(shape, age);
    pigment = ink;
    gl_FragColor = vec4(offset, z, shape.z * fade * smoothstep(0., 1., age));
  }
`;

const place = /* glsl */ `
  uniform sampler2D tGuide, tRef, tParticles, tBrush, tPigment;
  uniform vec2 pixel;
  uniform bool fine;
  uniform float pressure;
  uniform vec3 sunWorld;
  uniform mat4 viewToWorld;
  flat out vec3 impasto;
  ${scaleByDepth}
  flat out vec4 load;
  flat out vec2 layer;
  varying vec2 stamp;
  ${jitter}
  void main() {
    ivec2 grid = textureSize(tParticles, 0);
    ivec2 cell = ivec2(gl_InstanceID % grid.x, gl_InstanceID / grid.x);
    vec2 dice = jitter(uvec2(cell));
    vec4 state = texelFetch(tParticles, cell, 0);
    vec2 centre = (vec2(cell) + dice) / vec2(grid) + state.xy;
    float a = pressure * state.w;
    // Thin out the grid gradually as the footprint grows. Independent
    // jitter gives distant strokes room to read as separate patches.
    float far = remoteness(state.z);
    float keep = jitter(uvec2(cell) + uvec2(283u, 119u)).x;
    a *= 1. - smoothstep(1.05 - 0.91*far, 1.35 - 0.91*far, keep);
    if (a < 0.01) { gl_Position = vec4(2., 2., 2., 1.); return; }
    vec4 pigment = texelFetch(tPigment, cell, 0);
    float oil = state.z < 0. ? pigment.a : 0.;
    float growth = state.z > 0. ? max(0., -pigment.a) : 0.;
    vec2 dir = texelFetch(tBrush, cell, 0).xy;
    vec2 side = vec2(-dir.y, dir.x);
    if (state.z > 0.) dir += (dice.x - 0.5) * mix(0.56, 0.075, smoothstep(0.,0.42,growth)) * side;
    float span = (fine ? 12. : 30.) * (0.72 + 0.58 * dice.y);
    float width = (fine ? 4.8 : 9.5) * (0.72 + 0.53 * dice.x);
    width *= (1. + 0.33*far) * (1. - 0.45*growth);
    span *= 1. + 0.37*growth;
    vec3 sun = sunWorld * mat3(viewToWorld);
    impasto = vec3(oil, dot(side, sun.xy) / max(0.01, length(side)), dice.x - 0.5);
    if (state.z < 0.) {
      // A stroke now crosses the value change. Keep its ends close
      // to the fold so a bright tip cannot stamp a stripe into the sky.
      span *= mix(0.64, 0.46, oil);
      width *= mix(0.91, 0.78, oil);
    }
    // Bend a segmented strip along the two neighbouring brush tangents.
    float t = position.x;
    vec4 end = textureLod(tGuide, centre + t * span * dir * pixel, 0.);
    vec2 along = dot(end.xy, dir) < 0. ? -end.xy : end.xy;
    float gap = abs(end.z - state.z) / max(0.1, abs(state.z));
    float bend = 1. - smoothstep(0.04, state.z < 0. ? 0.68 : 0.18, gap);
    bend *= smoothstep(0., 0.28, dot(along, dir));
    if (state.z < 0.) bend *= end.w;
    along = mix(dir, along, bend);
    if (growth > 0.) {
      // A narrow tip can end over moss or sky. Bend the strip only
      // towards another leaf sample that continues this direction.
      float leaf = -textureLod(tRef, centre + t * span * dir * pixel, 0.).a;
      along = mix(dir, along, smoothstep(0.2, 0.6, leaf) * smoothstep(0.06, 0.21, dot(dir,along)));
    }
    vec2 stepUV = mix(dir, along, (0.44 - 0.10 * oil + growth) * abs(t)) * (span * t) + side * (width * position.y);
    gl_Position = vec4(2. * (centre + pixel * stepUV) - 1., 0., 1.);
    stamp = vec2(t + 0.5, position.y + 0.5);
    float sheet = state.z < 0. ? 0. : growth > 0.22 ? 2. : 1.;
    layer = vec2(state.z, ${STROKE_ROWS}. * sheet + floor(${STROKE_ROWS}. * min(0.99999, dice.x)));
    load = vec4(pigment.rgb, a);
  }
`;
const deposit = /* glsl */ `
  uniform sampler2D tGuide, tMarks, tActors, tRef;
  uniform float closePaint;
  uniform vec2 invSize;
  flat in vec4 load;
  flat in vec3 impasto;
  flat in vec2 layer;
  varying vec2 stamp;
  void main() {
    vec2 dab = stamp;
    if (layer.x < 0.) {
      // Arc the fibres inside the strip so the crest can turn without a
      // kink at the middle vertex. Fix both margins to this atlas row.
      vec2 local = stamp * 2. - 1.;
      float bend = (0.17 * impasto.y + 0.14 * impasto.z) * (1. - local.y * local.y);
      dab.y += 0.70 * bend * (1.35 * local.x * local.x - 0.35);
      // Skew the tip across the bristles. Both ends stay inside the stamp.
      dab.x += 0.35 * impasto.z * local.y * (1. - local.x * local.x);
    }
    vec2 at = vec2(dab.x, (layer.y + dab.y) / ${STROKE_ROWS * BRUSH_SHEETS}.);
    vec4 mark = texture(tMarks, at);
    // Reject bare bristles before looking up scene depth or colour.
    float peak = layer.x < 0. ? mark.r : max(mark.r, max(mark.g, mark.b));
    if (load.a * peak < 0.0015) discard;
    // Separate depth layers before a foreground stroke can leave its edge.
    vec4 here = textureLod(tGuide, gl_FragCoord.xy * invSize, 0.);
    float separation = abs(here.z - layer.x) / max(0.01, abs(layer.x));
    float depth = 1. - smoothstep(0.04, layer.x > 0. ? 0.21 : 0.94, separation);
    float paint = mark.r;
    // The loaded middle of an oil mark can just break the contour
    // into more distant sky. Never carry it over a nearer bank or wall.
    if (impasto.x > 0. && here.z < layer.x) {
      float belly = 1. - smoothstep(0.08, 0.34, abs(stamp.x - 0.5));
      depth = max(depth, 0.68 * impasto.x * belly * paint);
    }
    float near = closePaint * step(0., layer.x) * (1. - smoothstep(11., 42., layer.x));
    if (near > 0.) {
      // Only the wet middle of a stroke can leave a small broken edge.
      // A foreground mark may project over a deeper surface, never the
      // reverse. A full-resolution stencil test protects narrow locks.
      if (textureLod(tActors, gl_FragCoord.xy * invSize, 0.).g > 0.5) discard;
      float behind = here.z < 0. || here.z > layer.x ? 1. : 0.;
      float tip = 1. - smoothstep(0.11, 0.30, abs(stamp.x - 0.5));
      float curl = smoothstep(0.3, 0.9, paint) * tip * near;
      depth = max(depth, 0.44 * behind * curl);
    }
    // Keep a sliver of the underlying paint at abrupt changes of value.
    // This preserves a bright lip on a petal or the crest of a sunlit bank.
    vec4 surface = textureLod(tRef, gl_FragCoord.xy * invSize, 0.);
    vec3 base = surface.rgb;
    float change = abs(dot(load.rgb - base, vec3(0.2126, 0.7152, 0.0722)));
    float dry = smoothstep(0.07, 0.39, change);
    // Evaluate the role along the mark. Its middle can sit on the
    // face, one tip turn a corner and the other meet a different layer.
    float contact = smoothstep(0.025, layer.x < 0. ? 0.52 : 0.13, separation);
    if (layer.x > 0.) {
      float edge = smoothstep(0.04, 0.19, change);
      if (layer.y >= ${2 * STROKE_ROWS}.) {
        // A flower can have high pressure all the way down the stem.
        // Use its own root-to-tip coordinate to turn the filbert to a
        // point. When a leaf crosses the wall, lift to the split fan.
        float tip = smoothstep(0.71, 0.96, -surface.a);
        edge = max(tip, edge);
        contact = max(contact, 1. - smoothstep(0.17, 0.54, -surface.a));
      } else {
        edge = max(edge, smoothstep(0.46, 0.93, here.w));
        contact = max(contact, smoothstep(0.17, 0.54, -surface.a));
      }
      paint = mix(mix(mark.r, mark.g, edge), mark.b, contact);
    } else {
      // Soft oval under the oil, with the broken dry tip kept along
      // folds. At a second bank lift the bristles rather than smearing it.
      vec2 local = 2. * dab - 1.;
      float wet = 1. - smoothstep(0.09, 0.79, dot(local,local));
      float bristle = mix(paint, smoothstep(0.09, 0.66, paint), impasto.x);
      paint = mix(wet, bristle, 0.41 + 0.59 * impasto.x) * (1. - 0.17 * contact);
    }
    // Let tips cross a border, but do not stamp the whole footprint
    // over the clean plane beside it.
    float edge = max(contact, smoothstep(0., 0.31, here.w));
    float pressure = load.a * paint * depth * (0.22 + 0.78 * edge);
    // Concentrate the remaining oil on the lip itself. A grazing mark
    // can still reach beyond it, with less pigment at either end.
    pressure *= 1. + 0.64 * impasto.x * edge;
    // A loaded brush carries its centre colour through a stroke, picking
    // up the local wash towards either end. Preserve the hue of a petal
    // against grass even when their brightnesses happen to match.
    float contrast = smoothstep(0.032, 0.23, length(load.rgb - base));
    float ends = smoothstep(0.05, 0.44, abs(stamp.x - 0.5));
    float pickup = (layer.x < 0. ? 1. : near) * (0.15 + 0.36 * contrast + 0.22 * ends + 0.15 * contact);
    if (layer.x < 0.) pickup = mix(pickup, 1., 0.36 + 0.48 * ends);
    vec3 pigment = mix(load.rgb, base, pickup);
    if (impasto.x > 0.001 && here.z < 0.) {
      // Both flanks are prefiltered at the same footprint as the load.
      float ridge = (mark.b - mark.a) * impasto.y;
      float crest = max(0., ridge);
      float thickness = mark.g - 0.34*paint;
      float stroke = 0.13 * impasto.z + 0.34 * (0.71 * ridge + 0.51 * thickness);
      vec3 drag = vec3(0.065,0.01,-0.055) * impasto.z;
      vec3 sheen = vec3(1.0,0.89,0.72) * 0.21 * crest * (0.21 + pigment.g);
      pigment = max(vec3(0.), pigment + 0.30 * impasto.x * (pigment * (stroke + drag) + sheen));
      pressure *= 1. - impasto.x * 0.14;
    }
    gl_FragColor = vec4(pigment, pressure * (1. - 0.66 * dry));
  }
`;

function screen(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
  return new ShaderPass(new THREE.ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader,
  }));
}

function layer(fine: boolean) {
  const state = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false, count: 3, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  return { fine, state, next: state.clone() };
}

export class StrokeField {
  strength = 1;
  detailed = true;
  readonly travel = new THREE.Vector2();
  private readonly plants = new GrowthField();
  readonly growthWeight = new THREE.Uniform(1);
  readonly depthWeight = new THREE.Uniform(1);
  readonly formFollow = new THREE.Uniform(1);
  // Both media are present together. These independent gains let
  // comparison captures isolate the contribution of each one.
  readonly oilPower = new THREE.Uniform(1);
  readonly washPower = new THREE.Uniform(1);
  readonly closePaint = new THREE.Uniform(1);
  private map = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false, count: 2,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  private readonly layers = [layer(false), layer(true)];
  private lastMap = this.map.clone();
  private readonly toLastClip = new THREE.Uniform(new THREE.Matrix4());
  private readonly lastGuide = new THREE.Uniform<THREE.Texture | null>(null);
  private readonly lastPaint = new THREE.Uniform<THREE.Texture | null>(null);
  private readonly stabilise: ShaderPass;
  private readonly stabiliseRoots: ShaderPass;
  private readonly logFar = new THREE.Uniform(0);
  private readonly read: ShaderPass;
  private readonly step: ShaderPass;
  private readonly strip: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly page = new THREE.Vector2();
  private readonly uniforms = {
    grid: new THREE.Uniform(new THREE.Vector2()),
    depthWeight: this.depthWeight,
    pixel: new THREE.Uniform(new THREE.Vector2()), invSize: new THREE.Uniform(new THREE.Vector2()),
    pressure: new THREE.Uniform(1), fine: new THREE.Uniform(false),
    still: new THREE.Uniform(false), reset: new THREE.Uniform(true), moveClip: new THREE.Uniform(new THREE.Matrix4()),
    previousInverse: new THREE.Uniform(new THREE.Matrix4()), tPrevious: new THREE.Uniform<THREE.Texture | null>(null),
    tOldBrush: new THREE.Uniform<THREE.Texture | null>(null), tOldPigment: new THREE.Uniform<THREE.Texture | null>(null),
    tBrush: new THREE.Uniform<THREE.Texture | null>(null), tPigment: new THREE.Uniform<THREE.Texture | null>(null),
    tParticles: new THREE.Uniform<THREE.Texture | null>(null), tGuide: new THREE.Uniform(this.map.textures[0]),
    tRef: new THREE.Uniform(this.map.textures[1]),
  };
  // Three switches any drawing camera to reversed depth in the world
  // pass. The gameplay camera must keep its conventional projection.
  private readonly canvas = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly last = new THREE.Matrix4();
  private readonly previousVP = new THREE.Matrix4();
  private readonly previousPosition = new THREE.Vector3();
  private readonly previousRotation = new THREE.Quaternion();
  private readonly brush: THREE.Uniform<number>;

  constructor(private readonly view: THREE.PerspectiveCamera, clouds: CloudsEffect, depth: THREE.DepthTexture, shadows: CloudShadowEffect,
              canopy: CloudLight) {
    const near = { tActors: shadows.u('tActorMask'), closePaint: this.closePaint };
    const projection = {
      tOpaque: new THREE.Uniform(depth), logFar: this.logFar,
      clipToView: new THREE.Uniform(view.projectionMatrixInverse), viewToWorld: new THREE.Uniform(view.matrixWorld),
    };
    const u = this.uniforms;
    for (const target of [this.map, this.lastMap]) {
      target.textures[1].minFilter = target.textures[1].magFilter = THREE.LinearFilter;
    }
    const settling = {
      ...near, inputBuffer: new THREE.Uniform(null), tLastPaint: this.lastPaint, tLastGuide: this.lastGuide,
      tGuide: u.tGuide, tRef: u.tRef, reset: u.reset, invSize: u.invSize, toLastClip: this.toLastClip,
      ...projection, tEdgePaint: new THREE.Uniform(pigment()),
      tPencil: EDGE_UNIFORMS.strokeMap, edgePlayer: clouds.uniforms.get('cloudHazePlayer')!,
      oilPower: this.oilPower, textureStrength: clouds.uniforms.get('textureStrength')!,
      pixel: u.pixel, pressure: u.pressure,
    };
    this.stabilise = screen(settle(false), settling);
    this.stabiliseRoots = screen(settle(true), settling);
    this.brush = clouds.uniforms.get('skyBrushwork')!;
    const cloud = (name: string) => clouds.uniforms.get(name)!;
    this.read = screen(analyse, {
      tGrowth: this.plants.texture, havePlants: this.plants.active, growthWeight: this.growthWeight,
      tPuff: cloud('tPuff'), tSoftness: canopy.uniforms.tPuffSoft, tDabs: cloud('tDabs'),
      puffMin: cloud('puffMin'), puffMax: cloud('puffMax'), edgeWash: cloud('edgeWash'), foldWash: clouds.foldWash,
      textureScale: cloud('textureScale'), textureStrength: cloud('textureStrength'),
      depthWeight: this.depthWeight, formFollow: this.formFollow, oilPower: this.oilPower, washPower: this.washPower, pixel: u.pixel,
      ...near, ...projection, inputBuffer: new THREE.Uniform(null),
      tCloudDist: clouds.uniforms.get('tCloudDist')!, tCloudNear: clouds.uniforms.get('tCloudNear')!,
    });
    this.step = screen(advance, { ...u, inputBuffer: new THREE.Uniform(null) });
    const marks = subjectBrush();
    const atlas = new THREE.DataTexture(marks.data, marks.width, marks.height);
    atlas.minFilter = THREE.LinearMipmapLinearFilter;
    atlas.magFilter = THREE.LinearFilter;
    atlas.generateMipmaps = atlas.needsUpdate = true;
    const geometry = new THREE.InstancedBufferGeometry();
    const plane = new THREE.PlaneGeometry(1, 1, 2, 1);
    geometry.setAttribute('position', plane.getAttribute('position'));
    geometry.setIndex(plane.index);
    this.strip = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      uniforms: {
        ...u, ...near, tMarks: new THREE.Uniform(atlas),
        viewToWorld: new THREE.Uniform(view.matrixWorld), sunWorld: cloud('sunWorld'),
      },
      vertexShader: place, fragmentShader: deposit,
      depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    }));
    this.strip.frustumCulled = false;
  }

  capturePlants(renderer: THREE.WebGLRenderer, scene: THREE.Scene, target: { width: number; height: number }) {
    if (this.strength * this.brush.value <= 0 || this.growthWeight.value <= 0 || this.closePaint.value <= 0) {
      this.plants.active.value = false;
      return;
    }
    this.plants.render(renderer, scene, this.view, Math.ceil(target.width / 2), Math.ceil(target.height / 2));
  }

  invalidate() { this.uniforms.reset.value = true; }
  get guide() { return this.map.textures[0]; }

  private lay(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, strokes: THREE.WebGLRenderTarget,
              fine: boolean, amount: number) {
    const u = this.uniforms;
    [u.tParticles.value, u.tBrush.value, u.tPigment.value] = strokes.textures;
    u.fine.value = fine;
    u.pressure.value = amount * (fine ? 0.86 : 0.92);
    this.strip.geometry.instanceCount = strokes.width * strokes.height;
    renderer.setRenderTarget(input);
    renderer.render(this.strip, this.canvas);
  }

  /** With `scene`, the picture is still at the size of the scene. The marks are
   * worked out from that, then `cover` enlarges it into `input` just before
   * they land, so the canvas is never stored and loaded in between. */
  render(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget,
         output: THREE.WebGLRenderTarget, history: THREE.WebGLRenderTarget,
         scene?: THREE.WebGLRenderTarget, cover?: () => void) {
    const { width, height } = input, u = this.uniforms, source = scene ?? input;
    const amount = this.strength * Math.min(1, 1.6 * this.brush.value);
    if (amount <= 0) { this.invalidate(); return false; }
    // Anchor the grid in page pixels. A pacing step changes the raster
    // resolution, but should not reseed every stroke or shift the rows.
    const page = renderer.getSize(this.page);
    const scale = Math.max(0.78, page.y / 800);
    u.invSize.value.set(1 / width, 1 / height);
    u.pixel.value.set(scale / page.x, scale / page.y);
    [this.map, this.lastMap] = [this.lastMap, this.map];
    u.tGuide.value = this.map.textures[0];
    u.tRef.value = this.map.textures[1];
    this.map.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
    this.logFar.value = Math.log2(this.view.far + 1);
    fresh(renderer, this.map);
    this.read.render(renderer, source, this.map);
    // Camera motion in clip space. A stationary camera uses the same
    // centres down to the last bit, even if the lights are edited.
    u.moveClip.value.multiplyMatrices(this.view.projectionMatrix, this.view.matrixWorldInverse).multiply(this.last);
    u.still.value = this.last.equals(this.view.matrixWorld) && u.previousInverse.value.equals(this.view.projectionMatrixInverse);
    // Reuse the previous projection only for continuous camera moves.
    // Reject teleports, resizes and first frames after edits. The FOV
    // varies with airspeed every frame. Keep both projections for zoom.
    const distance = this.view.position.distanceTo(this.previousPosition);
    const cosHalfAngle = Math.min(1, Math.abs(this.view.quaternion.dot(this.previousRotation)));
    const cut = u.reset.value || distance > 28 || cosHalfAngle < 0.99;
    // Approximate pixel travel from rotation and translation. The latter
    // still needs the local view depth, available in the finishing pass.
    const focal = 0.5 * height * this.view.projectionMatrix.elements[5];
    if (cut || u.still.value) this.travel.set(0, 0);
    else this.travel.set(2 * Math.acos(cosHalfAngle) * focal, distance * focal);
    this.previousPosition.copy(this.view.position);
    this.previousRotation.copy(this.view.quaternion);
    const together = !!scene || optimized('strokesTogether');
    for (const layer of this.layers) {
      // A sparse correction layer still resolves the same residual,
      // with fewer nearly transparent strips over flat washes.
      const pitch = scale * (this.detailed ? (layer.fine ? 6.6 : 7.5) : (layer.fine ? 10.8 : 9.3));
      const x = Math.ceil(page.x / pitch), y = Math.ceil(page.y / pitch);
      u.grid.value.set(x, y);
      u.reset.value = cut || layer.state.width !== x || layer.state.height !== y;
      layer.next.setSize(x, y);
      layer.state.setSize(x, y);
      u.fine.value = layer.fine;
      [u.tPrevious.value, u.tOldBrush.value, u.tOldPigment.value] = layer.state.textures;
      fresh(renderer, layer.next);
      this.step.render(renderer, source, layer.next);
      if (!together) this.lay(renderer, input, layer.next, layer.fine, amount);
      [layer.next, layer.state] = [layer.state, layer.next];
    }
    // Both sizes of stroke go down in one visit to the picture. The fine ones
    // then judge lost detail before the broad ones land instead of after.
    cover?.();
    if (together) for (const layer of this.layers) this.lay(renderer, input, layer.state, layer.fine, amount);
    // Use the inverse motion for colour. Never read the target we draw.
    const reset = cut || width !== history.width || height !== history.height;
    u.reset.value = reset;
    this.toLastClip.value.multiplyMatrices(this.previousVP, this.view.matrixWorld);
    this.lastGuide.value = reset ? null : this.lastMap.textures[0];
    this.lastPaint.value = reset ? null : history.texture;
    fresh(renderer, output);
    (scene ? this.stabiliseRoots : this.stabilise).render(renderer, input, output);
    this.previousVP.multiplyMatrices(this.view.projectionMatrix, this.view.matrixWorldInverse);
    this.last.copy(this.view.matrixWorld);
    u.previousInverse.value.copy(this.view.projectionMatrixInverse);
    u.reset.value = false;
    return true;
  }
}
