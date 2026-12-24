import type { SplatData } from '../types';

/**
 * PlayCanvas SOG ("spatially ordered Gaussians", as written by splat-transform
 * and served by SuperSplat): a `meta.json` plus WebP textures holding quantised
 * means, rotations, scales and colours, one pixel per splat.
 *
 * Two layouts load from a URL:
 * - a single SOG: `…/meta.json` next to its `.webp` files;
 * - a streamed SOG with levels of detail: `…/lod-meta.json`, whose chunks are
 *   SOGs in subfolders. One level is loaded (see `SogOptions.lod`), plus
 *   the scene's environment if it has one: the sky and far surroundings,
 *   kept apart from the levels and always shown whole, as PlayCanvas does.
 *
 * SOG versions 1-3 decode (v3 stores rotations as an exponential map and
 * opacity squared). Higher-order SH (`shN`) is not loaded; strokes use the
 * base colour.
 */
export interface SogOptions {
  /** Reuse a WebGPU device to unpack WebP pixels. Omit for automatic selection, null for WebGL2. */
  device?: GPUDevice | null;
  /**
   * Level of detail for a streamed SOG: 0 is the finest. By default the finest
   * level with at most `maxSplats` splats. A selector can inspect the
   * manifest and choose a level without fetching it a second time. Counts
   * exclude the environment. The suggestion reserves space for it within
   * `capacity`, and the selector receives its count as a third argument.
   */
  lod?: number | ((counts: readonly number[], suggested: number, environment: number) => number);
  /** Splat budget used to pick a level when `lod` isn't given (default 1.5M). */
  maxSplats?: number;
  /** Hard limit including the environment. Checked before any WebP decode. */
  capacity?: number;
  /**
   * Load a streamed SOG's environment (sky and far surroundings), if it has
   * one (default true). Its splats go at the end; see `SplatData.environment`.
   */
  environment?: boolean;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

interface SogMeta {
  version?: number;
  count: number;
  means: { mins: number[]; maxs: number[]; files: string[] };
  scales: { codebook?: number[]; mins?: number[]; maxs?: number[]; files: string[] };
  quats: { files: string[] };
  sh0: { codebook?: number[]; mins?: number[]; maxs?: number[]; files: string[] };
}

interface LodNode {
  children?: LodNode[];
  lods?: Record<string, { file: number; offset: number; count: number }>;
}

interface LodMeta {
  counts?: number[];
  lodLevels: number;
  filenames: string[];
  tree: LodNode;
  /** The environment SOG's `meta.json`, relative to `lod-meta.json`. */
  environment?: string;
}

export const isSogUrl = (url: string) => /(^|\/)(lod-)?meta\.json(\?|#|$)/i.test(url);

export async function loadSogUrl(url: string, opts: SogOptions = {}): Promise<SplatData> {
  opts.signal?.throwIfAborted();
  // A viewer lends us its device. Standalone loads share one device across
  // all chunks of this scene and release it as soon as the load finishes.
  let device = opts.device;
  if (device === undefined && typeof navigator !== 'undefined' && navigator.gpu) {
    try {
      device = await (await navigator.gpu.requestAdapter())?.requestDevice();
    } catch {
      // A browser may expose navigator.gpu without a usable adapter.
    }
  }
  // A failed texture must also stop its siblings in a standalone SOG.
  // Only cancel our own work, never the caller's signal.
  const controller = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
  try {
    signal.throwIfAborted();
    return await loadScene(url, opts, signal, device);
  } finally {
    controller.abort();
    if (!opts.device) device?.destroy();
  }
}

async function loadScene(url: string, opts: SogOptions, signal: AbortSignal, device?: GPUDevice | null): Promise<SplatData> {
  const json = (await (await get(url, signal)).json()) as SogMeta | LodMeta;
  signal.throwIfAborted();
  if (!('filenames' in json)) {
    const progress = new Progress(1, opts.onProgress);
    const data = allocate(json.count, opts.capacity);
    await decodePart(url, json, data, 0, progress, device, signal);
    return data;
  }

  const counts = levelCounts(json);
  const base = new URL(url, location.href);
  const environment = opts.environment !== false && json.environment;
  const skyUrl = environment && isSogUrl(environment) ? new URL(environment, base).href : null;
  if (environment && !skyUrl) console.warn(`sploot: skipping environment ${environment} (only meta.json SOGs load)`);

  async function manifest(part: string) {
    const meta: SogMeta = await (await get(part, signal)).json();
    signal.throwIfAborted();
    if (!Number.isSafeInteger(meta.count) || meta.count < 0) throw new Error('sploot: invalid SOG part count');
    return meta;
  }

  // The sky is shared by all levels. Read its count before choosing a
  // level only when needed. Explicit levels can still fetch in parallel.
  const needSkyCount = typeof opts.lod === 'function' || (opts.lod == null && opts.capacity != null);
  const sky = skyUrl && needSkyCount ? await manifest(skyUrl) : null;
  const reserved = sky?.count ?? 0;
  const suggested = pickLevel(counts, Math.min(opts.maxSplats ?? 1.5e6, (opts.capacity ?? Infinity) - reserved));
  const lod = typeof opts.lod === 'function' ? opts.lod(counts, suggested, reserved) : opts.lod ?? suggested;
  if (!Number.isInteger(lod) || lod < 0 || lod >= counts.length)
    throw new Error(`sploot: no LOD ${lod} (0-${counts.length - 1})`);
  const files = new Set<number>();
  visitLods(json.tree, lods => {
    if (lods[lod]) files.add(lods[lod].file);
  });
  const urls = [...files].sort((a, b) => a - b).map(f => {
    const name = json.filenames[f];
    if (!Number.isInteger(f) || typeof name !== 'string' || !name) throw new Error('sploot: invalid SOG part reference');
    return new URL(name, base).href;
  });
  if (skyUrl) urls.push(skyUrl);

  // Read the small manifests first so every part can decode directly into
  // its final slice. The sky is last regardless of network completion order.
  const manifests = new Array<SogMeta>(urls.length);
  // Five image decoders per part. Share the three slots with the environment.
  async function eachPart(job: (index: number) => Promise<void>) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, urls.length) }, async () => {
      while (next < urls.length) {
        signal.throwIfAborted();
        await job(next++);
      }
    }));
    signal.throwIfAborted();
  }
  await eachPart(async i => {
    manifests[i] = sky && i === files.size ? sky : await manifest(urls[i]);
  });
  let count = 0;
  const offsets = manifests.map(part => {
    const start = count;
    count += part.count;
    return start;
  });
  const data = allocate(count, opts.capacity);
  const progress = new Progress(manifests.length, opts.onProgress);
  await eachPart(i => decodePart(urls[i], manifests[i], data, offsets[i], progress, device, signal));
  if (skyUrl) data.environment = manifests[files.size].count;
  return data;
}

