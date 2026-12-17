import type { CloudsEffect } from '../cloudvol';
import { volume } from './textures';
import { bind, buffer, upload } from './device';

interface Lod {
  vertices: GPUBuffer[];
  indices: GPUBuffer;
  ids: GPUBuffer;
  version: number;
}

export class Clouds {
  private readonly lods: Lod[] = [];
  private readonly contents: GPUBindGroupLayout;
  private readonly cloud: GPURenderPipeline;
  private readonly sky: GPURenderPipeline;
  private readonly detail: GPUTexture;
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
    this.contents = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.contents, lighting, fog] });
    const targets: GPUColorTargetState[] = [{ format: 'rgba16float' }];
    const depthStencil: GPUDepthStencilState = {
      format: 'depth32float',
      depthCompare: 'greater-equal',
      depthWriteEnabled: true,
    };
    this.cloud = device.createRenderPipeline({
      label: 'Cloud banks',
      layout,
      vertex: {
        module,
        entryPoint: 'cloudVertex',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] },
          { arrayStride: 16, attributes: [{ shaderLocation: 1, format: 'float32x4', offset: 0 }] },
          { arrayStride: 16, attributes: [{ shaderLocation: 2, format: 'float32x4', offset: 0 }] },
          { arrayStride: 4, stepMode: 'instance', attributes: [{ shaderLocation: 3, format: 'uint32', offset: 0 }] },
        ],
      },
      fragment: { module, entryPoint: 'cloudColour', targets },
      primitive: { cullMode: 'back' },
      multisample: { count: 4, alphaToCoverageEnabled: true },
      depthStencil,
    });
    this.sky = device.createRenderPipeline({
      label: 'Sky and cloud sea',
      layout,
      vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'sky', targets },
      multisample: { count: 4 },
      depthStencil: { ...depthStencil, depthWriteEnabled: false },
    });
    this.detail = volume(device, clouds.field.detail, 4);
    this.samplers = [
      device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' }),
      device.createSampler({
        minFilter: 'linear',
        magFilter: 'linear',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        addressModeW: 'repeat',
      }),
      device.createSampler({ minFilter: 'linear', magFilter: 'linear', compare: 'less-equal' }),
    ];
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
    const balls = bind(this.device, this.contents, { buffer: data });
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

  draw(pass: GPURenderPassEncoder, focal: number) {
    const visible = this.clouds.visiblePuffs(focal);
    pass.setPipeline(this.cloud);
    pass.setBindGroup(1, this.field!.balls);
    for (let i = visible.length - 1; i >= 0; i--) {
      const { geo, ids } = visible[i];
      if (!geo.instanceCount) continue;
      const index = geo.index!;
      const lod = (this.lods[i] ??= {
        vertices: ['position', 'edgeA', 'edgeB'].map((k) =>
          upload(this.device, geo.attributes[k].array, GPUBufferUsage.VERTEX, k)
        ),
        indices: upload(this.device, index.array, GPUBufferUsage.INDEX, 'Cloud indices'),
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
      pass.setVertexBuffer(3, lod.ids);
      pass.setIndexBuffer(lod.indices, index.array instanceof Uint32Array ? 'uint32' : 'uint16');
      pass.drawIndexed(index.count, geo.instanceCount);
    }
    pass.setPipeline(this.sky);
    pass.draw(3);
  }
}
