/**
 * Pseudo-splat: the character partly re-made as Gaussian splats, taken from
 * its own mesh and painted as the scene's are, so it sits among them.
 *
 * Points are scattered over the mesh by area (the same ones always, in a
 * random order, so a fill of 30% is the first 30% of them, spread evenly),
 * each skinned as the mesh is (its triangle's corners' bones, blended) so it
 * rides the body. Each frame, on the GPU, each is drawn as much as the
 * camera sees it: a cylinder as wide as it, from it to the camera, tested
 * against the figure's front surface (drawn first: see
 * SkinnedLayer.splats), its opacity the share that's clear, so only the
 * outermost layer is ever drawn, never a lining or what's under a coat, and
 * one partly covered thins out rather than flickering. Each stays where it is
 * on the mesh, with its own normal and colour (its texture there, lit in
 * the figure's three values, or not, jittered a little), so they're the same
 * from frame to frame. The outline's splats are a second set from the same
 * points, kept only where the surface turns edge-on to the camera (and
 * seen), facing the camera, long along the edge and lifted out past it, so
 * the silhouette is splats too; each set has its own knobs.
 *
 * Each becomes a splat as the scene's are (packed as packSplats packs them,
 * in world space): a 3D Gaussian lying flat in the surface (or facing the
 * camera), long along its direction (`flow`: from any way to down the body)
 * by `stretch`. A vertex shader writes them, two texels each, into a buffer
 * by transform feedback, copied into a texture: sploot's renderer sorts
 * them, picks each a brush by the style's rules (its elongation, ranked
 * against the scene's, its opacity and colour) and paints them with the
 * scene's strokes (see Layer.splats).
 */
import { COV_SCALE, RANK_TABLE, TEX_WIDTH, type LayerFrameContext } from 'sploot';
import type { SkinnedModel } from './rig';
import { EDGE_GLSL } from './strokes';
import { CharacterEffects, GRADE_GLSL } from './effects';
import { LIGHT_BLEND_GLSL } from './sidelight';

/** One kind of pseudo-splat's knobs: the fill's or the outline's. */
export interface SplatKnobs {
  /** Drawn at all (off: none of this kind, its knobs kept). */
  on: boolean;
  /** How many: the share of the MAX_SPLATS points tried (0-1); those the camera sees (and, for the outline, at the edge) are drawn. */
  amount: number;
  /** Each splat's size (its spread across), a share of the figure's height. */
  size: number;
  /** The smallest it's drawn on the screen (its spread across), pixels in a 1000-pixel-high picture: further off, fewer and bigger, not dots. */
  minSize: number;
  /** And the largest: close up, no bigger, so they stay touches of the brush. */
  maxSize: number;
  /** How much each one's size varies, either way (0-1). */
  sizeJitter: number;
  /** How long each is, times its width (1: round); its elongation, for the rules. */
  stretch: number;
  /** How opaque each is (0-1): its opacity, for the brushes and the rules. */
  opacity: number;
  /** How far off the surface they may float, times their size: fuzz; for the outline, how far out from hugging the edge (0: just inside it, 1: about their width past it). */
  lift: number;
  /** How much each one's brightness varies, either way (a share). */
  brightness: number;
  /** How far round the colour wheel each one's colour may turn, either way, degrees. */
  hue: number;
}

/** The splats over the surface. */
export interface FillSplats extends SplatKnobs {
  /** Which way the long ones lie on the surface: 0 any way, 1 down the body (as the bind pose stands). */
  flow: number;
  /** They lie flat in the surface ('surface') or face the camera ('camera'). */
  facing: 'surface' | 'camera';
}

/** The splats round the figure's outline: where the surface turns edge-on, facing the camera, long along the edge. */
export interface OutlineSplats extends SplatKnobs {
  /** How wide the band is: how far from edge-on the surface may face (the cosine toward the camera, 0-1). */
  band: number;
}

/** How the pseudo-splats look (see SkinnedLayer.pseudoSplat). */
export interface PseudoSplatStyle {
  /** Lit in the figure's three values ('lit'), or the mesh's colour as it is ('flat'). */
  shading: 'lit' | 'flat';
  fill: FillSplats;
  outline: OutlineSplats;
}

