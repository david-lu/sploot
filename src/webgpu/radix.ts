import { scanBlocks } from './scan';
import type { WebGPUTimer } from './timer';
/**
 * Stable LSD sort of (index, key) on the GPU. Each digit has a histogram,
 * an exclusive scan of the workgroup totals, and a stable scatter. Dispatch
 * boundaries are the only global barriers. No padding to a power of two.
 */
export type SortLayers = { center: [number, number, number]; coreRadius: number } | null;

const subgroupScatter = /* wgsl */ `
var<workgroup> binOffsets:array<atomic<u32>,2048>;
@compute @workgroup_size(256)
fn scatter(@builtin(workgroup_id) g:vec3u, @builtin(subgroup_id) sg:u32,
           @builtin(subgroup_invocation_id) lane:u32) {
  // Construct a logical index. WGSL makes no promise about how the
  // implementation maps local_invocation_index to subgroups.
  let l=sg*32u+lane;
  let begin=g.x*2048u+sg*256u+lane;
  var keys:array<vec2u,8>;
  var ranks:array<u32,8>;
  var bins:array<u32,8>;
  for(var j=0u;j<8u;j++) {
    let i=begin+j*32u;
    let pair=src[min(i,live.x-1u)];
    let bin=digit(pair.y);
    var mask=0xffffffffu;
    for(var bit=1u;bit<256u;bit<<=1u) {
      let one=(bin&bit)!=0u;
      let bits=subgroupBallot(one).x;
      mask&=select(~bits,bits,one);
    }
    let first=countTrailingZeros(mask);
    var base=0u;
    if(lane==first) { base=atomicAdd(&binOffsets[sg*256u+bin],countOneBits(mask)); }
    ranks[j]=subgroupShuffle(base,first)+countOneBits(mask&((1u<<lane)-1u));
    keys[j]=pair;
    bins[j]=bin;
  }
  workgroupBarrier();
  var pos=hist[l*NG+g.x];
  for(var j=0u;j<8u;j++) {
    let id=j*256u+l;
    let size=atomicLoad(&binOffsets[id]);
    atomicStore(&binOffsets[id],pos);
    pos+=size;
  }
  workgroupBarrier();
  for(var j=0u;j<8u;j++) {
    if(begin+j*32u<live.x) { dst[atomicLoad(&binOffsets[sg*256u+bins[j]])+ranks[j]]=keys[j]; }
  }
}`;

// Without subgroup ballots, build 256-bit membership masks per digit.
// Popcount over preceding lanes gives the same stable rank.
const portableScatter = /* wgsl */ `
var<workgroup> masks:array<atomic<u32>,128>;
@compute @workgroup_size(256)
fn scatter(@builtin(local_invocation_index) l:u32,@builtin(workgroup_id) g:vec3u) {
  let i=g.x*256u+l;
  let pair=src[min(i,live.x-1u)];
  let bin=digit(pair.y);
  let bit=1u<<(l&31u);
  let word=l/32u;
  let start=bin*8u;
  atomicOr(&masks[start+word],bit);
  workgroupBarrier();
  var rank=countOneBits(atomicLoad(&masks[start+word])&(bit-1u));
  for(var j=0u;j<word;j++) {rank+=countOneBits(atomicLoad(&masks[start+j]));}
  if(i<live.x){dst[hist[bin*NG+g.x]+rank]=pair;}
}`;

