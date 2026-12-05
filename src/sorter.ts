/**
 * Back-to-front depth sorting in a Web Worker. The worker is built from a
 * stringified function so the library works with any bundler (or none).
 */

function workerMain() {
  let positions: Float32Array = new Float32Array(0);
  let count = 0;
  let back: Uint8Array | null = null;
  let center = [0, 0, 0];
  let coreRadius = 0;
  // Exact back-to-front order: 32-bit keys (band bit + 31 bits of depth),
  // sorted with two 16-bit counting passes (LSD radix). Coarser keys leave
  // nearby splats in arbitrary order, and that order reshuffles as the view
  // turns, which shows as strokes flickering over each other.
  let keys = new Uint32Array(0), keys2 = new Uint32Array(0);
  let idx = new Uint32Array(0), idx2 = new Uint32Array(0);
  let depth = new Float32Array(0);
  const lo = new Uint32Array(65536);
  const hi = new Uint32Array(65536);

  const ctx = self as unknown as {
    onmessage: (e: MessageEvent) => void;
    postMessage: (msg: unknown, transfer: Transferable[]) => void;
  };

  ctx.onmessage = (e: MessageEvent) => {
    const msg = e.data;
    if (msg.type === 'init') {
      positions = msg.positions;
      count = msg.count;
      back = msg.back ?? null;
      center = msg.center ?? [0, 0, 0];
      coreRadius = msg.coreRadius ?? 0;
      keys = new Uint32Array(count); keys2 = new Uint32Array(count);
      idx = new Uint32Array(count); idx2 = new Uint32Array(count);
      depth = new Float32Array(count);
      return;
    }
    if (msg.type !== 'sort') return;
    const t0 = performance.now();
    const v: Float32Array = msg.view;
    // View-space -z (distance in front of the camera).
    const ax = -v[2], ay = -v[6], az = -v[10], aw = -v[14];
    // When the camera is outside the scene's core, back-layer splats between
    // it and the core (the near side of a sky dome) are cut away, like the
    // open front of a dollhouse.
    const coreNear = back ? ax * center[0] + ay * center[1] + az * center[2] + aw - coreRadius : -Infinity;
    // Splats behind the camera stay in the list (the shader culls them for
    // free), so turning quickly never waits on a sort for them to appear.
    let n = 0, min = Infinity, max = -Infinity, behind = 0;
    for (let i = 0; i < count; i++) {
      const d = ax * positions[i * 3] + ay * positions[i * 3 + 1] + az * positions[i * 3 + 2] + aw;
      if (back && back[i] && d < coreNear) continue;
      if (d <= 0) behind++;
      // The range is taken from the stored (float32) depths: from the
      // unrounded ones, the farthest splat could round past the max, its key
      // wrap around, and it would be drawn last, on top of everything.
      depth[n] = d;
      const f = depth[n];
      idx[n++] = i;
      if (f < min) min = f;
      if (f > max) max = f;
    }
    // Key: back layer first (top bit clear), then far to near.
    const scale = 0x7fffffff / (max - min || 1);
    lo.fill(0); hi.fill(0);
    for (let k = 0; k < n; k++) {
      const q = 0x7fffffff - Math.min(Math.max(Math.floor((depth[k] - min) * scale), 0), 0x7fffffff);
      const key = (back && !back[idx[k]] ? 0x80000000 : 0) + q;
      keys[k] = key;
      lo[key & 0xffff]++;
      hi[key >>> 16]++;
    }
    let a = 0, b = 0;
    for (let c = 0; c < 65536; c++) {
      const x = lo[c]; lo[c] = a; a += x;
      const y = hi[c]; hi[c] = b; b += y;
    }
    for (let k = 0; k < n; k++) {
      const key = keys[k], p = lo[key & 0xffff]++;
      keys2[p] = key; idx2[p] = idx[k];
    }
    const indices = new Uint32Array(n);
    for (let k = 0; k < n; k++) indices[hi[keys2[k] >>> 16]++] = idx2[k];
    // (How many at the end are behind the camera: front-to-back drawing starts past them.)
    ctx.postMessage({ type: 'sorted', indices, behind, ms: performance.now() - t0, id: msg.id }, [indices.buffer]);
  };
}

export class DepthSorter {
  private worker: Worker;
  private url: string;
  private busy = false;
  private pending: Float32Array | null = null;
  /** Bumped with each `setPositions`, so a sort of the splats before is dropped. */
  private generation = 0;
  /** A finished sort: the order, back to front, and how many at its end were behind the camera (as it was then). */
  onSorted: (indices: Uint32Array, behind: number) => void = () => {};
  /** The last sort's time in the worker, ms (on its own core: it doesn't hold up frames). */
  lastMs: number | null = null;

  constructor() {
    const src = `(${workerMain.toString()})()`;
    this.url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    this.worker = new Worker(this.url);
    this.worker.onmessage = (e) => {
      if (e.data.type !== 'sorted') return;
      this.busy = false;
      this.lastMs = e.data.ms ?? null;
      // A sort that was running when new splats came: its order is for those before.
      if (e.data.id === this.generation) this.onSorted(e.data.indices, e.data.behind ?? 0);
      if (this.pending) {
        const v = this.pending;
        this.pending = null;
        this.sort(v);
      }
    };
  }

  /**
   * `back` marks splats to draw in the back layer (before everything else)
   * whenever they are behind the front of the sphere at `center` / `coreRadius`.
   */
  setPositions(
    positions: Float32Array,
    count: number,
    layers?: { back: Uint8Array; center: [number, number, number]; coreRadius: number },
  ) {
    const copy = new Float32Array(positions.subarray(0, count * 3));
    const back = layers ? new Uint8Array(layers.back) : null;
    this.pending = null;
    this.generation++;
    this.worker.postMessage(
      { type: 'init', positions: copy, count, back, center: layers?.center, coreRadius: layers?.coreRadius },
      back ? [copy.buffer, back.buffer] : [copy.buffer],
    );
  }

  /** Drop the sorts asked for so far: their orders are for splats that are gone. */
  cancel() {
    this.pending = null;
    this.generation++;
  }

  /** Request a sort; if one is in flight, only the latest request is kept. */
  sort(view: Float32Array) {
    if (this.busy) {
      this.pending = new Float32Array(view);
      return;
    }
    this.busy = true;
    this.worker.postMessage({ type: 'sort', view: new Float32Array(view), id: this.generation });
  }

  dispose() {
    this.worker.terminate();
    URL.revokeObjectURL(this.url);
  }
}
