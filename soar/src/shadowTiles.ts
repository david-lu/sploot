import * as THREE from 'three';
import { readShadow, ShadowWriter, shadowKey } from './shadowCache';

// The two live cascades take care of the foreground. Prefetch beyond
// the last contribution to the haze, including at a fast glide.
export const SHADOW_BLEND = 1000, SHADOW_END = 3200;
const PREFETCH = SHADOW_END + 500;
const READ_AHEAD = 3;
const CACHE_WAIT_MS = 500;

export type ShadowLayout = 'tiled' | 'single';

export interface ShadowCaster {
  mesh: THREE.InstancedMesh;
  matrix: THREE.Matrix4;
  box: THREE.Box3;
  // Geometry and the actual transform of this instance, not its position
  // in a batch. Only tiles containing an edited caster should go stale.
  key?: string;
}

export interface ShadowTile {
  x: number; y: number; size: number; // pixels, origin at the bottom left
  groups: Map<THREE.InstancedMesh, THREE.Matrix4[]>;
  slot: string;
  key?: string;
  data?: Uint8Array<ArrayBuffer>;
  state: 'new' | 'reading' | 'ready' | 'resident';
  distance: number;
}

/** A shard is a prism along the sun ray, not a square on the ground.
 * Include the complete depth of that prism so a distant tower still
 * casts across tile boundaries, even in the last light of the day.
 * Depth, bias and pixel centres are shared by every tile of the atlas. */
export class ShadowTiles {
  readonly camera = new THREE.OrthographicCamera();
  readonly tiles: ShadowTile[];
  readonly direction: THREE.Vector3;
  private readonly centre = new THREE.Vector3();
  private readonly focus = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly width: number;
  private readonly height: number;
  private readonly columns: number;
  private readonly guard: number;
  private queue: ShadowTile[] = [];
  private pending = 0;
  private readonly writer = new ShadowWriter();
  private saving = 0;
  private busySince = 0;
  private failed = false;
  private disposed = false;

