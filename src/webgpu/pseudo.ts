import type { WebGPULayerSplats } from '../layers';
import { TEX_WIDTH } from '../pack';
import type { FrameParams } from '../renderer';
import type { WebGPUModel } from './models';
import type { Bindings, Pipeline, Uniforms } from './pipeline';
import { RadixSort } from './radix';
import { Dabs } from './dabs';
import { Textures } from './textures';

type Samples = NonNullable<WebGPUModel['pseudo']>;

/** A layer's independently sorted strokes. The skinned character generates
 * its own packed texture, while native layers lend us theirs for the frame. */
export class Pseudo {
  private t: Textures;
  private buffers: GPUBuffer[] = [];
  private sort?: RadixSort;
  private dabs?: Dabs;
  private ranges: GPUBuffer;
  private seen = false;
  private count = 0;
  private source?: GPUTexture;

  constructor(
    private d: GPUDevice,
    points?: Samples
  ) {
    const t = (this.t = new Textures(d, () => {}, false));
    const upload = (data: Float32Array | Uint32Array) => {
      const b = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>);
      this.buffers.push(b);
      return b;
    };
    if (points) {
      t.views.samples = upload(points.samples);
      t.views.weights = upload(points.weights);
      t.views.bones = upload(new Uint32Array(points.bones));
    }
    this.ranges = upload(new Uint32Array(2));
  }

  private prepare(n: number, fast: boolean, source?: GPUTexture) {
    const t = this.t,
      tex = t.views;
    if (n !== this.count) {
      this.dabs?.dispose();
      this.dabs = undefined;
      this.sort?.dispose();
      const h = Math.ceil(n / 1024);
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      if (source) tex.packed = source.createView();
      else t.put('packed', TEX_WIDTH, h, 'rgba32uint', 1, 1, '2d', usage);
      for (const key of ['uStroke0', 'uStroke1', 'old', 'new'])
        t.put(key, 1024, h, key.startsWith('u') ? 'rgba32uint' : 'rg32uint', 1, 1, '2d', usage);
      this.sort = new RadixSort(this.d, n, tex.packed as GPUTextureView, fast);
      this.d.queue.writeBuffer(this.ranges, 0, new Uint32Array([0, n]));
      this.count = n;
      this.seen = false;
    } else if (source && this.source !== source) {
      tex.packed = source.createView();
      this.sort!.setTexture(tex.packed);
    }
    this.source = source;
  }

  use(p: Pipeline, f: FrameParams, { texture, count }: WebGPULayerSplats, fast: boolean) {
    if (
      texture.format !== 'rgba32uint' ||
      texture.width !== TEX_WIDTH ||
      texture.dimension !== '2d' ||
      texture.depthOrArrayLayers !== 1 ||
      texture.sampleCount !== 1 ||
      !(texture.usage & GPUTextureUsage.TEXTURE_BINDING) ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      count > (texture.height * TEX_WIDTH) / 2 ||
      count * 8 > this.d.limits.maxStorageBufferBindingSize
    )
      throw Error('sploot: invalid packed WebGPU layer texture or splat count');
    this.prepare(count, fast, texture);
    this.sort!.sort(p.encoder, f.view, null, p.timer);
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
    this.prepare(n, fast);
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
      dabIDs: this.sort!.order,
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
    const uniforms = { ...stroke, uDrawCount: this.count };
    const copies = Number(stroke.uCopies);
    const useStream = shader.startsWith('dabs') && copies > 1 && copies <= 16 && this.count <= 0x10000000;
    const stream = useStream
      ? (this.dabs ??= new Dabs(this.d, this.sort!, this.sort!.order, this.ranges))
      : undefined;
    if (stream) stream.run(p, uniforms, res, 0, 1);
    else if (this.dabs) {
      this.d.queue.writeBuffer(this.ranges, 0, new Uint32Array([0, this.count]));
      this.dabs.dispose();
      this.dabs = undefined;
    }
    const bind = p.render(shader, ['rgba16float'], uniforms, res, ftb ? 'under' : 'over', 'test');
    return (pass: GPURenderPassEncoder, indices: GPUBuffer) => {
      bind(pass);
      pass.setIndexBuffer(indices, 'uint16');
      if (stream) pass.drawIndexedIndirect(stream.packets, 0);
      else pass.drawIndexed(768, Math.ceil((this.count * copies) / 128));
    };
  }

  dispose() {
    this.dabs?.dispose();
    this.sort?.dispose();
    this.t.dispose();
    for (const b of this.buffers) b.destroy();
  }
}
