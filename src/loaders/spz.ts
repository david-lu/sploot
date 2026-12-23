import type { SplatData } from '../types';

/**
 * Niantic's `.spz` (as written by Scaniverse, and served by StorySplat and
 * others): a header and arrays of quantised splats.
 *
 * Versions 1-3 are one gzip stream: a 16-byte header (magic `NGSP`, version,
 * splat count, SH degree, fractional bits, flags, reserved), then each array
 * for all splats in turn. Version 4 has a 32-byte plain header (the same
 * fields, then the stream count and where its table of contents starts),
 * extension records, the table (compressed and plain size of each array) and
 * each array as its own zstd frame.
 *
 * The arrays: positions (24-bit fixed point, or float16 in version 1),
 * opacities, colours (SH DC), log scales, rotations (x, y, z with w implied;
 * from version 3 the smallest three of four, 10 bits each), and SH, which is
 * skipped.
 *
 * SPZ is stored right-up-back (as three.js) unless an
 * `SPZ_ADOBE_coordinate_system` extension names another frame; either is
 * turned to right-down-front, the frame of a 3DGS `.ply`, so both load the
 * same way up.
 */
export async function parseSpz(buffer: ArrayBuffer): Promise<SplatData> {
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  if (head[0] === 0x1f && head[1] === 0x8b) return legacy(await gunzip(buffer));
  const v = new DataView(buffer);
  if (buffer.byteLength < 16 || v.getUint32(0, true) !== MAGIC) throw new Error('sploot: not an SPZ file');
  return v.getUint32(4, true) >= 4 ? zstdSpz(buffer) : legacy(buffer);
}

const MAGIC = 0x5053474e;  // "NGSP"
const COORDINATE_SYSTEM = 0xadbe0003;  // SPZ_ADOBE_coordinate_system
const RUB = 4;

interface Arrays {
  version: number; count: number; fractional: number; frame: number;
  pos: Uint8Array; alpha: Uint8Array; color: Uint8Array; scale: Uint8Array; rot: Uint8Array;
}

const shBytes = (degree: number) => [0, 9, 24, 45, 72][degree] ?? 0;

/** Versions 1-3: one stream, the header and arrays back to back, then extensions. */
function legacy(raw: ArrayBuffer): SplatData {
  const v = new DataView(raw);
  if (raw.byteLength < 16 || v.getUint32(0, true) !== MAGIC) throw new Error('sploot: not an SPZ file');
  const version = v.getUint32(4, true);
  if (version < 1 || version > 3) throw new Error(`sploot: SPZ version ${version} isn't supported`);
  const n = v.getUint32(8, true);
  const shDegree = v.getUint8(12), fractional = v.getUint8(13), flags = v.getUint8(14);
  const u = new Uint8Array(raw);
  let o = 16;
  const take = (bytes: number) => u.subarray(o, (o += bytes));
  const pos = take(n * (version === 1 ? 6 : 9));
  const alpha = take(n);
  const color = take(n * 3);
  const scale = take(n * 3);
  const rot = take(n * (version >= 3 ? 4 : 3));
  o += n * shBytes(shDegree);
  if (o > raw.byteLength) throw new Error('sploot: SPZ file is cut short');
  const frame = flags & 2 ? coordinateSystem(v, o, raw.byteLength) : RUB;
  return decode({ version, count: n, fractional, frame, pos, alpha, color, scale, rot });
}

/** Version 4: a plain header and extensions, then each array zstd-compressed on its own. */
async function zstdSpz(buffer: ArrayBuffer): Promise<SplatData> {
  const v = new DataView(buffer);
  if (buffer.byteLength < 32) throw new Error('sploot: SPZ file is cut short');
  const version = v.getUint32(4, true);
  if (version !== 4) throw new Error(`sploot: SPZ version ${version} isn't supported`);
  const n = v.getUint32(8, true);
  const fractional = v.getUint8(13), flags = v.getUint8(14), streams = v.getUint8(15);
  const toc = v.getUint32(16, true);
  if (n === 0) return { count: 0, positions: new Float32Array(), scales: new Float32Array(), rotations: new Float32Array(), colors: new Uint8Array() };
  if (streams < 5) throw new Error('sploot: SPZ file has too few arrays');
  if (toc < 32 || toc + streams * 16 > buffer.byteLength) throw new Error('sploot: SPZ table of contents is cut short');
  const frame = flags & 2 ? coordinateSystem(v, 32, toc) : RUB;
  const { decompress } = await import('fzstd');
  const arrays: Uint8Array[] = [];
  const strides = [9, 1, 3, 3, 4];
  let o = toc + streams * 16;
  for (let s = 0; s < 5; s++) {  // positions, alphas, colours, scales, rotations; SH skipped
    const size = Number(v.getBigUint64(toc + s * 16, true));
    const plain = Number(v.getBigUint64(toc + s * 16 + 8, true));
    if (!size || o + size > buffer.byteLength) throw new Error('sploot: SPZ file is cut short');
    if (plain !== n * strides[s]) throw new Error('sploot: invalid SPZ array size');
    arrays.push(decompress(new Uint8Array(buffer, o, size), new Uint8Array(plain)));
    o += size;
  }
  const [pos, alpha, color, scale, rot] = arrays;
  if (pos.length < n * 9 || alpha.length < n || color.length < n * 3 || scale.length < n * 3 || rot.length < n * 4) {
    throw new Error('sploot: SPZ arrays are cut short');
  }
  return decode({ version, count: n, fractional, frame, pos, alpha, color, scale, rot });
}

