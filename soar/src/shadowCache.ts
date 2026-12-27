import { storage, writeCompressed } from './shadowStorage';

/** Browser-local and disposable. Replacing a slot only after the whole
 * compressed response is written keeps an interrupted save harmless. */
const address = (slot: string) => new URL('./.soar-shadows/' + slot, location.href).href;

export function canCacheShadows() {
  try {
    return !!globalThis.caches && typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
  } catch {
    return false;
  }
}

export async function readShadow(slot: string, key: string, bytes: number) {
  try {
    const entry = await (await caches.open(storage)).match(address(slot));
    if (!entry?.body || entry.headers.get('x-soar-key') !== key) return;
    const reader = entry.body.pipeThrough(new DecompressionStream('gzip')).getReader();
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return offset === bytes ? data : undefined;
      if (offset + value.length > bytes) { await reader.cancel(); return; }
      data.set(value, offset);
      offset += value.length;
    }
  } catch {
    // Storage can be disabled, evicted, or contain an incomplete record.
    return;
  }
}

interface Snapshot { slot: string; key: string; bytes: Uint8Array<ArrayBuffer> }

/** Transfers ownership of each snapshot. Keep only one batch in flight,
 * and stop saving on quota errors. */
export async function saveShadows(records: Iterable<Snapshot>) {
  let worker: Worker | undefined;
  try {
    for (const { slot, key, bytes } of records) {
      const url = address(slot);
      if (typeof Worker === 'undefined') {
        if (!await writeCompressed(url, key, bytes)) return false;
        continue;
      }
      const writer = worker ??= new Worker(new URL('./shadowWorker.ts', import.meta.url), { type: 'module' });
      const saved = await new Promise<boolean>(resolve => {
        writer.onmessage = e => resolve(e.data);
        writer.onerror = writer.onmessageerror = () => resolve(false);
        writer.postMessage({ url, key, bytes }, [bytes.buffer]);
      });
      if (!saved) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    worker?.terminate();
  }
}

export function saveShadow(slot: string, key: string, bytes: Uint8Array<ArrayBuffer>) {
  return saveShadows([{ slot, key, bytes }]);
}

/** Fingerprint actual positions and transforms, including cuts and debris.
 * The generated kit's full-detail triangles are in sequential vertex order. */
export function shadowKey(data: Float32Array | string) {
  const words = typeof data === 'string' ? Uint32Array.from(data, c => c.charCodeAt(0))
    : new Uint32Array(data.buffer, data.byteOffset, data.length);
  let a = 0x811c9dc5, b = words.length;
  for (let i = 0; i < words.length; i++) {
    a = Math.imul(a ^ words[i], 16777619);
    b = Math.imul(b + words[i], 0x85ebca6b) ^ (b >>> 16);
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
}
