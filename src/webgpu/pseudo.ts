import type { FrameParams } from '../renderer';
import type { WebGPUModel } from './models';
import type { Bindings, Pipeline, Uniforms } from './pipeline';
import { RadixSort } from './radix';
import { Textures } from './textures';

type Samples = NonNullable<WebGPUModel['pseudo']>;

/** The character has its own sorted set of splats. Its surface points
 * follow the same bones as the triangles and sample their depth prepass. */
export class Pseudo {
  private t: Textures;
  private buffers: GPUBuffer[] = [];
  private sort?: RadixSort;
  private ranges: GPUBuffer;
  private seen = false;
  private count = 0;

  constructor(
    private d: GPUDevice,
    points: Samples
  ) {
    const t = (this.t = new Textures(d, () => {}, false));
    const upload = (data: Float32Array | Uint32Array) => {
      const b = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>);
      this.buffers.push(b);
      return b;
    };
    t.views.samples = upload(points.samples);
    t.views.weights = upload(points.weights);
    t.views.bones = upload(new Uint32Array(points.bones));
    this.ranges = upload(new Uint32Array(2));
  }

  generate(
    p: Pipeline,
    f: FrameParams,
    points: Samples,
    values: Uniforms,
    res: Bindings,
    ranks: Float32Array,
    fast: boolean
  ) {
    const t = this.t,
      tex = t.views;
    const n = points.passes.reduce((s, x) => s + x.uCount, 0);
    if (n !== this.count) {
      this.sort?.dispose();
      const h = Math.ceil(n / 1024);
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      t.put('packed', 2048, h, 'rgba32uint', 1, 1, '2d', usage);
      for (const key of ['uStroke0', 'uStroke1', 'old', 'new'])
        t.put(key, 1024, h, key.startsWith('u') ? 'rgba32uint' : 'rg32uint', 1, 1, '2d', usage);
      this.sort = new RadixSort(this.d, n, tex.packed as GPUTextureView, fast);
      this.d.queue.writeBuffer(this.ranges, 0, new Uint32Array([0, n]));
      this.count = n;
      this.seen = false;
    }
    let base = 0;
    for (const pass of points.passes) {
      p.compute(
        'pseudo',
        { ...values, ...pass, uRanks: ranks, uBase: base },
        { ...tex, ...res },
        Math.ceil(pass.uCount / 128)
      );
      base += pass.uCount;
    }
    this.sort!.sort(p.encoder, f.view, null, p.timer);
  }

  project(p: Pipeline, surface: Bindings, setup: Uniforms, stroke: Uniforms, shader: string, ftb: boolean) {
    const t = this.t.views;
    const res = {
      ...surface,
      order: this.sort!.order,
      ranges: this.ranges,
      uSplats: t.packed,
      uStroke0: t.uStroke0,
      uStroke1: t.uStroke1,
      stroke0: t.uStroke0,
      stroke1: t.uStroke1,
      history: t.new,
      uPrevSeen: t.old,
    };
    p.compute(
      'project',
      { ...setup, uSeenK: this.seen ? setup.uSeenK : 1, uCount: this.count },
      res,
      8,
      Math.ceil(this.count / 1024)
    );
    this.seen = true;
    [t.new, t.old] = [t.old, t.new];
    const bind = p.render(
      shader,
      ['rgba16float'],
      { ...stroke, uDrawCount: this.count },
      res,
      ftb ? 'under' : 'over',
      'test'
    );
    return (pass: GPURenderPassEncoder, indices: GPUBuffer) => {
      bind(pass);
      pass.setIndexBuffer(indices, 'uint16');
      pass.drawIndexed(768, Math.ceil((this.count * Number(stroke.uCopies)) / 128));
    };
  }

  dispose() {
    this.sort?.dispose();
    this.t.dispose();
    for (const b of this.buffers) b.destroy();
  }
}