function visitLods(node: LodNode, visit: (lods: NonNullable<LodNode['lods']>) => void) {
  if (node.lods) visit(node.lods);
  node.children?.forEach(child => visitLods(child, visit));
}

function levelCounts({ counts, lodLevels, tree }: LodMeta): number[] {
  // Older SuperSplat manifests only give counts per region. Regions can
  // share a file and some omit the coarsest levels, so sum each range.
  if (counts === undefined) {
    const totals: number[] = [];
    visitLods(tree, lods => {
      for (const [key, { count }] of Object.entries(lods)) {
        const level = Number(key);
        if (!Number.isSafeInteger(level) || level < 0 || level >= lodLevels || !Number.isSafeInteger(count) || count < 0)
          throw new Error('sploot: invalid SOG level counts');
        totals[level] = (totals[level] ?? 0) + count;
      }
    });
    counts = totals;
  }
  if (!Array.isArray(counts) || !counts.length || counts.length !== lodLevels)
    throw new Error('sploot: invalid SOG level counts');
  for (const count of counts) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('sploot: invalid SOG level counts');
  }
  return counts;
}

function pickLevel(counts: number[], max: number) {
  for (let i = 0; i < counts.length; i++) if (counts[i] <= max) return i;
  return counts.length - 1;
}

async function decodePart(metaUrl: string, meta: SogMeta, data: SplatData, start: number,
  progress: Progress, device?: GPUDevice | null, signal?: AbortSignal) {
  const base = new URL(metaUrl, location.href);
  const tex = (name: string) => fetchPixels(new URL(name, base).href, progress, device, signal);
  const [ml, mu, q, s, c] = await Promise.all([
    tex(meta.means.files[0]),
    tex(meta.means.files[1]),
    tex(meta.quats.files[0]),
    tex(meta.scales.files[0]),
    tex(meta.sh0.files[0]),
  ]);

  signal?.throwIfAborted();
  const n = meta.count, end = start + n;
  if ([ml, mu, q, s, c].some(pixels => pixels.length < n * 4))
    throw new Error(`sploot: SOG texture has fewer pixels than the ${n} splats in ${metaUrl}`);
  const positions = data.positions.subarray(start * 3, end * 3);
  const scales = data.scales.subarray(start * 3, end * 3);
  const rotations = data.rotations.subarray(start * 4, end * 4);
  const colors = data.colors.subarray(start * 4, end * 4);

  const { mins, maxs } = meta.means;
  const { scale, rgb, alpha, version } = decodeTables(meta);
  const R2 = Math.SQRT2;
  const qv = [0, 0, 0, 0];
  const abc = [0, 0, 0];

  // Decode into the final arrays in short slices. Big parts otherwise
  // monopolise the main thread even after the user chooses another scene.
  let deadline = performance.now() + 5;
  for (let i = 0; i < n; i++) {
    if ((i & 8191) === 0 && performance.now() >= deadline) {
      await new Promise(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      deadline = performance.now() + 5;
    }
    const p = i * 4;
    for (let a = 0; a < 3; a++) {
      // 16-bit position per axis, quantised in log space: sign(v)·(e^|v| − 1).
      const t = ((mu[p + a] << 8) | ml[p + a]) / 65535;
      const v = mins[a] + (maxs[a] - mins[a]) * t;
      positions[i * 3 + a] = Math.sign(v) * (Math.exp(Math.abs(v)) - 1);
      scales[i * 3 + a] = scale[256 * a + s[p + a]];
      colors[p + a] = rgb[256 * a + c[p + a]];
    }
    colors[p + 3] = alpha[c[p + 3]];

    if (version >= 3) {
      // A 24-bit exponential map: p = (b − 128)/127, rotation by |p|·π about p.
      // q = (cos t, sin t · p/|p|) with t = |p|·π/2 (w,x,y,z order).
      const x = (q[p] - 128) / 127, y = (q[p + 1] - 128) / 127, z = (q[p + 2] - 128) / 127;
      const len = Math.hypot(x, y, z);
      const t = len * (Math.PI / 2);
      const k = len > 1e-6 ? Math.sin(t) / len : Math.PI / 2;
      qv[0] = Math.cos(t);
      qv[1] = x * k;
      qv[2] = y * k;
      qv[3] = z * k;
    } else {
      // Smallest-three quaternion (w,x,y,z order); alpha holds 252 + the index of
      // the dropped (largest) component.
      const mode = q[p + 3] - 252;
      const x = (q[p] / 255 - 0.5) * R2;
      const y = (q[p + 1] / 255 - 0.5) * R2;
      const z = (q[p + 2] / 255 - 0.5) * R2;
      const d = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z));
      abc[0] = x;
      abc[1] = y;
      abc[2] = z;
      for (let j = 0, k = 0; j < 4; j++) qv[j] = j === mode ? d : abc[k++];
    }
    rotations[p] = qv[0];
    rotations[p + 1] = qv[1];
    rotations[p + 2] = qv[2];
    rotations[p + 3] = qv[3];
  }
}

