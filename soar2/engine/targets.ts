import * as THREE from 'three';
import { optimized } from '../../soar/src/optimizations';

function depthStencil(reversed: boolean) {
  const depth = new THREE.DepthTexture(1, 1);
  depth.format = THREE.DepthStencilFormat;
  depth.type = reversed ? THREE.FloatType : THREE.UnsignedInt248Type;
  return depth;
}

/** Bind a target that the next draw covers completely. Without a clear, a
 * tile-based GPU loads the old pixels from memory before it replaces them. */
export function fresh(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) {
  if (!optimized('freshTargets')) return;
  renderer.setRenderTarget(target);
  renderer.clear(true, false, false);
}

/** The world is the only multisampled surface. Post effects alternate
 * between two linear HDR colour targets with no depth attachments. */
export class FrameTargets {
  readonly world: THREE.WebGLRenderTarget;
  private readonly snapshot: THREE.WebGLRenderTarget;
  a = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  b = this.a.clone();
  history = this.a.clone();
  // The scene's own pair while it is drawn smaller than the canvas.
  private small?: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  get scene() { return this.small ?? [this.a, this.b]; }

  // Rotate a completed paint target out of the post chain for one frame.
  // Reusing the prior history as scratch avoids a full-resolution copy.
  remember(target: THREE.WebGLRenderTarget) {
    this.history.setSize(target.width, target.height);
    const at = this.small?.indexOf(target) ?? -1;
    if (at >= 0) this.small![at] = this.history;
    else if (target === this.a) this.a = this.history;
    else this.b = this.history;
    this.history = target;
  }

  constructor(reversed: boolean, directToTexture: boolean) {
    // Own the depth texture here. CloudShadowEffect finds its RGB mask
    // through depth.renderTarget and reads the stencil without writing it.
    this.snapshot = new THREE.WebGLRenderTarget(1, 1, {
      stencilBuffer: true, depthTexture: depthStencil(reversed),
    });
    // With separate MSAA renderbuffers the resolve can write straight to
    // the mask's depth/stencil attachment. Later effects sample it while
    // drawing into the renderbuffers, with only colour resolves enabled.
    // Direct multisample textures would feed back, so keep a copy there.
    this.world = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, samples: 4, stencilBuffer: true,
      depthTexture: directToTexture ? depthStencil(reversed) : this.depth,
    });
  }

  get depth() { return this.snapshot.depthTexture!; }

  /** The canvas size, then the size the scene is drawn at. */
  resize(canvasWidth: number, canvasHeight: number, width = canvasWidth, height = canvasHeight) {
    // Actor shader warmup binds the 1×1 world before the mask has ever
    // been drawn. Its owner then has no GPU disposal hook on the first
    // resize. Release the old immutable storage even in that order.
    if (this.world.depthTexture === this.depth && (this.world.width !== width || this.world.height !== height)) {
      this.depth.dispose();
    }
    for (const target of [this.a, this.b]) target.setSize(canvasWidth, canvasHeight);
    for (const target of [this.world, this.snapshot]) target.setSize(width, height);
    if (width === canvasWidth && height === canvasHeight) {
      this.small?.forEach(target => target.dispose());
      this.small = undefined;
    } else {
      this.small ??= [this.a.clone(), this.a.clone()];
      for (const target of this.small) target.setSize(width, height);
    }
  }

  drawWorld(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, before?: () => void) {
    const world = this.world;
    world.resolveDepthBuffer = true;
    renderer.setRenderTarget(world);
    if (optimized('freshTargets') && !before) {
      // Three may refresh a shadow map first. Clear after that, or the
      // four cleared samples make a trip to memory and back.
      renderer.autoClear = true;
      try { renderer.render(scene, camera); } finally { renderer.autoClear = false; }
    } else {
      renderer.clear(true, true, true);
      before?.();
      renderer.render(scene, camera);
    }
    if (world.depthTexture !== this.depth) {
      // Three's copyTextureToTexture copies only depth. Blit both aspects
      // from the resolved framebuffer so the mask retains all the actor IDs.
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const { width, height } = world;
      const resolved = renderer.properties.get(world) as { __webglFramebuffer: WebGLFramebuffer };
      renderer.setRenderTarget(this.snapshot);
      renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, resolved.__webglFramebuffer);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height,
        gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT, gl.NEAREST);
      renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    }
    renderer.setRenderTarget(null);
    // Later draws only change colour. Keep the original depth for the frame.
    world.resolveDepthBuffer = false;
  }
}
