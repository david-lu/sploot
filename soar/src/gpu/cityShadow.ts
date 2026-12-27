import { shadowSize } from '../mobile';
import type { ShadowTile } from '../shadowTiles';

// depth24plus has no portable byte layout. Read it as the shader sees it.
// A 16-byte header keeps the same pipelines usable for every atlas slot.
const header = 16;
const pipelines = new WeakMap<GPUDevice, { copy: GPUComputePipeline; restore: GPURenderPipeline }>();
function programs(device: GPUDevice) {
  let cached = pipelines.get(device);
  if (cached) return cached;
  const record = 'struct Page { origin: vec2u, side: u32, pad: u32, pixels: array<f32> }';
  const copy = device.createShaderModule({ code: record + `
    @group(0) @binding(0) var source: texture_depth_2d;
    @group(0) @binding(1) var<storage, read_write> page: Page;
    @compute @workgroup_size(8, 8)
    fn copy(@builtin(global_invocation_id) id: vec3u) {
      if any(id.xy >= vec2u(page.side)) { return; }
      page.pixels[id.y * page.side + id.x] = textureLoad(source, page.origin + id.xy, 0);
    }` });
  const restore = device.createShaderModule({ code: record + `
    @group(0) @binding(0) var<storage, read> page: Page;
    @vertex fn triangle(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
      return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
    }
    @fragment fn restore(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 {
      let id = vec2u(p.xy) - page.origin;
      return page.pixels[id.y * page.side + id.x];
    }` });
  cached = {
    copy: device.createComputePipeline({ layout: 'auto', compute: { module: copy } }),
    restore: device.createRenderPipeline({
      layout: 'auto', vertex: { module: restore }, fragment: { module: restore, targets: [] },
      depthStencil: { format: 'depth24plus', depthCompare: 'always', depthWriteEnabled: true },
    }),
  };
  pipelines.set(device, cached);
  return cached;
}

// WebGPU's framebuffer starts at the top. The shared light-space grid
// starts at the bottom, just like the existing WebGL projection.
export function tileTop(tile: ShadowTile) { return shadowSize - tile.y - tile.size; }

function pageBuffer(device: GPUDevice, tile: ShadowTile, data?: Uint8Array) {
  const buffer = device.createBuffer({
    size: header + tile.size ** 2 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, mappedAtCreation: true,
  });
  const view = buffer.getMappedRange();
  new Uint32Array(view, 0, 4).set([tile.x, tileTop(tile), tile.size, 0]);
  if (data) new Uint8Array(view, header).set(data);
  buffer.unmap();
  return buffer;
}

export async function readCityDepth(device: GPUDevice, view: GPUTextureView, tile: ShadowTile) {
  const bytes = tile.size ** 2 * 4;
  const packed = pageBuffer(device, tile);
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const pipeline = programs(device).copy;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass({ label: 'Save city tile' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: view }, { binding: 1, resource: { buffer: packed } },
    ] }));
    pass.dispatchWorkgroups(Math.ceil(tile.size / 8), Math.ceil(tile.size / 8));
    pass.end();
    encoder.copyBufferToBuffer(packed, header, read, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    return new Uint8Array(read.getMappedRange()).slice();
  } finally {
    packed.destroy();
    read.destroy();
  }
}

/** Restore under the same scissor as a fresh bake. Keep the upload
 * alive until the frame encoder has actually been submitted. */
export function restoreCityDepth(device: GPUDevice, pass: GPURenderPassEncoder, tile: ShadowTile, data: Uint8Array) {
  const upload = pageBuffer(device, tile, data);
  const pipeline = programs(device).restore;
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: upload } }] }));
  pass.draw(3);
  return upload;
}
