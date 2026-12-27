import type * as THREE from 'three';
import type { FrameTextures } from './frameTextures';
import type { CloudsEffect } from '../cloudvol';
import { Textures, volume } from './textures';
import { bind, buffer, upload } from '../../engine/device';
import { cacheOrder } from '../../engine/vertexCache';
import { optimized } from '../optimizations';
import { NOISE_WIDTH } from '../puffNoise';
import { NearField } from './nearField';

const FILL_ROW = 32768;
// Fill the puff noise slots that puffNoise.ts handed out this frame, with
// the same two samples cloud.wgsl's puffNoise takes from the volume.
const FILL_NOISE = /* wgsl */ `
struct Ball { centre: vec4f, radii: vec4f, form: vec4f, extent: vec4f }
@group(0) @binding(0) var<storage, read> balls: array<Ball>;
@group(0) @binding(1) var<storage, read> directions: array<vec4f>;
@group(0) @binding(2) var detail: texture_3d<f32>;
@group(0) @binding(3) var repeatLinear: sampler;
@group(0) @binding(4) var<storage, read> tiles: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> noise: array<vec2f>;
@group(0) @binding(6) var<uniform> count: vec4u;
@compute @workgroup_size(64) fn fillPuffNoise(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = group.x+group.y*${FILL_ROW}u;
  if i>=count.x { return; }
  let tile = tiles[i];
  let b = balls[u32(tile.w)];
  let r = max(max(b.radii.x,b.radii.y),b.radii.z);
  let start = u32(tile.y)*${NOISE_WIDTH}u+u32(tile.x);
  for (var k = lane; k < u32(tile.z)*16u; k += 64u) {
    let offset = directions[k].xyz*b.radii.xyz;
    let point = b.centre.xyz+offset;
    let uv = point/(r*1.5+30.)+b.centre.w*7.3;
    let fine = point/(r*.45+14.)+b.centre.w*3.1;
    noise[start+k%16u+k/16u*${NOISE_WIDTH}u] = vec2f(textureSampleLevel(detail,repeatLinear,uv,0).r,textureSampleLevel(detail,repeatLinear,fine,0).r);
  }
}`;

type PuffPass = 'cloudColour' | 'fadeDepth' | 'fadeColour';

interface Lod {
  vertices: GPUBuffer[];
  indices: GPUBuffer;
  /** The same triangles in vertex cache order. */
  ordered: GPUBuffer;
  /** Each listed puff's first noise slot, or -1 to sample the volume. */
  slots: GPUBuffer;
  slotVersion: number;
  ids: GPUBuffer;
  version: number;
}

