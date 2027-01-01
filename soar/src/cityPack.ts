// A page contains model metadata followed by aligned, lossless typed arrays.
// Gzip the whole page so repeated kit parts compress across model boundaries.
import * as THREE from 'three';
import type { RuinPlan, KindSpec } from './ruins';
import { WIDTH } from './shelter';
import { indexedRuin, kindGeometry } from './ruinMeshes';

export function usedKinds(plan: RuinPlan) {
  const used = new Set(plan.sections.map(s => s.kind));
  return plan.kinds.filter((_, i) => used.has(i));
}

export const PAGE_SIZE = 12;
type Vector = Uint8Array | Uint16Array | Uint32Array | Float32Array;
const types = { Uint8Array, Uint16Array, Uint32Array, Float32Array };
const align = (length: number) => Math.ceil(length / 4) * 4;

export function pack(value: unknown) {
  const arrays: Vector[] = [];
  let length = 0;
  const json = JSON.stringify(value, (_, v) => {
    if (!ArrayBuffer.isView(v)) return v;
    const offset = length;
    arrays.push(v as Vector);
    length += align(v.byteLength);
    return { type: v.constructor.name, offset, bytes: v.byteLength };
  });
  const header = new TextEncoder().encode(json);
  const start = 4 + align(header.length);
  const out = new Uint8Array(start + length);
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  let at = start;
  for (const a of arrays) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += align(a.byteLength);
  }
  return out;
}

export function unpack<T>(buffer: ArrayBuffer): T {
  const length = new DataView(buffer).getUint32(0, true);
  const json = new TextDecoder().decode(new Uint8Array(buffer, 4, length));
  const start = 4 + align(length);
  return JSON.parse(json, (_, v) => {
    if (!v || !Object.hasOwn(types, v.type)) return v;
    const ArrayType = types[v.type as keyof typeof types];
    return new ArrayType(buffer, start + v.offset, v.bytes / ArrayType.BYTES_PER_ELEMENT);
  });
}

type Index = Uint16Array | Uint32Array;
export function meshData(g: THREE.BufferGeometry) {
  const attributes: Record<string, { array: Vector; size: number; normalized: boolean }> = {};
  for (const [name, a] of Object.entries(g.attributes)) {
    attributes[name] = { array: a.array as Vector, size: a.itemSize, normalized: a.normalized };
  }
  return { index: g.index!.array as Index, attributes };
}

export function restoreMesh(data: ReturnType<typeof meshData>) {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(data.attributes)) {
    g.setAttribute(name, new THREE.BufferAttribute(a.array, a.size, a.normalized));
  }
  g.setIndex(new THREE.BufferAttribute(data.index, 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

export function contacts(g: THREE.BufferGeometry) {
  const p = g.attributes.position;
  return (p.array as Float32Array).subarray(0, (g.userData.solidVertices ?? p.count) * 3);
}

export function detailData(spec: KindSpec, full = kindGeometry(spec, 0).building,
    middle = kindGeometry(spec, 1).building) {
  return {
    id: spec.id, contacts: contacts(full),
    near: meshData(indexedRuin(full, true)), middle: meshData(indexedRuin(middle, true)),
  };
}

export interface CityModel {
  id: number;
  seat: number;
  bounds: number[];
  fullBounds: number[];
  solidCount: number;
  far: ReturnType<typeof meshData>;
  skyline?: Index;
  volume: Uint8Array;
  top: Float32Array;
  depths: Float32Array;
}

// Separate the four channels and difference adjacent rows before compression.
// This preserves every voxel, including signed wall distances, without sending
// hundreds of megabytes of interleaved texture data on the first visit.
export function encodeVolume(data: Uint8Array, width: number) {
  const n = data.length / 4;
  const planes = new Uint8Array(data.length);
  for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) {
    planes[c * n + i] = data[4 * i + c] - (i < width ? 0 : data[4 * (i - width) + c]);
  }
  return planes;
}

export function decodeVolume(planes: Uint8Array, width: number) {
  const n = planes.length / 4;
  const data = new Uint8Array(planes.length);
  for (let i = 0; i < n; i++) {
    const j = 4 * i, prev = j - 4 * width;
    data[j] = planes[i] + (prev < 0 ? 0 : data[prev]);
    data[j + 1] = planes[n + i] + (prev < 0 ? 0 : data[prev + 1]);
    data[j + 2] = planes[2 * n + i] + (prev < 0 ? 0 : data[prev + 2]);
    data[j + 3] = planes[3 * n + i] + (prev < 0 ? 0 : data[prev + 3]);
  }
  return data;
}

async function read<T>(url: string) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error('Missing city data: ' + url);
  const body = response.body.pipeThrough(new DecompressionStream('gzip'));
  return unpack<T>(await new Response(body).arrayBuffer());
}

