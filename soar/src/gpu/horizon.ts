import type * as THREE from 'three';
import type { Skyline } from '../skyline';
import { bind, upload } from '../../engine/device';

interface HorizonTarget {
  ridge: GPUTextureView;
  ridgeDepth: GPUTextureView;
  layer: GPUTextureView;
}

function facades(device: GPUDevice, texture?: THREE.DataArrayTexture) {
  const { width, height, depth, data } = texture?.image ?? { width: 1, height: 1, depth: 1, data: new Uint8Array(4) };
  const mipLevelCount = 1 + Math.floor(Math.log2(Math.max(width, height)));
  const atlas = device.createTexture({
    size: [width, height, depth],
    format: 'rgba8unorm',
    mipLevelCount,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  let pixels = data as Uint8Array<ArrayBuffer>;
  let w = width,
    h = height;
  for (let level = 0; level < mipLevelCount; level++) {
    device.queue.writeTexture({ texture: atlas, mipLevel: level }, pixels, { bytesPerRow: w * 4, rowsPerImage: h }, [
      w,
      h,
      depth,
    ]);
    if (level === mipLevelCount - 1) break;
    const x = Math.max(1, w >> 1),
      y = Math.max(1, h >> 1);
    const small = new Uint8Array(x * y * depth * 4);
    const dx = w > 1 ? 4 : 0,
      dy = h > 1 ? 4 * w : 0;
    let out = 0;
    for (let z = 0; z < depth; z++)
      for (let j = 0; j < y; j++)
        for (let i = 0; i < x; i++) {
          const texel = 4 * ((z * h + 2 * j) * w + 2 * i);
          for (let k = texel; k < texel + 4; k++) {
            small[out++] = (pixels[k] + pixels[k + dx] + pixels[k + dy] + pixels[k + dy + dx] + 2) >> 2;
          }
        }
    pixels = small;
    w = x;
    h = y;
  }
  return atlas;
}

interface Batch {
  indices: GPUBuffer;
  count: number;
  vertices: GPUBuffer[];
  instances: number;
}

// Both backends use the same layout, puff scatter, building stacks and wall profiles.
export class Horizon {
  private readonly towers: GPURenderPipeline;
  private readonly banks: GPURenderPipeline;
  private readonly layout: GPUBindGroupLayout;
  private group?: GPUBindGroup;
  private clouds?: Batch;
  private city?: Batch;
  private atlas?: GPUTexture;

  constructor(
    private device: GPUDevice,
    code: string,
    frame: GPUBindGroupLayout,
    lighting: GPUBindGroupLayout,
    private plaster: GPUTextureView
  ) {
    const module = device.createShaderModule({ label: 'Skyline', code });
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: '2d-array' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.layout, lighting] });
    function pipeline(name: string, buffers: GPUVertexBufferLayout[]) {
      return device.createRenderPipeline({
        label: 'Distant ' + name,
        layout,
        vertex: { module, entryPoint: name + 'Vertex', buffers },
        fragment: { module, entryPoint: name + 'Colour', targets: [{ format: 'rgba16float' }] },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        primitive: { cullMode: 'back' },
        multisample: { count: 4, alphaToCoverageEnabled: name === 'tower' },
      });
    }
    const attr = (shaderLocation: number, width: 2 | 3 | 4, instance = false): GPUVertexBufferLayout => ({
      arrayStride: width * 4,
      stepMode: instance ? 'instance' : 'vertex',
      attributes: [{ shaderLocation, format: ('float32x' + width) as GPUVertexFormat, offset: 0 }],
    });
    this.banks = pipeline('bank', [attr(0, 3), attr(1, 3, true), attr(2, 3, true), attr(3, 2, true)]);
    this.towers = pipeline('tower', [
      attr(0, 3),
      attr(1, 3),
      attr(2, 4, true),
      {
        arrayStride: 64,
        stepMode: 'instance',
        attributes: [0, 1, 2, 3].map((i) => ({ shaderLocation: i + 3, format: 'float32x4', offset: 16 * i })),
      },
    ]);
  }

  private batch(geometry: THREE.BufferGeometry, attributes: string[], instances: number): Batch {
    const index = geometry.index!;
    return {
      indices: upload(this.device, index.array, GPUBufferUsage.INDEX, 'Skyline indices'),
      count: index.count,
      instances,
      vertices: attributes.map((k) => upload(this.device, geometry.attributes[k].array, GPUBufferUsage.VERTEX, k)),
    };
  }

  render(
    encoder: GPUCommandEncoder,
    source: Skyline,
    target: HorizonTarget,
    frame: GPUBindGroup,
    lighting: GPUBindGroup
  ) {
    this.clouds ??= this.batch(source.banks, ['position', 'centre', 'extent', 'form'], source.banks.instanceCount);
    const towers = source.towers;
    if (!this.group || (towers && !this.city)) {
      this.atlas?.destroy();
      this.atlas = facades(this.device, towers?.material.uniforms.tFacades.value);
      this.group = bind(this.device, this.layout, this.atlas.createView({ dimension: '2d-array' }), this.plaster);
      if (towers) {
        this.city = this.batch(towers.geometry, ['position', 'normal', 'profile'], towers.count);
        this.city.vertices.push(
          upload(this.device, towers.instanceMatrix.array, GPUBufferUsage.VERTEX, 'Skyline transforms')
        );
      }
    }
    const pass = encoder.beginRenderPass({
      label: 'Skyline coverage and light',
      colorAttachments: [{ view: target.ridge, resolveTarget: target.layer, loadOp: 'clear', storeOp: 'discard' }],
      depthStencilAttachment: {
        view: target.ridgeDepth,
        depthLoadOp: 'clear',
        depthClearValue: 1,
        depthStoreOp: 'discard',
      },
    });
    pass.setBindGroup(0, frame);
    pass.setBindGroup(1, this.group);
    pass.setBindGroup(2, lighting);
    function draw(batch: Batch, pipeline: GPURenderPipeline) {
      pass.setPipeline(pipeline);
      batch.vertices.forEach((vertex, i) => pass.setVertexBuffer(i, vertex));
      pass.setIndexBuffer(batch.indices, 'uint16');
      pass.drawIndexed(batch.count, batch.instances);
    }
    draw(this.clouds, this.banks);
    if (this.city) draw(this.city, this.towers);
    pass.end();
  }
}
