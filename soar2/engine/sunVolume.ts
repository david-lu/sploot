import * as THREE from 'three';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import { PUFF_FIELD_GLSL } from '../../soar/src/cloudHaze';

// The projected column of the upper layer takes over at this height.
const SUN_CEILING = 1100;

// Six widening steps through the low cloud toward the sun.
// Needs PUFF_FIELD_GLSL.
export const SUN_WALK_GLSL = /* glsl */ `
  vec2 sunWalk(vec3 p, vec3 ray) {
    vec3 span = 1. / (puffMax - puffMin);
    float stepM = 34., path = 0., tau = 0.;
    for (int i = 0; i < 6; ++i) {
      vec3 q = p + ray * (path + 0.5 * stepM);
      if (q.y >= ${SUN_CEILING}.) break;
      vec3 uvw = (q - puffMin) * span;
      if (all(lessThan(abs(uvw - 0.5), vec3(0.5)))) {
        float f = textureLod(tPuff, uvw.yxz, log2(stepM / 30.)).r;
        tau += stepM * smoothstep(0.30, 0.69, f) * (1. - smoothstep(850., 1100., q.y));
      }
      path += stepM;
      stepM *= 1.8;
    }
    return exp(-tau * densityScale * SIGMA * vec2(1., 0.24));
  }
`;

/** That walk, kept for every point below the ceiling. The puffs never move,
 * so it depends on the sun and the density alone. Stored in x, z, y order
 * at the resolution of the puff field, one layer per row of altitude. The
 * spare channels hold two blurred copies of the field, for the light that
 * banks return: the picture's pass has no texture unit left for the field. Only the tips of
 * the two tallest towers stand above it. */
export class SunVolume {
  private target?: THREE.WebGL3DRenderTarget;
  private version = -1;
  private density = -1;
  private readonly sun = new THREE.Vector3();
  private readonly layer = new THREE.Uniform(0);
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly camera = new THREE.OrthographicCamera();
  readonly uniforms = {
    tSunVolume: new THREE.Uniform<THREE.Texture | null>(null),
    sunVolumeMin: new THREE.Uniform(new THREE.Vector3()),
    sunVolumeScale: new THREE.Uniform(new THREE.Vector3()),
  };

  constructor(private readonly clouds: CloudsEffect) {
    const u = clouds.uniforms;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float layer;
        uniform vec3 sunWorld, sunVolumeMin, sunVolumeScale;
        ${PUFF_FIELD_GLSL}
        ${SUN_WALK_GLSL}
        void main() {
          vec3 p = (sunVolumeMin + vec3(vUv, layer) / sunVolumeScale).xzy;
          vec3 uvw = (p - puffMin) / (puffMax - puffMin);
          gl_FragColor = vec4(sunWalk(p, sunWorld), textureLod(tPuff, uvw.yxz, 1.).r, textureLod(tPuff, uvw.yxz, 2.7).r);
        }
      `,
      uniforms: {
        layer: this.layer, sunWorld: u.get('sunWorld')!, tPuff: u.get('tPuff')!, densityScale: u.get('densityScale')!,
        puffMin: u.get('puffMin')!, puffMax: u.get('puffMax')!,
        sunVolumeMin: this.uniforms.sunVolumeMin, sunVolumeScale: this.uniforms.sunVolumeScale,
      },
    }));
    this.quad.frustumCulled = false;
  }

  update(renderer: THREE.WebGLRenderer) {
    const { puffs, puffMin, puffMax } = this.clouds.field;
    const sun = this.clouds.uniforms.get('sunWorld')!.value as THREE.Vector3;
    const density = this.clouds.uniforms.get('densityScale')!.value as number;
    if (puffs.version === this.version && density === this.density && this.sun.distanceToSquared(sun) < 1e-10) return;
    this.density = density;
    this.sun.copy(sun);
    const { width: ny, height: nx, depth: nz } = puffs.image as { width: number; height: number; depth: number };
    const dy = (puffMax.y - puffMin.y) / ny;
    const layers = Math.max(1, Math.min(ny, Math.ceil((SUN_CEILING - puffMin.y) / dy)));
    if (this.version !== puffs.version) {
      this.version = puffs.version;
      this.target?.dispose();
      this.target = new THREE.WebGL3DRenderTarget(nx, nz, layers, {
        format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      });
      this.uniforms.tSunVolume.value = this.target.texture;
      this.uniforms.sunVolumeMin.value.set(puffMin.x, puffMin.z, puffMin.y);
      this.uniforms.sunVolumeScale.value.set(1 / (puffMax.x - puffMin.x), 1 / (puffMax.z - puffMin.z), 1 / (layers * dy));
    }
    const old = renderer.getRenderTarget();
    for (let i = 0; i < layers; i++) {
      this.layer.value = (i + 0.5) / layers;
      renderer.setRenderTarget(this.target!, i);
      renderer.render(this.quad, this.camera);
    }
    renderer.setRenderTarget(old);
  }

  dispose() {
    this.target?.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
