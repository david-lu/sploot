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

/** One worker per stream. Transfer ownership in order and stop on quota errors. */
export class ShadowWriter {
  private worker?: Worker;
  private tail = Promise.resolve(true);

  write({ slot, key, bytes }: Snapshot) {
    return this.tail = this.tail.then(ok => {
      if (!ok) return false;
      const url = address(slot);
      if (typeof Worker === 'undefined') return writeCompressed(url, key, bytes);
      const writer = this.worker ??= new Worker(new URL('./shadowWorker.ts', import.meta.url), { type: 'module' });
      return new Promise<boolean>(resolve => {
        writer.onmessage = e => resolve(e.data);
        writer.onerror = writer.onmessageerror = () => resolve(false);
        writer.postMessage({ url, key, bytes }, [bytes.buffer]);
      });
    }).catch(() => false);
  }

  close() {
    this.worker?.terminate();
    this.worker = undefined;
  }
}

export async function saveShadows(records: Iterable<Snapshot>) {
  const writer = new ShadowWriter();
  try {
    for (const record of records) if (!await writer.write(record)) return false;
    return true;
  } catch {
    return false;
  } finally {
    writer.close();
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
