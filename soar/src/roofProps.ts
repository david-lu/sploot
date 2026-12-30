/** Instanced city props. Only rotating dishes, hinged lids and loot use
 * the moving shadow atlas. The cargo stays in the cached sun maps. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { SOLDIER_LAYER } from './actorShadows';
import { charcoalMaterial, ROOFTOP_PAINT } from './charcoal';
import type { City } from './city';
import type { Gunners } from './npcs';
import { capacity, SIZE, type PropKind } from './outpost';
import { OUTPOST_MODELS, outpostMesh } from './outpostMesh';
import { QUALITY_PRESETS, type Quality } from './quality';
import { CRATE_LOOT, LOOT_TIME, Rooftops, siteAt, type Prop, type Roof } from './rooftops';
import { instanceRanges, uploadPrefix } from './uploads';

export const ROOF_REACH = QUALITY_PRESETS.Ultra.longProps;
interface Batch {
  mesh: THREE.InstancedMesh;
  bounds: THREE.Sphere[];
  fade: THREE.InstancedBufferAttribute;
  moss?: THREE.InstancedInterleavedBuffer;
  moving: boolean;
  props: Prop[];
  casters?: Set<Prop>;
  poses: number[];
  count: number;
  dirty: boolean;
  fadeDirty: boolean;
}

const STATIC = ['base', 'chest'] as const;
const MOVING = ['dish', 'lid'] as const;
type Model = PropKind | typeof MOVING[number] | typeof CRATE_LOOT.item;
type RoofPaint = Pick<City, 'paint' | 'roofProjections'>;

// A batch can span the whole city while a shadow tile covers just one roof.
// Test the instances before submitting the batch to each camera.
function cullProps(mesh: THREE.InstancedMesh) {
  const bounds: THREE.Sphere[] = [], ranges: number[] = [];
  const sphere = new THREE.Sphere();
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  instanceRanges.set(mesh, ranges);
  mesh.intersectsFrustum = frustum => {
    ranges.length = 0;
    // Empty batches are only visible for the initial shader and buffer upload.
    if (!mesh.count) return true;
    let first = -1;
    for (let i = 0; i < mesh.count; i++) {
      if (frustum.intersectsSphere(sphere.copy(bounds[i]).applyMatrix4(mesh.matrixWorld))) {
        if (first < 0) first = i;
      } else if (first >= 0) {
        ranges.push(first, i - first);
        first = -1;
      }
    }
    if (first >= 0) ranges.push(first, mesh.count - first);
    return ranges.length > 0;
  };
  return bounds;
}

export class RoofProps {
  readonly group = new THREE.Group();
  readonly sites: Rooftops;
  nearby = false;
  raysChanged = false;
  private pendingShadows = false;
  private readonly pendingBounds = new THREE.Box3();
  readonly shadowBounds = new THREE.Box3();
  private readonly propBox = new THREE.Box3();
  private readonly propSphere = new THREE.Sphere();
  private readonly fullDetail = new WeakSet<Roof>();
  private readonly shadowEye = new THREE.Vector3();
  private shadowTime = -Infinity;
  private shadowRange = 0;
  private readonly batches = new Map<string, Batch>();
  private readonly matrix = new THREE.Matrix4();
  private readonly pivot = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();

  static async load(npcs: Gunners, url: string, city?: RoofPaint) {
    const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);
    return new RoofProps(npcs, scene, city);
  }

  constructor(npcs: Gunners, models: THREE.Object3D, private readonly city?: RoofPaint) {
    this.group.name = 'Rooftop stations';
    this.sites = new Rooftops(npcs);
    // Store per-instance fades on geometry. Batches with the same textures
    // and finish can then share the entire material across the station.
    const paints = new Map<string, THREE.MeshLambertMaterial>();
    const batch = (kind: Model, moving: boolean, far: boolean, geometry?: THREE.BufferGeometry) => {
      const name = kind + (far ? 'Far' : '');
      let map = null, normalMap = null;
      if (!geometry) {
        const model = models.getObjectByName(name);
        if (!(model instanceof THREE.Mesh)) throw new Error('Missing rooftop model ' + name);
        geometry = model.geometry as THREE.BufferGeometry;
        ({ map, normalMap } = model.material as THREE.MeshStandardMaterial);
        if (map) map.anisotropy = 4;
      }
      if (far) normalMap = null;
      const finish = kind === 'chest' || kind === 'lid' ? 'case' : kind === 'base' || kind === 'dish' ? 'dish' : 'panel';
      const vertexColors = geometry.hasAttribute('color'), edges = geometry.hasAttribute('edges');
      const key = [finish, map?.id, normalMap?.id, vertexColors, edges].join('/');
      let paint = paints.get(key);
      if (!paint) {
        paint = charcoalMaterial(new THREE.MeshLambertMaterial({ color: ROOFTOP_PAINT, map, normalMap, vertexColors }),
          { kind: 'outpost', paint: finish, edges, moss: city?.paint });
        paints.set(key, paint);
      }
      // (A camp's share on each crew's roof, and every one of the ruins' own.)
      const source = kind === 'dish' ? 'base' : kind;
      const copies = capacity(kind), decor = source in SIZE ? this.sites.decorCount(source as PropKind) : 0;
      const mesh = new THREE.InstancedMesh(geometry, paint, Math.max(1, npcs.rooftops.size * copies + decor));
      mesh.name = name;
      mesh.renderOrder = 1; // Write the charcoal stencil after opaque walls.
      mesh.receiveShadow = true;
      mesh.castShadow = !moving;
      if (moving) mesh.layers.enable(SOLDIER_LAYER);
      mesh.count = 0;
      mesh.visible = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const bounds = cullProps(mesh);
      const fade = new THREE.InstancedBufferAttribute(new Float32Array(mesh.instanceMatrix.count * 4), 4);
      mesh.geometry.setAttribute('fade', fade.setUsage(THREE.DynamicDrawUsage));
      let moss;
      if (city) {
        // A negative layer leaves detached lids, dishes and loot clean
        // without splitting the materials they share with the fixed parts.
        moss = new THREE.InstancedInterleavedBuffer(new Float32Array(mesh.instanceMatrix.count * 8).fill(-1), 8);
        geometry.setAttribute('mossBase', new THREE.InterleavedBufferAttribute(moss, 4, 0));
        geometry.setAttribute('mossAxes', new THREE.InterleavedBufferAttribute(moss, 4, 4));
        if (!moving) moss.setUsage(THREE.DynamicDrawUsage);
      }
      this.batches.set(name, { mesh, bounds, fade, moss, moving, props: [], poses: [], count: 0, dirty: false, fadeDirty: false });
      this.group.add(mesh);
    };
    for (const far of [false, true]) {
      for (const kind of OUTPOST_MODELS) batch(kind, false, far, outpostMesh(kind, far));
      for (const kind of STATIC) batch(kind, false, far);
      for (const kind of MOVING) batch(kind, true, far);
    }
    batch(CRATE_LOOT.item, true, false);
  }

  // Only one representation of each prop belongs in a ray query, even
  // while the colour pass is cross-fading both levels of detail.
  rayMeshes() {
    return [...this.batches.values()]
      .filter(({ mesh, moving }) => !moving && !mesh.name.endsWith('Far'))
      .map(({ mesh }) => mesh);
  }

  private at({ foot, yaw, scale }: Prop) {
    return this.matrix.makeRotationY(yaw).scale(this.scale.setScalar(scale)).setPosition(...foot);
  }

  // Layout replaces a prop when its transform changes. Compare by identity
  // within each detail level, as removing one instance can shift every slot.
  // Include departures too, so their old shadows are erased on the next flush.
  private changedCasters(batch: Batch) {
    const previous = batch.casters;
    batch.casters = new Set(batch.props);
    const include = (prop: Prop) => {
      this.propSphere.copy(batch.mesh.geometry.boundingSphere!).applyMatrix4(this.at(prop));
      this.pendingBounds.union(this.propSphere.getBoundingBox(this.propBox));
    };
    for (const prop of batch.casters) if (!previous?.has(prop)) include(prop);
    if (previous) for (const prop of previous) if (!batch.casters.has(prop)) include(prop);
  }

  private put(site: Roof, prop: Prop, kind: Model, far: boolean, amount: number, pose = 0) {
    const batch = this.batches.get(kind + (far ? 'Far' : ''))!;
    const i = batch.count++;
    // Layout creates fresh prop objects if a crew changes floors.
    const replaced = batch.props[i] !== prop;
    if (replaced && batch.moss && !batch.moving) {
      const roof = this.city?.roofProjections.get(site.section ?? site.block);
      const offset = i * batch.moss.stride;
      if (roof) {
        // Project the foot once in double precision. The shader only
        // transforms short offsets from it, even far from the origin.
        this.scale.set(...prop.foot).applyMatrix4(roof.toUV).toArray(batch.moss.array, offset);
        const m = roof.toUV.elements;
        batch.moss.array.set([roof.layer, m[0], m[8], Math.hypot(m[2], m[10]), m[5]], offset + 3);
      } else batch.moss.array[offset + 3] = -1;
    }
    // A lid only moves while it opens. Keep settled transforms and their
    // instance buffers even when the camera is changing the fade.
    if (replaced || batch.poses[i] !== pose) {
      batch.props[i] = prop;
      batch.poses[i] = pose;
      const matrix = this.at(prop);
      if (kind === 'dish') matrix.multiply(this.pivot.makeRotationY(0.45 * pose + prop.foot[0]));
      else if (kind === 'lid') matrix.multiply(this.pivot.makeRotationX(pose).setPosition(0, 0.8, -0.57));
      else if (kind === CRATE_LOOT.item) {
        const rise = THREE.MathUtils.smoothstep(pose, 0.2, LOOT_TIME);
        const s = Math.sin(Math.PI * (pose - 0.2) / (LOOT_TIME - 0.2));
        const loot = this.pivot.makeRotationY((pose - 0.7) * 5).setPosition(0, 0.86 + rise * 1.65, 0);
        matrix.multiply(loot).scale(this.scale.setScalar(s));
      }
      batch.mesh.setMatrixAt(i, matrix);
      (batch.bounds[i] ??= new THREE.Sphere()).copy(batch.mesh.geometry.boundingSphere!).applyMatrix4(matrix);
      batch.dirty = true;
    }
    if (replaced || batch.fade.getX(i) !== Math.fround(amount)) {
      batch.fade.setXYZW(i, amount, ...siteAt(site));
      batch.fadeDirty = true;
    }
  }

  private draw(site: Roof, far: boolean, fade: number, clock: number) {
    for (const p of site.props) {
      this.put(site, p, p.kind, far, fade);
      if (p.kind === 'base') {
        this.put(site, p, 'dish', far, fade, clock);
      } else if (p.kind === 'chest') {
        const t = site.opened === undefined ? 0 : clock - site.opened;
        const angle = -1.86 * THREE.MathUtils.smootherstep(t, 0, 0.5);
        this.put(site, p, 'lid', far, fade, angle);
        if (!far && t > 0.2 && t < LOOT_TIME) this.put(site, p, CRATE_LOOT.item, false, 1, t);
      }
    }
  }

  /** Fades change coverage in the colour pass. Only changes to the set of
   * static instances or their transforms invalidate the cached sun maps. */
  update(eye: THREE.Vector3, reach: number, clock: number, quality: Pick<Quality, 'longProps' | 'propDetail'> = QUALITY_PRESETS.Ultra) {
    this.sites.update(eye.x, eye.y, eye.z, reach, clock);
    // Keep streaming, interaction and collisions independent of the
    // visual cutoff. Start fading beyond the crew's 320 m draw range.
    const draw = Math.min(reach, quality.longProps);
    // Interpolate the original 55–90 m and 90–140 m transitions.
    const end = quality.propDetail, start = 55 + (end - 90) * 0.7;
    for (const batch of this.batches.values()) {
      batch.count = 0;
      batch.dirty = false;
      batch.fadeDirty = false;
    }
    this.nearby = false;
    let detailChanged = false;
    for (const site of this.sites.active) {
      const d = site.distance;
      if (d >= draw) { site.coverage = 0; continue; }
      this.nearby ||= d < 360;
      // Roofs in the opening view are already in place. Ease in later arrivals together.
      const arrival = site.entered === 0 ? 1 : THREE.MathUtils.smoothstep(clock - site.entered, 0, 0.6);
      const fade = Math.min(arrival, 1 - THREE.MathUtils.smoothstep(d, draw * 0.56, draw));
      site.coverage = fade;
      const detail = 1 - THREE.MathUtils.smoothstep(d, start, end);
      // At the inner edge of the dissolve only the far batch changes.
      // It still casts onto a close roof, so refresh it immediately.
      if (detail === 1 && !this.fullDetail.has(site)) {
        this.fullDetail.add(site);
        detailChanged = true;
      } else if (detail < 1 && this.fullDetail.delete(site)) detailChanged = true;
      // Near keeps the low end of the dissolve and far keeps the high
      // end, even when it is the only mesh. Flipping ends mid-arrival
      // would replace every visible pixel at the detail boundary.
      if (detail > 0) this.draw(site, false, fade * detail, clock);
      if (detail < 1) {
        const far = fade * (1 - detail);
        // Zero means hidden in the shader, so encode full coverage as +1.
        this.draw(site, true, far === 1 ? 1 : far - 1, clock);
      }
    }
    let redraw = false;
    this.raysChanged = false;
    for (const batch of this.batches.values()) {
      const { mesh, props, moving, fade, moss, count, dirty, fadeDirty } = batch;
      props.length = count;
      const moved = dirty || count !== mesh.count;
      if (!moving && moved && (count || mesh.count)) {
        this.changedCasters(batch);
        redraw = true;
        if (!mesh.name.endsWith('Far')) this.raysChanged = true;
      }
      mesh.count = count;
      mesh.visible = count > 0;
      if (!mesh.visible) continue;
      if (fadeDirty) uploadPrefix(fade, count * 4);
      if (!moved) continue;
      if (moss && !moving && dirty) uploadPrefix(moss, count * moss.stride);
      mesh.boundingSphere = null;
      uploadPrefix(mesh.instanceMatrix, count * 16);
    }
    this.pendingShadows ||= redraw;
    if (this.raysChanged || detailChanged || draw !== this.shadowRange) this.shadowTime = -Infinity;
    this.shadowRange = draw;
    return redraw;
  }

  /** Batch changes at the distant fade boundary during flight. Never defer
   * nearby casters, range changes or jumps, and flush even if we stop. */
  refreshShadows(eye: THREE.Vector3, clock: number) {
    if (!this.pendingShadows) return false;
    const elapsed = clock - this.shadowTime;
    if (elapsed >= 0 && elapsed < 0.2 && this.shadowEye.distanceToSquared(eye) < 24 ** 2) return false;
    this.pendingShadows = false;
    this.shadowBounds.copy(this.pendingBounds);
    this.pendingBounds.makeEmpty();
    this.shadowEye.copy(eye);
    this.shadowTime = clock;
    return true;
  }
}
