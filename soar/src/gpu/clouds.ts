import type { FrameTextures } from './frameTextures';
import type { CloudsEffect } from '../cloudvol';
import { Textures, volume } from './textures';
import { bind, buffer, upload } from '../../engine/device';
import { cacheOrder } from '../../engine/vertexCache';
import { optimized } from '../optimizations';

interface Lod {
  vertices: GPUBuffer[];
  indices: GPUBuffer;
  /** The same triangles in vertex cache order. */
  ordered: GPUBuffer;
  ids: GPUBuffer;
  version: number;
}

export class Clouds {
  private readonly lods: Lod[] = [];
  private readonly layers: GPUBindGroupLayout;
  private readonly textures: Textures;
  private readonly contents: GPUBindGroupLayout;
  private readonly cloud: GPURenderPipeline[];
  private readonly resolve: GPURenderPipeline;
  private readonly sky: GPURenderPipeline[][];
  private readonly airPipeline: GPUComputePipeline;
  private readonly airGroup: GPUBindGroup;
  readonly sunVolume: GPUTextureView;
  readonly airVolume: GPUTextureView;
  private readonly detail: GPUTexture;
  private readonly directions: GPUBuffer;
  private wash!: GPUTextureView;
  private dabs!: GPUTextureView;
  private brush!: GPUTextureView;
  private grain!: GPUTextureView;
  private readonly samplers: GPUSampler[];
  private version = -1;
  private field?: { data: GPUBuffer; puffs: GPUTexture; sea: GPUTexture; balls: GPUBindGroup; world: GPUBindGroup };

