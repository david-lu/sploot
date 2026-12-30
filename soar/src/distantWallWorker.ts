import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import type { WallSurface } from './distantWalls';
import { simplifyWall } from './simplifyWall';

self.onmessage = async ({ data }: MessageEvent<WallSurface[]>) => {
  try {
    await MeshoptSimplifier.ready;
    self.postMessage(MeshoptSimplifier.supported ? data.map(simplifyWall) : []);
  } catch {
    self.postMessage([]);
  }
};
