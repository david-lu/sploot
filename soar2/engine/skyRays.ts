import * as THREE from 'three';
import { BlendFunction, Effect, EffectPass } from 'postprocessing';
import { COMPOSITE_GLSL, type CloudsEffect } from '../../soar/src/cloudvol';
import { AIR_VOLUME } from '../../soar/src/hazeLighting';

const RAY_GLSL = COMPOSITE_GLSL.slice(0, COMPOSITE_GLSL.indexOf('  void mainImage('));

/** Runs the composite's own sky and mist functions once per shaft-grid ray. */
class Rays extends Effect {
  constructor(private readonly clouds: CloudsEffect) {
    super('SkyRays', RAY_GLSL + /* glsl */ `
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

/** Runs the composite's air lighting once per ray and distance. */
class Columns extends Effect {
  constructor(private readonly clouds: CloudsEffect) {
    super('AirColumns', /* glsl */ `
      #undef AIR_VOLUME
      vec2 columnUV;
      #define AIR_UV columnUV
    ` + RAY_GLSL + /* glsl */ `
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 tile = floor(uv * airVolumeTiles);
        columnUV = ((uv * airVolumeTiles - tile) * airVolumeGrid - 0.5) / (airVolumeGrid - 1.);
        float metres = airVolumeNear * (exp((tile.y * airVolumeTiles.x + tile.x) / airVolumeRate) - 1.);
        outputColor = vec4(0.);
        if (metres <= 0.) return;
        vec3 ray = rayAt(columnUV);
        vec4 air = airColumn(ray, metres, viewAlong(ray, skyAlong(ray)), false, 0.);
        outputColor = vec4(air.rgb * air.a, air.a);
      }`, {
      blendFunction: BlendFunction.SRC,
      uniforms: clouds.uniforms as Map<string, THREE.Uniform>,
      defines: clouds.defines as Map<string, string>,
    });
    clouds.addEventListener('change', () => this.setChanged());
  }

  override update() { this.clouds.update(); }
}

/** The lit haze in front of any pixel: 24 distances along a grid of rays.
 * The composite still resolves every silhouette at its own depth. */
export class AirVolume {
  private readonly target = new THREE.WebGLRenderTarget(AIR_VOLUME.width * AIR_VOLUME.across, AIR_VOLUME.height * AIR_VOLUME.down,
    { type: THREE.HalfFloatType, depthBuffer: false });
  readonly pass: EffectPass;

  constructor(camera: THREE.Camera, clouds: CloudsEffect) {
    this.pass = new EffectPass(camera, new Columns(clouds));
    this.pass.setSize(this.target.width, this.target.height);
    clouds.uniforms.set('tAirVolume', new THREE.Uniform(this.target.texture));
  }

  render(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, dt: number) {
    renderer.setRenderTarget(this.target);
    renderer.clear(true, false, false);
    this.pass.render(renderer, input, this.target, dt);
  }

  dispose() {
    this.pass.dispose();
    this.target.dispose();
  }
}
