import type { BrushMask } from './catalog';
import layout from './layout.json';

/** Use the old line slots for round graphite tips. The other slots hold
 * the scanned bundles for Scratch and Crosshatch. Both renderers and dual
 * brushes use this strip, including its mipmaps on small splats. */
export function pencilStrip(image: HTMLImageElement) {
  const { width, height, families: { line: [first, count] } } = layout.pencil;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  const dst = ctx.createImageData(width, count * height);
  // Keep the grain fixed across reloads. Each layer has a different
  // distribution of bare paper, increasingly visible toward the rim.
  let seed = 17;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const grain = new Float32Array(height);
  for (let layer = 0; layer < count; layer++) {
    for (let y = 0; y < height; y++) {
      for (let i = 0; i < grain.length; i++) grain[i] = random();
      const v = (y + 0.5) / height;
      for (let x = 0; x < width; x++) {
        // The atlas is 4:1. Measure grain and radius in tip coordinates.
        const u = (x + 0.5) / width;
        const r = Math.hypot(2 * u - 1, 2 * v - 1);
        const tooth = grain[Math.floor(u * height)];
        const edge = (0.66 - r) * 6 + (tooth - 0.5) * 2.8 + random() - 0.5;
        const coverage = Math.min(1, Math.max(0, edge));
        const i = ((layer * height + y) * width + x) * 4;
        dst.data[i] = dst.data[i + 1] = dst.data[i + 2] = 255 * coverage * (0.75 + 0.25 * tooth);
        dst.data[i + 3] = 255;
      }
    }
  }
  ctx.putImageData(dst, 0, first * height);
  return canvas;
}

/** Limit both decoding work on settings from links and GPU storage per active brush. */
export const MASK_SIZE = 512;
export function validMask(mask?: BrushMask | null): mask is BrushMask {
  if (!mask || typeof mask.png !== 'string' || mask.png.length > 2_000_000 ||
      !mask.png.startsWith('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg')) return false;
  try {
    const bytes = Uint8Array.from(atob(mask.png.slice(22, 54)), c => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    return mask.width > 0 && mask.height > 0 && mask.width <= MASK_SIZE && mask.height <= MASK_SIZE &&
      view.getUint32(16) === mask.width && view.getUint32(20) === mask.height;
  } catch { return false; }
}

/** Only the masks in the active rule set live on the GPU. A late decode must
 * never put a previous brush into a slot that's already changed hands. */
export class MaskAtlas {
  private urls: string[] = [];
  private pending = Promise.resolve();
  private texture: WebGLTexture;
  constructor(private gl: WebGL2RenderingContext, private invalidate: () => void) {
    this.texture = gl.createTexture()!;
    this.bind();
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, 1, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  bind() {
    this.gl.activeTexture(this.gl.TEXTURE10);
    this.gl.bindTexture(this.gl.TEXTURE_2D_ARRAY, this.texture);
  }

  use(urls: string[]) {
    if (this.urls.length === urls.length && urls.every((url, i) => url === this.urls[i])) return this.pending;
    this.urls = urls;
    const gl = this.gl, size = urls.length ? MASK_SIZE : 1;
    this.bind();
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, size, size, urls.length || 1, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    this.pending = Promise.all(urls.map(async src => {
      const img = new Image();
      img.src = src;
      try { await img.decode(); return img; } catch { return null; }
    })).then(images => {
      if (!images.length || this.urls !== urls || gl.isContextLost()) return;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d')!;
      this.bind();
      images.forEach((img, layer) => {
        if (!img) return;
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, size, size, 1, gl.RED, gl.UNSIGNED_BYTE, canvas);
      });
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      this.invalidate();
    });
    return this.pending;
  }

  dispose() {
    this.urls = [];
    this.gl.deleteTexture(this.texture);
  }
}
