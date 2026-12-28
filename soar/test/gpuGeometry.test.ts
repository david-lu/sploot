import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { Geometry, Kind } from '../src/gpu/geometry';

afterEach(() => { vi.unstubAllGlobals(); });

function recorder() {
  vi.stubGlobal('GPUBufferUsage', { VERTEX: 1, STORAGE: 2, COPY_DST: 4, INDEX: 8 });
  const writeBuffer = vi.fn();
  const gpu = new Geometry({
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy: vi.fn() }),
    queue: { writeBuffer },
  } as unknown as GPUDevice);
  return { gpu, writeBuffer };
}

it('uploads rooftop fades and their anchors even when the same mesh casts shadows', () => {
  const { gpu, writeBuffer } = recorder();
  const geometry = new THREE.BoxGeometry();
  const fade = new THREE.InstancedBufferAttribute(new Float32Array(8), 4);
  geometry.setAttribute('fade', fade);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial(), 2);
  mesh.castShadow = true;
  fade.setXYZW(0, 0, 10, 20, 30);
  fade.setXYZW(1, -0.25, -42, 70, 50);
  const instances = gpu.instance(mesh, 2, Kind.Solid);
  const first = writeBuffer.mock.lastCall![2];
  expect(Array.from(first.subarray(20, 24))).toEqual([0, 10, 20, 30]);
  expect(Array.from(first.subarray(44, 48))).toEqual([-0.25, -42, 70, 50]);

  // Stationary props change coverage without changing their transforms.
  writeBuffer.mockClear();
  fade.setX(0, 0.5);
  fade.needsUpdate = true;
  gpu.instance(mesh, 2, Kind.Solid);
  gpu.instance(mesh, 2, Kind.Solid);
  expect(writeBuffer).toHaveBeenCalledTimes(1);
  expect(writeBuffer.mock.calls[0][0]).toBe(instances);
  expect(writeBuffer.mock.calls[0][2][20]).toBe(0.5);
});

it('uploads roof contact coordinates and preserves the prop transform and fade', () => {
  const { gpu, writeBuffer } = recorder();
  const geometry = new THREE.BoxGeometry();
  const bed = new THREE.InstancedInterleavedBuffer(new Float32Array([.25, 1, .5, 534, 0, .5, .25, .125]), 8);
  geometry.setAttribute('mossBase', new THREE.InterleavedBufferAttribute(bed, 4, 0));
  geometry.setAttribute('mossAxes', new THREE.InterleavedBufferAttribute(bed, 4, 4));
  geometry.setAttribute('fade', new THREE.InstancedBufferAttribute(new Float32Array([.5, 4, 5, 6]), 4));
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial(), 1);
  mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(11, 22, 33));
  gpu.instance(mesh, 1, Kind.Solid);
  const data = writeBuffer.mock.lastCall![2];
  expect([data[3], data[7], data[11], data[15]]).toEqual([0, .5, .25, .125]);
  expect(Array.from(data.subarray(12, 15))).toEqual([11, 22, 33]);
  expect(Array.from(data.subarray(16, 24))).toEqual([.25, 1, .5, 534, .5, 4, 5, 6]);
  bed.array[3] = -1;
  bed.needsUpdate = true;
  gpu.instance(mesh, 1, Kind.Solid);
  expect(writeBuffer.mock.lastCall![2][19]).toBe(-1);
});

it('distinguishes exposed crowns from joined floors and offset podiums', () => {
  const { gpu, writeBuffer } = recorder();
  const geometry = new THREE.BoxGeometry();
  geometry.setAttribute('slabAbove', new THREE.InstancedBufferAttribute(new Float32Array([
    0, 0,  0.75, 0.5,  1, 0,
  ]), 2));
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial(), 3);
  gpu.instance(mesh, 3, Kind.Solid);
  const data = writeBuffer.mock.lastCall![2];
  expect(data[15]).toBe(1);
  expect(data[24 + 15]).toBe(-0.5);
  expect(data[24 + 19]).toBe(0.75);
  expect(Math.abs(data[48 + 15])).toBe(0);
});

