import type { WebGPUTimer } from './timer';
import { programs } from './programs';

export interface Program {
  fields: Record<string, [offset: number, width: number, kind: 'f' | 'u' | 'i']>;
  bindings: Record<string, number>;
  words: number;
  vertex?: string;
  fragment?: string;
  compute?: string;
}
export type Uniforms = Record<string, number | ArrayLike<number> | undefined>;
export type Bindings = Record<string, GPUTextureView | GPUBuffer | undefined>;

const triangle = /* wgsl */ `
struct Corner { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn main(@builtin(vertex_index) i:u32) -> Corner {
  let uv = vec2f(f32((i<<1u)&2u), f32(i&2u));
  return Corner(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0.5,1),uv);
}`;
const blit = /* wgsl */ `
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var linear: sampler;
@fragment fn main(@location(0) uv:vec2f) -> @location(0) vec4f {
  return textureSample(image, linear, uv);
}`;
for (const name of ['blit', 'present'])
  programs[name] = {
    fields: {},
    bindings: { image: 1, imageSampler: 2 },
    words: 0,
    fragment: name === 'blit' ? blit : blit.replace('linear, uv', 'linear, vec2f(uv.x,1-uv.y)'),
  };

// A filtered blit across a part boundary would undo per-fragment clipping.
// Compare each tap with the full-resolution part under its sample centre.
programs.surfaceBlit = {
  fields: {},
  bindings: { image: 1, hits: 2 },
  words: 0,
  fragment: /* wgsl */ `
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var hits: texture_2d<u32>;
@fragment fn main(@location(0) uv:vec2f, @builtin(position) pos:vec4f) -> @location(0) vec4f {
  let id = textureLoad(hits, vec2i(pos.xy), 0).x;
  let size = vec2f(textureDimensions(image));
  let scale = vec2f(textureDimensions(hits)) / size;
  let p = uv * size - 0.5;
  var sum = vec4f(0);
  var weight = 0.0;
  for (var i = 0; i < 4; i++) {
    let q = floor(p) + vec2f(f32(i & 1), f32(i >> 1));
    let xy = clamp(q, vec2f(0), size - 1.0);
    if (textureLoad(hits, vec2i((xy + 0.5) * scale), 0).x == id) {
      let a = 1.0 - abs(q - p);
      weight += a.x * a.y;
      sum += a.x * a.y * textureLoad(image, vec2i(xy), 0);
    }
  }
  return sum / max(weight, 1e-6);
}`,
};

// Resolve each overlap once. The weights of the visible fragments are
// premultiplied by coverage. Both estimates matter at subpixel silhouettes
// where only one of the two sampling grids may have hit a stroke.
programs.resolveBand = {
  fields: {},
  bindings: { nearPaint: 1, farPaint: 2, nearWeight: 3, farWeight: 4, imageSampler: 5 },
  words: 0,
  fragment: /* wgsl */ `
@group(0) @binding(1) var nearPaint: texture_2d<f32>;
@group(0) @binding(2) var farPaint: texture_2d<f32>;
@group(0) @binding(3) var nearWeight: texture_2d<f32>;
@group(0) @binding(4) var farWeight: texture_2d<f32>;
@group(0) @binding(5) var linear: sampler;
@fragment fn main(@location(0) uv:vec2f) -> @location(0) vec4f {
  let a = textureSample(nearPaint, linear, uv);
  let b = textureSample(farPaint, linear, uv);
  let w = textureSample(nearWeight, linear, uv).ra + textureSample(farWeight, linear, uv).ra;
  return mix(a, b, clamp(w.x / max(w.y, 0.00001), 0.0, 1.0));
}`,
};

