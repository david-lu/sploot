import type { WebGPUTimer } from './timer';
// Stable stream compaction in draw order. Rejecting a splat here saves four
// invocations of the stroke vertex shader for every copy of its brush.
const code = /* wgsl */ `
struct Params { axis:vec4f, count:u32, parts:u32, copies:u32, flags:u32 }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var strokes:texture_2d<u32>;
@group(0) @binding(2) var<storage,read> order:array<vec2u>;
@group(0) @binding(3) var<storage,read_write> mask:array<u32>;
@group(0) @binding(4) var<storage,read_write> offsets:array<u32>;
@group(0) @binding(5) var<storage,read_write> out:array<vec2u>;
@group(0) @binding(6) var<storage,read_write> total:u32;

var<workgroup> bits:array<atomic<u32>,8>;
@compute @workgroup_size(256)
fn visible(@builtin(local_invocation_index) l:u32,@builtin(global_invocation_id) id:vec3u) {
  if(id.x<p.count){
    let entry=order[id.x];
    let tc=vec2u(entry.x&1023u,entry.x>>10u);
    if(entry.y!=0xffffffffu && unpack2x16float(textureLoad(strokes,tc,0).z).y>0.0){
      atomicOr(&bits[l/32u],1u<<(l&31u));
    }
  }
  workgroupBarrier();
  if(l<8u){mask[id.x/256u*8u+l]=atomicLoad(&bits[l]);}
  if(l==0u){
    var n=0u;
    for(var j=0u;j<8u;j++){n+=countOneBits(atomicLoad(&bits[j]));}
    offsets[id.x/256u]=n;
  }
}
var<workgroup> sums:array<u32,256>;
@compute @workgroup_size(256)
fn scan(@builtin(local_invocation_index) l:u32) {
  let blocks=(p.count+255u)/256u;
  let rows=(blocks+255u)/256u;
  let begin=l*rows;
  let end=min(blocks,begin+rows);
  var n=0u;
  for(var j=begin;j<end;j++){n+=offsets[j];}
  var s=n;
  sums[l]=s;
  for(var k=1u;k<256u;k*=2u){
    workgroupBarrier();
    if(l>=k){s+=sums[l-k];}
    workgroupBarrier();
    sums[l]=s;
  }
  if(l==255u){total=s;}
  s-=n;
  for(var j=begin;j<end;j++){
    let x=offsets[j];
    offsets[j]=s;
    s+=x;
  }
}
@compute @workgroup_size(256)
fn scatter(@builtin(local_invocation_index) l:u32,@builtin(global_invocation_id) id:vec3u) {
  if(l<8u){atomicStore(&bits[l],mask[id.x/256u*8u+l]);}
  workgroupBarrier();
  let word=atomicLoad(&bits[l/32u]);
  let bit=1u<<(l&31u);
  if((word&bit)==0u){return;}
  var rank=countOneBits(word&(bit-1u));
  for(var j=0u;j<l/32u;j++){rank+=countOneBits(atomicLoad(&bits[j]));}
  let base=select(0u,p.count-total,(p.flags&2u)!=0u);
  out[base+offsets[id.x/256u]+rank]=order[id.x];
}`;

export class Compact {
  readonly order: GPUBuffer;
  readonly total: GPUBuffer;
  private mask: GPUBuffer;
  private offsets: GPUBuffer;
  private steps: { pipeline: GPUComputePipeline; group: GPUBindGroup }[] = [];
  private read: GPUBuffer;
  constructor(
    private device: GPUDevice,
    n: number,
    params: GPUBuffer,
    order: GPUBuffer,
    strokes: GPUTextureView
  ) {
    const blocks = Math.ceil(n / 256);
    const module = device.createShaderModule({ label: 'visible strokes', code });
    const alloc = (size: number, usage = GPUBufferUsage.STORAGE) => device.createBuffer({ size, usage });
    this.order = alloc(n * 8);
    this.mask = alloc(blocks * 32);
    this.offsets = alloc(blocks * 4);
    this.total = alloc(4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    this.read = alloc(4, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    const resources = [params, strokes, order, this.mask, this.offsets, this.order, this.total];
    const step = (entryPoint: string, slots: number[]) => {
      const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: slots.map((binding) => {
          const r = resources[binding];
          return { binding, resource: r instanceof GPUBuffer ? { buffer: r } : r };
        }),
      });
      this.steps.push({ pipeline, group });
    };
    step('visible', [0, 1, 2, 3, 4]);
    step('scan', [0, 4, 6]);
    step('scatter', [0, 2, 3, 4, 5, 6]);
  }
  run(e: GPUCommandEncoder, n: number, timer: WebGPUTimer) {
    const pass = e.beginComputePass({ timestampWrites: timer.stamp('visible strokes'), label: 'visible strokes' });
    this.steps.forEach(({ pipeline, group }, i) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(i === 1 ? 1 : Math.ceil(n / 256));
    });
    pass.end();
  }
  async count() {
    const e = this.device.createCommandEncoder();
    e.copyBufferToBuffer(this.total, 0, this.read, 0, 4);
    this.device.queue.submit([e.finish()]);
    await this.read.mapAsync(GPUMapMode.READ);
    const n = new Uint32Array(this.read.getMappedRange())[0];
    this.read.unmap();
    return n;
  }
  dispose() {
    for (const b of [this.order, this.total, this.read, this.mask, this.offsets]) b.destroy();
  }
}
