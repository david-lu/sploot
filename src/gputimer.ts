/**
 * GPU time per render pass, from EXT_disjoint_timer_query_webgl2 (where the
 * browser has it; Safari and Firefox don't). Each pass is wrapped in a
 * TIME_ELAPSED query; the results come back a few frames later and are
 * read without waiting on the GPU. Off by default (see `enabled`).
 */

interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

export interface GpuTimes {
  /** Each pass's GPU time, ms per frame averaged over the last second of frames drawn, in draw order. */
  passes: { pass: string; ms: number }[];
  /** All the passes, ms per frame on average. */
  total: number;
  /** The slowest frame's total, ms. */
  worst: number;
  /** How many frames the averages are over. */
  frames: number;
}

type Timed = { pass: string; q: WebGLQuery };

export class GpuTimer {
  private gl: WebGL2RenderingContext;
  private ext: TimerExt | null;
  /** Time the passes (default false). */
  enabled = false;
  private free: WebGLQuery[] = [];
  private active = false;
  /** This frame's queries so far. */
  private frame: Timed[] = [];
  /** Frames waiting on their results, oldest first. */
  private pending: { at: number; passes: Timed[] }[] = [];
  /** Finished frames: each pass's ms. */
  private done: { at: number; ms: Map<string, number> }[] = [];
  /** The latest averages (see GpuTimes); null until a frame is measured. */
  times: GpuTimes | null = null;

  /** The passes' draw order, for listing them (others go last). */
  private order: string[];

  constructor(gl: WebGL2RenderingContext, order: string[] = []) {
    this.gl = gl;
    this.order = order;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
  }

  /** Whether the browser can time GPU passes. */
  get supported() {
    return !!this.ext;
  }

  /** Start timing `pass` (ending the one before, if still open). */
  begin(pass: string) {
    if (!this.enabled || !this.ext) return;
    this.end();
    const q = this.free.pop() ?? this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.frame.push({ pass, q });
    this.active = true;
  }

  end() {
    if (!this.active || !this.ext) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.active = false;
  }

  /** The frame's passes are all in: wait for their results. */
  endFrame(now = performance.now()) {
    this.end();
    if (!this.frame.length) return;
    this.pending.push({ at: now, passes: this.frame });
    this.frame = [];
    // Results that never come (a lost context, a stalled GPU) don't pile up.
    while (this.pending.length > 16) this.free.push(...this.pending.shift()!.passes.map((p) => p.q));
  }

  /** Pick up finished frames' results; call once an animation frame. */
  poll() {
    const gl = this.gl, ext = this.ext;
    if (!ext || !this.pending.length) return;
    // Something (a power state change, another app) upset the GPU's clock:
    // every result in flight is meaningless.
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    let added = false;
    while (this.pending.length) {
      const f = this.pending[0];
      if (!disjoint && !gl.getQueryParameter(f.passes[f.passes.length - 1].q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      if (!disjoint) {
        const ms = new Map<string, number>();
        for (const p of f.passes) ms.set(p.pass, (ms.get(p.pass) ?? 0) + (gl.getQueryParameter(p.q, gl.QUERY_RESULT) as number) / 1e6);
        this.done.push({ at: f.at, ms });
        added = true;
      }
      for (const p of f.passes) this.free.push(p.q);
    }
    if (!added) return;
    // The last second of frames drawn (so it holds still once drawing stops).
    const newest = this.done[this.done.length - 1].at;
    while (this.done[0].at < newest - 1000) this.done.shift();
    const sums = new Map<string, number>();
    let worst = 0;
    for (const d of this.done) {
      let t = 0;
      for (const [pass, ms] of d.ms) {
        sums.set(pass, (sums.get(pass) ?? 0) + ms);
        t += ms;
      }
      worst = Math.max(worst, t);
    }
    const n = this.done.length;
    const rank = (p: string) => { const i = this.order.indexOf(p); return i < 0 ? this.order.length : i; };
    const passes = [...sums].map(([pass, ms]) => ({ pass, ms: ms / n })).sort((a, b) => rank(a.pass) - rank(b.pass));
    this.times = { passes, total: passes.reduce((a, p) => a + p.ms, 0), worst, frames: n };
  }

  /** Drop every result, finished or not (when turned off). */
  reset() {
    this.end();
    for (const f of this.pending) this.free.push(...f.passes.map((p) => p.q));
    this.free.push(...this.frame.map((p) => p.q));
    this.pending = [];
    this.frame = [];
    this.done = [];
    this.times = null;
  }

  dispose() {
    this.reset();
    for (const q of this.free) this.gl.deleteQuery(q);
    this.free = [];
  }
}
