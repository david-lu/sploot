import { OrbitControls } from './controls';
import { loadSplatUrl, parseSplatFile } from './loaders';
import type { Vec3 } from './math';
import { packSplats } from './pack';
import { StrokeRenderer } from './renderer';
import { DepthSorter } from './sorter';
import { brushPresets, defaultBrush, type BrushSettings, type SplatData } from './types';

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
  /** Radians per second of idle auto-rotation. */
  autoRotate?: number;
  /** Render resolution multiplier (default: devicePixelRatio, max 2). */
  pixelRatio?: number;
}

export interface LoadOptions {
  /** Frame the camera on the scene after loading (default true). */
  fit?: boolean;
  up?: Vec3;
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
  background: [number, number, number];
  grain: number;

  private renderer: StrokeRenderer;
  private sorter: DepthSorter;
  private data: SplatData | null = null;
  private ownsCanvas: boolean;
  private resizeObserver: ResizeObserver;
  private raf = 0;
  private dirty = true;
  private lastTime = 0;
  private lastSortView: Float32Array | null = null;
  private pixelRatio: number | undefined;
  private disposed = false;

  constructor(opts: ViewerOptions = {}) {
    this.ownsCanvas = !opts.canvas;
    this.canvas = opts.canvas ?? document.createElement('canvas');
    if (this.ownsCanvas) {
      Object.assign(this.canvas.style, { width: '100%', height: '100%', display: 'block' });
      (opts.container ?? document.body).appendChild(this.canvas);
    }
    this.pixelRatio = opts.pixelRatio;
    this.brush = { ...defaultBrush };
    if (opts.brush) this.setBrush(opts.brush);
    this.background = parseColor(opts.background ?? '#f3ede2');
    this.grain = opts.grain ?? 0.6;

    this.renderer = new StrokeRenderer(this.canvas);
    this.sorter = new DepthSorter();
    this.sorter.onSorted = (indices) => {
      if (this.disposed) return;
      this.renderer.setOrder(indices);
      this.dirty = true;
    };

    this.controls = new OrbitControls(this.canvas);
    if (opts.fov) this.controls.fov = (opts.fov * Math.PI) / 180;
    if (opts.up) this.controls.up = opts.up;
    this.controls.autoRotate = opts.autoRotate ?? 0;
    this.controls.onChange = () => (this.dirty = true);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.resize();
    this.raf = requestAnimationFrame(this.frame);
  }

  get splatCount() {
    return this.data?.count ?? 0;
  }

  /** Load a `.ply` or `.splat` from a URL, File/Blob or ArrayBuffer. */
  async load(src: string | Blob | ArrayBuffer, opts: LoadOptions = {}): Promise<SplatData> {
    let data: SplatData;
    if (typeof src === 'string') data = await loadSplatUrl(src, opts.onProgress, opts.signal);
    else if (src instanceof ArrayBuffer) data = parseSplatFile(src);
    else data = parseSplatFile(await src.arrayBuffer(), (src as File).name ?? '');
    this.setSplats(data, opts);
    return data;
  }

  /** Display splats you built or parsed yourself. */
  setSplats(data: SplatData, opts: Pick<LoadOptions, 'fit' | 'up'> = {}) {
    this.data = data;
    if (opts.up) this.controls.up = opts.up;
    this.renderer.setSplats(packSplats(data), data.count);
    this.sorter.setPositions(data.positions, data.count);
    this.lastSortView = null;
    if (opts.fit !== false) this.fit();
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

  private frame = (t: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = this.lastTime ? Math.min((t - this.lastTime) / 1000, 0.1) : 0;
    this.lastTime = t;
    if (this.controls.update(dt)) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;

    const { width, height } = this.canvas;
    const view = this.controls.view();
    if (this.data && this.needsSort(view)) {
      this.lastSortView = view;
      this.sorter.sort(view);
    }
    this.renderer.render({
      view,
      proj: this.controls.projection(width / height),
      width,
      height,
      brush: this.brush,
      pxScale: width / Math.max(this.canvas.clientWidth, 1),
      background: this.background,
      grain: this.grain,
    });
  };

  /**
   * Splats are ordered by planar view depth, which only depends on the view
   * direction, so panning and zooming never need a re-sort.
   */
  private needsSort(v: Float32Array) {
    const l = this.lastSortView;
    if (!l) return true;
    return v[2] * l[2] + v[6] * l[6] + v[10] * l[10] < 0.9995;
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
