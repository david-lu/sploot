/**
 * Equirectangular skies (HDRIs) to show behind a scene: a Radiance `.hdr`
 * (RGBE, flat or run-length encoded) or any image the browser decodes
 * (JPEG, PNG, WebP, AVIF). Big panoramas are shrunk to fit a texture.
 */
export interface SkyImage {
  width: number;
  height: number;
  /** `hdr`: linear RGB as half floats (Uint16Array, 3 per pixel). `image`: the decoded picture. */
  hdr: Uint16Array | null;
  image: ImageBitmap | null;
}

export interface SkyOptions {
  /** Brightness in stops: +1 doubles it (default 0). */
  exposure: number;
  /** Degrees the sky turns around the up axis (default 0). */
  rotation: number;
}

export const defaultSky: SkyOptions = { exposure: 0, rotation: 0 };

/** Load a sky from a URL, File/Blob or ArrayBuffer, at most `maxWidth` pixels wide. */
export async function loadSky(src: string | Blob | ArrayBuffer, maxWidth = 4096, signal?: AbortSignal): Promise<SkyImage> {
  signal?.throwIfAborted();
  let buf: ArrayBuffer;
  let name = '';
  if (typeof src === 'string') {
    const res = await fetch(src, { signal, mode: 'cors' });
    if (!res.ok) throw new Error(`sploot: ${res.status} loading ${src}`);
    buf = await res.arrayBuffer();
    name = src;
  } else if (src instanceof ArrayBuffer) {
    buf = src;
  } else {
    buf = await src.arrayBuffer();
    name = (src as File).name ?? '';
  }
  signal?.throwIfAborted();
  if (isHdr(buf) || /\.hdr(\?|#|$)/i.test(name)) return parseHdr(buf, maxWidth);
  const blob = new Blob([buf]);
  let bmp = await createImageBitmap(blob, { colorSpaceConversion: 'default' });
  if (bmp.width > maxWidth) {
    const w = maxWidth, h = Math.max(1, Math.round((bmp.height * maxWidth) / bmp.width));
    bmp.close();
    signal?.throwIfAborted();
    bmp = await createImageBitmap(blob, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  }
  if (signal?.aborted) {
    bmp.close();
    signal.throwIfAborted();
  }
  return { width: bmp.width, height: bmp.height, hdr: null, image: bmp };
}

function isHdr(buf: ArrayBuffer) {
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(10, buf.byteLength)));
  return head.startsWith('#?RADIANCE') || head.startsWith('#?RGBE');
}

/**
 * Radiance RGBE. Rows are box-filtered down by a whole factor until the
 * picture is at most `maxWidth` wide, one scanline at a time, so even very
 * large files need little memory.
 */
export function parseHdr(buf: ArrayBuffer, maxWidth = 4096): SkyImage {
  const bytes = new Uint8Array(buf);
  let pos = 0;
  const line = () => {
    let s = '';
    while (pos < bytes.length && bytes[pos] !== 0x0a) s += String.fromCharCode(bytes[pos++]);
    pos++;
    return s.replace(/\r$/, '');
  };
  if (!/^#\?(RADIANCE|RGBE)/.test(line())) throw new Error('sploot: not a Radiance .hdr file');
  for (;;) {
    const l = line();
    if (pos >= bytes.length) throw new Error('sploot: .hdr header has no end');
    if (l === '') break;
    if (l.startsWith('FORMAT=') && l !== 'FORMAT=32-bit_rle_rgbe') throw new Error(`sploot: unsupported .hdr ${l}`);
  }
  const m = line().match(/^([-+])Y\s+(\d+)\s+([-+])X\s+(\d+)$/);
  if (!m) throw new Error('sploot: unsupported .hdr orientation');
  const H = Number(m[2]), W = Number(m[4]);
  if (!W || !H || !Number.isSafeInteger(W * H)) throw new Error('sploot: invalid .hdr dimensions');
  const flipY = m[1] === '+', flipX = m[3] === '-';
  const f = Math.max(1, Math.ceil(W / maxWidth));
  const w = Math.floor(W / f), h = Math.max(1, Math.floor(H / f));
  const acc = new Float32Array(w * h * 3);
  const row = new Uint8Array(W * 4);

  for (let y = 0; y < H; y++) {
    pos = readScanline(bytes, pos, row, W);
    const oy = Math.floor((flipY ? H - 1 - y : y) / f);
    if (oy >= h) continue;
    for (let x = 0; x < W; x++) {
      const ox = Math.floor((flipX ? W - 1 - x : x) / f);
      if (ox >= w) continue;
      const e = row[x * 4 + 3];
      if (!e) continue;
      const k = Math.pow(2, e - 136); // 2^(e-128) / 256
      const o = (oy * w + ox) * 3;
      acc[o] += row[x * 4] * k;
      acc[o + 1] += row[x * 4 + 1] * k;
      acc[o + 2] += row[x * 4 + 2] * k;
    }
  }
  const hdr = new Uint16Array(w * h * 3);
  const inv = 1 / (f * f);
  for (let i = 0; i < hdr.length; i++) hdr[i] = toHalf(acc[i] * inv);
  return { width: w, height: h, hdr, image: null };
}

/** One RGBE scanline (new-style RLE, or flat) into `out`; returns the position after it. */
function readScanline(b: Uint8Array, pos: number, out: Uint8Array, W: number): number {
  const rle = W >= 8 && W < 0x8000 && b[pos] === 2 && b[pos + 1] === 2 && !(b[pos + 2] & 0x80);
  if (!rle) {
    out.set(b.subarray(pos, pos + W * 4));
    if (pos + W * 4 > b.length) throw new Error('sploot: .hdr file is cut short');
    return pos + W * 4;
  }
  if (((b[pos + 2] << 8) | b[pos + 3]) !== W) throw new Error('sploot: bad .hdr scanline');
  pos += 4;
  for (let c = 0; c < 4; c++) {
    let x = 0;
    while (x < W) {
      if (pos >= b.length) throw new Error('sploot: .hdr file is cut short');
      let n = b[pos++];
      const run = n > 128;
      if (!n || x + (run ? n - 128 : n) > W) throw new Error('sploot: bad .hdr run length');
      if (pos + (run ? 1 : n) > b.length) throw new Error('sploot: .hdr file is cut short');
      if (n > 128) {
        n -= 128;
        const v = b[pos++];
        for (let i = 0; i < n; i++) out[(x++) * 4 + c] = v;
      } else {
        for (let i = 0; i < n; i++) out[(x++) * 4 + c] = b[pos++];
      }
    }
  }
  return pos;
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** Float to IEEE half (round to nearest; overflow to the largest half). */
function toHalf(v: number): number {
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const m = (mant | 0x800000) >> (1 - exp);
    return sign | ((m + 0x1000) >> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  const h = sign | (exp << 10) | (mant >> 13);
  return h + ((mant >> 12) & 1);
}

/**
 * The matrix that turns a pixel's (ndc x, ndc y, 1) into its view direction
 * in the sky's frame (y up, -z the middle of the panorama), column-major.
 */
export function skyRayMatrix(view: Float32Array, proj: Float32Array, up: [number, number, number]): Float32Array {
  // Sky frame: U up, F the panorama's centre, R to its right.
  const ul = Math.hypot(...up) || 1;
  const U = up.map((v) => v / ul);
  const ref = Math.abs(U[2]) < 0.9 ? [0, 0, -1] : [1, 0, 0];
  const d = ref[0] * U[0] + ref[1] * U[1] + ref[2] * U[2];
  let F = ref.map((v, i) => v - d * U[i]);
  const fl = Math.hypot(...F);
  F = F.map((v) => v / fl);
  const R = [F[1] * U[2] - F[2] * U[1], F[2] * U[0] - F[0] * U[2], F[0] * U[1] - F[1] * U[0]];
  // ndc → view direction → world direction (the view's rotation, transposed).
  const vd = [1 / proj[0], 1 / proj[5], -1];
  const world = (c: number) => [0, 1, 2].map((i) => view[i * 4 + c] * vd[c]); // column c of V3ᵀ·diag(vd)
  const out = new Float32Array(9);
  for (let c = 0; c < 3; c++) {
    const w = world(c);
    out[c * 3] = R[0] * w[0] + R[1] * w[1] + R[2] * w[2];
    out[c * 3 + 1] = U[0] * w[0] + U[1] * w[1] + U[2] * w[2];
    out[c * 3 + 2] = -(F[0] * w[0] + F[1] * w[1] + F[2] * w[2]);
  }
  return out;
}
