import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { FrameTargets } from '../../soar2/engine/targets';

for (const reverse of [false, true]) for (const direct of [false, true]) {
  it(`preserves the stencil mask on resize with reversed depth ${reverse}, direct MSAA ${direct}`, () => {
    const targets = new FrameTargets(reverse, direct);
    const { world, depth } = targets;
    const mask = depth.renderTarget!;
    expect(mask).not.toBe(world);
    expect(mask.stencilBuffer).toBe(true);
    expect(world.samples).toBe(4);
    expect(world.depthTexture === depth).toBe(!direct);
    expect(depth.type).toBe(reverse ? THREE.FloatType : THREE.UnsignedInt248Type);
    expect(depth.format).toBe(THREE.DepthStencilFormat);
    // prepareShaders can initialise the shared 1×1 depth via world
    // before the mask's own render target has any dispose listeners.
    const release = vi.fn();
    depth.addEventListener('dispose', release);

    const blit = vi.fn(), setRenderTarget = vi.fn();
    const renderer = {
      render: () => expect(world.resolveDepthBuffer).toBe(true),
      clear() {}, setRenderTarget,
      properties: { get: () => ({ __webglFramebuffer: {} }) },
      state: { bindFramebuffer() {} },
      getContext: () => ({ blitFramebuffer: blit, DEPTH_BUFFER_BIT: 256, STENCIL_BUFFER_BIT: 1024, NEAREST: 9728 }),
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene(), eye = new THREE.PerspectiveCamera();
    for (const [w, h] of [[640, 400], [1280, 800], [851, 532], [640, 400]]) {
      targets.resize(w, h);
      targets.resize(w, h);
      targets.drawWorld(renderer, scene, eye);
      expect(depth.renderTarget).toBe(mask);
      expect(mask.depthTexture).toBe(depth);
      expect([mask.width, mask.height, world.width, world.height]).toEqual([w, h, w, h]);
      expect(world.resolveDepthBuffer).toBe(false);
      expect(setRenderTarget).toHaveBeenLastCalledWith(null);
      if (direct) expect(blit).toHaveBeenLastCalledWith(0, 0, w, h, 0, 0, w, h, 1280, 9728);
    }
    expect(blit).toHaveBeenCalledTimes(direct ? 4 : 0);
    expect(release).toHaveBeenCalledTimes(direct ? 0 : 4);
  });
}

it('draws the scene below the canvas size and paints at the canvas size', () => {
  const targets = new FrameTargets(false, false);
  targets.resize(1000, 600);
  expect(targets.scene).toEqual([targets.a, targets.b]);
  targets.resize(1000, 600, 600, 360);
  const [c, d] = targets.scene;
  for (const t of [targets.world, targets.depth.renderTarget!, c, d]) expect([t.width, t.height]).toEqual([600, 360]);
  for (const t of [targets.a, targets.b]) expect([t.width, t.height]).toEqual([1000, 600]);
  // The finished painting leaves the chain for one frame, and only that pair changes.
  const painted = targets.b;
  targets.remember(painted);
  expect(targets.history).toBe(painted);
  expect(targets.b).not.toBe(painted);
  expect(targets.scene).toEqual([c, d]);
  const release = vi.fn();
  c.addEventListener('dispose', release);
  targets.resize(1000, 600);
  expect(release).toHaveBeenCalledOnce();
  expect(targets.scene).toEqual([targets.a, targets.b]);
  expect(targets.world.width).toBe(1000);
});
