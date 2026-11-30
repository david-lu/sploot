import { cleanupSplats, type CleanupOptions, type CleanupStats } from './cleanup';
import { bakeGradeLUT, defaultGrade, gradePresets, isIdentityGrade, mergeGrade, type ColorGrade, type ColorGradePatch } from './grade';
import { OrbitControls } from './controls';
import { simplifySplats, type SimplifyOptions, type SimplifyStats } from './simplify';
import { loadSplatUrl, parseSplatFile } from './loaders';
import type { Vec3 } from './math';
import { packSplats } from './pack';
import { MAX_RULES, ruleShares } from './rules';
import { StrokeRenderer } from './renderer';
import { DepthSorter } from './sorter';
import { brushPresets, defaultBrush, type BrushSettings, type SplatData } from './types';

const SPLAT_BRUSH: Partial<BrushSettings> = { shape: 'splat', rules: [], opacity: 1, opacityGamma: 1, brightness: 1 };

export interface ViewerOptions {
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
  /** Vertical field of view, degrees. */
  fov?: number;
  /** World up axis. Scenes from the reference 3DGS trainer are usually [0, -1, 0]. */
  up?: Vec3;
  /** Render resolution multiplier (default: devicePixelRatio, max 2). */
  pixelRatio?: number;
  /** 'sploot' paints brush strokes (default); 'splat' shows the plain Gaussians. */
  mode?: RenderMode;
  /** Colour grade for the finished picture, or a name from `gradePresets`. */
  grade?: ColorGradePatch | string;
  /**
   * Resolution multiplier while the camera moves, e.g. 1: on high-DPI
   * screens the moving picture renders at this many pixels per CSS pixel,
   * then sharpens once the camera stops. Large scenes are limited by how many
   * pixels the strokes cover, so this keeps them interactive.
   * `null` (default) keeps full resolution while moving too.
   */
  motionPixelRatio?: number | null;
}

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
  lod?: number;
  maxSplats?: number;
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
  /** See `setGrade`. Treat as read-only. */
  grade: ColorGrade = defaultGrade();
  background: [number, number, number];
  grain: number;

  private renderer: StrokeRenderer;
  private sorter: DepthSorter;
  private data: SplatData | null = null;
  private raw: SplatData | null = null;
  private layered = false;
  private setId = 0;
  private stats: CleanupStats | null = null;
  private simplifyStatsValue: SimplifyStats | null = null;
  private cleanupOpt: Partial<CleanupOptions> | boolean = false;
  private simplifyOpt: Partial<SimplifyOptions> | number = 0;
  private cleaned: { data: SplatData; back: Uint8Array | null } | null = null;
  private ownsCanvas: boolean;
  private resizeObserver: ResizeObserver;
  private raf = 0;
  private dirty = true;
  private lastSortView: Float32Array | null = null;
  private pixelRatio: number | undefined;
  /** See `ViewerOptions.motionPixelRatio`; can be changed at any time. */
  motionPixelRatio: number | null;
  private lastMove = -Infinity;
  /** Keep drawing until then, so the strokes' smoothed visibility settles. */
  private settleUntil = -Infinity;
  private lowRes = false;
  /** Cross-fading into a changed picture (new draw order, sharpening) until this time. */
  private fadeUntil = 0;
  private fading = false;
  private lastFrame = 0;
  private disposed = false;
  /** A sort was requested and hasn't come back yet. */
  private sorting = false;

  constructor(opts: ViewerOptions = {}) {
    this.ownsCanvas = !opts.canvas;
    this.canvas = opts.canvas ?? document.createElement('canvas');
    if (this.ownsCanvas) {
      Object.assign(this.canvas.style, { width: '100%', height: '100%', display: 'block' });
      (opts.container ?? document.body).appendChild(this.canvas);
    }
    this.pixelRatio = opts.pixelRatio;
    this.motionPixelRatio = opts.motionPixelRatio ?? null;
    this.brush = { ...defaultBrush };
    if (opts.brush) this.setBrush(opts.brush);
    this.mode = opts.mode ?? 'sploot';
    this.background = parseColor(opts.background ?? '#f3ede2');
    this.grain = opts.grain ?? 0.6;

    this.renderer = new StrokeRenderer(this.canvas);
    this.renderer.onChange = () => this.invalidate();
    if (opts.grade) this.setGrade(opts.grade);
    this.sorter = new DepthSorter();
    this.sorter.onSorted = (indices) => {
      if (this.disposed) return;
      this.sorting = false;
      this.renderer.setOrder(indices);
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

  /** Result of the last cleanup, or null if it was off. */
  get cleanupStats(): CleanupStats | null {
    return this.stats;
  }

  /** Result of the last simplify pass, or null if it was off. */
  get simplifyStats(): SimplifyStats | null {
    return this.simplifyStatsValue;
  }

  /** Load a `.ply`, `.splat` or SOG (`meta.json` / `lod-meta.json` URL) from a URL, File/Blob or ArrayBuffer. */
  async load(src: string | Blob | ArrayBuffer, opts: LoadOptions = {}): Promise<SplatData> {
    let data: SplatData;
    if (typeof src === 'string') data = await loadSplatUrl(src, opts.onProgress, opts.signal, opts);
    else if (src instanceof ArrayBuffer) data = parseSplatFile(src);
    else data = parseSplatFile(await src.arrayBuffer(), (src as File).name ?? '');
    await this.setSplats(data, { ...opts, cleanup: opts.cleanup ?? true });
    return data;
  }

  /** Display splats you built or parsed yourself. Resolves once they are on screen. */
  async setSplats(data: SplatData, opts: Pick<LoadOptions, 'fit' | 'up' | 'cleanup' | 'simplify'> = {}) {
    const id = ++this.setId;
    this.raw = data;
    this.cleaned = null;
    this.cleanupOpt = opts.cleanup ?? false;
    this.simplifyOpt = opts.simplify ?? 0;
    if (opts.up) this.controls.up = opts.up;
    await this.rebuild(id);
    if (id !== this.setId) return;
    if (opts.fit !== false) this.fit();
  }

  /**
   * The share of the shown splats each brush rule paints (earlier rules take
   * theirs first), then the share left for the default brush; null before a
   * scene is loaded.
   */
  ruleShares(): number[] | null {
    return this.data ? ruleShares(this.data, this.brush.rules.slice(0, MAX_RULES)) : null;
  }

  /** Re-run cleanup on the current scene with new options (or `false` to show it raw). */
  async setCleanup(cleanup: Partial<CleanupOptions> | boolean) {
    this.cleanupOpt = cleanup;
    this.cleaned = null;
    await this.rebuild(++this.setId);
  }

  /** Re-run the merge pass with a new amount or options (0 = off). */
  async setSimplify(simplify: Partial<SimplifyOptions> | number) {
    this.simplifyOpt = simplify;
    await this.rebuild(++this.setId);
  }

  /** raw → cleanup (cached) → simplify → GPU. Stale results (an older id) are dropped. */
  private async rebuild(id: number) {
    const raw = this.raw;
    if (!raw) return;
    if (!this.cleaned) {
      const c = this.cleanupOpt;
      if (c === false) {
        this.stats = null;
        this.cleaned = { data: raw, back: null };
      } else {
        const res = await cleanupSplats(raw, c === true ? {} : c);
        if (id !== this.setId || this.disposed) return;
        this.stats = res.stats;
        this.cleaned = { data: res.data, back: res.backLayer.some((b) => b === 1) ? res.backLayer : null };
      }
    }
    let { data, back } = this.cleaned;
    const so = typeof this.simplifyOpt === 'number' ? { amount: this.simplifyOpt } : this.simplifyOpt;
    if ((so.amount ?? 0) > 0) {
      const res = await simplifySplats(data, back, so);
      if (id !== this.setId || this.disposed) return;
      this.simplifyStatsValue = res.stats;
      data = res.data;
      back = res.backLayer;
    } else {
      this.simplifyStatsValue = null;
    }
    this.show(data, back);
  }

  private show(data: SplatData, back: Uint8Array | null) {
    this.data = data;
    this.layered = !!back;
    this.renderer.setSplats(packSplats(data), data.count, back);
    const s = this.stats;
    this.sorter.setPositions(data.positions, data.count,
      back && s ? { back, center: s.center, coreRadius: s.coreRadius } : undefined);
    this.lastSortView = null;
    this.dirty = true;
  }

  /** Change brush settings, or switch to a preset by name. Unset keys keep their value. */
  setBrush(b: Partial<BrushSettings> | string) {
    if (typeof b === 'string') {
      const preset = brushPresets[b];
      if (!preset) throw new Error(`sploot: unknown brush preset "${b}"`);
      this.brush = { ...defaultBrush, ...preset };
    } else {
      this.brush = { ...this.brush, ...b };
    }
    this.dirty = true;
  }

  /**
   * Switch between brush strokes ('sploot') and the plain Gaussian splats
   * ('splat'). The brush settings are kept for when you switch back.
   */
  setMode(mode: RenderMode) {
    this.mode = mode;
    this.dirty = true;
  }

  /**
   * Colour-grade the finished picture like a photo editor: exposure,
   * contrast, temperature, tint, vibrance, levels, curves, colour balance and
   * hue/saturation per colour range (see `ColorGrade`). A patch merges over
   * the current grade; a string is a preset from `gradePresets`; null resets.
   */
  setGrade(g: ColorGradePatch | string | null) {
    if (g === null) this.grade = defaultGrade();
    else if (typeof g === 'string') {
      const preset = gradePresets[g];
      if (!preset) throw new Error(`sploot: unknown grade preset "${g}"`);
      this.grade = mergeGrade(defaultGrade(), preset);
    } else this.grade = mergeGrade(this.grade, g);
    this.renderer.setGradeLUT(isIdentityGrade(this.grade) ? null : bakeGradeLUT(this.grade));
    this.dirty = true;
  }

  setBackground(color: string, grain = this.grain) {
    this.background = parseColor(color);
    this.grain = grain;
    this.dirty = true;
  }

  /** Point the camera at the bulk of the scene, ignoring far-flung outliers. */
  fit() {
    const d = this.data;
    if (!d || !d.count) return;
    const step = Math.max(1, Math.floor(d.count / 20000));
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    for (let i = 0; i < d.count; i += step) {
      xs.push(d.positions[i * 3]);
      ys.push(d.positions[i * 3 + 1]);
      zs.push(d.positions[i * 3 + 2]);
    }
    const median = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1];
    const c: Vec3 = [median(xs), median(ys), median(zs)];
    const dist = xs.map((x, i) => Math.hypot(x - c[0], ys[i] - c[1], zs[i] - c[2])).sort((p, q) => p - q);
    // Captures have far-flung background splats, so frame the median
    // splat distance rather than the full extent.
    const r = dist[Math.floor(dist.length * 0.5)] || 1;
    this.controls.set({ target: c, distance: r / Math.sin(this.controls.fov / 2) });
  }

  /** Force a redraw on the next frame. */
  invalidate() {
    this.dirty = true;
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
   * Render the current view at full resolution and return it as an image
   * data URL (`type` as for `canvas.toDataURL`), once the splats are sorted
   * and the brush scans have loaded.
   */
  async snapshot(type = 'image/png'): Promise<string> {
    await this.renderer.brushesReady;
    for (let n = 0; n < 300 && (this.sorting || (this.data && !this.lastSortView)); n++) {
      await new Promise((r) => requestAnimationFrame(r));
    }
    this.fading = false;
    this.dirty = true;
    this.draw(performance.now(), true);
    return this.canvas.toDataURL(type);
  }

  private frame = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    this.draw(performance.now(), false);
  };

  private draw(now: number, still: boolean) {
    // Moving: render at the reduced resolution; sharpen 150 ms after it stops.
    const moving = !still && now - this.lastMove < 150;
    if (this.lowRes && !moving) {
      this.dirty = true;
      this.startFade();
    }
    // While settling, keep rendering with a decaying cross-fade from the last
    // frame (time-based, so it lasts the same at any frame rate), then one
    // last crisp frame.
    let fade = 0;
    if (this.fading) {
      this.dirty = true;
      if (now >= this.fadeUntil) this.fading = false;
      // (The gap is capped: with a still camera the last frame may be long ago.)
      else if (this.cameraStill()) fade = Math.exp(-Math.min(now - this.lastFrame, 33) / 70);
    }
    const changed = this.dirty;
    if (!still && now < this.settleUntil) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    // Strokes' visibility is smoothed over ~90 ms (see FrameParams.settle);
    // a still render (snapshot) takes it as is.
    const settle = still ? 1 : 1 - Math.exp(-Math.min(now - this.lastFrame, 100) / 90);
    if (changed && !still) this.settleUntil = now + 500;
    this.lastFrame = now;

    const { width, height } = this.canvas;
    const cssPx = width / Math.max(this.canvas.clientWidth, 1);
    const resolution = moving && this.motionPixelRatio ? Math.min(1, this.motionPixelRatio / cssPx) : 1;
    this.lowRes = resolution < 1;
    const view = this.controls.view();
    if (this.data && this.needsSort(view)) {
      this.lastSortView = view;
      this.sorting = true;
      this.sorter.sort(view);
    }
    this.renderer.render({
      view,
      proj: this.controls.projection(width / height),
      width,
      height,
      brush: this.mode === 'splat' ? { ...this.brush, ...SPLAT_BRUSH } : this.brush,
      pxScale: cssPx,
      background: this.background,
      grain: this.grain,
      resolution,
      fade,
      settle,
    });
  }

  private cameraStill() {
    return performance.now() - this.lastMove > 40;
  }

  private startFade() {
    this.fading = true;
    this.fadeUntil = performance.now() + 300;
  }

  /**
   * Splats are ordered by planar view depth, which only depends on the view
   * direction, so panning and zooming never need a re-sort. With a back
   * layer, which splats go in it also depends on where the camera is.
   */
  private needsSort(v: Float32Array) {
    const l = this.lastSortView;
    if (!l) return true;
    // Re-sort after ~0.5° of turning. The sort runs in a worker and only the
    // latest request is queued, so while the camera moves it just keeps
    // sorting back to back; small, frequent reorders flicker far less than
    // occasional big ones.
    if (v[2] * l[2] + v[6] * l[6] + v[10] * l[10] < 0.99996) return true;
    return this.layered && Math.abs(v[14] - l[14]) > this.controls.distance * 0.005;
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.sorter.dispose();
    this.renderer.dispose();
    if (this.ownsCanvas) this.canvas.remove();
  }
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
