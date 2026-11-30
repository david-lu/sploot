import type { SplatData } from '../types';
import { parsePly } from './ply';
import { parseSplat } from './splat';

export { parsePly, parseSplat };

/** Pick a parser from the file's content (PLY magic) or name. */
export function parseSplatFile(buffer: ArrayBuffer, name = ''): SplatData {
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const isPly = head[0] === 0x70 && head[1] === 0x6c && head[2] === 0x79; // "ply"
  if (isPly || /\.ply$/i.test(name)) return parsePly(buffer);
  return parseSplat(buffer);
}

export async function loadSplatUrl(
  url: string,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<SplatData> {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`sploot: ${res.status} loading ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !onProgress) return parseSplatFile(await res.arrayBuffer(), url);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, total);
  }
  const all = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return parseSplatFile(all.buffer, url);
}
