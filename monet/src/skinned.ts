/**
 * A skinned mesh as a sploot layer: skinned on the GPU (each vertex by up to
 * four bones, their matrices in a float texture), shaded in three values
 * (shadow, base, highlight) dragged one into the next, outlined in strokes (see `outline`) and painted in dabs to sit among the
 * strokes (see `paint`); faceted for a low-poly model.
 *
 * Sploot sorts a layer's parts among the splats each by its centre, a part
 * all in front of or all behind each splat. So the mesh is split by bone:
 * each triangle goes with the bone that moves it most, and bones with only
 * a few triangles (fingers, toes, a neck) join their parent's. Each part's
 * centre follows its bone, so a leg can pass behind a trunk while the arm
 * on the near side stays in front of it.
 */
import type { FrameParams, WebGPUModel, Layer, LayerDrawContext, LayerFrameContext, LayerSplats, Vec3 } from 'sploot';
import { MAX_TEXTURES, type SkinnedModel } from './rig';
import { BRUSHES, PRESSURE, Contours, StrokeRenderer, linkProgram, partsOf, type Brush } from './strokes';
import { MAX_SPLATS, sampleSurface, PseudoSplats, splatStyle, type PseudoSplatStyle } from './splats';
import { CharacterEffects, GRADE_GLSL } from './effects';
import { LIGHT_BLENDS, LIGHT_BLEND_GLSL, type LightBlend } from './sidelight';
import type { ColorEffect } from 'sploot';

const vert = /* glsl */ `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in uvec4 aBones;
layout(location = 4) in vec4 aWeights;
layout(location = 5) in vec2 aUV;
layout(location = 6) in float aTexture;  // which texture (-1 none)
layout(location = 7) in float aPart;     // which part of the mesh (see partsOf)
uniform mat4 uModel, uView, uProj;
uniform highp sampler2D uJoints;
out vec3 vPos;
out vec3 vNormal;
out vec3 vColor;
out vec3 vBind;   // where it is on the body (bind space): the paint stays put as it moves
out vec3 vBindN;
out vec2 vUV;
flat out float vTexture;
flat out float vPart;
flat out vec3 vFlatColor;  // (one colour a triangle, for low poly)
mat4 joint(uint i) {
  int x = int(i) * 4;
  return mat4(texelFetch(uJoints, ivec2(x, 0), 0), texelFetch(uJoints, ivec2(x + 1, 0), 0),
              texelFetch(uJoints, ivec2(x + 2, 0), 0), texelFetch(uJoints, ivec2(x + 3, 0), 0));
}
void main() {
  mat4 skin = joint(aBones.x) * aWeights.x + joint(aBones.y) * aWeights.y
            + joint(aBones.z) * aWeights.z + joint(aBones.w) * aWeights.w;
  mat4 mv = uView * uModel * skin;
  vec4 p = mv * vec4(aPos, 1.0);
  vNormal = mat3(mv) * aNormal;
  vPos = p.xyz;
  vColor = aColor;
  vFlatColor = aColor;
  vBind = aPos;
  vBindN = aNormal;
  vUV = aUV;
  vTexture = aTexture;
  vPart = aPart;
  gl_Position = uProj * p;
}`;

