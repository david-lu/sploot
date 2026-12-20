import { layout } from './mobile';
import type { CloudRequest, CloudResult } from './cloudWorker';
import { bakeClouds } from './cloudBake';
import type { Cloud } from './world';

export async function prepareClouds(request: CloudRequest) {
  const worker = new Worker(new URL('./cloudWorker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<CloudResult>((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = worker.onmessageerror = reject;
      worker.postMessage({ ...request, compact: !!layout });
    });
  } finally {
    worker.terminate();
  }
}

/** Startup can still complete on browsers that block module workers. */
export async function initialClouds(original: Cloud[]) {
  try {
    return (await prepareClouds({ original })).baked;
  } catch (error) {
    console.warn('Cloud worker unavailable, preparing the sky locally', error);
    return bakeClouds(original, !!layout);
  }
}