/** Each byte has only 256 possible values. Store the final float32 or
 * rounded colour once per part, with separate ranges for each v1 axis. */
function decodeTables(meta: SogMeta) {
  const scaleOf = decoder(meta.scales);
  const dcOf = decoder(meta.sh0);
  const SH_C0 = 0.28209479177387814;
  // v1 has no version field and min/max ranges instead of codebooks.
  const version = meta.version ?? (meta.sh0.codebook ? 2 : 1);
  const sh0Lo = meta.sh0.mins ?? [0, 0, 0, 0], sh0Hi = meta.sh0.maxs ?? [0, 0, 0, 0];
  const scale = new Float32Array(3 * 256);
  const rgb = new Uint8Array(3 * 256);
  const alpha = new Uint8Array(256);
  for (let b = 0; b < 256; b++) {
    for (let a = 0; a < 3; a++) {
      scale[256 * a + b] = Math.exp(scaleOf(b, a));
      const dc = 0.5 + SH_C0 * dcOf(b, a);
      rgb[256 * a + b] = dc <= 0 ? 0 : dc >= 1 ? 255 : Math.round(dc * 255);
    }
    if (version >= 3) {
      // Squared opacity can exceed 1 for merged splats.
      const o = (1.25 * b) / 255;
      alpha[b] = Math.min(255, Math.round(o * o * 255));
    } else if (version === 1) {
      // A logit, quantised between sh0's 4th min and max.
      const l = sh0Lo[3] + ((sh0Hi[3] - sh0Lo[3]) * b) / 255;
      alpha[b] = Math.round(255 / (1 + Math.exp(-l)));
    } else alpha[b] = b;
  }
  return { scale, rgb, alpha, version };
}