// Shaded in three values (shadow, base and a highlight), each change
// between them dragged on with a dry brush's texture (see `rough`), and painted: the surface is covered in dabs (stretched cells of a
// Voronoi pattern on the body, each laid its own way), each a little
// lighter or darker, warmer or cooler, with bristle streaks along it; the
// changes between the values break along them, as a painter's would.
const frag = /* glsl */ `#version 300 es
precision highp float;
in vec3 vPos;
in vec3 vNormal;
in vec3 vColor;
in vec3 vBind;
in vec3 vBindN;
in vec2 vUV;
flat in float vTexture;
flat in float vPart;
flat in vec3 vFlatColor;
uniform highp sampler2DArray uTextures;
uniform float uCutoff[${MAX_TEXTURES}];  // each texture's alpha cutoff
uniform float uSoft[${MAX_TEXTURES}];    // and how soft it's painted (skin, a face: 1)
uniform vec3 uLight;   // toward the key light, view space
uniform vec3 uUp;      // the world's up, view space
uniform bool uFlat;
// The paint's two textures, overlaid (see SkinnedLayer.paint): each its own dabs.
uniform vec2 uPaint[2];   // dabs per model unit, and how much paint (0: none)
// Wobbling the textures: how far their lookup is pushed about (uv units; 0: none), its
// noise's frequency (a model unit), and while the strokes are animated, their step (0: still).
uniform vec2 uTexWobble;
uniform uint uStep;
uniform vec2 uRough;   // how rough, paint-like, the light's edges and the silhouette are (0: smooth); and her roundest part's radius, pixels
uniform vec2 uEdge;    // how far the light's edges wobble (in the light's cosine), and its waves per model unit
uniform vec2 uRagged;  // how deep the silhouette's ragged band is (pixels; 0: smooth), and pixels a model unit
uniform vec4 uJitter[2];  // how much each dab varies: brightness, saturation, hue (radians), warmth
uniform vec3 uDab[2];     // how far the dabs push the light's edges, how strong the bristles, how long a dab is (× its width)
uniform uint uDabStep[2]; // the step its dabs are shaken to (0: still)
uniform vec3 uDiffuse;    // the light's colour on the lit side
uniform vec3 uShadowCol;  // and the shadow's
uniform vec4 uSpec;       // the highlight: colour, and how bright (0: none)
uniform vec3 uSideDir[3];  // toward the lights from her left, right and overhead, view space (see sideLight)
uniform vec4 uSideCol[3];  // each's colour times how bright, and how opaque its blend (0: off)
uniform int uSideMode[3];  // and its blend (see LIGHT_BLENDS)
uniform bool uEdgePass;  // drawing that
uniform bool uSmooth;    // plain diffuse shading: no bands, no paint
uniform bool uUseTex;    // the model's textures (off: its colours alone)
out vec4 o;
${GRADE_GLSL}
${LIGHT_BLEND_GLSL}

uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
uint cellHash(ivec3 c) {
  return hash(uint(c.x) * 73856093u ^ uint(c.y) * 19349663u ^ uint(c.z) * 83492791u);
}
vec3 rand3(uint h) {
  return vec3(float(h & 1023u), float((h >> 10) & 1023u), float((h >> 20) & 1023u)) / 1023.0;
}
// Smooth 1D value noise (for the bristles).
float noise1(float x, float seed) {
  float i = floor(x), f = fract(x);
  float a = float(hash(uint(int(i) + 4096) ^ uint(seed * 65535.0)) & 1023u) / 1023.0;
  float b = float(hash(uint(int(i) + 4097) ^ uint(seed * 65535.0)) & 1023u) / 1023.0;
  return mix(a, b, f * f * (3.0 - 2.0 * f));
}
float fnoise(vec3 q) {
  ivec3 i = ivec3(floor(q));
  vec3 f = fract(q); f = f * f * (3.0 - 2.0 * f);
  float r[8];
  for (int k = 0; k < 8; k++) r[k] = float(cellHash(i + ivec3(k & 1, (k >> 1) & 1, k >> 2)) & 1023u) / 1023.0;
  return mix(mix(mix(r[0], r[1], f.x), mix(r[2], r[3], f.x), f.y),
             mix(mix(r[4], r[5], f.x), mix(r[6], r[7], f.x), f.y), f.z);
}
// A step from one value to the next across [t - w, t + w], textured: a
// pixel takes the next value where the way across is past the brush's
// texture there (tex, 0-1), so the change is dragged on in dry-brush
// streaks rather than blended, hard-edged. (rough 0: a plain smooth step;
// fully dragged from 0.4 up, wider beyond.) Each edge at least about a
// pixel wide, however fast x changes across the picture (a highlight's
// does, sharply): narrower, it would shimmer as the figure moves.
float brushStep(float x, float t, float w, float tex, float rough) {
  float wx = w + fwidth(x);
  float c = smoothstep(t - wx, t + wx, x);
  float wt = 0.03 + 0.75 * fwidth(c - tex);
  return mix(c, smoothstep(tex - wt, tex + wt, c), clamp(rough * 2.5, 0.0, 1.0));
}

// Turned round the colour wheel by a radians (in YIQ, keeping its brightness).
vec3 hueRotate(vec3 c, float a) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 y = toYIQ * c;
  float cs = cos(a), sn = sin(a);
  y.yz = vec2(y.y * cs - y.z * sn, y.y * sn + y.z * cs);
  return toRGB * y;
}

// One texture's dab at q (bind space, in dabs): the nearest of a jittered
// point a cell, each dab stretched along its own direction on the surface
// (so they're strokes, overlapping one way and another, not round cells);
// its randoms (a, b), bristle streaks across it and dry-brush streaks
// along it. (Shaken at each step but 0. Seed 0: the first texture's.)
struct Dab { vec3 a; vec3 b; float bristle; float streak; };
Dab dabAt(vec3 q, vec3 bn, float stretch, uint step, uint seed) {
  ivec3 c0 = ivec3(floor(q));
  float f1 = 1e9;
  uint best = 0u;
  vec3 at = vec3(0.0), dir = vec3(1.0, 0.0, 0.0);
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec3 c = c0 + ivec3(x, y, z);
    uint h = seed == 0u ? cellHash(c) : hash(cellHash(c) ^ seed);
    vec3 pt = vec3(c) + 0.15 + 0.7 * rand3(h);
    vec3 r = rand3(hash(h ^ 0x5bd1e995u)) - 0.5;
    // (Animated: each step the dab shakes in place, moved and turned a little.)
    if (step != 0u) {
      uint s = hash(h ^ (step * 0x9e3779b9u));
      pt += (rand3(s) - 0.5) * 0.3;
      r += (rand3(hash(s ^ 0x68e31da4u)) - 0.5) * 0.5;
    }
    vec3 d = normalize(r - dot(r, bn) * bn + 1e-4);
    vec3 e = q - pt;
    float along = dot(e, d);
    float dist = length(vec2(along / max(stretch, 0.2), length(e - along * d)));
    if (dist < f1) { f1 = dist; best = h; at = pt; dir = d; }
  }
  Dab o;
  o.a = rand3(hash(best));
  o.b = rand3(hash(best ^ 0x27d4eb2du));
  // (And its paint a little different each step.)
  if (step != 0u) o.a = mix(o.a, rand3(hash(best ^ (step * 0x85ebca6bu))), 0.3);
  // Bristle streaks along the dab, varying across it.
  float across = dot(q - at, cross(bn, dir));
  o.bristle = 0.6 * noise1(across * 16.0, o.a.z) + 0.4 * noise1(across * 37.0, o.a.x);
  // Rough: streaks dragged along the dab, a dry brush's, for the light's edges to break along.
  o.streak = fnoise(vec3(dot(q - at, dir) * 1.5, across * 14.0, o.a.z * 50.0));
  return o;
}

void main() {
  // How far in from the silhouette this pixel is, roughly (pixels): how
  // edge-on the surface is over how fast that changes across the picture
  // (near the outline it goes as the root of the distance). (Before any
  // discard, for the derivatives.)
  float edgeOn = abs(dot(normalize(vNormal), normalize(vPos)));
  float inPx = edgeOn / max(2.0 * length(vec2(dFdx(edgeOn), dFdy(edgeOn))), 1e-4);
  // The texture's colour; where it's less opaque than its cutoff (hair
  // cards), nothing, the outline included.
  vec3 tex = vec3(1.0);
  float soft = 0.0;
  if (vTexture >= 0.0) {
    int k = int(vTexture + 0.5);
    // (Wobbled: pushed about by noise on the body, redrawn at each step.)
    vec2 uv = vUV;
    if (uTexWobble.x > 0.0) {
      vec3 wq = vBind * uTexWobble.y + float(uStep % 251u) * vec3(3.7, 1.3, 2.9);
      uv += (vec2(fnoise(wq), fnoise(wq + 17.0)) - 0.5) * 2.0 * uTexWobble.x;
    }
    vec4 t = texture(uTextures, vec3(uv, vTexture));
    if (t.a < uCutoff[k]) discard;
    if (uUseTex) tex = t.rgb;
    soft = uSoft[k];
  }
  vec3 col = (uFlat ? vFlatColor : vColor) * tex;
  // Rough: the silhouette broken, as a brush leaves it: where the surface
  // turns away, gaps by noise on the body (redrawn at each step when the
  // textures wobble). (Before the depth and edge passes, so they match.)
  // (Only as near the outline as a part as round as hers would be: a
  // rounded part's graze g is about √(2d/r) d pixels in from its outline, so
  // there d is about g²r/2. A flat part seen edge-on, a hat's brim from her
  // eye's height, grazes all across, far in from any outline: left whole,
  // not broken up into a lattice.)
  float rough = uRough.x * (1.0 - 0.6 * soft);
  // The noise is in [0,1]. Interior pixels cannot pass the silhouette
  // test, so avoid both 3D noise evaluations there, including in depth.
  float limit = min(rough, 1.0) * 0.32 + max(rough - 1.0, 0.0) * 0.16;
  if (edgeOn < limit && inPx < edgeOn * edgeOn * uRough.y * 0.5) {
    vec3 sq = vBind * uPaint[0].x * 2.5 + float(uStep % 251u) * vec3(1.7, 2.3, 0.9);
    float gap = 0.65 * fnoise(sq) + 0.35 * fnoise(sq * 2.7 + 5.0);
    if (edgeOn < limit * gap) discard;
  }
  // Ragged: the outline bitten into, as a dry brush leaves a painted
  // shape's edge, across a band uRagged.x pixels deep: big notches and
  // fine frayed hairs, noise on the body (redrawn at each step when the
  // textures wobble). Hardly any on soft materials: a face's edge bitten
  // shows what's behind it in the bites, the dark of a collar as stubble.
  if (uRagged.x > 0.0 && inPx < uRagged.x) {
    vec3 rq = vBind * uRagged.y / max(uRagged.x, 0.5) + float(uStep % 251u) * vec3(2.1, 0.7, 1.9);
    float bite = 0.55 * fnoise(rq * 0.35) + 0.3 * fnoise(rq * 1.1 + 3.0) + 0.15 * fnoise(rq * 3.2 + 8.0);
    float reach = smoothstep(0.3, 0.75, bite) * (1.0 - 0.9 * soft);
    if (inPx < uRagged.x * reach) discard;
  }
  if (uEdgePass) {
    // The smooth normal, toward the camera (smooth, so what's judged from
    // it changes smoothly as she moves, not triangle by triangle); and,
    // packed with its z (see EDGE_GLSL), the part it's on and whether
    // it's a soft material, a face.
    vec3 nv = normalize(vNormal);
    nv = faceforward(nv, vPos, nv);
    o = vec4(-vPos.z, nv.xy, 8.0 * vPart + (soft > 0.5 ? 4.0 : 0.0) + nv.z + 2.0);
    return;
  }
  vec3 v = normalize(-vPos);
  // Faceted (low-poly models): the triangle's own normal; else the smooth one.
  vec3 n = uFlat ? normalize(cross(dFdx(vPos), dFdy(vPos))) : normalize(vNormal);
  n = faceforward(n, -v, n);

  // The paint's two textures, overlaid: each pixel in a dab of each (see
  // dabAt), each texture its own size, jitter and steps. (Soft surfaces, a
  // face: hardly any dabs, so no patches of colour.) The first's streaks
  // are what the rough changes and silhouette drag along.
  vec3 bn = normalize(vBindN);
  float paint[2];
  Dab dabs[2];
  for (int i = 0; i < 2; i++) {
    paint[i] = uSmooth ? 0.0 : uPaint[i].y * (1.0 - 0.85 * soft);
    dabs[i] = Dab(vec3(0.5), vec3(0.5), 0.5, 0.5);
    if (paint[i] > 0.0 || (i == 0 && rough > 0.0))
      dabs[i] = dabAt(vBind * uPaint[i].x, bn, uDab[i].z, uDabStep[i], i == 0 ? 0u : 0x2c1b3c6du);
  }
  float bristle = 0.0, keyPush = 0.0;
  for (int i = 0; i < 2; i++) {
    bristle += paint[i] * (dabs[i].bristle - 0.5);
    keyPush += paint[i] * (uDab[i].x * (dabs[i].a.x - 0.5) + 0.14 * uDab[i].y * (dabs[i].bristle - 0.5));
  }
  float streak = dabs[0].streak, ragged = 0.55 * dabs[0].bristle + 0.45 * dabs[0].streak;

  // Three values: shadow, base and the highlight, each change between them
  // dragged on with the brush's texture (rough), across a zone the dabs
  // push about. (Soft surfaces, a face: a wider change, a warmer shadow.)
  // (Rough: big ragged patches too, a little larger than the dabs, so the
  // change's edge isn't a line but tongues and islands of the next value.)
  // (Their size and how far they push the edge: the edge wobble, uEdge.)
  float coarse = 0.5;
  float edge = uSmooth ? 0.0 : uEdge.x * (1.0 - 0.6 * soft);
  if (rough > 0.0 || edge > 0.0) {
    vec3 cq = vBind * uEdge.y + float(uStep % 251u) * vec3(0.7, 1.1, 0.5);
    coarse = 0.6 * fnoise(cq) + 0.4 * fnoise(cq * 2.3 + 9.0);
  }
  float tex1 = clamp(0.5 + (0.6 * ragged + 0.4 * coarse - 0.5) * 3.0, 0.03, 0.97);
  float tex2 = clamp(0.5 + (0.6 * streak + 0.4 * coarse - 0.5) * 3.0, 0.03, 0.97);
  float key = dot(n, uLight) + keyPush + edge * (coarse - 0.5);
  float lit = brushStep(key, 0.1, mix(0.04, 0.45, rough) + 0.15 * soft, tex1, rough);
  // (Smooth: plain diffuse, the light falling off with its angle, wrapped a little round the shadow side.)
  if (uSmooth) lit = clamp((dot(n, uLight) + 0.2) / 1.2, 0.0, 1.0);
  vec3 shade = mix(mix(uShadowCol, vec3(1.0, 0.88, 0.78), 0.5 * soft), uDiffuse, lit);
  // Each dab's paint a little different: lighter or darker, warmer or cooler.
  // (Brightness, warmth, saturation and hue, each by up to its jitter, either way.)
  // (Each texture's in turn, the second over the first.)
  vec3 pc = col;
  for (int i = 0; i < 2; i++) {
    if (paint[i] <= 0.0) continue;
    Dab d = dabs[i];
    vec4 j = uJitter[i];
    pc *= 1.0 + paint[i] * (j.x * (d.a.y - 0.5) + 0.08 * uDab[i].y * (d.bristle - 0.5));
    pc += paint[i] * j.w * (d.a.z - 0.5) * vec3(1.0, 0.2, -0.8);
    if (j.y > 0.0) {
      float lum = dot(pc, vec3(0.299, 0.587, 0.114));
      pc = max(mix(vec3(lum), pc, 1.0 + paint[i] * j.y * (d.b.x - 0.5) * 2.0), 0.0);
    }
    if (j.z > 0.0) pc = max(hueRotate(pc, paint[i] * j.z * (d.b.y - 0.5) * 2.0), 0.0);
  }
  vec3 c = pc * shade;
  // Light from either side and from overhead, the colour seen there (see
  // sidelight.ts), on what's turned well toward it (not what faces the
  // camera: a rim down her sides, over her head and shoulders), its edge
  // dragged as the key light's is, a narrower drag.
  // Each blended over her colour by its own mode (Lighten by default:
  // each channel the lighter of hers and the light's), as opaque as asked.
  for (int i = 0; i < 3; i++) {
    if (uSideCol[i].a <= 0.0) continue;
    float s = dot(n, uSideDir[i]);
    float w = uSmooth ? smoothstep(0.3, 0.6, s) : brushStep(s + 0.1 * bristle, 0.4, mix(0.04, 0.2, rough) + 0.1 * soft, tex1, rough);
    // (None where she faces the camera: an eye's normal leans with the head's curve.)
    w *= 1.0 - smoothstep(0.7, 0.9, n.z);
    c = mix(c, lightBlend(clamp(c, 0.0, 1.0), uSideCol[i].rgb, uSideMode[i]), w * uSideCol[i].a);
  }
  // The highlight: the key light's reflection (smooth: a soft one), fainter on soft surfaces.
  if (uSpec.a > 0.0) {
    float sp = pow(max(dot(n, normalize(uLight + v)), 0.0), mix(60.0, 20.0, soft));
    float hl = uSmooth ? sp : brushStep(sp + 0.15 * bristle, 0.45, mix(0.04, 0.45, rough) + 0.2 * soft, tex2, rough);
    c += uSpec.rgb * uSpec.a * hl * mix(1.0, 0.3, soft);
  }
  // (The lines go over it and its splats: see SkinnedLayer.over.)
  o = vec4(grade(max(c, 0.0)), 1.0);
}`;

