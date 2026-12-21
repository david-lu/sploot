import type { Bindings, Pipeline, Uniforms } from './pipeline';
import type { RadixSort } from './radix';
import { scanBlocks } from './scan';

// A plan per stroke contains a local prefix and a mask of surviving copies.
// Keep the copy number in the low four bits so sparse masks don't renumber
// seeds or change the order in which the dabs are blended.
const code = /* wgsl */ `
@group(0) @binding(0) var<storage,read_write> offsets:array<u32>;
@group(0) @binding(1) var<storage,read> visible:u32;
@group(0) @binding(2) var<storage,read_write> dabCount:u32;
@group(0) @binding(3) var<storage,read_write> work:array<u32>;
@group(0) @binding(4) var<storage,read> plans:array<vec2u>;
@group(0) @binding(5) var<storage,read> order:array<vec2u>;
@group(0) @binding(6) var<storage,read_write> tokens:array<u32>;
@group(0) @binding(7) var<uniform> config:vec4u;
@group(0) @binding(8) var<storage,read_write> ranges:array<vec2u>;
@group(0) @binding(9) var<storage,read_write> args:array<u32>;

${scanBlocks(
  '(visible+255u)/256u',
  'dabCount=s; work[0]=select(0u,blocks,s<=arrayLength(&tokens)); work[1]=1u; work[2]=1u;'
)}

@compute @workgroup_size(256)
fn emit(@builtin(global_invocation_id) id:vec3u) {
  let j=id.x;
  if(j>=visible){return;}
  var dst=offsets[j/256u]+plans[j].x;
  var mask=plans[j].y;
  let index=order[select(j,config.x-1u-j,(config.y&1u)!=0u)].x;
  while(mask!=0u){
    tokens[dst]=(index<<4u)|countTrailingZeros(mask);
    mask&=mask-1u;
    dst++;
  }
}

fn prefixAt(j:u32)->u32 {
  if(j>=visible){return dabCount;}
  return offsets[j/256u]+plans[j].x;
}

@compute @workgroup_size(64)
fn rewrite(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=config.w){return;}
  let i=config.z+id.x;
  // The scene already has fallback packets from layer placement. Independent
  // layers have a single packet and need to initialize it here each frame.
  if(config.z==0u){
    ranges[0]=vec2u(0u,visible);
    args[0]=768u;
    args[1]=(visible*(config.y>>1u)+127u)/128u;
    args[2]=0u; args[3]=0u; args[4]=0u;
  }
  if(dabCount>arrayLength(&tokens)){return;}
  let a=prefixAt(ranges[i].x);
  let b=prefixAt(ranges[i].y);
  // A negative start tells the vertex shader this packet indexes tokens.
  ranges[i]=vec2u(~a,b);
  args[i*5u+1u]=(max(a,b)-a+127u)/128u;
}`;

/** Allocate only for brushes that can produce several dabs per splat. */
export class Dabs {
  readonly packets: GPUBuffer;
  private visible: GPUBuffer;
  private offsets: GPUBuffer;
  private tokens: GPUBuffer;
  private config: GPUBuffer;
  private work: GPUBuffer;
  private owned: GPUBuffer[] = [];
  private steps: { pipeline: GPUComputePipeline; group: GPUBindGroup }[] = [];

  constructor(
    device: GPUDevice,
    private sort: RadixSort,
    order: GPUBuffer,
    ranges: GPUBuffer,
    packets?: GPUBuffer,
    visible?: GPUBuffer
  ) {
    const alloc = (size: number, usage = GPUBufferUsage.STORAGE) => {
      const buffer = device.createBuffer({ size, usage });
      this.owned.push(buffer);
      return buffer;
    };
    const indirect = GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT;
    this.packets = packets ?? alloc(20, indirect);
    this.visible = visible ?? alloc(4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    if (!visible) device.queue.writeBuffer(this.visible, 0, new Uint32Array([sort.count]));
    this.offsets = alloc(Math.ceil(sort.count / 256) * 4);
    this.work = alloc(12, indirect);
    this.config = alloc(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    // Bound extra memory per stream. A full stream switches the entire draw
    // back to fixed copies, without a CPU readback or a partial stroke.
    this.tokens = alloc(Math.min(sort.count * 16 * 4, 16 * 1024 * 1024, device.limits.maxStorageBufferBindingSize));
    const resources = [
      this.offsets, this.visible, alloc(4), this.work, sort.scratch,
      order, this.tokens, this.config, ranges, this.packets,
    ];
    const module = device.createShaderModule({ label: 'brush dabs', code });
    const step = (entryPoint: string, slots: number[]) => {
      const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: slots.map((binding) => ({ binding, resource: { buffer: resources[binding] } })),
      });
      this.steps.push({ pipeline, group });
    };
    step('scanBlocks', [0, 1, 2, 3, 6]);
    step('emit', [0, 1, 4, 5, 6, 7]);
    step('rewrite', [0, 1, 2, 4, 6, 7, 8, 9]);
  }

  run(p: Pipeline, stroke: Uniforms, res: Bindings, first: number, packets: number) {
    const count = Number(stroke.uDrawCount);
    const flags = (Number(stroke.uCopies) << 1) | Number(stroke.uReverse);
    p.device.queue.writeBuffer(this.config, 0, new Uint32Array([count, flags, first, packets]));
    // Sorting is finished, so its spare key buffer can hold the plans.
    p.compute(
      'dabPlan',
      stroke,
      { ...res, visibleCount: this.visible, plans: this.sort.scratch, offsets: this.offsets },
      Math.ceil(count / 256)
    );
    const pass = p.encoder.beginComputePass({ label: 'brush dabs', timestampWrites: p.timer?.stamp('dabs') });
    for (const [i, step] of this.steps.entries()) {
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.group);
      if (i === 1) pass.dispatchWorkgroupsIndirect(this.work, 0);
      else pass.dispatchWorkgroups(i === 0 ? 1 : Math.ceil(packets / 64));
    }
    pass.end();
    res.dabIDs = this.tokens;
  }

  dispose() {
    for (const b of this.owned) b.destroy();
  }
}
