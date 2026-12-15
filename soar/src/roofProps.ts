/** Instanced city props. Only rotating dishes, hinged lids and collected
 * cores use the moving shadow atlas. The cargo stays in the cached sun maps. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { SOLDIER_LAYER } from './actorShadows';
import { charcoalMaterial, ROOFTOP_PAINT } from './charcoal';
import { bindDissolve } from './dissolve';
import type { Gunners } from './npcs';
import { capacity, type PropKind } from './outpost';
import { bindOutpostFinish } from './outpostFinish';
import { OUTPOST_MODELS, outpostMesh } from './outpostMesh';
import { LOOT_TIME, Rooftops, type Prop, type Roof } from './rooftops';
import { uploadPrefix } from './uploads';

export const ROOF_REACH = 1250;
interface Batch {
  mesh: THREE.InstancedMesh;
  fade: THREE.InstancedBufferAttribute;
  moving: boolean;
  props: Prop[];
  count: number;
  dirty: boolean;
  fadeDirty: boolean;
}

const STATIC = ['base', 'chest'] as const;
const MOVING = ['dish', 'lid', 'core'] as const;
type Model = PropKind | typeof MOVING[number];

// A batch can span the whole city while a shadow tile covers just one roof.
// Test the instances before submitting the batch to each camera.
function cullProps(mesh: THREE.InstancedMesh) {
  const matrix = new THREE.Matrix4(), sphere = new THREE.Sphere();
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  mesh.intersectsFrustum = frustum => {
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld);
      if (frustum.intersectsSphere(sphere)) return true;
    }
    return false;
  };
}

export class RoofProps {
  readonly group = new THREE.Group();
  readonly sites: Rooftops;
  nearby = false;
  private readonly batches = new Map<string, Batch>();
  private readonly matrix = new THREE.Matrix4();
  private readonly pivot = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();

  static async load(npcs: Gunners, url: string) {
    const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);
    return new RoofProps(npcs, scene);
  }

  constructor(npcs: Gunners, models: THREE.Object3D) {
    this.group.name = 'Rooftop stations';
    this.sites = new Rooftops(npcs);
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
      const paint = charcoalMaterial(new THREE.MeshLambertMaterial({
        color: ROOFTOP_PAINT, map, normalMap: far ? null : normalMap, vertexColors: geometry.hasAttribute('color'),
      }), 'prop');
      // Defines keep Three's shader cache separate for weathered panels,
      // imported paint and the untouched reward core.
      const defines = paint.defines ??= {};
      if (geometry.hasAttribute('edges')) defines.OUTPOST_EDGES = '';
      if (kind === 'core') defines.OUTPOST_CORE = '';
      if (kind === 'chest' || kind === 'lid') defines.OUTPOST_CASE = '';
      if (kind === 'base' || kind === 'dish') defines.OUTPOST_DISH = '';
      const charcoal = paint.onBeforeCompile;
      paint.onBeforeCompile = (shader, renderer) => {
        charcoal(shader, renderer);
        if (kind !== 'core') bindOutpostFinish(shader);
        bindDissolve(shader);
      };
      const copies = capacity(kind);
      const mesh = new THREE.InstancedMesh(geometry, paint, npcs.rooftops.size * copies);
      mesh.name = name;
      mesh.renderOrder = 1; // Write the charcoal stencil after opaque walls.
      mesh.receiveShadow = true;
      mesh.castShadow = !moving;
      if (moving) mesh.layers.enable(SOLDIER_LAYER);
      mesh.count = 0;
      mesh.visible = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      cullProps(mesh);
      const fade = new THREE.InstancedBufferAttribute(new Float32Array(mesh.instanceMatrix.count * 4), 4);
      mesh.geometry.setAttribute('fade', fade.setUsage(THREE.DynamicDrawUsage));
      this.batches.set(name, { mesh, fade, moving, props: [], count: 0, dirty: false, fadeDirty: false });
      this.group.add(mesh);
    };
    for (const far of [false, true]) {
      for (const kind of OUTPOST_MODELS) batch(kind, false, far, outpostMesh(kind, far));
      for (const kind of STATIC) batch(kind, false, far);
      for (const kind of MOVING) if (!far || kind !== 'core') batch(kind, true, far);
    }
  }

  private at({ foot, yaw, scale }: Prop) {
    return this.matrix.makeRotationY(yaw).scale(this.scale.setScalar(scale)).setPosition(...foot);
  }

  private put(site: Roof, prop: Prop, kind: Model, matrix: THREE.Matrix4, far: boolean, amount: number) {
    const batch = this.batches.get(kind + (far ? 'Far' : ''))!;
    const i = batch.count++;
    // Layout creates fresh prop objects if a crew changes floors.
    const replaced = batch.props[i] !== prop;
    if (replaced || batch.moving) {
      batch.props[i] = prop;
      batch.mesh.setMatrixAt(i, matrix);
      batch.dirty = true;
    }
    if (replaced || batch.fade.getX(i) !== Math.fround(amount)) {
      batch.fade.setXYZW(i, amount, ...site.crew[0].roofStart);
      batch.fadeDirty = true;
    }
  }

  private draw(site: Roof, far: boolean, fade: number, clock: number) {
    for (const p of site.props) {
      this.put(site, p, p.kind, this.at(p), far, fade);
      if (p.kind === 'base') {
        this.put(site, p, 'dish', this.at(p).multiply(this.pivot.makeRotationY(0.45 * clock + p.foot[0])), far, fade);
      } else if (p.kind === 'chest') {
        const t = site.opened === undefined ? 0 : clock - site.opened;
        const angle = -1.86 * THREE.MathUtils.smootherstep(t, 0, 0.5);
        this.put(site, p, 'lid', this.at(p).multiply(this.pivot.makeRotationX(angle).setPosition(0, 0.8, -0.57)), far, fade);
        if (!far && t > 0.2 && t < LOOT_TIME) {
          const rise = THREE.MathUtils.smoothstep(t, 0.2, LOOT_TIME);
          const s = Math.sin(Math.PI * (t - 0.2) / (LOOT_TIME - 0.2));
          const core = this.pivot.makeRotationY(t * 7).setPosition(0, 0.86 + rise * 1.65, 0);
          this.put(site, p, 'core', this.at(p).multiply(core).scale(this.scale.setScalar(s)), false, 1);
        }
      }
    }
  }

  /** Fades change coverage in the colour pass. Only changes to the set of
   * static instances or their transforms invalidate the cached sun maps. */
  update(eye: THREE.Vector3, reach: number, clock: number) {
    this.sites.update(eye.x, eye.y, eye.z, reach, clock);
    for (const batch of this.batches.values()) {
      batch.count = 0;
      batch.dirty = false;
      batch.fadeDirty = false;
    }
    this.nearby = false;
    for (const site of this.sites.active) {
      const d = site.distance;
      this.nearby ||= d < 360;
      // A late asset load or teleport also eases in. Give the whole station
      // the same pattern and opacity, including its moving parts.
      const arrival = THREE.MathUtils.smoothstep(clock - site.entered, 0, 0.6);
      const fade = Math.min(arrival, 1 - THREE.MathUtils.smoothstep(d, reach * 0.56, reach));
      const detail = 1 - THREE.MathUtils.smoothstep(d, 90, 140);
      // Near and far keep opposite ends of the same threshold range.
      // At full visibility they meet exactly, even on a moving dish.
      if (detail > 0) this.draw(site, false, fade * detail, clock);
      if (detail < 1) this.draw(site, true, detail > 0 ? fade * (1 - detail) - 1 : fade, clock);
    }
    let redraw = false;
    for (const { mesh, props, moving, fade, count, dirty, fadeDirty } of this.batches.values()) {
      props.length = count;
      const moved = dirty || count !== mesh.count;
      if (!moving && moved && (count || mesh.count)) redraw = true;
      mesh.count = count;
      mesh.visible = count > 0;
      if (!mesh.visible) continue;
      if (fadeDirty) uploadPrefix(fade, count * 4);
      if (!moved) continue;
      mesh.computeBoundingSphere();
      uploadPrefix(mesh.instanceMatrix, count * 16);
    }
    return redraw;
  }
}
