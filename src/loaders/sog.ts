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
 * Higher-order SH (`shN`) is not loaded; strokes use the base colour.
 */
export interface SogOptions {
  /**
   * Level of detail for a streamed SOG: 0 is the finest. By default the finest
   * level with at most `maxSplats` splats.
   */
  lod?: number;
  /** Splat budget used to pick a level when `lod` isn't given (default 1.5M). */
  maxSplats?: number;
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
  counts: number[];
  lodLevels: number;
  filenames: string[];
  tree: LodNode;
  /** The environment SOG's `meta.json`, relative to `lod-meta.json`. */
  environment?: string;
}

export const isSogUrl = (url: string) => /(^|\/)(lod-)?meta\.json(\?|#|$)/i.test(url);

export async function loadSogUrl(url: string, opts: SogOptions = {}): Promise<SplatData> {
  const progress = new Progress(opts.onProgress);
  const json = (await (await get(url, opts.signal)).json()) as SogMeta | LodMeta;
  if (!('filenames' in json)) return loadSog(url, json, progress, opts.signal);

  const lod = opts.lod ?? pickLevel(json.counts, opts.maxSplats ?? 1.5e6);
  if (lod < 0 || lod >= json.lodLevels) throw new Error(`sploot: no LOD ${lod} (0-${json.lodLevels - 1})`);
  const files = new Set<number>();
  const walk = (n: LodNode) => {
    const l = n.lods?.[lod];
    if (l) files.add(l.file);
    n.children?.forEach(walk);
  };
  walk(json.tree);
  const base = new URL(url, location.href);
  const part = async (name: string) => {
    const u = new URL(name, base).href;
    const meta = (await (await get(u, opts.signal)).json()) as SogMeta;
    return loadSog(u, meta, progress, opts.signal);
  };
  let env: Promise<SplatData> | null = null;
  if (json.environment && opts.environment !== false) {
    // (A bundled `.sog` environment isn't read yet, only the meta.json layout.)
    if (isSogUrl(json.environment)) env = part(json.environment);
    else console.warn(`sploot: skipping environment ${json.environment} (only meta.json SOGs load)`);
  }
  const [parts, sky] = await Promise.all([Promise.all([...files].sort((a, b) => a - b).map((f) => part(json.filenames[f]))), env]);
  if (!sky) return concat(parts);
  return { ...concat([...parts, sky]), environment: sky.count };
}

function pickLevel(counts: number[], max: number) {
  for (let i = 0; i < counts.length; i++) if (counts[i] <= max) return i;
  return counts.length - 1;
}

async function loadSog(metaUrl: string, meta: SogMeta, progress: Progress, signal?: AbortSignal): Promise<SplatData> {
  const base = new URL(metaUrl, location.href);
  const tex = (name: string) => fetchPixels(new URL(name, base).href, progress, signal);
  const [ml, mu, q, s, c] = await Promise.all([
    tex(meta.means.files[0]),
    tex(meta.means.files[1]),
    tex(meta.quats.files[0]),
    tex(meta.scales.files[0]),
    tex(meta.sh0.files[0]),
  ]);

  const n = meta.count;
  const positions = new Float32Array(n * 3);
  const scales = new Float32Array(n * 3);
  const rotations = new Float32Array(n * 4);
  const colors = new Uint8Array(n * 4);

  const { mins, maxs } = meta.means;
  const scaleOf = decoder(meta.scales);
  const dcOf = decoder(meta.sh0);
  const SH_C0 = 0.28209479177387814;
  const R2 = Math.SQRT2;
  const qv = [0, 0, 0, 0];
  const abc = [0, 0, 0];

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    for (let a = 0; a < 3; a++) {
      // 16-bit position per axis, quantised in log space: sign(v)·(e^|v| − 1).
      const t = ((mu[p + a] << 8) | ml[p + a]) / 65535;
      const v = mins[a] + (maxs[a] - mins[a]) * t;
      positions[i * 3 + a] = Math.sign(v) * (Math.exp(Math.abs(v)) - 1);
      scales[i * 3 + a] = Math.exp(scaleOf(s[p + a], a));
      const dc = 0.5 + SH_C0 * dcOf(c[p + a], a);
      colors[p + a] = dc <= 0 ? 0 : dc >= 1 ? 255 : Math.round(dc * 255);
    }
    colors[p + 3] = c[p + 3];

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
    rotations.set(qv, i * 4);
  }
  return { count: n, positions, scales, rotations, colors };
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

function concat(parts: SplatData[]): SplatData {
  if (parts.length === 1) return parts[0];
  const count = parts.reduce((s, p) => s + p.count, 0);
  const out: SplatData = {
    count,
    positions: new Float32Array(count * 3),
    scales: new Float32Array(count * 3),
    rotations: new Float32Array(count * 4),
    colors: new Uint8Array(count * 4),
  };
  let o = 0;
  for (const p of parts) {
    out.positions.set(p.positions, o * 3);
    out.scales.set(p.scales, o * 3);
    out.rotations.set(p.rotations, o * 4);
    out.colors.set(p.colors, o * 4);
    o += p.count;
  }
  return out;
}

async function get(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`sploot: ${res.status} loading ${url}`);
  return res;
}

/** Byte progress summed over every file of the load. */
class Progress {
  private loaded = new Map<string, number>();
  private totals = new Map<string, number>();
  constructor(private cb?: (loaded: number, total: number) => void) {}
  update(url: string, loaded: number, total?: number) {
    if (!this.cb) return;
    this.loaded.set(url, loaded);
    if (total) this.totals.set(url, total);
    let l = 0;
    let t = 0;
    for (const v of this.loaded.values()) l += v;
    for (const v of this.totals.values()) t += v;
    this.cb(l, t);
  }
}

async function fetchPixels(url: string, progress: Progress, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await get(url, signal);
  const total = Number(res.headers.get('content-length')) || 0;
  let blob: Blob;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      progress.update(url, loaded, total);
    }
    blob = new Blob(chunks as BlobPart[], { type: 'image/webp' });
  } else {
    blob = await res.blob();
  }
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    return readPixels(bmp);
  } finally {
    bmp.close();
  }
}

// A 2D canvas stores premultiplied colour, which would wreck the colour of
// faint splats (opacity lives in the alpha channel), so pixels are read back
// through WebGL with premultiplication and colour conversion off.
let glCache: WebGL2RenderingContext | null = null;
function readPixels(bmp: ImageBitmap): Uint8Array {
  const gl = (glCache ??= new OffscreenCanvas(1, 1).getContext('webgl2') as WebGL2RenderingContext | null);
  if (!gl) throw new Error('sploot: WebGL2 is needed to decode SOG textures');
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const out = new Uint8Array(bmp.width * bmp.height * 4);
  gl.readPixels(0, 0, bmp.width, bmp.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(tex);
  return out;
}
