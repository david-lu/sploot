/** A world's plain blocks, kept in a grid so a line or a moving body only tries the ones near it. */
import type { Block, SurfaceHit, Vec3, World } from './world';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** A world's blocks by where they are: the ones in each cell of a grid over it. */
export interface BlockGrid { cell: number; cells: Map<number, Block[]>; stamp: number; seen: WeakMap<Block, number> }
const GRIDS = new WeakMap<Block[], BlockGrid>();
export const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
export function gridOf(world: World): BlockGrid {
  let g = GRIDS.get(world.blocks);
  if (g) return g;
  g = { cell: 160, cells: new Map(), stamp: 0, seen: new WeakMap() };
  for (const b of world.blocks) {
    for (let i = Math.floor(b.min[0] / g.cell); i <= Math.floor(b.max[0] / g.cell); i++) for (let j = Math.floor(b.min[2] / g.cell); j <= Math.floor(b.max[2] / g.cell); j++) {
      const k = key(i, j), at = g.cells.get(k);
      if (at) at.push(b); else g.cells.set(k, [b]);
    }
  }
  GRIDS.set(world.blocks, g);
  return g;
}

/** A ray or swept volume. Pass a contact to find the first face entered
 * along the move. Sight lines can stop at any obstruction. */
export function crossesBlock(world: World, a: Vec3, b: Vec3, radius = 0, height = 0,
    first?: Pick<SurfaceHit, 'fraction' | 'normal'>): boolean {
  const g = gridOf(world), d = sub(b, a), stamp = ++g.stamp;
  let found = false;
  const i0 = Math.floor((Math.min(a[0], b[0]) - radius) / g.cell), i1 = Math.floor((Math.max(a[0], b[0]) + radius) / g.cell);
  const j0 = Math.floor((Math.min(a[2], b[2]) - radius) / g.cell), j1 = Math.floor((Math.max(a[2], b[2]) + radius) / g.cell);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const at = g.cells.get(key(i, j));
    if (!at) continue;
    for (const k of at) {
      if (g.seen.get(k) === stamp) continue;
      g.seen.set(k, stamp);
      // (The stretch of the line inside the block's slabs, if any.)
      let t0 = 0, t1 = 1, axis = -1;
      for (let c = 0; c < 3 && t0 <= t1; c++) {
        const min = k.min[c] - (c === 1 ? height : radius), max = k.max[c] + (c === 1 ? 0 : radius);
        if (Math.abs(d[c]) < 1e-9) { if (a[c] < min || a[c] > max) t0 = 2; continue; }
        const u = (min - a[c]) / d[c], v = (max - a[c]) / d[c];
        const enter = Math.min(u, v);
        if (enter >= t0) { t0 = enter; axis = c; }
        t1 = Math.min(t1, Math.max(u, v));
      }
      if (t0 > t1) continue;
      if (!first) return true;
      if (axis < 0 || t0 > first.fraction) continue;
      first.fraction = t0;
      first.normal = [0, 0, 0];
      first.normal[axis] = -Math.sign(d[axis]);
      found = true;
    }
  }
  return found;
}
