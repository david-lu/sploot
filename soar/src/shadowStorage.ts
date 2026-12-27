export const storage = 'soar-shadows';

export async function writeCompressed(url: string, key: string, data: Uint8Array<ArrayBuffer>) {
  try {
    const cache = await caches.open(storage);
    const body = new Response(data).body!.pipeThrough(new CompressionStream('gzip'));
    await cache.put(url, new Response(body, { headers: { 'x-soar-key': key } }));
    return true;
  } catch {
    // Quota and private browsing must never block play.
    return false;
  }
}
