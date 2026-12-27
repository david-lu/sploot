import { buffer } from '../../engine/device';

/**
 * The nearest edge of a near bank, for every pixel. A near bank's rim reaches
 * far over the sky beside it. Searching for that edge from each pixel with a
 * few taps a long way out flips as the view moves a pixel, and the rim then
 * flickers. Instead mark the edges once at half resolution and flood the
 * nearest one outward (jump flooding: Rong and Tan 2006). Every pixel then
 * knows exactly where the nearest edge is and how far, and that changes
 * smoothly as the camera moves.
 *
 * The edge is placed to a fraction of a pixel, where the bank's coverage
 * crosses one half, so it slides smoothly as the view moves instead of
 * stepping from cell to cell.
 *
 * The buffer is an array of vec2f: the full-resolution width and height, the
 * half-resolution width and height, then one entry per cell: the nearest
 * edge point in full-resolution pixels, or (-1, -1). Read it in
 * composite.wgsl (nearEdge).
 */
// Match RIM_DISTANCE in cloud.wgsl: nearer than this a rim grows.
const RIM_DISTANCE = 400;

const SHADER = /* wgsl */ `
@group(0) @binding(0) var<uniform> jump: vec4u;
@group(0) @binding(1) var<storage, read> source: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> into: array<vec2f>;
@group(0) @binding(3) var cloudDist: texture_2d<f32>;
const NONE = vec2f(-1);

// Coverage and distance at a full-resolution pixel.
fn tapAt(p: vec2i) -> vec2f {
  let size = vec2i(textureDimensions(cloudDist));
  let d = textureLoad(cloudDist,clamp(p,vec2i(0),size-1),0);
  return vec2f(d.a,select(1e9,d.x/max(d.a,.001),d.a>.001));
}

// How much of a pixel the bank at this distance covers. A pixel split
// between it and something farther carries their mean distance, so this
// falls smoothly across the edge as the edge slides.
fn share(t: vec2f, front: f32) -> f32 { return t.x*(1.-smoothstep(1.15*front,1.5*front,t.y)); }

// Find where the nearest bank around a cell covers half a pixel: one Newton
// step from the cell's centre along the slope of its coverage. A cell is on
// the edge when that point lies within it.
@compute @workgroup_size(8,8) fn edges(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(into[1]);
  if id.x>=size.x || id.y>=size.y { return; }
  let p = vec2i(id.xy)*2;
  var taps: array<vec2f,16>;
  var front = 1e9;
  for (var k=0;k<16;k++) {
    taps[k] = tapAt(p+vec2i(k%4,k/4)-1);
    if taps[k].x>.5 { front = min(front,taps[k].y); }
  }
  var at = NONE;
  if front<${RIM_DISTANCE}. {
    var w: array<f32,16>;
    for (var k=0;k<16;k++) { w[k] = share(taps[k],front); }
    // The centre lies between the inner four pixels.
    let mid = .25*(w[5]+w[6]+w[9]+w[10]);
    let slope = vec2f(w[7]+w[11]-w[4]-w[8],w[13]+w[14]-w[1]-w[2])/6.;
    let g = dot(slope,slope);
    if g>.003 {
      let step = slope*(.5-mid)/g;
      if all(abs(step)<=vec2f(1.)) { at = vec2f(p)+1.+step; }
    }
  }
  into[2u+id.y*size.x+id.x] = at;
}

// Each pass looks one step away in eight directions and keeps the nearest
// edge any of them knows. The step halves from pass to pass.
@compute @workgroup_size(8,8) fn flood(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(source[1]);
  if id.x>=size.x || id.y>=size.y { return; }
  let here = vec2f(id.xy)*2.+1.;
  var best = NONE;
  var closest = 1e30;
  for (var k=0;k<9;k++) {
    let q = vec2i(id.xy)+(vec2i(k%3,k/3)-1)*i32(jump.x);
    if any(q<vec2i(0)) || any(q>=vec2i(size)) { continue; }
    let seed = source[2u+u32(q.y)*size.x+u32(q.x)];
    if seed.x<0. { continue; }
    let d = here-seed;
    if dot(d,d)<closest { closest = dot(d,d); best = seed; }
  }
  into[2u+id.y*size.x+id.x] = best;
}
`;

export class NearField {
  private readonly edgePipeline: GPUComputePipeline;
  private readonly floodPipeline: GPUComputePipeline;
  private readonly steps: GPUBuffer[] = [];
  private size = '';
  private cells: GPUBuffer[] = [];
  private passes: { group: GPUBindGroup; pipeline: GPUComputePipeline }[] = [];
  private groups = [0, 0];

  constructor(private device: GPUDevice) {
    const module = device.createShaderModule({ label: 'Near bank edges', code: SHADER });
    this.edgePipeline = device.createComputePipeline({ label: 'Near bank edges', layout: 'auto', compute: { module, entryPoint: 'edges' } });
    this.floodPipeline = device.createComputePipeline({ label: 'Nearest near edge', layout: 'auto', compute: { module, entryPoint: 'flood' } });
  }

  /** The buffer composite.wgsl reads, sized for a cloud target of this size. */
  prepare(width: number, height: number, dist: GPUTextureView): GPUBuffer {
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2);
    const key = `${width}x${height}`;
    if (key !== this.size) {
      for (const b of this.cells) b.destroy();
      this.cells = [0, 1].map(i => buffer(this.device, 'Nearest near edge ' + i, (2 + w * h) * 8, GPUBufferUsage.STORAGE));
      for (const b of this.cells) this.device.queue.writeBuffer(b, 0, new Float32Array([width, height, w, h]));
      this.size = key;
    }
    // Halve the step from half the larger side down to one. An even number
    // of passes leaves the answer back in the first buffer.
    const steps: number[] = [];
    for (let s = 2 ** Math.ceil(Math.log2(Math.max(w, h))) / 2; s >= 1; s /= 2) steps.push(s);
    if (steps.length % 2) steps.push(1);
    const step = (i: number) => {
      while (this.steps.length <= i) this.steps.push(buffer(this.device, 'Jump step', 16, GPUBufferUsage.UNIFORM));
      return this.steps[i];
    };
    const [a, b] = this.cells;
    // The edge pass writes the first buffer; it reads no step.
    this.passes = [{
      pipeline: this.edgePipeline,
      group: this.device.createBindGroup({
        layout: this.edgePipeline.getBindGroupLayout(0),
        entries: [{ binding: 2, resource: { buffer: a } }, { binding: 3, resource: dist }],
      }),
    }];
    steps.forEach((s, i) => {
      const uniform = step(i);
      this.device.queue.writeBuffer(uniform, 0, new Uint32Array([s, 0, 0, 0]));
      const [src, dst] = i % 2 ? [b, a] : [a, b];
      this.passes.push({
        pipeline: this.floodPipeline,
        group: this.device.createBindGroup({
          layout: this.floodPipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: src } }, { binding: 2, resource: { buffer: dst } }],
        }),
      });
    });
    this.groups = [w, h];
    return a;
  }

  run(encoder: GPUCommandEncoder) {
    const [w, h] = this.groups;
    if (!w) return;
    const pass = encoder.beginComputePass({ label: 'Nearest near edge' });
    for (const { pipeline, group } of this.passes) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    }
    pass.end();
  }
}
