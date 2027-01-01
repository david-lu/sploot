import type { DepthResolutionKey } from './depth-resolution';
import { EffectStack } from './effect-passes';
import type { ColorEffect } from './grade';
import { animationUniforms, type AnimationStep } from './animation';
import { COV_SCALE, halfToFloat, type PackedSplats } from './pack';
import {
  aoBlurFrag, aoFrag, countFrag, countVert, gapCompositeFrag, gapFarFrag, gapMaskFrag, gapNearFrag, gapReachFrag, gapReachInitFrag, gapSeedFrag, gradeFrag, jumpFloodFrag, markOpaqueFrag, occludeFrag, occludeVert,
  layerSplitFrag, paperFrag, paperVert, projectFrag, projectVert, strokeFragWith, strokeVertWith, surfaceBlurFrag, surfaceHalveFrag,
} from './shaders';
import { MAX_LAYER_PARTS, RANK_TABLE, type Layer, type LayerDrawContext, type LayerSplats } from './layers';
import { defaultBrush, type BrushSettings, type FillOptions, type SplatData } from './types';
import { clipParams, type SplatSurface, type SurfaceMap } from './surface';
import { textures, textureModes } from './brushes/catalog';
import { MaskAtlas, pencilStrip } from './brushes/masks';
import { brushTips, ruleUniforms, SHAPES, type BrushTips } from './brushes/packing';
import { GpuSorter } from './gpusort';
import { GpuTimer } from './gputimer';
import type { SkyImage } from './sky';
import { VOLUMETRIC_MAX_BLUR } from './volumetric';
import longUrl from './brushes/long.png?inline';
import charcoalUrl from './brushes/charcoal.png?inline';
import grainUrl from './brushes/noise.png?inline';
import roundUrl from './brushes/round.png?inline';
import pencilUrl from './brushes/pencil.png?inline';
import layout from './brushes/layout.json';

const QUADS_PER_INSTANCE = 128;
type OpaqueDepth = { rb: WebGLRenderbuffer; fbo: WebGLFramebuffer; w: number; h: number; format: number };
/** A layer's part this frame: its depth (view-space -z of its centre) and how many splats are drawn before it back to front. */
interface LayerPart { layer: Layer; part: number; depth: number; slot: number }
/**
 * A layer's own splats (see Layer.splats), with what the scene's have: pass
 * 1's output (each splat's stroke) and its smoothed occlusion, this frame's
 * and last's, and their own sort.
 */
interface SplatSet {
  texture: WebGLTexture;
  count: number;
  rows: number;
  fbo: WebGLFramebuffer;
  strokeTex: [WebGLTexture, WebGLTexture];
  seenTex: [WebGLTexture, WebGLTexture];
  seenValid: boolean;
  /** Layers' sets only: their sort, and its result this frame. */
  sorter?: GpuSorter;
  sorted?: WebGLTexture;
  /** Pass 1 takes no colour from the Gaussian render (or its crease shading) for them. */
  ownColour: boolean;
}
/** Gap filling finds gaps at 1/this of the picture's size (they sit under the strokes, so it needn't be sharp). */
const GAP_SCALE = 4;
/**
 * Passes that spread open paper through bare paper (FillOptions.enclosedOnly),
 * each up to half the gap size in a straight line: about 6 gap sizes in all.
 */
const REACH_STEPS = 12;
/**
 * Front-to-back strokes (see drawStrokes): where their batches end, as
 * shares of the strokes in front of the camera, nearest first. After each
 * but the last, a pass marks the pixels already opaque, so later batches
 * skip them. Below STROKE_BATCH_MIN strokes, one batch.
 */
const STROKE_SPLITS = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
const STROKE_BATCH_MIN = 65536;
/**
 * Where the front-to-back Gaussian render's batches end, as shares of the
 * splats in front of the camera (see drawOccluders). Each break stores and
 * reloads its three float targets, so fewer than the strokes: on an M5 Pro
 * 4 beat 2, 8 and uneven splits (beach 3.3 → 2.3 ms, forest 6.4 → 4.0).
 */
const GAUSSIAN_SPLITS = [0.25, 0.5, 0.75, 1];
/** Alpha from which a pixel counts as opaque: what's behind it would change it by at most 1/255. */
const OPAQUE_ALPHA = 254 / 255;

/**
 * What the stroke shader needs compiled in for this brush (see strokeFragWith):
 * each brush style any of its tips paints with, and each texture and texture
 * mode they use. Everything else is left out of the shader.
 */
const STROKE_FEATURES = ['S_PROCEDURAL', 'S_GAUSS', 'S_WATERCOLOR', 'S_CUTOUT', 'S_PENCIL', 'S_SCANNED', 'S_STAMP', 'S_DABS', 'S_DUAL', 'S_FINISH', 'T_CUSTOM', 'M_BLEND',
  'T_ANY', 'T_DOTS', 'T_SQUARES', 'T_LINES', 'T_CHARCOAL', 'T_NOISE', 'M_HALFTONE', 'M_MULTIPLY', 'M_MARKS'];
export function strokeFeatures({ shapes, list, dabs, finish }: BrushTips): string[] {
  const f = new Set<string>();
  if (dabs) f.add('S_DABS');
  if (finish) f.add('S_FINISH');
  if (list.some(t => t.dualBrush)) f.add('S_DUAL');
  for (const shape of shapes) {
    const s = SHAPES[shape];
    if (s === undefined || s === 14) continue;
    f.add(s <= 2 ? 'S_PROCEDURAL' : s === 3 ? 'S_GAUSS' : s === 4 ? 'S_WATERCOLOR' : s === 13 ? 'S_CUTOUT'
      : s === 15 ? 'S_STAMP' : s === 5 || s === 11 || s === 12 ? 'S_PENCIL' : 'S_SCANNED');
  }
  for (const t of list) {
    const kind = Math.max(textures.indexOf(t.texture), 0);
    if (!kind) continue;
    f.add('T_ANY');
    f.add(['', 'T_DOTS', 'T_SQUARES', 'T_LINES', 'T_CHARCOAL', 'T_NOISE', 'T_CUSTOM'][kind]);
    const mode = Math.max(textureModes.indexOf(t.textureMode), 0);
    f.add(mode === 0 ? 'M_HALFTONE' : mode === 3 ? 'M_MULTIPLY' : mode > 3 ? 'M_BLEND' : 'M_MARKS');
  }
  return [...f].sort();
}

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`sploot: shader compile failed\n${log}`);
  }
  return s;
}

export function link(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aCorner');
  gl.bindAttribLocation(p, 1, 'aIndex');
  gl.linkProgram(p);
  return linked(gl, p);
}

/**
 * Start compiling and linking a program without waiting for it: with
 * KHR_parallel_shader_compile the driver does it in the background, and
 * `linked` is only called once it reports it's done.
 */
function linkStart(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    gl.attachShader(p, sh);
  }
  gl.bindAttribLocation(p, 0, 'aCorner');
  gl.bindAttribLocation(p, 1, 'aIndex');
  gl.linkProgram(p);
  return p;
}

/** A linked program and its uniforms' locations (throws if it failed). */
function linked(gl: WebGL2RenderingContext, p: WebGLProgram) {
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const logs = (gl.getAttachedShaders(p) ?? []).map((sh) => gl.getShaderInfoLog(sh)).filter(Boolean).join('\n');
    throw new Error(`sploot: program link failed\n${gl.getProgramInfoLog(p)}\n${logs}`);
  }
  for (const sh of gl.getAttachedShaders(p) ?? []) {
    gl.detachShader(p, sh);
    gl.deleteShader(sh);
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i)!;
    const name = info.name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(p, info.name);
  }
  return { program: p, u: uniforms };
}

interface Target { fbo: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number }

/** Gap filling's buffers: the painted layer (with mipmaps), and smaller (GAP_SCALE) the floods and the mask. */
interface GapBuffers {
  w: number;
  h: number;
  levels: number;
  layer: Target;
  flood: [Target, Target];
  mask: Target;
  /** How far each pixel is from the paint, 0-1 of the background blend (FillOptions.backgroundBlend). */
  near: Target;
  /** Where open paper reaches (FillOptions.enclosedOnly), ping-ponged. */
  reach: [Target, Target];
}

/**
 * Occluder buffer resolution, in pixels per CSS pixel. Pass 1 decides each
 * stroke's visibility and samples its colour from a few lookups here. Half
 * resolution halves the pass (most of what's left is per splat, so a quarter
 * saves little more) and, with the visibility eased over time (see
 * FrameParams.settle), flickers no more than full; coarser changes the picture.
 */
const OCCLUDE_SCALE = 0.5;
/**
 * Extra blur on each splat in the occluder pass, px² of variance (on top of
 * the usual 0.3), with opacity scaled down to keep its total: anti-aliases
 * sub-pixel splats so the buffer changes smoothly as they move.
 */
const OCCLUDE_BLUR = 1;

