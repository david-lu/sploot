/**
 * Back-to-front depth sorting in a Web Worker. The worker is built from a
 * stringified function so the library works with any bundler (or none).
 */

function workerMain() {
  let positions: Float32Array = new Float32Array(0);
  let count = 0;
  let depthKeys = new Uint32Array(0);
  const counts = new Uint32Array(65536);
  const starts = new Uint32Array(65536);

  const ctx = self as unknown as {
    onmessage: (e: MessageEvent) => void;
    postMessage: (msg: unknown, transfer: Transferable[]) => void;
  };

  ctx.onmessage = (e: MessageEvent) => {
    const msg = e.data;
    if (msg.type === 'init') {
      positions = msg.positions;
      count = msg.count;
      depthKeys = new Uint32Array(count);
      return;
    }
    if (msg.type !== 'sort') return;
    const v: Float32Array = msg.view;
    // View-space -z (distance in front of the camera).
    const ax = -v[2], ay = -v[6], az = -v[10], aw = -v[14];
    let min = Infinity, max = -Infinity;
    const depth = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const d = ax * positions[i * 3] + ay * positions[i * 3 + 1] + az * positions[i * 3 + 2] + aw;
      depth[i] = d;
      if (d < min) min = d;
      if (d > max) max = d;
    }
    const range = max - min || 1;
    const scale = 65535 / range;
    counts.fill(0);
    for (let i = 0; i < count; i++) {
      // Far splats get small keys so they are drawn first.
      const k = 65535 - ((((depth[i] - min) * scale) | 0) & 0xffff);
      depthKeys[i] = k;
      counts[k]++;
    }
    starts[0] = 0;
    for (let i = 1; i < 65536; i++) starts[i] = starts[i - 1] + counts[i - 1];
    const indices = new Uint32Array(count);
    for (let i = 0; i < count; i++) indices[starts[depthKeys[i]]++] = i;
    ctx.postMessage({ type: 'sorted', indices, id: msg.id }, [indices.buffer]);
  };
}

export class DepthSorter {
  private worker: Worker;
  private url: string;
  private busy = false;
  private pending: Float32Array | null = null;
  private nextId = 0;
  onSorted: (indices: Uint32Array) => void = () => {};

  constructor() {
    const src = `(${workerMain.toString()})()`;
    this.url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    this.worker = new Worker(this.url);
    this.worker.onmessage = (e) => {
      if (e.data.type !== 'sorted') return;
      this.busy = false;
      this.onSorted(e.data.indices);
      if (this.pending) {
        const v = this.pending;
        this.pending = null;
        this.sort(v);
      }
    };
  }

  setPositions(positions: Float32Array, count: number) {
    const copy = new Float32Array(positions.subarray(0, count * 3));
    this.pending = null;
    this.worker.postMessage({ type: 'init', positions: copy, count }, [copy.buffer]);
  }

  /** Request a sort; if one is in flight, only the latest request is kept. */
  sort(view: Float32Array) {
    if (this.busy) {
      this.pending = new Float32Array(view);
      return;
    }
    this.busy = true;
    this.worker.postMessage({ type: 'sort', view: new Float32Array(view), id: this.nextId++ });
  }

  dispose() {
    this.worker.terminate();
    URL.revokeObjectURL(this.url);
  }
}