  constructor(casters: readonly ShadowCaster[], sun: THREE.Vector3, readonly size: number, backend?: string, layout: ShadowLayout = 'tiled') {
    const camera = this.camera;
    this.direction = sun.clone();
    camera.position.copy(sun);
    if (Math.abs(sun.y) > 0.99) camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const bounds = new THREE.Box3(), projected = new Map<THREE.Box3, THREE.Box3>();
    for (const { box } of casters) {
      if (projected.has(box)) continue;
      const part = box.clone().applyMatrix4(camera.matrixWorldInverse);
      projected.set(box, part);
      bounds.union(part);
    }
    const { min, max } = bounds.expandByScalar(12);
    // Keep small standalone scenes on one page. Quantise the large
    // projection so a small edit at the perimeter needn't move every ray.
    const large = layout === 'tiled' && size % 8 === 0 && Math.max(max.x - min.x, max.y - min.y) > 4096;
    if (large) {
      min.divideScalar(256).floor().multiplyScalar(256);
      max.divideScalar(256).ceil().multiplyScalar(256);
    }
    camera.left = min.x; camera.right = max.x;
    camera.bottom = min.y; camera.top = max.y;
    camera.near = -max.z; camera.far = -min.z;
    camera.updateProjectionMatrix();

    const n = this.columns = large ? 8 : 1;
    const side = size / n;
    this.width = (max.x - min.x) / n;
    this.height = (max.y - min.y) / n;
    // Leave room for a bilinear depth comparison, the wall normal
    // offset and rounding at the edge of the nearest missing tile.
    this.guard = Math.hypot(this.width, this.height) / side + 2;
    const ids: string[][] = Array.from({ length: n * n }, () => []);
    this.tiles = ids.map((_, i) => ({
      x: (i % n) * side, y: Math.floor(i / n) * side, size: side, groups: new Map(),
      slot: 'city-' + i, state: 'new', distance: Infinity,
    }));
    const cell = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v)));
    for (const { mesh, box, matrix, key } of casters) {
      const p = projected.get(box)!;
      // A texel of guard space also covers rounding of instance matrices.
      const i0 = cell((p.min.x - min.x) / this.width - 1 / side);
      const i1 = cell((p.max.x - min.x) / this.width + 1 / side);
      const j0 = cell((p.min.y - min.y) / this.height - 1 / side);
      const j1 = cell((p.max.y - min.y) / this.height + 1 / side);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const id = j * n + i, tile = this.tiles[id];
        let group = tile.groups.get(mesh);
        if (!group) tile.groups.set(mesh, group = []);
        group.push(matrix);
        if (backend) ids[id].push(key ?? '');
      }
    }
    const view = [backend === 'webgl' ? 'v3' : 'v2', backend, size, n, ...sun.toArray(), ...min.toArray(), ...max.toArray()].join('/');
    for (const [i, tile] of this.tiles.entries()) {
      if (!tile.groups.size) tile.state = 'resident'; // clear depth
      else if (backend && !ids[i].includes('')) tile.key = view + '/' + i + '/' + shadowKey(ids[i].sort().join('/'));
    }
  }

  private distance(tile: ShadowTile, p: THREE.Vector3) {
    const x = this.camera.left + (tile.x / tile.size + 0.5) * this.width;
    const y = this.camera.bottom + (tile.y / tile.size + 0.5) * this.height;
    const dx = Math.max(0, Math.abs(p.x - x) - this.width / 2);
    const dy = Math.max(0, Math.abs(p.y - y) - this.height / 2);
    return Math.hypot(dx, dy);
  }

  /** The world-space sphere projects to a disk in the light camera.
   * Never expose a partial disk, even during a teleport or a cache miss.
   * Recheck from the actual eye between queue updates. */
  coverage(eye: THREE.Vector3) {
    if (!this.queue.length) return SHADOW_END;
    const p = this.centre.copy(eye).applyMatrix4(this.camera.matrixWorldInverse);
    let range = SHADOW_END;
    for (const tile of this.queue) {
      range = Math.min(range, this.distance(tile, p) - this.guard);
      if (range <= 0) return 0;
    }
    return range;
  }

  /** Reprioritise on movement, not every frame. Previously drawn tiles
   * stay resident in their own atlas slots for the rest of this sun view. */
  private region(eye: THREE.Vector3) {
    if (this.focus.distanceToSquared(eye) < 100 ** 2) return;
    this.focus.copy(eye);
    const p = this.centre.copy(eye).applyMatrix4(this.camera.matrixWorldInverse);
    this.queue.length = 0;
    for (const tile of this.tiles) {
      if (tile.state === 'resident') continue;
      tile.distance = this.distance(tile, p);
      if (this.columns === 1 || tile.distance < PREFETCH + this.guard) this.queue.push(tile);
      else if (tile.state === 'ready') { tile.data = undefined; tile.state = 'new'; }
    }
    this.queue.sort((a, b) => a.distance - b.distance);
  }

  private async read(tile: ShadowTile) {
    this.pending++;
    tile.state = 'reading';
    let timeout: ReturnType<typeof setTimeout>;
    const deadline = new Promise<undefined>(resolve => {
      timeout = setTimeout(() => resolve(undefined), CACHE_WAIT_MS);
    });
    const data = await Promise.race([readShadow(tile.slot, tile.key!, tile.size ** 2 * 4), deadline]);
    clearTimeout(timeout!);
    this.pending--;
    if (this.disposed || !this.queue.includes(tile)) { tile.state = 'new'; return; }
    tile.data = data;
    tile.state = 'ready';
  }

  private request() {
    const reads: Promise<void>[] = [];
    for (let i = 0; i < Math.min(READ_AHEAD, this.queue.length); i++) {
      const tile = this.queue[i];
      if (tile.state !== 'new') continue;
      if (!tile.key) tile.state = 'ready';
      else if (this.pending < READ_AHEAD) reads.push(this.read(tile));
    }
    return reads;
  }

  async preload(eye: THREE.Vector3) {
    if (this.disposed) return;
    this.region(eye);
    await Promise.all(this.request());
  }

  /** At most one tile upload or caster pass per frame. Never queue the
   * entire atlas for readback, even on a completely cold cache. */
  next(eye: THREE.Vector3) {
    if (this.disposed) return;
    this.region(eye);
    if (!this.queue.length) return;
    this.request();
    // Let restores pass a busy writer. Defer the next miss until there's
    // room for its readback, but never depend on storage to make progress.
    const busy = !this.failed && !this.canSave && performance.now() - this.busySince < CACHE_WAIT_MS;
    const i = this.queue.findIndex(t => t.state === 'ready' && (!busy || t.data || !t.key));
    if (i < 0) return;
    const [tile] = this.queue.splice(i, 1);
    tile.state = 'resident';
    return tile;
  }

  get canSave() { return !this.failed && !this.disposed && this.saving < 2; }

  async save(tile: ShadowTile, pixels: Promise<Uint8Array<ArrayBuffer>>) {
    this.saving++;
    if (!this.canSave) this.busySince = performance.now();
    try {
      const bytes = await pixels;
      if (!this.disposed && tile.key && !await this.writer.write({ slot: tile.slot, key: tile.key, bytes })) this.failed = true;
    } catch {
      // Keep drawing after a lost context, cancelled readback or quota failure.
      this.failed = true;
    } finally {
      if (--this.saving === 0) this.writer.close();
    }
  }

  dispose() {
    this.disposed = true;
    this.queue.length = 0;
    for (const tile of this.tiles) tile.data = undefined;
  }
}
