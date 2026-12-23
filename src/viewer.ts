import { prepareCleanup, type CleanupOptions, type CleanupStats } from './cleanup';
import { bakeEffectsLUT, effectPresets, isIdentity, upgradeEffects, type ColorEffect } from './grade';
import { OrbitControls } from './controls';
import { prepareSplats } from './processing';
import type { SimplifyOptions, SimplifyStats } from './simplify';
import { decodeScene, loadSplatUrl, type SogOptions } from './loaders';
import { reprojection, type Vec3 } from './math';
import { packAsync, packSplats, type PackedSplats } from './pack';
import { MAX_RULES, ruleShares } from './rules';
import RulesWorker from './rules-worker?worker&inline';
import { runJob } from './job';
import { requestWebGPU, type WebGPUBackend } from './webgpu/device';
import type { WebGPURenderer } from './webgpu/renderer';
import { StrokeRenderer, type FrameParams } from './renderer';
import type { Layer } from './layers';
import { DepthSorter, type NearView } from './sorter';
import { type buildDetail, defaultDetail, detailInclude, detailWeights, type DetailChunks, type DetailOptions } from './detail';
import { GPU_SORT_MAX, GpuSorter } from './gpusort';
import { defaultSky, loadSky, skyRayMatrix, type SkyOptions } from './sky';
import { bakeVolumetric, cloneVolumetric, defaultVolumetric, type Volumetric } from './volumetric';
import { brushPresets, defaultBrush, defaultFill, type BrushSettings, type FillOptions, type SplatData } from './types';

const SPLAT_BRUSH: Partial<BrushSettings> = { shape: 'splat', rules: [], tip: { opacity: 1, opacityGamma: 1, sampleColor: 0 } };

/**
 * Strokes redrawn a little differently several times a second, like
 * hand-drawn animation frames ("boiling" lines). On each step every stroke
 * gets new random changes, each anywhere between minus and plus its setting,
 * always from the stroke's own pose (strokes shake in place, never drift).
 */
export interface AnimationOptions {
  /** Steps per second (default 6). */
  fps: number;
  /** Turn, up to ± this many degrees (default 1). */
  turn: number;
  /** Move, up to ± this × the stroke's width, along and across it (default 0.04), with `moveBy: 'width'`. */
  move: number;
  /**
   * What Move is measured in: `'width'`, a share of each stroke's own width
   * (`move`), so big strokes move more; or `'screen'` (default), CSS pixels
   * (`movePx`), the same for every stroke whatever its size.
   */
  moveBy: 'width' | 'screen';
  /** Move, up to ± this many CSS px, along and across the stroke (default 0.4), with `moveBy: 'screen'`. */
  movePx: number;
  /** Size, up to ± this × itself (default 0.02: 98-102%). */
  size: number;
  /** Curve (for brushes that bend), up to ± this × the stroke's width of bow at its middle (default 0.08). */
  curve: number;
  /** Hue, turned up to ± this many degrees (default 3). */
  hue: number;
  /** Saturation, up to ± this × itself (default 0.05). */
  saturation: number;
  /** Brightness, up to ± this × itself (default 0). */
  brightness: number;
}
export const defaultAnimation: AnimationOptions = { fps: 6, turn: 1, move: 0.04, moveBy: 'screen', movePx: 0.4, size: 0.02, curve: 0.08, hue: 3, saturation: 0.05, brightness: 0 };

/** Sorting only near the view (see ViewerOptions.sortNearViewOnly): how far past the screen's edges it reaches, radians. */
const NEAR_VIEW_ANGLE = (20 * Math.PI) / 180;
/** And its margin in world units, as a share of the orbit distance. */
const NEAR_VIEW_MARGIN = 0.15;

export interface ViewerOptions {
  /** Pass await requestWebGPU() to use WebGPU when available. */
  webgpu?: WebGPUBackend | null;
  /** Budget in bytes for resident splat textures and sorting, excluding screen targets.
   * Defaults to 256 MiB on small devices and 768 MiB otherwise. */
  splatBudgetBytes?: number;
  /** Canvas to draw into. If omitted, one is created inside `container`. */
  canvas?: HTMLCanvasElement;
  /** Element to fill with a new canvas (default: document.body). */
  container?: HTMLElement;
  /** Brush settings or a preset name from `brushPresets`. */
  brush?: Partial<BrushSettings> | string;
  /** Paper colour (any CSS colour). */
  background?: string;
  /** Paper texture strength, 0-1. */
  grain?: number;
  /** An equirectangular sky behind the scene (see `setSky`). */
  sky?: string | Blob | ArrayBuffer;
  skyOptions?: Partial<SkyOptions>;
  /** Animate the strokes (see `setAnimation`). */
  animation?: Partial<AnimationOptions> | null;
  /** Vertical field of view, degrees. */
  fov?: number;
  /** World up axis. Scenes from the reference 3DGS trainer are usually [0, -1, 0]. */
  up?: Vec3;
  /** Render resolution multiplier (default: devicePixelRatio, max 2). */
  pixelRatio?: number;
  /** 'sploot' paints brush strokes (default); 'splat' shows the plain Gaussians. */
  mode?: RenderMode;
  /** Colour effects for the finished picture (see `setEffects`), or a name from `effectPresets`. */
  effects?: ColorEffect[] | string;
  /**
   * Resolution multiplier while the camera moves, e.g. 1: on high-DPI
   * screens the moving picture renders at this many pixels per CSS pixel,
   * then sharpens once the camera stops. Large scenes are limited by how many
   * pixels the strokes cover, so this keeps them interactive.
   * `null` (default) keeps full resolution while moving too.
   */
  motionPixelRatio?: number | null;
  /**
   * Render at this fraction of the canvas's pixels across (default 1): 0.5
   * renders a quarter of the pixels and scales the picture up. Brush sizes
   * follow, so the painting keeps its look, only softer. Much faster on big
   * or high-DPI canvases, where the cost is mostly the number of pixels.
   */
  renderScale?: number;
  /**
   * Occlusion (default false): fade strokes the surfaces in front of them hide,
   * by how much of their splat the plain Gaussian render shows. Off, they
   * paint through wherever the strokes in front leave a gap.
   */
  occlusion?: boolean;
  /**
   * Colour sampling (default true): strokes take the plain Gaussian render's
   * colour where their splat lies, by each brush's `sampleColor`, which evens
   * out blotchy splat colours. Off, every stroke keeps its splat's own colour.
   *
   * Either one renders the scene once more as Gaussians, at low resolution
   * (which also lets round splats' strokes follow edges in the picture); with
   * both off that pass is skipped, about 1 ms a frame.
   */
  colorSampling?: boolean;
  /** Ambient occlusion on the strokes (see `setAmbientOcclusion`); off by default. */
  ambientOcclusion?: Partial<AmbientOcclusion>;
  /** Opacity and tint by distance from the camera (see `setVolumetric`); off by default. */
  volumetric?: Partial<Volumetric>;
  /** Filling the small gaps the strokes leave (see `setFill`); off by default. */
  fill?: Partial<FillOptions>;
  /**
   * Frame pacing (default true): when frames take longer than the display's
   * refresh, draw on an even fraction of it (60, 40 or 30 fps on a 120 Hz
   * screen) instead of whenever a frame is done. Each frame then stays on
   * screen equally long, so motion is even; unpaced, 70 fps on a 120 Hz
   * screen shows frames for one refresh or two at random, which stutters.
   */
  framePacing?: boolean;
  /**
   * Draw the strokes front to back (default true), skipping the pixels
   * they've already covered: on big scenes, where most pixels are covered
   * many times over, far fewer stroke fragments to shade, for a few small
   * passes more. The picture is the same either way. False: back to front,
   * every stroke drawn in full.
   */
  frontToBack?: boolean;
  /**
   * The stroke shaders hand each pixel only the stroke's index, and each
   * pixel reads the stroke's colour, size and the rest itself (default
   * false), instead of handing a dozen values to every pixel. The picture
   * is the same either way; on Apple GPUs it's slower.
   */
  slimVaryings?: boolean;
  /**
   * Textured brushes work out their texture's scale once per stroke instead
   * of at every pixel (default true). The picture is the same either way.
   */
  textureDerivatives?: boolean;
  /**
   * Draw the low-resolution Gaussian render (behind colour sampling,
   * occlusion, crease shading and backfill) front to back, skipping pixels
   * already covered (default true). The same result either way; much less
   * to draw where splats pile up behind each other.
   */
  gaussiansFrontToBack?: boolean;
  /**
   * Sort only the splats in or near the view (default false): the CPU sort
   * leaves out those well off screen or behind the camera, so they're
   * neither sorted, uploaded nor drawn. Less work for each sort and each
   * frame, but turning or moving far between two sorts (a fast flick) can
   * show a gap at the edge for a frame or so, and moving re-sorts too (which
   * splats are near the view depends on where the camera is). Big scenes
   * only: those sorted on the GPU sort everything.
   */
  sortNearViewOnly?: boolean;
  /**
   * Where the splats are sorted back to front (see `SortMode`; default
   * 'auto').
   */
  sort?: SortMode;
}