export class Clouds {
  private readonly lods: Lod[] = [];
  private readonly layers: GPUBindGroupLayout;
  private readonly textures: Textures;
  private readonly contents: GPUBindGroupLayout;
  /** By fast lighting, then by whether the puff noise comes from its slots: each built when first drawn. */
  private readonly pipelines: Record<PuffPass, GPURenderPipeline[][]> = {
    cloudColour: [[], []], fadeDepth: [[], []], fadeColour: [[], []],
  };
  private readonly cloudPipeline: (entry: PuffPass, fastLighting: number, noiseCache: number) => GPURenderPipeline;
  private readonly noise: GPUBuffer;
  private readonly tiles: GPUBuffer;
  private readonly tileCount: GPUBuffer;
  private readonly fillNoise: GPUComputePipeline;
  private fillGroup?: GPUBindGroup;
  private readonly resolve: GPURenderPipeline;
  private readonly nearField: NearField;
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
        // The nearest edge of a near bank (nearField.ts).
        { binding: 8, visibility: fragment, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.nearField = new NearField(device);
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
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        ...[...paper, image(8, '3d')].map((entry) => ({ ...entry, visibility: fragment | GPUShaderStage.VERTEX })),
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.contents, lighting] });
    const targets: GPUColorTargetState[] = [
      { format: 'rgba16float' },
      { format: 'rgba16float' },
      { format: 'rgba8unorm' },
      // Each puff's rim point, then near-layer depth and coverage.
      { format: 'rgba16float' },
    ];
    const depthStencil: GPUDepthStencilState = {
      format: 'depth32float',
      depthCompare: 'greater-equal',
      depthWriteEnabled: true,
    };
    const over: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    // Lay one continuous sample over the resolved bank. The mark buffer's
    // last channel stores drag, which only comes from the bank behind.
    const fadeTargets = targets.map(({ format }, i) => ({
      format, blend: { color: over, alpha: i === 2 ? { ...over, srcFactor: 'zero' as const } : over },
    }));
    const stencil: GPUStencilFaceState = { compare: 'equal', passOp: 'increment-clamp' };
    this.cloudPipeline = (entry, fastLighting, noiseCache) => {
      const bank = entry === 'cloudColour', select = entry === 'fadeDepth';
      return device.createRenderPipeline({
        label: entry,
        layout,
        vertex: {
          module,
          entryPoint: 'cloudVertex',
          constants: { fastLighting, noiseCache },
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 1, format: 'float32x4', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 2, format: 'float32x4', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 3, format: 'float32x4', offset: 0 }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 4, format: 'float32x4', offset: 0 }] },
            { arrayStride: 4, stepMode: 'instance', attributes: [{ shaderLocation: 5, format: 'uint32', offset: 0 }] },
            { arrayStride: 4, stepMode: 'instance', attributes: [{ shaderLocation: 6, format: 'float32', offset: 0 }] },
          ],
        },
        fragment: {
          module, entryPoint: entry, constants: select ? {} : { fastLighting },
          targets: bank ? targets : select ? targets.map(({ format }) => ({ format, writeMask: 0 })) : fadeTargets,
        },
        primitive: { cullMode: 'back' },
        multisample: bank ? { count: 4, alphaToCoverageEnabled: true } : undefined,
        depthStencil: bank ? depthStencil : {
          format: 'depth24plus-stencil8',
          depthCompare: select ? 'greater' : 'greater-equal',
          depthWriteEnabled: select,
          // Equal opacity on two lobes still contributes only once.
          stencilFront: select ? undefined : stencil,
        },
      });
    };
    const noise = clouds.noise;
    this.noise = buffer(device, 'Puff noise slots', NOISE_WIDTH * noise.height * 8, GPUBufferUsage.STORAGE);
    this.tiles = buffer(device, 'Puff noise to fill', noise.tiles.byteLength, GPUBufferUsage.STORAGE);
    this.tileCount = buffer(device, 'Puff noise count', 16, GPUBufferUsage.UNIFORM);
    this.fillNoise = device.createComputePipeline({
      label: 'Puff noise',
      layout: 'auto',
      compute: { module: device.createShaderModule({ label: 'Puff noise', code: FILL_NOISE }), entryPoint: 'fillPuffNoise' },
    });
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
      near = make('rgba16float');
    const attachments: GPURenderPassColorAttachment[] = [colour, data, make('rgba8unorm', 4), make('rgba16float', 4)].map(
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
      close = fast ? near : make('rgba16float');
    const resolved: GPURenderPassColorAttachment[] = [pigment, dist, close].map((view) => ({
      view,
      loadOp: 'clear',
      storeOp: 'store',
    }));
    const fade: GPURenderPassColorAttachment[] = [pigment, dist, drag, close].map((view) => ({
      view, loadOp: 'load', storeOp: 'store',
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
      this.dabs,
      { buffer: this.nearField.prepare(width, height, dist) }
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
      fade,
      fadeDepth: textures.take(this.device, width, height, 'depth24plus-stencil8', GPUTextureUsage.RENDER_ATTACHMENT).createView(),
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
        { binding: 2, resource: { buffer: this.noise } },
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
    this.fillGroup = bind(this.device, this.fillNoise.getBindGroupLayout(0), { buffer: data }, { buffer: this.directions },
      this.detail.createView(), this.samplers[1], { buffer: this.tiles }, { buffer: this.noise }, { buffer: this.tileCount });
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
    const visible = this.clouds.visiblePuffs(focal, detailScale);
    const cached = optimized('cloudNoiseCache');
    if (cached) this.fillSlots(encoder);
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
        slots: buffer(this.device, 'Puff noise offsets', ids.array.byteLength, GPUBufferUsage.VERTEX),
        slotVersion: -1,
      });
      const slots = geo.getAttribute('iNoise') as THREE.BufferAttribute;
      if (cached && lod.slotVersion !== slots.version) {
        const array = slots.array as Float32Array;
        this.device.queue.writeBuffer(lod.slots, 0, array.buffer as ArrayBuffer, array.byteOffset, geo.instanceCount * 4);
        lod.slotVersion = slots.version;
      }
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
    }
    const ordered = optimized('cloudIndexOrder');
    const draw = (pass: GPURenderPassEncoder, entry: PuffPass) => {
      pass.setPipeline((this.pipelines[entry][+target.fast][+cached] ??=
        this.cloudPipeline(entry, +target.fast, +cached)));
      pass.setBindGroup(0, frame);
      pass.setBindGroup(1, this.field!.balls);
      pass.setBindGroup(2, lighting);
      for (let i = visible.length - 1; i >= 0; i--) {
        const { geo } = visible[i];
        const count = entry === 'cloudColour' ? geo.instanceCount : this.clouds.fadeCounts[i];
        if (!count) continue;
        const lod = this.lods[i];
        lod.vertices.forEach((v, j) => pass.setVertexBuffer(j, v));
        // Ordinary puffs ignore the curve inputs but the pipeline still needs valid bindings.
        if (lod.vertices.length === 3) {
          pass.setVertexBuffer(3, lod.vertices[1]);
          pass.setVertexBuffer(4, lod.vertices[2]);
        }
        pass.setVertexBuffer(5, lod.ids);
        pass.setVertexBuffer(6, lod.slots);
        pass.setIndexBuffer(ordered ? lod.ordered : lod.indices, geo.index!.array instanceof Uint32Array ? 'uint32' : 'uint16');
        pass.drawIndexed(geo.index!.count, count);
      }
    };
    const pass = encoder.beginRenderPass({
      label: 'Cloud pigment and coverage',
      colorAttachments: target.attachments,
      depthStencilAttachment: { view: target.depth, depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
    });
    draw(pass, 'cloudColour');
    pass.end();
    if (!target.fast) {
      const resolve = encoder.beginRenderPass({ label: 'Cloud boundary paint', colorAttachments: target.resolved });
      resolve.setPipeline(this.resolve);
      resolve.setBindGroup(0, frame);
      resolve.setBindGroup(1, target.source);
      resolve.setBindGroup(2, lighting);
      resolve.draw(3);
      resolve.end();
    }
    if (this.clouds.fadeCounts.some(Boolean)) {
      const fade = encoder.beginRenderPass({
        label: 'Fly-through opacity and paint',
        colorAttachments: target.fade,
        depthStencilAttachment: {
          view: target.fadeDepth,
          depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard',
          stencilLoadOp: 'clear', stencilClearValue: 0, stencilStoreOp: 'discard',
        },
      });
      draw(fade, 'fadeDepth');
      draw(fade, 'fadeColour');
      fade.end();
    }
    // Find the near banks' edges in the depths compose reads.
    this.nearField.run(encoder);
  }

  /** Sample the noise for the puffs that took a new slot this frame. */
  private fillSlots(encoder: GPUCommandEncoder) {
    // Without the balls there is nothing to sample: hand out no slots.
    if (!this.fillGroup) return;
    const noise = this.clouds.noise;
    const count = noise.collect();
    if (!count) return;
    const tiles = noise.tiles;
    this.device.queue.writeBuffer(this.tiles, 0, tiles.buffer as ArrayBuffer, tiles.byteOffset, count * 16);
    this.device.queue.writeBuffer(this.tileCount, 0, new Uint32Array([count, 0, 0, 0]));
    const pass = encoder.beginComputePass({ label: 'Puff noise' });
    pass.setPipeline(this.fillNoise);
    pass.setBindGroup(0, this.fillGroup);
    pass.dispatchWorkgroups(Math.min(count, FILL_ROW), Math.ceil(count / FILL_ROW));
    pass.end();
  }

  compose(pass: GPURenderPassEncoder, target: ReturnType<Clouds['targets']>, effectAA: boolean) {
    pass.setBindGroup(1, target.group);
    pass.setPipeline(this.sky[+target.fast][+effectAA]);
    pass.draw(3);
  }
}
