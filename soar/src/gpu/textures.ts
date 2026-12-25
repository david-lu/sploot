import * as THREE from 'three';
import { bind } from '../../engine/device';
import code from './mipmap.wgsl?raw';

const srgb = 'rgba8unorm-srgb';

export function volume(
  device: GPUDevice,
  source: THREE.Data3DTexture | THREE.DataTexture | null,
  channels: 1 | 2 | 4 = 1,
  mips = channels !== 4
) {
  const { width, height, data } = source?.image ?? { width: 1, height: 1, data: new Uint8Array(1) };
  const depth = source && 'depth' in source.image ? Number(source.image.depth) : 1;
  const size = { width, height, depthOrArrayLayers: depth };
  const mipLevelCount =
    mips && source?.generateMipmaps ? 1 + Math.floor(Math.log2(Math.max(width, height, depth))) : 1;
  const texture = device.createTexture({
    size,
    mipLevelCount,
    format: channels === 4 ? 'rgba8unorm' : channels === 2 ? 'rg8unorm' : 'r8unorm',
    dimension: depth > 1 ? '3d' : '2d',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    data as Uint8Array<ArrayBuffer>,
    { bytesPerRow: width * channels, rowsPerImage: height },
    size
  );
  // R8 has no portable storage texture format. Build the R8/RG8
  // chain once per cloud bake, preserving the field's y-fastest packing.
  let src = data as Uint8Array<ArrayBuffer>;
  let w = width,
    h = height,
    d = depth;
  for (let level = 1; level < mipLevelCount; level++) {
    const x = Math.max(1, w >> 1),
      y = Math.max(1, h >> 1),
      z = Math.max(1, d >> 1);
    const dst = new Uint8Array(x * y * z * channels);
    const dx = w > 1 ? channels : 0,
      dy = h > 1 ? w * channels : 0,
      dz = d > 1 ? w * h * channels : 0;
    // WebGL builds each level with a linear sample at the destination
    // texel centre. For odd axes a box average shifts the shadow field.
    let out = 0;
    for (let k = 0; k < z; k++) {
      const fz = ((k + 0.5) * d) / z - 0.5,
        wz = fz - Math.floor(fz);
      const plane = Math.floor(fz) * w * h;
      for (let j = 0; j < y; j++) {
        const fy = ((j + 0.5) * h) / y - 0.5,
          wy = fy - Math.floor(fy);
        const row = plane + Math.floor(fy) * w;
        for (let i = 0; i < x; i++) {
          const fx = ((i + 0.5) * w) / x - 0.5,
            wx = fx - Math.floor(fx);
          const index = (row + Math.floor(fx)) * channels;
          for (let c = 0; c < channels; c++) {
            const a = index + c,
              b = a + dz;
            const low =
              (src[a] * (1 - wx) + src[a + dx] * wx) * (1 - wy) + (src[a + dy] * (1 - wx) + src[a + dx + dy] * wx) * wy;
            const high =
              (src[b] * (1 - wx) + src[b + dx] * wx) * (1 - wy) + (src[b + dy] * (1 - wx) + src[b + dx + dy] * wx) * wy;
            dst[out++] = Math.round(low * (1 - wz) + high * wz);
          }
        }
      }
    }
    device.queue.writeTexture({ texture, mipLevel: level }, dst, { bytesPerRow: x * channels, rowsPerImage: y }, [
      x,
      y,
      z,
    ]);
    src = dst;
    w = x;
    h = y;
    d = z;
  }
  return texture;
}

const addressModes: GPUAddressMode[] = ['clamp-to-edge', 'repeat', 'mirror-repeat'];
function addressIndex(wrap?: THREE.Wrapping) {
  return wrap === THREE.RepeatWrapping ? 1 : wrap === THREE.MirroredRepeatWrapping ? 2 : 0;
}

interface Upload {
  version: number;
  source: unknown;
  format: THREE.Texture['format'];
  colour: string;
  flip: boolean;
  texture: GPUTexture;
  view: GPUTextureView;
}

function pixels(map: THREE.Texture) {
  // Data textures can replace the array without changing the image wrapper.
  return map instanceof THREE.DataTexture || map instanceof THREE.Data3DTexture ? map.image.data : map.image;
}

function current(map: THREE.Texture, old?: Upload) {
  const source = pixels(map);
  return old && old.version === map.version && old.source === source &&
    old.format === map.format && old.colour === map.colorSpace && old.flip === map.flipY ? old.view : undefined;
}

export class Textures {
  private readonly emptyVolume: GPUTextureView;
  private readonly cached = new WeakMap<THREE.Texture, Upload>();

  private store(map: THREE.Texture, texture: GPUTexture) {
    const old = this.cached.get(map);
    const view = texture.createView();
    if (!old) {
      const dispose = () => {
        this.cached.get(map)?.texture.destroy();
        this.cached.delete(map);
        map.removeEventListener('dispose', dispose);
      };
      map.addEventListener('dispose', dispose);
    }
    this.cached.set(map, {
      texture, view, version: map.version, source: pixels(map),
      format: map.format, colour: map.colorSpace, flip: map.flipY,
    });
    old?.texture.destroy();
    return view;
  }

  shelter(source?: THREE.Data3DTexture) {
    if (!source) return this.emptyVolume;
    return current(source, this.cached.get(source)) ?? this.store(source, volume(this.device, source, 4));
  }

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
    // The pencil atlas tiles along the stroke but clamps across its rows.
    const u = addressIndex(map?.wrapS), v = addressIndex(map?.wrapT);
    const maxAnisotropy = Math.min(16, Math.max(1, map?.anisotropy ?? 1));
    const key = (u * 3 + v) * 16 + maxAnisotropy;
    let sampler = this.samplers.get(key);
    if (!sampler) {
      sampler = this.device.createSampler({
        addressModeU: addressModes[u],
        addressModeV: addressModes[v],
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
    const cached = current(map, this.cached.get(map));
    if (cached) return cached;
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
      let data = map.image.data as Uint8Array<ArrayBuffer>;
      if (map.format === THREE.RGFormat || map.format === THREE.RedFormat) {
        const channels = map.format === THREE.RGFormat ? 2 : 1;
        const rgba = new Uint8Array(width * height * 4);
        for (let i = 0, j = 0; i < data.length; i += channels, j += 4) {
          rgba[j] = data[i];
          if (channels === 2) rgba[j + 1] = data[i + 1];
          rgba[j + 3] = 255;
        }
        data = rgba;
      }
      device.queue.writeTexture({ texture }, data, { bytesPerRow: width * 4 }, [width, height]);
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
    return this.store(map, texture);
  }
}