/**
 * 'gpu' sorts in the frame, using radix sort on WebGPU and bitonic sort
 * on WebGL2. 'cpu' sorts asynchronously in a worker and uploads the new
 * order a frame or two later. 'auto' uses the GPU, except that WebGL2
 * switches to the worker above half a million splats.
 */
export type SortMode = 'auto' | 'gpu' | 'cpu';

/**
 * Ambient occlusion: creases, corners and the ground under things darken the
 * strokes there. Worked out on the low-resolution Gaussian render's depth (see
 * aoFrag in shaders.ts), and each stroke takes it at its splat's centre.
 */
export interface AmbientOcclusion {
  /** How much it darkens, 0 (off, the default) to 1. */
  strength: number;
  /** How far round each point it looks, as a share of the camera's distance to what it orbits (default 0.1). */
  radius: number;
}

export const defaultAmbientOcclusion: AmbientOcclusion = { strength: 0, radius: 0.1 };

/** 'sploot': brush strokes. 'splat': the plain Gaussian splats, for reference. */
export type RenderMode = 'sploot' | 'splat';

export interface LoadOptions {
  /** Frame the camera on the scene after loading (default true). */
  fit?: boolean;
  up?: Vec3;
  /**
   * Load-time cleanup (see `cleanupSplats`): drops near-invisible splats and
   * draws background, sky bleed and floaters behind the foreground.
   * On by default for `load()`, off by default for `setSplats()`. `false` disables it.
   */
  cleanup?: Partial<CleanupOptions> | boolean;
  /**
   * Merge nearby, similar splats into fewer, bigger ones (see `simplifySplats`).
   * A number is the amount, 0 (off, the default) to 1 (very coarse).
   */
  simplify?: Partial<SimplifyOptions> | number;
  /**
   * For a streamed SOG (`lod-meta.json`): which level of detail to load, 0 the
   * finest. By default the finest with at most `maxSplats` (1.5M) splats.
   */
  lod?: SogOptions['lod'];
  maxSplats?: number;
  /**
   * For a streamed SOG: load the scene's environment (its sky and far
   * surroundings, kept apart from the levels of detail) if it has one. Default true.
   */
  environment?: boolean;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * A Gaussian splatting viewer that paints each splat as a brush stroke.
 *
 * ```ts
 * const viewer = new SplootViewer({ container: el, brush: 'impressionist' });
 * await viewer.load('scene.ply', { up: [0, -1, 0] });
 * viewer.setBrush({ brushSizes: [2, 6, 18] });
 * ```
 */
export class SplootViewer {
  readonly canvas: HTMLCanvasElement;
  readonly controls: OrbitControls;
  brush: BrushSettings;
  /** See `setMode`. */
  mode: RenderMode;
  /** See `setEffects`. Treat as read-only. */
  effects: ColorEffect[] = [];
  background: [number, number, number];
  grain: number;
  /** See `setSky`. Treat as read-only. */
  skyOptions: SkyOptions = { ...defaultSky };
  private hasSky = false;
  /** See `setAnimation`. Treat as read-only. */
  animation: AnimationOptions | null = null;
  private boilStep = 0;
  /** A new animation step not drawn yet (frame pacing held it back). */
  private stepPending = false;
  private skyAbort?: AbortController;
  private skyImage: Awaited<ReturnType<typeof loadSky>> | null = null;
  private contextLost = false;
  private readonly splatLimit: number;

  /** Subclasses can use the GL context or the WebGPU renderer's onFrame hook. */
  protected renderer: StrokeRenderer | WebGPURenderer;

  get backend() {
    return 'gl' in this.renderer ? 'webgl2' : 'webgpu';
  }
  /** Borrow this viewer's device for textures and custom draws. It changes after device loss. */
  get gpuDevice(): GPUDevice | null {
    return 'device' in this.renderer ? this.renderer.device : null;
  }
  private sorter: DepthSorter;
  private data: SplatData | null = null;
  /**
   * Distance detail (see detail.ts): its options; the scene as drawn (the
   * near set and the far one, bucketed into regions) and its regions, or
   * null with it off (then `data` is drawn as it is); each region's weights
   * this frame; and the sets requested and present in the CPU draw order.
   */
  private detailOpts: DetailOptions = { ...defaultDetail };
  private drawn: SplatData | null = null;
  private detail: DetailChunks | null = null;
  private detailW = new Float32Array(0);
  private detailInc = new Uint8Array(0);
  private detailOrdered: Uint8Array | null = null;
  private detailRadius = 0;
  private lastDetail: { eye: number[]; at: number; band: number; gpu: boolean; ordered: Uint8Array | null } | null = null;
  private raw: SplatData | null = null;
  private envShown = true;
  private layered = false;
  // One pending replacement. Edits can rebuild the visible scene while it loads.
  private pending?: LoadOptions;
  private sceneAbort?: AbortController;
  private processing = new AbortController();
  private revision = 0;
  private cleanupDirty = false;
  /** The last cleanup's stats (the scene's core: centre and radius), null without cleanup. */
  protected stats: CleanupStats | null = null;
  private simplifyStatsValue: SimplifyStats | null = null;
  private cleanupOpt: Partial<CleanupOptions> | boolean = false;
  private simplifyOpt: Partial<SimplifyOptions> | number = 0;
  /** The scene's splats after cleanup (and its back layer), before simplifying; a new object for each new scene. */
  protected cleaned: { data: SplatData; back: Uint8Array | null } | null = null;
  /** Drawing a snapshot (see `snapshot`): overlays drawn in `afterDraw` leave it out. */
  protected snapshotting = false;
  private lastTick = 0;
  private ownsCanvas: boolean;
  private resizeObserver: ResizeObserver;
  private raf = 0;
  /** Something changed: draw the next frame. */
  protected dirty = true;
  private lastSortView: Float32Array | null = null;
  /** See `ViewerOptions.sortNearViewOnly`. */
  private nearViewOnly = false;
  /** The last CPU sort's near-view bounds (see NearView), and where the camera was; null if it sorted everything. */
  private lastSortNear: (NearView & { at: [number, number, number] }) | null = null;
  private pixelRatio: number | undefined;
  /** See `ViewerOptions.motionPixelRatio`; can be changed at any time. */
  motionPixelRatio: number | null;
  /** See `setRenderScale`. Treat as read-only. */
  renderScale = 1;
  /** See `setOcclusion`. Treat as read-only. */
  occlusion = false;
  /** See `setColorSampling`. Treat as read-only. */
  colorSampling = true;
  /** See `setFill`. Treat as read-only. */
  fill: FillOptions = { ...defaultFill };
  /**
   * Fade the splats between the camera and a point, so they don't hide it
   * (see FrameParams.seeThrough; null: off). Set it each frame it changes
   * (from `step`, say); it takes effect in the next frame drawn.
   */
  seeThrough: FrameParams['seeThrough'] = null;
  /**
   * A pseudo-cast shadow on the splats under a point (see
   * FrameParams.castShadow; null: off). Set it each frame it changes (from
   * `step`, say); it takes effect in the next frame drawn.
   */
  castShadow: FrameParams['castShadow'] = null;
  /** Called after each frame is drawn (to count the frame rate, say). */
  onDraw?: (now: number) => void;
  /**
   * Called every animation frame before it's drawn (or not), with the time
   * since the last, seconds: the place to move layers (then call
   * `layerChanged`).
   */
  onFrame?: (dt: number, now: number) => void;
  /** Layers drawn among the splats (see `addLayer`). */
  private layers: Layer[] = [];
  /** When a layer last changed (see `layerChanged`). */
  private layerChangedAt = -Infinity;
  /** See `ViewerOptions.framePacing`; can be changed at any time. */
  framePacing = true;
  /** The display's refresh interval, ms, measured from frames that draw nothing. */
  private refresh = 1000 / 60;
  private refreshKnown = false;
  private lastRaf = 0;
  private rafDrew = true;
  /** While drawing continuously, draw every `pace`-th refresh. */
  private pace = 1;
  private paceSince = 0;
  /** Recent frames that took longer than `pace` refreshes (1) or not (0). */
  private paceLate: number[] = [];
  /** Trying one refresh fewer than `probeFrom` (0: not trying); its frames so far and how many were late. */
  private probeFrom = 0;
  private probeFrames = 0;
  private probeLate = 0;
  private probeAgain = 0;
  private lastDraw = -Infinity;
  /** A new draw order from the sorter, uploaded at the start of the next frame. */
  private pendingOrder: Uint32Array | null = null;
  private pendingBehind = 0;
  private pendingRows: number[] | null = null;
  private lastMove = -Infinity;
  /** Keep drawing until then, so the strokes' smoothed occlusion settles. */
  private settleUntil = -Infinity;
  private lowRes = false;
  /** Cross-fading into a changed picture (new draw order, sharpening) until this time. */
  private fadeUntil = 0;
  private fading = false;
  private previousPaint?: { view: Float32Array; proj: Float32Array; width: number; height: number };
  private reorderUntil = -Infinity;
  private lastFrame = 0;
  protected disposed = false;
  private sortModeValue: SortMode = 'auto';
  /** The back layer, for sorting (see `DepthSorter.setPositions`). */
  private sortLayers: { back: Uint8Array; center: [number, number, number]; coreRadius: number } | null = null;
  /** Whether the worker has the current splats. */
  private workerHasSplats = false;

