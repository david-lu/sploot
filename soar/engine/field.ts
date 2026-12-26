import * as T from 'three';
import { bind, buffer, upload } from './device';
import { compileModels, placeModels, type Model } from './instances';
import { optimized } from '../src/optimizations';

// Six vec4s per probe. Keep the grid and record stride in sync with field.wgsl.
const probeCount = 12 * 8 * 12;
const bytes = probeCount * 96;
const storage = GPUBufferUsage.STORAGE;

/** The world-space field is shared by opaque, skinned and translucent
 * materials. A compute pass reads last frame's field, then publishes the
 * complete new field before any of the surface passes read it. */
export class LightField {
  readonly layout: GPUBindGroupLayout;
  private readonly computeLayout: GPUBindGroupLayout;
  private input!: GPUBindGroup;
  readonly history: GPUBuffer;
  private readonly output: GPUBuffer;
  private readonly destination: GPUBindGroup;
  private readonly destinationLayout: GPUBindGroupLayout;
  private readonly empty: GPUBuffer;
  private geometry: GPUBuffer[] = [];
  private models: ReturnType<typeof compileModels>['parts'] = [];
  private streaming: { mesh: T.InstancedMesh; transforms: T.Matrix4[] }[] = [];
  private pipeline!: GPUComputePipeline;
  private tick = 0;
  private dirty = false;
  private placed = -Infinity;
  private readonly moving = new Set<Model>();
  private instanceCount = 0;
  private triangleCount = 0;
  enabled = true;

  constructor(private device: GPUDevice) {
    const makeLayout = (read: number) => device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE | GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      ...Array.from({ length: 6 }, (_, i) => ({
        binding: i+1, visibility: read, buffer: { type: 'read-only-storage' as const },
      })),
    ] });
    // Keep the storage slots available to the game’s other compute passes.
    this.layout = makeLayout(GPUShaderStage.FRAGMENT);
    this.computeLayout = makeLayout(GPUShaderStage.COMPUTE);
    this.empty = buffer(device, 'Empty geometry', 96, storage);
    this.history = buffer(device, 'Indirect light', bytes, storage | GPUBufferUsage.COPY_SRC);
    this.output = buffer(device, 'New indirect light', bytes, storage | GPUBufferUsage.COPY_SRC);
    this.destinationLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ] });
    this.destination = bind(device, this.destinationLayout, { buffer: this.output });
  }

  prepare(module: GPUShaderModule, lighting: GPUBindGroupLayout) {
    this.pipeline = this.device.createComputePipeline({
      label: 'World-space diffuse transport',
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.computeLayout, this.destinationLayout, lighting] }),
      compute: { module, entryPoint: 'updateProbes' },
    });
  }

  group(frame: GPUBuffer, main = false) {
    const make = (layout: GPUBindGroupLayout) => bind(this.device, layout, { buffer: frame }, { buffer: this.history },
      ...Array.from({ length: 5 }, (_, i) => ({ buffer: this.geometry[i] ?? this.empty })));
    if (main) this.input = make(this.computeLayout);
    return make(this.layout);
  }

  setScene(models: Model[], streams: readonly T.InstancedMesh[] = []) {
    this.streaming = streams.map(mesh => ({ mesh, transforms: [] }));
    this.moving.clear();
    for (const stream of this.streaming) this.moving.add(stream);
    const scene = compileModels([...models, ...this.streaming]);
    this.models = scene.parts;
    this.triangleCount = scene.triangles.length / 3;
    const capacity = models.reduce((n, model) => n + model.transforms.length, 0)
      + streams.reduce((n, mesh) => n + mesh.instanceMatrix.count, 0);
    for (const b of this.geometry) b.destroy();
    this.geometry = [];
    this.instanceCount = 0;
    this.tick = 0;
    if (!capacity) return;
    this.geometry = [
      upload(this.device, scene.vertices, storage, 'Ray vertices'),
      upload(this.device, scene.triangles, storage, 'Ray indices'),
      upload(this.device, scene.nodes, storage, 'Model BVHs'),
      buffer(this.device, 'Instance BVH', 64 * capacity, storage),
      buffer(this.device, 'Inverse transforms', 80 * capacity, storage),
    ];
    this.dirty = true;
  }

  invalidateInstances() {
    this.dirty = true;
  }

  updateInstances() {
    if (!this.dirty || !this.geometry.length) return;
    // Props streaming in and out change the tree several times a second in
    // flight, and the bounce light builds up over frames anyway. Rebuild at
    // most every quarter second (Debug → Optimizations).
    const now = performance.now();
    if (optimized('lightFieldThrottle') && now - this.placed < 250) return;
    this.placed = now;
    this.dirty = false;
    for (const { mesh, transforms } of this.streaming) {
      transforms.length = mesh.count;
      for (let i = 0; i < mesh.count; i++) {
        const m = transforms[i] ??= new T.Matrix4();
        mesh.getMatrixAt(i, m);
        m.premultiply(mesh.matrixWorld);
      }
    }
    const top = placeModels(this.models, optimized('lightFieldFrozen') ? (model) => !this.moving.has(model) : undefined);
    this.instanceCount = top ? top.instances.length / 20 : 0;
    if (!top) return;
    this.device.queue.writeBuffer(this.geometry[3], 0, top.nodes);
    this.device.queue.writeBuffer(this.geometry[4], 0, top.instances);
  }

  get sampleIndex() { return this.tick % 4096; }
  get active() { return this.enabled && this.instanceCount > 0; }
  get stats() {
    return { instances: this.instanceCount, triangles: this.triangleCount, probes: probeCount, updates: this.tick };
  }

  parameters(rays: number) {
    return [this.active ? 1 : 0, rays, 3, 36] as const;
  }

  gather(encoder: GPUCommandEncoder, lighting: GPUBindGroup) {
    if (!this.active) return;
    if (this.tick === 0) encoder.clearBuffer(this.history);
    const pass = encoder.beginComputePass({ label: 'Trace diffuse light' });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.input);
    pass.setBindGroup(1, this.destination);
    pass.setBindGroup(2, lighting);
    pass.dispatchWorkgroups(probeCount / 64);
    pass.end();
    encoder.copyBufferToBuffer(this.output, 0, this.history, 0, bytes);
    this.tick++;
  }
}
