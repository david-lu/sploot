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

/** Square roots of two colours this close look alike: one and a half steps of the screen. */
export const FLAT_ROOT = '0.006';

/** Set a colour target's format. Half floats hold scene light. Once the tone
 * curve has run, 32 bits are as fine as the screen: sRGB where the strokes
 * blend, and square roots in ten bits for the painting that later frames
 * build on, or its small errors would pile up. */
function format(target: THREE.WebGLRenderTarget, kind: 'light' | 'colour' | 'roots') {
  const { texture } = target;
  const type = kind === 'light' ? THREE.HalfFloatType : kind === 'colour' ? THREE.UnsignedByteType
    : 'UNSIGNED_INT_2_10_10_10_REV' as unknown as THREE.TextureDataType;
  if (texture.type === type) return;
  target.dispose();
  texture.type = type;
  texture.internalFormat = kind === 'roots' ? 'RGB10_A2' : null;
  texture.colorSpace = kind === 'colour' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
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
  /** The same size as the scene's pair, for a picture with its tone curve applied. */
  toned?: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  /** Display colours in 32 bits from the tone curve on. Needs a scene pair of its own. */
  short = false;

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
    const short = this.short && !!this.small;
    format(this.a, short ? 'colour' : 'light');
    for (const target of [this.b, this.history]) format(target, short ? 'roots' : 'light');
    if (short) {
      this.toned ??= [this.a.clone(), this.a.clone()];
      for (const target of this.toned) target.setSize(width, height);
    } else {
      this.toned?.forEach(target => target.dispose());
      this.toned = undefined;
    }
  }

  // WebGL resolves the samples with a draw of its own on Metal. Without this it
  // first loads last frame's picture and depth, only to cover them.
  private forget(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) {
    const { __webglFramebuffer: resolved } = renderer.properties.get(target) as { __webglFramebuffer?: WebGLFramebuffer };
    if (!resolved) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved);
    gl.invalidateFramebuffer(gl.DRAW_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_STENCIL_ATTACHMENT]);
  }

  drawWorld(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const world = this.world;
    world.resolveDepthBuffer = true;
    if (optimized('shortPaint')) this.forget(renderer, world);
    renderer.setRenderTarget(world);
    if (optimized('freshTargets')) {
      // Three may refresh a shadow map first. Clear after that, or the
      // four cleared samples make a trip to memory and back.
      renderer.autoClear = true;
      try { renderer.render(scene, camera); } finally { renderer.autoClear = false; }
    } else {
      renderer.clear(true, true, true);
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
