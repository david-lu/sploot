import { parseSplatBuffer } from './parse';

self.onmessage = async ({ data }: MessageEvent<{ source: Blob | ArrayBuffer; name: string }>) => {
  try {
    const { source, name } = data;
    const scene = await parseSplatBuffer(source instanceof ArrayBuffer ? source : await source.arrayBuffer(), name);
    const { positions, scales, rotations, colors } = scene;
    self.postMessage(scene, { transfer: [positions.buffer, scales.buffer, rotations.buffer, colors.buffer] });
  } catch (error) {
    self.postMessage(error instanceof Error ? error : new Error(String(error)));
  }
};