export async function loadDetail(base: string, spec: KindSpec) {
  try {
    const detail = await read<ReturnType<typeof detailData>>(base + 'detail-' + spec.id + '.bin');
    if (detail.id !== spec.id) throw new Error('Wrong building detail');
    return detail;
  } catch (error) {
    console.warn('Generating missing building detail locally', error);
    return detailData(spec);
  }
}

export async function loadCityPack(base: string, plan: RuinPlan) {
  const specs = usedKinds(plan);
  const models: CityModel[] = [];
  let next = 0;
  async function fetchPages() {
    while (next < specs.length) {
      const first = next;
      next += PAGE_SIZE;
      const page = await read<CityModel[]>(base + 'page-' + first + '.bin');
      if (page.length !== Math.min(PAGE_SIZE, specs.length - first)) throw new Error('Incomplete city page');
      page.forEach((m, i) => {
        if (m.id !== specs[first + i].id) throw new Error('City layout changed');
        // All views share a page. Reuse the original slice to avoid
        // retaining two copies of every volume for the whole game.
        m.volume.set(decodeVolume(m.volume, WIDTH));
        models[first + i] = m;
      });
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, fetchPages));
    return { base, specs, models };
  } catch (error) {
    next = specs.length;
    console.warn('Generating missing city locally', error);
    return undefined;
  }
}
export type CityPack = Awaited<ReturnType<typeof loadCityPack>>;

export function roofSeat(body: THREE.Mesh, box: THREE.Box3, size: THREE.Vector3) {
  // These are ruins, their tops broken off unevenly. How high the outer walls still stand: the highest point in
  // each cell round the edge of the foot (an 8 by 8 grid over it), and the height seven in ten of them reach.
  const N = 8, tops = new Float32Array(N * N), at = body.geometry.getAttribute('position'), v = new THREE.Vector3();
  for (let j = 0; j < at.count; j++) {
    v.fromBufferAttribute(at, j).applyMatrix4(body.matrixWorld);
    const cx = Math.min(N - 1, Math.floor(((v.x - box.min.x) / size.x) * N)), cz = Math.min(N - 1, Math.floor(((v.z - box.min.z) / size.z) * N));
    tops[cz * N + cx] = Math.max(tops[cz * N + cx], (v.y - box.min.y) / size.y);
  }
  const ring = [...tops].filter((_, c) => c % N === 0 || c % N === N - 1 || c < N || c >= N * (N - 1)).sort((a, c) => a - c);
  return Math.min(1, Math.max(0.5, ring[Math.floor(ring.length * 0.3)]));
}

// Re-rank outstanding work after every move. A teleport should only wait for
// the requests already in flight, never an old queue of neighbourhoods.
export class CityDetail {
  private readonly pending = new Map<number, () => Promise<void>>();
  private running = 0;
  private queue: number[] = [];

  add(kind: number, load: () => Promise<void>) {
    this.pending.set(kind, load);
  }

  private async drain() {
    this.running++;
    try {
      while (this.queue.length) {
        const kind = this.queue.shift()!;
        const load = this.pending.get(kind);
        if (!load) continue;
        this.pending.delete(kind);
        await load();
      }
    } finally {
      this.running--;
    }
  }

  async request(storeys: readonly { box: THREE.Box3; kind: number }[], eye: THREE.Vector3, reach: number) {
    if (!this.pending.size) return;
    const nearest = new Map<number, number>();
    for (const s of storeys) {
      if (!this.pending.has(s.kind)) continue;
      const d = s.box.distanceToPoint(eye);
      if (d < (nearest.get(s.kind) ?? reach)) nearest.set(s.kind, d);
    }
    this.queue = [...nearest.keys()].sort((a, b) => nearest.get(a)! - nearest.get(b)!);
    const count = Math.min(3 - this.running, this.queue.length);
    await Promise.all(Array.from({ length: count }, () => this.drain()));
  }
}
