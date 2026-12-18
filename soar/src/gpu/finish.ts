import { SMAAImageLoader } from 'postprocessing';
import { paintKernel } from '../takram';
import { bind } from '../../engine/device';
import frame from './frame.wgsl?raw';
import code from './grade.wgsl?raw';

// Keep the order in takram.ts. The world and composite are finished by this
// point, so their resolved textures can alternate as the full-size buffers.
export class Finish {
  private readonly layout: GPUBindGroupLayout;
  private readonly linear: GPUSampler;
  private readonly nearest: GPUSampler;
  private readonly search: GPUTextureView;
  private readonly area: GPUTextureView;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  readonly ready: Promise<void>;

  constructor(
    private device: GPUDevice,
    uniforms: GPUBindGroupLayout,
    format: GPUTextureFormat
  ) {
    this.linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
    this.nearest = device.createSampler();
    const visibility = GPUShaderStage.FRAGMENT;
    const image = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility, texture: {} });
    this.layout = device.createBindGroupLayout({
      entries: [
        image(0),
        { binding: 1, visibility, texture: { sampleType: 'depth', multisampled: true } },
        { binding: 2, visibility, sampler: {} },
        image(3),
        image(4),
        image(5),
        image(6),
        { binding: 7, visibility, sampler: {} },
      ],
    });
    const lut = (width: number, height: number) =>
      device.createTexture({
        size: [width, height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
    const search = lut(64, 16),
      area = lut(160, 560);
    this.search = search.createView();
    this.area = area.createView();
    this.ready = new Promise<void>((resolve, reject) => {
      new SMAAImageLoader().load(
        null,
        (images) => {
          for (const [i, texture] of [search, area].entries()) {
            device.queue.copyExternalImageToTexture({ source: images[i], flipY: i === 0 }, { texture }, [
              texture.width,
              texture.height,
            ]);
          }
          resolve();
        },
        undefined,
        reject
      );
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [uniforms, this.layout] });
    const module = device.createShaderModule({
      label: 'Display grade',
      code:
        frame + code.replace('// PAINT_KERNEL', paintKernel('wgsl')).replace('// SHORT_KERNEL', paintKernel('wgsl', 2)),
    });
    const pipeline = (entryPoint: string, target: GPUTextureFormat = 'rgba16float') => {
      this.pipelines.set(
        entryPoint,
        device.createRenderPipeline({
          label: entryPoint,
          layout,
          vertex: { module, entryPoint: 'fullscreen' },
          fragment: { module, entryPoint, targets: [{ format: target }] },
        })
      );
    };
    for (const name of ['blurX', 'blurY', 'bright', 'reduceBloom', 'expandBloom', 'toneMap', 'repaint']) pipeline(name);
    pipeline('edges', 'rg8unorm');
    pipeline('blendWeights', 'rgba8unorm');
    pipeline('finish', format);
  }

  targets(
    width: number,
    height: number,
    hdr: GPUTextureView,
    temp: GPUTextureView,
    depth: GPUTextureView,
    cloud: GPUTextureView,
    raw: GPUTextureView
  ) {
    const owned: GPUTexture[] = [];
    const make = (w: number, h: number, format: GPUTextureFormat = 'rgba16float') => {
      const t = this.device.createTexture({
        size: [w, h],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      owned.push(t);
      return t.createView();
    };
    const edges = make(width, height, 'rg8unorm'),
      weights = make(width, height, 'rgba8unorm');
    const input = (source: GPUTextureView, auxiliary = raw) =>
      bind(
        this.device,
        this.layout,
        source,
        depth,
        this.linear,
        cloud,
        auxiliary,
        this.search,
        this.area,
        this.nearest
      );
    const fromHdr = input(hdr),
      fromTemp = input(temp),
      fromEdges = input(edges);
    const finalHdr = input(hdr, weights),
      finalTemp = input(temp, weights);
    type Step = { name: string; source: GPUBindGroup; target: GPUTextureView };
    const makeBloom = () => {
      const steps: Step[] = [{ name: 'bright', source: fromHdr, target: temp }];
      const down = [];
      let w = width,
        h = height,
        previous = temp;
      for (let i = 0; i < 8; i++) {
        w = Math.ceil(w / 2);
        h = Math.ceil(h / 2);
        const target = make(w, h);
        down.push({ w, h, target });
        steps.push({ name: 'reduceBloom', source: input(previous), target });
        previous = target;
      }
      for (let i = down.length - 2; i >= 0; i--) {
        const level = down[i];
        const target = make(level.w, level.h);
        steps.push({ name: 'expandBloom', source: input(previous, level.target), target });
        previous = target;
      }
      return { steps, colour: input(hdr, previous) };
    };
    let glow: ReturnType<typeof makeBloom> | undefined;
    const render = (
      encoder: GPUCommandEncoder,
      frame: GPUBindGroup,
      screen: GPUTextureView,
      mask: boolean,
      blur: boolean,
      bloom: boolean,
      paint: boolean,
      smaa: boolean
    ) => {
      const draw = (name: string, source: GPUBindGroup, view: GPUTextureView) => {
        const pass = encoder.beginRenderPass({
          label: name,
          colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(this.pipelines.get(name)!);
        pass.setBindGroup(0, frame);
        pass.setBindGroup(1, source);
        pass.draw(3);
        pass.end();
      };
      if (mask) return draw('finish', fromHdr, screen);
      if (blur) {
        draw('blurX', fromHdr, temp);
        draw('blurY', fromTemp, hdr);
      }
      if (bloom) {
        glow ??= makeBloom();
        for (const step of glow.steps) draw(step.name, step.source, step.target);
      }
      draw('toneMap', bloom ? glow!.colour : fromHdr, temp);
      if (paint) draw('repaint', fromTemp, hdr);
      if (smaa) {
        draw('edges', paint ? fromHdr : fromTemp, edges);
        draw('blendWeights', fromEdges, weights);
      }
      draw('finish', paint ? finalHdr : finalTemp, screen);
    };
    return { render, destroy: () => owned.forEach((t) => t.destroy()) };
  }
}