/** Codebook (SOG v2) or min/max (v1) dequantisation of one byte. */
function decoder(m: { codebook?: number[]; mins?: number[]; maxs?: number[] }) {
  if (m.codebook) {
    const cb = Float32Array.from(m.codebook);
    return (b: number) => cb[b];
  }
  const lo = m.mins ?? [0, 0, 0];
  const hi = m.maxs ?? [1, 1, 1];
  return (b: number, a: number) => lo[a] + ((hi[a] - lo[a]) * b) / 255;
}

function allocate(count: number, capacity = Infinity): SplatData {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('sploot: invalid SOG count');
  if (count > capacity) throw new Error(`sploot: ${count} splats exceed the GPU budget of ${capacity}. Try a coarser level of detail.`);
  return {
    count,
    positions: new Float32Array(count * 3),
    scales: new Float32Array(count * 3),
    rotations: new Float32Array(count * 4),
    colors: new Uint8Array(count * 4),
  };
}

async function get(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`sploot: ${res.status} loading ${url}`);
  return res;
}

/** Count each transfer, including parts that haven't started. Until every
 * size is known, report bytes only instead of repeatedly reaching 100%. */
class Progress {
  private loaded = 0;
  private total = 0;
  private unknown: number;
  constructor(parts: number, private cb?: (loaded: number, total: number) => void) {
    this.unknown = parts * 5;
  }
  get enabled() {
    return !!this.cb;
  }
  size(bytes: number) {
    this.total += bytes;
    this.unknown--;
  }
  add(bytes: number) {
    this.loaded += bytes;
    this.cb?.(this.loaded, this.unknown || this.loaded > this.total ? 0 : this.total);
  }
}

async function fetchPixels(url: string, progress: Progress, device?: GPUDevice | null, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await get(url, signal);
  const total = res.headers.has('content-encoding') ? 0 : Number(res.headers.get('content-length')) || 0;
  if (total) progress.size(total);
  let blob: Blob;
  // Let the browser own the response bytes unless we need chunk progress.
  if (res.body && progress.enabled) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      chunks.push(value);
      progress.add(value.byteLength);
    }
    blob = new Blob(chunks as BlobPart[], { type: 'image/webp' });
  } else {
    blob = await res.blob();
    signal?.throwIfAborted();
    progress.add(blob.size);
  }
  if (!total) {
    progress.size(blob.size);
    progress.add(0);
  }
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    signal?.throwIfAborted();
    return device ? await gpuPixels(device, bmp) : glPixels(bmp);
  } finally {
    bmp.close();
  }
}

// SOG stores data in all four channels, even when alpha is zero. Copy the
// unpremultiplied bitmap directly, avoiding the rounding of a 2D canvas.
async function gpuPixels(device: GPUDevice, bmp: ImageBitmap): Promise<Uint8Array> {
  const { width, height } = bmp;
  const row = width * 4;
  const bytesPerRow = Math.ceil(row / 256) * 256;
  const size = bytesPerRow * height;
  if (Math.max(width, height) > device.limits.maxTextureDimension2D || size > device.limits.maxBufferSize)
    throw Error('sploot: SOG texture exceeds the WebGPU device limits');
  const texture = device.createTexture({
    size: [width, height], format: 'rgba8unorm',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const buffer = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    device.queue.copyExternalImageToTexture({ source: bmp }, { texture, premultipliedAlpha: false }, [width, height]);
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const padded = new Uint8Array(buffer.getMappedRange());
    if (row === bytesPerRow) return padded.slice();
    const bytes = new Uint8Array(row * height);
    for (let y = 0; y < height; ++y) bytes.set(padded.subarray(y * bytesPerRow, y * bytesPerRow + row), y * row);
    return bytes;
  } finally {
    buffer.destroy();
    texture.destroy();
  }
}

// Keep the same unpremultiplied byte layout in the WebGL2 viewer.
let glCache: WebGL2RenderingContext | null = null;
function glPixels(bmp: ImageBitmap): Uint8Array {
  // A lost offscreen context can outlive the viewer that first used it.
  // readPixels silently leaves the output full of zeros on that context.
  if (glCache?.isContextLost()) glCache = null;
  const gl = (glCache ??= new OffscreenCanvas(1, 1).getContext('webgl2') as WebGL2RenderingContext | null);
  if (!gl) throw new Error('sploot: WebGL2 is needed to decode SOG textures');
  if (Math.max(bmp.width, bmp.height) > gl.getParameter(gl.MAX_TEXTURE_SIZE))
    throw new Error('sploot: SOG texture exceeds the WebGL2 device limits');
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  try {
    if (!tex || !fbo) throw new Error('sploot: could not allocate SOG texture');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const out = new Uint8Array(bmp.width * bmp.height * 4);
    gl.readPixels(0, 0, bmp.width, bmp.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('sploot: could not read SOG texture');
    return out;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
  }
}
