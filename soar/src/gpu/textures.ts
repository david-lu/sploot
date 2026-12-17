import * as THREE from 'three';
import { bind } from './device';
import code from './mipmap.wgsl?raw';

const srgb = 'rgba8unorm-srgb';

export function volume(device: GPUDevice, source: THREE.Data3DTexture | THREE.DataTexture | null, channels: 1 | 4 = 1) {
  const { width, height, data } = source?.image ?? { width: 1, height: 1, data: new Uint8Array(1) };
  const depth = source && 'depth' in source.image ? Number(source.image.depth) : 1;
  const size = { width, height, depthOrArrayLayers: depth };
  const texture = device.createTexture({
    size,
    format: channels === 4 ? 'rgba8unorm' : 'r8unorm',
    dimension: depth > 1 ? '3d' : '2d',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    data as Uint8Array<ArrayBuffer>,
    { bytesPerRow: width * channels, rowsPerImage: height },
    size
  );
  return texture;
}

export class Textures {
  private readonly emptyVolume: GPUTextureView;
  private readonly volumes = new WeakMap<THREE.Data3DTexture, GPUTextureView>();

  shelter(source?: THREE.Data3DTexture) {
    if (!source) return this.emptyVolume;
    const old = this.volumes.get(source);
    if (old) return old;
    const texture = volume(this.device, source, 4);
    const view = texture.createView();
    this.volumes.set(source, view);
    source.addEventListener('dispose', () => {
      this.volumes.delete(source);
      texture.destroy();
    });
    return view;
  }

  private cached = new WeakMap<THREE.Texture, { version: number; texture: GPUTexture; view: GPUTextureView }>();
  private samplers = new Map<number, GPUSampler>();
  private white: GPUTextureView;
  private mips: GPURenderPipeline;
  private linearMips: GPURenderPipeline;

  constructor(private device: GPUDevice) {
    this.emptyVolume = device
      .createTexture({ size: [1, 1, 1], dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING })
      .createView();
    const white = device.createTexture({
      size: [1, 1],
      format: srgb,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: white }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
    this.white = white.createView();
    const module = device.createShaderModule({ code });
    const mip = (format: GPUTextureFormat) =>
      device.createRenderPipeline({
        label: 'Paint mipmaps',
        layout: 'auto',
        vertex: { module },
        fragment: { module, targets: [{ format }] },
      });
    this.mips = mip(srgb);
    this.linearMips = mip('rgba8unorm');
  }

  sampler(map?: THREE.Texture | null) {
    const repeat = map?.wrapS === THREE.RepeatWrapping;
    const maxAnisotropy = Math.min(16, Math.max(1, map?.anisotropy ?? 1));
    const key = repeat ? maxAnisotropy : -maxAnisotropy;
    let sampler = this.samplers.get(key);
    if (!sampler) {
      const address = repeat ? 'repeat' : 'clamp-to-edge';
      sampler = this.device.createSampler({
        addressModeU: address,
        addressModeV: address,
        minFilter: 'linear',
        magFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy,
      });
      this.samplers.set(key, sampler);
    }
    return sampler;
  }

  view(map?: THREE.Texture | null) {
    if (!map?.image) return this.white;
    const old = this.cached.get(map);
    if (old?.version === map.version) return old.view;
    const source = map.image as ImageBitmap;
    const { width, height } = source;
    if (!width || !height) return this.white;
    const mipLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const { device } = this;
    const linear = map.colorSpace === THREE.NoColorSpace;
    const format = linear ? 'rgba8unorm' : srgb;
    const mips = linear ? this.linearMips : this.mips;
    const texture = device.createTexture({
      size: [width, height],
      mipLevelCount,
      format,
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (map instanceof THREE.DataTexture) {
      device.queue.writeTexture({ texture }, map.image.data as Uint8Array<ArrayBuffer>, { bytesPerRow: width * 4 }, [
        width,
        height,
      ]);
    } else {
      device.queue.copyExternalImageToTexture({ source, flipY: map.flipY }, { texture }, [width, height]);
    }
    const encoder = device.createCommandEncoder();
    let view = texture.createView({ baseMipLevel: 0, mipLevelCount: 1 });
    for (let level = 1; level < mipLevelCount; level++) {
      const src = bind(device, mips.getBindGroupLayout(0), view, this.sampler());
      view = texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(mips);
      pass.setBindGroup(0, src);
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
    old?.texture.destroy();
    view = texture.createView();
    this.cached.set(map, { texture, view, version: map.version });
    if (!old)
      map.addEventListener('dispose', () => {
        this.cached.get(map)?.texture.destroy();
        this.cached.delete(map);
      });
    return view;
  }
}
