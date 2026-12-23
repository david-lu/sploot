import { runJob } from './job';
import { processSplats, sceneBuffers, type ProcessingJob, type SimplifyOptions, type SimplifyResult } from './simplify';
import type { SplatData } from './types';
import ProcessingWorker from './processing-worker?worker&inline';

export async function prepareSplats(job: ProcessingJob, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') return processSplats(job);
  const transfer = job.cache ? sceneBuffers(job.cache.data, job.cache.back) : [];
  return runJob<ReturnType<typeof processSplats>>(() => new ProcessingWorker(), job, signal, transfer);
}

/** Merge nearby similar splats (in a Web Worker when available). */
export async function simplifySplats(
  data: SplatData,
  backLayer: Uint8Array | null = null,
  options: Partial<SimplifyOptions> = {},
  signal?: AbortSignal,
): Promise<SimplifyResult> {
  const result = await prepareSplats({ input: data, backLayer, opts: options, pack: false }, signal);
  return result.simplified!;
}
