import * as THREE from 'three';
import { uploadPrefix } from './uploads';

// Each puff owns a 16-texel-wide rectangle. Successive groups of 16
// vertices occupy successive rows. Cache misses use the original samplers.
export const NOISE_WIDTH = 2048;
const WIDTH = NOISE_WIDTH, COLUMNS = WIDTH / 16;
// Leave headroom over a moving 720p view and cap the RG32F atlas at
// 2048 x 2048 (32 MiB). Larger views can always sample the volume directly.
const CAPACITY = [57344, 24576, 3584, 512, 128, 1024, 384, 128];

function sampleDirections(geo: THREE.InstancedBufferGeometry) {
  return geo.getAttribute('samples') ?? geo.getAttribute('position');
}

const PUFF_NOISE_GLSL = /* glsl */ `
  vec2 puffNoise(sampler3D field, vec3 point, float radius, float seed) {
    float n = textureLod(field, point / (radius * 1.5 + 30.0) + seed * 7.3, 0.0).r;
    float fine = textureLod(field, point / (radius * 0.45 + 14.0) + seed * 3.1, 0.0).r;
    return vec2(n, fine);
  }`;

export const READ_NOISE_GLSL = /* glsl */ `
  uniform highp sampler2D tNoise;
  in float iNoise;
  ${PUFF_NOISE_GLSL}
  vec2 readNoise(int vertex, vec3 point, float radius, float seed) {
    if (iNoise < 0.0) return puffNoise(tDetail, point, radius, seed);
    int start = int(iNoise);
    ivec2 p = ivec2(start % ${WIDTH}, start / ${WIDTH});
    return texelFetch(tNoise, p + ivec2(vertex % 16, vertex / 16), 0).rg;
  }`;

/** Cache the two camera-independent noise samples, before distance scaling
 * and subdivision blending. Depth and paint share the same cached values. */
export class PuffNoise {
  readonly texture = new THREE.Uniform<THREE.Texture | null>(null);
  private readonly target: THREE.WebGLRenderTarget;
  readonly directions: THREE.DataTexture;
  private readonly material: THREE.RawShaderMaterial;
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry>;
  private readonly dirty: THREE.InstancedBufferAttribute;
  private readonly levels: NoiseSlots[];
  private renderer?: THREE.WebGLRenderer;
  /** Rows in the atlas, each NOISE_WIDTH pairs wide. */
  readonly height: number;

