import { afterEach, expect, it, vi } from 'vitest';
import { cachedClouds, cloudKey } from '../src/cloudCache';
import { initialClouds } from '../src/prepareClouds';
import type { Cloud } from '../src/world';

const sky: Cloud[] = [{ min: [0, 0, 0], max: [200, 100, 200], seed: 12 }];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('only reuses an initial cloud bake for the same layout, grid and worker version', () => {
  const key = cloudKey(sky, false, 'worker-1');
  expect(cloudKey(structuredClone(sky), false, 'worker-1')).toBe(key);
  expect(cloudKey(sky, true, 'worker-1')).not.toBe(key);
  expect(cloudKey(sky, false, 'worker-2')).not.toBe(key);
  expect(cloudKey([{ ...sky[0], seed: 13 }], false, 'worker-1')).not.toBe(key);
});

it('still prepares the sky with storage blocked or an async worker failure', async () => {
  vi.stubGlobal('indexedDB', { open: () => { throw new Error('Storage disabled'); } });
  const local = await cachedClouds(sky, false, 'worker-1');
  expect(local.paintSeed).toBe(12);
  const terminate = vi.fn();
  vi.stubGlobal('Worker', class {
    terminate = terminate;
    onmessage!: (message: { data: { error: string } }) => void;
    postMessage() { this.onmessage({ data: { error: 'Worker failed' } }); }
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const result = await initialClouds(sky, true);
  expect(terminate).toHaveBeenCalledOnce();
  expect(result.field.data).toEqual(local.field.data);
});
