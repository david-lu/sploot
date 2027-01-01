import { meshToSplats, type MeshOptions } from './sample';

self.onmessage = ({ data }: MessageEvent<{ model: Parameters<typeof meshToSplats>[0]; options: MeshOptions }>) => {
  const result = meshToSplats(data.model, data.options);
  const { positions, rotations, scales, colors, surfaceIds } = result.data;
  self.postMessage(result, { transfer: [positions.buffer, rotations.buffer, scales.buffer, colors.buffer, surfaceIds!.buffer] });
};
