import { Matrix4, Vector3, WebGPUCoordinateSystem } from 'three';
import { buildTree } from './bvh';
import { pack, STRIDE, type World, type Camera, type Light, type Style } from './scene';
import common from './common.wgsl?raw';
import transport from './transport.wgsl?raw';
import surface from './surface.wgsl?raw';
import volume from './volume.wgsl?raw';

const SHADOW_RESOLUTION = 2048;
const SWEEPS = 64;
const RAYS = 4; // specialised into the gather pipeline

async function pipelines(device: GPUDevice, format: GPUTextureFormat) {
  const module = device.createShaderModule({
    label: 'Light transport',
    code: [common, transport, surface, volume].join('\n'),
  });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error').map((m) => m.lineNum + ' ' + m.message);
  if (errors.length) throw new Error(errors.join('\n'));
  const depthStencil: GPUDepthStencilState = {
    format: 'depth32float',
    depthCompare: 'less',
    depthWriteEnabled: true,
  };
  const [shadow, inject, bounce, shade, compose] = await Promise.all([
    device.createRenderPipelineAsync({
      label: 'Sun visibility',
      layout: 'auto',
      vertex: { module, entryPoint: 'shadowVertex' },
      depthStencil,
    }),
    device.createComputePipelineAsync({
      label: 'Medium lighting',
      layout: 'auto',
      compute: { module, entryPoint: 'lightVolume' },
    }),
    device.createComputePipelineAsync({
      label: 'Diffuse transport',
      layout: 'auto',
      compute: { module, entryPoint: 'gather', constants: { RAYS } },
    }),
    device.createRenderPipelineAsync({
      label: 'Opaque surfaces',
      layout: 'auto',
      vertex: { module, entryPoint: 'geometry' },
      fragment: { module, entryPoint: 'shade', targets: [{ format: 'rgba16float' }] },
      depthStencil,
    }),
    device.createRenderPipelineAsync({
      label: 'Air and display',
      layout: 'auto',
      vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'composite', targets: [{ format }] },
    }),
  ]);
  return { shadow, inject, bounce, shade, compose };
}

