import { shadowSize } from '../mobile';
import { saveShadow } from '../shadowCache';

// depth24plus has no portable byte layout. Sample it as the shader sees it,
// keeping every depth value and the clear pixels. Both transfers run once.
const bytes = shadowSize * shadowSize * 4;

export async function saveCityDepth(device: GPUDevice, view: GPUTextureView, key: string) {
  const packed = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const module = device.createShaderModule({ code: `
      @group(0) @binding(0) var source: texture_depth_2d;
      @group(0) @binding(1) var<storage, read_write> pixels: array<f32>;
      @compute @workgroup_size(8, 8)
      fn copy(@builtin(global_invocation_id) id: vec3u) {
        pixels[id.y * ${shadowSize}u + id.x] = textureLoad(source, vec2i(id.xy), 0);
      }` });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass({ label: 'Save city depth' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: view }, { binding: 1, resource: { buffer: packed } },
    ] }));
    pass.dispatchWorkgroups(shadowSize / 8, shadowSize / 8);
    pass.end();
    encoder.copyBufferToBuffer(packed, 0, read, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    void saveShadow('city', key, new Uint8Array(read.getMappedRange()).slice());
  } catch {
    // A lost device or a cancelled readback leaves the next load uncached.
  } finally {
    packed.destroy();
    read.destroy();
  }
}

/** Submit ahead of the first frame so all consumers use the restored
 * depth array, even if that frame also draws the two live layers. */
export function restoreCityDepth(device: GPUDevice, view: GPUTextureView, data: Uint8Array<ArrayBuffer>) {
  const upload = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true });
  try {
    new Uint8Array(upload.getMappedRange()).set(data);
    upload.unmap();
    const module = device.createShaderModule({ code: `
      @group(0) @binding(0) var<storage, read> pixels: array<f32>;
      @vertex fn triangle(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
        return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
      }
      @fragment fn restore(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 {
        return pixels[u32(p.y) * ${shadowSize}u + u32(p.x)];
      }` });
    const pipeline = device.createRenderPipeline({
      layout: 'auto', vertex: { module }, fragment: { module, targets: [] },
      depthStencil: { format: 'depth24plus', depthCompare: 'always', depthWriteEnabled: true },
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      label: 'Restore city depth', colorAttachments: [],
      depthStencilAttachment: { view, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' },
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: upload } }] }));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  } finally {
    upload.destroy();
  }
}
