/** A one-shot worker. Cancelling a scene should release its arrays and CPU immediately. */
export async function runJob<T>(source: string, input: unknown, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  let worker: Worker | undefined;
  let abort: (() => void) | undefined;
  try {
    worker = new Worker(url);
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal!.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker!.onmessage = e => resolve(e.data);
      worker!.onerror = e => reject(new Error(`sploot: worker failed: ${e.message}`));
      worker!.onmessageerror = () => reject(new Error('sploot: invalid worker response'));
      worker!.postMessage(input);
    });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}
