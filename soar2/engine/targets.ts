import * as THREE from 'three';

function depthStencil(reversed: boolean) {
  const depth = new THREE.DepthTexture(1, 1);
  depth.format = THREE.DepthStencilFormat;
  depth.type = reversed ? THREE.FloatType : THREE.UnsignedInt248Type;
  return depth;
}

/** The world is the only multisampled surface. Post effects alternate
 * between two linear HDR colour targets with no depth attachments. */
export class FrameTargets {
  readonly world: THREE.WebGLRenderTarget;
  private readonly snapshot: THREE.WebGLRenderTarget;
  a = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  b = this.a.clone();
  history = this.a.clone();

  // Rotate a completed paint target out of the post chain for one frame.
  // Reusing the prior history as scratch avoids a full-resolution copy.
  remember(target: THREE.WebGLRenderTarget) {
    this.history.setSize(target.width, target.height);
    if (target === this.a) this.a = this.history;
    else this.b = this.history;
    this.history = target;
  }

  constructor(reversed: boolean) {
    this.world = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, samples: 4, stencilBuffer: true, depthTexture: depthStencil(reversed),
    });
    // The pencil mask modifies live depth/stencil. Preserve the opaque depth
    // once for every reader, including smoke and streaks drawn after clouds.
    // CloudShadowEffect converts the stencil IDs to RGB in this target.
    this.snapshot = new THREE.WebGLRenderTarget(1, 1, {
      stencilBuffer: true, depthTexture: depthStencil(reversed),
    });
  }

  get depth() { return this.snapshot.depthTexture!; }

  resize(width: number, height: number) {
    for (const target of [this.world, this.snapshot, this.a, this.b]) target.setSize(width, height);
  }

  drawWorld(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const world = this.world;
    world.resolveDepthBuffer = true;
    renderer.setRenderTarget(world);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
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
    renderer.setRenderTarget(null);
    // Later draws only change colour. Keep the original depth for the frame.
    world.resolveDepthBuffer = false;
  }
}