it('uploads changed pencil instances without repacking their static vertices', () => {
  const { gpu, writeBuffer } = recorder();
  const geometry = new THREE.InstancedBufferGeometry();
  const positions = new THREE.Float32BufferAttribute([1, 2, 3], 3);
  geometry.setAttribute('position', positions);
  const instances = new THREE.InstancedInterleavedBuffer(new Float32Array(23), 23);
  for (let i = 0; i < 4; i++) {
    geometry.setAttribute('m' + i, new THREE.InterleavedBufferAttribute(instances, 4, 4 * i));
  }
  geometry.setAttribute('color', new THREE.InterleavedBufferAttribute(instances, 3, 16));
  geometry.setAttribute('washScale', new THREE.InterleavedBufferAttribute(instances, 4, 19));
  const mesh = new THREE.Mesh(geometry);
  const vertices = gpu.vertex(geometry);
  const transforms = gpu.instance(mesh, 1, Kind.Pencil);
  writeBuffer.mockClear();
  geometry.attributes.color.setXYZ(0, 1, 0, 0);
  geometry.attributes.washScale.setXYZW(0, 0.5, 0.25, 0.125, 1 / 730);
  instances.needsUpdate = true;
  gpu.vertex(geometry);
  gpu.instance(mesh, 1, Kind.Pencil);
  expect(writeBuffer).toHaveBeenCalledTimes(1);
  expect(writeBuffer.mock.calls[0][0]).toBe(transforms);
  const data = writeBuffer.mock.calls[0][2];
  expect(data[16]).toBe(1);
  const local = new Uint32Array(data.buffer)[3];
  expect(THREE.DataUtils.fromHalfFloat(local & 0xffff)).toBe(0.5);
  expect(THREE.DataUtils.fromHalfFloat(local >>> 16)).toBe(0.125);
  expect([data[7], data[11]]).toEqual([0.25, Math.fround(1 / 730)]);
  positions.needsUpdate = true;
  gpu.vertex(geometry);
  expect(writeBuffer.mock.calls[1][0]).toBe(vertices);
});

it('keeps both face UVs at each end when clipping pencil strokes', () => {
  const { gpu, writeBuffer } = recorder();
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 2], 3));
  geometry.setAttribute('b', new THREE.Float32BufferAttribute([3, 4, 5], 3));
  geometry.setAttribute('otherNormal', new THREE.Float32BufferAttribute([0, 1, 0], 3));
  geometry.setAttribute('corner', new THREE.Float32BufferAttribute([0, -1], 2));
  geometry.setAttribute('uvStart', new THREE.Float32BufferAttribute([1, 2, 3, 4], 4));
  const end = new THREE.Float32BufferAttribute([5, 6, 7, 8], 4);
  geometry.setAttribute('uvEnd', end);
  gpu.vertex(geometry);
  const data = writeBuffer.mock.lastCall![2];
  expect(Array.from(data.subarray(6, 20))).toEqual([5, 6, 1, 2, 3, 4, 3, 4, 5, 7, 0, 1, 0, 8]);
  writeBuffer.mockClear();
  end.setW(0, 9);
  end.needsUpdate = true;
  gpu.vertex(geometry);
  gpu.vertex(geometry);
  expect(writeBuffer).toHaveBeenCalledTimes(1);
  expect(writeBuffer.mock.calls[0][2][19]).toBe(9);
});

it('refreshes plant colour and spread when only the bloom changes', () => {
  const { gpu, writeBuffer } = recorder();
  const geometry = new THREE.InstancedBufferGeometry();
  const bloom = new THREE.InstancedBufferAttribute(new Float32Array([0, 0, 1, 1]), 4);
  geometry.setAttribute('root', new THREE.InstancedBufferAttribute(new Float32Array([2, 3, 4, 1]), 4));
  geometry.setAttribute('bloom', bloom);
  const mesh = new THREE.Mesh(geometry);
  gpu.instance(mesh, 1, Kind.Plant);
  writeBuffer.mockClear();
  bloom.setXYZW(0, 1, 0.5, 2, 1);
  bloom.needsUpdate = true;
  gpu.instance(mesh, 1, Kind.Plant);
  gpu.instance(mesh, 1, Kind.Plant);
  expect(writeBuffer).toHaveBeenCalledTimes(1);
  expect(Array.from(writeBuffer.mock.calls[0][2].subarray(0, 8))).toEqual([2, 3, 4, 1, 1, 0.5, 2, 1]);
});

it('packs a replacement attribute even with the same count and version, then reuses the upload', () => {
  const { gpu, writeBuffer } = recorder();
  const g = new THREE.BufferGeometry();
  const position = (x: number) => new THREE.Float32BufferAttribute([x, 0, 0], 3);
  g.setAttribute('position', position(1));
  const buffer = gpu.vertex(g);
  writeBuffer.mockClear();
  g.setAttribute('position', position(2));
  expect(gpu.vertex(g)).toBe(buffer);
  gpu.vertex(g);
  expect(writeBuffer).toHaveBeenCalledTimes(1);
  expect(writeBuffer.mock.lastCall![2][0]).toBe(2);
  // A previously absent input has version zero too.
  g.setAttribute('color', new THREE.Float32BufferAttribute([0.5, 1, 1], 3));
  gpu.vertex(g);
  expect(writeBuffer.mock.lastCall![2][8]).toBe(0.5);
  g.deleteAttribute('color');
  gpu.vertex(g);
  expect(writeBuffer.mock.lastCall![2][8]).toBe(1);
  expect(writeBuffer).toHaveBeenCalledTimes(3);
});

