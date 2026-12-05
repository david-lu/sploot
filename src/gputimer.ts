/**
 * GPU time per render pass, from EXT_disjoint_timer_query_webgl2 (where the
 * browser has it; Safari and Firefox don't). Off by default (see `enabled`).
 *
 * A TIME_ELAPSED query is only right when the GPU has nothing queued as it
 * starts. Chrome on a Mac (ANGLE on Metal) starts it where the GPU's current
 * batch of work began, so back-to-back passes each count everything before
 * them: four identical paper passes read 0.7, 1.4, 2.0 and 2.7 ms. So a
 * timed pass first has the GPU finish everything before it (a one-pixel
 * clear and read back), which holds up the frame until it has.
 *
 * To hold frames up as little as possible, a sampled frame times only one
 * pass, the passes taking turns (one wait, rather than one per pass): a
 * frame every SAMPLE_MS, so each pass is measured every second or so. A
 * pass that doesn't come up in the frame its turn falls on (the sort, which
 * runs only now and then) keeps its turn for up to TURN_FRAMES frames. The
 * results come back a few frames later, read without waiting.
 */

interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

export interface GpuTimes {
  /** Each pass's GPU time, ms in a frame it runs in (its samples over the last WINDOW_MS, averaged), in draw order. */
  passes: { pass: string; ms: number }[];
  /** All the passes, ms (the sum of their averages: as if a frame ran them all). */
  total: number;
  /** The sum of each pass's slowest sample in that time: a frame with all of them at their worst. */
  worst: number;
  /** How many samples the averages are over, all passes together. */
  frames: number;
}

/** Time a pass in a frame this often, ms. */
const SAMPLE_MS = 100;
/** Average each pass over its samples in this long, ms. */
const WINDOW_MS = 3000;
/** How many frames a pass keeps its turn when it doesn't come up. */
const TURN_FRAMES = 10;

export class GpuTimer {
  private gl: WebGL2RenderingContext;
  private ext: TimerExt | null;
  /** Time the passes (default false). */
  enabled = false;
  private free: WebGLQuery[] = [];
  /** The query open now, if any. */
  private active: { pass: string; q: WebGLQuery } | null = null;
  /** The passes seen so far, in the order they first came (they take turns in it). */
  private seen: string[] = [];
  /** Whose turn it is (an index into `seen`), and for how many timed frames it hasn't come up. */
  private turn = 0;
  private missed = 0;
  /** Whether this frame times a pass: decided at its first `begin`; null between frames. */
  private timing: boolean | null = null;
  private lastSample = -Infinity;
  /** This frame's queries (a pass can come up more than once a frame: they add up). */
  private frame: { pass: string; q: WebGLQuery }[] = [];
  /** Frames waiting on their results, oldest first. */
  private pending: { at: number; pass: string; qs: WebGLQuery[] }[] = [];
  /** Finished samples, by pass. */
  private samples = new Map<string, { at: number; ms: number }[]>();
  /** A 1×1 target to clear and read back, which makes the GPU finish what's queued. */
  private drainTarget: { fbo: WebGLFramebuffer; tex: WebGLTexture } | null = null;
  private pixel = new Uint8Array(4);
  /**
   * Whether the last frame was timed: it waited on the GPU before a pass, so
   * it took longer than it would have.
   */
  lastFrameTimed = false;
  /** The latest averages (see GpuTimes); null until a pass is measured. */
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

  /** `pass` starts here (and the one before, if timed, ends). */
  begin(pass: string) {
    if (!this.enabled || !this.ext) return;
    if (this.timing === null) {
      const now = performance.now();
      this.timing = now - this.lastSample >= SAMPLE_MS;
      if (this.timing) this.lastSample = now;
    }
    this.end();
    if (!this.seen.includes(pass)) this.seen.push(pass);
    if (!this.timing || pass !== this.seen[this.turn % this.seen.length]) return;
    const q = this.free.pop() ?? this.gl.createQuery();
    if (!q) return;
    this.drain();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.active = { pass, q };
  }

  /** The pass being drawn ends (if it's being timed). */
  end() {
    if (!this.active || !this.ext) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.frame.push(this.active);
    this.active = null;
  }

  /** The frame's passes are all in: wait for its result, and pass the turn on. */
  endFrame(now = performance.now()) {
    this.end();
    const timed = this.timing === true;
    this.timing = null;
    this.lastFrameTimed = this.frame.length > 0;
    if (this.frame.length) {
      this.pending.push({ at: now, pass: this.frame[0].pass, qs: this.frame.map((p) => p.q) });
      this.frame = [];
      this.turn++;
      this.missed = 0;
    } else if (timed && ++this.missed >= TURN_FRAMES) {
      this.turn++;
      this.missed = 0;
    }
    // Results that never come (a lost context, a stalled GPU) don't pile up.
    while (this.pending.length > 16) this.free.push(...this.pending.shift()!.qs);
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
      if (!disjoint && !gl.getQueryParameter(f.qs[f.qs.length - 1], gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      if (!disjoint) {
        let ms = 0;
        for (const q of f.qs) ms += (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6;
        let list = this.samples.get(f.pass);
        if (!list) this.samples.set(f.pass, (list = []));
        list.push({ at: f.at, ms });
        added = true;
      }
      this.free.push(...f.qs);
    }
    if (!added) return;
    // Each pass's samples lately: within WINDOW_MS of the newest of all (so
    // they hold still once drawing stops), and always its own latest.
    let newest = -Infinity;
    for (const list of this.samples.values()) newest = Math.max(newest, list[list.length - 1].at);
    const passes: { pass: string; ms: number }[] = [];
    let worst = 0, count = 0;
    for (const [pass, list] of this.samples) {
      while (list.length > 1 && list[0].at < newest - WINDOW_MS) list.shift();
      passes.push({ pass, ms: list.reduce((a, s) => a + s.ms, 0) / list.length });
      worst += Math.max(...list.map((s) => s.ms));
      count += list.length;
    }
    // By name, ignoring what follows it ("gaps (mask)"); those keep the order first seen.
    const rank = (p: string) => { const i = this.order.indexOf(p.replace(/ \(.*\)$/, '')); return i < 0 ? this.order.length : i; };
    passes.sort((a, b) => rank(a.pass) - rank(b.pass) || this.seen.indexOf(a.pass) - this.seen.indexOf(b.pass));
    this.times = { passes, total: passes.reduce((a, p) => a + p.ms, 0), worst, frames: count };
  }

  /** Drop every result, finished or not (when turned off). */
  reset() {
    if (this.active && this.ext) this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    if (this.active) this.free.push(this.active.q);
    this.active = null;
    for (const f of this.pending) this.free.push(...f.qs);
    this.free.push(...this.frame.map((p) => p.q));
    this.pending = [];
    this.frame = [];
    this.samples.clear();
    this.seen = [];
    this.turn = 0;
    this.missed = 0;
    this.times = null;
    this.timing = null;
    this.lastSample = -Infinity;
    this.lastFrameTimed = false;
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
