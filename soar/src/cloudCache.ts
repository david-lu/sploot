import { bakeClouds, type CloudBake } from './cloudBake';
import type { Cloud } from './world';

// Store just the starting sky for each grid size. The worker URL versions
// production builds automatically. Bump the revision for changes in dev.
export function cloudKey(clouds: Cloud[], compact: boolean, worker: string) {
  return JSON.stringify([3, worker, compact, clouds]);
}

// Chromium caps each structured-clone record at about 127 MiB. The
// desktop sky is larger, so keep the two big buffers in separate blobs.
function snapshot(baked: CloudBake) {
  return {
    ...baked,
    field: { ...baked.field, data: new Blob([baked.field.data.buffer as ArrayBuffer]) },
    balls: { ...baked.balls, data: new Blob([baked.balls.data.buffer as ArrayBuffer]) },
  };
}

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('soar-clouds', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('initial');
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = reject;
  });
}

export async function cachedClouds(clouds: Cloud[], compact: boolean, worker: string): Promise<CloudBake> {
  const key = cloudKey(clouds, compact, worker);
  const slot = compact ? 'mobile' : 'desktop';
  let db: IDBDatabase | undefined;
  try {
    db = await open();
    const read = db.transaction('initial').objectStore('initial').get(slot);
    const stored = await new Promise<{ key: string; baked: ReturnType<typeof snapshot> } | undefined>((resolve, reject) => {
      read.onsuccess = () => resolve(read.result);
      read.onerror = reject;
    });
    if (stored?.key === key) {
      const { baked } = stored;
      const [field, balls] = await Promise.all([baked.field.data.arrayBuffer(), baked.balls.data.arrayBuffer()]);
      db.close();
      return {
        ...baked,
        field: { ...baked.field, data: new Uint8Array(field) },
        balls: { ...baked.balls, data: new Float32Array(balls) },
      };
    }
  } catch {
    // Storage can be unavailable in a private or embedded browser.
    db?.close();
    db = undefined;
  }

  const baked = bakeClouds(clouds, compact);
  if (db) {
    try {
      // Commit before the worker transfers ownership and terminates.
      const tx = db.transaction('initial', 'readwrite');
      tx.objectStore('initial').put({ key, baked: snapshot(baked) }, slot);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = reject;
      });
    } catch {
      // The new sky is usable even on quota failure.
    } finally {
      db.close();
    }
  }
  return baked;
}