function volumeTexture(
  device: GPUDevice,
  label: string,
  dims: [number, number, number],
  data?: Uint8Array<ArrayBuffer>,
) {
  const texture = device.createTexture({
    label,
    size: dims,
    dimension: '3d',
    format: data ? 'r8unorm' : 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | (data ? GPUTextureUsage.COPY_DST : GPUTextureUsage.STORAGE_BINDING),
  });
  if (data) device.queue.writeTexture({ texture }, data, { bytesPerRow: dims[0], rowsPerImage: dims[1] }, dims);
  return texture;
}
function attachment(device: GPUDevice, label: string, width: number, height: number, format: GPUTextureFormat) {
  return device.createTexture({
    label,
    size: [width, height],
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
}
function upload(
  device: GPUDevice,
  label: string,
  array: Float32Array | Uint32Array,
  usage: number = GPUBufferUsage.STORAGE,
) {
  const buffer = device.createBuffer({ label, size: array.byteLength, usage, mappedAtCreation: true });
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  buffer.unmap();
  return buffer;
}

type Pipelines = Awaited<ReturnType<typeof pipelines>>;

/** A static scene's GPU allocation. Changing the camera, exposure or pigment
 * does not invalidate light. Rebuild the geometry snapshot for geometry edits. */
export class Renderer {
  static async create(
    canvas: HTMLCanvasElement,
    world: World,
    brush: { size: number; data: Uint8Array<ArrayBuffer> },
  ) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('This study requires a WebGPU browser on localhost or HTTPS.');
    const device = await adapter.requestDevice();
    try {
      const context = canvas.getContext('webgpu');
      if (!(context instanceof GPUCanvasContext)) throw new Error('WebGPU canvas unavailable.');
      const format = navigator.gpu.getPreferredCanvasFormat();
      const pipeline = await pipelines(device, format);
      context.configure({ device, format, alphaMode: 'opaque' });
      device.pushErrorScope('validation');
      const renderer = new Renderer(device, context, pipeline, world, brush);
      const error = await device.popErrorScope();
      if (error) throw new Error(error.message);
      return renderer;
    } catch (e) {
      device.destroy();
      throw e;
    }
  }

  private readonly globals: GPUBuffer;
  private readonly frame = new Float32Array(96);
  private readonly shadow: GPUTexture;
  private readonly index: GPUBuffer;
  private readonly light: GPUBuffer[];
  private readonly bindings: GPUBindingResource[];
  private readonly shadowGroup: GPUBindGroup;
  private readonly injectGroup: GPUBindGroup;
  private readonly gatherGroups: GPUBindGroup[];
  private readonly shadeGroups: GPUBindGroup[];
  private composeGroup!: GPUBindGroup;
  private hdr?: GPUTexture;
  private depth?: GPUTexture;
  private readonly centre = new Vector3();
  private readonly radius: number;
  private readonly dims: [number, number, number];
  private readonly count: number;
  private readonly triangles: number;
  private dirty = true;
  private sweep = 0;
  private first = 0;
  private previousLight = '';

  private constructor(
    readonly device: GPUDevice,
    private context: GPUCanvasContext,
    private pipes: Pipelines,
    world: World,
    brush: { size: number; data: Uint8Array<ArrayBuffer> },
  ) {
    const { vertices, indices } = pack(world);
    const { nodes, triangles } = buildTree(vertices, indices);
    this.count = vertices.length / STRIDE;
    this.triangles = indices.length / 3;
    const max = device.limits.maxStorageBufferBindingSize;
    if (world.volume?.dimensions.some((d) => d > device.limits.maxTextureDimension3D)) {
      throw new Error('Density field exceeds the GPU volume limit.');
    }
    if ([vertices, nodes, triangles].some((buf) => buf.byteLength > max))
      throw new Error('Scene exceeds the GPU storage binding limit.');
    const lo = new Vector3().fromArray(nodes),
      hi = new Vector3().fromArray(nodes, 4);
    this.centre.addVectors(lo, hi).multiplyScalar(0.5);
    this.radius = Math.max(0.01, lo.distanceTo(hi) * 0.51);
    this.globals = device.createBuffer({
      label: 'Frame',
      size: this.frame.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.index = upload(device, 'Triangles', triangles, GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX);
    this.light = [0, 1].map((i) =>
      device.createBuffer({
        label: 'Irradiance ' + i,
        size: this.count * 32,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    );
    this.shadow = attachment(device, 'Shadow depth', SHADOW_RESOLUTION, SHADOW_RESOLUTION, 'depth32float');
    const cloud = world.volume;
    this.dims = cloud?.dimensions ?? [1, 1, 1];
    const field = volumeTexture(device, 'Density', this.dims, cloud?.density ?? new Uint8Array(1));
    const lit = volumeTexture(device, 'Lit volume', this.dims);
    const grain = volumeTexture(device, 'Brush', [brush.size, brush.size, brush.size], brush.data);
    this.frame.set(cloud?.origin ?? [0, 0, 0], 72);
    this.frame[75] = cloud?.extinction ?? 0;
    this.frame.set(cloud?.extent ?? [1, 1, 1], 76);
    const filter = { minFilter: 'linear', magFilter: 'linear' } as const;
    this.bindings = [
      { buffer: this.globals },
      { buffer: upload(device, 'Vertices', vertices) },
      { buffer: this.index },
      { buffer: upload(device, 'Tree', nodes) },
      { buffer: this.light[0] },
      { buffer: this.light[1] },
      this.shadow.createView(),
      device.createSampler({ ...filter, compare: 'less-equal' }),
      field.createView(),
      lit.createView(),
      lit.createView(),
      device.createSampler(filter),
      grain.createView(),
      device.createSampler({ ...filter, addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' }),
    ];
    this.shadowGroup = this.group(pipes.shadow, [0, 1]);
    this.injectGroup = this.group(pipes.inject, [0, 6, 7, 8, 9, 11]);
    const transport = [0, 1, 2, 3, 4, 6, 7, 10, 11];
    this.gatherGroups = [0, 1].map((i) => this.group(pipes.bounce, [...transport, 5, 12, 13], i));
    this.shadeGroups = [0, 1].map((i) => this.group(pipes.shade, [...transport, 12, 13], i));
  }

  private group(pipeline: GPURenderPipeline | GPUComputePipeline, slots: number[], parity = 0) {
    return this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: slots.map((binding) => ({
        binding,
        resource: this.bindings[binding === 4 || binding === 5 ? binding ^ parity : binding],
      })),
    });
  }

  private setLight(light: Light, haze: number) {
    const key = JSON.stringify([light, haze]);
    if (key === this.previousLight) return;
    const d = new Vector3(...light.direction).normalize(),
      r = this.radius;
    if (d.lengthSq() === 0) throw new Error('Sun direction cannot be zero.');
    const eye = this.centre.clone().addScaledVector(d, r * 1.5);
    const up = Math.abs(d.y) > 0.99 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const view = new Matrix4().lookAt(eye, this.centre, up).setPosition(eye).invert();
    const projection = new Matrix4().makeOrthographic(-r, r, r, -r, 0, 3 * r, WebGPUCoordinateSystem);
    this.frame.set(projection.multiply(view).elements, 32);
    this.frame.set(d.toArray(), 52);
    this.frame[55] = (2 * r) / SHADOW_RESOLUTION;
    this.frame.set(light.sun, 56);
    this.frame.set(light.horizon, 60);
    this.frame.set(light.zenith, 64);
    this.frame.set(light.ground, 68);
    this.dirty = true;
    this.previousLight = key;
    this.sweep = this.first = 0;
  }

  private drawMeshes(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, group: GPUBindGroup) {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.setIndexBuffer(this.index, 'uint32');
    pass.drawIndexed(this.triangles * 3);
    pass.end();
  }

  /** Cap diffuse work for this frame. No sweep is visible until every
   * vertex has been updated, even if the budget changes mid-sweep. */
  render(camera: Camera, light: Light, style: Style, rayBudget = 102400) {
    const { device, frame, pipes } = this;
    if (!Number.isFinite(rayBudget) || rayBudget < RAYS) throw new Error('Invalid diffuse ray budget.');
    this.setLight(light, style.haze);
    const output = this.context.getCurrentTexture();
    const { width, height } = output;
    if (!this.hdr || !this.depth || this.hdr.width !== width || this.hdr.height !== height) {
      this.hdr?.destroy();
      this.depth?.destroy();
      this.hdr = attachment(device, 'HDR', width, height, 'rgba16float');
      this.depth = attachment(device, 'Depth', width, height, 'depth32float');
      this.bindings[14] = this.hdr.createView();
      this.bindings[15] = this.depth.createView();
      this.composeGroup = this.group(pipes.compose, [0, 10, 11, 12, 13, 14, 15]);
    }
    const count = Math.min(Math.floor(rayBudget / RAYS), this.count - this.first);
    frame.set(camera.projectionView, 0);
    frame.set(camera.inverseProjectionView, 16);
    frame.set(camera.eye, 48);
    frame[51] = style.exposure;
    frame[59] = this.sweep * RAYS;
    frame[63] = style.paint;
    frame[67] = style.haze;
    frame[71] = ['beauty', 'indirect', 'sun', 'transmittance'].indexOf(style.view);
    frame[79] = style.bounce ? 1 : 0;
    frame.set([width, height, this.first, count], 80);
    frame.set(style.cloudShadow, 84);
    frame.set(style.cloudHalfTone, 88);
    frame.set(style.cloudLight, 92);
    device.queue.writeBuffer(this.globals, 0, frame);
    const encoder = device.createCommandEncoder();
    const clearDepth = (texture: GPUTexture): GPURenderPassDepthStencilAttachment => ({
      view: texture.createView(),
      depthClearValue: 1,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    });
    const clearColour = (texture: GPUTexture): GPURenderPassColorAttachment => ({
      view: texture.createView(),
      loadOp: 'clear',
      storeOp: 'store',
    });
    if (this.dirty) {
      for (const buffer of this.light) encoder.clearBuffer(buffer);
      this.drawMeshes(
        encoder.beginRenderPass({
          label: 'Sun depth',
          colorAttachments: [],
          depthStencilAttachment: clearDepth(this.shadow),
        }),
        pipes.shadow,
        this.shadowGroup,
      );
      const pass = encoder.beginComputePass({ label: 'Volume lighting' });
      pass.setPipeline(pipes.inject);
      pass.setBindGroup(0, this.injectGroup);
      pass.dispatchWorkgroups(...(this.dims.map((x) => Math.ceil(x / 4)) as [number, number, number]));
      pass.end();
      this.dirty = false;
    }
    const parity = this.sweep % 2;
    if (this.sweep < SWEEPS) {
      const pass = encoder.beginComputePass({ label: 'Diffuse rays' });
      pass.setPipeline(pipes.bounce);
      pass.setBindGroup(0, this.gatherGroups[parity]);
      pass.dispatchWorkgroups(Math.ceil(count / 64));
      pass.end();
      this.first += count;
      if (this.first === this.count) {
        this.first = 0;
        this.sweep++;
      }
    }
    this.drawMeshes(
      encoder.beginRenderPass({
        label: 'Surfaces',
        colorAttachments: [clearColour(this.hdr)],
        depthStencilAttachment: clearDepth(this.depth),
      }),
      pipes.shade,
      this.shadeGroups[parity],
    );
    const pass = encoder.beginRenderPass({ label: 'Volume and grade', colorAttachments: [clearColour(output)] });
    pass.setPipeline(pipes.compose);
    pass.setBindGroup(0, this.composeGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  get stats() {
    return {
      vertices: this.count,
      triangles: this.triangles,
      samples: this.sweep * RAYS,
      maxSamples: SWEEPS * RAYS,
      converged: this.sweep === SWEEPS,
    };
  }

  dispose() {
    this.context.unconfigure();
    this.device.destroy();
  }
}
