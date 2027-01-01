import * as THREE from 'three';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import { PUFF_FIELD_GLSL } from '../../soar/src/cloudHaze';

// A lighting probe of the march reads the puff field at a fixed offset.
// Needs PUFF_FIELD_GLSL.
const PROBE_FIELD_GLSL = /* glsl */ `
  float field(vec3 p, float lod) {
    vec3 coord = (p - puffMin) / (puffMax - puffMin);
    if (any(greaterThan(abs(coord - 0.5), vec3(0.5)))) return 0.;
    return textureLod(tPuff, coord.yxz, lod).r;
  }
`;

export const CLOUD_PROBES_GLSL = /* glsl */ `
  uniform highp sampler3D tProbeSky, tProbeSun;
  // sky: the field 55 m and 139 m up, the sky past both flanks, and the
  // far half of the cone toward the sun.
  // sun: the field 11 and 23 strides along that cone, across the next
  // shoulder, and 39 m up.
  void cloudProbes(vec3 p, out vec4 sky, out vec4 sun) {
    vec3 at = ((p - puffMin) / (puffMax - puffMin)).xzy;
    sky = textureLod(tProbeSky, at, 0.);
    sun = textureLod(tProbeSun, at, 0.);
  }
`;

// Sideways the probes blur over far more than one voxel of the field.
// Keep every row of altitude, where a fold turns from sky to shade.
const COARSE = 2;

/** The wide lighting probes of the cloud march, kept for every point of the
 * puff field. The puffs never move, so only a new sun or city redraws them. */
export class CloudProbes {
  private targets: THREE.WebGL3DRenderTarget[] = [];
  private version = -1;
  private detail?: boolean;
  private readonly sun = new THREE.Vector3();
  private readonly layer = new THREE.Uniform(0);
  private readonly towardSun = new THREE.Uniform(false);
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly camera = new THREE.OrthographicCamera();
  readonly uniforms = {
    tProbeSky: new THREE.Uniform<THREE.Texture | null>(null),
    tProbeSun: new THREE.Uniform<THREE.Texture | null>(null),
  };

  constructor(private readonly clouds: CloudsEffect, lightFrame: THREE.Uniform<THREE.Matrix3>,
    private readonly detailed: THREE.Uniform<boolean>) {
    const u = clouds.uniforms;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */ `
        uniform bool towardSun;
        varying vec2 vUv;
        uniform float layer;
        uniform bool detailed;
        uniform vec3 sunWorld;
        uniform mat3 lightFrame;
        ${PUFF_FIELD_GLSL}
        ${PROBE_FIELD_GLSL}
        void main() {
          vec3 p = puffMin + vec3(vUv, layer).xzy * (puffMax - puffMin);
          float high = smoothstep(850., 1520., p.y);
          vec3 stride = sunWorld * mix(detailed ? 5. : 8., 14., high);
          if (towardSun) {
            float rise = mix(36., -58. * sunWorld.y, high);
            gl_FragColor = vec4(field(p + 11. * stride, 1.), field(p + 23. * stride, 1.),
              field(p + sunWorld * 83. + vec3(0., rise, 0.), 0.), field(p + vec3(0., 39., 0.), 0.));
            return;
          }
          vec3 side = 66. * lightFrame[0], top = p + vec3(0., 67., 0.);
          float flanks = 0.5 * (field(top + side, 1.) + field(top - side, 1.));
          float far = 32. * smoothstep(0.30, 0.75, field(p + 47. * stride, 2.));
          if (detailed) far += 64. * smoothstep(0.30, 0.75, field(p + 95. * stride, 3.));
          gl_FragColor = vec4(field(p + vec3(0., 55., 0.), 1.), field(p + vec3(0., 139., 0.), 2.), flanks, far / 96.);
        }
      `,
      uniforms: {
        layer: this.layer, towardSun: this.towardSun, lightFrame, detailed, sunWorld: u.get('sunWorld')!, tPuff: u.get('tPuff')!,
        puffMin: u.get('puffMin')!, puffMax: u.get('puffMax')!, densityScale: u.get('densityScale')!,
      },
    }));
    this.quad.frustumCulled = false;
  }

  update(renderer: THREE.WebGLRenderer) {
    const { puffs } = this.clouds.field;
    const sun = this.clouds.uniforms.get('sunWorld')!.value as THREE.Vector3;
    if (puffs.version === this.version && this.detail === this.detailed.value && this.sun.distanceToSquared(sun) < 1e-10) return;
    this.sun.copy(sun);
    this.detail = this.detailed.value;
    const { width: ny, height: nx, depth: nz } = puffs.image as { width: number; height: number; depth: number };
    if (this.version !== puffs.version) {
      this.version = puffs.version;
      for (const target of this.targets) target.dispose();
      this.targets = [0, 1].map(() => new THREE.WebGL3DRenderTarget(Math.ceil(nx / COARSE), Math.ceil(nz / COARSE), ny, {
        depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      }));
      this.uniforms.tProbeSky.value = this.targets[0].texture;
      this.uniforms.tProbeSun.value = this.targets[1].texture;
    }
    const old = renderer.getRenderTarget();
    this.targets.forEach((target, part) => {
      this.towardSun.value = part === 1;
      for (let i = 0; i < ny; i++) {
        this.layer.value = (i + 0.5) / ny;
        renderer.setRenderTarget(target, i);
        renderer.render(this.quad, this.camera);
      }
    });
    renderer.setRenderTarget(old);
  }

  dispose() {
    for (const target of this.targets) target.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
