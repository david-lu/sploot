import * as THREE from 'three';
import { ACTOR_SHADOW_GLSL } from './actorShadows';
import { PUFF_FIELD_GLSL, puffTransmissionGLSL } from './cloudHaze';
import type { CloudShadowEffect } from './cloudvol';
import { bindDissolve } from './dissolve';
import { SHADOW_COLOUR_GLSL } from './shadowColour';
import { uploadPrefix } from './uploads';

const FISH_CLOUD_GLSL = /* glsl */ `
  ${PUFF_FIELD_GLSL}
  ${puffTransmissionGLSL(18, 1.32, 18)}
  uniform vec3 csSun;
  uniform float cloudShade;
  float fishCloud(vec3 p) {
    return cloudShade > 0.0 ? 1.0 - puffTransmission(p + csSun * 2.0, csSun) : 0.0;
  }
`;

// Use the same pattern on both models. Different fish keep different
// parts of the pattern even when each covers only a couple of pixels.
export function bindFishLight(shader: THREE.WebGLProgramParametersWithUniforms, uniforms: Record<string, THREE.Uniform>) {
  Object.assign(shader.uniforms, uniforms);
  bindDissolve(shader, 'vec4((fullFishMesh || school.z == 0.0) ? 1.0 : fishLevel * school.z, instanceMatrix[3].xyz)');
  shader.vertexShader = /* glsl */ `
    uniform bool fullFishMesh, individualFishLight;
    attribute vec4 school;
    attribute float fishLevel;
    flat varying vec3 vSchool;
  ` + shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
    vSchool = vec3(school.xy, individualFishLight ? 1.0 : school.z);
    vDissolveAt.x += fishPaint.w;
    #include <begin_vertex>`);
  shader.fragmentShader = /* glsl */ `
    uniform sampler2D tSchool;
    flat varying vec3 vSchool;
    uniform vec3 shadowSky;
    uniform bool naturalLight;
    ${FISH_CLOUD_GLSL}
    ${SHADOW_COLOUR_GLSL}
  ` + shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
    #if NUM_DIR_LIGHTS > 0
      // Cloud cover follows the same shared-to-individual transition as
      // cast shadows. Apply it here before the models resolve together.
      if (!naturalLight && sunShare > 0.0 && cloudShade > 0.0) {
        float cloud = schoolShade.g;
        if (vSchool.z > 0.0) cloud = mix(cloud, fishCloud(castPoint), vSchool.z);
        cloud *= cloudShade;
        vec3 bounce = min(outgoingLight, shadowSky * 0.015);
        float blocked = cloud * smoothstep(0.0, 0.1, soarFacing) * (1.0 - soarCast);
        outgoingLight = paintShadow(outgoingLight, cloud * sunShare, blocked, shadowSky,
          shadowView(castPoint - cameraPosition), castPoint.y, up, 0.0, 1.0, 0.0, materialKeepHue);
        outgoingLight += 0.75 * max(bounce - outgoingLight, 0.0);
      }
    #endif
    #include <opaque_fragment>`);
}

/** One texel per route, independent of draw order and visibility. Blend the
 * new coverage into that texel on the GPU, without reading a shadow map back. */
export class SchoolLight {
  private readonly target: THREE.WebGLRenderTarget;
  readonly centres: THREE.BufferAttribute;
  readonly samples: THREE.BufferAttribute;
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly uniforms: Record<string, THREE.Uniform> = {
    fullFishMesh: new THREE.Uniform(false),
    individualFishLight: new THREE.Uniform(false),
  };
  private count = 0;

  constructor(routes: number, shadows?: CloudShadowEffect) {
    const width = Math.max(1, Math.ceil(Math.sqrt(routes)));
    this.target = new THREE.WebGLRenderTarget(width, width, {
      type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    });
    this.uniforms.tSchool = new THREE.Uniform(this.target.texture);
    const uniforms: Record<string, THREE.Uniform> = { response: new THREE.Uniform(1) };
    if (shadows) {
      this.uniforms.shadowSky = shadows.u('shadowSky');
      for (const name of ['csSun', 'cloudShade', 'tPuff', 'puffMin', 'puffMax', 'densityScale'])
        uniforms[name] = this.uniforms[name] = shadows.u(name);
      for (const name of ['tPlayer', 'playerOn', 'playerViewProj', 'playerBias', 'soldiersOn', 'soldierViewProj',
        'tCityWide', 'cityWideOn', 'cityWideMatrix', 'cityWideBias']) uniforms[name] = shadows.u(name);
    }
    this.centres = new THREE.BufferAttribute(new Float32Array(routes * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.samples = new THREE.BufferAttribute(new Float32Array(routes * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const geometry = new THREE.BufferGeometry().setAttribute('position', this.centres).setAttribute('sampleAt', this.samples);
    const material = new THREE.ShaderMaterial({
      uniforms, depthTest: false, depthWrite: false, transparent: true,
      vertexShader: /* glsl */ `
        attribute vec3 sampleAt;
        uniform float response;
        varying vec3 centre;
        varying float weight;
        void main() {
          centre = position;
          weight = max(response, sampleAt.z);
          gl_Position = vec4((sampleAt.xy + 0.5) * (2.0 / ${width}.0) - 1.0, 0.0, 1.0);
          gl_PointSize = 1.0;
        }`,
      fragmentShader: /* glsl */ `
        ${ACTOR_SHADOW_GLSL}
        ${FISH_CLOUD_GLSL}
        varying vec3 centre;
        varying float weight;
        void main() {
          // Distant schools are always beyond the camera's close cascade.
          float visibility = pastActors(centre);
          if (cityWideOn) {
            vec3 sc = (cityWideMatrix * vec4(centre, 1.0)).xyz;
            vec3 eye = (cityWideMatrix * vec4(cameraPosition, 1.0)).xyz;
            float reach = 1.0 - smoothstep(0.55, 0.86, 2.0 * length(sc.xy - eye.xy));
            if (reach > 0.0 && sc.z > 0.0 && sc.z < 1.0) {
              float city = texture(tCityWide, vec3(sc.xy, sc.z + cityWideBias));
              visibility = min(visibility, mix(1.0, city, reach));
            }
          }
          gl_FragColor = vec4(1.0 - visibility, fishCloud(centre), 0.0, weight);
        }`,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
  }

  get width() { return this.target.width; }
  get sampleCount() { return this.count; }

  begin() { this.count = 0; }

  sample(id: number, centre: THREE.Vector3, elapsed: number, school: THREE.InstancedBufferAttribute) {
    const x = id % this.target.width, y = Math.floor(id / this.target.width);
    // Seed a new school or a time jump from the current light.
    const reset = elapsed < 0 || elapsed > 0.5;
    this.centres.setXYZ(this.count, centre.x, centre.y, centre.z);
    this.samples.setXYZ(this.count++, x, y, reset ? 1 : 0);
    school.setXY(0, x, y);
  }

  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, dt: number) {
    if (!this.count) return;
    const auto = renderer.autoClear, target = renderer.getRenderTarget();
    try {
      // Retain the previous frame. The same exponential response works in
      // both directions, even when only the light moves and the fish pause.
      renderer.autoClear = false;
      this.points.material.uniforms.response.value = 1 - Math.exp(-dt / 0.18);
      this.points.geometry.setDrawRange(0, this.count);
      uploadPrefix(this.centres, this.count * 3);
      uploadPrefix(this.samples, this.count * 3);
      renderer.setRenderTarget(this.target);
      renderer.render(this.points, camera);
    } finally {
      renderer.setRenderTarget(target);
      renderer.autoClear = auto;
    }
  }
}