function shader(n: number, groups: number, fast: boolean) {
  return /* wgsl */ `
${fast ? 'enable subgroups; requires subgroup_id;' : ''}
const N=${n}u;
const NG=${groups}u;
const BITS=${fast ? 8 : 4}u;
const BINS=1u<<BITS;
const PER_THREAD=${fast ? 8 : 1}u;
const ROWS=${Math.ceil(groups / 256)}u;
struct View { axis:vec4f, near:f32, layered:f32 }
@group(0) @binding(0) var splats:texture_2d<u32>;
@group(0) @binding(1) var<uniform> camera:View;
@group(0) @binding(2) var<storage,read> src:array<vec2u>;
@group(0) @binding(3) var<storage,read_write> dst:array<vec2u>;
@group(0) @binding(4) var<storage,read_write> hist:array<u32>;
@group(0) @binding(5) var<storage,read_write> sums:array<atomic<u32>>;
@group(0) @binding(6) var<uniform> stepNo:u32;
@group(0) @binding(7) var<storage,read> live:vec2u;
fn digit(key:u32)->u32 {return (key>>(stepNo*BITS))&(BINS-1u);}

fn depthKey(i:u32) -> u32 {
  let tc=vec2u((i&1023u)<<1u,i>>10u);
  let xyz=bitcast<vec3f>(textureLoad(splats,tc,0).xyz);
  let z=dot(xyz,camera.axis.xyz)+camera.axis.w;
  let b=bitcast<u32>(z);
  let m=select(b|0x80000000u,~b,(b&0x80000000u)!=0u);
  var key=~m>>1u;
  if(camera.layered>0.0){
    let back=(textureLoad(splats,tc+vec2u(1,0),0).w&0x8000u)!=0u;
    if(!back){key=min(key|0x80000000u,0xfffffffeu);}
    else if(z<camera.near){key=0xffffffffu;}
  }
  return key;
}

@compute @workgroup_size(256)
fn depth(@builtin(global_invocation_id) id:vec3u) {
  if(id.x<N){dst[id.x]=vec2u(id.x,depthKey(id.x));}
}

// The eye plane partitions the unlayered depth keys. Reuse the radix
// scratch pair for the local rank and key, and histogram space for offsets.
@group(0) @binding(8) var<storage,read_write> offsets:array<u32>;
@group(0) @binding(9) var<storage,read_write> limits:vec2u;
@group(0) @binding(10) var<storage,read_write> dispatch:array<u32>;
var<workgroup> words:array<atomic<u32>,8>;
@compute @workgroup_size(256)
fn candidates(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) l:u32) {
  let i=id.x;
  let bit=1u<<(l%32u);
  var key=0xffffffffu;
  if(i<N){key=depthKey(i);}
  if(key<0x40000000u){atomicOr(&words[l/32u],bit);}
  workgroupBarrier();
  var rank=countOneBits(atomicLoad(&words[l/32u])&(bit-1u));
  for(var j=0u;j<l/32u;j++){rank+=countOneBits(atomicLoad(&words[j]));}
  if(i<N){dst[i]=vec2u(rank,key);}
  if(l==255u){offsets[i/256u]=rank+u32(key<0x40000000u);}
}
${scanBlocks('(N+255u)/256u', `
    let span=256u*PER_THREAD;
    let groups=(s+span-1u)/span;
    limits=vec2u(s,groups);
    dispatch[0]=groups;dispatch[1]=1u;dispatch[2]=1u;
    dispatch[3]=(s+255u)/256u;dispatch[4]=1u;dispatch[5]=1u;
`)}
@compute @workgroup_size(256)
fn packCandidates(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  if(i>=N){return;}
  let pair=src[i];
  if(pair.y<0x40000000u){dst[offsets[i/256u]+pair.x]=vec2u(i,pair.y);}
}

var<workgroup> count:array<atomic<u32>,BINS>;
@compute @workgroup_size(256)
fn histogram(@builtin(local_invocation_index) l:u32,@builtin(workgroup_id) g:vec3u) {
  for(var j=0u;j<PER_THREAD;j++){
    let i=(g.x*PER_THREAD+j)*256u+l;
    if(i<live.x){atomicAdd(&count[digit(src[i].y)],1u);}
  }
  workgroupBarrier();
  if(l<BINS){
    let total=atomicLoad(&count[l]);
    hist[l*NG+g.x]=total;
    if(total>0u){atomicAdd(&sums[stepNo*BINS+l],total);}
  }
}

var<workgroup> prefix:array<vec2u,256>;
@compute @workgroup_size(256)
fn scan(@builtin(local_invocation_index) l:u32,@builtin(workgroup_id) g:vec3u) {
  let start=l*ROWS;
  var total=0u;
  var local:array<u32,ROWS>;
  for(var j=0u;j<ROWS;j++) {
    local[j]=total;
    if(start+j<live.y){total+=hist[g.x*NG+start+j];}
  }
  var before=0u;
  if(l<g.x){before=atomicLoad(&sums[stepNo*BINS+l]);}
  var p=vec2u(total,before);
  prefix[l]=p;
  for(var s=1u;s<256u;s*=2u) {
    workgroupBarrier();
    if(l>=s){p+=prefix[l-s];}
    workgroupBarrier();
    prefix[l]=p;
  }
  workgroupBarrier();
  let base=p.x-total+prefix[255].y;
  for(var j=0u;j<ROWS;j++) {
    if(start+j<live.y){hist[g.x*NG+start+j]=base+local[j];}
  }
}
${fast ? subgroupScatter : portableScatter}`;
}