  constructor(opts: ViewerOptions = {}) {
    this.ownsCanvas = !opts.canvas;
    this.canvas = opts.canvas ?? document.createElement('canvas');
    if (this.ownsCanvas) {
      Object.assign(this.canvas.style, { width: '100%', height: '100%', display: 'block' });
      (opts.container ?? document.body).appendChild(this.canvas);
    }
    this.pixelRatio = opts.pixelRatio;
    this.motionPixelRatio = opts.motionPixelRatio ?? null;
    if (opts.renderScale) this.setRenderScale(opts.renderScale);
    if (opts.occlusion) this.setOcclusion(true);
    if (opts.colorSampling === false) this.setColorSampling(false);
    if (opts.fill) this.setFill(opts.fill);
    if (opts.ambientOcclusion) this.setAmbientOcclusion(opts.ambientOcclusion);
    if (opts.framePacing === false) this.framePacing = false;
    if (opts.sort) this.sortModeValue = opts.sort;
    this.brush = { ...defaultBrush };
    this.mode = opts.mode ?? 'sploot';
    this.background = parseColor(opts.background ?? '#f3ede2');
    this.grain = opts.grain ?? 0.6;

    this.renderer = opts.webgpu?.create(this.canvas) ?? new StrokeRenderer(this.canvas);
    const small = matchMedia('(pointer: coarse)').matches ||
      ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
    const budget = opts.splatBudgetBytes ?? (small ? 256 : 768) * 1024 ** 2;
    // 32 packed + 32 stroke + 16 visibility + 4 order + 2 detail.
    // Two RG32UI sort buffers can each pad to twice the number of splats.
    this.splatLimit = Math.max(0, Math.floor(budget / (120 * 4096))) * 4096;
    if ('gl' in this.renderer) {
      this.canvas.addEventListener('webglcontextlost', this.loseContext);
      this.canvas.addEventListener('webglcontextrestored', this.restoreContext);
    } else this.watchDevice(this.renderer);
    this.renderer.layers = this.layers;
    if (opts.frontToBack === false) this.renderer.frontToBack = false;
    if (opts.slimVaryings) this.renderer.slimVaryings = true;
    if (opts.textureDerivatives === false) this.renderer.textureDerivatives = false;
    if (opts.gaussiansFrontToBack === false) this.renderer.gaussiansFrontToBack = false;
    this.nearViewOnly = !!opts.sortNearViewOnly;
    this.renderer.onChange = () => this.invalidate();
    if (opts.brush) this.setBrush(opts.brush);  // (a preset's effects need the renderer)
    if (opts.effects) this.setEffects(opts.effects);
    if (opts.volumetric) this.setVolumetric(opts.volumetric);  // (after the brush: a preset may set it)
    if (opts.skyOptions) this.setSkyOptions(opts.skyOptions);
    if (opts.animation) this.setAnimation(opts.animation);
    if (opts.sky) this.setSky(opts.sky).catch((e) => console.error(e));
    this.sorter = new DepthSorter();
    this.sorter.onSorted = (indices, behind, rows, include) => {
      if (this.disposed) return;
      if (this.sortsOnGPU) return;  // switched since
      // Uploaded when the next frame starts: uploading now, while the GPU is
      // still drawing with the old order, can block the page until it's done.
      this.pendingOrder = indices;
      this.detailOrdered = include;
      this.pendingBehind = behind;
      this.pendingRows = rows;
      this.dirty = true;
      // A new order swaps overlapping strokes; with the camera still, fade it in.
      if (this.cameraStill()) this.startFade();
    };

    this.controls = new OrbitControls(this.canvas);
    if (opts.fov) this.controls.fov = (opts.fov * Math.PI) / 180;
    if (opts.up) this.controls.up = opts.up;
    this.controls.onChange = () => {
      this.dirty = true;
      this.lastMove = performance.now();
    };

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.resize();
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Splats currently drawn (after cleanup). */
  get splatCount() {
    return this.data?.count ?? 0;
  }

  /** Splats in the loaded scene's own environment (its sky; see `SplatData.environment`), 0 if none. */
  get environmentCount() {
    return this.raw?.environment ?? 0;
  }

  /** Whether the scene's own environment is drawn (see `showEnvironment`). */
  get environmentShown() {
    return this.envShown;
  }

  /**
   * Draw the scene's own environment (its sky and far surroundings, for a
   * streamed SOG that has one) or leave it out, e.g. to show a sky set with
   * `setSky` instead. Nothing is reloaded.
   */
  async showEnvironment(on: boolean) {
    if (on === this.envShown) return;
    this.envShown = on;
    if (this.environmentCount) await this.rebuild();
    else if (this.pending) this.retireProcessing();
  }

  /** Result of the last cleanup, or null if it was off. */
  get cleanupStats(): CleanupStats | null {
    return this.stats;
  }

  /** Result of the last simplify pass, or null if it was off. */
  get simplifyStats(): SimplifyStats | null {
    return this.simplifyStatsValue;
  }

  /** Load a URL, File/Blob or ArrayBuffer. A newer load or setSplats supersedes this one with AbortError. */
  async load(src: string | Blob | ArrayBuffer, opts: LoadOptions = {}): Promise<SplatData> {
    return this.replaceScene({ ...opts, cleanup: opts.cleanup ?? true }, async signal => {
      const data = typeof src === 'string'
        ? await loadSplatUrl(src, opts.onProgress, signal, { ...opts, device: this.gpuDevice, capacity: this.gpuMaxSplats })
        : await decodeScene(src, src instanceof File ? src.name : '', signal);
      if (!data.count) throw new Error('sploot: scene has no splats');
      return data;
    });
  }

  /** The most splats this GPU can draw at once (see `setSplats`). */
  get gpuMaxSplats() {
    return Math.min(this.renderer.maxSplats, this.splatLimit);
  }

  /**
   * Display splats you built or parsed yourself. Resolves once they are on
   * screen. Throws if they're more than this GPU can draw (`gpuMaxSplats`).
   */
  async setSplats(data: SplatData, opts: Pick<LoadOptions, 'fit' | 'up' | 'cleanup' | 'simplify' | 'signal'> = {}) {
    await this.replaceScene({ ...opts }, () => data);
  }

  private async replaceScene(request: LoadOptions, read: (signal: AbortSignal) => Promise<SplatData> | SplatData) {
    const check = () => {
      request.signal?.throwIfAborted();
      if (this.disposed || this.pending !== request) throw new DOMException('Scene superseded', 'AbortError');
    };
    request.signal?.throwIfAborted();
    this.sceneAbort?.abort();
    const loading = this.sceneAbort = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, loading.signal]) : loading.signal;
    this.pending = request;
    try {
      check();
      const raw = await read(signal);
      check();
      const max = this.gpuMaxSplats;
      if (raw.count > max) {
        throw new Error(`sploot: ${raw.count.toLocaleString()} splats are more than this GPU can draw (${max.toLocaleString()} at most): try a lower level of detail`);
      }
      // If the user edited processing settings mid-build, prepare the latest
      // settings from the decoded data without fetching the scene again.
      for (;;) {
        const revision = this.revision;
        const job = AbortSignal.any([signal, this.processing.signal]);
        const prepared = await this.prepare(raw, request, null, job).catch(error => {
          if (revision === this.revision) throw error;
          return null;
        });
        check();
        if (!prepared || revision !== this.revision) continue;
        this.commit(prepared, request);
        if (request.fit !== false) this.fit();
        return raw;
      }
    } finally {
      if (this.pending === request) {
        this.pending = undefined;
        this.sceneAbort = undefined;
      }
    }
  }

  /**
   * The share of the shown splats each brush rule paints (earlier rules take
   * theirs first), then the share left for the default brush; null before a
   * scene is loaded.
   */
  ruleShares(): number[] | null {
    return this.data ? ruleShares(this.data, this.brush.rules.slice(0, MAX_RULES)) : null;
  }

