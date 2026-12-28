import * as THREE from 'three';
import { onOptimization, optimized } from '../optimizations';
import { buffer, upload } from '../../engine/device';

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
export type Drawable = THREE.Mesh | THREE.LineSegments;
export const enum Kind {
  Solid,
  Skin,
  Plant,
  Particle,
  Wisp,
  Rain,
  Streak,
  Pencil,
  Tube,
  Bolt,
  Sight,
}

export function kindOf(mesh: Drawable) {
  const a = mesh.geometry.attributes;
  if (mesh instanceof THREE.SkinnedMesh) return Kind.Skin;
  if (a.root) return Kind.Plant;
  if (a.aOffset) return Kind.Particle;
  if (a.centreA) return Kind.Tube;
  if (a.aFlow) return Kind.Wisp;
  if (a.drop) return Kind.Rain;
  if (a.aHead) return Kind.Streak;
  if (a.corner && a.m0) return Kind.Pencil;
  if (mesh.geometry.userData.bolt) return Kind.Bolt;
  if (mesh.geometry.userData.sight) return Kind.Sight;
  return Kind.Solid;
}

export const layouts: GPUVertexBufferLayout[] = [
  {
    arrayStride: 80,
    attributes: [
      { shaderLocation: 0, format: 'float32x3', offset: 0 },
      { shaderLocation: 1, format: 'float32x3', offset: 12 },
      { shaderLocation: 2, format: 'float32x2', offset: 24 },
      { shaderLocation: 3, format: 'float32x4', offset: 32 },
      { shaderLocation: 4, format: 'float32x4', offset: 48 },
      { shaderLocation: 5, format: 'float32x4', offset: 64 },
    ],
  },
  {
    arrayStride: 96,
    stepMode: 'instance',
    attributes: Array.from({ length: 6 }, (_, i) => ({
      shaderLocation: 6 + i,
      format: 'float32x4' as const,
      offset: i * 16,
    })),
  },
];

function read(out: Float32Array, at: number, a: Attribute, i: number) {
  if (a instanceof THREE.InstancedBufferAttribute) i = Math.floor(i / a.meshPerAttribute);
  // A plain attribute holds exactly what getX returns. Repacking the cloth
  // and the fading storeys every frame spent most of its time in those calls.
  if (directReads && !a.normalized && !(a instanceof THREE.InterleavedBufferAttribute)) {
    const array = a.array, size = a.itemSize, k = i * size;
    out[at] = array[k];
    if (size > 1) out[at + 1] = array[k + 1];
    if (size > 2) out[at + 2] = array[k + 2];
    if (size > 3) out[at + 3] = array[k + 3];
    return;
  }
  out[at] = a.getX(i);
  if (a.itemSize > 1) out[at + 1] = a.getY(i);
  if (a.itemSize > 2) out[at + 2] = a.getZ(i);
  if (a.itemSize > 3) out[at + 3] = a.getW(i);
}

let directReads = optimized('directReads');
onOptimization((key) => { if (key === 'directReads') directReads = optimized(key); });

function storageOf(attribute?: Attribute) {
  return attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data : attribute;
}

/** Resolve once per draw. Every attribute used to pack the stream goes through
 * this list, including optional slots. Compare the actual objects as well as
 * their revisions. Replacing an attribute can reset its version to zero. */
class Inputs {
  private slots: { attribute?: Attribute; array?: THREE.TypedArray; version?: number }[] = [];
  private cursor = 0;
  private kind?: Kind;
  private valid = false;
  changed = true;

  begin(kind?: Kind) {
    this.cursor = 0;
    this.changed = !this.valid || this.kind !== kind;
    this.kind = kind;
  }

  use<T extends Attribute | undefined>(attribute: T): T {
    const storage = storageOf(attribute);
    const slot = this.slots[this.cursor] ??= {};
    this.cursor++;
    if (slot.attribute !== attribute || slot.version !== storage?.version || slot.array !== storage?.array) {
      slot.attribute = attribute;
      slot.version = storage?.version;
      slot.array = storage?.array;
      this.changed = true;
    }
    if (this.changed) this.valid = false;
    return attribute;
  }

  uploaded() {
    this.slots.length = this.cursor;
    this.valid = true;
  }
}

// The kind-specific portion of the instance layout, in floats. Packing and
// invalidation share the same fields, even when only one changes independently.
const instanceFields: Record<Kind, [string, number][]> = {
  [Kind.Solid]: [], [Kind.Skin]: [], [Kind.Bolt]: [], [Kind.Sight]: [],
  [Kind.Plant]: [['root', 0], ['bloom', 4]],
  [Kind.Particle]: [['aOffset', 0], ['aStretch', 4], ['aProfile', 7]],
  [Kind.Wisp]: [['aTiming', 0], ['aRadius', 20], ['aOpacity', 21], ['aProfile', 22]],
  [Kind.Rain]: [['drop', 20]],
  [Kind.Streak]: [['aHead', 0], ['aShape', 4]],
  [Kind.Pencil]: [['m0', 0], ['m1', 4], ['m2', 8], ['m3', 12]],
  [Kind.Tube]: [['centreA', 0], ['normalA', 4], ['tangentA', 8], ['centreB', 12], ['normalB', 16], ['tangentB', 20]],
};