export const defaultSplatStyle: PseudoSplatStyle = {
  shading: 'lit',
  fill: { on: false, amount: 0.25, size: 0.006, minSize: 4, maxSize: 7, sizeJitter: 0.4, stretch: 2, opacity: 0.8, lift: 0.3, brightness: 0.08, hue: 4, flow: 0.3, facing: 'surface' },
  outline: { on: false, amount: 0.5, size: 0.005, minSize: 3, maxSize: 5, sizeJitter: 0.4, stretch: 3, opacity: 0.85, lift: 0.5, brightness: 0.08, hue: 4, band: 0.3 },
};

/** A copy of a style, every knob there (an older or partial one filled in from the defaults). */
export function splatStyle(saved: Partial<Record<keyof PseudoSplatStyle | 'on', unknown>> = {}): PseudoSplatStyle {
  const pick = <T extends object>(d: T, v: unknown): T => {
    const out = { ...d } as Record<string, unknown>;
    if (v && typeof v === 'object') for (const k of Object.keys(d)) if ((v as Record<string, unknown>)[k] !== undefined) out[k] = (v as Record<string, unknown>)[k];
    return out as T;
  };
  const d = defaultSplatStyle;
  // (Before each kind had its own, one switch turned both off.)
  const kind = <T extends SplatKnobs>(dk: T, v: unknown): T => {
    const k = pick(dk, v);
    if (typeof k.on !== 'boolean') k.on = dk.on;
    if (saved.on === false && !(v && typeof v === 'object' && 'on' in v)) k.on = false;
    return k;
  };
  return {
    shading: saved.shading === 'flat' ? 'flat' : 'lit',
    fill: kind(d.fill, saved.fill),
    outline: kind(d.outline, saved.outline),
  };
}

/** The points tried, each kind (Amount 100%): up to twice as many splats, the fill's and the outline's. */
export const MAX_SPLATS = 60000;
/** Floats per sample: position 3, normal 3, tangent 3, colour 3, uv 2, texture 1, a random 1. */
const F = 16;

const vert = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aTan;
layout(location = 3) in vec3 aColor;
layout(location = 4) in float aRand;
layout(location = 7) in vec3 aUV;  // uv, texture (-1 none)
layout(location = 5) in uvec4 aBones;
layout(location = 6) in vec4 aWeights;
uniform mat4 uModel, uView, uViewInv, uProj;
uniform highp sampler2D uJoints;
uniform highp sampler2D uEdges;  // the figure's front surface: view depth (x; 0: not the figure) and normal (yzw, view space)
uniform highp sampler2DArray uTextures;
uniform bool uHasTex, uUseTex;
uniform float uSoft[8];    // how soft each texture's material is (a face, skin: none of them there)
uniform float uCutoff[8];  // each texture's alpha cutoff (cut-out hair cards: less opaque isn't drawn)
uniform bool uFacing;    // facing the camera (else lying in the surface)
uniform bool uOutline;   // the outline's splats (else the fill's)
uniform float uBand;     // the outline's: how far from edge-on, the cosine toward the camera
uniform bool uLit;
uniform vec3 uSideDir[3];  // the lights, left, right and overhead: toward each, view space (see SkinnedLayer.sideLight)
uniform vec4 uSideCol[3];  // each's colour times how bright, and how opaque its blend (0: off)
uniform int uSideMode[3];  // and its blend (see LIGHT_BLENDS)
uniform vec2 uViewport;  // the target's size, px
uniform float uPixel;    // a pixel's size at a view depth of 1
uniform vec4 uShape;     // size (σ, model units), its jitter, stretch, lift (× size)
uniform vec2 uSizePx;    // the smallest and largest σ on the screen, pixels
uniform int uCount;      // how many points this pass tries
uniform float uFlow;
uniform float uOpacity;
uniform float uLod;
uniform vec3 uLight;     // toward the key light, view space
uniform vec3 uDiffuse, uShadowCol;
uniform vec4 uSpec;
uniform vec2 uJit;       // brightness jitter, hue jitter (radians)
uniform uint uStep;      // the strokes' animation step (0: still)
uniform float uRanks[${RANK_TABLE}];
// A splat as packSplats packs it: position and rgba8; covariance (× COV_SCALE) as halves, elongation and rank.
flat out uvec4 vT0;
flat out uvec4 vT1;

uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
vec3 rand3(uint h) {
  return vec3(float(h & 1023u), float((h >> 10) & 1023u), float((h >> 20) & 1023u)) / 1023.0;
}
mat4 joint(uint i) {
  int x = int(i) * 4;
  return mat4(texelFetch(uJoints, ivec2(x, 0), 0), texelFetch(uJoints, ivec2(x + 1, 0), 0),
              texelFetch(uJoints, ivec2(x + 2, 0), 0), texelFetch(uJoints, ivec2(x + 3, 0), 0));
}
${EDGE_GLSL}
${GRADE_GLSL}
${LIGHT_BLEND_GLSL}
vec3 hueRotate(vec3 c, float a) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 y = toYIQ * c;
  float cs = cos(a), sn = sin(a);
  y.yz = vec2(y.y * cs - y.z * sn, y.y * sn + y.z * cs);
  return toRGB * y;
}
// None this frame: transparent (the renderer leaves it out), somewhere finite.
void none(vec3 p) { vT0 = uvec4(floatBitsToUint(p), 0u); vT1 = uvec4(0u); }

void main() {
  gl_Position = vec4(0.0);
  // (The outline's own randoms: not the fill's for the same point.)
  uint id = floatBitsToUint(aRand) ^ (uOutline ? 0x68e31da4u : 0u);
  vec3 h = rand3(hash(id)), h2 = rand3(hash(id ^ 0x5bd1e995u));
  vec3 n0 = normalize(aNormal);
  vec3 t0 = aTan;
  // (Flowing down the body: the long axis turned toward the bind pose's down, in the surface.)
  if (uFlow > 0.0 && !uOutline) {
    vec3 down = vec3(0.0, -1.0, 0.0) + n0 * n0.y;
    if (dot(down, down) > 1e-4) t0 = normalize(mix(t0, normalize(down), uFlow));
  }
  float size = uShape.x * max(1.0 + uShape.y * (h.x * 2.0 - 1.0), 0.15);
  vec3 pos = aPos;
  // (Animated: each step every splat shakes in place, moved and turned a little, in time with the strokes.)
  if (uStep != 0u) {
    vec3 s = rand3(hash(id ^ (uStep * 0x9e3779b9u))) - 0.5;
    pos += (s - n0 * dot(s, n0)) * size * 0.8;
    t0 = normalize(t0 + (s.zxy - n0 * dot(s.zxy, n0)) * 0.8 + 1e-4);
  }
  mat4 skin = joint(aBones.x) * aWeights.x + joint(aBones.y) * aWeights.y
            + joint(aBones.z) * aWeights.z + joint(aBones.w) * aWeights.w;
  mat4 mv = uView * uModel * skin;
  vec4 c = mv * vec4(pos, 1.0);
  vec3 world = (uViewInv * c).xyz;
  float zz = -c.z;
  if (zz < 1e-3) { none(world); return; }
  vec3 nv = mat3(mv) * n0;
  float scale = length(nv);
  // (Turned well away from the camera: none; the front surface has its own.)
  if (dot(nv, -c.xyz) < -0.15 * scale * zz) { none(world); return; }
  // Their size on the screen kept between uSizePx's (as brush strokes are):
  // from far off grown to the smallest, and fewer of them, so they cover
  // as much and are strokes, not dots (the first of them in their random
  // order kept, the rest faded out past a share that falls as they grow,
  // as 1 over the growth squared, so zooming thins them smoothly); close
  // up no bigger than the largest, so they stay touches of the brush and
  // the painted figure shows through them.
  float onScreen = uShape.x * scale / (uPixel * zz);
  float grow = clamp(onScreen, uSizePx.x, max(uSizePx.y, uSizePx.x)) / onScreen;
  size *= grow;
  float keep = min(1.0 / (grow * grow), 1.0);
  float lod = clamp((keep - (float(gl_VertexID) + 0.5) / float(uCount)) / (0.25 * keep) + 0.5, 0.0, 1.0);
  if (lod <= 0.0) { none(world); return; }

  // How much of it the camera sees: not along one line of sight but a
  // cylinder as wide as the splat, from it to the camera, sampled at 16
  // points across it (the same pattern every frame) against the figure's
  // front surface there. Where something of the figure is nearer than the
  // splat's own surface would be there (its slope allowed for), that part
  // is blocked; off the figure, at its silhouette, it's clear. So only the
  // outermost layer is drawn, never the coat's lining or what's under it,
  // and a splat partly covered is partly seen: it thins out as a part
  // passes in front, rather than flickering on and off as the figure sways.
  // Each stays where it is on the mesh, so they're the same frame to frame.
  vec4 p0 = uProj * c;
  vec2 atf = (p0.xy / p0.w * 0.5 + 0.5) * uViewport;
  if (any(lessThan(atf, vec2(0.0))) || any(greaterThanEqual(atf, uViewport))) { none(world); return; }
  vec3 n = normalize(nv);
  vec3 v = normalize(-c.xyz);
  float cosv = dot(n, v);
  float px = uPixel * zz;                       // a pixel's size here, view units
  // (Twice its spread along its long axis: as painted, with its brush, it
  // reaches about that far, so all of it is judged, not just its middle.)
  float radius = clamp(2.0 * sqrt(max(uShape.z, 1.0)) * size * scale / px, 1.5, 48.0);  // the cylinder's, pixels
  ivec2 hi = ivec2(uViewport) - 1;
  float seen = 0.0, own = 0.0;
  for (int i = 0; i < 16; i++) {
    // (A sunflower spiral over the disc, evenly spread.)
    float r = sqrt((float(i) + 0.5) / 16.0) * radius, a = float(i) * 2.39996;
    vec2 off = r * vec2(cos(a), sin(a));
    // (Judged at the four pixels round the point, weighed by how near it
    // is to each, so as the splat slides across the picture with her
    // breathing, each answer passes smoothly to the next pixel's.)
    vec2 at = atf + off - 0.5;
    ivec2 j0 = ivec2(floor(at));
    vec2 fr = at - floor(at);
    for (int t = 0; t < 4; t++) {
      ivec2 o = ivec2(t & 1, t >> 1);
      float wt = (o.x == 1 ? fr.x : 1.0 - fr.x) * (o.y == 1 ? fr.y : 1.0 - fr.y);
      vec4 e = texelFetch(uEdges, clamp(j0 + o, ivec2(0), hi), 0);
      // The front surface there, carried along its own slope back to the
      // splat's line of sight: how near the figure is in front of it. (Not
      // the splat's own slope, which let a lining or the shirt under a coat
      // through wherever the coat is steep: only a few millimetres between
      // them.) Allowed a pixel, a little more, and the curve of a body over
      // the offset (a convex one falls away from the plane, as 1/(2R), R
      // about 4 cm at least).
      float nz = max(edgeNz(e), 0.25);
      vec2 to = vec2(j0 + o) + 0.5 - atf;
      float f = e.x - dot(e.yz, to) * uPixel * e.x / nz;
      float d = r * px;
      float give = px + 0.0015 * zz + 12.0 * d * d;
      seen += wt * (e.x > 0.0 ? 1.0 - smoothstep(give, 2.0 * give, zz - f) : 1.0);
      // (And whether it's still its own part there: not the scene, past the
      // silhouette, nor a part well behind it, the face behind a fringe.)
      own += wt * (e.x > 0.0 ? 1.0 - smoothstep(2.0 * give, 4.0 * give, f - zz) : 0.0);
    }
  }
  // (Mostly clear, or it fades out quickly: one half covered, the chin
  // over the neck, would paint over what covers it, a beard of the top's
  // splats on her chin.)
  seen = smoothstep(0.5, 0.95, seen / 16.0) * lod;
  // (And faded as it turns away; the outline's only where the surface turns
  // edge-on, faded all the way across the band. Wide fades: a part turning
  // quickly moves its splats in and out of them over a few frames, not one.)
  if (uOutline) seen *= smoothstep(-0.3, 0.05, cosv) * smoothstep(uBand, 0.0, cosv);
  // The fill's kept inside its own part, as a painter fills a shape up to
  // its edges and not over them: one whose touch would reach much past the
  // part's edge, onto the scene or a part behind (a fringe's onto the face,
  // a collar's up the chin), fades out, and the painted figure shows there,
  // its edges and the lines on them clean. (Spilling over the silhouette is
  // the outline's.)
  else seen *= smoothstep(-0.15, 0.15, cosv) * smoothstep(0.6, 0.85, own / 16.0);
  if (seen < 0.02) { none(world); return; }
  // (Lifted off it, a little, for fuzz. The outline's sit on the edge: in
  // from it by about their half-width across it, so they hug the figure,
  // and Spill lets them reach out from there.)
  if (uOutline) {
    vec3 o = n - v * cosv;
    vec3 outward = dot(o, o) > 1e-8 ? normalize(o) : n;
    float across = size * scale / sqrt(max(uShape.z, 1.0));
    c.xyz += outward * across * (2.0 * uShape.w * h.y - 1.5);
  } else c.xyz += n * uShape.w * size * scale * h.y;
  world = (uViewInv * vec4(c.xyz, 1.0)).xyz;

  // Its colour: the mesh's there (lit as the figure is), jittered.
  vec3 col = aColor;
  if (uHasTex && aUV.z >= 0.0) {
    // (Where its texture is cut out, a hair card's see-through part, there's
    // nothing there to splat: faded out by the texture's opacity round it.)
    int tex = clamp(int(aUV.z + 0.5), 0, 7);
    // (None on soft materials, a face, skin, eyes: their painting's features are kept as they are.)
    seen *= 1.0 - uSoft[tex];
    if (seen < 0.02) { none(world); return; }
    float cut = uCutoff[tex];
    if (cut > 0.0) {
      float a = textureLod(uTextures, aUV, max(uLod - 1.0, 0.0)).a;
      seen *= smoothstep(cut * 0.6, cut * 1.2, a);
      if (seen < 0.02) { none(world); return; }
    }
    if (uUseTex) col *= textureLod(uTextures, aUV, uLod).rgb;
  }
  if (uLit) {
    float lit = smoothstep(0.04, 0.16, dot(n, uLight) + 0.16 * (h2.x - 0.5));
    col *= mix(uShadowCol, uDiffuse, lit);
    // (And the three lights, as the figure has them, on what faces them, each by its blend.)
    for (int i = 0; i < 3; i++) {
      if (uSideCol[i].a <= 0.0) continue;
      float w = smoothstep(0.34, 0.46, dot(n, uSideDir[i]) + 0.16 * (h2.x - 0.5)) * (1.0 - smoothstep(0.7, 0.9, n.z));
      col = mix(col, lightBlend(clamp(col, 0.0, 1.0), uSideCol[i].rgb, uSideMode[i]), w * uSideCol[i].a);
    }
    // (The highlight only a soft tint: a whole stroke of it would be a blob, where the figure's own is a glint.)
    float sp = pow(max(dot(n, normalize(uLight + v)), 0.0), 30.0);
    col += uSpec.rgb * uSpec.a * 0.4 * smoothstep(0.2, 0.8, sp + 0.2 * (h2.y - 0.5));
  }
  col *= 1.0 + uJit.x * (h2.z * 2.0 - 1.0);
  if (uJit.y > 0.0) col = hueRotate(col, uJit.y * (h.z * 2.0 - 1.0));
  col = grade(clamp(col, 0.0, 1.0));  // (her own effects: see effects.ts)
  float alpha = uOpacity * seen;
  uvec4 rgba = uvec4(clamp(vec4(col, alpha), 0.0, 1.0) * 255.0 + 0.5);

  // Its axes (view space): long along its direction, short across, thin out of its plane; into the world.
  // (The outline's face the camera, long along the edge.)
  vec3 t = uOutline ? cross(n, v) : mat3(mv) * t0;
  vec3 z = uFacing || uOutline ? v : n;
  vec3 x = t - z * dot(t, z);
  x = dot(x, x) > 1e-10 ? normalize(x) : normalize(cross(z, abs(z.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 y = cross(z, x);
  float st = sqrt(max(uShape.z, 1.0)), s = size * scale;
  mat3 toWorld = mat3(uViewInv);
  vec3 a1 = toWorld * (x * s * st), a2 = toWorld * (y * s / st), a3 = toWorld * (z * s * 0.05);
  mat3 cov = (outerProduct(a1, a1) + outerProduct(a2, a2) + outerProduct(a3, a3)) * ${COV_SCALE.toFixed(1)};
  // Its elongation (largest over middle axis: the stretch) and that ranked against the scene's.
  float elong = max(uShape.z, 1.0);
  int k = clamp(int(floor(log(elong) / log(1000.0) * ${RANK_TABLE.toFixed(1)})), 0, ${RANK_TABLE - 1});
  vT0 = uvec4(floatBitsToUint(world), rgba.r | (rgba.g << 8) | (rgba.b << 16) | (rgba.a << 24));
  vT1 = uvec4(packHalf2x16(vec2(cov[0][0], cov[0][1])), packHalf2x16(vec2(cov[0][2], cov[1][1])),
              packHalf2x16(vec2(cov[1][2], cov[2][2])), packHalf2x16(vec2(elong, uRanks[k])));
}`;

const frag = /* glsl */ `#version 300 es
precision highp float;
out vec4 o;
void main() { o = vec4(0.0); }`;

/** What `write` is handed. */
export interface SplatFrame {
  ctx: LayerFrameContext;
  model: Float32Array;
  joints: WebGLTexture; textures: WebGLTexture | null; useTex: boolean;
  /** Each texture's alpha cutoff (0: not cut out), and how soft its material is (a face, skin: 1; none there). */
  cutoffs: Float32Array; softs: Float32Array;
  /** The figure's front surface this frame: view depth and normal (for which splats are seen). */
  edges: WebGLTexture;
  style: PseudoSplatStyle;
  /** The figure's height, model units. */
  height: number;
  /** How fine her touches are, as she's sized on the picture (1: about 0.6 of its height; less, smaller): their sizes on the screen scaled by it. */
  fine: number;
  light: [number, number, number];
  diffuse: [number, number, number]; shadow: [number, number, number]; spec: [number, number, number, number];
  /** Her effects' table's size, on its unit (see CharacterEffects.bind; 0: none). */
  grade: number;
  /** The side lights and the overhead one: toward each (view space), and each's colour times how bright (see SkinnedLayer.sideLight). */
  sideDir: Float32Array; sideCol: Float32Array; sideMode: Int32Array;
}

/** A model's pseudo-splats: sampled once from the mesh, written each frame (packed, for sploot to paint). */
export class PseudoSplats {
  /** The packed splats (RGBA32UI, TEX_WIDTH wide, two texels each). */
  readonly texture: WebGLTexture;
  private prog: WebGLProgram;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private vao: WebGLVertexArrayObject;
  private bufs: WebGLBuffer[] = [];
  private out: WebGLBuffer;
  private tf: WebGLTransformFeedback;
  private sampleCount: number;
  private rows: number;

  constructor(private gl: WebGL2RenderingContext, m: SkinnedModel) {
    this.prog = linkFeedback(gl);
    for (const name of ['uModel', 'uView', 'uViewInv', 'uProj', 'uJoints', 'uEdges', 'uTextures', 'uHasTex', 'uUseTex', 'uCutoff', 'uFacing', 'uOutline', 'uBand', 'uLit', 'uViewport', 'uPixel',
      'uShape', 'uSizePx', 'uCount', 'uSoft', 'uFlow', 'uOpacity', 'uLod', 'uLight', 'uDiffuse', 'uShadowCol', 'uSpec', 'uJit', 'uStep', 'uRanks', 'uGradeSize', 'uSideDir', 'uSideCol', 'uSideMode'])
      this.u[name] = gl.getUniformLocation(this.prog, name);
    CharacterEffects.link(gl, this.prog);
    const { samples, bones, weights } = sampleSurface(m, MAX_SPLATS);
    this.sampleCount = samples.length / F;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const sb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, sb);
    gl.bufferData(gl.ARRAY_BUFFER, samples, gl.STATIC_DRAW);
    for (const [loc, size, off] of [[0, 3, 0], [1, 3, 3], [2, 3, 6], [3, 3, 9], [7, 3, 12], [4, 1, 15]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, F * 4, off * 4);
    }
    const bb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, bb);
    gl.bufferData(gl.ARRAY_BUFFER, bones, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribIPointer(5, 4, gl.UNSIGNED_SHORT, 0, 0);
    const wb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, wb);
    gl.bufferData(gl.ARRAY_BUFFER, weights, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribPointer(6, 4, gl.FLOAT, false, 0, 0);
    this.bufs.push(sb, bb, wb);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    // Where they're written (whole rows, for the copy into the texture), and the texture.
    this.rows = Math.max(1, Math.ceil((MAX_SPLATS * 2 * 2) / TEX_WIDTH));
    this.out = gl.createBuffer()!;
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, this.out);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, this.rows * TEX_WIDTH * 16, gl.DYNAMIC_COPY);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
    this.tf = gl.createTransformFeedback()!;
    this.texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, TEX_WIDTH, this.rows);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * This frame's splats, written into this.texture; how many. Leaves the
   * program and texture units 0-2 as it set them.
   */
  write(o: SplatFrame): number {
    const gl = this.gl, s = o.style, ctx = o.ctx;
    const share = (k: SplatKnobs) => !k.on ? 0 : Math.round(Math.min(Math.max(k.amount, 0), 1) * this.sampleCount);
    const nFill = share(s.fill), nOutline = share(s.outline);
    if (!nFill && !nOutline) return 0;
    const u = this.u;
    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(u.uModel, false, o.model);
    gl.uniformMatrix4fv(u.uView, false, ctx.view);
    gl.uniformMatrix4fv(u.uViewInv, false, invert(ctx.view));
    gl.uniformMatrix4fv(u.uProj, false, ctx.proj);
    gl.uniform2f(u.uViewport, ctx.width, ctx.height);
    gl.uniform1f(u.uPixel, 2 / (ctx.proj[5] * ctx.height));
    const units: [number, number, WebGLTexture | null, string][] = [
      [0, gl.TEXTURE_2D, o.joints, 'uJoints'], [1, gl.TEXTURE_2D_ARRAY, o.textures, 'uTextures'],
      [2, gl.TEXTURE_2D, o.edges, 'uEdges'],
    ];
    for (const [k, target, t, name] of units) {
      gl.activeTexture(gl.TEXTURE0 + k);
      gl.bindTexture(target, t);
      gl.uniform1i(u[name], k);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uHasTex, o.textures ? 1 : 0);
    gl.uniform1i(u.uUseTex, o.useTex ? 1 : 0);
    const eight = (a: Float32Array) => { const b = new Float32Array(8); b.set(a.subarray(0, 8)); return b; };
    gl.uniform1fv(u.uCutoff, eight(o.cutoffs));
    gl.uniform1fv(u.uSoft, eight(o.softs));
    gl.uniform1i(u.uLit, s.shading === 'lit' ? 1 : 0);
    gl.uniform1f(u.uGradeSize, o.grade);
    gl.uniform3fv(u.uSideDir, o.sideDir);
    gl.uniform4fv(u.uSideCol, o.sideCol);
    gl.uniform1iv(u.uSideMode, o.sideMode);
    const [lx, ly, lz] = o.light, l = Math.hypot(lx, ly, lz) || 1;
    gl.uniform3f(u.uLight, lx / l, ly / l, lz / l);
    gl.uniform3fv(u.uDiffuse, o.diffuse);
    gl.uniform3fv(u.uShadowCol, o.shadow);
    gl.uniform4fv(u.uSpec, o.spec);
    gl.uniform1ui(u.uStep, ctx.boil !== null ? (ctx.boil % 65521) + 1 : 0);
    gl.uniform1fv(u.uRanks, ctx.ranks);
    // Written by transform feedback (two texels a splat, in order: the
    // fill's, then the outline's after them), then copied into the texture.
    gl.bindVertexArray(this.vao);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.tf);
    const pass = (k: SplatKnobs, outline: boolean, count: number, first: number) => {
      if (!count) return;
      gl.uniform1i(u.uOutline, outline ? 1 : 0);
      gl.uniform1i(u.uFacing, !outline && s.fill.facing === 'camera' ? 1 : 0);
      gl.uniform1f(u.uBand, Math.min(Math.max(s.outline.band, 0.01), 1));
      gl.uniform4f(u.uShape, Math.max(k.size, 1e-4) * o.height, Math.min(Math.max(k.sizeJitter, 0), 1), Math.max(k.stretch, 1), Math.max(k.lift, 0));
      gl.uniform1f(u.uFlow, outline ? 0 : Math.min(Math.max(s.fill.flow, 0), 1));
      // (Their sizes on the screen as fine as she is: far off, a hand a few
      // pixels across, a fixed smallest size would be a stroke as long as
      // her arm sticking off her.)
      const px = (o.fine * ctx.height) / 1000;
      gl.uniform2f(u.uSizePx, Math.max(k.minSize, 0.1) * px, Math.max(k.maxSize, 0.1) * px);
      gl.uniform1i(u.uCount, count);
      gl.uniform1f(u.uOpacity, Math.min(Math.max(k.opacity, 0), 1));
      // (The texture's colour averaged over about a splat: as if the uv spanned the figure's height.)
      gl.uniform1f(u.uLod, Math.max(Math.log2(Math.max(k.size, 1e-4) * 1024) - 1, 0));
      gl.uniform2f(u.uJit, Math.max(k.brightness, 0), (Math.max(k.hue, 0) * Math.PI) / 180);
      gl.bindBufferRange(gl.TRANSFORM_FEEDBACK_BUFFER, 0, this.out, first * 32, count * 32);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.endTransformFeedback();
    };
    pass(s.fill, false, nFill, 0);
    pass(s.outline, true, nOutline, nFill);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindVertexArray(null);
    const count = nFill + nOutline;
    const rows = Math.ceil((count * 2) / TEX_WIDTH);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, this.out);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    return count;
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.prog);
    gl.deleteVertexArray(this.vao);
    for (const b of this.bufs) gl.deleteBuffer(b);
    gl.deleteBuffer(this.out);
    gl.deleteTransformFeedback(this.tf);
    gl.deleteTexture(this.texture);
  }
}

function linkFeedback(gl: WebGL2RenderingContext) {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`monet: pseudo-splat shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  gl.transformFeedbackVaryings(p, ['vT0', 'vT1'], gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`monet: pseudo-splat program: ${gl.getProgramInfoLog(p)}`);
  return p;
}

/**
 * `count` points scattered over the mesh by area (a fixed seed: the same
 * ones each time), each with its triangle's position, normal, colour and
 * bones blended at it, a random direction in the surface and a random number.
 */
function sampleSurface(m: SkinnedModel, count: number) {
  const P = m.positions, N = m.normals, I = m.indices, T = I.length / 3;
  const cum = new Float64Array(T);
  let total = 0;
  for (let t = 0; t < T; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    total += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    cum[t] = total;
  }
  if (!T || total <= 0) count = 0;
  const samples = new Float32Array(count * F), bones = new Uint16Array(count * 4), weights = new Float32Array(count * 4);
  const rnd = mulberry32(0x5eed);
  const wb = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    // Its triangle (by area), and where in it.
    const r = rnd() * total;
    let lo = 0, hi = T - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
    const vs = [I[lo * 3], I[lo * 3 + 1], I[lo * 3 + 2]];
    const su = Math.sqrt(rnd()), r2 = rnd();
    const bw = [1 - su, su * (1 - r2), su * r2];
    const o = i * F;
    let nx = 0, ny = 0, nz = 0;
    for (let k = 0; k < 3; k++) {
      const vi = vs[k], w = bw[k];
      for (let j = 0; j < 3; j++) {
        samples[o + j] += P[vi * 3 + j] * w;
        samples[o + 9 + j] += m.colors[vi * 3 + j] * w;
      }
      nx += N[vi * 3] * w; ny += N[vi * 3 + 1] * w; nz += N[vi * 3 + 2] * w;
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    samples[o + 3] = nx; samples[o + 4] = ny; samples[o + 5] = nz;
    // A random direction in the surface.
    let tx = rnd() - 0.5, ty = rnd() - 0.5, tz = rnd() - 0.5;
    const dn = tx * nx + ty * ny + tz * nz;
    tx -= dn * nx; ty -= dn * ny; tz -= dn * nz;
    const tl = Math.hypot(tx, ty, tz) || 1;
    samples[o + 6] = tx / tl; samples[o + 7] = ty / tl; samples[o + 8] = tz / tl;
    // Its uv (the corners', blended) and texture (the first corner's).
    if (m.uvs && m.textureOf) {
      for (let k = 0; k < 3; k++) for (let j = 0; j < 2; j++) samples[o + 12 + j] += m.uvs[vs[k] * 2 + j] * bw[k];
      samples[o + 14] = m.textureOf[vs[0]];
    } else samples[o + 14] = -1;
    samples[o + 15] = bitsAsFloat((rnd() * 0xffffffff) >>> 0);
    // Its bones: the corners', blended by where it is, the four heaviest.
    wb.clear();
    for (let k = 0; k < 3; k++) {
      for (let j = 0; j < 4; j++) {
        const w = m.weights[vs[k] * 4 + j] * bw[k];
        if (w > 0) { const bone = m.bones[vs[k] * 4 + j]; wb.set(bone, (wb.get(bone) ?? 0) + w); }
      }
    }
    const top = [...wb].sort((x, y) => y[1] - x[1]).slice(0, 4);
    const sum = top.reduce((s, [, w]) => s + w, 0) || 1;
    top.forEach(([bone, w], j) => { bones[i * 4 + j] = bone; weights[i * 4 + j] = w / sum; });
    if (!top.length) weights[i * 4] = 1;
  }
  return { samples, bones, weights };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// (A random uint32 carried in a float attribute's bits: the shader reads them back with floatBitsToUint.)
const bitsF = new Float32Array(1), bitsU = new Uint32Array(bitsF.buffer);
function bitsAsFloat(u: number) {
  // (Not a NaN, an infinity or a denormal, which might not survive: the exponent kept off all ones and all zeros.)
  bitsU[0] = ((u & 0xbfffffff) | 0x00800000) >>> 0;
  return bitsF[0];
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
    (a10 * b10 - a11 * b08 + a13 * b06) * d, (a01 * b08 - a00 * b10 - a03 * b06) * d, (a30 * b04 - a31 * b02 + a33 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d, (a00 * b09 - a01 * b07 + a02 * b06) * d, (a31 * b01 - a30 * b03 - a32 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d,
  ]);
}
