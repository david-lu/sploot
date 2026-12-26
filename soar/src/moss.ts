import { random } from './world';

export const GARDEN_FROM = 0.64;

// A plant takes a single colour from the layered wash at its root.
// Only the moss samples it across the surface.
export const MOSS_PALETTE = /* glsl */ `
  vec3 washCoords(vec3 p, vec2 facade, float height) {
    vec3 q = vec3(facade.x, height, facade.y) * 0.135 + p * 0.0088;
    return q + q.zxy * vec3(0.21, -0.37, 0.29);
  }

  // Turn a second, smaller wash across the first. It shifts the shape
  // and value of a cushion before we choose its green.
  vec3 mossWash(vec3 uv, vec3 dx, vec3 dy, float farPaint) {
    const mat3 turn = 3.2 * mat3(0.8, 0., 0.6, 0., 1., 0., -0.6, 0., 0.8);
    vec2 broad = textureGrad(washField, uv, dx, dy).rg - 0.5;
    vec2 smaller = textureGrad(washField, turn * uv, turn * dx, turn * dy).rg - 0.5;
    // Leave room for the smaller shapes even at the lightest crowns.
    broad.r /= 1. + 1.8 * abs(broad.r);
    // From above, group the smaller patches into the broad wash.
    return vec3(0.70 * broad.r + mix(0.50, 0.20, farPaint) * smaller.r, broad.g, smaller.g);
  }

  // The broad wash follows the rise from the skirt of a cushion to its top.
  // Use the same filtered growth at the stem and on the surface below it.
  float cushionValue(float wash, float growth) {
    return wash + 0.23 * (growth - 0.67);
  }

  vec3 mossGreen(float value) {
    vec3 green = mix(vec3(0.024, 0.088, 0.039), vec3(0.063, 0.191, 0.042),
                     smoothstep(-0.26, 0.015, value));
    return mix(green, vec3(0.164, 0.336, 0.058), smoothstep(-0.025, 0.255, value));
  }
`;

export const MOSS_DABS = /* glsl */ `
  uniform sampler2D mossDabs;

  // The bed's coordinates on walls facing x, on roofs and on walls facing z.
  // On the sides, use the horizontal run and height in world metres.
  // Match the roof's area per dab (1.25 squared is about 1.57).
  const vec3 MOSS_U[3] = vec3[3](vec3(0., 0., 1.25), vec3(1., 1., -1.), vec3(1.25, 0., 0.));
  const vec3 MOSS_V[3] = vec3[3](vec3(0., 1.25, 0.), vec3(0.57, -0.22, 1.), vec3(0., 1.25, 0.));
  vec2 mossAlong(int i, vec3 p) {
    return vec2(dot(p, MOSS_U[i]), dot(p, MOSS_V[i]));
  }

  // Pick an offset and brush direction at each fixed point in the bed.
  // Rotate the gradients as well so the dabs stay sharp at grazing angles.
  vec2 dabSample(vec2 cell, vec2 uv, vec2 dx, vec2 dy) {
    vec3 h = fract(cell.xyx * vec3(0.1031, 0.1030, 0.0973));
    h += dot(h, h.yzx + 33.33);
    vec3 seed = fract((h.xxy + h.yzz) * h.zyx);
    float angle = 6.2831853 * seed.z;
    float c = cos(angle), s = sin(angle);
    mat2 turn = mat2(c, s, -s, c);
    return textureGrad(mossDabs, turn * uv + seed.xy, turn * dx, turn * dy).rg - 128. / 255.;
  }

  // Blend the three corners of a triangular grid, all at the same scale.
  // Neighbours share both samples on their common edge. Unit-length weights
  // keep the dabs from washing out wherever the samples overlap.
  vec2 stipple(float scale, vec2 along, vec2 dx, vec2 dy) {
    vec2 uv = scale * along;
    dx *= scale;
    dy *= scale;
    vec2 grid = mat2(1., 0., -0.57735, 1.1547) * uv * 1.7;
    vec2 cell = floor(grid), f = fract(grid);
    float w = 1. - f.x - f.y;
    vec2 corner = w < 0. ? cell + 1. : cell;
    vec3 weights = vec3(abs(w), w < 0. ? 1. - f.yx : f);
    weights = normalize(weights * weights);
    return weights.x * dabSample(corner, uv, dx, dy)
         + weights.y * dabSample(cell + vec2(1., 0.), uv, dx, dy)
         + weights.z * dabSample(cell + vec2(0., 1.), uv, dx, dy);
  }

  // Cross-fade two fixed scales so the paint stays anchored in flight.
  vec2 dabMarks(vec2 along, vec2 dx, vec2 dy, float farPaint) {
    vec2 marks = vec2(0.);
    if (farPaint < 1.) marks = stipple(0.38, along, dx, dy);
    if (farPaint > 0.) marks = mix(marks, stipple(0.043, along, dx, dy), farPaint);
    return marks;
  }
`;