  /** As ruleShares, counting large scenes off the UI thread. */
  async ruleSharesAsync(signal?: AbortSignal): Promise<number[] | null> {
    signal?.throwIfAborted();
    if (!this.data) return null;
    const { count, scales, colors, elongationRank } = this.data;
    const rules = this.brush.rules.slice(0, MAX_RULES);
    if (count < 32768 || typeof Worker === 'undefined' || rules.every(r => r.off)) return ruleShares(this.data, rules);
    // Exclude positions, rotations and custom brush textures from the clone.
    return runJob<number[]>(() => new RulesWorker(), {
      scene: { count, scales, colors, elongationRank },
      rules: rules.map(({ brush, when, off }) => ({ brush, when, off })),
    }, signal);
  }

  /** Re-run cleanup on the current scene with new options (or `false` to show it raw). */
  async setCleanup(cleanup: Partial<CleanupOptions> | boolean) {
    this.cleanupOpt = cleanup;
    this.cleanupDirty = true;
    if (this.pending) this.pending.cleanup = cleanup;
    await this.rebuild();
  }

  /** Re-run the merge pass with a new amount or options (0 = off). */
  async setSimplify(simplify: Partial<SimplifyOptions> | number) {
    this.simplifyOpt = simplify;
    if (this.pending) this.pending.simplify = simplify;
    await this.rebuild();
  }

  /**
   * Distance detail: near the camera the scene's own splats, further off a
   * coarser copy, faded between by region (see detail.ts). Turning it on or
   * off, or a new coarseness, builds the scene again (the copy takes a
   * moment); the distance and band take effect at once. Unset keys keep
   * their value.
   */
  async setDetail(opts: Partial<DetailOptions>) {
    const before = this.detailOpts;
    this.detailOpts = { ...before, ...opts };
    const d = this.detailOpts;
    const rebuild = d.enabled !== before.enabled || (d.enabled && d.coarseness !== before.coarseness);
    this.dirty = true;
    if (rebuild) await this.rebuild();
  }

  /** Distance detail's options (see `setDetail`). Treat as read-only. */
  get detailOptions(): DetailOptions {
    return this.detailOpts;
  }

  /** How many splats distance detail's far set has (0 with it off): to compare with `splatCount`. */
  get detailFarCount() {
    return this.detail ? this.detail.splat.length - this.detail.near : 0;
  }

  private retireProcessing() {
    this.revision++;
    this.processing.abort();
    this.processing = new AbortController();
  }

