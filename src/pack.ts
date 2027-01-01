import { runJob } from './job';
import type { SplatData } from './types';

/** Texture width for the packed splat buffer. Each splat takes two RGBA32UI texels. */
export const TEX_WIDTH = 2048;
/** Covariance is stored scaled up so small splats keep precision in half floats. */
export const COV_SCALE = 4;

export interface PackedSplats {
  data: Uint32Array;
  width: number;
  height: number;
  /** Bounding sphere of the centres, computed while packing for the camera's far plane. */
  bounds?: { center: [number, number, number]; radius: number } | null;
}

export function halfToFloat(h: number) {
  const e = (h >> 10) & 0x1f, m = h & 0x3ff, sign = h & 0x8000 ? -1 : 1;
  if (e === 0) return sign * m * 2 ** -24;
  if (e === 31) return m ? NaN : sign * Infinity;
  return sign * (1 + m / 1024) * 2 ** (e - 15);
}

// The same implementation runs in the library and in self-contained blob workers.
function createPacking(TEX_WIDTH: number, COV_SCALE: number) {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);

  function floatToHalf(v: number): number {
    f32[0] = v;
    const x = u32[0];
    const sign = (x >>> 16) & 0x8000;
    let exp = ((x >>> 23) & 0xff) - 127 + 15;
    let mant = x & 0x7fffff;
    if (exp <= 0) {
      if (exp < -10) return sign;
      mant |= 0x800000;
      const shift = 14 - exp;
      return sign | ((mant + (1 << (shift - 1))) >>> shift);
    }
    if (exp >= 31) return sign | 0x7bff; // clamp to max finite
    mant += 0x1000; // round
    if (mant & 0x800000) {
      mant = 0;
      exp++;
      if (exp >= 31) return sign | 0x7bff;
    }
    return sign | (exp << 10) | (mant >>> 13);
  }

  const packHalf2 = (a: number, b: number) => (floatToHalf(a) | (floatToHalf(b) << 16)) >>> 0;

  const RANK_BINS = 4096;
  const MAX_LOG_ELONG = Math.log(1000);

  /** Elongation: largest / middle axis (needles high, discs and balls ~1). */
  function elongations(s: Pick<SplatData, 'count' | 'scales'>) {
    const elong = new Float32Array(s.count);
    for (let i = 0; i < s.count; i++) {
      const s0 = Math.abs(s.scales[i * 3]), s1 = Math.abs(s.scales[i * 3 + 1]), s2 = Math.abs(s.scales[i * 3 + 2]);
      const hi = Math.max(s0, s1, s2);
      const lo = Math.min(s0, s1, s2);
      const mid = s0 + s1 + s2 - hi - lo;
      elong[i] = Math.min(Math.max(hi / Math.max(mid, 1e-12), 1), 1000);
    }
    return elong;
  }

  /**
   * Each splat's elongation rank within the scene as a 0-1 quantile, so "the
   * roundest 30%" means the same thing for every capture. The CDF comes from
   * a log histogram.
   */
  function elongationRanks(s: Pick<SplatData, 'count' | 'scales'>, elong: Float32Array = elongations(s)): Float32Array {
    const hist = new Uint32Array(RANK_BINS);
    const bin = (e: number) => Math.min(RANK_BINS - 1, Math.floor((Math.log(e) / MAX_LOG_ELONG) * RANK_BINS));
    // Store the exact 12-bit bin in the output until the CDF is ready.
    const rank = new Float32Array(s.count);
    for (let i = 0; i < s.count; i++) {
      const b = bin(elong[i]);
      rank[i] = b;
      hist[b]++;
    }
    const cdf = new Float32Array(RANK_BINS);
    let acc = 0;
    for (let b = 0; b < RANK_BINS; b++) {
      cdf[b] = (acc + hist[b] * 0.5) / Math.max(s.count, 1); // mid-rank within the bin
      acc += hist[b];
    }
    for (let i = 0; i < s.count; i++) rank[i] = cdf[rank[i]];
    return rank;
  }

  // Also used when counting screen-space brush rules, with the same half precision.
  function packCovariance(s: Pick<SplatData, 'rotations' | 'scales'>, i: number, data: Uint32Array, o: number) {
    const w = s.rotations[i * 4 + 0];
    const x = s.rotations[i * 4 + 1];
    const y = s.rotations[i * 4 + 2];
    const z = s.rotations[i * 4 + 3];
    const sx = s.scales[i * 3 + 0];
    const sy = s.scales[i * 3 + 1];
    const sz = s.scales[i * 3 + 2];

    // M = R * S
    const m00 = (1 - 2 * (y * y + z * z)) * sx;
    const m01 = 2 * (x * y - w * z) * sy;
    const m02 = 2 * (x * z + w * y) * sz;
    const m10 = 2 * (x * y + w * z) * sx;
    const m11 = (1 - 2 * (x * x + z * z)) * sy;
    const m12 = 2 * (y * z - w * x) * sz;
    const m20 = 2 * (x * z - w * y) * sx;
    const m21 = 2 * (y * z + w * x) * sy;
    const m22 = (1 - 2 * (x * x + y * y)) * sz;

    // Sigma = M M^T
    const c = COV_SCALE;
    const xx = (m00 * m00 + m01 * m01 + m02 * m02) * c;
    const xy = (m00 * m10 + m01 * m11 + m02 * m12) * c;
    const xz = (m00 * m20 + m01 * m21 + m02 * m22) * c;
    const yy = (m10 * m10 + m11 * m11 + m12 * m12) * c;
    const yz = (m10 * m20 + m11 * m21 + m12 * m22) * c;
    const zz = (m20 * m20 + m21 * m21 + m22 * m22) * c;

    data[o] = packHalf2(xx, xy);
    data[o + 1] = packHalf2(xz, yy);
    data[o + 2] = packHalf2(yz, zz);
  }

  /**
   * Texel 0: position xyz (float bits), rgba8.
   * Texel 1: 3D covariance as 6 halves (xx, xy, xz, yy, yz, zz), then
   *          elongation (largest/middle axis) and its 0-1 rank in the scene
   *          (`s.elongationRank` if given), as 2 halves.
   */
  function packSplats(s: SplatData): PackedSplats {
    const width = TEX_WIDTH;
    const height = Math.max(1, Math.ceil((s.count * 2) / width));
    const data = new Uint32Array(width * height * 4);
    const fdata = new Float32Array(data.buffer);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let i = 0; i < s.count; i++) {
      const o = i * 8;
      const px = fdata[o] = s.positions[i * 3];
      const py = fdata[o + 1] = s.positions[i * 3 + 1];
      const pz = fdata[o + 2] = s.positions[i * 3 + 2];
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
      if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      data[o + 3] =
        (s.colors[i * 4 + 0] |
          (s.colors[i * 4 + 1] << 8) |
          (s.colors[i * 4 + 2] << 16) |
          (s.colors[i * 4 + 3] << 24)) >>> 0;

      packCovariance(s, i, data, o + 4);
    }

    const elong = elongations(s);
    const rank = s.elongationRank && s.elongationRank.length >= s.count ? s.elongationRank : elongationRanks(s, elong);
    for (let i = 0; i < s.count; i++) data[i * 8 + 7] = packHalf2(elong[i], rank[i]);

    const center: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    const radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2;
    return { data, width, height, bounds: Number.isFinite(radius) ? { center, radius } : null };
  }
  return { elongations, elongationRanks, packSplats, packCovariance };
}

export const { elongations, elongationRanks, packSplats, packCovariance } = createPacking(TEX_WIDTH, COV_SCALE);
export const packingSource = () => `const { elongationRanks, packSplats } = (${createPacking.toString()})(${TEX_WIDTH}, ${COV_SCALE});`;

export async function packAsync(data: SplatData, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (data.count < 32768 || typeof Worker === 'undefined') return packSplats(data);
  return runJob<PackedSplats>(`${packingSource()}
    self.onmessage = e => {
      const packed = packSplats(e.data);
      self.postMessage(packed, [packed.data.buffer]);
    };`, data, signal);
}