// Red carries the paint strokes, green the outline of little moss tufts.
// Both share the same rotations, mipmaps and texture lookups.
export function mossDabs() {
  const size = 512, data = new Uint8ClampedArray(2 * size * size);
  const rand = random(4721);
  const pixel = (x: number, y: number) => 2 * (((y + size) % size) * size + (x + size) % size);
  for (let i = 0; i < data.length; i += 2) data[i] = 128;
  // Short runs of the same green with the paint running out at the end.
  function touch(x: number, y: number, angle: number, r: number, ink: number) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const width = r * (0.42 + 0.32 * rand()), reach = Math.ceil(r + 1);
    for (let j = -reach; j <= reach; j++) for (let k = -reach; k <= reach; k++) {
      const u = (c * k + s * j) / r, v = (c * j - s * k) / width;
      // A broken rim around a solid centre, with a slight taper.
      const d = u * u + v * v * (1 + 0.48 * u);
      if (d >= 1.35) continue;
      const alpha = Math.min(1, Math.max(0, (1.28 - d - 0.35 * rand()) * 1.8));
      const at = pixel(x + k, y + j);
      data[at] += alpha * (ink - data[at]);
    }
  }
  for (let i = 0; i < 810; i++) {
    const x = size * rand(), y = size * rand(), angle = rand() * Math.PI * 2;
    const c = Math.cos(angle), s = Math.sin(angle);
    const load = (rand() < 0.5 ? -1 : 1) * (63 + 55 * rand());
    const count = 2 + Math.floor(4 * rand());
    for (let j = 0; j < count; j++) {
      const run = j * 5.5 + 2.5 * rand(), offset = 7 * (rand() - 0.5);
      const t = j / count;
      touch(Math.round(x + run * c - offset * s), Math.round(y + run * s + offset * c),
        angle + 0.45 + 0.9 * rand(), (4 + 3 * rand()) * (1 - 0.4 * t), 128 + load * (1 - 0.52 * t));
    }
  }
  // A rounded centre with smaller lobes growing out of it. Overlap by
  // height so touching tufts join without a bright seam.
  function lobe(x: number, y: number, r: number, angle: number, aspect: number) {
    const reach = Math.ceil(r);
    const c = Math.cos(angle) / r, s = Math.sin(angle) / r;
    x = Math.round(x);
    y = Math.round(y);
    for (let j = -reach; j <= reach; j++) for (let k = -reach; k <= reach; k++) {
      const u = c * k + s * j, v = (c * j - s * k) / aspect;
      const height = 1 - u * u - v * v;
      if (height <= 0) continue;
      const at = pixel(x + k, y + j) + 1;
      data[at] = Math.max(data[at], 255 * height + 38 * (rand() - 0.5));
    }
  }
  for (let i = 0; i < 194; i++) {
    const x = size * rand(), y = size * rand(), r = 11 + 13 * rand();
    lobe(x, y, r, rand() * Math.PI, 0.82);
    const count = 4 + Math.floor(5 * rand());
    for (let j = 0; j < count; j++) {
      const a = 2 * Math.PI * (j + rand()) / count, d = r * (0.68 + 0.46 * rand());
      const cx = x + d * Math.cos(a), cy = y + d * Math.sin(a), length = r * (0.36 + 0.32 * rand());
      lobe(cx, cy, length, a, 0.70);
      // Short fans of growth follow the outside of each lobe.
      for (let k = -1; k <= 1; k++) {
        const b = a + 0.58 * k + 0.36 * (rand() - 0.5);
        lobe(cx + length * Math.cos(b), cy + length * Math.sin(b), 2.8 + 3.2 * rand(), b, 0.52);
      }
    }
  }
  return { size, data: new Uint8Array(data.buffer) };
}

