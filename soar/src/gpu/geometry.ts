import * as THREE from 'three';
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
  out[at] = a.getX(i);
  if (a.itemSize > 1) out[at + 1] = a.getY(i);
  if (a.itemSize > 2) out[at + 2] = a.getZ(i);
  if (a.itemSize > 3) out[at + 3] = a.getW(i);
}
function version(a?: Attribute) {
  return a instanceof THREE.InterleavedBufferAttribute ? a.data.version : (a?.version ?? 0);
}

const unit = new Float32Array([...new THREE.Matrix4().elements, 1, 1, 1, 1, 1, 0, 0, 0]);
interface Stream {
  gpu: GPUBuffer;
  data: Float32Array<ArrayBuffer>;
  version: number;
  count: number;
}

/** Cache immutable geometry. Only re-pack animated attributes or changed instance prefixes. */
export class Geometry {
  // writeBuffer copies immediately, so immutable meshes can all share one staging array.
  private staging = new Float32Array(0);
  private vertices = new WeakMap<THREE.BufferGeometry, Omit<Stream, 'data'>>();
  private instances = new WeakMap<Drawable, Stream>();
  private indices = new WeakMap<THREE.BufferAttribute, { gpu: GPUBuffer; version: number }>();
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
    let index = this.indices.get(attr);
    if (index?.version !== attr.version) {
      index?.gpu.destroy();
      const data = attr.array instanceof Uint8Array ? Uint16Array.from(attr.array) : attr.array;
      index = { gpu: upload(this.device, data, GPUBufferUsage.INDEX, 'Indices'), version: attr.version };
      this.indices.set(attr, index);
    }
    return index.gpu;
  }

  vertex(g: THREE.BufferGeometry) {
    const a = g.attributes,
      count = a.position.count;
    // Pencil tint shares the instance stream with the transform. Updating
    // the visible storeys must not invalidate the entire ribbon mesh.
    const vertexColour = a.m0 ? undefined : a.color;
    const normal = a.normal ?? a.aNormal;
    const uv = a.uvStart ? undefined : a.corner ?? a.uv,
      extra = a.skinIndex ?? a.aFlow ?? a.b ?? a.ink ?? a.edges ?? a.uv1 ?? a.fishLevel;
    const weights = a.skinWeight ?? a.aTan ?? a.otherNormal;
    const rev = version(a.position) + version(normal) + version(vertexColour) + version(uv) +
      version(extra) + version(weights) + version(a.blade) + version(a.uvStart) + version(a.uvEnd);
    let stream = this.vertices.get(g);
    if (stream && rev === stream.version && count === stream.count) return stream.gpu;
    if (!stream || count !== stream.count) {
      stream?.gpu.destroy();
      const gpu = buffer(this.device, 'Mesh vertices', count * 80, GPUBufferUsage.VERTEX);
      stream = { gpu, version: -1, count };
      this.vertices.set(g, stream);
      g.addEventListener('dispose', () => {
        gpu.destroy();
        this.vertices.delete(g);
      });
    }
    if (this.staging.length < count * 20) this.staging = new Float32Array(count * 20);
    const data = this.staging.fill(0, 0, count * 20);
    for (let i = 0, j = 0; i < count; i++, j += 20) {
      read(data, j, a.position, i);
      if (normal) read(data, j + 3, normal, i);
      else data[j + 4] = 1;
      if (uv) read(data, j + 6, uv, i);
      data[j + 8] = data[j + 9] = data[j + 10] = data[j + 11] = 1;
      if (vertexColour) read(data, j + 8, vertexColour, i);
      // Whale vertex tints are greyscale. Use the other three components for
      // the flipper coordinates and blend while keeping all the skin weights.
      if (a.blade) read(data, j + 9, a.blade, i);
      // A clipped ribbon needs both pairs of face UVs at both ends.
      // The vertex index supplies the quad corner, freeing uv and both spare w slots.
      if (a.uvStart) {
        read(data, j + 8, a.uvStart, i);
        data[j + 6] = a.uvEnd.getX(i);
        data[j + 7] = a.uvEnd.getY(i);
        data[j + 15] = a.uvEnd.getZ(i);
        data[j + 19] = a.uvEnd.getW(i);
      }
      if (extra) read(data, j + 12, extra, i);
      if (weights) read(data, j + 16, weights, i);
    }
    this.device.queue.writeBuffer(stream.gpu, 0, data, 0, count * 20);
    stream.version = rev;
    return stream.gpu;
  }

  instance(mesh: Drawable, count: number, kind: Kind) {
    const instanced = mesh instanceof THREE.InstancedMesh ? mesh : null;
    if (!instanced && kind < Kind.Plant && count === 1) return this.identity;
    const a = mesh.geometry.attributes;
    const matrix = instanced?.instanceMatrix;
    const colour = instanced?.instanceColor ?? a.fishPaint ?? a.aColour ?? (a.m0 && a.color);
    let rev = version(matrix) + version(colour) + version(a.fade) + version(a.slabAbove) + version(a.washScale);
    // Include independently updated attributes even when the positions
    // or transforms are unchanged. Tube and pencil data are interleaved.
    switch (kind) {
      case Kind.Plant: rev += version(a.root) + version(a.bloom); break;
      case Kind.Particle: rev += version(a.aOffset) + version(a.aStretch) + version(a.aProfile); break;
      case Kind.Wisp: rev += version(a.aRadius) + version(a.aOpacity) + version(a.aTiming); break;
      case Kind.Rain: rev += version(a.drop); break;
      case Kind.Streak: rev += version(a.aHead) + version(a.aShape); break;
      case Kind.Tube: rev += version(a.centreA); break;
      case Kind.Pencil: rev += version(a.m0); break;
    }
    let stream = this.instances.get(mesh);
    if (stream && rev === stream.version && stream.count >= count) return stream.gpu;
    if (!stream || stream.data.length < count * 24) {
      stream?.gpu.destroy();
      const data = new Float32Array(24 * Math.max(matrix?.count ?? 1, 2 ** Math.ceil(Math.log2(count))));
      const gpu = buffer(this.device, 'Instances', data.byteLength, GPUBufferUsage.VERTEX);
      stream = { gpu, data, count, version: -1 };
      this.instances.set(mesh, stream);
    }
    const { data } = stream;
    for (let i = 0, j = 0; i < count; i++, j += 24) {
      data.set(unit, j);
      if (matrix) {
        for (let k = 0; k < 16; k++) data[j + k] = matrix.array[i * 16 + k];
      }
      if (colour) read(data, j + 16, colour, i);
      if (a.fishPaint) {
        data[j + 21] = data[j + 19];
        data[j + 19] = 1;
      }
      // Roof props share a stream between the shadow and camera passes.
      // Shadow shaders ignore the fade, but depth and colour both need it.
      if (a.fade) read(data, j + 20, a.fade, i);
      switch (kind) {
        case Kind.Plant:
          read(data, j, a.root, i);
          read(data, j + 4, a.bloom, i);
          break;
        case Kind.Particle:
          read(data, j, a.aOffset, i);
          read(data, j + 4, a.aStretch, i);
          // Seed in m1.w, age and shape in m2.xy.
          read(data, j + 7, a.aProfile, i);
          break;
        case Kind.Wisp:
          read(data, j + 20, a.aRadius, i);
          read(data, j + 21, a.aOpacity, i);
          read(data, j + 22, a.aTiming, i);
          break;
        case Kind.Rain:
          read(data, j + 20, a.drop, i);
          break;
        case Kind.Streak:
          read(data, j, a.aHead, i);
          read(data, j + 4, a.aShape, i);
          break;
        case Kind.Tube:
          read(data, j, a.centreA, i);
          read(data, j + 4, a.normalA, i);
          read(data, j + 8, a.tangentA, i);
          read(data, j + 12, a.centreB, i);
          read(data, j + 16, a.normalB, i);
          read(data, j + 20, a.tangentB, i);
          data[j + 3] = a.flowA.getY(i);
          data[j + 7] = a.flowA.getW(i) * a.flowA.getZ(i);
          data[j + 11] = a.flowA.getX(i);
          data[j + 15] = a.flowB.getY(i);
          data[j + 19] = a.flowB.getX(i);
          data[j + 23] = a.flowA.getZ(i);
          break;
        case Kind.Pencil:
          read(data, j, a.m0, i);
          read(data, j + 4, a.m1, i);
          read(data, j + 8, a.m2, i);
          read(data, j + 12, a.m3, i);
          break;
      }
      // A negative affine w marks a stacked storey. Carry the half-width
      // there and the seat height in its otherwise opaque tint.
      if (a.slabAbove && a.slabAbove.getY(i) > 0) {
        data[j + 15] = -a.slabAbove.getY(i);
        data[j + 19] = a.slabAbove.getX(i);
      }
      // Store facade scale in the unused affine row of the instance.
      if (a.washScale) {
        data[j + 3] = a.washScale.getX(i);
        data[j + 7] = a.washScale.getY(i);
        data[j + 11] = a.washScale.getZ(i);
      }
    }
    this.device.queue.writeBuffer(stream.gpu, 0, data, 0, count * 24);
    stream.count = count;
    stream.version = rev;
    return stream.gpu;
  }
}