const unit = new Float32Array([...new THREE.Matrix4().elements, 1, 1, 1, 1, 1, 0, 0, 0]);
interface Stream {
  gpu: GPUBuffer;
  data: Float32Array<ArrayBuffer>;
  words: Uint32Array<ArrayBuffer>;
  fields: Attribute[];
  inputs: Inputs;
  count: number;
}

/** Cache immutable geometry. Only re-pack animated attributes or changed instance prefixes. */
export class Geometry {
  // writeBuffer copies immediately, so immutable meshes can all share one staging array.
  private staging = new Float32Array(0);
  private vertices = new WeakMap<THREE.BufferGeometry, Pick<Stream, 'gpu' | 'count' | 'inputs'>>();
  private instances = new WeakMap<Drawable, Stream>();
  private indices = new WeakMap<THREE.BufferAttribute, { gpu: GPUBuffer; inputs: Inputs }>();
  private skeletons = new WeakMap<THREE.Skeleton, { gpu: GPUBuffer; frame: number }>();
  private identity: GPUBuffer;
  private rest: GPUBuffer;
  frame = 0;

  constructor(private device: GPUDevice) {
    this.identity = upload(device, unit, GPUBufferUsage.VERTEX, 'Unit instance');
    this.rest = upload(device, unit.subarray(0, 16), GPUBufferUsage.STORAGE, 'Rest pose');
  }

  bones(mesh: Drawable) {
    if (!(mesh instanceof THREE.SkinnedMesh)) return this.rest;
    const s = mesh.skeleton;
    let value = this.skeletons.get(s);
    if (!value) {
      value = { gpu: buffer(this.device, 'Pose', s.bones.length * 64, GPUBufferUsage.STORAGE), frame: -1 };
      this.skeletons.set(s, value);
    }
    if (value.frame !== this.frame) {
      s.update();
      this.device.queue.writeBuffer(
        value.gpu,
        0,
        s.boneMatrices!.buffer as ArrayBuffer,
        s.boneMatrices!.byteOffset,
        s.bones.length * 64
      );
      value.frame = this.frame;
    }
    return value.gpu;
  }

  index(attr: THREE.BufferAttribute) {
    const old = this.indices.get(attr);
    const inputs = old?.inputs ?? new Inputs();
    inputs.begin();
    const { array } = inputs.use(attr);
    if (old && !inputs.changed) return old.gpu;
    const data = array instanceof Uint8Array ? Uint16Array.from(array) : array;
    const gpu = upload(this.device, data, GPUBufferUsage.INDEX, 'Indices');
    old?.gpu.destroy();
    inputs.uploaded();
    this.indices.set(attr, { gpu, inputs });
    return gpu;
  }

  vertex(g: THREE.BufferGeometry) {
    const a = g.attributes;
    const count = a.position.count;
    let stream = this.vertices.get(g);
    if (!stream) {
      const gpu = buffer(this.device, 'Mesh vertices', count * 80, GPUBufferUsage.VERTEX);
      stream = { gpu, inputs: new Inputs(), count };
      this.vertices.set(g, stream);
      const dispose = () => {
        this.vertices.get(g)?.gpu.destroy();
        this.vertices.delete(g);
        g.removeEventListener('dispose', dispose);
      };
      g.addEventListener('dispose', dispose);
    }
    const { inputs } = stream;
    inputs.begin();
    const position = inputs.use(a.position);
    const normal = inputs.use(a.normal ?? a.aNormal);
    // Pencil tint is per instance. It must not invalidate the entire ribbon.
    const vertexColour = inputs.use(a.m0 ? undefined : a.color);
    const uv = inputs.use(a.uvStart ? undefined : a.corner ?? a.uv);
    const extra = inputs.use(a.skinIndex ?? a.aFlow ?? a.b ?? a.ink ?? a.edges ?? a.uv1 ?? a.rubble ?? a.fishLevel);
    const weights = inputs.use(a.skinWeight ?? a.aTan ?? a.otherNormal);
    const uvStart = inputs.use(a.uvStart);
    const uvEnd = inputs.use(uvStart ? a.uvEnd : undefined);
    if (count !== stream.count) {
      stream.gpu.destroy();
      stream.gpu = buffer(this.device, 'Mesh vertices', count * 80, GPUBufferUsage.VERTEX);
      stream.count = count;
    } else if (!inputs.changed) return stream.gpu;
    if (this.staging.length < count * 20) this.staging = new Float32Array(count * 20);
    const data = this.staging.fill(0, 0, count * 20);
    for (let i = 0, j = 0; i < count; i++, j += 20) {
      read(data, j, position, i);
      if (normal) read(data, j + 3, normal, i);
      else data[j + 4] = 1;
      if (uv) read(data, j + 6, uv, i);
      data[j + 8] = data[j + 9] = data[j + 10] = data[j + 11] = 1;
      if (vertexColour) read(data, j + 8, vertexColour, i);
      // A clipped ribbon needs both pairs of face UVs at both ends.
      // The vertex index supplies the quad corner, freeing uv and both spare w slots.
      if (uvStart && uvEnd) {
        read(data, j + 8, uvStart, i);
        data[j + 6] = uvEnd.getX(i);
        data[j + 7] = uvEnd.getY(i);
        data[j + 15] = uvEnd.getZ(i);
        data[j + 19] = uvEnd.getW(i);
      }
      if (extra) read(data, j + 12, extra, i);
      if (weights) read(data, j + 16, weights, i);
    }
    this.device.queue.writeBuffer(stream.gpu, 0, data, 0, count * 20);
    inputs.uploaded();
    return stream.gpu;
  }