export type Blend = 'over' | 'under' | undefined;
export type Depth = 'mark' | 'test' | 'mesh' | 'write';
export function blend(mode: Blend): GPUBlendState | undefined {
  if (!mode) return;
  const component: GPUBlendComponent =
    mode === 'under'
      ? { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one' }
      : { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  return { color: component, alpha: component };
}
export function depthStencil(depth: Depth): GPUDepthStencilState {
  return {
    format: 'depth24plus',
    depthWriteEnabled: depth === 'write' || depth === 'mark',
    depthCompare: depth === 'mark' ? 'always' : depth === 'mesh' ? 'less-equal' : 'less',
  };
}
export type Target = { tex: GPUTexture; view: GPUTextureView };
export const level = (tex: GPUTexture, mip: number, layer = 0): Target => ({
  tex,
  view: tex.createView({
    dimension: '2d',
    baseMipLevel: mip,
    mipLevelCount: 1,
    baseArrayLayer: layer,
    arrayLayerCount: 1,
  }),
});

export class Pipeline {
  private modules = new Map<string, GPUShaderModule>();
  private renders = new Map<string, GPURenderPipeline>();
  private computes = new Map<string, GPUComputePipeline>();
  private samplers = new Map<string, GPUSampler>();
  private data = new Float32Array(256 * 1024);
  private integers = new Int32Array(this.data.buffer);
  private buffer: GPUBuffer;
  private offset = 0;
  private targets = new Map<string, Target>();
  private used = new Set<string>();
  encoder!: GPUCommandEncoder;

  constructor(
    readonly device: GPUDevice,
    readonly timer?: WebGPUTimer
  ) {
    this.buffer = device.createBuffer({
      size: this.data.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  begin() {
    this.timer?.begin();
    this.used.clear();
    this.offset = 0;
    this.encoder = this.device.createCommandEncoder();
  }

  submit() {
    if (this.offset) this.device.queue.writeBuffer(this.buffer, 0, this.data, 0, this.offset);
    this.timer?.resolve(this.encoder);
    this.device.queue.submit([this.encoder.finish()]);
    this.timer?.submitted();
    for (const [key, t] of this.targets)
      if (!this.used.has(key)) {
        t.tex.destroy();
        this.targets.delete(key);
      }
  }

  target(name: string, w: number, h: number, format: GPUTextureFormat = 'rgba16float', mips = false) {
    this.used.add(name);
    let t = this.targets.get(name);
    const levels = mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    if (!t || t.tex.width !== w || t.tex.height !== h || t.tex.format !== format || t.tex.mipLevelCount !== levels) {
      t?.tex.destroy();
      const tex = this.device.createTexture({
        label: name,
        size: [w, h],
        format,
        mipLevelCount: levels,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      t = { tex, view: tex.createView() };
      this.targets.set(name, t);
    }
    return t;
  }

  private module(name: string, code: string) {
    let mod = this.modules.get(name);
    if (!mod) {
      mod = this.device.createShaderModule({ label: name, code });
      this.modules.set(name, mod);
    }
    return mod;
  }

  private sampler(name: string) {
    const repeat = ['uNoiseSampler', 'uMasksSampler', 'uTexturesSampler', 'uCharcoalSampler', 'uGrainSampler'].includes(
      name
    );
    const scan = ['uLongBrushSampler', 'uRoundBrushSampler', 'uPencilBrushSampler'].includes(name);
    let s = this.samplers.get(name);
    if (!s) {
      s = this.device.createSampler({
        minFilter: 'linear',
        magFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: repeat || name === 'uSkySampler' ? 'repeat' : 'clamp-to-edge',
        addressModeV: repeat ? 'repeat' : 'clamp-to-edge',
        maxAnisotropy: scan ? 8 : 1,
      });
      this.samplers.set(name, s);
    }
    return s;
  }

  private group(name: string, pipeline: GPURenderPipeline | GPUComputePipeline, values: Uniforms, res: Bindings) {
    const { fields, bindings, words } = programs[name];
    const entries: GPUBindGroupEntry[] = [];
    if (words) {
      const base = this.offset;
      this.offset += Math.ceil(words / 64) * 64;
      if (this.offset > this.data.length) throw Error('sploot: WebGPU uniform budget exceeded');
      this.data.fill(0, base, base + words);
      for (const key in fields) {
        const v = values[key];
        if (v === undefined) continue;
        const [start, width, kind] = fields[key];
        const out = kind === 'f' ? this.data : this.integers,
          at = base + start;
        if (typeof v === 'number') out[at] = v;
        else if (width === 4) out.set(v, at);
        else for (let i = 0; i < v.length; i++) out[at + Math.floor(i / width) * 4 + (i % width)] = v[i];
      }
      entries.push({ binding: 0, resource: { buffer: this.buffer, offset: base * 4, size: words * 4 } });
    }
    for (const key in bindings) {
      const value = key.endsWith('Sampler') ? this.sampler(key) : res[key];
      if (!value) throw Error('sploot: missing ' + name + ' binding ' + key);
      entries.push({ binding: bindings[key], resource: value instanceof GPUBuffer ? { buffer: value } : value });
    }
    return this.device.createBindGroup({ label: name, layout: pipeline.getBindGroupLayout(0), entries });
  }

  compute(name: string, values: Uniforms, res: Bindings, x: number, y = 1) {
    let pipeline = this.computes.get(name);
    if (!pipeline) {
      pipeline = this.device.createComputePipeline({
        label: name,
        layout: 'auto',
        compute: { module: this.module(name, programs[name].compute!) },
      });
      this.computes.set(name, pipeline);
    }
    const pass = this.encoder.beginComputePass({ label: name, timestampWrites: this.timer?.stamp(name) });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.group(name, pipeline, values, res));
    pass.dispatchWorkgroups(x, y);
    pass.end();
  }

  render(
    name: string,
    formats: GPUTextureFormat[],
    values: Uniforms,
    res: Bindings,
    mode?: Blend,
    depth?: Depth,
    buffers?: GPUVertexBufferLayout[]
  ) {
    const key = [name, ...formats, mode, depth].join('/');
    let pipeline = this.renders.get(key);
    if (!pipeline) {
      const p = programs[name];
      pipeline = this.device.createRenderPipeline({
        label: key,
        layout: 'auto',
        vertex: {
          module: p.vertex ? this.module(name + ' vertex', p.vertex) : this.module('fullscreen', triangle),
          buffers,
        },
        fragment:
          name === 'mesh' && depth === 'write'
            ? undefined
            : {
                module: this.module(name + ' fragment', p.fragment!),
                targets: formats.map((format) => ({ format, blend: blend(mode) })),
              },
        primitive: name === 'voxel' ? { topology: 'triangle-strip' } : undefined,
        depthStencil: depth && depthStencil(depth),
      });
      this.renders.set(key, pipeline);
    }
    const group = this.group(name, pipeline, values, res);
    return (pass: GPURenderPassEncoder) => {
      pass.setPipeline(pipeline!);
      pass.setBindGroup(0, group);
    };
  }

  pass(colors: Target[], load: boolean, depth?: Target, clearDepth = false, white = false) {
    return this.encoder.beginRenderPass({
      timestampWrites: this.timer?.stamp(
        colors[0]?.tex.label?.replace(/\d+$/, '') || (!colors.length ? 'opaque' : 'present')
      ),
      colorAttachments: colors.map(({ view }) => ({
        view,
        loadOp: load ? 'load' : 'clear',
        storeOp: 'store',
        clearValue: white ? [1, 1, 1, 1] : [0, 0, 0, 0],
      })),
      depthStencilAttachment: depth
        ? { view: depth.view, depthLoadOp: clearDepth ? 'clear' : 'load', depthStoreOp: 'store', depthClearValue: 1 }
        : undefined,
    });
  }

  screen(name: string, t: Target, values: Uniforms, res: Bindings, mode?: Blend) {
    const bind = this.render(name, [t.tex.format], values, res, mode);
    const pass = this.pass([t], !!mode);
    bind(pass);
    pass.draw(3);
    pass.end();
  }

  mipmaps(tex: GPUTexture, last = tex.mipLevelCount - 1) {
    for (let layer = 0; layer < tex.depthOrArrayLayers; layer++)
      for (let m = 1; m <= last && m < tex.mipLevelCount; m++)
        this.screen('blit', level(tex, m, layer), {}, { image: level(tex, m - 1, layer).view });
  }

  dispose() {
    this.buffer.destroy();
    for (const t of this.targets.values()) t.tex.destroy();
    this.targets.clear();
  }
}