  constructor(lods: { geo: THREE.InstancedBufferGeometry }[], balls: THREE.DataTexture, ballCount: number,
    perRow: number, detail: THREE.Data3DTexture, private invalidate: () => void) {
    let height = 0, capacity = 0;
    this.levels = lods.map(({ geo }, index) => {
      const count = Math.min(CAPACITY[index], ballCount);
      const slots = new NoiseSlots(geo, ballCount, count, height);
      height += slots.rows * Math.ceil(count / COLUMNS);
      capacity += count;
      return slots;
    });
    this.height = Math.max(1, height);
    this.target = new THREE.WebGLRenderTarget(WIDTH, Math.max(1, height), {
      format: THREE.RGFormat, type: THREE.FloatType, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    });
    // Curved meshes only need the original puff samples. Every level
    // uses a prefix of the same table, including the subdivision parents.
    const dir = sampleDirections(lods[lods.length - 1].geo);
    const data = new Float32Array(64 * Math.ceil(dir.count / 64) * 4);
    for (let i = 0; i < dir.count; i++) {
      data[4 * i] = dir.getX(i);
      data[4 * i + 1] = dir.getY(i);
      data[4 * i + 2] = dir.getZ(i);
    }
    this.directions = new THREE.DataTexture(data, 64, data.length / 256, THREE.RGBAFormat, THREE.FloatType);
    this.directions.needsUpdate = true;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 2, 1, 3]);
    this.dirty = new THREE.InstancedBufferAttribute(new Float32Array(4 * capacity), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('tile', this.dirty);
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { tDirections: { value: this.directions }, tBalls: { value: balls }, tDetail: { value: detail } },
      vertexShader: /* glsl */ `
        precision highp float;
        in vec3 position;
        in vec4 tile;
        uniform highp sampler2D tBalls;
        flat out vec4 centre;
        flat out vec3 radii;
        flat out ivec2 origin;
        void main() {
          int id = int(tile.w);
          ivec2 p = ivec2((id % ${perRow}) * 4, id / ${perRow});
          centre = texelFetch(tBalls, p, 0);
          radii = texelFetchOffset(tBalls, p, 0, ivec2(1, 0)).xyz;
          origin = ivec2(tile.xy);
          vec2 px = tile.xy + position.xy * vec2(16.0, tile.z);
          gl_Position = vec4(px * 2.0 / vec2(${WIDTH}.0, ${this.target.height}.0) - 1.0, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;
        flat in vec4 centre;
        flat in vec3 radii;
        flat in ivec2 origin;
        uniform highp sampler2D tDirections;
        uniform sampler3D tDetail;
        out vec2 noisePair;
        ${PUFF_NOISE_GLSL}
        void main() {
          ivec2 local = ivec2(gl_FragCoord.xy) - origin;
          int vertex = local.y * 16 + local.x;
          vec3 dir = texelFetch(tDirections, ivec2(vertex % 64, vertex / 64), 0).xyz;
          float radius = max(radii.x, max(radii.y, radii.z));
          noisePair = puffNoise(tDetail, centre.xyz + dir * radii, radius, centre.w);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
  }

  private readonly reset = () => {
    const supported = this.renderer?.extensions.has('EXT_color_buffer_float');
    this.texture.value = supported ? this.target.texture : null;
    for (const level of this.levels) level.reset();
    this.invalidate();
  };

  replaceBalls(count: number) {
    for (const level of this.levels) level.reset(count);
  }

  bind(renderer: THREE.WebGLRenderer) {
    if (renderer !== this.renderer) {
      this.renderer?.domElement.removeEventListener('webglcontextrestored', this.reset);
      this.renderer = renderer;
      renderer.domElement.addEventListener('webglcontextrestored', this.reset);
      this.reset();
    }
  }

  /**
   * Give the puffs now listed their slots and each puff's `iNoise` offset. Returns how many new slots need filling:
   * `tiles` holds each one's column, row, row count and ball, four floats apiece.
   */
  collect() {
    let count = 0;
    for (const level of this.levels) count = level.collect(this.dirty, count);
    return count;
  }

  get tiles() { return this.dirty.array as Float32Array; }

  // Called with autoClear off. The next cloud draw binds its own target.
  update(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    if (!this.texture.value) return;
    const count = this.collect();
    if (!count) return;
    this.mesh.geometry.instanceCount = count;
    uploadPrefix(this.dirty, count * 4);
    renderer.setRenderTarget(this.target);
    renderer.render(this.mesh, camera);
  }

  dispose() {
    this.renderer?.domElement.removeEventListener('webglcontextrestored', this.reset);
    this.target.dispose();
    this.directions.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/** Keep a bounded ring per detail level. Pin every hit before replacing old
 * entries so a camera cut can't evict a vertex needed later in the draw. */
export class NoiseSlots {
  readonly rows: number;
  private readonly offsets: THREE.InstancedBufferAttribute;
  private slots: Int32Array;
  private readonly owners: Int32Array;
  private readonly pinned: Uint8Array;
  private readonly misses: Uint32Array;
  private next = 0;
  private sourceVersion = -1;
  private offsetVersion = -1;
  private valid = 0;

  constructor(private geo: THREE.InstancedBufferGeometry, balls: number, private capacity: number, private top: number) {
    this.rows = Math.ceil(sampleDirections(geo).count / 16);
    this.slots = new Int32Array(balls);
    this.owners = new Int32Array(capacity);
    this.pinned = new Uint8Array(capacity);
    this.misses = new Uint32Array(capacity);
    this.offsets = new THREE.InstancedBufferAttribute(new Float32Array(geo.getAttribute('iBall').count), 1)
      .setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iNoise', this.offsets);
    this.reset();
  }

  reset(balls = this.slots.length) {
    if (this.slots.length !== balls) this.slots = new Int32Array(balls);
    this.offsets.array.fill(-1);
    this.offsets.clearUpdateRanges();
    this.offsets.needsUpdate = true;
    this.slots.fill(-1);
    this.owners.fill(-1);
    this.next = 0;
    this.valid = 0;
  }

  collect(dirty: THREE.InstancedBufferAttribute, cursor: number) {
    const n = this.geo.instanceCount;
    if (!n) return cursor;
    // Each level owns its slots. Its mapping stays valid until the visible
    // list changes, the cache resets or the direct sampling path runs.
    const source = this.geo.getAttribute('iBall') as THREE.InstancedBufferAttribute;
    if (n <= this.valid && source.version === this.sourceVersion && this.offsets.version === this.offsetVersion)
      return cursor;
    const ids = source.array, offsets = this.offsets.array;
    const { pinned, capacity, slots, owners, rows, top, misses } = this;
    pinned.fill(0);
    const limit = Math.min(n, capacity);
    // Most of a moving view is already cached. Write those offsets while
    // pinning them, then revisit only the puffs that need a new slot.
    let missing = 0;
    for (let i = 0; i < limit; i++) {
      const slot = slots[ids[i]];
      if (slot < 0) { misses[missing++] = i; continue; }
      pinned[slot] = 1;
      offsets[i] = 16 * (slot % COLUMNS) + (top + Math.floor(slot / COLUMNS) * rows) * WIDTH;
    }
    let next = this.next;
    for (let j = 0; j < missing; j++) {
      const i = misses[j], id = ids[i];
      let slot = slots[id];
      if (slot < 0) {
        while (pinned[next]) {
          if (++next === capacity) next = 0;
        }
        slot = next;
        pinned[slot] = 1;
        if (owners[slot] >= 0) slots[owners[slot]] = -1;
        owners[slot] = id;
        slots[id] = slot;
        dirty.setXYZW(cursor++, 16 * (slot % COLUMNS), top + Math.floor(slot / COLUMNS) * rows, rows, id);
        if (++next === capacity) next = 0;
      }
      offsets[i] = 16 * (slot % COLUMNS) + (top + Math.floor(slot / COLUMNS) * rows) * WIDTH;
    }
    this.next = next;
    offsets.fill(-1, limit, n);
    uploadPrefix(this.offsets, n);
    this.valid = n;
    this.sourceVersion = source.version;
    this.offsetVersion = this.offsets.version;
    return cursor;
  }
}
