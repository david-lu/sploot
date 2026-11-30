import type { SplatData } from './types';

/** Texture width for the packed splat buffer. Each splat takes two RGBA32UI texels. */
export const TEX_WIDTH = 2048;
/** Covariance is stored scaled up so small splats keep precision in half floats. */
export const COV_SCALE = 4;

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

export interface PackedSplats {
  data: Uint32Array;
  width: number;
  height: number;
}

/**
 * Texel 0: position xyz (float bits), rgba8.
 * Texel 1: 3D covariance as 6 halves (xx, xy, xz, yy, yz, zz), spare.
 */
export function packSplats(s: SplatData): PackedSplats {
  const width = TEX_WIDTH;
  const height = Math.max(1, Math.ceil((s.count * 2) / width));
  const data = new Uint32Array(width * height * 4);
  const fdata = new Float32Array(data.buffer);

  for (let i = 0; i < s.count; i++) {
    const o = i * 8;
    fdata[o + 0] = s.positions[i * 3 + 0];
    fdata[o + 1] = s.positions[i * 3 + 1];
    fdata[o + 2] = s.positions[i * 3 + 2];
    data[o + 3] =
      (s.colors[i * 4 + 0] |
        (s.colors[i * 4 + 1] << 8) |
        (s.colors[i * 4 + 2] << 16) |
        (s.colors[i * 4 + 3] << 24)) >>> 0;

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

    data[o + 4] = packHalf2(xx, xy);
    data[o + 5] = packHalf2(xz, yy);
    data[o + 6] = packHalf2(yz, zz);
  }
  return { data, width, height };
}
