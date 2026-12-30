import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import type { WallSurface } from './distantWalls';

// Reject a collapse that lost an extremity, especially the top or bottom
// slab where two independently simplified storeys must still meet.
function bounds(positions: Float32Array, indices: WallSurface['indices']) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const i of indices) for (let axis = 0; axis < 3; axis++) {
    const x = positions[i * 3 + axis];
    box[axis] = Math.min(x, box[axis]);
    box[axis + 3] = Math.max(x, box[axis + 3]);
  }
  return box;
}

export function simplifyWall({ positions, indices }: WallSurface) {
  if (indices.length < 240) return;
  // The kit splits hard normals and UV seams at nearly every corner.
  // Allow collapses across those seams without welding or moving vertices.
  // Only the camera batch beyond 1.8 km uses this index. Group small
  // channels there, retrying at the original tolerance if a corner,
  // roof or supporting slab would be lost.
  const source = new Uint32Array(indices);
  const before = bounds(positions, indices);
  for (const [divisor, error] of [[48, 0.025], [24, 0.018]]) {
    const [kept] = MeshoptSimplifier.simplify(source, positions, 3,
      Math.floor(indices.length / divisor) * 3, error, ['Permissive']);
    if (kept.length < 36 || kept.length >= indices.length * 0.8) continue;
    const after = bounds(positions, kept);
    const fits = [0, 1, 2].every(axis => {
      const limit = (before[axis + 3] - before[axis]) * 0.025;
      return after[axis] - before[axis] <= limit && before[axis + 3] - after[axis + 3] <= limit;
    });
    if (fits) return indices instanceof Uint16Array ? new Uint16Array(kept) : kept;
  }
}