export class RadixSort {
  readonly order: GPUBuffer;
  readonly live: GPUBuffer;
  readonly scratch: GPUBuffer;
  readonly indirect: GPUBuffer;
  culled = false;
  private cullSteps: RadixSort['steps'] = [];
  private buffers: GPUBuffer[] = [];
  private camera: GPUBuffer;
  private steps: { pipeline: GPUComputePipeline; group: GPUBindGroup; count: number }[] = [];
  private sums: GPUBuffer;
  private full: Uint32Array<ArrayBuffer>;
  constructor(
    private device: GPUDevice,
    readonly count: number,
    texture: GPUTextureView,
    fast: boolean,
    allowCull = false
  ) {
    const buffer = (size: number, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST) => {
      const b = device.createBuffer({ size, usage });
      this.buffers.push(b);
      return b;
    };
    const groups = Math.ceil(count / (fast ? 2048 : 256)),
      bins = fast ? 256 : 16;
    const module = device.createShaderModule({ label: 'sploot radix', code: shader(count, groups, fast) });
    const kernels = new Map<string, GPUComputePipeline>();
    const step = (entryPoint: string, count: number, resources: Record<number, GPUTextureView | GPUBuffer>) => {
      let pipeline = kernels.get(entryPoint);
      if (!pipeline) {
        pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
        kernels.set(entryPoint, pipeline);
      }
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: Object.entries(resources).map(([k, v]) => ({
          binding: +k,
          resource: v instanceof GPUBuffer ? { buffer: v } : v,
        })),
      });
      this.steps.push({ pipeline, group, count });
    };
    const usage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    this.camera = buffer(32, usage);
    this.order = buffer(count * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    this.live = buffer(8);
    this.indirect = buffer(24, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT);
    this.full = new Uint32Array([count, groups]);
    device.queue.writeBuffer(this.live, 0, this.full);
    const aux = (this.scratch = buffer(count * 8)),
      hist = buffer(groups * bins * 4);
    const sums = (this.sums = buffer(4 * bins * (fast ? 4 : 8)));
    const blocks = Math.ceil(count / 256);
    if (allowCull && count >= 65536) {
      step('candidates', blocks, { 0: texture, 1: this.camera, 3: aux, 8: hist });
      step('scanBlocks', 1, { 8: hist, 9: this.live, 10: this.indirect });
      step('packCandidates', blocks, { 2: aux, 3: this.order, 8: hist });
      this.cullSteps = this.steps.splice(0);
    }
    step('depth', blocks, { 0: texture, 1: this.camera, 3: this.order });
    for (let i = 0; i < (fast ? 4 : 8); i++) {
      const digit = buffer(4, usage);
      device.queue.writeBuffer(digit, 0, new Uint32Array([i]));
      const src = i % 2 ? aux : this.order,
        dst = i % 2 ? this.order : aux;
      step('histogram', groups, { 2: src, 4: hist, 5: sums, 6: digit, 7: this.live });
      step('scan', bins, { 4: hist, 5: sums, 6: digit, 7: this.live });
      step('scatter', groups, { 2: src, 3: dst, 4: hist, 6: digit, 7: this.live });
    }
  }
  /** A layer can alternate packed textures without rebuilding the sort. */
  setTexture(texture: GPUTextureView) {
    const first = this.steps[0];
    first.group = this.device.createBindGroup({
      layout: first.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: texture },
        { binding: 1, resource: { buffer: this.camera } },
        { binding: 3, resource: { buffer: this.order } },
      ],
    });
  }
  restoreCount() {
    if (this.culled) this.device.queue.writeBuffer(this.live, 0, this.full);
    this.culled = false;
  }
  sort(encoder: GPUCommandEncoder, v: Float32Array, layers: SortLayers, timer?: WebGPUTimer, cull = true) {
    const c = layers?.center;
    const near = c ? -v[2] * c[0] - v[6] * c[1] - v[10] * c[2] - v[14] - layers!.coreRadius : 0;
    this.device.queue.writeBuffer(this.camera, 0, new Float32Array([-v[2], -v[6], -v[10], -v[14], near, +!!layers]));
    encoder.clearBuffer(this.sums);
    if (cull && !layers && this.cullSteps.length) {
      this.culled = true;
      const pre = encoder.beginComputePass({ label: 'eye cull', timestampWrites: timer?.stamp('eye cull') });
      for (const step of this.cullSteps) {
        pre.setPipeline(step.pipeline);
        pre.setBindGroup(0, step.group);
        pre.dispatchWorkgroups(step.count);
      }
      pre.end();
    } else this.restoreCount();
    const pass = encoder.beginComputePass({ label: 'radix sort', timestampWrites: timer?.stamp('sort') });
    for (let i = this.culled ? 1 : 0; i < this.steps.length; ++i) {
      const step = this.steps[i];
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.group);
      // Each digit has an indirect histogram, one scan per bin, and an indirect scatter.
      if (this.culled && (i - 1) % 3 !== 1) pass.dispatchWorkgroupsIndirect(this.indirect, 0);
      else pass.dispatchWorkgroups(step.count);
    }
    pass.end();
  }
  dispose() {
    for (const b of this.buffers) b.destroy();
  }
}
