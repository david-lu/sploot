import type { SplatData } from '../types';
import { runJob } from '../job';
import { parseSplatBuffer } from './parse';
import { isSogUrl, loadSogUrl, type SogOptions } from './sog';
import DecodeWorker from './decode-worker?worker&inline';

export { parsePly } from './ply';
export { parseSplat } from './splat';
export { parseSpz } from './spz';
export { parseSplatBuffer, parseSplatFile } from './parse';
export { loadSogUrl, isSogUrl, type SogOptions };

/** Keep large file reads and parsing cancellable. Only transfer buffers that
 * we own (downloads). A caller may reuse an ArrayBuffer after viewer.load. */
export async function decodeScene(source: Blob | ArrayBuffer, name: string, signal?: AbortSignal, owned = false): Promise<SplatData> {
  signal?.throwIfAborted();
  const size = source instanceof ArrayBuffer ? source.byteLength : source.size;
  if (size >= 1024 * 1024 && typeof Worker !== 'undefined') {
    const result = await runJob<SplatData | Error>(() => new DecodeWorker(), { source, name }, signal,
      owned && source instanceof ArrayBuffer ? [source] : []);
    if (result instanceof Error) throw result;
    return result;
  }
  const buffer = source instanceof ArrayBuffer ? source : await source.arrayBuffer();
  signal?.throwIfAborted();
  return parseSplatBuffer(buffer, name);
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
  if (!res.body || !onProgress) return decodeScene(await res.arrayBuffer(), url, signal, true);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    signal?.throwIfAborted();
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
  return decodeScene(all.buffer, url, signal, true);
}