it('tracks the chosen input and ignores changes to unused alternatives', () => {
  const { gpu, writeBuffer } = recorder();
  const g = new THREE.BoxGeometry();
  const other = new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
  g.setAttribute('aNormal', other);
  gpu.vertex(g);
  writeBuffer.mockClear();
  other.needsUpdate = true;
  gpu.vertex(g);
  expect(writeBuffer).not.toHaveBeenCalled();
  g.deleteAttribute('normal');
  gpu.vertex(g);
  expect(writeBuffer).toHaveBeenCalledOnce();
});

it('repacks changed instance prefixes and extends them when more instances become visible', () => {
  const { gpu, writeBuffer } = recorder();
  const g = new THREE.BoxGeometry();
  const mesh = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial(), 2);
  const fade = (v: number) => new THREE.InstancedBufferAttribute(new Float32Array([v, v]), 1);
  g.setAttribute('fade', fade(0.5));
  gpu.instance(mesh, 2, Kind.Solid);
  writeBuffer.mockClear();
  gpu.instance(mesh, 1, Kind.Solid);
  expect(writeBuffer).not.toHaveBeenCalled();
  g.setAttribute('fade', fade(0.75));
  gpu.instance(mesh, 1, Kind.Solid);
  gpu.instance(mesh, 2, Kind.Solid);
  gpu.instance(mesh, 2, Kind.Solid);
  expect(writeBuffer.mock.calls.map(c => c[4])).toEqual([24, 48]);
  expect(writeBuffer.mock.lastCall![2][44]).toBe(0.75);
});

it('packs the full timing and profile of each wisp without spilling into its neighbour', () => {
  const { gpu, writeBuffer } = recorder();
  const g = new THREE.InstancedBufferGeometry();
  const mesh = new THREE.Mesh(g);
  const field = (name: string, values: number[]) =>
    g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(values), values.length / 2));
  field('aTiming', [1, 2, 3, 4, 5, 6]);
  field('aRadius', [7, 8]);
  field('aOpacity', [9, 10]);
  field('aProfile', [11, 12, 13, 14]);
  gpu.instance(mesh, 2, Kind.Wisp);
  const data = writeBuffer.mock.lastCall![2];
  expect(Array.from(data.subarray(0, 3))).toEqual([1, 2, 3]);
  expect(Array.from(data.subarray(20, 27))).toEqual([7, 9, 11, 12, 4, 5, 6]);
  expect(Array.from(data.subarray(44, 48))).toEqual([8, 10, 13, 14]);
});

it('matches a fresh pack for independently changed tube and flow attributes', () => {
  const { gpu, writeBuffer } = recorder();
  const g = new THREE.InstancedBufferGeometry();
  const mesh = new THREE.Mesh(g);
  const names = ['centreA', 'normalA', 'tangentA', 'centreB', 'normalB', 'tangentB', 'flowA', 'flowB'];
  for (const name of names) g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(4).fill(1), 4));
  gpu.instance(mesh, 1, Kind.Tube);
  for (const name of names) {
    const attr = g.attributes[name];
    attr.setXYZW(0, 5, 6, 7, 8);
    attr.needsUpdate = true;
    writeBuffer.mockClear();
    gpu.instance(mesh, 1, Kind.Tube);
    gpu.instance(mesh, 1, Kind.Tube);
    expect(writeBuffer, name).toHaveBeenCalledOnce();
    const fresh = recorder();
    fresh.gpu.instance(mesh, 1, Kind.Tube);
    expect(writeBuffer.mock.lastCall![2]).toEqual(fresh.writeBuffer.mock.lastCall![2]);
  }
});

it('replaces index storage and disposes the current resized vertex buffer once', () => {
  const { gpu } = recorder();
  const index = new THREE.Uint16BufferAttribute([0, 1, 2], 1);
  const original = gpu.index(index);
  index.array = new Uint16Array([2, 1, 0]);
  expect(gpu.index(index)).not.toBe(original);
  expect(original.destroy).toHaveBeenCalledOnce();
  const g = new THREE.BoxGeometry();
  const first = gpu.vertex(g);
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 2], 3));
  const next = gpu.vertex(g);
  g.dispose();
  expect(first.destroy).toHaveBeenCalledOnce();
  expect(next.destroy).toHaveBeenCalledOnce();
});