  private async rebuild() {
    this.retireProcessing();
    if (!this.raw || this.disposed) return;
    const cached = this.cleanupDirty ? null : this.cleaned;
    const signal = this.processing.signal;
    try {
      const prepared = await this.prepare(this.raw, { cleanup: this.cleanupOpt, simplify: this.simplifyOpt }, cached, signal);
      if (!signal.aborted) this.commit(prepared);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  /** All worker results stay local until the request can commit, including
   * the cleaned data Monet uses for physics and the stats shown by the UI. */
  private async prepare(raw: SplatData, { cleanup = false, simplify = 0 }: LoadOptions,
    cached: SplootViewer['cleaned'], signal: AbortSignal) {
    let packed: PackedSplats | undefined;
    const so: Partial<SimplifyOptions> = typeof simplify === 'number' ? { amount: simplify } : simplify;
    const merge = (so.amount ?? 0) > 0 || (so.smoothColor ?? 0) > 0;
    let stats = cached ? this.stats : null;
    let cleaned = cached ?? { data: raw, back: null };
    if (!cached && cleanup !== false) {
      const res = await prepareCleanup(raw, cleanup === true ? {} : cleanup, signal,
        !merge && !this.detailOpts.enabled && (this.envShown || !raw.environment));
      packed = res.packed;
      signal.throwIfAborted();
      stats = res.stats;
      cleaned = { data: res.data, back: res.backLayer.includes(1) ? res.backLayer : null };
    }
    let { data, back } = cleaned;
    if (!this.envShown && data.environment) {
      data = withoutEnvironment(data);
      back = back && back.subarray(0, data.count);
      if (back && !back.includes(1)) back = null;
    }
    let simplifyStats: SimplifyStats | null = null;
    let detail: ReturnType<typeof buildDetail> | null = null;
    if (merge || (this.detailOpts.enabled && data.count)) {
      const result = await prepareSplats({
        input: data, backLayer: back, pack: true,
        // Smoothing alone must not turn on the default merge amount.
        opts: merge ? { amount: 0, ...so } : null,
        detail: this.detailOpts.enabled ? { coarseness: this.detailOpts.coarseness, capacity: this.gpuMaxSplats } : undefined,
      }, signal);
      signal.throwIfAborted();
      if (result.simplified) {
        data = result.simplified.data;
        back = result.simplified.backLayer;
        simplifyStats = result.simplified.stats;
      }
      detail = result.detail;
      packed = result.packed;
      if (this.detailOpts.enabled && data.count && !detail)
        console.warn('sploot: distance detail is off for this scene: with its far copy, it is more splats than this GPU can draw');
    }
    packed ??= await packAsync(data, signal);
    return { raw, data, back, detail, cleaned, stats, simplifyStats, packed, jitter: (so.smoothColor ?? 0) > 0 };
  }

  private commit(prepared: Awaited<ReturnType<SplootViewer['prepare']>>, request?: LoadOptions) {
    const { data, back, detail } = prepared;
    const drawn = detail ? detail.data : data;
    const drawnBack = detail ? detail.back : back;
    if (!this.contextLost) {
      this.renderer.setSplats(prepared.packed, drawn.count, drawnBack, drawn.positions);
      this.renderer.setDetailSplats(detail?.chunks.splat ?? null);
    }
    if (request) {
      this.retireProcessing(); // retire outstanding edits to the previous scene
      this.raw = prepared.raw;
      this.cleanupOpt = request.cleanup ?? false;
      this.simplifyOpt = request.simplify ?? 0;
      if (request.up) this.controls.up = request.up;
    }
    this.cleanupDirty = false;
    this.cleaned = prepared.cleaned;
    this.stats = prepared.stats;
    this.simplifyStatsValue = prepared.simplifyStats;
    this.renderer.jitterByColour = prepared.jitter;
    this.data = data;
    this.controls.bounds = prepared.packed.bounds ?? null;
    this.drawn = drawn;
    this.detail = detail ? detail.chunks : null;
    this.lastDetail = null;
    this.detailW = new Float32Array(detail ? detail.chunks.count * 2 : 0);
    this.detailInc = new Uint8Array(detail ? detail.chunks.count * 2 : 0);
    this.detailOrdered = null;
    this.detailRadius = detail ? detail.chunks.radius : 1;
    this.layered = !!drawnBack;
    if (this.detail) {
      // Weights for where the camera is now (from then on, each frame).
      this.updateDetail(this.viewMatrix(), true);
    }
    const s = this.stats;
    this.sortLayers = drawnBack && s ? { back: drawnBack, center: s.center, coreRadius: s.coreRadius } : null;
    this.renderer.sortLayered = !!this.sortLayers;
    this.workerHasSplats = false;
    this.sorter.cancel();  // (a sort still running is of the splats before)
    this.pendingOrder = null;
    this.lastSortView = null;
    this.previousPaint = undefined;
    this.fading = false;
    this.dirty = true;
    this.splatsChanged();
  }

  // --- For subclasses (monet's viewer adds physics and a third-person camera with these).

  /** A new scene's splats are shown (`cleaned` and `stats` are its). */
  protected splatsChanged() {}

  /** Every animation frame, before it's drawn (or not): `dt` seconds since the last (at most a quarter second). */
  protected step(_dt: number, _now: number) {}

  /** The view the picture is drawn (and sorted) from: the controls' camera. */
  protected viewMatrix(): Float32Array {
    return this.controls.view();
  }

  /** After each frame is drawn, with the picture on the canvas and its framebuffer bound: for overlays. */
  protected afterDraw(_now: number) {}

  /**
   * Change brush settings, or switch to a preset by name. Unset keys keep
   * their value. `effects` go to `setEffects` and `volumetric` to
   * `setVolumetric` rather than into the brush; a preset by name without
   * them clears the effects and turns volumetric off.
   */
  setBrush(b: Partial<BrushSettings> | string) {
    this.previousPaint = undefined;
    if (typeof b === 'string') {
      const preset = brushPresets[b];
      if (!preset) throw new Error(`sploot: unknown brush preset "${b}"`);
      const { effects, volumetric, ...brush } = preset;
      this.brush = { ...defaultBrush, ...brush };
      this.setEffects(effects ?? null);
      this.setVolumetric(volumetric ?? { enabled: false });
    } else {
      const { effects, volumetric, ...brush } = b;
      this.brush = { ...this.brush, ...brush };
      if (effects) this.setEffects(effects);
      if (volumetric) this.setVolumetric(volumetric);
    }
    this.dirty = true;
  }

  /**
   * Switch between brush strokes ('sploot') and the plain Gaussian splats
   * ('splat'). The brush settings are kept for when you switch back.
   */
  setMode(mode: RenderMode) {
    if (this.mode !== mode) this.previousPaint = undefined;
    this.mode = mode;
    this.dirty = true;
  }

  /**
   * Colour effects for the finished picture, in sploot mode only (splat
   * mode shows the plain Gaussians as they are), stacked like After
   * Effects': applied top first, each to the result of the ones above,
   * skipping any with `enabled: false` (see `ColorEffect`).
   * A string is a preset from `effectPresets`; null clears them.
   */
  setEffects(effects: ColorEffect[] | string | null) {
    if (effects === null) this.effects = [];
    else if (typeof effects === 'string') {
      const preset = effectPresets[effects];
      if (!preset) throw new Error(`sploot: unknown effects preset "${effects}"`);
      this.effects = preset();
    } else this.effects = upgradeEffects(structuredClone(effects));
    this.renderer.setGradeLUT(isIdentity(this.effects) ? null : bakeEffectsLUT(this.effects));
    this.previousPaint = undefined;
    this.dirty = true;
  }

  /**
   * Animate the strokes: `fps` times a second each one is redrawn turned,
   * moved, resized, curved and recoloured by a random amount up to the settings (see
   * `AnimationOptions`). Unset keys keep their value (or the default); null
   * stops it.
   */
  setAnimation(a: Partial<AnimationOptions> | null) {
    this.animation = a ? { ...defaultAnimation, ...this.animation, ...a } : null;
    this.dirty = true;
  }

  /** Render at `scale` (0.1-1) of the canvas's pixels across; see `ViewerOptions.renderScale`. */
  setRenderScale(scale: number) {
    this.renderScale = Math.min(Math.max(Number(scale) || 1, 0.1), 1);
    this.dirty = true;
  }

  /** Fade strokes the surfaces in front hide, or not; see `ViewerOptions.occlusion`. */
  setOcclusion(on: boolean) {
    this.occlusion = !!on;
    this.dirty = true;
  }

  /** Strokes take the Gaussian render's colour, or keep their splat's; see `ViewerOptions.colorSampling`. */
  setColorSampling(on: boolean) {
    this.colorSampling = !!on;
    this.dirty = true;
  }

  /** See `AmbientOcclusion`. Treat as read-only. */
  ambientOcclusion: AmbientOcclusion = { ...defaultAmbientOcclusion };

  /** Darken creases and corners (see `AmbientOcclusion`); unset keys keep their value. */
  setAmbientOcclusion(ao: Partial<AmbientOcclusion>) {
    this.ambientOcclusion = { ...this.ambientOcclusion, ...ao };
    this.dirty = true;
  }

  /** See `Volumetric`. Treat as read-only. */
  volumetric: Volumetric = cloneVolumetric(defaultVolumetric);
  /** Its lookup texture, baked when it changes (undefined: not yet). */
  private volumetricBake: ReturnType<typeof bakeVolumetric> | undefined;

  /**
   * Splats' opacity and tint by their distance from the camera, set by
   * keypoints (see `Volumetric`); unset keys keep their value.
   */
  setVolumetric(v: Partial<Volumetric>) {
    this.volumetric = cloneVolumetric({ ...this.volumetric, ...v });
    this.volumetricBake = undefined;
    this.dirty = true;
  }

  /**
   * Fill the bare paper the strokes leave in small gaps with the colours
   * around them (`gaps` > 0 turns it on), in sploot mode. Unset keys keep
   * their value. Apart from the brush: `setBrush` and presets leave it be.
   */
  setFill(fill: Partial<FillOptions>) {
    this.fill = { ...this.fill, ...fill };
    this.dirty = true;
  }

  setBackground(color: string, grain = this.grain) {
    this.background = parseColor(color);
    this.grain = grain;
    this.dirty = true;
  }

  /**
   * An equirectangular sky (an HDRI) behind the scene, in place of the paper
   * colour: a Radiance `.hdr`, or any image the browser reads (JPEG, PNG,
   * WebP, AVIF), from a URL, File/Blob or ArrayBuffer. Its middle faces the
   * camera at yaw 0 and its top is the viewer's up. The grain and vignette
   * still go over it. null takes it away. Resolves once it shows.
   */
  async setSky(src: string | Blob | ArrayBuffer | null, opts?: Partial<SkyOptions>) {
    this.skyAbort?.abort();
    if (this.disposed) return;
    if (opts) this.setSkyOptions(opts);
    if (src === null) {
      this.skyImage?.image?.close();
      this.skyImage = null;
      this.hasSky = false;
      if (!this.contextLost) this.renderer.setSky(null);
      this.dirty = true;
      return;
    }
    const request = this.skyAbort = new AbortController();
    try {
      const sky = await loadSky(src, this.renderer.maxSkyWidth, request.signal);
      if (request.signal.aborted) {
        sky.image?.close();
        return;
      }
      if (!this.contextLost) this.renderer.setSky(sky);
      this.skyImage?.image?.close();
      this.skyImage = sky;
      this.hasSky = true;
      this.dirty = true;
    } catch (error) {
      if (!request.signal.aborted) throw error;
    } finally {
      if (this.skyAbort === request) this.skyAbort = undefined;
    }
  }

  /** Whether a sky is showing (see `setSky`). */
  get sky() {
    return this.hasSky;
  }

  /** Exposure (stops) and rotation (degrees) of the sky. */
  setSkyOptions(opts: Partial<SkyOptions>) {
    this.skyOptions = { ...this.skyOptions, ...opts };
    this.dirty = true;
  }

  /** Point the camera at the bulk of the scene, ignoring far-flung outliers. */
  fit() {
    const d = this.data;
    if (!d || !d.count) return;
    const step = Math.max(1, Math.floor(d.count / 20000));
    // Reuse one numeric sort buffer. Read radial distances from the
    // original triples, not the three independently sorted coordinates.
    const sample = new Float64Array(Math.ceil(d.count / step));
    const p = d.positions, middle = sample.length >> 1;
    const c: Vec3 = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      for (let i = 0; i < sample.length; i++) sample[i] = p[i * step * 3 + axis];
      c[axis] = sample.sort()[middle];
    }
    for (let i = 0, j = 0; i < sample.length; i++, j += step * 3)
      sample[i] = Math.hypot(p[j] - c[0], p[j + 1] - c[1], p[j + 2] - c[2]);
    // Captures have far-flung background splats, so frame the median
    // splat distance rather than the full extent.
    const r = sample.sort()[middle] || 1;
    this.controls.set({ target: c, distance: r / Math.sin(this.controls.fov / 2) });
  }

  /** Force a redraw on the next frame. */
  invalidate() {
    this.dirty = true;
  }

  /**
   * Draw `layer`'s triangles among the splats (see layers.ts): a character,
   * a prop. Each of its parts is placed in the splats' depth order by its
   * centre, and the parts hide each other by depth.
   */
  addLayer(layer: Layer) {
    if (!this.layers.includes(layer)) this.layers.push(layer);
    this.layerChanged();
  }

  /** Stop drawing `layer`, and free its resources. */
  removeLayer(layer: Layer) {
    const i = this.layers.indexOf(layer);
    if (i < 0) return;
    this.layers.splice(i, 1);
    layer.dispose?.();
    this.dirty = true;
  }

  /**
   * A layer moved or changed: redraw, and don't cross-fade from the last
   * frame for a moment (it would leave a trail behind what moves).
   */
  layerChanged() {
    this.dirty = true;
    this.layerChangedAt = performance.now();
  }

  private resize() {
    const dpr = this.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.dirty = true;
    }
  }

  /**
   * How far away the scene in the middle of the view is: the near end (10th
   * percentile) of the depths of the splats within 20° of where the camera
   * looks. Null with no splats there.
   */
  sceneDepth(): number | null {
    const d = this.data;
    if (!d?.count) return null;
    const c = this.controls, e = c.eye(), t = c.target, n = c.distance;
    const f = [(t[0] - e[0]) / n, (t[1] - e[1]) / n, (t[2] - e[2]) / n];
    const tan2 = Math.tan((20 * Math.PI) / 180) ** 2;
    const p = d.positions;
    // A sample of about 200k is plenty, and takes a few ms.
    const step = Math.max(1, Math.floor(d.count / 200_000));
    const depths = new Float64Array(Math.ceil(d.count / step));
    let count = 0;
    for (let i = 0; i < d.count; i += step) {
      const x = p[i * 3] - e[0], y = p[i * 3 + 1] - e[1], z = p[i * 3 + 2] - e[2];
      const depth = x * f[0] + y * f[1] + z * f[2];
      if (depth > 0 && x * x + y * y + z * z - depth * depth < depth * depth * tan2) depths[count++] = depth;
    }
    if (count < 20) return null;
    return depths.subarray(0, count).sort()[Math.floor(0.1 * (count - 1))];
  }

