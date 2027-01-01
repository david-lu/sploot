import { bakeClouds, type CloudBake } from './cloudBake';
import { cachedClouds } from './cloudCache';
import { generateClouds, type MapLayout } from './cloudLayout';
import type { Cloud } from './world';

export type CloudRequest = ({ seed: number; map: MapLayout } | { original: Cloud[]; cache?: boolean }) & { compact?: boolean };
export interface CloudResult { clouds: Cloud[]; baked: CloudBake }

// The field alone can be 50 MB. Transfer ownership once the whole sky is
// ready so play can continue with the old sky until the swap.
async function prepare(data: CloudRequest) {
  const clouds = 'original' in data ? data.original : generateClouds(data.map, data.seed);
  const baked = 'original' in data && data.cache
    ? await cachedClouds(clouds, !!data.compact, self.location.href)
    : bakeClouds(clouds, data.compact);
  const buffers = [baked.cover.data, baked.field.data, ...Object.values(baked.balls)];
  if (baked.sea) buffers.push(baked.sea);
  self.postMessage({ clouds, baked } satisfies CloudResult, { transfer: buffers.map(a => a.buffer) });
}

self.onmessage = ({ data }: MessageEvent<CloudRequest>) => {
  // Rejected async handlers do not trigger Worker.onerror in the caller.
  prepare(data).catch(error => self.postMessage({ error: String(error) }));
};
