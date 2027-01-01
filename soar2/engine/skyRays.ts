import * as THREE from 'three';
import { BlendFunction, Effect, EffectPass } from 'postprocessing';
import { COMPOSITE_GLSL, type CloudsEffect } from '../../soar/src/cloudvol';

/** Runs the composite's own sky and mist functions once per shaft-grid ray. */
class Rays extends Effect {
  constructor(private readonly clouds: CloudsEffect) {
    super('SkyRays', COMPOSITE_GLSL.slice(0, COMPOSITE_GLSL.indexOf('  void mainImage(')) + /* glsl */ `
      layout(location = 1) out highp vec4 rayMist;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 ray = rayAt(uv);
        vec3 sky = skyAlong(ray);
        rayMist = skyMist(viewAlong(ray, sky), ray);
        outputColor = vec4(sky, 1.);
      }`, {
      blendFunction: BlendFunction.SRC,
      uniforms: clouds.uniforms as Map<string, THREE.Uniform>,
      defines: clouds.defines as Map<string, string>,
    });
    clouds.addEventListener('change', () => this.setChanged());
  }

  override update() { this.clouds.update(); }
}

/** Sky colour and the complete mist column for each ray. Neither sees the
 * scene, so the composite can read them at any pixel without an edge. */
export class SkyRays {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { count: 2, type: THREE.HalfFloatType, depthBuffer: false });
  readonly pass: EffectPass;

  constructor(camera: THREE.Camera, clouds: CloudsEffect) {
    this.pass = new EffectPass(camera, new Rays(clouds));
    clouds.uniforms.set('tRaySky', new THREE.Uniform(this.target.textures[0]));
    clouds.uniforms.set('tRayMist', new THREE.Uniform(this.target.textures[1]));
  }

  // Four page pixels is a quarter of a degree, finer than the sky table.
  resize(width: number, height: number, pixelRatio: number) {
    const stride = 4 * Math.max(1, pixelRatio);
    const w = Math.ceil(width / stride), h = Math.ceil(height / stride);
    this.target.setSize(w, h);
    this.pass.setSize(w, h);
  }

  render(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, dt: number) {
    renderer.setRenderTarget(this.target);
    renderer.clear(true, false, false);
    this.pass.render(renderer, input, this.target, dt);
  }
}
