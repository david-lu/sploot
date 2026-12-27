import { shadowSize } from './mobile';
import * as THREE from 'three';
import { readShadow, saveShadow, shadowKey } from './shadowCache';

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
  key?: string;
  storeys: readonly { matrix: THREE.Matrix4; box: THREE.Box3 }[];
}

/** One fixed sun view of the complete city. Only the two live cascades
 * follow the eye, change detail or include moving objects. */
export class CityShadowScene {
  readonly uniforms = cityShadowUniforms();
  readonly scene = new THREE.Scene();
  private readonly boxes = new Set<THREE.Box3>();
  protected readonly direction = new THREE.Vector3();
  private layout?: string;
  private startup?: { key: string; sun: THREE.Vector3; data?: Uint8Array<ArrayBuffer> };

  /** Read during startup only. Moving the sun in the lighting panel should
   * never cause a stream of readbacks, or overwrite a different projection. */
  async preload(sun: THREE.Vector3, size: number, backend: string) {
    if (!this.layout) return;
    const layout = this.layout, dir = sun.clone();
    const key = ['v1', backend, size, layout, ...dir.toArray()].join('/');
    const data = await readShadow('city', key, size * size * 4);
    if (this.layout === layout) this.startup = { key, sun: dir, data };
  }

  takeStartup(sun: THREE.Vector3) {
    const saved = this.startup;
    this.startup = undefined;
    return saved?.sun.equals(sun) ? saved : undefined;
  }

  /** Snapshot all the transforms, including buildings outside the draw distance. */
  setCasters(batches: readonly CityShadowBatch[]) {
    for (const mesh of this.scene.children) {
      if (!(mesh instanceof THREE.InstancedMesh)) continue;
      mesh.dispose();
      mesh.material.dispose();
    }
    this.scene.clear();
    this.boxes.clear();
    this.startup = undefined;
    const keys: string[] = [];
    this.direction.setScalar(0);
    this.uniforms.cityBakedOn.value = false;
    const matrix = new THREE.Matrix4();
    for (const { mesh, storeys, key } of batches) {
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
      if (key && !cut) {
        // The light camera is fitted to the union of all LOD bounds.
        // Changes to those bounds can move a projection even if the
        // highest-detail caster triangles themselves stayed identical.
        const bounds = storeys.map(({ box }) => [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]);
        keys.push([key, shadowKey(caster.instanceMatrix.array as Float32Array), shadowKey(bounds.join(','))].join('/'));
      }
    }
    this.layout = keys.length && keys.length === batches.length ? shadowKey(keys.join('/')) : undefined;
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

  /** A WebGL depth attachment cannot be read as pixels. On the initial
   * opaque bake only, write the same depths to a temporary colour target. */
  private capture(camera: THREE.Camera, key: string) {
    const r = this.renderer, size = this.target.width;
    const copy = new THREE.WebGLRenderTarget(size, size, {
      depthTexture: new THREE.DepthTexture(size, size, THREE.UnsignedShortType),
    });
    const depth = new THREE.MeshDepthMaterial({ side: THREE.BackSide, depthPacking: THREE.RGBADepthPacking });
    const colour = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    const previous = this.scene.overrideMaterial;
    try {
      this.scene.overrideMaterial = depth;
      r.setRenderTarget(copy);
      r.setClearColor(0xffffff, 1);
      r.clear();
      r.render(this.scene, camera);
      r.copyTextureToTexture(copy.depthTexture!, this.target.depthTexture!);
      const pixels = new Uint8Array(size * size * 4);
      void r.readRenderTargetPixelsAsync(copy, 0, 0, size, size, pixels)
        .then(() => saveShadow('city', key, pixels), () => false)
        .finally(() => copy.dispose());
    } finally {
      r.setClearColor(colour, alpha);
      this.scene.overrideMaterial = previous;
      depth.dispose();
    }
  }

  private restore(data: Uint8Array<ArrayBuffer>) {
    const size = this.target.width, texture = new THREE.DataTexture(data, size, size);
    texture.needsUpdate = true;
    const material = new THREE.ShaderMaterial({
      uniforms: { saved: { value: texture } }, colorWrite: false, depthFunc: THREE.AlwaysDepth,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        #include <packing>
        uniform sampler2D saved;
        void main() { gl_FragDepth = unpackRGBAToDepth(texelFetch(saved, ivec2(gl_FragCoord.xy), 0)); }`,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    try {
      this.renderer.render(quad, new THREE.Camera());
    } finally {
      quad.geometry.dispose();
      texture.dispose();
      material.dispose();
    }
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
      const startup = this.takeStartup(sun);
      if (startup?.data) this.restore(startup.data);
      else if (startup) this.capture(camera, startup.key);
      else r.render(this.scene, camera);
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