  /**
   * Put the orbit target on the scene in front of the camera (at
   * `sceneDepth`), the eye where it is, when it's far short of it: less
   * than `share` of the way (default 1%). Moves, panning, the wheel and the
   * clipping planes are all measured in the distance to the target, so one
   * just in front of the eye (SuperSplat's fly cameras put it 0.0001 away)
   * makes them crawl and turning orbit nothing. Returns whether it moved.
   */
  targetScene(share = 0.01, depth = this.sceneDepth()): boolean {
    const c = this.controls;
    if (!depth || c.distance >= depth * share) return false;
    const e = c.eye(), t = c.target, n = c.distance;
    const f = [(t[0] - e[0]) / n, (t[1] - e[1]) / n, (t[2] - e[2]) / n];
    c.set({ target: [e[0] + f[0] * depth, e[1] + f[1] * depth, e[2] + f[2] * depth], distance: depth });
    return true;
  }

  /**
   * A move speed (`controls.speed`) for the scene from the current view.
   * Moves are measured in the distance to the target, so a target just in
   * front of the camera, far short of the scene (as some SuperSplat start
   * views have), makes them crawl: this is half the scene's depth (see
   * `sceneDepth`) over that distance, at least 0.1 and at most 100, so
   * every scene's keys move 0.3 of its depth a second (with the default
   * `moveSpeed`). A target just in front of the eye is better moved out
   * first (see `targetScene`).
   */
  suggestedSpeed(depth = this.sceneDepth()): number {
    if (!depth) return 1;
    return Math.min(Math.max((0.5 * depth) / this.controls.distance, 0.1), 100);
  }

  /**
   * Render the current view at full resolution and return it as an image
   * data URL (`type` as for `canvas.toDataURL`), once the splats are sorted
   * and the brush scans have loaded.
   */
  async snapshot(type = 'image/png'): Promise<string> {
    await this.renderer.prepareBrush(this.brush);
    // A camera edit can precede the next frame. Ask for its order now,
    // including a replacement queued behind an earlier worker request.
    if (this.data && !this.sortsOnGPU && !this.contextLost && !this.disposed) {
      this.sortForView(this.viewMatrix(), this.canvas.width / this.canvas.height);
      await this.sorter.waitForCurrent();
    }
    if (this.disposed) throw new DOMException('Viewer disposed', 'AbortError');
    this.fading = false;
    this.dirty = true;
    // (Without overlays: they're for looking at, not keeping.)
    this.snapshotting = true;
    try {
      this.draw(performance.now(), true);
      return this.canvas.toDataURL(type);
    } finally {
      this.snapshotting = false;
      // (Again, with any overlay the snapshot left out.)
      this.dirty = true;
    }
  }

  /** Frame pacing now: frames are drawn every `every` refreshes of a `refreshRate` Hz display. */
  get framePace() {
    return { every: this.framePacing ? this.pace : 1, refreshRate: 1000 / this.refresh };
  }

  private frame = (t: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    if (this.contextLost) return;
    // The refresh interval, from frames after one that drew nothing (a frame
    // that draws can hold up the next while the GPU catches up).
    const dt = t - this.lastRaf;
    this.lastRaf = t;
    if (!this.rafDrew && dt > 3 && dt < 60 && (!this.refreshKnown || dt < this.refresh * 1.5)) {
      this.refresh = this.refreshKnown ? this.refresh + (dt - this.refresh) * 0.1 : dt;
      this.refreshKnown = true;
    }
    // Up to a quarter second a frame, so what moves keeps its pace on slow frames.
    const since = Math.min(Math.max(t - this.lastTick, 0), 250) / 1000;
    this.lastTick = t;
    this.step(since, t);
    this.onFrame?.(since, t);
    this.rafDrew = this.draw(t, false);
    if (this.renderer.countStrokes) this.renderer.pollStrokeCount(t);
    if (this.renderer.timer.enabled) this.renderer.timer.poll();
  };

  /**
   * Time each render pass on the GPU (sort, Gaussians, strokes, gap
   * filling…) into `gpuTimes`. Off by default; needs the browser's
   * EXT_disjoint_timer_query_webgl2 or WebGPU timestamp queries (see `gpuTimingSupported`).
   */
  get gpuTiming() {
    return this.renderer.timer.enabled;
  }
  set gpuTiming(on: boolean) {
    const t = this.renderer.timer;
    if (t.enabled === on) return;
    t.enabled = on;
    if (!on) t.reset();
    this.dirty = true;
  }

  /** See `ViewerOptions.frontToBack`; can be changed at any time. */
  get frontToBack() {
    return this.renderer.frontToBack;
  }
  set frontToBack(on: boolean) {
    if (this.renderer.frontToBack === on) return;
    this.renderer.frontToBack = on;
    this.dirty = true;
  }

  /** See `ViewerOptions.slimVaryings`; can be changed at any time (the stroke shaders recompile). */
  get slimVaryings() {
    return this.renderer.slimVaryings;
  }
  set slimVaryings(on: boolean) {
    if (this.renderer.slimVaryings === on) return;
    this.renderer.slimVaryings = on;
    this.dirty = true;
  }

  /** See `ViewerOptions.gaussiansFrontToBack`; can be changed at any time. */
  get gaussiansFrontToBack() {
    return this.renderer.gaussiansFrontToBack;
  }
  set gaussiansFrontToBack(on: boolean) {
    if (this.renderer.gaussiansFrontToBack === on) return;
    this.renderer.gaussiansFrontToBack = on;
    this.dirty = true;
  }

  /** See `ViewerOptions.textureDerivatives`; can be changed at any time (the stroke shaders recompile). */
  get textureDerivatives() {
    return this.renderer.textureDerivatives;
  }
  set textureDerivatives(on: boolean) {
    if (this.renderer.textureDerivatives === on) return;
    this.renderer.textureDerivatives = on;
    this.dirty = true;
  }

  /**
   * Whether the last frame drawn was one `gpuTiming` timed: those wait on
   * the GPU before every pass, so they take far longer than the rest; leave
   * them out of frame-time figures.
   */
  get gpuTimedLastFrame() {
    return this.renderer.timer.lastFrameTimed;
  }

  /** Whether this browser can time GPU passes (see `gpuTiming`). */
  get gpuTimingSupported() {
    return this.renderer.timer.supported;
  }

  /** GPU time per pass, from its samples over the last few seconds (see `gpuTiming`); null until measured. */
  get gpuTimes() {
    return this.renderer.timer.times;
  }

  /**
   * Count how many strokes (or Gaussians, in splat mode) each frame draws,
   * into `strokesDrawn`: what's left once those off screen, faded out,
   * thinned, hidden by a rule or left out are culled. Off by default; a
   * small GPU pass at most four times a second, read back without waiting.
   */
  get countStrokes() {
    return this.renderer.countStrokes;
  }
  set countStrokes(on: boolean) {
    this.renderer.countStrokes = on;
    if (!on) this.renderer.strokesDrawn = null;
    this.dirty = true;
  }

  /** How many strokes the last frame drew (see `countStrokes`); null while off or not yet counted. */
  get strokesDrawn() {
    return this.renderer.strokesDrawn;
  }

  /**
   * Frame pacing: after each frame drawn right after another, how many
   * refreshes it took. When over a quarter of the last 16 took longer than
   * the pace, it slows by one refresh (a late frame now and then is cheaper
   * than a slower pace). After a second and a half with hardly any late
   * frames, one refresh fewer is tried for 16 frames, and kept unless over a
   * quarter of them are late.
   */
  private paceFrame(refreshes: number, now: number) {
    const late = refreshes > this.pace ? 1 : 0;
    if (this.probeFrom) {
      this.probeFrames++;
      this.probeLate += late;
      if (this.probeFrames < 16) return;
      if (this.probeLate > 4) {
        this.pace = this.probeFrom;
        this.probeAgain = now + 4000;
      }
      this.probeFrom = 0;
      this.paceLate = [];
      this.paceSince = now;
      return;
    }
    this.paceLate.push(late);
    if (this.paceLate.length > 16) this.paceLate.shift();
    const lates = this.paceLate.reduce((a, b) => a + b, 0);
    // Never slower than about 24 frames a second.
    const slowest = Math.max(1, Math.floor(1000 / this.refresh / 24));
    if (lates > 4 && this.pace < slowest) {
      this.pace++;
      this.paceLate = [];
      this.paceSince = now;
    } else if (this.pace > 1 && lates <= 1 && this.paceLate.length >= 16 && now - this.paceSince > 1500 && now > this.probeAgain) {
      this.probeFrom = this.pace;
      this.probeFrames = 0;
      this.probeLate = 0;
      this.pace--;
    }
  }