export const MOSS_COORDS = /* glsl */ `
// Take derivatives before skipping the unplanted parts of the city.
vec3 p = vConcrete.xyz;
vec3 pX = dFdx(p), pY = dFdy(p);
#ifdef CITY_EDGE
  vec3 face = abs(normal * mat3(viewMatrix));
#else
  vec3 face = abs(cross(pX, pY));
#endif
// Weight the wall and roof projections by how squarely the surface faces
// each way. Choosing one would flicker on a face near the tie, such as a
// 45-degree batter or chamfer, where noise in the derivatives decides
// every 2x2 block of pixels. Skip a projection too faint to see.
face /= max(max(face.x, face.y), max(face.z, 1e-30));
vec3 mossWeight = pow(face, vec3(8.));
mossWeight *= step(0.02, mossWeight);
mossWeight /= mossWeight.x + mossWeight.y + mossWeight.z;
// Width of a pixel on this surface, including zoom and foreshortening.
float footprint = 0.;
for (int i = 0; i < 3; i++) {
  vec2 dx = mossAlong(i, pX), dy = mossAlong(i, pY);
  footprint += mossWeight[i] * sqrt(0.5 * (dot(dx, dx) + dot(dy, dy)));
}
// The roof gives even small gardens a few changes of colour. World
// position breaks up long stretches and varies repeated building models.
vec3 patchUV = washCoords(p, vFacade, vShelter.y);
vec3 patchX = dFdx(patchUV), patchY = dFdy(patchUV);
`;

export const MOSS_WASH = /* glsl */ `
// A fine dab spans about 5 cm. Hand off to groups of strokes as it
// shrinks from several pixels down to one.
float farPaint = smoothstep(0.010, 0.052, footprint);
vec3 drift = mossWash(patchUV, patchX, patchY, farPaint);
float distanceM = length(vViewPosition);
// The smaller wash scallops the lip and breaks the long trails down
// the sides. Let some lobes feather out farther than others.
float fringe = (smoothstep(-0.19, 0.19, drift.b) - 0.5) * (1. - 0.20 * farPaint);
float pool = roof.r + 0.48 * (drift.g + fringe);
float reach = 0.017 + 0.23 * max(0.0, pool - 0.25);
float feather = mix(0.10, 0.29, smoothstep(-0.16, 0.18, drift.r));
float cushionCover = smoothstep(0.43 - feather, 0.43 + feather, pool + 0.38 * drift.r);
// Keep a wash of the stem colour under the tufts.
float undercoat = 0.56 * smoothstep(0.27, 0.58, roof.r);
float cover = mix(undercoat, 1., cushionCover) * smoothstep(0.0, 0.15, roof.r)
            * (1.0 - smoothstep(0.0, reach, depth));
`;

export const MOSS_COLOUR = /* glsl */ `
// Let small groups of strokes cross the boundary of each broad shape.
float value = cushionValue(drift.r, roof.r);
float dab = 0.;
float paint = brushwork * (1. - smoothstep(0.22, 0.62, footprint));
if (paint > 0.) {
  // Unit-length weights keep the dabs as strong where projections overlap.
  vec2 marks = vec2(0.);
  for (int i = 0; i < 3; i++) if (mossWeight[i] > 0.)
    marks += mossWeight[i] * dabMarks(mossAlong(i, p), mossAlong(i, pX), mossAlong(i, pY), farPaint);
  marks /= length(mossWeight);
  // Follow the transition between greens and the edge of the moss.
  // Leave the interiors of broad light and dark shapes nearly untouched.
  float transition = 1. - smoothstep(0.055, 0.23, abs(value - 0.06));
  float rim = 4. * cover * (1. - cover);
  dab = paint * marks.r * mix(0.26, 1., max(rim, transition)) * (1. + 0.6 * farPaint);
  // Break the soft skirt into overlapping tufts. Keep the same fine
  // strokes across their tips, with deeper green between them.
  float tuft = cover + rim * (0.56 * marks.g + 0.58 * marks.r - 0.10 * farPaint);
  float tip = smoothstep(0.25, 0.70, tuft);
  // Let the centres catch light above the cooler recesses of the rim.
  value += paint * rim * (0.29 * marks.g - 0.12 * (1. - tip));
  cover = mix(cover, tip, paint);
}
// Push the same soft colour boundary through the little strokes.
value += 0.18 * dab;
// Group the distant greens into lighter crowns and darker recesses.
float crown = smoothstep(0.008, 0.11, value) - 0.5;
vec3 moss = mossGreen(mix(value, 0.24 * crown, 0.30 * farPaint)) * (1. + 0.22 * dab);
`;
