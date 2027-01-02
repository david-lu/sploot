import type * as THREE from 'three';
import { optimized } from './optimizations';

/** Drop attachments of the bound target that nothing reads again. Call it
 * after the last draw and before the target changes or resolves: a tile-based
 * GPU writes them to memory as the pass ends, and then it's too late. */
export function dropAttachments(renderer: THREE.WebGLRenderer, ...kinds: ('COLOR' | 'DEPTH')[]) {
  if (!optimized('freshTargets')) return;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  gl.invalidateFramebuffer(gl.DRAW_FRAMEBUFFER, kinds.map(kind => kind === 'COLOR' ? gl.COLOR_ATTACHMENT0 : gl.DEPTH_ATTACHMENT));
}