  instance(mesh: Drawable, count: number, kind: Kind) {
    const instanced = mesh instanceof THREE.InstancedMesh ? mesh : null;
    if (!instanced && kind < Kind.Plant && count === 1) return this.identity;
    const a = mesh.geometry.attributes;
    let stream = this.instances.get(mesh);
    if (!stream || stream.data.length < count * 24) {
      stream?.gpu.destroy();
      const data = new Float32Array(24 * Math.max(instanced?.instanceMatrix.count ?? 1, 2 ** Math.ceil(Math.log2(count))));
      const gpu = buffer(this.device, 'Instances', data.byteLength, GPUBufferUsage.VERTEX);
      stream = { gpu, data, words: new Uint32Array(data.buffer), count, inputs: new Inputs(), fields: [] };
      this.instances.set(mesh, stream);
    }
    const { inputs } = stream;
    inputs.begin(kind);
    const matrix = inputs.use(instanced?.instanceMatrix);
    const fishPaint = inputs.use(a.fishPaint);
    const colour = inputs.use(instanced?.instanceColor ?? fishPaint ?? a.aColour ?? (a.m0 && a.color));
    const fade = inputs.use(a.fade);
    const mossBase = inputs.use(a.mossBase), mossAxes = inputs.use(a.mossAxes);
    const slabAbove = inputs.use(a.slabAbove);
    const washScale = inputs.use(a.washScale);
    const fields = instanceFields[kind];
    const sources = stream.fields;
    if (sources.length !== fields.length) sources.length = fields.length;
    for (let k = 0; k < fields.length; k++) sources[k] = inputs.use(a[fields[k][0]]);
    const flowA = inputs.use(kind === Kind.Tube ? a.flowA : undefined);
    const flowB = inputs.use(kind === Kind.Tube ? a.flowB : undefined);
    if (!inputs.changed && stream.count >= count) return stream.gpu;
    const { data, words } = stream;
    for (let i = 0, j = 0; i < count; i++, j += 24) {
      data.set(unit, j);
      if (matrix) {
        for (let k = 0; k < 16; k++) data[j + k] = matrix.array[i * 16 + k];
      }
      if (colour) read(data, j + 16, colour, i);
      if (fishPaint) {
        data[j + 21] = data[j + 19];
        data[j + 19] = 1;
      }
      // Roof props share a stream between the shadow and camera passes.
      // Shadow shaders ignore the fade, but depth and colour both need it.
      if (fade) read(data, j + 20, fade, i);
      for (let k = 0; k < fields.length; k++) read(data, j + fields[k][1], sources[k], i);
      if (flowA && flowB) {
        data[j + 3] = flowA.getY(i);
        data[j + 7] = flowA.getW(i) * flowA.getZ(i);
        data[j + 11] = flowA.getX(i);
        data[j + 15] = flowB.getY(i);
        data[j + 19] = flowB.getX(i);
        data[j + 23] = flowA.getZ(i);
      }
      // Outposts use vertex colour, leaving the instance tint and the
      // unused row of the affine transform for the roof projection.
      if (mossBase && mossAxes) {
        read(data, j + 16, mossBase, i);
        data[j + 3] = mossAxes.getX(i);
        data[j + 7] = mossAxes.getY(i);
        data[j + 11] = mossAxes.getZ(i);
        data[j + 15] = mossAxes.getW(i);
      }
      // A positive affine w marks the crown. Otherwise carry the negated
      // half-width (zero for a podium) and the seat in the opaque tint.
      if (slabAbove && slabAbove.getX(i) > 0) {
        data[j + 15] = -slabAbove.getY(i);
        data[j + 19] = slabAbove.getX(i);
      }
      // Fit both scales in the affine row. Local reflections can use half
      // precision. Keep both world-space wash scales at full precision.
      if (washScale) {
        words[j + 3] = THREE.DataUtils.toHalfFloat(washScale.getX(i)) | (THREE.DataUtils.toHalfFloat(washScale.getZ(i)) << 16);
        data[j + 7] = washScale.getY(i);
        data[j + 11] = washScale.getW(i);
      }
    }
    this.device.queue.writeBuffer(stream.gpu, 0, data, 0, count * 24);
    stream.count = count;
    inputs.uploaded();
    return stream.gpu;
  }
}
