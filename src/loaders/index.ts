import type { SplatData } from '../types';
import { parsePly } from './ply';
import { parseSplat } from './splat';
import { isSogUrl, loadSogUrl, type SogOptions } from './sog';
import { parseSpz } from './spz';

export { parsePly, parseSplat, parseSpz, loadSogUrl, isSogUrl, type SogOptions };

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
  if (isPly || /\.ply$/i.test(name)) return parsePly(buffer);
  return parseSplat(buffer);
}

/**
 * Fetch and parse a `.ply`, `.splat`, `.spz`, or a PlayCanvas SOG (`meta.json`, or a
 * streamed SOG's `lod-meta.json`, of which one level is loaded).
 */
export async function loadSplatUrl(
  url: string,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
  sog?: Pick<SogOptions, 'lod' | 'maxSplats' | 'environment' | 'capacity' | 'device'>,
): Promise<SplatData> {
  if (isSogUrl(url)) return loadSogUrl(url, { ...sog, onProgress, signal });
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`sploot: ${res.status} loading ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !onProgress) return parseSplatBuffer(await res.arrayBuffer(), url);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    // A gzipped response's length is its compressed size, and passes; from there it's not known.
    onProgress(loaded, loaded > total ? 0 : total);
  }
  const all = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return parseSplatBuffer(all.buffer, url);
}
