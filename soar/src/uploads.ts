import type { BufferAttribute, InterleavedBuffer, Object3D } from 'three';

/** Pairs of [first instance, count], filled by intersectsFrustum for the
 * current pass. All cameras share the same instance buffer and indices. */
export const instanceRanges = new WeakMap<Object3D, number[]>();

/** Stream the active prefix of a reusable buffer. Ranges are in components. */
export function uploadPrefix(buffer: BufferAttribute | InterleavedBuffer, length: number) {
  buffer.clearUpdateRanges();
  if (!length) return;
  buffer.addUpdateRange(0, length);
  buffer.needsUpdate = true;
}