  constructor(
    private device: GPUDevice,
    private clouds: CloudsEffect,
    module: GPUShaderModule,
    frame: GPUBindGroupLayout,
    private lighting: GPUBindGroupLayout,
    fog: GPUBindGroupLayout,
    private city: GPUTextureView,
    private actors: GPUTextureView
  ) {
    const fragment = GPUShaderStage.FRAGMENT;
    const image = (binding: number, viewDimension: GPUTextureViewDimension = '2d'): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: fragment,
      texture: { viewDimension },
    });
    const paper = [image(5), image(6), image(7, '3d')];
    this.layers = device.createBindGroupLayout({
      entries: [
        image(0),
        image(1),
        image(2),
        image(3),
        { binding: 4, visibility: fragment, texture: { sampleType: 'depth', multisampled: true } },
        ...paper,
      ],
    });
    const output = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { format: 'rgba16float', viewDimension: '3d' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { format: 'rgba8unorm', viewDimension: '3d' },
        },
      ],
    });
    this.airPipeline = device.createComputePipeline({
      label: 'Atmospheric lighting',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame, output, lighting] }),
      compute: { module, entryPoint: 'lightAir', constants: { fastLighting: 1 } },
    });
    this.airVolume = device
      .createTexture({
        label: 'Atmospheric light and optical depth',
        dimension: '3d',
        format: 'rgba16float',
        size: [112, 72, 32],
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      })
      .createView();
    this.sunVolume = device
      .createTexture({
        label: 'Cloud cover on surfaces',
        dimension: '3d',
        format: 'rgba8unorm',
        size: [112, 72, 32],
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      })
      .createView();
    this.airGroup = bind(device, output, this.airVolume, this.sunVolume);
    this.contents = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ...[...paper, image(8, '3d')].map((entry) => ({ ...entry, visibility: fragment | GPUShaderStage.VERTEX })),
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.contents, lighting] });
    const targets: GPUColorTargetState[] = [
      { format: 'rgba16float' },
      { format: 'rgba16float' },
      { format: 'rgba8unorm' },
      { format: 'rg16float' },
    ];
    const depthStencil: GPUDepthStencilState = {
      format: 'depth32float',
      depthCompare: 'greater-equal',
      depthWriteEnabled: true,
    };
    this.cloud = [0, 1].map((fastLighting) =>
      device.createRenderPipeline({
        label: 'Cloud banks',
        layout,
        vertex: {
          module,
          entryPoint: 'cloudVertex',
          constants: { fastLighting },
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 1, format: 'float32x4', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 2, format: 'float32x4', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 3, format: 'float32x4', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 4, format: 'float32x4', offset: 0 }] },
            { arrayStride: 4, stepMode: 'instance', attributes: [{ shaderLocation: 5, format: 'uint32', offset: 0 }] },
          ],
        },
        fragment: { module, entryPoint: 'cloudColour', constants: { fastLighting }, targets },
        primitive: { cullMode: 'back' },
        multisample: { count: 4, alphaToCoverageEnabled: true },
        depthStencil,
      })
    );
    const raw = device.createBindGroupLayout({ entries: [image(0), image(1), image(2), image(3), image(7, '3d')] });
    this.resolve = device.createRenderPipeline({
      label: 'Cloud pigment, coverage and layer depths',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame, raw, lighting] }),
      vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'resolveCloud', targets: [targets[0], targets[1], targets[3]] },
    });
    const skyLayout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.layers, lighting, fog] });
    this.sky = [0, 1].map((fastLighting) =>
      [1, 4].map((count) => device.createRenderPipeline({
        label: 'Sky and cloud sea ' + count + 'x',
        layout: skyLayout,
        vertex: { module, entryPoint: 'fullscreen' },
        fragment: { module, entryPoint: 'compose', constants: { fastLighting }, targets: [{ format: 'rgba16float' }] },
        multisample: { count },
        depthStencil: count === 1 ? undefined : { ...depthStencil, depthWriteEnabled: false, depthCompare: 'always' },
      }))
    );
    this.textures = new Textures(device);
    this.detail = volume(device, clouds.field.detail, 4);
    this.directions = upload(device, clouds.puffSettings.tDirections.value.image.data, GPUBufferUsage.STORAGE, 'Puff directions');
    this.samplers = [
      device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' }),
      device.createSampler({
        minFilter: 'linear',
        magFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        addressModeW: 'repeat',
      }),
      device.createSampler({ minFilter: 'linear', magFilter: 'linear', compare: 'less-equal' }),
    ];
  }

  // Loading finishes before the first frame. All four textures are also
  // used by the reference renderer and stay fixed across cloud rebakes.
  private paper() {
    const b = this.clouds.puffSettings;
    this.wash ??= volume(this.device, b.tWash.value).createView();
    this.dabs ??= volume(this.device, b.tDabs.value).createView();
    this.grain ??= this.textures.view(b.tBrush.value);
    this.brush ??= this.textures.view(b.tField.value);
  }

  targets(
    textures: FrameTextures,
    width: number,
    height: number,
    shared: { colour: GPUTextureView; data: GPUTextureView } | undefined,
    opaque: GPUTextureView,
    depth: GPUTextureView,
    fast: boolean
  ) {
    this.paper();
    const make = (format: GPUTextureFormat, samples = 1) =>
      textures.take(this.device, width, height, format,
        GPUTextureUsage.RENDER_ATTACHMENT | (samples === 1 ? GPUTextureUsage.TEXTURE_BINDING : 0), samples).createView();
    // Reuse skyline and world MSAA storage whenever the sizes match.
    const colour = shared?.colour ?? make('rgba16float', 4);
    const data = shared?.data ?? make('rgba16float', 4);
    const unpainted = make('rgba16float'),
      rawDist = make('rgba16float');
    const drag = make('rgba8unorm'),
      near = make('rg16float');
    const attachments: GPURenderPassColorAttachment[] = [colour, data, make('rgba8unorm', 4), make('rg16float', 4)].map(
      (view, i) => ({ view, resolveTarget: [unpainted, rawDist, drag, near][i], loadOp: 'clear', storeOp: 'discard' })
    );
    const source = this.device.createBindGroup({
      layout: this.resolve.getBindGroupLayout(1),
      entries: [
        { binding: 0, resource: unpainted },
        { binding: 1, resource: near },
        { binding: 2, resource: drag },
        { binding: 3, resource: rawDist },
        { binding: 7, resource: this.dabs },
      ],
    });
    const pigment = fast ? unpainted : make('rgba16float'),
      dist = fast ? rawDist : make('rgba16float'),
      close = fast ? near : make('rg16float');
    const resolved: GPURenderPassColorAttachment[] = [pigment, dist, close].map((view) => ({
      view,
      loadOp: 'clear',
      storeOp: 'store',
    }));
    const group = bind(
      this.device,
      this.layers,
      pigment,
      close,
      drag,
      opaque,
      depth,
      this.brush,
      this.grain,
      this.dabs
    );
    return {
      width,
      height,
      fast,
      dabs: this.dabs,
      dist,
      close,
      unpainted,
      pigment,
      source,
      resolved,
      group,
      attachments,
      depth: make('depth32float', 4),
    };
  }

  prepare() {
    const { field } = this.clouds;
    if (this.field && this.version === field.puffs.version) return this.field.world;
    this.field?.data.destroy();
    this.field?.puffs.destroy();
    this.field?.sea.destroy();
    const data = upload(this.device, field.balls.data, GPUBufferUsage.STORAGE, 'Cloud formations');
    const puffs = volume(this.device, field.puffs),
      sea = volume(this.device, field.sea);
    const balls = this.device.createBindGroup({
      layout: this.contents,
      entries: [
        { binding: 0, resource: { buffer: data } },
        { binding: 1, resource: { buffer: this.directions } },
        { binding: 5, resource: this.brush },
        { binding: 6, resource: this.grain },
        { binding: 7, resource: this.dabs },
        { binding: 8, resource: this.wash },
      ],
    });
    const world = bind(
      this.device,
      this.lighting,
      ...this.samplers,
      this.city,
      this.actors,
      puffs.createView(),
      this.detail.createView(),
      sea.createView()
    );
    this.field = { data, puffs, sea, balls, world };
    this.version = field.puffs.version;
    return world;
  }

  lightAir(encoder: GPUCommandEncoder, frame: GPUBindGroup, lighting: GPUBindGroup) {
    const pass = encoder.beginComputePass({ label: 'Atmospheric lighting' });
    pass.setPipeline(this.airPipeline);
    pass.setBindGroup(0, frame);
    pass.setBindGroup(1, this.airGroup);
    pass.setBindGroup(2, lighting);
    pass.dispatchWorkgroups(14, 9, 32);
    pass.end();
  }

  paint(
    encoder: GPUCommandEncoder,
    target: ReturnType<Clouds['targets']>,
    frame: GPUBindGroup,
    lighting: GPUBindGroup,
    focal: number,
    detailScale: number
  ) {
    const pass = encoder.beginRenderPass({
      label: 'Cloud pigment and coverage',
      colorAttachments: target.attachments,
      depthStencilAttachment: { view: target.depth, depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
    });
    pass.setBindGroup(0, frame);
    pass.setBindGroup(2, lighting);
    const visible = this.clouds.visiblePuffs(focal, detailScale);
    pass.setPipeline(this.cloud[+target.fast]);
    pass.setBindGroup(1, this.field!.balls);
    const ordered = optimized('cloudIndexOrder');
    for (let i = visible.length - 1; i >= 0; i--) {
      const { geo, ids } = visible[i];
      if (!geo.instanceCount) continue;
      const index = geo.index!;
      const lod = (this.lods[i] ??= {
        vertices: ['position', 'edgeA', 'edgeB', 'coarseA', 'coarseB']
          .filter((k) => geo.hasAttribute(k))
          .map((k) => upload(this.device, geo.attributes[k].array, GPUBufferUsage.VERTEX, k)),
        indices: upload(this.device, index.array, GPUBufferUsage.INDEX, 'Cloud indices'),
        ordered: upload(this.device, cacheOrder(index.array as Uint16Array | Uint32Array), GPUBufferUsage.INDEX, 'Cloud indices'),
        ids: buffer(this.device, 'Visible puffs', ids.array.byteLength, GPUBufferUsage.VERTEX),
        version: -1,
      });
      if (lod.version !== ids.version) {
        this.device.queue.writeBuffer(
          lod.ids,
          0,
          ids.array.buffer as ArrayBuffer,
          ids.array.byteOffset,
          geo.instanceCount * 4
        );
        lod.version = ids.version;
      }
      lod.vertices.forEach((v, j) => pass.setVertexBuffer(j, v));
      // Ordinary puffs ignore the curve inputs but the pipeline still needs valid bindings.
      if (lod.vertices.length === 3) {
        pass.setVertexBuffer(3, lod.vertices[1]);
        pass.setVertexBuffer(4, lod.vertices[2]);
      }
      pass.setVertexBuffer(5, lod.ids);
      pass.setIndexBuffer(ordered ? lod.ordered : lod.indices, index.array instanceof Uint32Array ? 'uint32' : 'uint16');
      pass.drawIndexed(index.count, geo.instanceCount);
    }
    pass.end();
    if (target.fast) return;
    const resolve = encoder.beginRenderPass({ label: 'Cloud boundary paint', colorAttachments: target.resolved });
    resolve.setPipeline(this.resolve);
    resolve.setBindGroup(0, frame);
    resolve.setBindGroup(1, target.source);
    resolve.setBindGroup(2, lighting);
    resolve.draw(3);
    resolve.end();
  }

  compose(pass: GPURenderPassEncoder, target: ReturnType<Clouds['targets']>, effectAA: boolean) {
    pass.setBindGroup(1, target.group);
    pass.setPipeline(this.sky[+target.fast][+effectAA]);
    pass.draw(3);
  }
}
