import { processSplats, type ProcessingJob } from './simplify';

self.onmessage = ({ data }: MessageEvent<ProcessingJob>) => {
  const result = processSplats(data);
  const { simplified, detail, packed } = result;
  // Only the new arrays travel back. The viewer already has the input.
  const transfer: Transferable[] = [];
  for (const scene of [simplified?.data, detail?.data]) {
    if (!scene) continue;
    transfer.push(scene.positions.buffer, scene.scales.buffer, scene.rotations.buffer, scene.colors.buffer);
    if (scene.elongationRank) transfer.push(scene.elongationRank.buffer);
    if (scene.surfaceIds) transfer.push(scene.surfaceIds.buffer);
  }
  if (simplified?.backLayer) transfer.push(simplified.backLayer.buffer);
  if (detail?.back) transfer.push(detail.back.buffer);
  if (detail) transfer.push(detail.chunks.min.buffer, detail.chunks.max.buffer, detail.chunks.splat.buffer);
  if (packed) transfer.push(packed.data.buffer);
  self.postMessage(result, { transfer });
};
