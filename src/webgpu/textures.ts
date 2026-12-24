import longUrl from '../brushes/long.png?inline';
import roundUrl from '../brushes/round.png?inline';
import pencilUrl from '../brushes/pencil.png?inline';
import charcoalUrl from '../brushes/charcoal.png?inline';
import grainUrl from '../brushes/noise.png?inline';
import layout from '../brushes/layout.json';
import { MASK_SIZE, pencilStrip } from '../brushes/masks';
import type { SkyImage } from '../sky';
import { Pipeline, type Bindings } from './pipeline';

const sampled = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
const arrayView = (t: GPUTexture) => t.createView({ dimension: '2d-array' });

export class Textures {
  readonly views: Bindings = {};
  private owned = new Map<string, GPUTexture>();
  private masks: string[] = [];
  private pending = Promise.resolve();
  private scans: Promise<void>;
  private disposed = false;
  private mip: Pipeline;
  private vol?: Uint8Array;
  skyMode = 0;
  lutSize = 0;

  constructor(
    private d: GPUDevice,
    private invalidate: () => void,
    brushes = true
  ) {
    this.mip = new Pipeline(d);
    this.put('blank', 1, 1, 'rgba8unorm');
    this.put('uDetail', 1, 1, 'r16uint');
    this.put('uDetailW', 1, 1, 'r32float');
    this.put('uLut', 1, 1, 'rgba8unorm', 1, 1, '3d');
    const blank = this.put('scan', 1, 1, 'rgba8unorm');
    d.queue.writeTexture({ texture: blank }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
    for (const k of ['uLongBrush', 'uRoundBrush', 'uPencilBrush', 'uMasks']) this.views[k] = arrayView(blank);
    for (const k of ['uCharcoal', 'uGrain', 'uSky', 'uVol']) this.views[k] = this.views.blank;
    if (!brushes) {
      this.scans = Promise.resolve();
      return;
    }
    let x = 0x9e3779b9;
    const noise = new Uint8Array(256 * 256);
    for (let i = 0; i < noise.length; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      noise[i] = x >>> 24;
    }
    this.write('uNoise', 256, 256, 'r8unorm', noise);
    this.scans = Promise.all([
      this.load('uLongBrush', longUrl, layout.long),
      this.load('uRoundBrush', roundUrl, layout.round),
      this.load('uPencilBrush', pencilUrl, layout.pencil),
      this.load('uCharcoal', charcoalUrl),
      this.load('uGrain', grainUrl),
    ]).then(() => {});
  }

  put(
    key: string,
    w: number,
    h: number,
    format: GPUTextureFormat,
    depth = 1,
    levels = 1,
    dimension: GPUTextureDimension = '2d',
    usage = sampled
  ) {
    const t = this.d.createTexture({
      label: key,
      size: [w, h, depth],
      format,
      mipLevelCount: levels,
      usage,
      dimension,
    });
    this.owned.get(key)?.destroy();
    this.owned.set(key, t);
    this.views[key] = t.createView();
    return t;
  }

  write(key: string, w: number, h: number, format: GPUTextureFormat, data: ArrayBufferView, depth = 1) {
    const t = this.put(key, w, h, format, depth, 1, depth > 1 ? '3d' : '2d');
    this.d.queue.writeTexture(
      { texture: t },
      data as ArrayBufferView<ArrayBuffer>,
      { bytesPerRow: data.byteLength / h / depth, rowsPerImage: h },
      [w, h, depth]
    );
    return t;
  }

  detail(key: string, a: Uint16Array | Float32Array | null) {
    const h = Math.max(1, Math.ceil((a?.length ?? 0) / 4096));
    const bytes = a instanceof Uint16Array || key === 'uDetail' ? 2 : 4;
    const format = bytes === 2 ? 'r16uint' : 'r32float';
    let t = this.owned.get(key);
    if (t?.width !== 4096 || t.height !== h) t = this.put(key, 4096, h, format);
    if (a) {
      const data = bytes === 2 ? new Uint16Array(h * 4096) : new Float32Array(h * 4096);
      data.set(a);
      this.d.queue.writeTexture({ texture: t }, data, { bytesPerRow: 4096 * bytes }, [4096, h]);
    }
  }

  volumetric(data: Uint8Array) {
    if (this.vol === data) return;
    this.vol = data;
    this.write('uVol', data.length / 8, 2, 'rgba8unorm', data);
  }

  sky(s: SkyImage | null) {
    if (s?.hdr) {
      const pixels = new Uint16Array(s.width * s.height * 4);
      for (let i = 0; i < s.width * s.height; i++) {
        pixels[i * 4] = s.hdr[i * 3];
        pixels[i * 4 + 1] = s.hdr[i * 3 + 1];
        pixels[i * 4 + 2] = s.hdr[i * 3 + 2];
        pixels[i * 4 + 3] = 0x3c00;
      }
      this.write('uSky', s.width, s.height, 'rgba16float', pixels);
      this.skyMode = 2;
    } else if (s?.image) {
      const texture = this.put(
        'uSky',
        s.width,
        s.height,
        'rgba8unorm',
        1,
        1,
        '2d',
        sampled | GPUTextureUsage.RENDER_ATTACHMENT
      );
      this.d.queue.copyExternalImageToTexture({ source: s.image }, { texture }, [s.width, s.height]);
      this.skyMode = 1;
    } else {
      this.skyMode = 0;
      this.views.uSky = this.views.blank;
      this.owned.get('uSky')?.destroy();
    }
    this.invalidate();
  }

  private async load(key: string, url: string, strip?: { width: number; height: number; layers: number }) {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (this.disposed) return;
    const { width, height, layers } = strip ?? { width: img.width, height: img.height, layers: 1 };
    const source = strip === layout.pencil ? pencilStrip(img) : img;
    this.images(key, width, height, layers, (_, i) => ({ source, origin: [0, i * height] }), !!strip);
    this.invalidate();
  }

  images(
    key: string,
    w: number,
    h: number,
    layers: number,
    source: (ctx: OffscreenCanvasRenderingContext2D, layer: number) => GPUCopyExternalImageSourceInfo,
    array = true
  ) {
    const texture = this.put(
      key,
      w,
      h,
      'rgba8unorm',
      layers,
      1 + Math.floor(Math.log2(Math.max(w, h))),
      '2d',
      sampled | GPUTextureUsage.RENDER_ATTACHMENT
    );
    const ctx = new OffscreenCanvas(w, h).getContext('2d')!;
    for (let i = 0; i < layers; i++)
      this.d.queue.copyExternalImageToTexture(source(ctx, i), { texture, origin: [0, 0, i] }, [w, h]);
    if (array) this.views[key] = arrayView(texture);
    this.mip.begin();
    this.mip.mipmaps(texture);
    this.mip.submit();
  }

  use(urls: string[]) {
    if (urls.length === this.masks.length && urls.every((u, i) => u === this.masks[i])) return this.pending;
    this.masks = urls;
    this.owned.get('uMasks')?.destroy();
    this.views.uMasks = arrayView(this.owned.get('scan')!);
    this.pending = Promise.all(
      urls.map(async (src) => {
        const img = new Image();
        img.src = src;
        try {
          await img.decode();
          return img;
        } catch {
          return null;
        }
      })
    ).then((images) => {
      if (this.disposed || !urls.length || this.masks !== urls) return;
      this.images('uMasks', MASK_SIZE, MASK_SIZE, urls.length, (ctx, i) => {
        ctx.clearRect(0, 0, MASK_SIZE, MASK_SIZE);
        if (images[i]) ctx.drawImage(images[i]!, 0, 0, MASK_SIZE, MASK_SIZE);
        return { source: ctx.canvas };
      });
      this.invalidate();
    });
    return this.pending;
  }

  async ready(urls: string[]) {
    await Promise.all([this.scans, this.use(urls)]);
  }
  dispose() {
    this.disposed = true;
    this.mip.dispose();
    for (const t of this.owned.values()) t.destroy();
    this.owned.clear();
  }
}
