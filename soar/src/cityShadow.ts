import { shadowSize } from './mobile';
import * as THREE from 'three';

export function cityShadowUniforms() {
  return {
    tCityBaked: new THREE.Uniform<THREE.DepthTexture | null>(null),
    cityBakedOn: new THREE.Uniform(false),
    cityBakedMatrix: new THREE.Uniform(new THREE.Matrix4()),
    cityBakedBias: new THREE.Uniform(new THREE.Vector2()),
  };
}

export const CITY_SHADOW_GLSL = /* glsl */ `
  uniform highp sampler2DShadow tCityBaked;
  uniform bool cityBakedOn;
  uniform mat4 cityBakedMatrix;
  uniform vec2 cityBakedBias;

  float bakedCoverAt(vec3 q) {
    if (!cityBakedOn || any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) return 0.0;
    return 1.0 - texture(tCityBaked, vec3(q.xy, q.z - cityBakedBias.x));
  }
  float bakedCover(vec3 world) {
    return bakedCoverAt((cityBakedMatrix * vec4(world, 1.0)).xyz);
  }
`;

export interface CityShadowBatch {
  mesh: THREE.Mesh;
  storeys: readonly { matrix: THREE.Matrix4; box: THREE.Box3 }[];
}

/** One fixed sun view of the complete city. Only the two live cascades
 * follow the eye, change detail or include moving objects. */
export class CityShadowScene {
  readonly uniforms = cityShadowUniforms();
  readonly scene = new THREE.Scene();
  private readonly boxes = new Set<THREE.Box3>();
  protected readonly direction = new THREE.Vector3();
  /** Snapshot all the transforms, including buildings outside the draw distance. */
  setCasters(batches: readonly CityShadowBatch[]) {
    for (const mesh of this.scene.children) {
      if (!(mesh instanceof THREE.InstancedMesh)) continue;
      mesh.dispose();
      mesh.material.dispose();
    }
    this.scene.clear();
    this.boxes.clear();
    this.direction.setScalar(0);
    this.uniforms.cityBakedOn.value = false;
    const matrix = new THREE.Matrix4();
    for (const { mesh, storeys } of batches) {
      const source = mesh.material as THREE.MeshStandardMaterial;
      const cut = source.alphaTest > 0 || source.transparent;
      const material = new THREE.MeshBasicMaterial({
        colorWrite: false, side: cut ? THREE.DoubleSide : THREE.BackSide,
        map: cut ? source.map : null, alphaTest: cut ? 0.5 : 0,
      });
      const caster = new THREE.InstancedMesh(mesh.geometry, material, storeys.length);
      caster.frustumCulled = false;
      storeys.forEach(({ matrix: transform, box }, i) => {
        caster.setMatrixAt(i, matrix.multiplyMatrices(transform, mesh.matrixWorld));
        this.boxes.add(box);
      });
      this.scene.add(caster);
    }
  }

  /** Called before the world switches to reversed depth. The cache always
   * uses ordinary depth, including when sampled by a reversed-depth camera. */
  prepare(sun: THREE.Vector3, enabled: boolean) {
    const u = this.uniforms;
    u.cityBakedOn.value = enabled && this.boxes.size > 0 && sun.lengthSq() > 0;
    if (!u.cityBakedOn.value || this.direction.distanceToSquared(sun) < 1e-12) return;

    const camera = new THREE.OrthographicCamera();
    camera.position.copy(sun);
    if (Math.abs(sun.y) > 0.99) camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    // Fit the individual towers in light space. Rotating a box around
    // the whole city wastes much of the map along diagonal streets.
    const bounds = new THREE.Box3(), part = new THREE.Box3();
    for (const box of this.boxes) bounds.union(part.copy(box).applyMatrix4(camera.matrixWorldInverse));
    const { min, max } = bounds.expandByScalar(12);
    camera.left = min.x; camera.right = max.x;
    camera.bottom = min.y; camera.top = max.y;
    camera.near = -max.z; camera.far = -min.z;
    camera.updateProjectionMatrix();

    u.cityBakedMatrix.value.makeScale(0.5, 0.5, 0.5).setPosition(0.5, 0.5, 0.5)
      .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    // Match the wide map's 0.8 m depth and 0.4 m normal bias through the blend.
    // Air samples only need the former, expressed in texture coordinates.
    u.cityBakedBias.value.set(0.8 / (max.z - min.z), 0.4);
    this.direction.copy(sun);
    return camera;
  }
}

export class CityShadow extends CityShadowScene {
  private readonly target: THREE.WebGLRenderTarget;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    super();
    const size = Math.min(shadowSize, renderer.capabilities.maxTextureSize);
    const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedShortType);
    depthTexture.compareFunction = THREE.LessEqualCompare;
    depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
    this.target = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, depthTexture });
    renderer.domElement.addEventListener('webglcontextrestored', () => this.direction.setScalar(0));
  }

  update(sun: THREE.Vector3, enabled: boolean) {
    const u = this.uniforms, r = this.renderer;
    const camera = this.prepare(sun, enabled);
    if (!camera) return false;
    const previous = r.getRenderTarget(), { autoClear, shadowMap } = r;
    const { autoUpdate, needsUpdate } = shadowMap;
    try {
      shadowMap.autoUpdate = shadowMap.needsUpdate = false;
      r.autoClear = false;
      r.setRenderTarget(this.target);
      r.clearDepth();
      r.render(this.scene, camera);
    } finally {
      r.setRenderTarget(previous);
      r.autoClear = autoClear;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
    }
    u.tCityBaked.value = this.target.depthTexture;
    return true;
  }
}
