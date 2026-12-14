import type { BufferAttribute, InterleavedBuffer } from 'three';

/** Stream the active prefix of a reusable buffer. Ranges are in components. */
export function uploadPrefix(buffer: BufferAttribute | InterleavedBuffer, length: number) {
  buffer.clearUpdateRanges();
  if (!length) return;
  buffer.addUpdateRange(0, length);
  buffer.needsUpdate = true;
}