interface Part {
  /** First index and index count. */
  start: number;
  count: number;
  /** The slot it follows, and its centre in bind space. */
  slot: number;
  local: Vec3;
}

/**
 * One of the paint's two textures over the toon shading: how many dabs span
 * the figure's height, and how much they vary it (0: none); and, scaled by
 * that, how much each dab varies the colour, up to so much either way:
 * brightness (a share), saturation (a share), hue (degrees) and warmth
 * (toward orange or blue); how far the dabs push the light's edges about
 * (shade, in the light's cosine), how strong the bristle streaks are (1:
 * the default), and how long a dab is, times its width. Animated: its dabs
 * shake in place a few times a second (at the strokes' steps while they're
 * animated, else 6 times a second of its own).
 */
/**
 * The cast shadow's map (see SkinnedLayer.shadowMatrix): the figure's depth
 * from the light, skinned as she's drawn; nothing where a texture is less
 * opaque than its cutoff (hair cards), as when she's drawn.
 */
const shadowFrag = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
flat in float vTexture;
uniform highp sampler2DArray uTextures;
uniform float uCutoff[${MAX_TEXTURES}];
void main() {
  if (vTexture >= 0.0 && texture(uTextures, vec3(vUV, vTexture)).a < uCutoff[int(vTexture + 0.5)]) discard;
}`;

/** The cast shadow's map's size, texels a side. */
export const SHADOW_MAP_SIZE = 1024;

export interface PaintTexture {
  dabs: number;
  amount: number;
  brightness: number;
  saturation: number;
  hue: number;
  warmth: number;
  shade: number;
  bristles: number;
  stretch: number;
  animated: boolean;
}

/** The two textures' defaults: a large one, still, and a small one over it, animated. */
/** One of her three lights: on, how bright (times the colour seen that way), how opaque its blend, and the blend. */
export interface OneLight { on: boolean; strength: number; opacity: number; blend: LightBlend }
/** Her three lights, from her left, her right and overhead (see SkinnedLayer.sideLight). */
export interface SideLights {
  on: boolean;
  source: 'picture' | 'scene';
  spread: number;
  reach: number;
  lights: { left: OneLight; right: OneLight; overhead: OneLight };
}
/** The three lights in the shaders' order. */
export const LIGHT_NAMES = ['left', 'right', 'overhead'] as const;
export const defaultSideLights = (): SideLights => ({
  on: false, source: 'picture', spread: 1, reach: 2,
  lights: {
    left: { on: true, strength: 1.3, opacity: 1, blend: 'lighten' },
    right: { on: true, strength: 1.3, opacity: 1, blend: 'lighten' },
    overhead: { on: true, strength: 1, opacity: 1, blend: 'lighten' },
  },
});

export const defaultPaint: [PaintTexture, PaintTexture] = [
  { dabs: 48, amount: 1, brightness: 0.14, saturation: 0, hue: 0, warmth: 0.035, shade: 0.28, bristles: 1, stretch: 2.6, animated: false },
  { dabs: 140, amount: 0.35, brightness: 0.08, saturation: 0.03, hue: 4, warmth: 0, shade: 0.1, bristles: 1.5, stretch: 2.5, animated: true },
];

/** Steps a second an animated paint texture shakes at while the strokes are still. */
const PAINT_FPS = 6;

export class SkinnedLayer implements Layer {
  visible = true;
  /** Toward the key light, view space (normalised when drawn): from the upper left, in front. */
  light: Vec3 = [-0.45, 0.7, 0.55];
  /** The world's up, for the sky light (set each frame). */
  up: Vec3 = [0, 1, 0];
  /**
   * The shadow she casts on the scene (see shadowMap): the world to the
   * map's clip space (column-major), an orthographic projection looking
   * along the light, set each frame she casts one; null: none.
   */
  shadowMatrix: Float32Array | null = null;
  /**
   * The paint over the toon shading ('painted'): two textures of dabs,
   * the second overlaid on the first (see PaintTexture), so a large still
   * one can carry a small animated one. The first's streaks are what the
   * rough changes and the broken silhouette drag along.
   */
  paint: [PaintTexture, PaintTexture] = [{ ...defaultPaint[0] }, { ...defaultPaint[1] }];
  /** This frame's step for an animated paint texture (set in the depth pass, before any colour). */
  private paintStep = 0;
  /**
   * Wobble the surface, as the lines wobble: the textures' lookup pushed
   * about by noise on the body (`amount`, uv units), and while the strokes
   * are animated (the viewer's setAnimation), redrawn at each of their
   * steps, the paint dabs shaking in place with it, in time with them.
   */
  wobble = { textures: true, amount: 0.006, waves: 30 };
  /**
   * How rough, paint-like, the changes between the three values are (0:
   * smooth; 1: rough; up to 2): the shadow into the base and the base into the
   * highlight dragged on across a wider zone, in dry-brush streaks along
   * each dab, not blended; and the silhouette broken where the surface
   * turns away. Half as much on soft materials, a face.
   */
  rough = 0.6;
  /**
   * The light's edges wobbled: pushed about by big ragged patches, so the
   * change from shadow to light isn't a line but tongues and islands of
   * each (`amount`, in the light's cosine, 0: none; less on soft materials,
   * a face), `waves` of them along the figure's height. Their texture is
   * also what the rough edges drag along.
   */
  edge = { amount: 0.1, waves: 55 };
  /**
   * The silhouette ragged, as a dry brush leaves a painted shape's edge:
   * bitten into, in notches and frayed hairs, across a band this many
   * pixels deep (for a 1000-pixel-high picture; 0: smooth), fixed to the
   * body. Less on soft materials, a face.
   */
  ragged = 4;
  /**
   * How far those bites eat into the outline's lines, against the scene: 0
   * not at all (the line drawn whole over them), 1 as deep as each bite is,
   * in from the line's outer side.
   */
  raggedLines = 0.5;
  /**
   * The lines, as strokes (see strokes.ts): the mesh's contours, where the
   * surface turns away, kept where another part of the figure is behind
   * them (an arm over the coat); round it against the scene, its outer
   * edge, as strong as `outer` (0: none, 1: as the rest); and, optionally,
   * its creases. Their width, pixels for a 1000-pixel-high
   * picture (scaled with the picture; 0 for none), swelling and thinning
   * with the brush's pressure and tapering at the ends; how much darker
   * than the surface's own colour; how far behind a contour the part behind
   * must be for a line, a share of the figure's height (0.1%; less: lines where
   * parts nearly touch, a sleeve on a coat); creases, how sharp a fold
   * draws one (0: none; 1: the gentlest); folds, lines found on the
   * picture where her surface folds sharply inward, a sleeve sewn to the
   * coat, a collar meeting the neck (0: none; more, gentler folds, from 75°
   * to 30°; 0.5 by default); the brush; how far the strokes
   * wobble off the true line (pixels for a 1000-pixel picture) and how many
   * waves along the figure's height. While the strokes are animated (the
   * viewer's setAnimation), the wobble is redrawn at each of their steps, so
   * the lines boil in time with them; otherwise it stays put on the body.
   */
  outline: { width: number; darken: number; gap: number; outer: number; crease: number; folds: number; brush: Brush; wobble: number; wave: number } =
    { width: 3, darken: 0.65, gap: 0.001, outer: 0.7, crease: 0, folds: 0.5, brush: 'pencil', wobble: 1.5, wave: 4 };
  /**
   * The shading's colours (CSS hex): the light's on the lit side, the
   * shadow's, and the highlight's, with how bright it is (0: none); and
   * how strong the light and the shadow are: the lit side's brightness,
   * times its colour (1: as it is), and how deep the shadow is (0: no
   * shadow, the lit side's colour; 1: the shadow's colour; 2: as much
   * deeper again, the same hue).
   */
  colors = { diffuse: '#fdf5de', shadow: '#decfb1', specular: '#fffbe1', shine: 0.25, lightStrength: 1, shadowStrength: 0.65 };
  /**
   * How it's shaded: painted (toon bands, painted over in dabs: see
   * paint), toon (the bands alone), or smooth (plain diffuse light).
   */
  shading: 'painted' | 'toon' | 'smooth' = 'painted';
  /**
   * Her own colour effects (see effects.ts): sploot's stack of colour
   * effects, for her alone, applied to her painted surface, her
   * pseudo-splats and her lines as they're made, under the picture's own.
   */
  readonly grade = new CharacterEffects();
  /**
   * Light from her left, her right and overhead, each coloured by what's
   * seen that way (see sidelight.ts): all on or off; where the colour's
   * found (`source`: `'picture'`, the picture beside her, or `'scene'`,
   * the scene's splats beside her in 3D); how far out to look, `spread`
   * for the picture (its Gaussian a quarter of her height on it, times
   * this) and `reach` for the scene (times her height); and each light's
   * own settings (`lights`). The viewer finds the colours each frame (`sideLit`).
   */
  sideLight: SideLights = defaultSideLights();
  /** This frame's lights, left, right and overhead: toward each (world), and the colour seen there (set by the viewer). */
  sideLit: { dirs: [Vec3, Vec3, Vec3]; colors: [Vec3, Vec3, Vec3] } = { dirs: [[-1, 0, 0], [1, 0, 0], [0, 1, 0]], colors: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] };
  /** Her effects (see `setEffects`). Treat as read-only. */
  get effects(): ColorEffect[] { return this.grade.effects; }
  /** Her effects, top first, or a name from sploot's `effectPresets`; null clears them. */
  setEffects(effects: ColorEffect[] | string | null) {
    this.grade.set(effects);
    this.strokesStale = true;
  }
  /** Its textures (off: the model's colours alone). */
  textures = true;
  /**
   * Pseudo-splat (see splats.ts): the figure partly re-made as Gaussian
   * splats taken from its mesh (where the camera sees it), painted by the
   * scene's rules among its splats: how filled the surface is, and the
   * splats' size, shape, opacity, colour and so on.
   */
  pseudoSplat: PseudoSplatStyle = splatStyle();
  private surface?: ReturnType<typeof sampleSurface>;
  private pseudo: PseudoSplats | null = null;
  /** The figure's depth and normals, for the lines and the splats (drawn once a frame, for the pose and view `edgesKey`). */
  private edges: { tex: WebGLTexture; depth: WebGLRenderbuffer; fbo: WebGLFramebuffer; w: number; h: number; ok: boolean } | null = null;
  /** The cast shadow's map, its program, and the pose and light it was drawn for. */
  private shadowGpu: {
    tex: WebGLTexture; fbo: WebGLFramebuffer; prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null>;
    version: number; model: Float32Array; light: Float32Array;
  } | null = null;
  private readonly edgesKey = {
    version: -1, model: new Float32Array(16), view: new Float32Array(16), proj: new Float32Array(16),
    rough: 0, ragged: 0, dabs: 0, wobble: 0, waves: 0, step: 0,
  };
  /** The lines are to be drawn again (once a frame, before the first part's colour). */
  private strokesStale = true;
  /** The model's height, model units (for the dabs' size), and its middle's height. */
  private height = 1;
  private mid = 0;
  private contours: Contours | null = null;
  private contourVersion = -1;
  private contourEye = new Float64Array(3);
  private contourCrease = -1;
  private strokes: StrokeRenderer | null = null;
  /** Column-major: the model's space to the world's. */
  readonly matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  private model: SkinnedModel | null = null;
  private parts: Part[] = [];
  private joints = new Float32Array(16);
  private version = 0;
  private centerBuf = new Float32Array(0);
  /** How much nearer than its centre each part is sorted, world units (see Layer.nearer). */
  readonly near: Float32Array = new Float32Array(0);
  private gl: WebGL2RenderingContext | null = null;
  private gpu: {
    prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null>;
    lastPass?: LayerDrawContext;
    vao: WebGLVertexArrayObject; bufs: WebGLBuffer[]; tex: WebGLTexture; uploaded: number; slots: number; count: number;
    textures: WebGLTexture | null; cutoffs: Float32Array; softs: Float32Array;
  } | null = null;

  /** Draw this model (its parts are worked out here). */
  setModel(model: SkinnedModel) {
    this.disposeGpu();
    this.model = model;
    this.surface = undefined;
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < model.positions.length; i += 3) { lo = Math.min(lo, model.positions[i]); hi = Math.max(hi, model.positions[i]); }
    this.height = hi > lo ? hi - lo : 1;
    this.mid = (lo + hi) / 2;
    this.contours = null;
    this.parts = splitParts(model);
    (this as { near: Float32Array }).near = new Float32Array(this.parts.length);
    this.joints = new Float32Array(model.slots.length * 16);
    for (let i = 0; i < model.slots.length; i++) this.joints.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], i * 16);
    this.version++;
  }

  get partCount() {
    return this.parts.length;
  }

  /** Each part's bone slot and centre (bind space). */
  partBones(): { slot: number; local: Vec3 }[] {
    return this.parts.map((p) => ({ slot: p.slot, local: p.local }));
  }

  nearer(): ArrayLike<number> {
    return this.near;
  }

  /** This frame's skinning matrices (16 per slot, model space) and model matrix (copied). */
  setPose(slotMatrices: Float32Array, matrix: ArrayLike<number>) {
    this.joints.set(slotMatrices.subarray(0, this.joints.length));
    this.matrix.set(matrix);
    this.version++;
  }

  centers(): ArrayLike<number> {
    const n = this.parts.length;
    if (this.centerBuf.length !== n * 3) this.centerBuf = new Float32Array(n * 3);
    const c = this.centerBuf, j = this.joints, m = this.matrix;
    this.parts.forEach((p, i) => {
      const o = p.slot * 16, [x, y, z] = p.local;
      // Skinned (the part's bone), then into the world.
      const sx = j[o] * x + j[o + 4] * y + j[o + 8] * z + j[o + 12];
      const sy = j[o + 1] * x + j[o + 5] * y + j[o + 9] * z + j[o + 13];
      const sz = j[o + 2] * x + j[o + 6] * y + j[o + 10] * z + j[o + 14];
      c[i * 3] = m[0] * sx + m[4] * sy + m[8] * sz + m[12];
      c[i * 3 + 1] = m[1] * sx + m[5] * sy + m[9] * sz + m[13];
      c[i * 3 + 2] = m[2] * sx + m[6] * sy + m[10] * sz + m[14];
    });
    return c;
  }

  /**
   * This frame's pseudo-splats (see splats.ts): the figure's front surface
   * drawn, then the splats seen from the camera written, packed, for the
   * renderer to paint among the scene's.
   */
  splats(ctx: LayerFrameContext): LayerSplats | null {
    const ps = this.pseudoSplat, model = this.model;
    // (Her shadow's map first, before the scene's splats read it.)
    if (model && model.indices.length && this.shadowMatrix) this.drawShadow(ctx.gl, model, this.shadowMatrix);
    if (!model || !model.indices.length || ((!ps.fill.on || ps.fill.amount <= 0) && (!ps.outline.on || ps.outline.amount <= 0))) return null;
    const g = this.prepare(ctx.gl, model);
    const { diffuse, shadow, spec, sideDir, sideCol, sideMode } = this.setUniforms(ctx.gl, g, model, ctx);
    this.ensureEdges(ctx, g.count);
    ctx.gl.bindVertexArray(null);
    if (!this.edges?.ok) return null;
    this.pseudo ??= new PseudoSplats(ctx.gl, model);
    const count = this.pseudo.write({
      ctx, model: this.matrix, joints: g.tex, textures: g.textures, cutoffs: g.cutoffs, softs: g.softs, useTex: this.textures, edges: this.edges.tex,
      style: ps, height: this.height, light: this.light, diffuse, shadow, spec, sideDir, sideCol, sideMode,
      fine: this.fineness(ctx), grade: this.grade.bind(ctx.gl),
    });
    return count ? { texture: this.pseudo.texture, count } : null;
  }

  webgpu(f: FrameParams): WebGPUModel | null {
    const m = this.model;
    if (!m?.indices.length) return null;
    const boil = f.boil?.step ?? null;
    this.paintStep = ((boil ?? Math.floor(performance.now() * PAINT_FPS / 1000)) % 65521) + 1;
    const n = m.positions.length / 3;
    const result: WebGPUModel = {
      key: m, indices: partIndices.get(m)!, joints: this.joints, parts: this.parts,
      attributes: [m.positions, m.normals, m.colors, m.bones, m.weights,
        m.uvs ?? new Float32Array(2 * n), m.textureOf ?? new Float32Array(n).fill(-1), partsOf(m)],
      textures: (m.textures ?? []).slice(0, MAX_TEXTURES), grade: this.grade.table,
      uniforms: { ...this.paintUniforms(m, { ...f, boil }), uModel: this.matrix, uView: f.view, uProj: f.proj },
      shadowSize: this.shadowMatrix ? SHADOW_MAP_SIZE : 0,
    };
    const style = this.pseudoSplat;
    const clamp = (v: number) => Math.min(Math.max(v, 0), 1);
    const passes = [style.fill, style.outline].flatMap((k, outline) => {
      if (!k.on || k.amount <= 0) return [];
      const points = this.surface ??= sampleSurface(m, MAX_SPLATS);
      const uCount = Math.round(clamp(k.amount) * points.samples.length / 16);
      if (!uCount) return [];
      const px = this.fineness(f) * f.height / 1000;
      return [{
        uCount, uOutline: outline, uFacing: +(!outline && style.fill.facing === 'camera'),
        uLit: +(style.shading === 'lit'), uViewInv: invert(f.view), uViewport: [f.width, f.height],
        uPixel: 2 / (f.proj[5] * f.height), uStep: boil === null ? 0 : boil % 65521 + 1,
        uBand: Math.max(clamp(style.outline.band), 0.01), uFlow: outline ? 0 : clamp(style.fill.flow),
        uShape: [Math.max(k.size, 1e-4) * this.height, clamp(k.sizeJitter), Math.max(k.stretch, 1), Math.max(k.lift, 0)],
        uSizePx: [Math.max(k.minSize, 0.1) * px, Math.max(k.maxSize, 0.1) * px], uOpacity: clamp(k.opacity),
        uLod: Math.max(Math.log2(Math.max(k.size, 1e-4) * 1024) - 1, 0),
        uJit: [Math.max(k.brightness, 0), Math.max(k.hue, 0) * Math.PI / 180],
      }];
    });
    if (passes.length) result.pseudo = { ...this.surface!, passes };
    const o = this.outline;
    if (o.width <= 0) return result;
    this.updateContours(f);
    const fine = this.fineness(f), px = this.pxPerUnit(f);
    const scale = Math.hypot(this.matrix[4], this.matrix[5], this.matrix[6]) * this.height;
    const width = Math.max(o.width * f.height / 1000 * fine, 1);
    const inner = 0.4 + 0.6 * clamp((fine - 0.3) / 0.45);
    const folds = clamp(o.folds ?? 0);
    result.lines = {
      contours: this.contours!, folds: folds > 0,
      uniforms: {
        uViewport: [0, 0, f.width, f.height],
        uA: [width, Math.max(o.gap, 1e-4) * scale, Math.max(o.wobble, 0) * fine * f.height / 1000, Math.max(o.wave, 0) / this.height],
        uB: [px, width * 6, boil === null ? 0 : (boil % 251) + 1, PRESSURE[o.brush] ?? 0.5],
        uTol: 0.001 * scale, uReach: Math.max(2 * width, 8, 0.006 * this.height * px),
        uOuter: clamp(o.outer ?? 0), uInner: inner, uBrush: Math.max(0, BRUSHES.indexOf(o.brush)), uDarken: clamp(o.darken),
        uBite: [Math.max(this.ragged, 0) * f.height / 1000, clamp(this.raggedLines),
          this.wobble.textures && boil !== null ? ((boil % 65521) + 1) % 251 : 0],
        uPix: 2 / (f.proj[5] * f.height), uK: Math.max(width, 1.5),
        uM: Math.tan(((75 - 45 * folds) * Math.PI) / 360), uStrength: clamp(o.darken) * inner,
      },
    };
    return result;
  }

  /** The index buffer is contiguous in part order. Only the colour draws
   * need to be interleaved with the scene's splats. */
  drawDepth(count: number, ctx: LayerDrawContext) {
    const last = this.parts[count - 1];
    if (last) this.drawRange(0, last.start + last.count, ctx);
  }

  draw(part: number, ctx: LayerDrawContext) {
    const p = this.parts[part];
    if (p) this.drawRange(p.start, p.count, ctx);
  }

  private drawRange(start: number, count: number, ctx: LayerDrawContext) {
    const model = this.model;
    if (!model || !count) return;
    const gl = ctx.gl;
    const g = this.prepare(gl, model);
    if (ctx.pass === 'depth') {
      this.strokesStale = true;
      this.paintStep = ctx.boil !== null ? (ctx.boil % 65521) + 1 : (Math.floor(performance.now() * PAINT_FPS / 1000) % 65521) + 1;
    }
    // Uniforms belong to the program and survive intervening draws.
    // Texture units and vertex bindings belong to the context.
    if (g.lastPass !== ctx || g.uploaded !== this.version) {
      this.setUniforms(gl, g, model, ctx);
      // The edge branch stops after the same alpha and silhouette tests,
      // before any of the paint and lighting work. Colour writes are masked.
      if (ctx.pass === 'depth') gl.uniform1i(g.u.uEdgePass, 1);
      g.lastPass = ctx;
    } else {
      this.bindModel(gl, g);
      this.grade.bind(gl);
    }
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, start * 4);
    gl.bindVertexArray(null);
  }

  /**
   * The lines, over the figure and its pseudo-splats both (see Layer.over):
   * once a frame, the figure's depth and normals, then this frame's
   * contours and the strokes, checked against them, drawn into their
   * texture; then that laid over the picture, reaching past her
   * silhouette (the outer edge's line, half outside it).
   */
  over(ctx: LayerDrawContext) {
    const model = this.model;
    const line = this.outline.width * ctx.height / 1000;
    if (!model || !model.indices.length || line <= 0) return;
    const gl = ctx.gl;
    const g = this.prepare(gl, model);
    this.setUniforms(gl, g, model, ctx);
    if (this.strokesStale || !this.strokes?.tex) {
      this.strokesStale = false;
      this.ensureEdges(ctx, g.count);
      if (!this.edges?.ok) return;
      this.updateContours(ctx);
      this.drawStrokes(gl, ctx, g, line);
    }
    gl.bindVertexArray(null);
    this.strokes?.overlay();
  }

  /**
   * The cast shadow's map: a depth texture of her from the light (see
   * shadowMatrix), drawn once each pose and light; null until it's first
   * drawn. For sploot's CastShadow.
   */
  get shadowMap(): WebGLTexture | null {
    return this.shadowGpu?.tex ?? null;
  }

  /** Her depth from the light into the shadow's map (see shadowMap), if the pose or the light moved. */
  private drawShadow(gl: WebGL2RenderingContext, model: SkinnedModel, matrix: Float32Array) {
    const g = this.prepare(gl, model);
    let s = this.shadowGpu;
    if (!s) {
      const prog = linkProgram(gl, vert, shadowFrag, 'skinned shadow');
      const u: Record<string, WebGLUniformLocation | null> = {};
      for (const name of ['uModel', 'uView', 'uProj', 'uJoints', 'uTextures', 'uCutoff']) u[name] = gl.getUniformLocation(prog, name);
      const tex = gl.createTexture()!;
      // (Made on unit 2, not 0: the joints are there.)
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      const fbo = gl.createFramebuffer()!;
      const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
      gl.useProgram(prog);
      gl.uniform1i(u.uTextures, 1);
      gl.uniform1fv(u.uCutoff, g.cutoffs);
      gl.uniformMatrix4fv(u.uView, false, IDENTITY);
      s = this.shadowGpu = { tex, fbo, prog, u, version: -1, model: new Float32Array(16), light: new Float32Array(16) };
    }
    if (s.version === this.version && s.model.every((x, i) => x === this.matrix[i]) && s.light.every((x, i) => x === matrix[i])) return;
    s.version = this.version;
    s.model.set(this.matrix);
    s.light.set(matrix);
    const fbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const vp = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const blend = gl.isEnabled(gl.BLEND), depth = gl.isEnabled(gl.DEPTH_TEST), cull = gl.isEnabled(gl.CULL_FACE);
    const mask = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean, func = gl.getParameter(gl.DEPTH_FUNC) as number;
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.viewport(0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(s.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
    if (g.uploaded !== this.version) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, g.slots * 4, 1, gl.RGBA, gl.FLOAT, this.joints);
      g.uploaded = this.version;
    }
    // (Unit 1 for the textures whether or not there are any: left on 0, they'd clash with the joints.)
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, g.textures);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniformMatrix4fv(s.u.uModel, false, this.matrix);
    gl.uniformMatrix4fv(s.u.uProj, false, matrix);
    gl.bindVertexArray(g.vao);
    gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(vp[0], vp[1], vp[2], vp[3]);
    gl.depthMask(mask);
    gl.depthFunc(func);
    if (blend) gl.enable(gl.BLEND);
    if (!depth) gl.disable(gl.DEPTH_TEST);
    if (cull) gl.enable(gl.CULL_FACE);
  }

  /** The model on the GPU, for this context (made again for a new one). */
  private prepare(gl: WebGL2RenderingContext, model: SkinnedModel): NonNullable<SkinnedLayer['gpu']> {
    if (this.gl !== gl) {
      this.disposeGpu();
      this.gl = gl;
    }
    return (this.gpu ??= this.upload(gl, model));
  }

  private bindModel(gl: WebGL2RenderingContext, g: NonNullable<SkinnedLayer['gpu']>) {
    gl.useProgram(g.prog);
    gl.bindVertexArray(g.vao);
    if (g.textures) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, g.textures);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
  }

  /** Bind the figure and set its uniforms for this view. */
  private setUniforms(gl: WebGL2RenderingContext, g: NonNullable<SkinnedLayer['gpu']>, model: SkinnedModel,
    ctx: Pick<LayerDrawContext, 'view' | 'proj' | 'height' | 'boil'>) {
    this.bindModel(gl, g);
    g.lastPass = undefined;
    if (g.uploaded !== this.version) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, g.slots * 4, 1, gl.RGBA, gl.FLOAT, this.joints);
      g.uploaded = this.version;
    }
    gl.uniformMatrix4fv(g.u.uModel, false, this.matrix);
    gl.uniformMatrix4fv(g.u.uView, false, ctx.view as Float32Array);
    gl.uniformMatrix4fv(g.u.uProj, false, ctx.proj as Float32Array);
    const u = this.paintUniforms(model, ctx);
    gl.uniform1f(g.u.uGradeSize, this.grade.bind(gl));
    gl.uniform3fv(g.u.uLight, u.uLight);
    gl.uniform3fv(g.u.uUp, u.uUp);
    gl.uniform1i(g.u.uFlat, u.uFlat);
    gl.uniform2fv(g.u.uPaint, u.uPaint);
    gl.uniform4fv(g.u.uJitter, u.uJitter);
    gl.uniform3fv(g.u.uDab, u.uDab);
    gl.uniform1uiv(g.u.uDabStep, u.uDabStep);
    gl.uniform2fv(g.u.uRough, u.uRough);
    gl.uniform2fv(g.u.uEdge, u.uEdge);
    gl.uniform2fv(g.u.uRagged, u.uRagged);
    gl.uniform2fv(g.u.uTexWobble, u.uTexWobble);
    gl.uniform1ui(g.u.uStep, u.uStep);
    gl.uniform1i(g.u.uSmooth, u.uSmooth);
    gl.uniform1i(g.u.uUseTex, u.uUseTex);
    gl.uniform3fv(g.u.uDiffuse, u.uDiffuse);
    gl.uniform3fv(g.u.uShadowCol, u.uShadowCol);
    gl.uniform4fv(g.u.uSpec, u.uSpec);
    gl.uniform3fv(g.u.uSideDir, u.uSideDir);
    gl.uniform4fv(g.u.uSideCol, u.uSideCol);
    gl.uniform1iv(g.u.uSideMode, u.uSideMode);
    gl.uniform1i(g.u.uEdgePass, 0);
    return { diffuse: u.uDiffuse, shadow: u.uShadowCol, spec: u.uSpec, sideDir: u.uSideDir, sideCol: u.uSideCol, sideMode: u.uSideMode };
  }

  private paintUniforms(model: SkinnedModel, ctx: Pick<LayerDrawContext, 'view' | 'proj' | 'height' | 'boil'>) {
    const [lx, ly, lz] = this.light, l = Math.hypot(lx, ly, lz) || 1;
    const uLight = [lx / l, ly / l, lz / l];
    // The world's up in view space.
    const v = ctx.view, [ux, uy, uz] = this.up;
    const vx = v[0] * ux + v[4] * uy + v[8] * uz, vy = v[1] * ux + v[5] * uy + v[9] * uz, vz = v[2] * ux + v[6] * uy + v[10] * uz;
    const vl = Math.hypot(vx, vy, vz) || 1;
    const uUp = [vx / vl, vy / vl, vz / vl];
    const uFlat = model.flat ? 1 : 0;
    const pt = this.paint, painted = this.shading === 'painted';
    const uPaint = pt.flatMap((p) => [Math.max(p.dabs, 1) / this.height, painted ? Math.max(p.amount, 0) : 0]);
    const uJitter = pt.flatMap((p) => [Math.max(p.brightness, 0), Math.max(p.saturation, 0), (Math.max(p.hue, 0) * Math.PI) / 180, Math.max(p.warmth, 0)]);
    const uDab = pt.flatMap((p) => [Math.max(p.shade, 0), Math.max(p.bristles, 0), Math.max(p.stretch, 0.2)]);
    const uDabStep = pt.map((p) => (p.animated ? this.paintStep : 0));
    // (Her roundest part, her middle: about an eighth of her height across, as a radius.)
    const px = this.pxPerUnit(ctx);
    const uRough = [Math.min(Math.max(this.rough, 0), 2), 0.12 * this.height * px];
    const uEdge = [Math.max(this.edge.amount, 0), Math.max(this.edge.waves, 1) / this.height];
    const uRagged = [Math.max(this.ragged, 0) * ctx.height / 1000, px];
    const wob = this.wobble.textures;
    const uTexWobble = [wob ? Math.max(this.wobble.amount, 0) : 0, this.wobble.waves / this.height];
    const uStep = wob && ctx.boil !== null ? (ctx.boil % 65521) + 1 : 0;
    const uSmooth = this.shading === 'smooth' ? 1 : 0;
    const uUseTex = this.textures ? 1 : 0;
    const col = this.colors, [dr, dg, db] = hex(col.diffuse), [sr, sg, sb] = hex(col.shadow), [hr, hg, hb] = hex(col.specular);
    // The lit side, as bright as asked; the shadow, the base light's colour
    // times its own share of it, raised to the strength (0: none; 1: its colour).
    const light = Math.max(col.lightStrength ?? 1, 0), depth = Math.max(col.shadowStrength ?? 1, 0);
    const dark = (s: number, d: number) => d * Math.pow(Math.min(s / Math.max(d, 1e-3), 4), depth);
    const diffuse: [number, number, number] = [dr * 1.08 * light, dg * 1.08 * light, db * 1.08 * light];
    const shadow: [number, number, number] = [dark(sr, dr * 1.08), dark(sg, dg * 1.08), dark(sb, db * 1.08)];
    const spec: [number, number, number, number] = [hr, hg, hb, Math.max(col.shine, 0)];
    // The three lights: their directions into view space, their colours times how bright, how opaque and their blends.
    const sl = this.sideLight, sideDir = new Float32Array(9), sideCol = new Float32Array(12), sideMode = new Int32Array(3);
    for (let i = 0; i < 3; i++) {
      const one = sl.lights[LIGHT_NAMES[i]], on = sl.on && one.on, k = Math.max(one.strength, 0);
      sideMode[i] = Math.max(0, LIGHT_BLENDS.indexOf(one.blend));
      const [x, y, z] = this.sideLit.dirs[i], c = this.sideLit.colors[i];
      const dx = v[0] * x + v[4] * y + v[8] * z, dy = v[1] * x + v[5] * y + v[9] * z, dz = v[2] * x + v[6] * y + v[10] * z;
      const dl = Math.hypot(dx, dy, dz) || 1;
      sideDir.set([dx / dl, dy / dl, dz / dl], i * 3);
      sideCol.set([c[0] * k, c[1] * k, c[2] * k, on ? Math.min(Math.max(one.opacity, 0), 1) : 0], i * 4);
    }
    return { uLight, uUp, uFlat, uPaint, uJitter, uDab, uDabStep, uRough, uEdge, uRagged,
      uTexWobble, uStep, uSmooth, uUseTex, uDiffuse: diffuse, uShadowCol: shadow, uSpec: spec,
      uSideDir: sideDir, uSideCol: sideCol, uSideMode: sideMode };
  }

  /** The figure's depth and normals for this pose, view and target (drawn once for them: see drawEdges). */
  private ensureEdges(ctx: LayerDrawContext | LayerFrameContext, count: number) {
    // Both calls use the renderer's full target. Compare the actual inputs
    // to the silhouette, including zoom and animated texture cutouts.
    const key = this.edgesKey, { view, proj, width, height, boil } = ctx;
    const wobble = this.wobble.textures ? this.wobble.amount : 0;
    const step = this.wobble.textures && boil !== null ? boil % 65521 + 1 : 0;
    const dabs = this.paint[0].dabs;
    if (key.version === this.version && this.edges?.w === width && this.edges.h === height &&
        key.rough === this.rough && key.ragged === this.ragged && key.dabs === dabs &&
        key.wobble === wobble && key.waves === this.wobble.waves && key.step === step &&
        key.view.every((v, i) => v === view[i]) && key.proj.every((v, i) => v === proj[i]) &&
        key.model.every((v, i) => v === this.matrix[i])) return;
    this.drawEdges(ctx.gl, count);
    key.version = this.version;
    key.model.set(this.matrix); key.view.set(view); key.proj.set(proj);
    key.rough = this.rough; key.ragged = this.ragged; key.dabs = dabs;
    key.wobble = wobble; key.waves = this.wobble.waves; key.step = step;
  }

  /** Pixels a model unit, at the figure's middle. */
  /**
   * How fine her touches are drawn, the lines' and the splats': as she
   * stands about 0.6 of the picture's height, 1; finer as she's smaller on
   * it (a fixed width would swamp her far off), a little bolder close up.
   */
  private fineness(ctx: { view: ArrayLike<number>; proj: ArrayLike<number>; height: number }) {
    const tall = this.height * this.pxPerUnit(ctx);
    return Math.min(Math.max(Math.pow(tall / (0.6 * ctx.height), 0.75), 0.3), 1.25);
  }

  private pxPerUnit(ctx: { view: ArrayLike<number>; proj: ArrayLike<number>; height: number }) {
    const m = this.matrix, v = ctx.view;
    const scale = Math.hypot(m[4], m[5], m[6]);
    const wx = m[4] * this.mid + m[12], wy = m[5] * this.mid + m[13], wz = m[6] * this.mid + m[14];
    const vz = v[2] * wx + v[6] * wy + v[10] * wz + v[14];
    const h = ctx.height;
    return (ctx.proj[5] * h / 2 / Math.max(-vz, 1e-4)) * scale;
  }

  /** This frame's contours and creases, found on the mesh as it's posed (for the lines). */
  private updateContours(ctx: Pick<LayerDrawContext, 'view'>) {
    const o = this.outline, m = this.matrix;
    this.contours ??= new Contours(this.model!);
    // The eye in model space.
    const v = ctx.view;
    const cam = [0, 1, 2].map((i) => -(v[i * 4] * v[12] + v[i * 4 + 1] * v[13] + v[i * 4 + 2] * v[14]));
    const inv = invert(m);
    const eye = [0, 1, 2].map((i) => inv[i] * cam[0] + inv[4 + i] * cam[1] + inv[8 + i] * cam[2] + inv[12 + i]);
    const crease = Math.min(Math.max(o.crease, 0), 1);
    // A new paint step or focal length changes the drawing of a ribbon,
    // but not the curves on the model or their vertex buffers.
    if (this.contourVersion === this.version && this.contourCrease === crease &&
        this.contourEye.every((v, i) => v === eye[i])) return;
    this.contours.update(this.joints, eye, crease > 0 ? Math.cos(1.3 + (0.35 - 1.3) * crease) : NaN);
    this.contourVersion = this.version;
    this.contourCrease = crease;
    this.contourEye.set(eye);
  }

  /** This frame's strokes, drawn into their texture (the contours found first: see updateContours). */
  private drawStrokes(gl: WebGL2RenderingContext, ctx: LayerDrawContext, g: NonNullable<SkinnedLayer['gpu']>, line: number) {
    const o = this.outline, m = this.matrix;
    this.strokes ??= new StrokeRenderer(gl);
    // Pixels a model unit, at the figure's middle; and the gap and tolerance in view units.
    const scale = Math.hypot(m[4], m[5], m[6]);
    const vp = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const pxPerUnit = this.pxPerUnit(ctx);
    // As a drawing's lines are, finer the smaller she's drawn: the width
    // (and wobble) as set when she's 60% of the picture's height, less as
    // she shrinks (as her height to the ¾, to 30%), a little more close up,
    // never under a pixel. And how far out from a contour to look for more
    // of her behind it: a little of her height on the picture, as the
    // smooth contour lies inside the triangles' silhouette by about that.
    const fine = this.fineness(ctx), tall = this.height * pxPerUnit;
    const width = Math.max(line * fine, 1);
    this.strokes.draw(this.contours!, {
      model: m, view: ctx.view as Float32Array, proj: ctx.proj as Float32Array, viewport: vp,
      edges: this.edges!.tex, textures: g.textures, cutoffs: g.cutoffs, softs: g.softs, useTex: this.textures, style: o,
      // (Far off, the lines inside her lighter, as a small figure's are drawn:
      // her outline holds her shape, and her folds and seams, all crowded
      // into a few pixels, would make a tangle of her.)
      inner: 0.4 + 0.6 * Math.min(Math.max((fine - 0.3) / 0.45, 0), 1),
      width, reach: Math.max(2 * width, 8, 0.006 * tall), gap: Math.max(o.gap, 1e-4) * this.height * scale, tol: 0.001 * this.height * scale,
      wobble: Math.max(o.wobble, 0) * fine * ctx.height / 1000, waves: Math.max(o.wave, 0) / this.height, pxPerUnit,
      seed: ctx.boil === null ? 0 : (ctx.boil % 251) + 1, grade: this.grade.bind(gl),
      // (The silhouette's bites, as the figure's shader makes them, there.)
      bite: { depth: Math.max(this.ragged, 0) * ctx.height / 1000, eat: Math.min(Math.max(this.raggedLines, 0), 1),
        step: this.wobble.textures && ctx.boil !== null ? ((ctx.boil % 65521) + 1) % 251 : 0 },
    });
  }

  /**
   * The whole figure's view depth and normals (into a float texture the
   * size of the target, its front surfaces only: depth, then the normal, its
   * z packed with its part and whether it's soft, see EDGE_GLSL), the GL
   * state put back after (with the
   * program and the figure's vertices still bound). Full floats: a half
   * float keeps a depth of 2 to only 2 mm, more than a pixel on her there,
   * so everything judged from the depth a pixel or two apart (the lines'
   * visibility, the folds, the pseudo-splats') would be rounding, flickering
   * as she breathes.
   */
  private drawEdges(gl: WebGL2RenderingContext, count: number) {
    const fbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const vp = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const blend = gl.isEnabled(gl.BLEND), depth = gl.isEnabled(gl.DEPTH_TEST);
    const mask = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean, func = gl.getParameter(gl.DEPTH_FUNC) as number;
    const w = vp[0] + vp[2], h = vp[1] + vp[3];
    let e = this.edges;
    if (!e || e.w !== w || e.h !== h) {
      if (e) { gl.deleteTexture(e.tex); gl.deleteRenderbuffer(e.depth); gl.deleteFramebuffer(e.fbo); }
      gl.getExtension('EXT_color_buffer_float');
      const rb = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      const f = gl.createFramebuffer()!;
      let tex: WebGLTexture | null = null, ok = false;
      // (Half floats if full ones can't be drawn into; without either, no lines.)
      for (const format of [gl.RGBA32F, gl.RGBA16F]) {
        if (tex) gl.deleteTexture(tex);
        tex = gl.createTexture()!;
        // (Made on unit 2, not 0: the joints are there.)
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
        ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        if (ok) break;
      }
      e = this.edges = { tex: tex!, depth: rb, fbo: f, w, h, ok };
    }
    if (e.ok) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, e.fbo);
      gl.viewport(vp[0], vp[1], vp[2], vp[3]);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      // (Its texture isn't bound for reading while it's drawn into.)
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      const u = this.gpu!.u;
      gl.uniform1i(u.uEdgePass, 1);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
      gl.uniform1i(u.uEdgePass, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(vp[0], vp[1], vp[2], vp[3]);
    gl.depthMask(mask);
    gl.depthFunc(func);
    if (blend) gl.enable(gl.BLEND);
    if (!depth) gl.disable(gl.DEPTH_TEST);
  }

  private upload(gl: WebGL2RenderingContext, m: SkinnedModel) {
    const prog = link(gl);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const bufs: WebGLBuffer[] = [];
    const attr = (loc: number, data: ArrayBufferView, size: number, int = false) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      if (int) gl.vertexAttribIPointer(loc, size, gl.UNSIGNED_SHORT, 0, 0);
      else gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      bufs.push(b);
    };
    attr(0, m.positions, 3);
    attr(1, m.normals, 3);
    attr(2, m.colors, 3);
    attr(3, m.bones, 4, true);
    attr(4, m.weights, 4);
    // Textures: u v and which one per vertex; without, none (a constant -1).
    if (m.uvs && m.textureOf && m.textures?.length) {
      attr(5, m.uvs, 2);
      attr(6, m.textureOf, 1);
    } else {
      gl.vertexAttrib2f(5, 0, 0);
      gl.vertexAttrib1f(6, -1);
    }
    attr(7, partsOf(m), 1);
    // The indices, reordered part by part.
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, partIndices.get(m)!, gl.STATIC_DRAW);
    bufs.push(ib);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    const slots = m.slots.length;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, slots * 4, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const { textures, cutoffs, softs } = uploadTextures(gl, m);
    gl.useProgram(prog.prog);
    gl.uniform1i(prog.u.uJoints, 0);
    gl.uniform1i(prog.u.uTextures, 1);
    if (textures) {
      gl.uniform1fv(prog.u.uCutoff, cutoffs);
      gl.uniform1fv(prog.u.uSoft, softs);
    }
    return { ...prog, vao, bufs, tex, uploaded: -1, slots, count: m.indices.length, textures, cutoffs, softs };
  }

  private disposeGpu() {
    const gl = this.gl, g = this.gpu;
    if (gl && g) {
      gl.deleteProgram(g.prog);
      gl.deleteVertexArray(g.vao);
      for (const b of g.bufs) gl.deleteBuffer(b);
      gl.deleteTexture(g.tex);
      if (g.textures) gl.deleteTexture(g.textures);
    }
    this.strokes?.dispose();
    this.strokes = null;
    this.pseudo?.dispose();
    this.pseudo = null;
    if (gl && this.edges) {
      gl.deleteTexture(this.edges.tex);
      gl.deleteRenderbuffer(this.edges.depth);
      gl.deleteFramebuffer(this.edges.fbo);
    }
    this.edges = null;
    this.edgesKey.version = -1;
    if (gl && this.shadowGpu) {
      gl.deleteTexture(this.shadowGpu.tex);
      gl.deleteFramebuffer(this.shadowGpu.fbo);
      gl.deleteProgram(this.shadowGpu.prog);
    }
    this.shadowGpu = null;
    this.strokesStale = true;
    this.gpu = null;
  }

  contextLost() { this.dispose(); }

  dispose() {
    this.disposeGpu();
    this.gl = null;
  }
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/**
 * A model's textures as one texture array, all at the size of the biggest
 * (at most 1024), mipmapped; and their alpha cutoffs.
 */
function uploadTextures(gl: WebGL2RenderingContext, m: SkinnedModel) {
  const cutoffs = new Float32Array(MAX_TEXTURES), softs = new Float32Array(MAX_TEXTURES);
  const list = (m.textures ?? []).slice(0, MAX_TEXTURES);
  if (!list.length) return { textures: null, cutoffs, softs };
  const size = Math.min(1024, Math.max(...list.map((t) => Math.max(t.image.width, t.image.height))));
  const tex = gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(size)) + 1, gl.RGBA8, size, size, list.length);
  const canvas = new OffscreenCanvas(size, size);
  const c2 = canvas.getContext('2d')!;
  list.forEach((t, i) => {
    c2.clearRect(0, 0, size, size);
    c2.drawImage(t.image, 0, 0, size, size);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    cutoffs[i] = t.cutoff;
    softs[i] = t.soft ?? 0;
  });
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  gl.activeTexture(gl.TEXTURE0);
  return { textures: tex, cutoffs, softs };
}

/** Each model's indices in part order (worked out with the parts). */
const partIndices = new WeakMap<SkinnedModel, Uint32Array>();

function triangleOwners(m: SkinnedModel) {
  const tris = m.indices.length / 3, ns = m.slots.length;
  const owner = new Int32Array(tris);
  const w = new Float32Array(ns);
  // Three corners with four weights each. Only these slots need to be
  // compared and cleared, even on a rig with hundreds of bones.
  const touched = new Uint16Array(12);
  for (let t = 0; t < tris; t++) {
    for (let c = 0; c < 3; c++) {
      const v = m.indices[t * 3 + c];
      for (let k = 0; k < 4; k++) {
        const slot = m.bones[v * 4 + k];
        w[slot] += m.weights[v * 4 + k];
        touched[c * 4 + k] = slot;
      }
    }
    let best = 0, peak = 0;
    for (let i = 0; i < 12; i++) {
      const slot = touched[i], weight = w[slot];
      // A tie goes to the lowest slot, regardless of corner order.
      if (weight > peak || (weight === peak && slot < best)) { best = slot; peak = weight; }
      w[slot] = 0;
    }
    owner[t] = best;
  }
  return owner;
}

/**
 * The mesh split by bone: each triangle with the slot that weighs most on
 * its corners; a slot with few triangles joins its nearest ancestor's part
 * (at most `max` parts, the smallest joining first).
 */
function splitParts(m: SkinnedModel, max = 24): Part[] {
  const tris = m.indices.length / 3, ns = m.slots.length;
  const owner = triangleOwners(m);
  // Slots by joint, and each slot's parent slot (the nearest ancestor joint with a slot).
  const slotOf = new Map<number, number>();
  m.slots.forEach((s, i) => { if (!slotOf.has(s.joint)) slotOf.set(s.joint, i); });
  const parentSlot = m.slots.map((s) => {
    for (let j = m.joints[s.joint].parent; j >= 0; j = m.joints[j].parent) if (slotOf.has(j)) return slotOf.get(j)!;
    return -1;
  });
  const into = Array.from({ length: ns }, (_, i) => i);
  const find = (s: number): number => (into[s] === s ? s : (into[s] = find(into[s])));
  const count = new Float64Array(ns);
  for (let t = 0; t < tris; t++) count[owner[t]]++;
  const minTris = Math.max(8, tris * 0.015);
  const merge = (s: number) => {
    let p = parentSlot[s];
    while (p >= 0 && count[find(p)] === 0 && parentSlot[p] >= 0) p = parentSlot[p];
    const to = p >= 0 ? find(p) : [...count.keys()].filter((k) => k !== s && find(k) === k && count[k] > 0).sort((a, b) => count[b] - count[a])[0];
    if (to === undefined || to === s) return false;
    count[to] += count[s];
    count[s] = 0;
    into[s] = to;
    return true;
  };
  // Small ones first (deepest first, so a chain folds up into its root).
  const depth = (s: number) => { let d = 0; for (let p = parentSlot[s]; p >= 0; p = parentSlot[p]) d++; return d; };
  for (const s of [...Array(ns).keys()].sort((a, b) => depth(b) - depth(a))) if (count[s] > 0 && count[s] < minTris) merge(s);
  for (;;) {
    const live = [...Array(ns).keys()].filter((s) => find(s) === s && count[s] > 0);
    if (live.length <= max) break;
    live.sort((a, b) => count[a] - count[b]);
    if (!merge(live[0])) break;
  }
  // The parts, their triangles together.
  const groups = new Map<number, number[]>();
  for (let t = 0; t < tris; t++) {
    const g = find(owner[t]);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(t);
  }
  const indices = new Uint32Array(m.indices.length);
  const parts: Part[] = [];
  let at = 0;
  for (const [slot, list] of groups) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const start = at;
    for (const t of list) {
      for (let c = 0; c < 3; c++) {
        const v = m.indices[t * 3 + c];
        indices[at++] = v;
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], m.positions[v * 3 + k]);
          hi[k] = Math.max(hi[k], m.positions[v * 3 + k]);
        }
      }
    }
    parts.push({ start, count: at - start, slot, local: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] });
  }
  partIndices.set(m, indices);
  return parts;
}

function link(gl: WebGL2RenderingContext) {
  const p = linkProgram(gl, vert, frag, 'skinned');
  const u: Record<string, WebGLUniformLocation | null> = {};
  for (const name of ['uModel', 'uView', 'uProj', 'uJoints', 'uLight', 'uUp', 'uFlat', 'uPaint', 'uTexWobble', 'uStep', 'uRough', 'uEdge', 'uRagged', 'uJitter', 'uDab', 'uDabStep', 'uTextures', 'uCutoff', 'uSoft', 'uEdgePass', 'uSmooth', 'uUseTex', 'uDiffuse', 'uShadowCol', 'uSpec', 'uGradeSize', 'uSideDir', 'uSideCol', 'uSideMode']) u[name] = gl.getUniformLocation(p, name);
  CharacterEffects.link(gl, p);
  return { prog: p, u };
}

/** A CSS hex colour (#rgb or #rrggbb) as 0-1 r g b (black if it isn't one). */
function hex(c: string): [number, number, number] {
  let h = c.replace('#', '');
  if (h.length === 3) h = [...h].map((x) => x + x).join('');
  const n = parseInt(h, 16);
  return /^[0-9a-f]{6}$/i.test(h) ? [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] : [0, 0, 0];
}

/** A 4x4 matrix's inverse (column-major). */
function invert(m: ArrayLike<number>): Float32Array {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = Array.from(m);
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  const d = det ? 1 / det : 0;
  return new Float32Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * d, (a02 * b10 - a01 * b11 - a03 * b09) * d, (a31 * b05 - a32 * b04 + a33 * b03) * d, (a22 * b04 - a21 * b05 - a23 * b03) * d,
    (a12 * b08 - a10 * b11 - a13 * b07) * d, (a00 * b11 - a02 * b08 + a03 * b07) * d, (a32 * b02 - a30 * b05 - a33 * b01) * d, (a20 * b05 - a22 * b02 + a23 * b01) * d,
    (a10 * b10 - a11 * b08 + a13 * b06) * d, (a01 * b08 - a00 * b10 - a03 * b06) * d, (a30 * b04 - a31 * b02 + a33 * b00) * d, (a21 * b02 - a20 * b04 - a23 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d, (a00 * b09 - a01 * b07 + a02 * b06) * d, (a31 * b01 - a30 * b03 - a32 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d,
  ]);
}
