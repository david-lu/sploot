import { shadowSize } from './mobile';
import * as THREE from 'three';
import { shadowKey } from './shadowCache';
import { SHADOW_BLEND, ShadowTiles, type ShadowCaster, type ShadowLayout, type ShadowTile } from './shadowTiles';
import { uploadPrefix } from './uploads';

export function cityShadowUniforms() {
  return {
    tCityBaked: new THREE.Uniform<THREE.DepthTexture | null>(null),
    cityBakedOn: new THREE.Uniform(false),
    cityBakedRange: new THREE.Uniform(0),
    cityBakedMatrix: new THREE.Uniform(new THREE.Matrix4()),
    cityBakedBias: new THREE.Uniform(new THREE.Vector2()),
  };
}

export const CITY_SHADOW_GLSL = /* glsl */ `
  uniform highp sampler2DShadow tCityBaked;
  uniform bool cityBakedOn;
  uniform float cityBakedRange;
  uniform mat4 cityBakedMatrix;
  uniform vec2 cityBakedBias;

  float bakedCoverAt(vec3 q, float metres) {
    if (!cityBakedOn || metres >= cityBakedRange || any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) return 0.0;
    float fade = smoothstep(cityBakedRange - ${SHADOW_BLEND.toFixed(1)}, cityBakedRange, metres);
    return (1.0 - fade) * (1.0 - texture(tCityBaked, vec3(q.xy, q.z - cityBakedBias.x)));
  }
  float bakedCover(vec3 world, float metres) {
    return bakedCoverAt((cityBakedMatrix * vec4(world, 1.0)).xyz, metres);
  }
`;

// Both the suspended haze and droplets scatter the same directional
// light. Near towers use the live shadow map and far ones use the cache.
export const SCATTER_LIGHT_GLSL = /* glsl */ `
  uniform highp sampler2DShadow tCityWide;
  uniform bool cityWideOn;
  uniform mat4 cityWideMatrix;
  uniform float cityWideBias;
  float citySunAt(vec3 q, vec3 baked, float d) {
    float edge = max(abs(q.x - 0.5), abs(q.y - 0.5));
    float local = cityWideOn && q.z > 0. && q.z < 1. ? 1. - smoothstep(0.38, 0.49, edge) : 0.;
    float sun = local < 1. ? 1. - bakedCoverAt(baked, d) : 1.;
    if (local > 0.) sun = mix(sun, texture(tCityWide, vec3(q.xy, q.z + cityWideBias)), local);
    return sun;
  }
  float citySun(vec3 p, float d) {
    return citySunAt((cityWideMatrix * vec4(p, 1.)).xyz, (cityBakedMatrix * vec4(p, 1.)).xyz, d);
  }
`;

export interface CityShadowBatch {
  mesh: THREE.Mesh;
  geometry?: THREE.BufferGeometry;
  key?: string;
  storeys: readonly { matrix: THREE.Matrix4; box: THREE.Box3 }[];
}

/** A single shared projection for haze, walls and clouds. The renderers
 * only submit the instances of the selected tile, even on a cache miss. */
export class CityShadowScene {
  readonly uniforms = cityShadowUniforms();
  readonly scene = new THREE.Scene();
  /** Maximum metres of newly covered shadow per frame on tiled maps. */
  revealStep = 160;
  private readonly casters: ShadowCaster[] = [];
  private readonly batches: THREE.InstancedMesh[] = [];
  private pages?: ShadowTiles;
  private layout: ShadowLayout = 'tiled';
  private clear = true;
  private cache?: { sun: THREE.Vector3; backend: string };

  protected reset() {
    this.pages?.dispose();
    this.pages = undefined;
    this.clear = true;
    this.uniforms.cityBakedOn.value = false;
    this.uniforms.cityBakedRange.value = 0;
  }