  /** Draws the frame if anything changed; returns whether it did. */
  private draw(now: number, still: boolean): boolean {
    if (this.contextLost) return false;
    // Moving: render at the reduced resolution; sharpen 150 ms after it stops.
    const moving = !still && now - this.lastMove < 150;
    if (this.lowRes && !moving && !still) {
      this.dirty = true;
      this.startFade();
    }
    // While settling, keep rendering with a decaying cross-fade from the last
    // frame (time-based, so it lasts the same at any frame rate), then one
    // last crisp frame.
    const elapsed = Math.max(0, now - this.lastFrame);
    let fade = 0;
    if (this.fading) {
      this.dirty = true;
      if (now >= this.fadeUntil) this.fading = false;
      // (The gap is capped: with a still camera the last frame may be long ago.)
      else if (this.cameraStill()) fade = Math.exp(-Math.min(elapsed, 33) / 70);
    }
    // Layers moving: no cross-fade (see layerChanged).
    const layersMoving = now - this.layerChangedAt < 200;
    // Something changed (not just an animation step, which leaves occlusion
    // as is, or settling). Settling and animation steps redraw without
    // marking the frame dirty: a frame the pacing holds back would leave the
    // mark, the next would take it for a change and settle on, never idle.
    const changed = this.dirty;
    const settling = !still && now < this.settleUntil;
    // Animating: a new picture at each step.
    const a = this.animation;
    const anim = a && this.mode === 'sploot' && [a.turn, a.moveBy === 'screen' ? a.movePx : a.move, a.size, a.curve, a.hue, a.saturation, a.brightness].some((v) => v > 0) ? a : null;
    if (anim) {
      const step = Math.floor((now * Math.min(Math.max(anim.fps, 0.1), 60)) / 1000);
      if (step !== this.boilStep) {
        this.boilStep = step;
        this.stepPending = true;
      }
    }
    if (!this.dirty && !settling && !this.stepPending) {
      // A deliberately idle refresh (e.g. between 12 fps animation steps)
      // is not a missed deadline. Respond immediately to the next change.
      this.lastDraw = -Infinity;
      return false;
    }
    // Frame pacing: while drawing continuously, wait for the paced refresh
    // (half a refresh early, as frame times are whole refreshes).
    const since = now - this.lastDraw;
    const continuous = !still && since < 250;
    if (continuous && this.framePacing && since < (this.pace - 0.5) * this.refresh) return false;
    if (continuous && this.framePacing) this.paceFrame(Math.round(since / this.refresh), now);
    if (!still) this.lastDraw = now;
    this.dirty = false;
    this.stepPending = false;
    // Strokes' occlusion eases over ~90 ms (see FrameParams.settle), so draw on
    // for half a second after a change; a still render (snapshot) takes it as is.
    const settle = still ? 1 : 1 - Math.exp(-Math.min(elapsed, 100) / 90);
    this.lastFrame = now;

    const { width, height } = this.canvas;
    const cssPx = width / Math.max(this.canvas.clientWidth, 1);
    // The render scale, and lower still while moving if asked (never higher).
    const scale = this.renderScale;
    const resolution = moving && this.motionPixelRatio ? Math.min(scale, this.motionPixelRatio / cssPx) : scale;
    this.lowRes = resolution < scale;
    const view = this.viewMatrix();
    const resorted = this.sortForView(view, width / height);
    const reordered = resorted || !!this.pendingOrder;
    if (resorted && !still && this.cameraStill() && !layersMoving) {
      this.startFade();
      fade = Math.exp(-Math.min(elapsed, 33) / 70);
    }
    if (this.pendingOrder) {
      this.renderer.setOrder(this.pendingOrder, this.pendingBehind, this.pendingRows);
      this.pendingOrder = null;
    }
    const proj = this.controls.projection(width / height);
    // Reordering opaque paint changes whole patches of overlapping strokes.
    // Even in motion, ease the swap over a few frames, tracking the surface
    // with the Gaussian pass's depth. Never carry a different picture along.
    const prev = this.previousPaint;
    const paint = !still && !anim && !layersMoving && this.mode === 'sploot' && this.data;
    let reproject: Float32Array | undefined;
    if (paint && prev && prev.width === width && prev.height === height &&
        elapsed < 100 && this.renderer.needsSettling) {
      if (reordered && !fade) this.reorderUntil = now + 125;
      if (!fade && now < this.reorderUntil) {
        reproject = reprojection(view, proj, prev.view, prev.proj);
        if (reproject) fade = Math.exp(-Math.max(8, elapsed) / 33);
        else this.reorderUntil = -Infinity;
      }
    } else this.reorderUntil = -Infinity;
    this.previousPaint = paint ? { view, proj, width, height } : undefined;
    this.renderer.render({
      view,
      proj,
      backCore: this.sortLayers ? [...this.sortLayers.center, this.sortLayers.coreRadius] : undefined,
      width,
      height,
      brush: this.mode === 'splat' ? { ...this.brush, ...SPLAT_BRUSH } : this.brush,
      fill: this.mode === 'splat' ? undefined : this.fill,
      pxScale: cssPx,
      background: this.background,
      grain: this.grain,
      resolution,
      fade: layersMoving ? 0 : fade,
      reproject,
      sky: this.hasSky ? {
        ray: skyRayMatrix(view, proj, this.controls.up),
        exposure: 2 ** this.skyOptions.exposure,
        turn: this.skyOptions.rotation / 360,
      } : null,
      boil: anim ? { step: this.boilStep, ...anim } : null,
      settle,
      occlusion: this.occlusion,
      colorSampling: this.colorSampling,
      ao: this.ambientOcclusion.strength > 0
        ? { strength: this.ambientOcclusion.strength, radius: this.ambientOcclusion.radius * this.controls.distance } : null,
      volumetric: this.volumetricFrame(),
      seeThrough: this.seeThrough,
      castShadow: this.castShadow,
    });
    // Plain splats and strokes without history need no extra half-second
    // of identical frames. Fades and animation request their own redraws.
    if (!this.renderer.needsSettling || still) this.settleUntil = -Infinity;
    else if (changed) this.settleUntil = now + 500;
    this.afterDraw(now);
    this.onDraw?.(now);
    return true;
  }

  private volumetricFrame() {
    if (this.volumetricBake === undefined) this.volumetricBake = bakeVolumetric(this.volumetric);
    const b = this.volumetricBake;
    return b ? { data: b.data, scale: 1 / (b.range * this.controls.distance), blur: b.blur } : null;
  }

  /** See `ViewerOptions.sort`; can be changed at any time. */
  get sortMode() {
    return this.sortModeValue;
  }

  set sortMode(mode: SortMode) {
    this.sortModeValue = mode;
    if (this.sortsOnGPU) {
      this.sorter.cancel();
      this.detailOrdered = null;
      this.pendingOrder = null;
    }
    this.lastSortView = null;
    this.invalidate();
  }

  /**
   * The bounds of "near the view" for this view and aspect (see NearView):
   * the field of view widened by NEAR_VIEW_ANGLE each way, and a margin of
   * NEAR_VIEW_MARGIN of the orbit distance, which also covers big splats
   * whose centres are just off screen. And the camera's position.
   */
  private nearView(view: Float32Array, aspect: number): NearView & { at: [number, number, number] } {
    const proj = this.controls.projection(aspect);
    const widen = (t: number) => Math.tan(Math.min(Math.atan(t) + NEAR_VIEW_ANGLE, Math.PI / 2 - 0.01));
    const v = view;
    return {
      tx: widen(1 / proj[0]),
      ty: widen(1 / proj[5]),
      margin: this.controls.distance * NEAR_VIEW_MARGIN,
      at: [-(v[12] * v[0] + v[13] * v[1] + v[14] * v[2]), -(v[12] * v[4] + v[13] * v[5] + v[14] * v[6]), -(v[12] * v[8] + v[13] * v[9] + v[14] * v[10])],
    };
  }

  /** See `ViewerOptions.sortNearViewOnly`; can be changed at any time (it re-sorts). */
  get sortNearViewOnly() {
    return this.nearViewOnly;
  }
  set sortNearViewOnly(on: boolean) {
    if (this.nearViewOnly === on) return;
    this.nearViewOnly = on;
    this.lastSortView = null;
    this.dirty = true;
  }

