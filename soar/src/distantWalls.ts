import * as THREE from 'three';

export interface WallSurface {
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
}

type Indices = (WallSurface['indices'] | undefined)[];

// Start while the game builds its shelter volumes. The worker gets copies
// of just the positions and indices. Never detach the source wall data:
// even a failed or blocked worker must leave the whole city drawable.
export async function distantIndices(walls: THREE.BufferGeometry[]): Promise<Indices> {
  if (!walls.length || typeof Worker === 'undefined') return [];
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    worker = new Worker(new URL('./distantWallWorker.ts', import.meta.url), { type: 'module' });
    const surfaces: WallSurface[] = walls.map(g => ({
      positions: g.attributes.position.array as Float32Array,
      indices: g.index!.array as WallSurface['indices'],
    }));
    const result = new Promise<Indices>((resolve, reject) => {
      worker!.onmessage = ({ data }) => resolve(data);
      worker!.onerror = worker!.onmessageerror = reject;
      timeout = setTimeout(() => reject(new Error('Wall simplification timed out')), 30000);
    });
    worker.postMessage(surfaces);
    return await result;
  } catch (error) {
    console.warn('Keeping full distant walls', error);
    return [];
  } finally {
    clearTimeout(timeout);
    worker?.terminate();
  }
}

// Both meshes can be visible during a dissolve. Reuse the original vertex
// buffers, but each batch must have its own instance transforms and fades.
export function distantGeometry(wall: THREE.BufferGeometry, indices: WallSurface['indices']) {
  const geo = new THREE.BufferGeometry();
  for (const key of ['position', 'normal', 'uv', 'color']) {
    if (wall.attributes[key]) geo.setAttribute(key, wall.attributes[key]);
  }
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.boundingSphere = wall.boundingSphere?.clone() ?? null;
  geo.boundingBox = wall.boundingBox?.clone() ?? null;
  return geo;
}
