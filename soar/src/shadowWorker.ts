// The city can contain hundreds of MiB of shelter voxels. Compress and
// commit one batch at a time while the main thread continues rendering.
import { writeCompressed } from './shadowStorage';

self.onmessage = async ({ data }: MessageEvent<{ url: string; key: string; bytes: Uint8Array<ArrayBuffer> }>) => {
  self.postMessage(await writeCompressed(data.url, data.key, data.bytes));
};