  /** Whether the splats are sorted on the GPU now (see `sortMode`). */
  get sortsOnGPU() {
    // The GPU sorts both detail sets, even when only one is visible.
    const n = this.drawn?.count ?? 0;
    if (this.sortMode === 'cpu' || !this.renderer.canSortOnGPU(n)) return false;
    return this.backend === 'webgpu' || this.sortMode === 'gpu' || GpuSorter.padded(n) <= GPU_SORT_MAX;
  }

  /**
   * The last CPU sort's time, ms: in a worker, on another core, so it holds
   * up no frame, only how soon a new order comes. Null while sorting on the
   * GPU (its time is in `gpuTimes`) or before the first.
   */
  get cpuSortMs() {
    return this.sortsOnGPU ? null : this.sorter.lastMs;
  }

  private cameraStill() {
    return performance.now() - this.lastMove > 40;
  }

  private startFade() {
    this.fading = true;
    this.fadeUntil = performance.now() + 300;
  }

  /** Update the visible sets and their order. Only a GPU re-sort changes
   * the picture immediately. A worker result starts its fade on arrival. */
  private sortForView(view: Float32Array, aspect: number) {
    if (!this.data) return false;
    const gpu = this.sortsOnGPU;
    const near = this.nearViewOnly && !gpu ? this.nearView(view, aspect) : null;
    const detailMoved = this.detail && this.updateDetail(view);
    if (!detailMoved && !this.needsSort(view, near)) return false;
    const resort = !!this.lastSortView;
    this.lastSortView = view;
    this.lastSortNear = near;
    if (gpu) {
      this.renderer.sortOnGPU(view, this.sortLayers);
      this.pendingOrder = null;
      return resort;
    }
    if (!this.workerHasSplats) {
      const d = this.drawn ?? this.data;
      this.sorter.setPositions(d.positions, d.count, this.sortLayers ?? undefined, this.detail?.splat ?? null);
      this.workerHasSplats = true;
    }
    this.sorter.sort(view, near && { tx: near.tx, ty: near.ty, margin: near.margin }, this.detail ? this.detailInc : null);
    return false;
  }

  /**
   * Distance detail's weights (to the renderer, if they changed) and which
   * regions' sets to sort, for the camera of view matrix `v`. Returns
   * whether the sort's set changed from the last one sent (the order then
   * needs sorting again).
   */
  private updateDetail(v: Float32Array, force = false): boolean {
    const chunks = this.detail;
    if (!chunks) return false;
    // The camera's position: the view matrix's inverse translation.
    const eye = [0, 1, 2].map((i) => -(v[i * 4] * v[12] + v[i * 4 + 1] * v[13] + v[i * 4 + 2] * v[14]));
    const o = this.detailOpts;
    const at = o.distance * this.detailRadius, band = Math.max(o.band, 0.01) * at;
    const gpu = this.sortsOnGPU;
    // Redraws for brush edits, fades and animation can keep the same eye.
    // A new worker order can change which set must stay opaque even then.
    const ordered = gpu ? null : this.detailOrdered;
    const last = this.lastDetail;
    if (!force && last && last.at === at && last.band === band && last.gpu === gpu && last.ordered === ordered &&
        last.eye[0] === eye[0] && last.eye[1] === eye[1] && last.eye[2] === eye[2]) return false;
    if (!this.contextLost && (detailWeights(chunks, eye, at, band, this.detailW, ordered) || force))
      this.renderer.setDetailWeights(this.detailW);
    this.lastDetail = { eye, at, band, gpu, ordered };
    // The GPU always sorts both copies. On CPU, compare with the last
    // requested sets even when only the switch distance or band changed.
    return !gpu && detailInclude(chunks, eye, at, band, 0.1 * at, this.detailInc);
  }

  /**
   * Splats are ordered by planar view depth, which only depends on the view
   * direction, so panning and zooming never need a re-sort. With a back
   * layer, which splats go in it also depends on where the camera is.
   */
  private needsSort(v: Float32Array, near: (NearView & { at: [number, number, number] }) | null) {
    const l = this.lastSortView;
    if (!l) return true;
    // Sorting only near the view: again once the camera has moved a third of
    // the margin, or the view's shape changed (a resize, the field of view).
    const ln = this.lastSortNear;
    if (!near !== !ln) return true;
    if (near && ln) {
      if (Math.abs(near.tx - ln.tx) > 1e-4 || Math.abs(near.ty - ln.ty) > 1e-4) return true;
      // Roll changes the rectangular crop even when the depth axis is unchanged.
      if (v[0] * l[0] + v[4] * l[4] + v[8] * l[8] < 0.99996 || near.margin !== ln.margin) return true;
      if (Math.hypot(near.at[0] - ln.at[0], near.at[1] - ln.at[1], near.at[2] - ln.at[2]) > ln.margin / 3) return true;
    }
    // Re-sort after ~0.5° of turning. The sort runs in a worker and only the
    // latest request is queued, so while the camera moves it just keeps
    // sorting back to back; small, frequent reorders flicker far less than
    // occasional big ones.
    if (v[2] * l[2] + v[6] * l[6] + v[10] * l[10] < 0.99996) return true;
    return this.layered && Math.abs(v[14] - l[14]) > this.controls.distance * 0.005;
  }

  private loseContext = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    for (const layer of this.layers) layer.contextLost?.();
  };

  private watchDevice(renderer: WebGPURenderer) {
    void renderer.device.lost.then(async info => {
      if (this.disposed || this.renderer !== renderer) return;
      this.contextLost = true;
      for (const layer of this.layers) layer.contextLost?.();
      // Textures from the previous device cannot be bound after recovery.
      if (this.castShadow?.map instanceof GPUTexture) this.castShadow = null;
      const next = await requestWebGPU();
      if (!next) throw Error('sploot: lost WebGPU device, reload to retry. ' + info.message);
      renderer.dispose();
      const replacement = next.create(this.canvas);
      if (this.disposed) return replacement.dispose();
      this.restoreRenderer(replacement);
      this.watchDevice(replacement);
    }).catch(error => console.error(error));
  }

  private restoreContext = () => this.restoreRenderer(new StrokeRenderer(this.canvas));

  private restoreRenderer(renderer: StrokeRenderer | WebGPURenderer) {
    const previous = this.renderer;
    this.renderer = renderer;
    renderer.layers = this.layers;
    renderer.onChange = () => this.invalidate();
    renderer.frontToBack = previous.frontToBack;
    renderer.gaussiansFrontToBack = previous.gaussiansFrontToBack;
    renderer.slimVaryings = previous.slimVaryings;
    renderer.textureDerivatives = previous.textureDerivatives;
    renderer.jitterByColour = previous.jitterByColour;
    renderer.countStrokes = previous.countStrokes;
    renderer.timer.enabled = previous.timer.enabled;
    renderer.sortLayered = !!this.sortLayers;
    renderer.setGradeLUT(isIdentity(this.effects) ? null : bakeEffectsLUT(this.effects));
    if (this.skyImage) renderer.setSky(this.skyImage);
    this.contextLost = false;
    const d = this.drawn;
    if (d) {
      renderer.setSplats(packSplats(d), d.count, this.sortLayers?.back, d.positions);
      renderer.setDetailSplats(this.detail?.splat ?? null);
      this.updateDetail(this.viewMatrix(), true);
    }
    this.lastSortView = null;
    this.lastTick = performance.now();
    this.contextRestored();
    this.invalidate();
  }

  /** Recreate subclass-owned GPU resources from CPU state. */
  protected contextRestored() {}

  dispose() {
    this.disposed = true;
    this.sceneAbort?.abort();
    this.skyAbort?.abort();
    this.processing.abort();
    this.canvas.removeEventListener('webglcontextlost', this.loseContext);
    this.canvas.removeEventListener('webglcontextrestored', this.restoreContext);
    this.skyImage?.image?.close();
    this.skyImage = null;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.sorter.dispose();
    for (const l of this.layers.splice(0)) l.dispose?.();
    this.renderer.dispose();
    if (this.ownsCanvas) this.canvas.remove();
  }
}

/** The splats before the environment (views onto the same arrays, no copy). */
function withoutEnvironment(d: SplatData): SplatData {
  const n = d.count - (d.environment ?? 0);
  return {
    count: n,
    positions: d.positions.subarray(0, n * 3),
    scales: d.scales.subarray(0, n * 3),
    rotations: d.rotations.subarray(0, n * 4),
    colors: d.colors.subarray(0, n * 4),
    elongationRank: d.elongationRank?.subarray(0, n),
  };
}

function parseColor(css: string): [number, number, number] {
  const c = document.createElement('canvas').getContext('2d')!;
  c.fillStyle = css;
  const hex = c.fillStyle as string; // normalised to #rrggbb or rgba()
  if (hex.startsWith('#')) {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const m = hex.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  return [m[0] / 255, m[1] / 255, m[2] / 255];
}
