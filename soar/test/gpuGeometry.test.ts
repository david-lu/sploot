import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { Geometry, Kind } from '../src/gpu/geometry';

afterEach(() => { vi.unstubAllGlobals(); });

it('uploads changed pencil instances without repacking their static vertices', () => {
  vi.stubGlobal('GPUBufferUsage', { VERTEX: 1, STORAGE: 2, COPY_DST: 4 });
  const writeBuffer = vi.fn();
  const gpu = new Geometry({
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size }),
    queue: { writeBuffer },
  } as unknown as GPUDevice);
  const geometry = new THREE.InstancedBufferGeometry();
  const positions = new THREE.Float32BufferAttribute([1, 2, 3], 3);
  geometry.setAttribute('position', positions);
  const instances = new THREE.InstancedInterleavedBuffer(new Float32Array(22), 22);
  for (let i = 0; i < 4; i++) {
    geometry.setAttribute('m' + i, new THREE.InterleavedBufferAttribute(instances, 4, 4 * i));
  }
  geometry.setAttribute('color', new THREE.InterleavedBufferAttribute(instances, 3, 16));
  const mesh = new THREE.Mesh(geometry);
  const vertices = gpu.vertex(geometry);
  const transforms = gpu.instance(mesh, 1, Kind.Pencil);
  writeBuffer.mockClear();
  geometry.attributes.color.setXYZ(0, 1, 0, 0);
  instances.needsUpdate = true;
  gpu.vertex(geometry);
  gpu.instance(mesh, 1, Kind.Pencil);
  expect(writeBuffer).toHaveBeenCalledTimes(1);
  expect(writeBuffer.mock.calls[0][0]).toBe(transforms);
  expect(writeBuffer.mock.calls[0][2][16]).toBe(1);
  positions.needsUpdate = true;
  gpu.vertex(geometry);
  expect(writeBuffer.mock.calls[1][0]).toBe(vertices);
});
