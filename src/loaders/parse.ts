import type { SplatData } from '../types';
import { parsePly } from './ply';
import { parseSplat } from './splat';
import { parseSpz } from './spz';

/** A gzipped file (an `.spz`) or named `.spz`. */
const isSpz = (buffer: ArrayBuffer, name: string) => {
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const ngsp = head[0] === 0x4e && head[1] === 0x47 && head[2] === 0x53 && head[3] === 0x50;  // version 4, not gzipped
  return (head[0] === 0x1f && head[1] === 0x8b) || ngsp || /\.spz(\?|#|$)/i.test(name);
};

/** Pick a parser from the file's content or name: `.ply`, `.splat` or `.spz`. */
export async function parseSplatBuffer(buffer: ArrayBuffer, name = ''): Promise<SplatData> {
  return isSpz(buffer, name) ? parseSpz(buffer) : parseSplatFile(buffer, name);
}

/** Pick a parser from the file's content (PLY magic) or name; `.ply` and `.splat` only (`.spz` needs `parseSplatBuffer`). */
export function parseSplatFile(buffer: ArrayBuffer, name = ''): SplatData {
  if (isSpz(buffer, name)) throw new Error('sploot: .spz files need parseSplatBuffer (it is async)');
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const isPly = head[0] === 0x70 && head[1] === 0x6c && head[2] === 0x79; // "ply"
  if (isPly || /\.ply(\?|#|$)/i.test(name)) return parsePly(buffer);
  return parseSplat(buffer);
}
