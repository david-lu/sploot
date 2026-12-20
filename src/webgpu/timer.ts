import type { GpuTimes } from '../gputimer';

/** Capture pass boundaries on the GPU. One staging buffer ensures that an
 * outstanding readback never holds up a draw. */
export class WebGPUTimer {
  enabled = false;
  lastFrameTimed = false;
  times: GpuTimes | null = null;
  readonly supported: boolean;
  private queries?: GPUQuerySet;
  private resolved?: GPUBuffer;
  private read?: GPUBuffer;
  private labels: string[] = [];
  private active = false;
  private next = 0;
  private samples: { time: number; values: Map<string, number> }[] = [];

  constructor(private device: GPUDevice) {
    this.supported = device.features.has('timestamp-query');
  }

  begin() {
    const now = performance.now();
    this.lastFrameTimed = this.active = false;
    if (!this.enabled || !this.supported || now < this.next || (this.read && this.read.mapState !== 'unmapped')) return;
    this.queries ??= this.device.createQuerySet({ type: 'timestamp', count: 256 });
    this.resolved ??= this.device.createBuffer({
      size: 2048,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    this.read ??= this.device.createBuffer({ size: 2048, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.labels = [];
    this.lastFrameTimed = this.active = true;
    this.next = now + 100;
  }

  stamp(name: string) {
    if (!this.active || this.labels.length >= 128) return;
    const start = 2 * this.labels.length;
    this.labels.push(name);
    return { querySet: this.queries!, beginningOfPassWriteIndex: start, endOfPassWriteIndex: start + 1 };
  }

  resolve(e: GPUCommandEncoder) {
    if (!this.active || !this.labels.length) return;
    const n = this.labels.length * 2;
    e.resolveQuerySet(this.queries!, 0, n, this.resolved!, 0);
    e.copyBufferToBuffer(this.resolved!, 0, this.read!, 0, n * 8);
  }

  submitted() {
    if (!this.active || !this.labels.length) return;
    this.active = false;
    const read = this.read!,
      labels = this.labels;
    void read
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        const data = new BigUint64Array(read.getMappedRange());
        const values = new Map<string, number>();
        // Tile-based GPUs may report overlapping or even identical intervals
        // for several render encoders. Count the union only once.
        const intervals = labels
          .map((label, i) => ({ label, start: data[2 * i], end: data[2 * i + 1] }))
          .filter((t) => t.end >= t.start)
          .sort((a, b) => Number(a.start - b.start));
        const merged: typeof intervals = [];
        for (const t of intervals) {
          const prev = merged[merged.length - 1];
          if (prev && t.start < prev.end) {
            if (prev.label !== t.label) prev.label = 'combined passes';
            if (t.end > prev.end) prev.end = t.end;
          } else merged.push(t);
        }
        for (const { label, start, end } of merged)
          values.set(label, (values.get(label) ?? 0) + Number(end - start) / 1e6);
        read.unmap();
        if (this.enabled && this.read === read) {
          this.samples.push({ time: performance.now(), values });
          this.poll();
        }
      })
      .catch((e) => {
        if (this.read === read) console.warn(e);
      });
  }

  poll() {
    const now = performance.now();
    if (this.times?.frames === this.samples.length) return;
    this.samples = this.samples.filter((s) => s.time >= now - 3000);
    if (!this.samples.length) {
      this.times = null;
      return;
    }
    const all = new Map<string, number[]>();
    for (const { values } of this.samples)
      for (const [key, value] of values) {
        if (!all.has(key)) all.set(key, []);
        all.get(key)!.push(value);
      }
    const passes = Array.from(all, ([pass, ms]) => ({ pass, ms: ms.reduce((a, b) => a + b, 0) / ms.length }));
    this.times = {
      passes,
      frames: this.samples.length,
      total: passes.reduce((s, x) => s + x.ms, 0),
      worst: Array.from(all.values()).reduce((s, a) => s + Math.max(...a), 0),
    };
  }

  reset() {
    this.samples = [];
    this.times = null;
    this.read?.destroy();
    this.resolved?.destroy();
    this.queries?.destroy();
    this.read = this.resolved = this.queries = undefined;
    this.active = this.lastFrameTimed = false;
  }
}
