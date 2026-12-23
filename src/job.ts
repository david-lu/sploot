/** A one-shot worker. Cancelling a scene should release its arrays and CPU immediately. */
export async function runJob<T>(source: string | (() => Worker), input: unknown, signal?: AbortSignal,
  transfer: Transferable[] = []): Promise<T> {
  signal?.throwIfAborted();
  let url: string | undefined;
  let worker: Worker | undefined;
  let abort: (() => void) | undefined;
  try {
    if (typeof source === 'string') {
      url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      worker = new Worker(url);
    } else worker = source();
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal!.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker!.onmessage = e => resolve(e.data);
      worker!.onerror = e => reject(new Error(`sploot: worker failed: ${e.message}`));
      worker!.onmessageerror = () => reject(new Error('sploot: invalid worker response'));
      worker!.postMessage(input, transfer);
    });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    worker?.terminate();
    if (url) URL.revokeObjectURL(url);
  }
}