/** An empty texture read with texelFetch: nearest, clamped. */
function nearestTexture(gl: WebGL2RenderingContext) {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export interface FrameParams {
  surface?: { source: SplatSurface; data: SplatData };
  view: Float32Array;
  proj: Float32Array;
  /** Scene centre and radius used by the sorter's background cutaway. */
  backCore?: [number, number, number, number];
  width: number;
  height: number;
  brush: BrushSettings;
  /** Filling the small gaps the strokes leave (none if absent). */
  fill?: FillOptions;
  /** Multiplies every px-valued brush setting (device pixel ratio). */
  pxScale: number;
  background: [number, number, number];
  grain: number;
  /**
   * Render at this fraction of width × height into an offscreen buffer and
   * scale it up to the canvas (default 1). Brush sizes scale with it, so
   * the picture keeps its look, only softer. Used while the camera moves.
   */
  resolution?: number;
  /** WebGPU only. Sorted depth intervals, starting at the camera. */
  resolutionBands?: readonly DepthResolutionKey[];
  /**
   * Cross-fade weight of the previous frame, 0-1 (default 0). Rendering a
   * few frames with a decaying fade smooths over changes such as a new draw
   * order. Only meaningful while the camera is still.
   */
  fade?: number;
  /** Draw the sky (see `setSky`) in place of the paper colour, if one is set. */
  sky?: { ray: Float32Array; exposure: number; turn: number } | null;
  /**
   * Animation: on each `step`, every stroke changes by a random amount up to
   * these (see `AnimationOptions`), differently on each step.
   */
  boil?: AnimationStep | null;
  /**
   * Weight of this frame's occlusion (how much of each stroke the Gaussian
   * render shows, and the colour sampled from it) against last frame's, 0-1
   * (default 1: none of last frame's). Below 1 it eases from frame to frame,
   * so strokes don't flicker as the camera moves; render on until it settles.
   */
  settle?: number;
  /** Fade strokes the surfaces in front hide (default false; see `ViewerOptions.occlusion`). */
  occlusion?: boolean;
  /** Strokes take the Gaussian render's colour, by each brush's `sampleColor` (default true; see `ViewerOptions.colorSampling`). */
  colorSampling?: boolean;
  /**
   * Ambient occlusion: creases and corners darken each stroke's colour, by
   * up to `strength` (0-1), within `radius` world units (see aoFrag).
   */
  ao?: { strength: number; radius: number } | null;
  /**
   * Opacity and tint by distance from the camera (see volumetric.ts): the
   * lookup texture's data (VOLUMETRIC_SAMPLES × 2 RGBA8; a new array when it
   * changes), 1 / the view depth its far end stands for, and whether it
   * blurs anything (a pass over the finished picture). Null: off.
   */
  volumetric?: { data: Uint8Array; scale: number; blur?: boolean } | null;
  /**
   * See-through: the splats between the camera and a point (a character,
   * say) fade, so nothing hides it. Those in the cone from the camera to a
   * circle round `to` (`radius` world units, facing the camera), short of
   * `to` by `stop` world units (so what's round it stays), are drawn at
   * `opacity` (0-1) of theirs. Null: off.
   */
  seeThrough?: { to: [number, number, number]; radius: number; stop: number; opacity: number } | null;
  /** A shadow cast on the scene's splats (by a character, say) from a shadow map (see CastShadow). Null: off. */
  castShadow?: CastShadow | null;
}

/** The texture unit the cast shadow's map is bound to in the passes that read it (clear of every pass's own, 0-9). */
const CAST_SHADOW_UNIT = 10;
/** Texture units for distance detail's per-splat region ids and per-region weights. */
const DETAIL_UNIT = 12;
const DETAIL_WEIGHT_UNIT = 13;

/** How a cast shadow's colour goes over the splats under it, as in Photoshop. */
export const CAST_SHADOW_BLENDS = ['normal', 'multiply', 'darken', 'color-burn', 'linear-burn', 'overlay', 'soft-light', 'color', 'luminosity', 'screen', 'lighten'] as const;
export type CastShadowBlend = typeof CAST_SHADOW_BLENDS[number];

/**
 * A shadow cast on the scene's splats from a shadow map: what casts it (a
 * character, say) drawn from the light into `map`, a depth texture
 * (DEPTH_COMPONENT, NEAREST filtered), by `matrix`, an orthographic
 * projection looking along the light. The splats behind it, seen from the
 * light, have `color` blended over them by `blend`, as strong as `strength`
 * (0-1). Its edge is as soft as the light is wide: `softness` world units
 * wider for each world unit past the caster, so sharp where it touches
 * (feet on the ground), softer further off; and it fades out over the
 * second half of `reach` past the caster. Layers' own splats (a
 * character's) aren't touched.
 */
export interface CastShadow {
  /**
   * A WebGL depth texture or a single-sample GPUTexture created on viewer.gpuDevice
   * with TEXTURE_BINDING. WebGPU accepts depth or red-channel depth in [0, 1].
   * Null selects the built-in skinned caster on WebGPU.
   */
  map: WebGLTexture | GPUTexture | null;
  /** External WebGPU textures default to WebGPU clip coordinates (depth 0..1, top row first).
   * Select 'webgl' when reusing the renderer's GL projection and bottom-up row order. */
  clipSpace?: 'webgpu' | 'webgl';
  /** World to the map's clip space, column-major. */
  matrix: Float32Array;
  /** World units the map's depth spans (its far plane less its near), and across it (its width; it's square). */
  depth: number;
  width: number;
  /** RGB, 0-1, as the splats' colours are (a hex colour over 255). */
  color: [number, number, number];
  blend: CastShadowBlend;
  strength: number;
  /** How much wider the soft edge gets per world unit past the caster (the light's size: the tangent of its angular radius; 0: hard). */
  softness: number;
  /** How far past the caster it reaches, world units. */
  reach: number;
  /**
   * How much lighter it gets the further it falls from the caster: its
   * strength eases from `strength` where they touch (feet on the ground) to
   * (1 - fade) of it at `fadeOver` past it (0, the default: even, but for the
   * fade out over the second half of the reach).
   */
  fade?: number;
  /**
   * How far past the caster, world units along the light, the fade is done:
   * the gap between the top of the caster and its shadow, so the shadow of
   * its far end is the lightest (default: `reach`).
   */
  fadeOver?: number;
  /** How much nearer the light a splat must be than the caster to be lit, world units (for the depth's precision). */
  bias: number;
}

/** Both renderers sample the same Gaussian image while strokes animate or
 * settle. Keep only the inputs to that pass. Snapshot matrix values because
 * custom cameras can mutate them in place. */
export class GaussianCache {
  private key?: (number | Uint8Array | undefined)[];
  private radius?: number;

  invalidate() {
    this.key = undefined;
  }

  reuse(f: FrameParams, tips: BrushTips, underpaint: boolean, frontToBack: boolean, layered: boolean) {
    const prev = this.key;
    // A shadow map can change even when the camera stays still.
    if (f.castShadow || f.seeThrough) {
      this.invalidate();
      return false;
    }
    const b = f.brush;
    const key = [
      f.surface?.source.mode, f.surface?.source.reach,
      ...f.view, ...f.proj, f.width, f.height, f.pxScale,
      f.backCore?.[0], f.backCore?.[1], f.backCore?.[2], f.backCore?.[3],
      tips.tip[0], tips.tip[1], Math.max(b.minWidth, b.maxWidth), b.maxLength,
      f.volumetric?.data, f.volumetric?.scale, +underpaint, +frontToBack, +layered,
    ];
    this.key = key;
    return !!prev && key.every((x, i) => x === prev[i]);
  }

  // AO depends on the depth image and radius. Strength is applied later.
  // Record disabled frames too, as WebGPU releases unused targets.
  reuseAO(reusedDepth: boolean, radius?: number) {
    const prev = this.radius;
    this.radius = radius;
    return reusedDepth && radius !== undefined && prev === radius;
  }
}

export class StrokeRenderer {
  private surface?: SurfaceMap<WebGLTexture>;
  private surfacePaint: Target | null = null;
  readonly gl: WebGL2RenderingContext;
  /** GPU time per pass (off by default; see GpuTimer). */
  readonly timer: GpuTimer;
  private project: ReturnType<typeof link>;
  /**
   * The stroke shader with every brush and texture: drawn with whenever the
   * current brush's own (below) isn't compiled yet, so a change of brush
   * shows at once and never waits for a compile.
   */
  private strokeAll: ReturnType<typeof link>;
  /** Stroke programs by the features compiled in (see strokeFeatures), most recently used last. */
  private strokePrograms = new Map<string, ReturnType<typeof link> | null>();
  private configuredStrokes = new WeakSet<WebGLProgram>();
  /** Programs compiling in the background, by the same key. */
  private strokePending = new Map<string, WebGLProgram>();
  private parallelCompile: { COMPLETION_STATUS_KHR: number } | null;
  private pollRaf = 0;
  private paper: ReturnType<typeof link>;
  private post: ReturnType<typeof link>;
  private gapProgs: Record<'seed' | 'flood' | 'far' | 'mask' | 'near' | 'reachInit' | 'reach' | 'composite', ReturnType<typeof link>> | null = null;
  private gap: GapBuffers | null = null;
  private occlude: ReturnType<typeof link>;
  private gaussians = new GaussianCache();
  /** Low-resolution Gaussian render: depth moments and colour (see occludeVert). */
  private depth: (Target & { color: WebGLTexture; whole: WebGLTexture | null }) | null = null;
  /** Float render targets with blending, needed for the occluder pass. */
  private canOcclude: boolean;
  /** Float textures can be filtered (smooth occluder lookups). */
  private floatLinear: boolean;
  private effects: EffectStack<WebGLTexture>;
  private blurPost?: ReturnType<typeof link>;
  private halvePost?: ReturnType<typeof link>;
  private effectBuffers = new Map<number, Target>();
  /** Pass 1 output: each splat's stroke in screen space, 1024 splats per row. */
  private strokeTex: [WebGLTexture, WebGLTexture];
  /** Smoothed occlusion per splat, this frame's and last frame's (swapped each frame). */
  private seenTex: [WebGLTexture, WebGLTexture];
  /** Last frame's seenTex holds values for the current splats. */
  private seenValid = false;
  /** Whether the last frame used temporal smoothing of colour or visibility. */
  get needsSettling() { return this.drawCount > 0 && this.seenValid; }
  private fbo: WebGLFramebuffer;
  private rows = 0;
  /** 256² random values for the fragment shader's noise. */
  private noise: WebGLTexture;
  /** Scanned brush strokes (texture arrays, one layer per stroke; see scripts/bake-brushes.mjs). */
  /** Key colour jitter on each splat's colour (set while Smooth colour is on). */
  jitterByColour = false;
  private brushTex: [WebGLTexture, WebGLTexture, WebGLTexture];
  /** Scanned texture maps: charcoal, noise. */
  private masks: MaskAtlas;
  private mapTex: [WebGLTexture, WebGLTexture];
  /** Called when something loaded later (the brush scans) needs a redraw. */
  onChange?: () => void;
  /** Resolves once the brush scans are uploaded (or failed to load). */
  readonly brushesReady: Promise<void>;
  /** Offscreen scene target, `FrameParams.resolution` × the canvas size. */
  private low: Target | null = null;
  /** The last two presented frames (full size), for cross-fading. */
  private present: [Target | null, Target | null] = [null, null];
  private presentIndex = 0;
  private havePrev = false;
  private vao: WebGLVertexArrayObject;
  private paperVao: WebGLVertexArrayObject;
  /**
   * Draw the strokes front to back, skipping pixels already opaque (default
   * true; see drawStrokes). The picture is the same either way, within a
   * level or two of 255. Needs half-float targets (see halfTargets); without
   * them, back to front.
   */
  frontToBack = true;
  /**
   * The stroke vertex shader hands the fragment shader only the stroke's
   * index and quad position, and the fragment shader reads the rest of the
   * stroke itself (default false; V_SLIM in strokeVert). Every value handed
   * on per vertex costs every pixel the stroke covers, but so does reading
   * and unpacking the stroke at every pixel: on an M5 Pro it's the slower
   * of the two, by up to 2 ms a frame. Changing it compiles new stroke
   * programs.
   */
  slimVaryings = false;
  /**
   * Textured brushes take their texture's change per pixel, and how coarse
   * it is, once per stroke in the vertex shader instead of from dFdx/dFdy at
   * every pixel (default true; T_DERIV in strokeVert). The same picture:
   * a quad's texture coordinates are an affine map of the screen. 0.3-1.4 ms
   * a frame faster on textured brushes (M5 Pro).
   */
  textureDerivatives = true;
  /**
   * Draw the low-resolution Gaussian render (for colour sampling, occlusion
   * and the rest) front to back, skipping pixels already opaque (default
   * true; see drawOccluders). The same picture either way.
   */
  gaussiansFrontToBack = true;
  /** Where its batches end, as shares of the splats, nearest first (between them, the pixels already opaque are marked). */
  private gaussianSplits = GAUSSIAN_SPLITS;
  /** The front-to-back strokes' batches (see STROKE_SPLITS). */
  private strokeSplits = STROKE_SPLITS;
  /**
   * The strokes are drawn into RGBA16F targets. Front to back ("under") in
   * RGBA8, the faint strokes behind nearly opaque paint round off in 1/255
   * steps: off by up to 8 levels, where back to front ("over") stays within 3.
   */
  private halfTargets: boolean;
  /**
   * Front-to-back drawing's depth buffers (they mark the pixels already
   * opaque), each with the framebuffer that marks it: for the strokes and
   * for the low-resolution Gaussians. And the marking program.
   */
  private opaqueDepth: Partial<Record<'strokes' | 'gaussians', OpaqueDepth>> = {};
  private markProg: ReturnType<typeof link> | null = null;
  /** Sorted splat order, 4096 per row (read by the stroke vertex shader). */
  private order: WebGLTexture;
  private orderRows = 0;
  /** Ambient occlusion, raw and blurred, at the Gaussian render's size (see drawAO). */
  private aoBufs: [Target, Target] | null = null;
  /** Volumetric lookup texture, and the data last uploaded to it. */
  private volTex: WebGLTexture | null = null;
  /** Distance detail (see detail.ts): each splat's region and set, and each region's weight per set; null with it off. */
  private detailTex: WebGLTexture | null = null;
  private detailUpload = new Float32Array(0);
  private detailWTex: WebGLTexture | null = null;
  private volData: Uint8Array | null = null;
  private aoProgs: { ao: ReturnType<typeof link>; blur: ReturnType<typeof link> } | null = null;
  /** The GPU sort, made when first used. */
  private gpuSorter: GpuSorter | null = null;
  /** Its last result (pairs: index in .r), drawn instead of `order` until `setOrder`. */
  private sorted: WebGLTexture | null = null;
  private quadIndices: WebGLBuffer;
  private texture: WebGLTexture;
  private count = 0;
  /** A new texture, nearest-filtered and clamped (for the layers' splat sets). */
  private newTex: () => WebGLTexture;
  private drawCount = 0;
  private projectionRows: number[] | null = null;
  /**
   * How many splats at the end of the order were behind the camera when it
   * was sorted (they sort as the nearest). Front-to-back batches count from
   * past them: else the first batches, meant for the nearest splats, would
   * be the ones behind, all culled, and mark nothing.
   */
  private behind = 0;
  /**
   * Count the strokes each frame draws, into `strokesDrawn` (off by
   * default). A small GPU pass, at most four times a second, read back a
   * frame or two later without waiting on the GPU; call `pollStrokeCount`
   * every animation frame.
   */
  countStrokes = false;
  /** How many strokes the last frame drew (see `countStrokes`); null until counted. */
  strokesDrawn: number | null = null;
  private counter: { prog: ReturnType<typeof link>; fbo: WebGLFramebuffer; tex: WebGLTexture; pbo: WebGLBuffer; vao: WebGLVertexArrayObject } | null = null;
  private countFence: WebGLSync | null = null;
  private countDirty = false;
  private countAt = 0;
  private skyTex: WebGLTexture | null = null;
  /** 1: a picture, shown as it is; 2: linear HDR. */
  private skyMode: 1 | 2 = 1;
  /** Layers drawn in among the strokes (see layers.ts). */
  layers: Layer[] = [];
  /** The layers' own splats (see Layer.splats), by layer; and those this frame has. */
  private layerSets = new Map<Layer, SplatSet>();
  private frameSets = new Map<Layer, SplatSet>();
  /** The scene's elongation ranks, for the layers' splats (see LayerFrameContext.ranks). */
  private rankTable: Float32Array = Float32Array.from({ length: RANK_TABLE }, (_, k) => (k + 0.5) / RANK_TABLE);
  /** The splats were sorted with a back layer first (see layerSplitFrag). */
  sortLayered = false;
  /**
   * Finding where the layers' parts go in the order on the GPU (see
   * layerSplitFrag), for the GPU sort, whose order is only there: the
   * search's target, read back at once.
   */
  private split: {
    prog: ReturnType<typeof link>; tex: WebGLTexture; fbo: WebGLFramebuffer;
    depths: Float32Array; pixels: Uint32Array; axis: Float32Array; parts: number; layered: boolean;
  } | null = null;
  private readonly maxTextureSize: number;
  /** The worker's order (as uploaded), and the splats' centres and back-layer flags: for finding where the parts go on the CPU. */
  private cpuOrder: Uint32Array | null = null;
  private centers: Float32Array | null = null;
  private backFlags: Uint8Array | null = null;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true });
    if (!gl) throw new Error('sploot: WebGL2 is not available');
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    // (The sort last: it runs only when the view direction changes.)
    this.timer = new GpuTimer(gl, ['gaussians', 'ao', 'stroke setup', 'layer split', 'layer splats', 'paper', 'strokes', 'layers', 'gaps', 'grade', 'to canvas', 'sort', 'order upload']);
    this.project = link(gl, projectVert, projectFrag);
    this.parallelCompile = gl.getExtension('KHR_parallel_shader_compile');
    this.strokeAll = link(gl, strokeVertWith(STROKE_FEATURES), strokeFragWith(STROKE_FEATURES));
    this.strokeProgram(brushTips(defaultBrush));
    this.paper = link(gl, paperVert, paperFrag);
    this.post = link(gl, paperVert, gradeFrag);
    this.occlude = link(gl, occludeVert, occludeFrag);
    this.canOcclude = !!gl.getExtension('EXT_color_buffer_float') && !!gl.getExtension('EXT_float_blend');
    this.floatLinear = !!gl.getExtension('OES_texture_float_linear');
    this.halfTargets = !!gl.getExtension('EXT_color_buffer_float');
    this.effects = new EffectStack((data, size) => this.uploadLUT(data, size), tex => gl.deleteTexture(tex));

    const corners = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);

    // Strokes: 128 quads per instance, corners from gl_VertexID.
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const tri = new Uint16Array(QUADS_PER_INSTANCE * 6);
    for (let q = 0; q < QUADS_PER_INSTANCE; q++) tri.set([0, 1, 2, 2, 1, 3].map((c) => q * 4 + c), q * 6);
    this.quadIndices = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIndices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tri, gl.STATIC_DRAW);

    this.paperVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.paperVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const tex = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.texture = tex();
    this.order = tex();
    this.strokeTex = [tex(), tex()];
    this.seenTex = [tex(), tex()];
    this.fbo = gl.createFramebuffer()!;
    this.newTex = tex;

    const values = new Uint8Array(256 * 256);
    let x = 0x9e3779b9;
    for (let i = 0; i < values.length; i++) {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      values[i] = x >>> 24;
    }
    this.noise = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, values);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    // Until the scans decode, strokes that use them are solid rectangles.
    const loads: Promise<void>[] = [];
    const strips = [[longUrl, layout.long], [roundUrl, layout.round], [pencilUrl, layout.pencil]] as const;
    this.brushTex = strips.map(([url, strip]) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, 1, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      loads.push(this.loadBrushes(t, url, strip));
      return t;
    }) as [WebGLTexture, WebGLTexture, WebGLTexture];
    this.mapTex = [charcoalUrl, grainUrl].map((url) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([128]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      loads.push(this.loadMap(t, url));
      return t;
    }) as [WebGLTexture, WebGLTexture];
    this.masks = new MaskAtlas(gl, () => this.onChange?.());
    this.brushesReady = Promise.all(loads).then(() => {});
  }

  /** Snapshots can be requested before the first frame after a brush switch. */
  async prepareBrush(brush: BrushSettings) {
    await Promise.all([this.brushesReady, this.masks.use(brushTips(brush).urls)]);
  }

  private async loadMap(t: WebGLTexture, url: string) {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      return;
    }
    const gl = this.gl;
    if (gl.isContextLost() || !gl.isTexture(t)) return;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    this.onChange?.();
  }

  private async loadBrushes(t: WebGLTexture, url: string, strip: { width: number; height: number; layers: number }) {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      return;
    }
    const gl = this.gl;
    if (gl.isContextLost() || !gl.isTexture(t)) return;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    const source = strip === layout.pencil ? pencilStrip(img) : img;
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, strip.width, strip.height, strip.layers, 0, gl.RED, gl.UNSIGNED_BYTE, source);
    // Mipmaps per layer: small strokes average the scan instead of aliasing
    // on it, so they don't sparkle as they move.
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    this.onChange?.();
  }

  /**
   * Upload packed splats. `back` flags back-layer splats (sky, background),
   * which are not treated as surfaces that hide other splats. `positions`
   * (x y z per splat, as packed; kept, not copied) lets layers find their
   * place in the order on the CPU, in the frame they're drawn.
   */
  /**
   * Distance detail (see detail.ts): `splat` is each splat's region (low 15
   * bits) and set (top bit: far), for the splats given to `setSplats`;
   * null turns it off. Weights then come from `setDetailWeights`.
   */
  setDetailSplats(splat: Uint16Array | null) {
    this.gaussians.invalidate();
    const gl = this.gl;
    if (!splat) {
      if (this.detailTex) gl.deleteTexture(this.detailTex);
      if (this.detailWTex) gl.deleteTexture(this.detailWTex);
      this.detailTex = this.detailWTex = null;
      this.detailUpload = new Float32Array(0);
      return;
    }
    this.detailTex ??= nearestTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, this.detailTex);
    const rows = Math.max(1, Math.ceil(splat.length / 4096));
    const padded = new Uint16Array(rows * 4096);
    padded.set(splat);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, 4096, rows, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, padded);
  }

  /** Each region's weight for each set this frame (`2 × region + set`; see detail.ts). */
  setDetailWeights(w: Float32Array) {
    this.gaussians.invalidate();
    const gl = this.gl;
    this.detailWTex ??= nearestTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, this.detailWTex);
    const rows = Math.max(1, Math.ceil(w.length / 4096));
    if (this.detailUpload.length !== rows * 4096) {
      this.detailUpload = new Float32Array(rows * 4096);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 4096, rows, 0, gl.RED, gl.FLOAT, null);
    }
    this.detailUpload.set(w);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4096, rows, gl.RED, gl.FLOAT, this.detailUpload);
  }

  /** Bind the scene's detail and background fades, or disable them for a custom layer. */
  private bindVisibility(u: Record<string, WebGLUniformLocation | null>, on: boolean, core?: FrameParams['backCore']) {
    const gl = this.gl;
    const live = on && !!this.detailTex && !!this.detailWTex;
    gl.activeTexture(gl.TEXTURE0 + DETAIL_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, live ? this.detailTex : null);
    gl.uniform1i(u.uDetail, DETAIL_UNIT);
    gl.activeTexture(gl.TEXTURE0 + DETAIL_WEIGHT_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, live ? this.detailWTex : null);
    gl.uniform1i(u.uDetailW, DETAIL_WEIGHT_UNIT);
    gl.uniform1i(u.uDetailOn, live ? 1 : 0);
    if (on && core) gl.uniform4fv(u.uBackCore, core);
    else gl.uniform4f(u.uBackCore, 0, 0, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
  }

  setSplats(packed: PackedSplats, count: number, back?: Uint8Array | null, positions?: Float32Array) {
    const gl = this.gl;
    // A pending readback still counts the previous scene.
    if (this.countFence) gl.deleteSync(this.countFence);
    this.countFence = null;
    this.countDirty = false;
    this.strokesDrawn = null;
    this.centers = positions ?? null;
    this.backFlags = back ?? null;
    // Flag the back layer in the sign bit of the (always positive) elongation.
    if (back) for (let i = 0; i < count; i++) if (back[i]) packed.data[i * 8 + 7] |= 0x8000;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, packed.width, packed.height, 0,
      gl.RGBA_INTEGER, gl.UNSIGNED_INT, packed.data);
    if (this.gpuSorter && GpuSorter.padded(this.count) !== GpuSorter.padded(count)) {
      this.gpuSorter.dispose();
      this.gpuSorter = null;
    }
    this.count = count;
    this.seenValid = false;
    const rows = Math.max(1, Math.ceil(count / 1024));
    if (rows !== this.rows) {
      this.rows = rows;
      this.sizeStrokeTargets(this.fbo, this.strokeTex, this.seenTex, rows);
    }
    this.rankTable = rankTable(packed.data, count);
    const identity = new Uint32Array(count);
    for (let i = 0; i < count; i++) identity[i] = i;
    this.setOrder(identity);
  }

  /** Pass 1's targets (each splat's stroke, and its smoothed occlusion) for `rows` rows of 1024 splats, on `fbo`. */
  private sizeStrokeTargets(fbo: WebGLFramebuffer, strokeTex: WebGLTexture[], seenTex: WebGLTexture[], rows: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    strokeTex.forEach((t, k) => {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 1024, rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, t, 0);
    });
    for (const t of seenTex) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      // Four half floats per splat (see o2 in projectFrag).
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32UI, 1024, rows, 0, gl.RG_INTEGER, gl.UNSIGNED_INT, null);
    }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, seenTex[0], 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`sploot: stroke buffer incomplete (${status})`);
  }

  /**
   * The layers' own splats this frame (see Layer.splats): each layer asked
   * for them (it may draw offscreen), its set made or resized to fit.
   */
  private gatherLayerSplats(f: FrameParams) {
    const gl = this.gl;
    this.frameSets.clear();
    for (const [layer, set] of this.layerSets) {
      if (this.layers.includes(layer)) continue;
      this.freeSet(set);
      this.layerSets.delete(layer);
    }
    for (const layer of this.layers) {
      if (layer.visible === false || !layer.splats) continue;
      let got: LayerSplats | null = null;
      try {
        got = layer.splats({ gl, view: f.view, proj: f.proj, width: f.width, height: f.height, boil: f.boil ? f.boil.step : null, ranks: this.rankTable });
      } catch (e) {
        console.error('sploot: a layer failed to make its splats', e);
      }
      if (!got || got.count <= 0) continue;
      let set = this.layerSets.get(layer);
      if (!set) {
        const tex = this.newTex;
        set = { texture: got.texture, count: 0, rows: 0, fbo: gl.createFramebuffer()!, strokeTex: [tex(), tex()], seenTex: [tex(), tex()],
          seenValid: false, sorter: new GpuSorter(gl, (vs, fs) => link(gl, vs, fs)), ownColour: true };
        this.layerSets.set(layer, set);
      }
      const rows = Math.max(1, Math.ceil(got.count / 1024));
      if (rows > set.rows) {
        set.rows = rows;
        this.sizeStrokeTargets(set.fbo, set.strokeTex, set.seenTex, rows);
        set.seenValid = false;
      }
      if (got.count !== set.count || got.texture !== set.texture) set.seenValid = false;
      set.texture = got.texture;
      set.count = got.count;
      this.frameSets.set(layer, set);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private freeSet(set: SplatSet) {
    const gl = this.gl;
    gl.deleteFramebuffer(set.fbo);
    for (const t of [...set.strokeTex, ...set.seenTex]) gl.deleteTexture(t);
    set.sorter?.dispose();
  }

  setOrder(indices: Uint32Array, behind = 0, ranges: number[] | null = null) {
    this.gaussians.invalidate();
    this.projectionRows = ranges;
    const gl = this.gl;
    const n = Math.min(indices.length, this.count);
    const rows = Math.max(1, Math.ceil(this.count / 4096));
    this.timer.begin('order upload (CPU sort → GPU)');
    gl.bindTexture(gl.TEXTURE_2D, this.order);
    if (rows !== this.orderRows) {
      this.orderRows = rows;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, 4096, rows, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, null);
    }
    const full = Math.floor(n / 4096);
    if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4096, full, gl.RED_INTEGER, gl.UNSIGNED_INT, indices, 0);
    const rest = n - full * 4096;
    if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, rest, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, indices, full * 4096);
    this.timer.end();
    this.drawCount = n;
    this.behind = Math.min(behind, n);
    this.sorted = null;
    if (this.split) this.split.parts = 0;
    this.cpuOrder = n === indices.length ? indices : indices.subarray(0, n);
  }

  /** Whether `sortOnGPU` can sort `count` splats (its buffers fit in a texture). */
  canSortOnGPU(count: number) {
    return GpuSorter.padded(count) / 4096 <= this.maxTextureSize;
  }

  /**
   * Sort the splats back to front for `view` on the GPU (see gpusort.ts),
   * in place of a `setOrder` from the worker. `layers` as for `DepthSorter`.
   */
  sortOnGPU(view: Float32Array, layers: { center: [number, number, number]; coreRadius: number } | null) {
    this.gaussians.invalidate();
    if (!this.count) return;
    this.gpuSorter ??= new GpuSorter(this.gl, (vs, fs) => link(this.gl, vs, fs));
    this.timer.begin('sort (GPU)');
    this.sorted = this.gpuSorter.sort(this.texture, this.count, view, this.paperVao, layers);
    if (this.split) this.split.parts = 0;
    this.timer.end();
    this.drawCount = this.count;
    this.behind = 0;  // (not known: the batches start at the very end)
    this.cpuOrder = null;
    this.projectionRows = null;
  }

  /**
   * Colour grade for the finished picture as an RGBA8 3D LUT of `size`³
   * entries (red fastest, see `bakeEffectsLUT`), or null for none.
   */
  setGradeLUT(lut: Uint8Array | null, size = 33) {
    this.effects.setLUT(lut, size);
  }

  setEffects(effects: ColorEffect[]) {
    this.effects.set(effects);
  }

  private uploadLUT(lut: Uint8Array, size: number) {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, size, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  /**
   * Counting the strokes drawn (see `countStrokes`): picks up a finished
   * count, and counts the last frame's strokes if it hasn't yet (they stay
   * in the stroke textures until the next frame projects new ones).
   */
  pollStrokeCount(now = performance.now()) {
    const gl = this.gl;
    const c = this.counter;
    if (this.countFence && c) {
      const st = gl.clientWaitSync(this.countFence, 0, 0);
      if (st === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(this.countFence);
      this.countFence = null;
      if (st !== gl.WAIT_FAILED) {
        const px = new Float32Array(64 * 64 * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, c.pbo);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        let n = 0;
        for (let i = 0; i < px.length; i += 4) n += px[i];
        this.strokesDrawn = Math.round(n);
      }
    }
    if (!this.countDirty || now - this.countAt < 250 || !this.canOcclude) return;
    this.countDirty = false;
    this.countAt = now;
    if (!this.drawCount) { this.strokesDrawn = 0; return; }
    const k = (this.counter ??= (() => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, 64, 64);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const pbo = gl.createBuffer()!;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, 64 * 64 * 16, gl.STREAM_READ);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      return { prog: link(gl, countVert, countFrag), fbo, tex, pbo, vao: gl.createVertexArray()! };
    })());
    gl.bindFramebuffer(gl.FRAMEBUFFER, k.fbo);
    gl.viewport(0, 0, 64, 64);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(k.prog.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.strokeTex[1]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.sorted ?? this.order);
    gl.uniform1i(k.prog.u.uStroke1, 0);
    gl.uniform1i(k.prog.u.uOrder, 1);
    gl.uniform1i(k.prog.u.uDrawCount, this.drawCount);
    gl.bindVertexArray(k.vao);
    gl.drawArrays(gl.POINTS, 0, this.drawCount);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, k.pbo);
    gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.countFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  render(frame: FrameParams) {
    const gl = this.gl;
    const k = Math.min(Math.max(frame.resolution ?? 1, 0.1), 1);
    // The scene is drawn offscreen, then presented through a final pass that
    // scales it up, grades it and cross-fades it with the previous frame.
    const target = (this.low = this.ensureTarget(this.low, Math.round(frame.width * k), Math.round(frame.height * k), this.halfTargets));
    const f = { ...frame, width: target.w, height: target.h, pxScale: frame.pxScale * (target.w / frame.width) };
    const map = this.surface = f.surface?.source.webgl(gl, f, f.surface.data);
    if (map) {
      const paint = this.surfacePaint = this.ensureTarget(this.surfacePaint, target.w, target.h, this.halfTargets);
      this.draw(f, paint);
      this.drawPaper(f, target.fbo, false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      map.composite(paint.tex);
      gl.disable(gl.BLEND);
    } else this.draw(f, target);
    this.countDirty = this.countStrokes;

    const cur = this.presentIndex;
    const sizeChanged = this.present[cur]?.w !== frame.width || this.present[cur]?.h !== frame.height;
    const out = (this.present[cur] = this.ensureTarget(this.present[cur], frame.width, frame.height));
    const prev = this.present[1 - cur];
    this.timer.begin('grade');
    const fade = this.havePrev && !sizeChanged && prev && prev.w === out.w && prev.h === out.h
      ? Math.min(Math.max(frame.fade ?? 0, 0), 1) : 0;
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.paperVao);
    const used = new Set<number>();
    const scratch = (i: number, size: number) => {
      used.add(i);
      const buffer = this.ensureTarget(this.effectBuffers.get(i) ?? null, Math.ceil(target.w / size), Math.ceil(target.h / size), this.halfTargets);
      this.effectBuffers.set(i, buffer);
      return buffer;
    };
    this.effects.render(f.brush.shape !== 'splat', target, out, f.pxScale, scratch, pass => {
      const { u, program } = pass.blur ? (this.blurPost ??= link(gl, paperVert, surfaceBlurFrag))
        : pass.halve ? (this.halvePost ??= link(gl, paperVert, surfaceHalveFrag)) : this.post;
      gl.bindFramebuffer(gl.FRAMEBUFFER, pass.target.fbo);
      gl.viewport(0, 0, pass.target.w, pass.target.h);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, pass.source.tex);
      gl.uniform1i(u.uScene, 0);
      if (pass.halve) {
        gl.uniform2fv(u.uSpread, pass.halve);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return;
      }
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, pass.table?.texture ?? null);
      gl.uniform1i(u.uLut, 1);
      gl.uniform1f(u.uLutSize, pass.table?.size ?? 2);
      gl.uniform1i(u.uUseLut, pass.table ? 1 : 0);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, fade > 0 && prev ? prev.tex : null);
      gl.uniform1i(u.uPrev, 2);
      gl.uniform1f(u.uFade, pass.target === out ? fade : 0);
      if (pass.blur) {
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, (pass.coarse ?? pass.source).tex);
        gl.uniform1i(u.uCoarse, 3);
        gl.uniform4fv(u.uBlur, pass.blur);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
    for (const [i, buffer] of this.effectBuffers) {
      if (used.has(i)) continue;
      gl.deleteFramebuffer(buffer.fbo);
      gl.deleteTexture(buffer.tex);
      this.effectBuffers.delete(i);
    }
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);

    this.timer.begin('to canvas');
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, out.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, out.w, out.h, 0, 0, out.w, out.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.timer.endFrame();
    this.presentIndex = 1 - cur;
    this.havePrev = true;
  }

  /**
   * The most splats this GPU can draw: each splat's stroke is a texel of
   * pass 1's targets, 1024 to a row, and their rows can't be more than its
   * largest texture is tall (16,384 on most: 16.7M splats).
   */
  get maxSplats() {
    return 1024 * this.maxTextureSize;
  }

  /** Widest sky texture this GPU takes (at most 4096). */
  get maxSkyWidth() {
    return Math.min(4096, this.maxTextureSize);
  }

  /** Upload an equirectangular sky (see sky.ts), or null to go back to plain paper. */
  setSky(sky: SkyImage | null) {
    const gl = this.gl;
    if (!sky) {
      if (this.skyTex) gl.deleteTexture(this.skyTex);
      this.skyTex = null;
      this.onChange?.();
      return;
    }
    this.skyTex ??= gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.skyTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (sky.hdr) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, sky.width, sky.height, 0, gl.RGB, gl.HALF_FLOAT, sky.hdr);
      this.skyMode = 2;
    } else {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, sky.image!);
      this.skyMode = 1;
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.onChange?.();
  }

  /** `t` at w × h (made if null); RGBA8, or RGBA16F if `half`. */
  private ensureTarget(t: Target | null, w: number, h: number, half = false): Target {
    const gl = this.gl;
    w = Math.max(w, 1);
    h = Math.max(h, 1);
    if (t && t.w === w && t.h === h) return t;
    const low = t ?? { fbo: gl.createFramebuffer()!, tex: gl.createTexture()!, w, h };
    low.w = w;
    low.h = h;
    gl.bindTexture(gl.TEXTURE_2D, low.tex);
    if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, low.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, low.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return low;
  }

  private bindSurface(f: FrameParams, u: Record<string, WebGLUniformLocation | null>, w = f.width, h = f.height) {
    const gl = this.gl, v = f.view;
    gl.uniform4fv(u.uClip, clipParams(f, w, h));
    if (u.uClipAxis) gl.uniform4f(u.uClipAxis, -v[2], -v[6], -v[10], -v[14]);
    gl.activeTexture(gl.TEXTURE14);
    gl.bindTexture(gl.TEXTURE_2D, this.surface?.pixels ?? this.texture);
    gl.uniform1i(u.uSurface, 14);
    if (u.uSurfacePoints) {
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, this.surface?.points ?? this.texture);
      gl.uniform1i(u.uSurfacePoints, 15);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  private draw(f: FrameParams, target: Target) {
    const gl = this.gl;
    const fbo = target.fbo;
    if (this.layers.length || this.layerSets.size) {
      this.timer.begin('layer splats');
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, f.width, f.height);
      this.gatherLayerSplats(f);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    // A GPU order search must read back its result in this frame. Do it
    // before queuing occlusion, AO and projection so it won't wait on them.
    const parts = this.layerParts(f);

    // The low-resolution Gaussian render is drawn for occlusion or colour sampling (or both).
    const tips = brushTips(f.brush, f.colorSampling !== false);
    const sample = tips.sample;
    const ao = !!f.ao && f.ao.strength > 0 && f.ao.radius > 0 && this.canOcclude && this.drawCount > 0 && f.brush.shape !== 'splat';
    const occlude = (!!f.occlusion || sample || ao) && this.canOcclude && this.drawCount > 0 && f.brush.shape !== 'splat';
    const gapPx = Math.min((f.fill?.gaps ?? 0) * f.pxScale, 512);
    // Gap filling underpaints holes from the Gaussian render (see gapCompositeFrag).
    const backfill = !!f.fill?.backfill && this.canOcclude && this.drawCount > 0 && gapPx >= 2 && f.brush.shape !== 'splat';
    const reuse = (occlude || backfill) && this.gaussians.reuse(f, tips, backfill, this.gaussiansFrontToBack, this.sortLayered);
    const reuseAO = this.gaussians.reuseAO(reuse, ao ? f.ao!.radius : undefined);
    if ((occlude || backfill) && !reuse) {
      // One low-resolution Gaussian render serves all of these: named for those on.
      const uses = [f.occlusion && 'occlusion', sample && 'colour sampling', ao && 'crease shading', backfill && 'backfill'].filter(Boolean);
      this.timer.begin(`gaussians (${uses.join(', ')})`);
      this.drawOccluders(f, tips, backfill);
    }
    if (ao && !reuseAO) {
      this.timer.begin('ao');
      this.drawAO(f);
    }
    if (this.drawCount) {
      this.timer.begin('stroke setup');
      this.projectStrokes(f, occlude, tips);
    }
    // The layers' splats: each set sorted (back to front, among themselves) and its strokes worked out.
    if (this.frameSets.size) {
      this.timer.begin('layer splats');
      for (const set of this.frameSets.values()) {
        set.sorted = set.sorter!.sort(set.texture, set.count, f.view, this.paperVao, null);
        this.projectStrokes(f, occlude, tips, set);
      }
    }
    if (this.surface) {
      // Keep paper out of the paint layer. The surface compositor adds
      // underpainting and edges after gap filling, in either blend order.
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (gapPx < 2) {
        this.drawStrokes(f, target, parts, tips);
        this.timer.end();
        return;
      }
    } else if (!this.drawCount && !parts.length && !this.frameSets.size) {
      this.timer.begin('paper');
      this.drawPaper(f, fbo, false);
      this.timer.end();
      return;
    }

    // Gap filling: the strokes go on a clear layer first, which is then laid
    // over the paper with its small gaps filled.
    if (gapPx >= 2) {
      this.timer.begin('paper');
      if (!this.surface) this.drawPaper(f, fbo, false);
      const g = this.ensureGap(f.width, f.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, g.layer.fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.drawStrokes(f, g.layer, parts, tips);
      this.fillGaps(g, gapPx, f, fbo, backfill);
      this.timer.end();
      return;
    }
    // Front to back, the strokes go first on clear paper and the paper under them.
    if (this.strokesFrontToBack) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.drawStrokes(f, target, parts, tips);
      this.timer.begin('paper');
      this.drawPaper(f, fbo, true);
      this.timer.end();
      return;
    }
    this.timer.begin('paper');
    this.drawPaper(f, fbo, false);
    this.drawStrokes(f, target, parts, tips);
    this.timer.end();
  }

  /** The paper (or sky) into `fbo`: over whatever is there, or under it ("under" blending, for front-to-back strokes). */
  private drawPaper(f: FrameParams, fbo: WebGLFramebuffer | null, under: boolean) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, f.width, f.height);
    if (under) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.ONE, gl.ONE_MINUS_DST_ALPHA, gl.ONE);
    } else {
      gl.disable(gl.BLEND);
    }
    gl.useProgram(this.paper.program);
    const pu = this.paper.u;
    gl.uniform3fv(pu.uColor, f.background);
    gl.uniform1f(pu.uGrain, f.grain);
    gl.uniform2f(pu.uViewport, f.width, f.height);
    const sky = f.sky && this.skyTex ? f.sky : null;
    gl.uniform1i(pu.uSkyMode, sky ? this.skyMode : 0);
    // uSky is bound even with no sky: left on whatever unit 0 last held (the
    // splats' integer texture), the draw is invalid and the paper isn't drawn
    // at all, so old frames show through wherever no stroke lands.
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sky ? this.skyTex : null);
    gl.uniform1i(pu.uSky, 0);
    if (sky) {
      gl.uniformMatrix3fv(pu.uSkyRay, false, sky.ray);
      gl.uniform1f(pu.uSkyExposure, sky.exposure);
      gl.uniform1f(pu.uSkyTurn, sky.turn);
    }
    gl.bindVertexArray(this.paperVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  /**
   * The stroke program for this brush: its own (only its brushes and
   * textures compiled in, which is faster) once that's ready, else the one
   * with everything while its own compiles in the background.
   */
  private strokeProgram(tips: BrushTips) {
    const defines = strokeFeatures(tips);
    if (this.slimVaryings && !tips.dabs) defines.push('V_SLIM');
    if (this.textureDerivatives && defines.includes('T_ANY')) defines.push('T_DERIV');
    const key = defines.join(' ');
    const p = this.strokePrograms.get(key);
    if (p !== undefined) {
      // Most recently used last; the oldest are dropped past a dozen.
      this.strokePrograms.delete(key);
      this.strokePrograms.set(key, p);
      return p ?? this.strokeAll;
    }
    if (!this.strokePending.has(key)) {
      this.strokePending.set(key, linkStart(this.gl, strokeVertWith(defines), strokeFragWith(defines)));
      this.pollRaf ||= requestAnimationFrame(this.pollPrograms);
    }
    return this.strokeAll;
  }

  /** Take in the stroke programs that finished compiling, and redraw with them. */
  private pollPrograms = () => {
    const gl = this.gl;
    this.pollRaf = 0;
    let done = false;
    for (const [key, p] of this.strokePending) {
      if (this.parallelCompile && !gl.getProgramParameter(p, this.parallelCompile.COMPLETION_STATUS_KHR)) continue;
      this.strokePending.delete(key);
      try {
        this.strokePrograms.set(key, linked(gl, p));
      } catch (e) {
        console.error(e);  // keep drawing with the one with everything
        gl.deleteProgram(p);
        this.strokePrograms.set(key, null);
      }
      done = true;
    }
    for (const [key, p] of this.strokePrograms) {
      if (this.strokePrograms.size <= 12) break;
      if (p) gl.deleteProgram(p.program);
      this.strokePrograms.delete(key);
    }
    if (this.strokePending.size) this.pollRaf = requestAnimationFrame(this.pollPrograms);
    if (done) this.onChange?.();
  };

  /**
   * Strokes, premultiplied, into `into` (bound). Back to front, "over" what's
   * there; or (frontToBack, into a clear target) front to back, "under" it:
   * the same picture, but drawn in batches, and after each the pixels already
   * opaque are marked in a depth buffer so the depth test turns away the
   * strokes behind them before they're shaded. On a big scene most pixels
   * are covered many times over (about 27 stroke fragments a pixel, at 1.2M
   * splats) and only the front few show.
   */
  private drawStrokes(f: FrameParams, into: Target, parts: LayerPart[], tips: BrushTips) {
    const gl = this.gl;
    const ftb = this.strokesFrontToBack;
    this.timer.begin('strokes');  // (every batch, and the marking between them)
    gl.viewport(0, 0, into.w, into.h);
    gl.enable(gl.BLEND);
    if (ftb) gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.ONE, gl.ONE_MINUS_DST_ALPHA, gl.ONE);
    else gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.masks.use(tips.urls);
    const { u, program } = this.strokeProgram(tips);
    // A layer may use any texture unit. Our own opacity marks touch only
    // unit 9 and layer splats replace only the two stroke textures and order.
    const bindSet = (set?: SplatSet) => {
      const tex = set?.strokeTex ?? this.strokeTex;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex[0]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex[1]);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, set?.sorted ?? this.sorted ?? this.order);
    };
    const bindStrokes = () => {
      gl.useProgram(program);
      this.bindSurface(f, u);
      bindSet();
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.noise);
      for (let i = 0; i < this.brushTex.length; i++) {
        gl.activeTexture(gl.TEXTURE4 + i);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.brushTex[i]);
      }
      this.masks.bind();
      for (let i = 0; i < this.mapTex.length; i++) {
        gl.activeTexture(gl.TEXTURE7 + i);
        gl.bindTexture(gl.TEXTURE_2D, this.mapTex[i]);
      }
      gl.bindVertexArray(this.vao);
    };
    bindStrokes();
    if (!this.configuredStrokes.has(program)) {
      gl.uniform1i(u.uStroke0, 0);
      gl.uniform1i(u.uStroke1, 1);
      gl.uniform1i(u.uNoise, 2);
      gl.uniform1i(u.uOrder, 3);
      gl.uniform1i(u.uLongBrush, 4);
      gl.uniform1i(u.uRoundBrush, 5);
      gl.uniform1i(u.uPencilBrush, 6);
      gl.uniform1i(u.uCharcoal, 7);
      gl.uniform1i(u.uGrain, 8);
      gl.uniform1i(u.uMasks, 10);
      gl.uniform2iv(u.uPencilSet, [layout.pencil.families.line, layout.pencil.families.scratch].flat());
      const sets = { ...layout.long.families, ...layout.round.families };
      gl.uniform2iv(u.uBrushSet, [sets.oil, sets.sweep, sets.dry, sets.dab, sets.splatter].flat());
      this.configuredStrokes.add(program);
    }
    gl.uniform1i(u.uDrawCount, this.drawCount);
    // Each brush's paint (the strokes carry their brush's slot).
    for (const [name, values] of Object.entries(tips.stroke)) if (u[name]) gl.uniform4fv(u[name], values);
    gl.uniform1fv(u.uDetail, tips.detail);
    gl.uniform1i(u.uCopies, tips.copies);
    gl.uniform1i(u.uUseDabs, +tips.dabs);
    gl.uniform2f(u.uViewport, f.width / 2, f.height / 2);

    gl.uniform1i(u.uReverse, ftb ? 1 : 0);

    const n = this.drawCount;
    const ends = n ? this.batchEnds(n, ftb && n >= STROKE_BATCH_MIN ? this.strokeSplits : [1]) : [];
    // Between batches, the pixels already opaque are marked.
    const marks = ends.slice(0, -1);
    // The layers' parts, each at its place in drawing order (see layers.ts):
    // back to front, after the splats farther than it; front to back, before
    // them. Parts at the same place go in depth order too.
    const placed = parts.map((p) => ({ ...p, k: ftb ? n - p.slot : p.slot }))
      .sort((a, c) => a.k - c.k || (ftb ? a.depth - c.depth : c.depth - a.depth));
    const depth = marks.length || placed.length ? this.ensureOpaqueDepth('strokes', into, placed.length > 0) : null;
    // The strokes test depth only against the opaque marks: with none, they
    // draw without (testing every stroke pixel for nothing costs ms).
    const strokesTest = () => (marks.length ? gl.enable(gl.DEPTH_TEST) : gl.disable(gl.DEPTH_TEST));
    if (depth) {
      gl.depthMask(true);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(false);
    }
    const partsLeft = new Map<Layer, number>();
    for (const p of placed) partsLeft.set(p.layer, (partsLeft.get(p.layer) ?? 0) + 1);
    const colorPass: LayerDrawContext = { gl, view: f.view, proj: f.proj, width: f.width, height: f.height, pass: 'color', boil: f.boil?.step ?? null };
    if (placed.length) {
      // The parts' depth first, all of them, so each draws its colour only where it's the front one.
      this.timer.begin('layers');
      gl.disable(gl.BLEND);
      gl.colorMask(false, false, false, false);
      gl.depthMask(true);
      this.drawLayerParts({ ...colorPass, pass: 'depth' }, placed, partsLeft);
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.depthFunc(gl.LESS);
      strokesTest();
      bindStrokes();
      this.timer.begin('strokes');
    }
    // Each layer's own splats (see Layer.splats), at its nearest part's place,
    // in front of its parts: front to back, before its first part; back to
    // front, after its last. Drawn with the same program, from their own
    // strokes and order. (A layer with none of its parts placed: at the end.)
    const setsDue = new Map(this.frameSets);
    const drawSet = (layer: Layer) => {
      const set = setsDue.get(layer);
      if (!set || !set.sorted) return;
      setsDue.delete(layer);
      this.timer.begin('layer splats');
      gl.enable(gl.BLEND);
      gl.depthFunc(gl.LESS);
      strokesTest();
      bindSet(set);
      gl.uniform1i(u.uDrawCount, set.count);
      gl.uniform1i(u.uFirst, 0);
      gl.uniform1i(u.uLast, set.count);
      gl.drawElementsInstanced(gl.TRIANGLES, QUADS_PER_INSTANCE * 6, gl.UNSIGNED_SHORT, 0, Math.ceil(set.count * tips.copies / QUADS_PER_INSTANCE));
      gl.uniform1i(u.uDrawCount, this.drawCount);
      bindSet();
      this.timer.begin('strokes');
    };
    // And what goes over each layer (see Layer.over), with its splats: after
    // them back to front, before them front to back, so it's on top of both.
    const overDue = new Set(placed.filter((p) => p.layer.over).map((p) => p.layer));
    const drawOver = (layer: Layer) => {
      if (!overDue.delete(layer)) return;
      this.timer.begin('layers');
      gl.enable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthRange(0.5, 1);
      try {
        layer.over!({ gl, view: f.view, proj: f.proj, width: f.width, height: f.height, pass: 'over', boil: f.boil ? f.boil.step : null });
      } catch (e) {
        console.error('sploot: a layer failed to draw over itself', e);
      }
      gl.depthRange(0, 1);
      gl.bindVertexArray(null);
      gl.depthFunc(gl.LESS);
      strokesTest();
      bindStrokes();
      this.timer.begin('strokes');
    };
    const drawOwn = (layer: Layer) => {
      if (ftb) { drawOver(layer); drawSet(layer); } else { drawSet(layer); drawOver(layer); }
    };
    let first = 0;
    const strokesTo = (last: number) => {
      if (last > first) {
        gl.uniform1i(u.uFirst, first);
        gl.uniform1i(u.uLast, last);
        gl.drawElementsInstanced(gl.TRIANGLES, QUADS_PER_INSTANCE * 6, gl.UNSIGNED_SHORT, 0,
          Math.ceil((last - first) * tips.copies / QUADS_PER_INSTANCE));
      }
      first = Math.max(first, last);
    };
    for (let m = 0, p = 0; m < marks.length || p < placed.length;) {
      if (p >= placed.length || (m < marks.length && marks[m] <= placed[p].k)) {
        strokesTo(marks[m++]);
        this.markOpaque(depth!, into.tex);
        gl.bindFramebuffer(gl.FRAMEBUFFER, into.fbo);
        gl.enable(gl.BLEND);
        gl.depthFunc(gl.LESS);
        gl.depthMask(false);
        gl.useProgram(program);
        gl.bindVertexArray(this.vao);
      } else {
        // A part (and any others at the same place), blended as the strokes are.
        const k = placed[p].k;
        strokesTo(k);
        this.timer.begin('layers');
        const here: LayerPart[] = [];
        while (p < placed.length && placed[p].k === k) here.push(placed[p++]);
        if (ftb) for (const h of here) drawOwn(h.layer);
        this.timer.begin('layers');
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        this.drawLayerParts(colorPass, here);
        gl.depthFunc(gl.LESS);
        strokesTest();
        bindStrokes();
        if (!ftb) {
          for (const h of here) {
            const left = partsLeft.get(h.layer)! - 1;
            partsLeft.set(h.layer, left);
            if (left === 0) drawOwn(h.layer);
          }
        }
        this.timer.begin('strokes');
      }
    }
    strokesTo(n);
    for (const layer of [...setsDue.keys()]) drawSet(layer);
    gl.bindVertexArray(null);
    if (depth) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, null);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * Draw layer parts (`pass` as LayerDrawContext's) into the bound target,
   * with the blending, depth test and mask as set. Their depth goes in the
   * far half of the depth range: the strokes and the opaque marks sit at its
   * middle (z 0), so a part never hides a stroke, and a mark hides a part.
   */
  private drawLayerParts(ctx: LayerDrawContext, parts: LayerPart[], depthCounts?: Map<Layer, number>) {
    const gl = this.gl;
    gl.depthRange(0.5, 1);
    for (const p of parts) {
      try {
        if (depthCounts && p.layer.drawDepth) {
          // Placement always takes a contiguous prefix even when the
          // frame's part budget runs out partway through this layer.
          if (p.part === 0) p.layer.drawDepth(depthCounts.get(p.layer)!, ctx);
        } else p.layer.draw?.(p.part, ctx);
      } catch (e) {
        console.error('sploot: a layer failed to draw', e);
      }
    }
    gl.depthRange(0, 1);
    gl.bindVertexArray(null);
  }

  /**
   * The layers' parts this frame, each with its depth and its place in the
   * order (`slot`: drawn after the strokes before it), found now: on the
   * CPU from the worker's order, or on the GPU for the GPU sort's.
   */
  private layerParts(f: FrameParams): LayerPart[] {
    const out: LayerPart[] = [];
    if (!this.layers.length) return out;
    const v = f.view, ax = -v[2], ay = -v[6], az = -v[10], aw = -v[14];
    for (const layer of this.layers) {
      if (layer.visible === false || !(layer.draw || layer.splats || layer.over)) continue;
      const c = layer.centers(), near = layer.nearer?.();
      for (let i = 0; i + 2 < c.length && out.length < MAX_LAYER_PARTS; i += 3) {
        const d = ax * c[i] + ay * c[i + 1] + az * c[i + 2] + aw - (near?.[i / 3] ?? 0);
        out.push({ layer, part: i / 3, depth: d, slot: this.drawCount });
      }
    }
    if (!out.length || !this.drawCount) return out;
    const order = this.sorted ? null : this.cpuOrder, p = this.centers;
    if (order && p && order.length >= this.drawCount) {
      // Binary search: the first slot whose splat is no farther than the part (back to front).
      const back = this.sortLayered ? this.backFlags : null;
      const before = (slot: number, d: number) => {
        const i = order[slot];
        if (back && back[i]) return true;
        return ax * p[i * 3] + ay * p[i * 3 + 1] + az * p[i * 3 + 2] + aw > d;
      };
      for (const part of out) {
        let lo = 0, hi = this.drawCount;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (before(mid, part.depth)) lo = mid + 1; else hi = mid;
        }
        part.slot = lo;
      }
    } else this.searchSplits(out, v);
    return out;
  }

  /** Where `parts` go in the GPU sort's order (see layerSplitFrag), read back at once. */
  private searchSplits(parts: LayerPart[], v: Float32Array) {
    const gl = this.gl;
    const s = (this.split ??= (() => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, MAX_LAYER_PARTS, 1);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const prog = link(gl, paperVert, layerSplitFrag);
      gl.useProgram(prog.program);
      gl.uniform1i(prog.u.uSplats, 1);
      return { prog, tex, fbo, depths: new Float32Array(MAX_LAYER_PARTS), pixels: new Uint32Array(MAX_LAYER_PARTS * 4),
        axis: new Float32Array(4), parts: 0, layered: false };
    })());
    // The search only sees the order, depth axis and single-precision
    // part depths. A change to the brush or projection doesn't affect it.
    const a = s.axis;
    if (s.parts === parts.length && s.layered === this.sortLayered &&
        a[0] === v[2] && a[1] === v[6] && a[2] === v[10] && a[3] === v[14] &&
        parts.every((p, i) => Math.fround(p.depth) === s.depths[i])) {
      parts.forEach((p, i) => (p.slot = s.pixels[i * 4]));
      return;
    }
    a[0] = v[2]; a[1] = v[6]; a[2] = v[10]; a[3] = v[14];
    s.layered = this.sortLayered;
    this.timer.begin('layer split');
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.viewport(0, 0, parts.length, 1);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    const { program, u } = s.prog;
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sorted ?? this.order);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(u.uDrawCount, this.drawCount);
    gl.uniform4f(u.uAxis, -v[2], -v[6], -v[10], -v[14]);
    gl.uniform1i(u.uLayered, this.sortLayered ? 1 : 0);
    parts.forEach((p, i) => (s.depths[i] = p.depth));
    gl.uniform4fv(u.uDepths, s.depths, 0, Math.ceil(parts.length / 4) * 4);
    gl.bindVertexArray(this.paperVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    // (At once: the GPU finishes what's queued first, a short wait, but read back later the parts would trail the splats.)
    gl.readPixels(0, 0, parts.length, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, s.pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    s.parts = parts.length;
    parts.forEach((p, i) => (p.slot = s.pixels[i * 4]));
    this.timer.end();
  }

  private get strokesFrontToBack() {
    return this.frontToBack && this.halfTargets;
  }

  /**
   * Where front-to-back batches of `n` splats end, counted from the front
   * (the end of the order): `splits` are shares of the splats in front of
   * the camera, nearest first; the first batch also takes those behind it.
   */
  private batchEnds(n: number, splits: number[]) {
    const behind = Math.min(this.behind, n), front = n - behind;
    return splits.map((s, i) => (i === splits.length - 1 ? n : behind + Math.floor(front * s)));
  }

  /**
   * A front-to-back depth buffer (`which`) at `into`'s size, attached to it
   * (and to the framebuffer markOpaque draws into). 16-bit is enough to mark
   * the pixels already opaque; layers' parts (`deep`) need 24 to hide each
   * other.
   */
  private ensureOpaqueDepth(which: 'strokes' | 'gaussians', into: { fbo: WebGLFramebuffer; w: number; h: number }, deep = false) {
    const gl = this.gl;
    let d = this.opaqueDepth[which];
    const format = deep ? gl.DEPTH_COMPONENT24 : gl.DEPTH_COMPONENT16;
    if (!d || d.w !== into.w || d.h !== into.h || d.format !== format) {
      d ??= { rb: gl.createRenderbuffer()!, fbo: gl.createFramebuffer()!, w: 0, h: 0, format };
      d.w = into.w;
      d.h = into.h;
      d.format = format;
      gl.bindRenderbuffer(gl.RENDERBUFFER, d.rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, format, d.w, d.h);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d.rb);
      gl.drawBuffers([gl.NONE]);
      this.opaqueDepth[which] = d;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, into.fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d.rb);
    return d;
  }

  /**
   * Marks the depth buffer where `tex` is already opaque (at the strokes'
   * and Gaussians' depth, which the depth test then turns them away at). It
   * reads `tex` from texture unit 9, which their shaders leave free.
   */
  private markOpaque(d: OpaqueDepth, tex: WebGLTexture) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo);
    gl.disable(gl.BLEND);
    gl.depthFunc(gl.ALWAYS);
    gl.depthMask(true);
    if (!this.markProg) {
      const p = this.markProg = link(gl, paperVert, markOpaqueFrag);
      gl.useProgram(p.program);
      gl.uniform1i(p.u.uLayer, 9);
      gl.uniform1f(p.u.uOpaque, OPAQUE_ALPHA);
    } else gl.useProgram(this.markProg.program);
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.bindVertexArray(this.paperVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private ensureGap(w: number, h: number): GapBuffers {
    const gl = this.gl;
    if (this.gap && this.gap.w === w && this.gap.h === h) return this.gap;
    this.freeGap();
    const make = (tw: number, th: number, setup: () => void): Target => {
      const t = { fbo: gl.createFramebuffer()!, tex: gl.createTexture()!, w: tw, h: th };
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      setup();
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
      return t;
    };
    const filter = (min: number, mag: number) => {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };
    const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
    const hw = Math.max(1, Math.ceil(w / GAP_SCALE)), hh = Math.max(1, Math.ceil(h / GAP_SCALE));
    const flood = () => make(hw, hh, () => {
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG16I, hw, hh);
      filter(gl.NEAREST, gl.NEAREST);
    });
    this.gap = {
      w, h, levels,
      layer: make(w, h, () => {
        gl.texStorage2D(gl.TEXTURE_2D, levels, this.halfTargets ? gl.RGBA16F : gl.RGBA8, w, h);
        filter(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
      }),
      flood: [flood(), flood()],
      mask: make(hw, hh, () => {
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, hw, hh);
        filter(gl.LINEAR, gl.LINEAR);
      }),
      near: make(hw, hh, () => {
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, hw, hh);
        filter(gl.LINEAR, gl.LINEAR);
      }),
      reach: [0, 1].map(() => make(hw, hh, () => {
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, hw, hh);
        filter(gl.NEAREST, gl.NEAREST);
      })) as [Target, Target],
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this.gap;
  }

  private freeGap() {
    const gl = this.gl;
    const g = this.gap;
    if (!g) return;
    for (const t of [g.layer, ...g.flood, g.mask, g.near, ...g.reach]) {
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    }
    this.gap = null;
  }

  /**
   * Fill the painted layer's gaps up to `r` px across and lay it over the
   * paper in `out` (see gapSeedFrag and the shaders after it).
   */
  private fillGaps(g: GapBuffers, r: number, f: FrameParams, out: WebGLFramebuffer | null, backfill = false) {
    const b = f.fill;
    const clamp = (v: number | undefined, lo: number, hi: number, def: number) => Math.min(Math.max(v ?? def, lo), hi);
    const gl = this.gl;
    const p = (this.gapProgs ??= {
      seed: link(gl, paperVert, gapSeedFrag),
      flood: link(gl, paperVert, jumpFloodFrag),
      far: link(gl, paperVert, gapFarFrag),
      mask: link(gl, paperVert, gapMaskFrag),
      near: link(gl, paperVert, gapNearFrag),
      reachInit: link(gl, paperVert, gapReachInitFrag),
      reach: link(gl, paperVert, gapReachFrag),
      composite: link(gl, paperVert, gapCompositeFrag),
    });
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.paperVao);
    const hr = r / GAP_SCALE;  // in the floods' pixels
    // Background interpolation: how far the paint fades into the background (device px; 0 off).
    const blend = Math.min(Math.max(b?.backgroundBlend ?? 0, 0) * f.pxScale, 1024);
    const hb = blend / GAP_SCALE;
    const enclosed = !!b?.enclosedOnly;
    this.timer.begin('gaps (mipmaps)');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.layer.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    // Distances, only for the options that need them.
    if (enclosed || blend > 0) {
      const [hw, hh] = [g.flood[0].w, g.flood[0].h];
      gl.viewport(0, 0, hw, hh);
      const pass = (prog: ReturnType<typeof link>, to: Target, from: WebGLTexture | null, set: (u: Record<string, WebGLUniformLocation | null>) => void) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
        gl.useProgram(prog.program);
        gl.bindTexture(gl.TEXTURE_2D, from);
        set(prog.u);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
      this.timer.begin('gaps (jump flood)');
      // Each painted pixel seeds a jump flood from flood[0], with steps from
      // the first power of two past the reach down to 1 (and 1 again), ending
      // back in flood[0].
      pass(p.seed, g.flood[0], g.layer.tex, (u) => {
        gl.uniform1i(u.uLayer, 0);
        gl.uniform1f(u.uLevel, Math.log2(GAP_SCALE));
      });
      const steps: number[] = [];
      for (let s = 2 ** Math.ceil(Math.log2(Math.max(enclosed ? hr : 0, hb, 1))); s >= 1; s /= 2) steps.push(s);
      steps.push(1);
      if (steps.length % 2) steps.push(1);
      steps.forEach((s, i) => pass(p.flood, g.flood[(i + 1) % 2], g.flood[i % 2].tex, (u) => {
        gl.uniform1i(u.uSeeds, 0);
        gl.uniform1i(u.uStep, s);
      }));
      // Each pixel's distance from the paint, for the background interpolation.
      if (blend > 0) {
        this.timer.begin('gaps (distance)');
        pass(p.near, g.near, g.flood[0].tex, (u) => {
          gl.uniform1i(u.uSeeds, 0);
          gl.uniform1f(u.uR, hb);
        });
      }
      // Only gaps closed all the way round: the open paper (farther than the
      // gap size from paint) spreads through bare paper, REACH_STEPS steps of
      // up to k px each; the mask is what it didn't reach.
      if (enclosed) {
        this.timer.begin('gaps (enclosed)');
        pass(p.far, g.flood[1], g.flood[0].tex, (u) => {
          gl.uniform1i(u.uSeeds, 0);
          gl.uniform1f(u.uR, hr);
        });
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, g.flood[1].tex);
        gl.activeTexture(gl.TEXTURE0);  // (pass binds its source to the active unit)
        pass(p.reachInit, g.reach[0], g.layer.tex, (u) => {
          gl.uniform1i(u.uLayer, 0);
          gl.uniform1f(u.uLevel, Math.log2(GAP_SCALE));
          gl.uniform1i(u.uFar, 1);
        });
        const k = Math.min(Math.max(Math.ceil(hr / 2), 2), 24);
        for (let i = 0; i < REACH_STEPS; i++) {
          pass(p.reach, g.reach[(i + 1) % 2], g.reach[i % 2].tex, (u) => {
            gl.uniform1i(u.uReach, 0);
            gl.uniform1i(u.uK, k);
          });
        }
        pass(p.mask, g.mask, g.reach[REACH_STEPS % 2].tex, (u) => gl.uniform1i(u.uReach, 0));
      }
    }

    this.timer.begin('gaps (composite)');
    gl.bindFramebuffer(gl.FRAMEBUFFER, out);
    gl.viewport(0, 0, g.w, g.h);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(p.composite.program);
    this.bindSurface(f, p.composite.u);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.layer.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, g.mask.tex);
    gl.uniform1i(p.composite.u.uLayer, 0);
    gl.uniform1i(p.composite.u.uMask, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, backfill && this.depth ? this.depth.whole : null);
    gl.uniform1i(p.composite.u.uGauss, 2);
    gl.uniform1i(p.composite.u.uBackfill, backfill && this.depth ? 1 : 0);
    gl.uniform1i(p.composite.u.uEnclosed, enclosed ? 1 : 0);
    gl.uniform1f(p.composite.u.uGap, r);
    gl.uniform1f(p.composite.u.uSoft, clamp(b?.softness, 0, 1, 0));
    gl.uniform1f(p.composite.u.uR, r * clamp(b?.spread, 0.25, 3, 1));
    gl.uniform1f(p.composite.u.uMaxLevel, g.levels - 1);
    gl.uniform1f(p.composite.u.uOpacity, clamp(b?.opacity, 0, 1, 1));
    gl.uniform1f(p.composite.u.uTexture, clamp(b?.texture, 0, 1, 0));
    gl.uniform1f(p.composite.u.uPx, f.pxScale);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, g.near.tex);
    gl.uniform1i(p.composite.u.uNear, 3);
    gl.uniform1f(p.composite.u.uBlend, blend);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Ambient occlusion from the Gaussian render's depth (see aoFrag), into aoBufs[1]. */
  private drawAO(f: FrameParams) {
    const gl = this.gl;
    const d = this.depth!;
    if (!this.aoBufs || this.aoBufs[0].w !== d.w || this.aoBufs[0].h !== d.h) {
      for (const t of this.aoBufs ?? []) {
        gl.deleteFramebuffer(t.fbo);
        gl.deleteTexture(t.tex);
      }
      this.aoBufs = [0, 1].map(() => {
        const t = { fbo: gl.createFramebuffer()!, tex: gl.createTexture()!, w: d.w, h: d.h };
        gl.bindTexture(gl.TEXTURE_2D, t.tex);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, d.w, d.h);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
        return t;
      }) as [Target, Target];
    }
    const p = (this.aoProgs ??= { ao: link(gl, paperVert, aoFrag), blur: link(gl, paperVert, aoBlurFrag) });
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, d.w, d.h);
    gl.bindVertexArray(this.paperVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.aoBufs[0].fbo);
    gl.useProgram(p.ao.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, d.tex);
    gl.uniform1i(p.ao.u.uDepth, 0);
    gl.uniform2f(p.ao.u.uInvFocal, 1 / f.proj[0], 1 / f.proj[5]);
    gl.uniform1f(p.ao.u.uRadius, f.ao!.radius);
    gl.uniform2f(p.ao.u.uSize, d.w, d.h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.aoBufs[1].fbo);
    gl.useProgram(p.blur.program);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.aoBufs[0].tex);
    gl.uniform1i(p.blur.u.uDepth, 0);
    gl.uniform1i(p.blur.u.uAO, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** The Gaussian render's opacity and depth moments at low resolution (see occludeVert). */
  private drawOccluders(f: FrameParams, tips: BrushTips, backfill: boolean) {
    const gl = this.gl;
    const w = Math.max(1, Math.round((f.width / f.pxScale) * OCCLUDE_SCALE));
    const h = Math.max(1, Math.round((f.height / f.pxScale) * OCCLUDE_SCALE));
    if (!this.depth || this.depth.w !== w || this.depth.h !== h || backfill !== !!this.depth.whole) {
      const d = this.depth ?? { fbo: gl.createFramebuffer()!, tex: gl.createTexture()!, color: gl.createTexture()!, whole: null, w, h };
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo);
      // The previous frame's depth buffer can have a different size.
      // Detach before the colour clear, even if this frame needs no marks.
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, null);
      // Only the gap filler reads the unfaded colour. Avoid a third
      // RGBA32F texture and its blend traffic when backfill is off.
      if (backfill) d.whole ??= gl.createTexture()!;
      else if (d.whole) {
        gl.deleteTexture(d.whole);
        d.whole = null;
      }
      const targets = d.whole ? [d.tex, d.color, d.whole] : [d.tex, d.color];
      targets.forEach((t, k) => {
        if (k < 2 && this.depth && d.w === w && d.h === h) return;
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
        // Pass 1 reads these between pixels: filtered, a splat's colour and
        // visibility change smoothly as the camera moves instead of jumping
        // from one low-res pixel to the next (strokes flickering).
        const filter = this.floatLinear ? gl.LINEAR : gl.NEAREST;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, t, 0);
      });
      gl.drawBuffers(targets.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      d.w = w;
      d.h = h;
      this.depth = d;
    }
    const d = this.depth;
    gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    // Front to back ("under"), as the strokes can be: the same sums in each
    // target, and once a pixel's colour is opaque nothing behind it adds
    // more than a level (a splat's colour alpha is never over its whole
    // alpha, so the whole render is opaque there too), so the depth test
    // turns the rest away. Most splats here are behind others: on the
    // beach, about 380 fragments a pixel.
    const ftb = this.gaussiansFrontToBack;
    if (ftb) gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const { u, program } = this.occlude;
    const b = f.brush;
    const px = f.pxScale * (w / f.width);  // brush px → this buffer's px
    gl.useProgram(program);
    this.bindSurface(f, u, w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.sorted ?? this.order);
    gl.uniform1i(u.uSplats, 0);
    gl.uniform1i(u.uOrder, 1);
    this.bindVolumetric(f, u, 2);
    this.bindVisibility(u, true, f.backCore);
    this.bindCastShadow(f, u, true);
    gl.uniform1i(u.uDrawCount, this.drawCount);
    gl.uniformMatrix4fv(u.uView, false, f.view);
    gl.uniformMatrix4fv(u.uProj, false, f.proj);
    gl.uniform2f(u.uFocal, (f.proj[0] * w) / 2, (f.proj[5] * h) / 2);
    gl.uniform2f(u.uViewport, w, h);
    gl.uniform1f(u.uCovScale, 1 / COV_SCALE);
    gl.uniform1f(u.uBlur, OCCLUDE_BLUR);
    // The default brush's size (the occluders don't know each splat's brush).
    const tip0 = tips.tip;
    gl.uniform1f(u.uThickness, tip0[0]);
    gl.uniform1f(u.uLength, tip0[1]);
    gl.uniform1f(u.uMaxWidth, Math.max(b.maxWidth, b.minWidth) * px);
    gl.uniform1f(u.uMaxLength, b.maxLength * px);
    gl.uniform1i(u.uReverse, ftb ? 1 : 0);
    const n = this.drawCount;
    const ends = this.batchEnds(n, ftb && n >= STROKE_BATCH_MIN ? this.gaussianSplits : [1]);
    const batches = ends.length;
    const marks = batches > 1 ? this.ensureOpaqueDepth('gaussians', d) : null;
    if (marks) {
      gl.depthMask(true);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(false);
    }
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < batches; i++) {
      const first = i ? ends[i - 1] : 0;
      const last = ends[i];
      if (marks && i > 0) {
        this.markOpaque(marks, d.color);
        gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo);
        gl.useProgram(program);
        gl.bindVertexArray(this.vao);
        gl.enable(gl.BLEND);
        gl.depthFunc(gl.LESS);
        gl.depthMask(false);
      }
      gl.uniform1i(u.uFirst, first);
      gl.uniform1i(u.uLast, last);
      gl.drawElementsInstanced(gl.TRIANGLES, QUADS_PER_INSTANCE * 6, gl.UNSIGNED_SHORT, 0,
        Math.ceil((last - first) / QUADS_PER_INSTANCE));
    }
    gl.bindVertexArray(null);
    if (marks) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * Binds the volumetric lookup texture (uploaded when it changed) to this
   * texture unit, and sets uVol and uVolScale (0: off).
   */
  private bindVolumetric(f: FrameParams, u: Record<string, WebGLUniformLocation | null>, unit: number) {
    const gl = this.gl;
    const v = f.volumetric;
    gl.activeTexture(gl.TEXTURE0 + unit);
    if (v && v.data !== this.volData) {
      if (!this.volTex) {
        this.volTex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, this.volTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      gl.bindTexture(gl.TEXTURE_2D, this.volTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, v.data.length / 8, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, v.data);
      this.volData = v.data;
    }
    gl.bindTexture(gl.TEXTURE_2D, v ? this.volTex : null);
    gl.uniform1i(u.uVol, unit);
    gl.uniform1f(u.uVolScale, v ? v.scale : 0);
    gl.activeTexture(gl.TEXTURE0);
    // (With it, as both passes that read the splats bind this.)
    const st = f.seeThrough, m = f.view;
    if (st && st.radius > 0) {
      const [x, y, z] = st.to;
      const c = [0, 1, 2].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
      const len = Math.hypot(c[0], c[1], c[2]);
      gl.uniform4f(u.uSee, c[0], c[1], c[2], st.radius);
      gl.uniform2f(u.uSeeEnd, len > 0 ? Math.max(1 - st.stop / len, 0) : 0, Math.min(Math.max(st.opacity, 0), 1));
    } else {
      gl.uniform4f(u.uSee, 0, 0, 0, 0);
    }
  }

  /** Sets the cast shadow's uniforms and binds its map (see castShadowGlsl); off unless `on` (the scene's splats, not a layer's). */
  private bindCastShadow(f: FrameParams, u: Record<string, WebGLUniformLocation | null>, on: boolean) {
    const gl = this.gl;
    const c = on && f.castShadow?.map && !('createView' in f.castShadow.map) ? f.castShadow : null;
    // (Its own unit, always: a sampler left on unit 0 would clash with the splats' integer texture there.)
    gl.activeTexture(gl.TEXTURE0 + CAST_SHADOW_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, c ? c.map : null);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uShadowMap, CAST_SHADOW_UNIT);
    const clamp01 = (v: number) => Math.min(Math.max(v || 0, 0), 1);
    if (!c || !(c.depth > 0) || !(c.width > 0) || !(c.strength > 0)) {
      gl.uniform4f(u.uShadowColor, 0, 0, 0, 0);
      return;
    }
    gl.uniformMatrix4fv(u.uShadowMat, false, c.matrix);
    gl.uniform4f(u.uShadowColor, clamp01(c.color[0]), clamp01(c.color[1]), clamp01(c.color[2]), clamp01(c.strength));
    gl.uniform4f(u.uShadowB, c.depth, c.width, Math.max(c.bias || 0, 0), Math.max(CAST_SHADOW_BLENDS.indexOf(c.blend), 0));
    gl.uniform4f(u.uShadowC, Math.max(c.softness || 0, 0), Math.max(c.reach, 1e-6), Math.min(Math.max(c.fade || 0, 0), 1), Math.max(c.fadeOver ?? c.reach, 1e-6));
  }


  /** Pass 1: project every splat once and work out its stroke (see projectFrag). */
  private projectStrokes(f: FrameParams, occlude: boolean, tips: BrushTips, set?: SplatSet) {
    const gl = this.gl;
    const { u, program } = this.project;
    const b = f.brush;
    const s = f.pxScale;
    // The scene's splats, or a layer's.
    const st: SplatSet = set ?? { texture: this.texture, count: this.count, rows: this.rows, fbo: this.fbo, strokeTex: this.strokeTex,
      seenTex: this.seenTex, seenValid: this.seenValid, ownColour: false };
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.fbo);
    // This frame's smoothed occlusion goes in one, read against last frame's in the other.
    [st.seenTex[0], st.seenTex[1]] = [st.seenTex[1], st.seenTex[0]];
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, st.seenTex[0], 0);
    gl.viewport(0, 0, 1024, st.rows);
    gl.useProgram(program);
    this.bindSurface(f, u);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, st.texture);
    gl.uniform1i(u.uSplats, 0);
    gl.uniform1i(u.uCount, st.count);
    gl.uniformMatrix4fv(u.uView, false, f.view);
    gl.uniformMatrix4fv(u.uProj, false, f.proj);
    gl.uniform2f(u.uFocal, (f.proj[0] * f.width) / 2, (f.proj[5] * f.height) / 2);
    gl.uniform2f(u.uViewport, f.width, f.height);
    gl.uniform1f(u.uCovScale, 1 / COV_SCALE);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, occlude && this.depth ? this.depth.tex : null);
    gl.uniform1i(u.uDepth, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, occlude && this.depth ? this.depth.color : null);
    gl.uniform1i(u.uGauss, 2);
    gl.uniform1i(u.uOcclude, occlude && this.depth ? 1 : 0);
    gl.uniform1i(u.uHide, f.occlusion ? 1 : 0);
    gl.uniform2f(u.uDepthSize, this.depth?.w ?? 1, this.depth?.h ?? 1);
    const ao = occlude && !st.ownColour && f.ao && f.ao.strength > 0 && this.aoBufs ? f.ao.strength : 0;
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, ao ? this.aoBufs![1].tex : null);
    gl.uniform1i(u.uAO, 4);
    gl.uniform1f(u.uAOStrength, Math.min(ao, 1));
    this.bindVolumetric(f, u, 5);
    this.bindVisibility(u, !set, f.backCore);
    this.bindCastShadow(f, u, !set);
    gl.uniform1f(u.uVolBlurPx, VOLUMETRIC_MAX_BLUR * s);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, st.seenTex[1]);
    gl.uniform1i(u.uPrevSeen, 3);
    gl.uniform1f(u.uSeenK, st.seenValid ? Math.min(Math.max(f.settle ?? 1, 0), 1) : 1);
    if (set) set.seenValid = occlude && !!this.depth;
    else this.seenValid = occlude && !!this.depth;
    gl.activeTexture(gl.TEXTURE0);

    const sizes = new Float32Array(8);
    const n = Math.min(b.brushSizes.length, 8);
    for (let i = 0; i < n; i++) sizes[i] = Math.max(b.brushSizes[i], 0.1) * s;
    gl.uniform1fv(u.uSizes, sizes);
    gl.uniform1i(u.uSizeCount, n);
    gl.uniform1f(u.uMinWidth, b.minWidth * s);
    gl.uniform1f(u.uMaxWidth, Math.max(b.maxWidth, b.minWidth) * s);
    gl.uniform1f(u.uMinAspect, b.minAspect);
    gl.uniform1f(u.uMaxLength, b.maxLength * s);
    gl.uniform1i(u.uShape, SHAPES[b.shape] ?? 0);
    const rules = ruleUniforms(tips.rules);
    gl.uniform1i(u.uRuleCount, rules.uRuleCount);
    if (rules.uRuleCount) {
      gl.uniform1f(u.uRulePx, s);
      gl.uniform1i(u.uRuleAngle, rules.uRuleAngle);
      gl.uniform1iv(u.uRuleShape, rules.uRuleShape);
      gl.uniform1iv(u.uRuleSlot, rules.uRuleSlot);
      gl.uniform4fv(u.uRuleA, rules.uRuleA);
      gl.uniform4fv(u.uRuleB, rules.uRuleB);
      gl.uniform4fv(u.uRuleC, rules.uRuleC);
      gl.uniform4fv(u.uRuleD, rules.uRuleD);
      gl.uniform4fv(u.uRuleE, rules.uRuleE);
    }
    gl.uniform1f(u.uPencilWidth, Math.max(b.pencilWidth, 0.3) * s);
    gl.uniform4fv(u.uTip, tips.tip);
    gl.uniform4fv(u.uTint, tips.tint);
    gl.uniform4fv(u.uJitter, tips.jitter);
    gl.uniform4fv(u.uPaint, tips.paint);
    // A layer can keep its own colour without changing the other sets' brush.
    const sampling = tips.stroke.uFromGaussian;
    const from = st.ownColour && tips.sample ? sampling.slice() : sampling;
    if (from !== sampling) for (let k = 0; k < from.length; k += 4) from[k] = from[k + 2] = 0;
    gl.uniform4fv(u.uFromGaussian, from);
    gl.uniform4fv(u.uGaussianShape, tips.gaussianShape);
    gl.uniform4fv(u.uGaussianJitter, tips.gaussianJitter);
    gl.uniform4fv(u.uGaussianPosition, tips.gaussianPosition);
    gl.uniform1f(u.uThin, Math.min(Math.max(b.thinning ?? 0, 0), 1));
    gl.uniform1f(u.uJitterByColour, this.jitterByColour ? 1 : 0);
    const anim = animationUniforms(f.boil, s);
    gl.uniform4fv(u.uBoil, anim.uBoil);
    gl.uniform3fv(u.uBoilPx, anim.uBoilPx);
    gl.uniform3fv(u.uBoilColour, anim.uBoilColour);
    gl.uniform1ui(u.uBoilStep, anim.uBoilStep);

    gl.bindVertexArray(this.paperVao);
    // Use the rows of the *uploaded* order, even while a newer sort is
    // running. Keep occlusion history and independently sorted layers complete.
    const rows = !set && !occlude && this.projectionRows;
    if (rows) {
      for (let i = 0; i < rows.length; i += 2) {
        gl.viewport(0, rows[i], 1024, rows[i + 1] - rows[i]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.viewport(0, 0, 1024, st.rows);
    } else gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  dispose() {
    const gl = this.gl;
    if (this.countFence) gl.deleteSync(this.countFence);
    if (this.counter) {
      gl.deleteProgram(this.counter.prog.program);
      gl.deleteFramebuffer(this.counter.fbo);
      gl.deleteTexture(this.counter.tex);
      gl.deleteBuffer(this.counter.pbo);
      gl.deleteVertexArray(this.counter.vao);
    }
    if (this.split) {
      gl.deleteProgram(this.split.prog.program);
      gl.deleteFramebuffer(this.split.fbo);
      gl.deleteTexture(this.split.tex);
      this.split = null;
    }
    gl.deleteTexture(this.texture);
    this.setDetailSplats(null);
    for (const set of this.layerSets.values()) this.freeSet(set);
    this.layerSets.clear();
    this.frameSets.clear();
    this.strokeTex.forEach((t) => gl.deleteTexture(t));
    this.seenTex.forEach((t) => gl.deleteTexture(t));
    gl.deleteTexture(this.noise);
    this.brushTex.forEach((t) => gl.deleteTexture(t));
    this.masks.dispose();
    this.mapTex.forEach((t) => gl.deleteTexture(t));
    gl.deleteFramebuffer(this.fbo);
    for (const t of [this.low, this.surfacePaint, ...this.present, ...this.effectBuffers.values()]) {
      if (!t) continue;
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    }
    gl.deleteProgram(this.project.program);
    gl.deleteBuffer(this.quadIndices);
    gl.deleteTexture(this.order);
    for (const t of this.aoBufs ?? []) {
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    }
    if (this.aoProgs) for (const pr of Object.values(this.aoProgs)) gl.deleteProgram(pr.program);
    if (this.volTex) gl.deleteTexture(this.volTex);

    this.gpuSorter?.dispose();
    this.timer.dispose();
    for (const d of Object.values(this.opaqueDepth)) {
      gl.deleteRenderbuffer(d.rb);
      gl.deleteFramebuffer(d.fbo);
    }
    if (this.markProg) gl.deleteProgram(this.markProg.program);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.paperVao);
    if (this.skyTex) gl.deleteTexture(this.skyTex);
    cancelAnimationFrame(this.pollRaf);
    gl.deleteProgram(this.strokeAll.program);
    this.strokePrograms.forEach((p) => p && gl.deleteProgram(p.program));
    this.strokePending.forEach((p) => gl.deleteProgram(p));
    gl.deleteProgram(this.paper.program);
    gl.deleteProgram(this.post.program);
    if (this.blurPost) gl.deleteProgram(this.blurPost.program);
    if (this.halvePost) gl.deleteProgram(this.halvePost.program);
    this.freeGap();
    if (this.gapProgs) for (const prog of Object.values(this.gapProgs)) gl.deleteProgram(prog.program);
    gl.deleteProgram(this.occlude.program);
    if (this.depth) {
      gl.deleteFramebuffer(this.depth.fbo);
      gl.deleteTexture(this.depth.tex);
      gl.deleteTexture(this.depth.color);
      gl.deleteTexture(this.depth.whole);
    }
    this.effects.setLUT(null);
  }
}

