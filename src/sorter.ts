/**
 * Back-to-front depth sorting in a Web Worker. The worker is built from a
 * stringified function so the library works with any bundler (or none).
 */

function workerMain() {
  let positions: Float32Array = new Float32Array(0);
  let count = 0;
  // One block per row of the projection texture. Spatially ordered captures
  // can reject whole rows without changing splat IDs or depth tie ordering.
  const block = 1024;
  let bounds: Float64Array | undefined;
  function indexRows() {
    const boxes = new Float64Array(6 * Math.ceil(count / block));
    for (let first = 0, p = 0; first < count; first += block, p += 6) {
      const end = Math.min(first + block, count);
      for (let k = 0; k < 3; k++) {
        let min = Infinity, max = -Infinity;
        for (let i = first; i < end; i++) {
          const v = positions[3 * i + k];
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
        boxes[p + k] = (min + max) / 2;
        boxes[p + 3 + k] = (max - min) / 2;
      }
    }
    return boxes;
  }
  let back: Uint8Array | null = null;
  // Distance detail (see detail.ts): each splat's region and set.
  let detail: Uint16Array | null = null;
  let center = [0, 0, 0];
  let coreRadius = 0;
  // Exact back-to-front order: 32-bit keys (band bit + 31 bits of depth),
  // sorted with two 16-bit counting passes (LSD radix). Coarser keys leave
  // nearby splats in arbitrary order, and that order reshuffles as the view
  // turns, which shows as strokes flickering over each other.
  let keys = new Uint32Array(0), highBits = new Uint16Array(0);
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
      bounds = undefined;
      positions = msg.positions;
      count = msg.count;
      back = msg.back ?? null;
      // Cleanup returns flags even when every splat is in front. A common
      // layer bit cannot affect sort order, so skip it on every camera turn.
      if (back) {
        let i = 0;
        while (i < count && !back[i]) i++;
        if (i === count) back = null;
      }
      detail = msg.detail ?? null;
      center = msg.center ?? [0, 0, 0];
      coreRadius = msg.coreRadius ?? 0;
      // Once the range is known, replace each depth with its sort key.
      // Only the upper half of the key survives the first radix pass.
      depth = new Float32Array(count);
      keys = new Uint32Array(depth.buffer);
      highBits = new Uint16Array(count);
      idx = new Uint32Array(count); idx2 = new Uint32Array(count);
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
    // Unless asked to keep only the splats in or near the view (`near`: the
    // view's half-width and half-height per unit of depth, widened, and a
    // margin in world units): the rest are left out, neither sorted nor drawn.
    const near: { tx: number; ty: number; margin: number } | null = msg.near ?? null;
    // Distance detail: which regions' sets to sort (1) or leave out (0), by
    // 2 × region + set; the splats of the rest are faded out, not drawn.
    const include: Uint8Array | null = detail ? msg.include ?? null : null;
    const bx = v[0], by = v[4], bz = v[8], bw = v[12];  // view-space x
    const cx = v[1], cy = v[5], cz = v[9], cw = v[13];  // view-space y
    let n = 0, min = Infinity, max = -Infinity, behind = 0;
    if (near && !bounds) bounds = indexRows();
    const rows: number[] = [];
    const step = near || include || back ? block : count;
    for (let first = 0, row = 0; first < count; first += step, row++) {
      let allFront = false;
      if (near) {
        const p = row * 6, box = bounds!;
        const x = box[p], y = box[p + 1], z = box[p + 2];
        const rx = box[p + 3], ry = box[p + 4], rz = box[p + 5];
        // Project the whole box, using the widest part of the expanded
        // frustum over its depth range. Keep grazing rows for the exact test.
        const centre = ax*x + ay*y + az*z + aw;
        const radius = Math.abs(ax)*rx + Math.abs(ay)*ry + Math.abs(az)*rz;
        const d = centre + radius;
        const m = near.margin + 1e-6 * Math.max(1, Math.abs(d), Math.abs(x), Math.abs(y), Math.abs(z));
        // Only omit the eye-plane test when the nearest corner is
        // safely in front, including the rounding allowance above.
        allFront = near.margin >= 0 && centre - radius > m;
        if (d < -m ||
            Math.abs(bx*x + by*y + bz*z + bw) > Math.max(0, d)*near.tx + m + Math.abs(bx)*rx + Math.abs(by)*ry + Math.abs(bz)*rz ||
            Math.abs(cx*x + cy*y + cz*z + cw) > Math.max(0, d)*near.ty + m + Math.abs(cx)*rx + Math.abs(cy)*ry + Math.abs(cz)*rz) continue;
      }
      const before = n, end = Math.min(first + step, count);
      for (let i = first; i < end; i++) {
        if (include) {
          const e = detail![i];
          if (!include[(e & 0x7fff) * 2 + (e >> 15)]) continue;
        }
        const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
        const d = ax * px + ay * py + az * pz + aw;
        // Convert each comparison to a 0/1 mask with unary +. Testing
        // all planes together avoids a branch per plane on mixed rows.
        const isBack = back ? +!!back[i] : 0;
        if (back && (isBack & +(d < coreNear))) continue;
        if (near) {
          const m = near.margin, x = bx * px + by * py + bz * pz + bw, y = cx * px + cy * py + cz * pz + cw;
          if (allFront) {
            if (Math.abs(x) > d * near.tx + m || Math.abs(y) > d * near.ty + m) continue;
          } else {
            const z = Math.max(d, 0);
            if (+(d < -m) | +(Math.abs(x) > z * near.tx + m) | +(Math.abs(y) > z * near.ty + m)) continue;
          }
        }
        // (The back layer sorts first, whatever its depth: not at the end with these.)
        behind += +(d <= 0) & (1 - isBack);
        // The range is taken from the stored (float32) depths: from the
        // unrounded ones, the farthest splat could round past the max, its key
        // wrap around, and it would be drawn last, on top of everything.
        depth[n] = d;
        const f = depth[n];
        idx[n++] = i;
        if (f < min) min = f;
        if (f > max) max = f;
      }
      if (n === before) continue;
      // Coalesce small gaps. Avoid replacing a single draw with many tiny draws.
      if (!rows.length || row - rows[rows.length - 1] > 4) rows.push(row, row + 1);
      else rows[rows.length - 1] = row + 1;
    }
    const ranges = n === count || rows.length > 32 ? null : rows;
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
      highBits[p] = key >>> 16; idx2[p] = idx[k];
    }
    const indices = new Uint32Array(n);
    for (let k = 0; k < n; k++) indices[hi[highBits[k]]++] = idx2[k];
    // (How many at the end are behind the camera: front-to-back drawing starts past them.)
    // Return the mask this order actually contains. The camera or detail
    // settings may have moved on while this sort was in flight.
    ctx.postMessage({ type: 'sorted', indices, behind, ranges, include, ms: performance.now() - t0, id: msg.id },
      include ? [indices.buffer, include.buffer] : [indices.buffer]);
  };
}

