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
  if (!res.body || !onProgress) return decodeScene(await res.arrayBuffer(), url, signal, true);

  // Fetch delivers decoded bytes. An encoded content length describes
  // the transfer, so it cannot size the destination or the progress bar.
  const length = res.headers.has('content-encoding') ? 0 : Number(res.headers.get('content-length'));
  const total = Number.isSafeInteger(length) && length > 0 ? length : 0;
  const chunks: Uint8Array[] = [];
  let out: Uint8Array<ArrayBuffer> | undefined;
  let loaded = 0;
  // pipeTo cancels the source and releases the lock on abort or a
  // thrown progress callback, including while waiting for the next chunk.
  await res.body.pipeTo(new WritableStream({
    write(value) {
      if (!value.byteLength) return;
      // Copy into the final buffer as bytes arrive. Bound the speculative
      // allocation for untrusted lengths without limiting scene size.
      if (!loaded && total >= value.byteLength && total <= 256 * 1024 * 1024) out = new Uint8Array(total);
      if (out && loaded + value.byteLength > total) {
        // A proxy may have sent the compressed length without exposing
        // Content-Encoding. Keep the prefix and resume with ordinary chunks.
        chunks.push(out.subarray(0, loaded));
        out = undefined;
      }
      if (out) out.set(value, loaded);
      else chunks.push(value);
      loaded += value.byteLength;
      onProgress(loaded, loaded > total ? 0 : total);
    },
  }), { signal });
  if (out) return decodeScene(loaded === total ? out.buffer : out.buffer.slice(0, loaded), url, signal, true);
  const all = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return decodeScene(all.buffer, url, signal, true);
}
