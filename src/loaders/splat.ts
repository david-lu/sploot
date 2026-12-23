import type { SplatData } from '../types';

/**
 * The 32-byte-per-splat `.splat` format popularised by antimatter15/splat:
 * position f32x3, scale f32x3, rgba u8x4, rotation u8x4 (w,x,y,z mapped from [-1,1]).
 *
 * Polycam's `.splat` is the same rows after a 64-byte header (`splat`, a
 * version byte, the splat count as u32 and the bounds as f32x6), followed by
 * spherical harmonics, which are skipped.
 */
export function parseSplat(buffer: ArrayBuffer): SplatData {
  const ROW = 32;
  const u = new Uint8Array(buffer);
  const polycam = String.fromCharCode(...u.subarray(0, 5)) === 'splat';
  const start = polycam ? 64 : 0;
  if (buffer.byteLength < start) throw new Error('sploot: Polycam header is cut short');
  // Raw files contain only complete rows. Polycam may append SH data after
  // its declared rows, but all of those rows must be present.
  const count = polycam ? new DataView(buffer).getUint32(6, true) : buffer.byteLength / ROW;
  if (!count) throw new Error('sploot: empty .splat file');
  if (!Number.isInteger(count) || start + count * ROW > buffer.byteLength) throw new Error('sploot: .splat file is cut short');
  const f = new Float32Array(buffer, start, count * 8);

  const positions = new Float32Array(count * 3);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const colors = new Uint8Array(count * 4);

  for (let i = 0; i < count; i++) {
    positions[i * 3 + 0] = f[i * 8 + 0];
    positions[i * 3 + 1] = f[i * 8 + 1];
    positions[i * 3 + 2] = f[i * 8 + 2];
    scales[i * 3 + 0] = f[i * 8 + 3];
    scales[i * 3 + 1] = f[i * 8 + 4];
    scales[i * 3 + 2] = f[i * 8 + 5];
    const o = start + i * ROW;
    colors[i * 4 + 0] = u[o + 24];
    colors[i * 4 + 1] = u[o + 25];
    colors[i * 4 + 2] = u[o + 26];
    colors[i * 4 + 3] = u[o + 27];
    let w = (u[o + 28] - 128) / 128;
    let x = (u[o + 29] - 128) / 128;
    let y = (u[o + 30] - 128) / 128;
    let z = (u[o + 31] - 128) / 128;
    const n = Math.hypot(w, x, y, z) || 1;
    rotations[i * 4 + 0] = w / n;
    rotations[i * 4 + 1] = x / n;
    rotations[i * 4 + 2] = y / n;
    rotations[i * 4 + 3] = z / n;
  }
  return { count, positions, scales, rotations, colors };
}