// The elongation's sign is the back-layer flag. Look up the log bin for
// each half-float magnitude once, instead of taking a log for every splat.
let rankBins: Uint8Array | undefined;
function makeRankBins() {
  const bins = new Uint8Array(0x8000);
  const scale = RANK_TABLE / Math.log(1000);
  for (let h = 0x3c00; h < 0x7c00; h++) // 1 through the largest finite half
    bins[h] = Math.min(RANK_TABLE - 1, Math.floor(Math.log(halfToFloat(h)) * scale));
  return bins;
}

/**
 * The scene's elongation ranks by elongation (see LayerFrameContext.ranks):
 * from each packed splat's elongation and rank (texel 1's w, two halves).
 */
export function rankTable(data: Uint32Array, count: number): Float32Array {
  const bins = rankBins ??= makeRankBins();
  // Non-negative half floats sort in the same order as their bit patterns.
  const hi = new Uint16Array(RANK_TABLE);
  for (let i = 0; i < count; i++) {
    const w = data[i * 8 + 7];
    const k = bins[w & 0x7fff], r = w >>> 16;
    if (r > hi[k] && r < 0x7c00) hi[k] = r;
  }
  // (Bins with none: the rank below them, rising.)
  let last = 0;
  const ranks = new Float32Array(RANK_TABLE);
  for (let k = 0; k < RANK_TABLE; k++) last = ranks[k] = Math.max(halfToFloat(hi[k]), last);
  return ranks;
}
