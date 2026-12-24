import type { WebGPUTimer } from './timer';
import { MAX_LAYER_PARTS } from '../layers';
import type { FrameParams } from '../renderer';

// A sorted part's insertion point can be found independently on the GPU.
// Emit a packet per interval, even empty ones, so JS can interleave triangle
// and stroke commands without ever waiting for the sort or reading it back.
const code = /* wgsl */ `
struct Params {
  axis:vec4f, count:u32, parts:u32, copies:u32, flags:u32,
  depth:array<vec4f,${MAX_LAYER_PARTS / 4}>
}
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var splats:texture_2d<u32>;
@group(0) @binding(2) var<storage,read> order:array<vec2u>;
@group(0) @binding(3) var<storage,read_write> ranges:array<vec2u>;
@group(0) @binding(4) var<storage,read_write> args:array<u32>;
@group(0) @binding(5) var<storage,read> visible:u32;

fn boundary(part:u32)->u32 {
  if(part==0u){return 0u;}
  let depth=p.depth[(part-1u)/4u][(part-1u)%4u];
  var lo=0u; var hi=visible;
  let base=select(0u,p.count-visible,(p.flags&2u)!=0u);
  while(lo<hi){
    let mid=(lo+hi)/2u;
    let key=order[base+mid];
    let tc=vec2u((key.x&1023u)*2u,key.x>>10u);
    let pos=bitcast<vec3f>(textureLoad(splats,tc,0).xyz);
    let back=(p.flags&1u)!=0u && (textureLoad(splats,tc+vec2u(1,0),0).w&0x8000u)!=0u;
    if(key.y!=0xffffffffu && (back || dot(pos,p.axis.xyz)+p.axis.w>depth)){lo=mid+1u;}
    else{hi=mid;}
  }
  return select(lo,visible-lo,(p.flags&2u)!=0u);
}

fn packet(i:u32,a:u32,b:u32,copies:u32) {
  ranges[i]=vec2u(a,b);
  args[i*5u]=768u;
  args[i*5u+1u]=((max(a,b)-a)*copies+127u)/128u;
  args[i*5u+2u]=0u;
  args[i*5u+3u]=i*512u;
  args[i*5u+4u]=0u;
}

@compute @workgroup_size(64)
fn gaussian(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x;
  let ng=select(1u,4u,(p.flags&4u)!=0u);
  if(i>=ng){return;}
  // With a current, unlayered radix order, the high bit of the 31-bit
  // key separates the splats behind the eye. Trim that entire suffix
  // before the Gaussian pass spends four vertex invocations on each.
  var count=p.count;
  if((p.flags&8u)!=0u){
    var lo=0u;
    while(lo<count){
      let mid=(lo+count)/2u;
      if(order[mid].y<0x40000000u){lo=mid+1u;}else{count=mid;}
    }
  }
  let start=select(0u,p.count-count,(p.flags&16u)!=0u);
  packet(i,start+count*i/ng,start+count*(i+1u)/ng,1u);
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x;
  // Resolution intervals have no intervening meshes. Split each interval
  // into the same number of packets so opaque marking stays local to it.
  if((p.flags&32u)!=0u){
    let batches=p.flags>>8u;
    let band=i/batches;
    // Even intervals are the cores. Each odd interval is drawn twice,
    // using the exact same range (including any compacted dab tokens).
    if(band>p.parts){return;}
    let start=boundary(band);
    var end=visible;
    if(band<p.parts){end=boundary(band+1u);}
    let j=i%batches;
    packet(4u+i,start+(end-start)*j/batches,start+(end-start)*(j+1u)/batches,p.copies);
    return;
  }
  if(i<p.parts){packet(4u+i,boundary(i),boundary(i+1u),p.copies);}
  let ns=p.flags>>8u;
  if(i>=p.parts && i<p.parts+ns){
    let a=boundary(p.parts);
    let j=i-p.parts;
    packet(4u+i,a+(visible-a)*j/ns,a+(visible-a)*(j+1u)/ns,p.copies);
  }
}`;

export class Draws {
  readonly params: GPUBuffer;
  private gaussian: GPUComputePipeline;
  private pipeline: GPUComputePipeline;
  readonly ranges: GPUBuffer;
  readonly packets: GPUBuffer;
  readonly indices: GPUBuffer;
  private values = new Float32Array(8 + MAX_LAYER_PARTS);
  private integers = new Uint32Array(this.values.buffer);

  constructor(
    private device: GPUDevice,
    private timer?: WebGPUTimer
  ) {
    const alloc = (size: number, usage: number) => device.createBuffer({ size, usage });
    this.params = alloc(this.values.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.ranges = alloc((MAX_LAYER_PARTS + 12) * 8, GPUBufferUsage.STORAGE);
    this.packets = alloc((MAX_LAYER_PARTS + 12) * 20, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT);
    const module = device.createShaderModule({ label: 'layer placement', code });
    this.gaussian = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'gaussian' } });
    this.pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const indices = new Uint16Array(768);
    for (let i = 0; i < 128; i++)
      indices.set(
        [0, 1, 2, 2, 1, 3].map((x) => i * 4 + x),
        i * 6
      );
    this.indices = alloc(indices.byteLength, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST);
    device.queue.writeBuffer(this.indices, 0, indices);
  }

  prepare(
    encoder: GPUCommandEncoder,
    f: FrameParams,
    count: number,
    copies: number,
    depths: number[],
    layered: boolean,
    reverse: boolean,
    batches: number,
    byResolution: boolean,
    gaussian: { order: GPUBuffer; trim: boolean; reverse: boolean; marks: boolean } | null
  ) {
    const v = f.view;
    this.values.set([-v[2], -v[6], -v[10], -v[14]]);
    const flags =
      +layered |
      (+reverse << 1) |
      (batches << 8) |
      (+byResolution << 5) |
      (gaussian?.marks ? 4 : 0) |
      (gaussian?.trim && !layered ? 8 : 0) |
      (gaussian?.reverse ? 16 : 0);
    this.integers.set([count, depths.length, copies, flags], 4);
    this.values.set(depths, 8);
    this.device.queue.writeBuffer(this.params, 0, this.values);
    if (!gaussian) return;
    const pass = encoder.beginComputePass({ label: 'gaussian ranges', timestampWrites: this.timer?.stamp('ranges') });
    pass.setPipeline(this.gaussian);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.gaussian.getBindGroupLayout(0),
        entries: [this.params, gaussian.order, this.ranges, this.packets].map((buffer, i) => ({
          binding: [0, 2, 3, 4][i],
          resource: { buffer },
        })),
      })
    );
    pass.dispatchWorkgroups(1);
    pass.end();
  }

  strokes(encoder: GPUCommandEncoder, tex: GPUTextureView, order: GPUBuffer, total: GPUBuffer, parts: number) {
    const pass = encoder.beginComputePass({ label: 'indirect ranges', timestampWrites: this.timer?.stamp('ranges') });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [this.params, tex, order, this.ranges, this.packets, total].map((r, binding) => ({
          binding,
          resource: r instanceof GPUBuffer ? { buffer: r } : r,
        })),
      })
    );
    pass.dispatchWorkgroups(Math.ceil((parts + 8) / 64));
    pass.end();
  }

  draw(pass: GPURenderPassEncoder, index: number) {
    pass.setIndexBuffer(this.indices, 'uint16');
    pass.drawIndexedIndirect(this.packets, index * 20);
  }
  dispose() {
    for (const b of [this.params, this.ranges, this.packets, this.indices]) b.destroy();
  }
}
