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
  const [kept] = MeshoptSimplifier.simplify(new Uint32Array(indices), positions, 3,
    Math.floor(indices.length / 24) * 3, 0.018, ['Permissive']);
  if (kept.length < 36 || kept.length >= indices.length * 0.8) return;
  const before = bounds(positions, indices), after = bounds(positions, kept);
  for (let axis = 0; axis < 3; axis++) {
    const limit = (before[axis + 3] - before[axis]) * 0.025;
    if (after[axis] - before[axis] > limit || before[axis + 3] - after[axis + 3] > limit) return;
  }
  return indices instanceof Uint16Array ? new Uint16Array(kept) : kept;
}