/** The frame named by an `SPZ_ADOBE_coordinate_system` record between `start` and `end`, else right-up-back. */
function coordinateSystem(v: DataView, start: number, end: number) {
  for (let o = start; o + 8 <= end;) {
    const type = v.getUint32(o, true), length = v.getUint32(o + 4, true);
    if (type === COORDINATE_SYSTEM && length >= 4 && o + 12 <= end) {
      const c = v.getUint32(o + 8, true);
      return c >= 1 && c <= 16 ? c : RUB;
    }
    o += 8 + length;
  }
  return RUB;
}

// SPZ's named frames, in its numbering (1-16): which way x, y and z point.
const FRAMES = ['LDB', 'RDB', 'LUB', 'RUB', 'LDF', 'RDF', 'LUF', 'RUF', 'LFD', 'RFD', 'LFU', 'RFU', 'LBD', 'RBD', 'LBU', 'RBU'];
// Each direction in right-down-front.
const DIRS: Record<string, [number, number, number]> = {
  R: [1, 0, 0], L: [-1, 0, 0], D: [0, 1, 0], U: [0, -1, 0], F: [0, 0, 1], B: [0, 0, -1],
};

/**
 * From a named frame to right-down-front: the matrix for positions (its
 * columns are where that frame's axes point) and the quaternion (w, x, y, z)
 * that turns each splat's orientation the same way. A mirroring frame turns
 * by the matrix negated; a splat is symmetric, so mirroring it changes nothing.
 */
function toRdf(frame: number) {
  const name = FRAMES[frame - 1] ?? 'RUB';
  const [a, b, c] = [...name].map((k) => DIRS[k]);
  const m = [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];  // row major
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const r = m.map((x) => x * det);
  return { m, q: quaternion(r) };
}

/** The unit quaternion (w, x, y, z) of a row-major rotation matrix. */
function quaternion(r: number[]): [number, number, number, number] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = r;
  const t = m00 + m11 + m22;
  let w, x, y, z;
  if (t > 0) {
    const s = 2 * Math.sqrt(t + 1);
    w = s / 4; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s; x = s / 4; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = s / 4; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = s / 4;
  }
  return [w, x, y, z];
}

// Each colour and log scale is a byte. Compute the exact float32 scale
// and rounded colour once per code, shared by all SPZ versions.
const scaleByByte = new Float32Array(256);
const colorByByte = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  scaleByByte[i] = Math.exp(i / 16 - 10);
  // SH DC scaled by 0.15 around 0.5, shown as 0.5 + C0 * dc.
  const v = (0.5 + (0.28209479177387814 * (i / 255 - 0.5)) / 0.15) * 255;
  colorByByte[i] = Math.max(0, Math.min(255, Math.round(v)));
}

function decode(a: Arrays): SplatData {
  const n = a.count;
  const positions = new Float32Array(n * 3);
  const scales = new Float32Array(n * 3);
  const rotations = new Float32Array(n * 4);
  const colors = new Uint8Array(n * 4);
  const fixed = 2 ** -a.fractional;
  const { m, q: [pw, px, py, pz] } = toRdf(a.frame);
  const pv = new DataView(a.pos.buffer, a.pos.byteOffset, a.pos.byteLength);
  const { pos: u, rot } = a;
  const p = [0, 0, 0];
  const q = [0, 0, 0, 0];  // x, y, z, w

  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      if (a.version === 1) p[k] = half(pv.getUint16(i * 6 + k * 2, true));
      else {
        const b = i * 9 + k * 3;
        // Put bit 23 in the sign position, then shift back arithmetically.
        const x = (u[b] << 8) | (u[b + 1] << 16) | (u[b + 2] << 24);
        p[k] = (x >> 8) * fixed;
      }
      scales[i * 3 + k] = scaleByByte[a.scale[i * 3 + k]];
      colors[i * 4 + k] = colorByByte[a.color[i * 3 + k]];
    }
    for (let k = 0; k < 3; k++) positions[i * 3 + k] = m[k * 3] * p[0] + m[k * 3 + 1] * p[1] + m[k * 3 + 2] * p[2];
    colors[i * 4 + 3] = a.alpha[i];

    if (a.version >= 3) {
      // Smallest three: the largest component's index in the top 2 bits, then
      // the other three (last first) as 9-bit magnitudes and a sign bit.
      const b = i * 4;
      let c = (rot[b] | (rot[b + 1] << 8) | (rot[b + 2] << 16) | (rot[b + 3] << 24)) >>> 0;
      const largest = c >>> 30;
      let sum = 0;
      for (let k = 3; k >= 0; k--) {
        if (k === largest) continue;
        const mag = c & 511, neg = (c >>> 9) & 1;
        c >>>= 10;
        const val = (Math.SQRT1_2 * mag) / 511;
        q[k] = neg ? -val : val;
        sum += val * val;
      }
      q[largest] = Math.sqrt(Math.max(0, 1 - sum));
    } else {
      const b = i * 3;
      q[0] = rot[b] / 127.5 - 1;
      q[1] = rot[b + 1] / 127.5 - 1;
      q[2] = rot[b + 2] / 127.5 - 1;
      q[3] = Math.sqrt(Math.max(0, 1 - q[0] * q[0] - q[1] * q[1] - q[2] * q[2]));
    }
    // Turned with the positions: (pw, px, py, pz) ⊗ (w, x, y, z).
    const [x, y, z, w] = q;
    rotations[i * 4 + 0] = pw * w - px * x - py * y - pz * z;
    rotations[i * 4 + 1] = pw * x + px * w + py * z - pz * y;
    rotations[i * 4 + 2] = pw * y - px * z + py * w + pz * x;
    rotations[i * 4 + 3] = pw * z + px * y - py * x + pz * w;
  }
  return { count: n, positions, scales, rotations, colors };
}

async function gunzip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function half(h: number) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}
