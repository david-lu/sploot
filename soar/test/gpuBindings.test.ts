import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { Binding } from '../src/gpu/binding';
import { Textures } from '../src/gpu/textures';

afterEach(() => vi.unstubAllGlobals());

it('validates every resource, buffer range and layout used by a cached group', () => {
  const binding = new Binding();
  const createBindGroup = vi.fn(() => ({}));
  const device = { createBindGroup } as unknown as GPUDevice;
  const layout = {} as GPUBindGroupLayout;
  const buffer = {} as GPUBuffer;
  const views = Array.from({ length: 8 }, () => ({} as GPUTextureView));
  const draw = (size = 32) => binding.get(device, layout, { buffer, size }, ...views);
  let group = draw();
  for (let i = 0; i < views.length; i++) {
    expect(draw()).toBe(group);
    views[i] = {} as GPUTextureView;
    const updated = draw();
    expect(updated).not.toBe(group);
    group = updated;
  }
  expect(draw(64)).not.toBe(group);
  binding.get(device, {} as GPUBindGroupLayout, { buffer, size: 64 }, ...views);
  expect(createBindGroup).toHaveBeenCalledTimes(11);
});

it('refreshes image and volume views and retires the replaced textures', () => {
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
  const createTexture = vi.fn(() => ({ createView: () => ({}), destroy: vi.fn() }));
  const textures = new Textures({
    createTexture, createShaderModule: vi.fn(), createRenderPipeline: vi.fn(),
    createCommandEncoder: () => ({ finish: vi.fn() }),
    queue: { writeTexture: vi.fn(), submit: vi.fn() },
  } as unknown as GPUDevice);
  const map = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const shelter = new THREE.Data3DTexture(new Uint8Array(4), 1, 1, 1);
  createTexture.mockClear();
  const a = textures.view(map), b = textures.shelter(shelter);
  expect(textures.view(map)).toBe(a);
  expect(textures.shelter(shelter)).toBe(b);
  map.image.data = new Uint8Array(4);
  shelter.needsUpdate = true;
  expect(textures.view(map)).not.toBe(a);
  expect(textures.shelter(shelter)).not.toBe(b);
  map.dispose();
  shelter.dispose();
  expect(createTexture).toHaveBeenCalledTimes(4);
  for (const texture of createTexture.mock.results) expect(texture.value.destroy).toHaveBeenCalledOnce();
});
