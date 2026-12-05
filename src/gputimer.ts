/**
 * GPU time per render pass, from EXT_disjoint_timer_query_webgl2 (where the
 * browser has it; Safari and Firefox don't). Off by default (see `enabled`).
 *
 * A TIME_ELAPSED query is only right when the GPU has nothing queued as it
 * starts. Chrome on a Mac (ANGLE on Metal) starts it where the GPU's current
 * batch of work began, so back-to-back passes each count everything before
 * them: four identical paper passes read 0.7, 1.4, 2.0 and 2.7 ms. So each
 * timed pass first has the GPU finish everything before it (a one-pixel
 * clear and read back), which holds up the frame. Only one frame every
 * SAMPLE_MS is timed, and the results come back a few frames later, read
 * without waiting.
 */

interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

export interface GpuTimes {
  /** Each pass's GPU time, ms per frame averaged over the frames timed in the last WINDOW_MS, in draw order. */
  passes: { pass: string; ms: number }[];
  /** All the passes, ms per frame on average. */
  total: number;
  /** The slowest timed frame's total, ms. */
  worst: number;
  /** How many frames the averages are over. */
  frames: number;
}

type Timed = { pass: string; q: WebGLQuery };

/** Time one frame this often, ms (each timed frame waits on the GPU before every pass). */
const SAMPLE_MS = 500;
/** Average over the frames timed in this long, ms. */
const WINDOW_MS = 2000;

export class GpuTimer {
  private gl: WebGL2RenderingContext;
  private ext: TimerExt | null;
  /** Time the passes (default false). */
  enabled = false;
  private free: WebGLQuery[] = [];
  private active = false;
  /** Inside a frame (since its first `begin`): whether it's timed. Null between frames. */
  private timing: boolean | null = null;
  private lastSample = -Infinity;
  /** This frame's queries so far. */
  private frame: Timed[] = [];
  /** Frames waiting on their results, oldest first. */
  private pending: { at: number; passes: Timed[] }[] = [];
  /** Finished frames: each pass's ms. */
  private done: { at: number; ms: Map<string, number> }[] = [];
  /** A 1×1 target to clear and read back, which makes the GPU finish what's queued. */
  private drainTarget: { fbo: WebGLFramebuffer; tex: WebGLTexture } | null = null;
  private pixel = new Uint8Array(4);
  /**
   * Whether the last frame was timed: it waited on the GPU before each pass,
   * so it took longer than it would have (tens of ms on a big scene).
   */
  lastFrameTimed = false;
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
    if (this.timing === null) {
      const now = performance.now();
      this.timing = now - this.lastSample >= SAMPLE_MS;
      if (this.timing) this.lastSample = now;
    }
    if (!this.timing) return;
    this.end();
    const q = this.free.pop() ?? this.gl.createQuery();
    if (!q) return;
    this.drain();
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
    this.timing = null;
    this.lastFrameTimed = this.frame.length > 0;
    if (!this.frame.length) return;
    this.pending.push({ at: now, passes: this.frame });
    this.frame = [];
    // Results that never come (a lost context, a stalled GPU) don't pile up.
    while (this.pending.length > 16) this.free.push(...this.pending.shift()!.passes.map((p) => p.q));
  }

  /**
   * Has the GPU finish everything queued: clears a pixel of its own and
   * reads it back, which can't return before the work ahead of it is done.
   * (A flush or a fence doesn't do it in Chrome; nor does reading back a
   * pixel nothing has drawn to.) Leaves the framebuffer bindings, scissor
   * and colour mask as they were.
   */
  private drain() {
    const gl = this.gl;
    let t = this.drainTarget;
    if (!t) {
      const bound = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
      gl.bindTexture(gl.TEXTURE_2D, bound);
      const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
      t = this.drainTarget = { fbo, tex };
    }
    const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    const mask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
    gl.colorMask(mask[0], mask[1], mask[2], mask[3]);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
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
    // The frames timed lately (so it holds still once drawing stops).
    const newest = this.done[this.done.length - 1].at;
    while (this.done[0].at < newest - WINDOW_MS) this.done.shift();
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
    // By name, ignoring what follows it ("strokes 3/8", "gaps (mask)"); those keep the order drawn.
    const rank = (p: string) => { const i = this.order.indexOf(p.replace(/ (\(.*\)|\d+\/\d+)$/, '')); return i < 0 ? this.order.length : i; };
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
    this.timing = null;
    this.lastSample = -Infinity;
  }

  dispose() {
    this.reset();
    for (const q of this.free) this.gl.deleteQuery(q);
    this.free = [];
    if (this.drainTarget) {
      this.gl.deleteFramebuffer(this.drainTarget.fbo);
      this.gl.deleteTexture(this.drainTarget.tex);
      this.drainTarget = null;
    }
  }
}