  /** Persist just the startup sun. Scrubbing the lighting panel neither
   * floods storage with projections nor overwrites the original pages. */
  async preload(sun: THREE.Vector3, size: number, backend: string, eye = new THREE.Vector3()) {
    // A single skyline map is kept on the GPU for this sun direction.
    // No disk lookup, per-tile readbacks or camera-relative prefetch.
    if (this.layout === 'single' || !this.casters.length || !sun.lengthSq()) return;
    this.cache = { sun: sun.clone(), backend };
    await this.project(sun, size).preload(eye);
  }

  setCasters(batches: readonly CityShadowBatch[], layout: ShadowLayout = 'tiled') {
    this.layout = layout;
    this.reset();
    this.cache = undefined;
    this.scene.clear();
    for (const mesh of this.batches) {
      mesh.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.batches.length = this.casters.length = 0;
    for (const { mesh, geometry = mesh.geometry, storeys, key } of batches) {
      if (!storeys.length) continue;
      const source = mesh.material as THREE.MeshStandardMaterial;
      const cut = source.alphaTest > 0 || source.transparent;
      const material = new THREE.MeshBasicMaterial({
        colorWrite: false, side: cut ? THREE.DoubleSide : THREE.BackSide,
        map: cut ? source.map : null, alphaTest: cut ? 0.5 : 0,
      });
      const caster = new THREE.InstancedMesh(geometry, material, storeys.length);
      caster.frustumCulled = false;
      caster.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.batches.push(caster);
      for (const storey of storeys) {
        const matrix = new THREE.Matrix4().multiplyMatrices(storey.matrix, mesh.matrixWorld);
        const hash = key && !cut ? key + ':' + shadowKey(new Float32Array(matrix.elements)) : undefined;
        this.casters.push({ mesh: caster, box: storey.box, matrix, key: hash });
      }
    }
  }

  private project(sun: THREE.Vector3, size: number) {
    this.reset();
    const backend = this.cache?.sun.equals(sun) ? this.cache.backend : undefined;
    const pages = this.pages = new ShadowTiles(this.casters, sun, size, backend, this.layout);
    const camera = pages.camera, u = this.uniforms;
    u.cityBakedMatrix.value.makeScale(0.5, 0.5, 0.5).setPosition(0.5, 0.5, 0.5)
      .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    u.cityBakedBias.value.set(0.8 / (camera.far - camera.near), 0.4);
    return pages;
  }

  prepare(sun: THREE.Vector3, enabled: boolean, eye: THREE.Vector3, size: number) {
    const u = this.uniforms;
    if (!enabled || !this.casters.length || !sun.lengthSq()) {
      u.cityBakedOn.value = false;
      return;
    }
    const pages = this.pages && this.pages.size === size && this.pages.direction.distanceToSquared(sun) < 1e-12
      ? this.pages : this.project(sun, size);
    u.cityBakedOn.value = true;
    const clear = this.clear, tile = pages.next(eye);
    // Retract immediately if a jump exposes missing pages. Reveal newly
    // complete coverage gradually through the same soft distance fade.
    const range = pages.coverage(eye);
    u.cityBakedRange.value = pages.tiles.length === 1 ? range : Math.min(range, u.cityBakedRange.value + this.revealStep);
    if (!clear && !tile) return;
    this.clear = false;
    const data = tile?.data;
    if (tile) tile.data = undefined;
    if (tile && !data) {
      this.scene.clear();
      for (const [mesh, instances] of tile.groups) {
        mesh.count = instances.length;
        instances.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
        uploadPrefix(mesh.instanceMatrix, mesh.count * 16);
        this.scene.add(mesh);
      }
    }
    const save = tile?.key && !data && pages.canSave
      ? (pixels: Promise<Uint8Array<ArrayBuffer>>) => pages.save(tile, pixels) : undefined;
    return { camera: pages.camera, clear, tile, data, save };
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
    renderer.domElement.addEventListener('webglcontextrestored', () => this.reset());
  }

  // A camera jump can request many tiles at once. Keep the two transfer
  // programs alive across tiles, including while asynchronous reads finish.
  private readonly tileView = new THREE.Camera();
  private readonly tilePlane = new THREE.PlaneGeometry(2, 2);
  private readonly packDepth = new THREE.ShaderMaterial({
    uniforms: { source: { value: null as THREE.Texture | null } }, depthTest: false, depthWrite: false,
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      #include <packing>
      uniform highp sampler2D source;
      void main() { gl_FragColor = packDepthToRGBA(texelFetch(source, ivec2(gl_FragCoord.xy), 0).r); }`,
  });
  private readonly unpackDepth = new THREE.ShaderMaterial({
    uniforms: { saved: { value: null as THREE.Texture | null } }, colorWrite: false, depthFunc: THREE.AlwaysDepth,
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      #include <packing>
      uniform sampler2D saved;
      void main() { gl_FragDepth = unpackRGBAToDepth(texelFetch(saved, ivec2(gl_FragCoord.xy) % textureSize(saved, 0), 0)); }`,
  });

  private drawTile(material: THREE.ShaderMaterial) {
    const quad = new THREE.Mesh(this.tilePlane, material);
    quad.frustumCulled = false;
    this.renderer.render(quad, this.tileView);
  }

  /** Read the already rasterised depth. A second pass with a cropped
   * camera rounds vertices differently, especially along thin silhouettes.
   * Blit just the tile to a non-comparison depth texture for packing. */
  private capture(tile: ShadowTile) {
    const r = this.renderer, { x, y, size } = tile;
    const source = new THREE.WebGLRenderTarget(size, size, {
      format: THREE.RedFormat, depthTexture: new THREE.DepthTexture(size, size, THREE.UnsignedShortType),
    });
    const copy = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false });
    this.packDepth.uniforms.source.value = source.depthTexture;
    try {
      r.setRenderTarget(source);
      const region = new THREE.Box2(new THREE.Vector2(x, y), new THREE.Vector2(x + size, y + size));
      r.copyTextureToTexture(this.target.depthTexture!, source.depthTexture!, region);
      r.setRenderTarget(copy);
      this.drawTile(this.packDepth);
      const pixels = new Uint8Array(size * size * 4);
      return r.readRenderTargetPixelsAsync(copy, 0, 0, size, size, pixels)
        .then(() => pixels)
        .finally(() => copy.dispose());
    } finally {
      this.packDepth.uniforms.source.value = null;
      source.dispose();
    }
  }

  private restore(data: Uint8Array<ArrayBuffer>, size: number) {
    const texture = new THREE.DataTexture(data, size, size);
    texture.needsUpdate = true;
    this.unpackDepth.uniforms.saved.value = texture;
    try {
      this.drawTile(this.unpackDepth);
    } finally {
      this.unpackDepth.uniforms.saved.value = null;
      texture.dispose();
    }
  }

  update(sun: THREE.Vector3, enabled: boolean, eye = new THREE.Vector3()) {
    const u = this.uniforms, r = this.renderer;
    const range = u.cityBakedRange.value;
    const frame = this.prepare(sun, enabled, eye, this.target.width);
    if (!frame) return range !== u.cityBakedRange.value;
    const { clear, tile, camera, data, save } = frame;
    const previous = r.getRenderTarget(), { autoClear, shadowMap } = r;
    const { autoUpdate, needsUpdate } = shadowMap;
    try {
      shadowMap.autoUpdate = shadowMap.needsUpdate = false;
      r.autoClear = false;
      if (clear) {
        r.setRenderTarget(this.target);
        r.clearDepth();
      }
      if (tile) {
        this.target.scissor.set(tile.x, tile.y, tile.size, tile.size);
        this.target.scissorTest = true;
        r.setRenderTarget(this.target);
        if (data) this.restore(data, tile.size);
        else r.render(this.scene, camera);
        if (save) void save(this.capture(tile));
      }
    } finally {
      this.target.scissorTest = false;
      r.setRenderTarget(previous);
      r.autoClear = autoClear;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
    }
    u.tCityBaked.value = this.target.depthTexture;
    return true;
  }
}