/**
 * Which splats count as near the view: those whose centre is within the
 * view's half-width `tx` and half-height `ty` per unit of depth (already
 * widened past the screen's edges), plus `margin` world units, sideways
 * and behind.
 */
export interface NearView { tx: number; ty: number; margin: number }

export class DepthSorter {
  private worker: Worker;
  private url: string;
  private busy = false;
  private finished = 0;
  private pending: { view: Float32Array; near: NearView | null; include: Uint8Array | null } | null = null;
  /** Bumped with each `setPositions`, so a sort of the splats before is dropped. */
  private generation = 0;
  /** A finished sort: the order, back to front, and how many at its end were behind the camera (as it was then). */
  onSorted: (indices: Uint32Array, behind: number, ranges: number[] | null, include: Uint8Array | null) => void = () => {};
  /** The last sort's time in the worker, ms (on its own core: it doesn't hold up frames). */
  lastMs: number | null = null;

  constructor() {
    const src = `(${workerMain.toString()})()`;
    this.url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    this.worker = new Worker(this.url);
    this.worker.onmessage = (e) => {
      if (e.data.type !== 'sorted') return;
      this.busy = false;
      this.finished++;
      this.lastMs = e.data.ms ?? null;
      // A sort that was running when new splats came: its order is for those before.
      if (e.data.id === this.generation) this.onSorted(e.data.indices, e.data.behind ?? 0, e.data.ranges, e.data.include);
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        this.sort(p.view, p.near, p.include);
      }
    };
  }

  /**
   * `back` marks splats to draw in the back layer (before everything else)
   * whenever they are behind the front of the sphere at `center` / `coreRadius`.
   * `detail` is each splat's region and set for distance detail (see
   * detail.ts), for leaving out the ones `sort`'s `include` says to.
   */
  setPositions(
    positions: Float32Array,
    count: number,
    layers?: { back: Uint8Array; center: [number, number, number]; coreRadius: number },
    detail?: Uint16Array | null,
  ) {
    const copy = new Float32Array(positions.subarray(0, count * 3));
    const back = layers ? new Uint8Array(layers.back) : null;
    const det = detail ? new Uint16Array(detail.subarray(0, count)) : null;
    this.pending = null;
    this.generation++;
    const transfer: Transferable[] = [copy.buffer];
    if (back) transfer.push(back.buffer);
    if (det) transfer.push(det.buffer);
    this.worker.postMessage(
      { type: 'init', positions: copy, count, back, detail: det, center: layers?.center, coreRadius: layers?.coreRadius },
      transfer,
    );
  }

  /** Drop the sorts asked for so far: their orders are for splats that are gone. */
  cancel() {
    this.pending = null;
    this.generation++;
  }

  /** Wait through the queued view, but don't chase further camera movement indefinitely. */
  async waitForCurrent() {
    const generation = this.generation;
    const target = this.finished + Number(this.busy) + Number(!!this.pending);
    for (let n = 0; n < 300 && this.finished < target && generation === this.generation; n++) {
      await new Promise(requestAnimationFrame);
    }
  }

  /**
   * Request a sort; if one is in flight, only the latest request is kept.
   * With `near`, only the splats in or near the view are sorted (see
   * `NearView`); the order leaves the rest out. With `include` (distance
   * detail, 2 × region + set), only those regions' sets are.
   */
  sort(view: Float32Array, near: NearView | null = null, include: Uint8Array | null = null) {
    if (this.busy) {
      this.pending = { view: new Float32Array(view), near, include: include && new Uint8Array(include) };
      return;
    }
    this.busy = true;
    // postMessage snapshots ordinary buffers. Copy a subarray explicitly
    // to avoid cloning its entire parent, and take a snapshot of shared data.
    if (view.byteLength !== view.buffer.byteLength || !(view.buffer instanceof ArrayBuffer)) view = view.slice();
    if (include && (include.byteLength !== include.buffer.byteLength || !(include.buffer instanceof ArrayBuffer))) include = include.slice();
    this.worker.postMessage({ type: 'sort', view, near, include, id: this.generation });
  }

  dispose() {
    this.cancel();
    this.worker.terminate();
    URL.revokeObjectURL(this.url);
  }
}
