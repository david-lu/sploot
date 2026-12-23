import { processSplats, sceneBuffers, type ProcessingJob } from './simplify';

self.onmessage = ({ data }: MessageEvent<ProcessingJob>) => {
  const result = processSplats(data);
  const { simplified, detail, packed, cache } = result;
  const transfer: Transferable[] = [];
  if (cache) transfer.push(...sceneBuffers(cache.data, cache.back));
  if (simplified) transfer.push(...sceneBuffers(simplified.data, simplified.backLayer));
  if (detail) transfer.push(...sceneBuffers(detail.data, detail.back));
  if (detail) transfer.push(detail.chunks.min.buffer, detail.chunks.max.buffer, detail.chunks.splat.buffer);
  if (packed) transfer.push(packed.data.buffer);
  self.postMessage(result, { transfer });
};
