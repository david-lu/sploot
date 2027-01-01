/**
 * soar: the buildings. Where the world has a rock or its tower (a box, in world.ts), there's a building drawn
 * (public/city/buildings.glb, baked from a pack of them by scripts/bake-city.mjs), fitted to the box's footprint,
 * and where one building isn't as tall as the box, one stood on another to the top: each storey of the stack
 * picked afresh from the buildings nearest the box's shape and turned about, so no
 * tower is one building repeated. They're ruins, broken off unevenly at the top, so each sits on the one below
 * where that one's walls still stand most of the way round (its "seat"), not on the tips of what's left; the top
 * one's seat is the box's top.
 *
 * The thousand or so storeys share instanced meshes. Near buildings keep full detail, the middle meshes retain
 * about 60% of the triangles and far walls use baked façades by default, with a 20% mesh as fallback. A storey
 * goes from one to the next by how far off it is: over a band of distance about each boundary both are drawn, each
 * through the holes in the other, the better one's share growing as it nears. So detail fades in as she flies
 * toward it and never arrives all at once. Nothing past the draw distance is drawn at all.
 *
 * The buildings are also what she hits and stands on: `solids` hands each storey's walls (the near version's,
 * what she sees close to) to the physics (solid.ts), in place of the boxes.
 */
import { BakedFacades, bindFacadePaint } from './facades';
import { QUALITY_PRESETS, type Quality } from './quality';
import * as THREE from 'three';
import { distantGeometry, distantIndices } from './distantWalls';
import { CityOcclusion } from './cityOcclusion';
import { BAND, buildingLevels, detailShare, skylineDistance, type BuildingLevels } from './buildingLod';
import { maskBuildingLines } from './actorShadows';
import { roofContacts } from './mossProjection';
import { bindConcrete, bindPlaster, BuildingPaint, SATURATION } from './plaster';
import { GARDEN_FROM, GARDEN_REACH, RoofGarden, gardenMaterial } from './garden';
import { TUFT_REACH } from './mossTufts';
import { CLOUD_LAYERS_GLSL, SCENE_DEPTH_GLSL } from './cloudDepth';
import { CLEAR } from './looks';
import { bindShelter, buildingShelter, cachedShelters, restoreShelter, type Shelter } from './shelter';
import { canCacheShadows, shadowKey } from './shadowCache';
import { cityShadowUniforms, type CityShadowScene, type CityShadowBatch } from './cityShadow';
import { bindDissolve, dissolveRes } from './dissolve';
import { surfaceShadows } from './shadowColour';
import { optimized } from './optimizations';
import { uploadPrefix } from './uploads';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Model } from '../engine/instances';
import type { SolidPiece } from './solid';
import type { SkylineSource } from './skyline';
import { random, type Block, type World } from './world';
import { CityDetail, loadDetail, restoreMesh, roofSeat, usedKinds, type CityPack } from './cityPack';
import { buildRuinKit, indexedRuin, kindGeometry, loadKitTextures, WALL_TILE_METRES } from './ruinMeshes';
import type { RuinPlan, RuinSection } from './ruins';
import type { Plinth } from './roofConcrete';

// Hysteresis at the draw distance keeps storeys from flickering in and out.
const SLACK = 0.08;
const STOREY_INSET = 0.985;
// Limit the amount of vertex transformation and Rapier tree construction
// on a flight frame, even for the entire central ascent.
const WALL_INDICES = 6144 * 3;
const localIndices = Uint32Array.from({ length: WALL_INDICES }, (_, i) => i);
const PARTS = ['building', 'rebar'];
const WHITE = new THREE.Color(1, 1, 1), M = new THREE.Matrix4();

/** A building model as loaded: its number, size and bounds, its parts by version, and how far up it (0-1) its outer
 * walls still stand most of the way round (where the next can sit). */
interface Made { id: number; size: THREE.Vector3; box: THREE.Box3; seat: number; parts: Partial<Record<string, THREE.Mesh>> }

/** The generated ruins' concrete: the pack's middle shade, and a little paler and cooler on the later, sleeker towers. */
const RUIN_TINT = { brutalist: new THREE.Color(0.93, 0.93, 0.93), scifi: new THREE.Color(0.97, 0.99, 1.04) };

interface Batch {
  meshes: THREE.InstancedMesh[];
  lod: number;
  slots: Storey[];
  count: number;
  changed: boolean;
  /** Draw order of its nearest storey this frame. */
  first: number;
  fade: THREE.InstancedBufferAttribute;
  slabAbove: THREE.InstancedBufferAttribute;
  fading: boolean;
  /** The complete wall material that a skyline draw stands in for. */
  base?: THREE.Material | THREE.Material[];
}
/** Past here (m) Soar2's walls have finished their change to the skyline shader (skyline.ts). */
const SKYLINE_FROM = 466;
interface Kind { size: THREE.Vector3; shelter: Shelter; seat: number; lods: Batch[]; far?: Batch[]; edges?: ReturnType<City['makeEdges']> }
interface Storey {
  plinth?: Plinth;
  kind: number; matrix: THREE.Matrix4; centre: THREE.Vector3; reach: number; tint: THREE.Color; box: THREE.Box3;
  roof?: Block;
  /** Every block whose top is one of this section's floors (a broken top has one for each bay). */
  roofs?: Block[];
  /** The ruin it's part of, and whether it's in that tower's own column (not a bridge or a ring). */
  building?: number;
  column?: boolean;
  /** Bottom of the next section and half its footprint in shelter coordinates.
   * A zero width marks a lower tier without a single centred slab above it. */
  slabAbove?: THREE.Vector2;
  garden?: { matrix: THREE.Matrix4; bounds: THREE.Box3; moss: Shelter['garden'] };
  /** XZ fit reflections to the section. YW are the inverse span and height of the whole tower. */
  washScale: THREE.Vector4;
  /** The nearest version it's drawn as (-1: not at all, past the draw distance). */
  lod: number;
  casting: boolean;
  clipPlane?: number;
}

// Each sun sees the ordinary scene plus its own set of building instances.
// The two shadow draws can happen in one renderer frame, so they need separate
// matrix buffers. Both share the camera mesh's geometry and cutout material.
const SHADOW_LAYER = 11;
const WALL_LAYER = 13; // 11 and 12 belong to the two shadow cascades.
// On a low step the back of the riser meets the floor at zero depth.
// Any depth bias then opens a bright strip. Store the sun-facing tread
// in the close map instead. Keep cutouts and the distant map unchanged.
const NEAR_SOLID = new THREE.MeshBasicMaterial({ shadowSide: THREE.FrontSide });
export const NEAR_SHADOW_FILTER = { bias: -0.000006, normalBias: 0.065, radius: 1.1 };
function bounds(s: Storey) { return BALL.set(s.centre, s.reach * 1.1 + 20); }
// A tall storey's sphere can reach into the small shadow map even when
// every wall and piece of rebar misses it. Use the same box for all LODs.
function intersectsStorey(frustum: THREE.Frustum | THREE.FrustumArray, s: Storey) {
  return frustum.intersectsSphere(bounds(s)) && frustum.intersectsBox(s.box);
}

// placeRuins derives the sphere from the box, so the camera only needs
// the box test. Try the plane that clipped it last time first. Always
// test the current planes, even on a teleport or a change of lens.
function outside({ normal: n, constant }: THREE.Plane, { min, max }: THREE.Box3) {
  return n.x * (n.x > 0 ? max.x : min.x) + n.y * (n.y > 0 ? max.y : min.y)
       + n.z * (n.z > 0 ? max.z : min.z) + constant < 0;
}
/** A group that only takes part in a frame on demand. Its children never move. */
function resting(awake: () => boolean) {
  const group = new THREE.Group();
  Object.defineProperty(group, 'visible', { get: awake });
  group.updateMatrixWorld = () => {};
  return group;
}
// Batches draw the same vertices but need instance data of their own.
function sharedGeometry(from: THREE.BufferGeometry) {
  const geo = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(from.attributes)) {
    if (!(attribute instanceof THREE.InstancedBufferAttribute)) geo.setAttribute(name, attribute);
  }
  geo.setIndex(from.index);
  geo.boundingSphere = from.boundingSphere;
  geo.boundingBox = from.boundingBox;
  return geo;
}
function inView(s: Storey) {
  const planes = FRUSTUM.planes, first = s.clipPlane ?? -1;
  if (first >= 0 && outside(planes[first], s.box)) return false;
  for (let i = 0; i < 6; i++) {
    if (i !== first && outside(planes[i], s.box)) {
      s.clipPlane = i;
      return false;
    }
  }
  s.clipPlane = -1;
  return true;
}

export class City {
  readonly group = new THREE.Group();
  // Three visits every child of a visible group several times a frame, and
  // most models have nothing in view. Soar2 keeps those draws in here.
  private readonly idle = resting(() => false);
  private readonly casters = resting(() => !optimized('idleCity')
    || this.suns.some(({ shadow }) => shadow.autoUpdate || shadow.needsUpdate));
  private resting = false;
  readonly rayModels: Model[] = [];
  /** The opaque walls of the two near LODs, for a depth pass. */
  readonly nearWalls: THREE.InstancedMesh[] = [];
  readonly facades = new BakedFacades();
  readonly wind = new THREE.Uniform(0);
  private grass?: THREE.Material;
  private readonly gardens: RoofGarden[] = [];
  ready = false;
  private kinds: Kind[] = [];
  private readonly activeBatches: Batch[] = [];
  private readonly activeEdges: NonNullable<Kind['edges']>[] = [];
  private storeys: Storey[] = [];
  private readonly visible: Storey[] = [];
  readonly nearPlinths: Plinth[] = [];
  private readonly distances: number[] = [];
  private readonly order = new Float64Array(65536);
  private readonly occlusion = new CityOcclusion();
  /** Each building's walls for the physics: positions (as the file packs them) and triangles, and the matrix that unpacks them. */
  private walls: { at: () => THREE.BufferAttribute; count: number; index?: Uint32Array; unpack: THREE.Matrix4 }[] = [];
  private detail?: CityDetail;
  private clock = 1;
  /** The buildings' materials (their concrete's colour is the texture's, times a brightness and a tint: setTone). */
  private materials: THREE.MeshLambertMaterial[] = [];
  private quality: Quality = QUALITY_PRESETS.High;
  private readonly gardenReach = new THREE.Uniform(GARDEN_REACH);
  private tone = new THREE.Color(LIFT, LIFT, LIFT);
  /**
   * A stand-in for bevelled edges, the low-poly buildings' hard corners picked out (see `creases`): for now just a
   * line along each, on the storeys near the camera, fading out before `reach` (m). Off, none are drawn.
   */
  private edges = { on: true, reach: 300, materials: [] as THREE.MeshLambertMaterial[], layer: -1 };
  get hasEdges() { return this.edges.on && this.activeEdges.length > 0; }

  constructor(
    private readonly suns: THREE.DirectionalLight[] = [],
    private readonly cityShadow?: CityShadowScene,
    private readonly concreteFinish?: (shader: THREE.WebGLProgramParametersWithUniforms) => void,
  ) {
    suns.forEach((sun, i) => sun.shadow.camera.layers.enable(SHADOW_LAYER + i));
    if (concreteFinish) this.group.add(this.idle, this.casters);
  }

  private add(mesh: THREE.Mesh) { (this.resting ? this.idle : this.group).add(mesh); }

  /** Apply the switch to the draws with nothing in view. */
  private rest() {
    const on = !!this.concreteFinish && optimized('idleCity');
    if (on === this.resting) return;
    this.resting = on;
    for (const { lods, far, edges } of this.kinds) {
      for (const batch of [...lods, ...far ?? []]) for (const mesh of batch.meshes) if (!batch.count) this.add(mesh);
      if (edges && !edges.count) this.add(edges.lines);
    }
  }

  private wideLod = 0;
  private shadowMesh(source: THREE.InstancedMesh, casters: Storey[], cascade: number, lod: number, lods: Batch[]) {
    if (cascade === 1 && lod !== 0 && !(this.detail && lod === 2)) return;
    const paint = source.material;
    const solid = cascade === 1 && !Array.isArray(paint) && paint.side === THREE.FrontSide && !paint.alphaTest;
    const mesh = new THREE.InstancedMesh(source.geometry, solid ? NEAR_SOLID : paint, source.instanceMatrix.count);
    mesh.layers.set(SHADOW_LAYER + cascade);
    mesh.castShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Storey transforms are immutable. A light can move without changing
    // which storeys occupy the slots of its shadow draw.
    const slots: Storey[] = [];
    // Three tests the light's frustum just before uploading the instances,
    // and only when this particular shadow map needs a refresh.
    mesh.intersectsFrustum = frustum => {
      // Both shadow maps can use the far wall until the other meshes arrive.
      const target = cascade === 0 ? this.wideLod : 0;
      if (lod !== (lods[0] === lods[2] ? 2 : target)) return false;
      let n = 0, changed = false;
      for (const s of casters) {
        if (!s.casting || !intersectsStorey(frustum, s)) continue;
        if (slots[n] !== s) {
          slots[n] = s;
          mesh.setMatrixAt(n, M.multiplyMatrices(s.matrix, source.userData.unpack));
          changed = true;
        }
        n++;
      }
      if (changed) uploadPrefix(mesh.instanceMatrix, n * 16);
      mesh.count = n;
      return n > 0;
    };
    (this.concreteFinish ? this.casters : this.group).add(mesh);
  }

  /** The colour maps that have a painted version: each as the file has it (a photograph) and repainted. */
  private readonly paints: { map: THREE.Texture; photo: unknown; paint: HTMLImageElement; kitWall: boolean }[] = [];
  readonly paint = new BuildingPaint();
  readonly roofProjections = new Map<Block | number, { toUV: THREE.Matrix4; layer: number }>();
  /** Switch the colour and relief together when restoring the pack’s photographs. */
  setPainted(on: boolean) {
    const changed = this.paint.paintConcrete.value !== on;
    this.paint.paintConcrete.value = on;
    for (const p of this.paints) {
      const want = on ? p.paint : p.photo;
      if (p.map.image === want) continue;
      p.map.image = want;
      // One Cozy Concrete tile spans two metres. The GLB has its own baked repeat.
      if (p.kitWall) p.map.repeat.setScalar(on ? WALL_TILE_METRES / 2 : 1);
      p.map.needsUpdate = true;
    }
    if (changed) for (const material of this.materials) this.surfaceDetail(material);
  }

  setQuality(q: Quality) {
    const previous = this.quality;
    this.quality = q;
    this.gardenReach.value = q.longPlants;
    if (previous.wallFiltering === q.wallFiltering && previous.wallRelief === q.wallRelief) return;
    for (const material of this.materials) this.surfaceDetail(material);
  }

  // Keep the painted colour and its lighting. Skip the extra normal texture
  // and use fewer samples along walls seen at a grazing angle.
  private surfaceDetail(material: THREE.MeshLambertMaterial) {
    const map = material.map;
    if (!map) return;
    const samples = this.quality.wallFiltering;
    if (map.anisotropy !== samples) {
      map.anisotropy = samples;
      map.needsUpdate = true;
    }
    // A renderer supplying its own concrete normals only needs the colour map.
    const bumps = this.quality.wallRelief && !(this.concreteFinish && wallSurfaces.has(material)) ? relief(map) : null;
    if (bumps && bumps.anisotropy !== samples) {
      bumps.anisotropy = samples;
      bumps.needsUpdate = true;
    }
    if (bumps !== material.normalMap) {
      material.normalMap = bumps;
      material.normalScale.set(RELIEF, RELIEF);
      material.needsUpdate = true;
    }
  }

  /** Diagnostic views need every term of the complete material. */
  inspecting = false;

  /** The generated ruins, when the world has them (see ruins.ts), in place of the pack fitted to its boxes. */
  private ruins?: RuinPlan;
  private horizon?: SkylineSource['towers'];

  /** Fit the building models to the world footprints. The same geometry supplies the collision meshes. With
   * generated ruins, their kit is modelled here (ruinMeshes.ts) in place of the pack at `url`, and placed as planned. */
  async load(url: string, world: World, baked?: Promise<CityPack>, start = world.spawn.pos) {
    this.ruins = world.ruins;
    const [pack, textures] = await Promise.all([baked, world.ruins
      ? loadKitTextures(url.replace(/[^/]+$/, '') + 'kit/') : undefined]);
    let scene: THREE.Group;
    if (pack && textures) {
      this.detail = new CityDetail();
      scene = new THREE.Group();
      const wall = new THREE.MeshStandardMaterial({ map: textures.walls });
      const tinted = wall.clone();
      tinted.vertexColors = true;
      for (const m of pack.models) {
        const geometry = restoreMesh(m.far);
        const mesh = new THREE.Mesh(geometry, geometry.hasAttribute('color') ? tinted : wall);
        mesh.name = `b${m.id}_building_lod2`;
        scene.add(mesh);
      }
    } else if (world.ruins && textures) scene = buildRuinKit(usedKinds(world.ruins), textures);
    else scene = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url)).scene;

    // Collect only the parts we draw, so older bakes with window panes also leave the openings clear.
    const found = new Map<number, Partial<Record<string, THREE.Mesh>>>();
    const maps = new Set<THREE.Texture>();
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh, m = /^b(\d+)_([a-z]+)_lod([012])/.exec(o.name);
      if (!mesh.isMesh || !m || !PARTS.includes(m[2])) return;
      if (!found.has(+m[1])) found.set(+m[1], {});
      found.get(+m[1])![`${m[2]}${m[3]}`] = mesh;
      const map = (mesh.material as THREE.MeshStandardMaterial).map;
      if (map) maps.add(map);
    });

    // Keep the kit UVs and its photographic option. The colour map is sRGB,
    // the normal map is linear. The kit's V axis runs down the image.
    const paintDir = url.replace(/[^/]+$/, '') + 'paint/';
    await Promise.all([...maps].map(async map => {
      const wall = map.name === 'TileFBX_BWalls_BaseColor.png';
      const file = wall ? 'cozy-concrete_1k_basecolor.png' : map.name.replace(/[^A-Za-z0-9]+/g, '_') + '.webp';
      const [paint, normal] = await Promise.all([
        new THREE.ImageLoader().loadAsync(paintDir + file).catch(() => null),
        wall && !this.concreteFinish ? new THREE.TextureLoader().loadAsync(paintDir + 'cozy-concrete_1k_normal_dx.png').catch(() => null) : null,
      ]);
      if (!paint) return;
      const kitWall = wall && !!world.ruins;
      this.paints.push({ map, photo: map.image, paint, kitWall });
      if (normal) {
        normal.flipY = map.flipY;
        normal.wrapS = map.wrapS; normal.wrapT = map.wrapT;
        if (kitWall) normal.repeat.setScalar(WALL_TILE_METRES / 2);
        else normal.repeat.copy(map.repeat);
        normal.offset.copy(map.offset); normal.center.copy(map.center); normal.rotation = map.rotation;
        normal.channel = map.channel;
        reliefs.set(paint, normal);
      }
    }));
    this.setPainted(this.paint.paintConcrete.value);

    // Each building's meshes by its number and version; its materials lit as plainly as the rest of the world,
    // and able to dissolve (see `dissolving`).
    const lit = new Map<THREE.Mesh, THREE.Material>();
    const skylines = new Map<THREE.Material, THREE.MeshLambertMaterial>();
    const plain = (m: THREE.Mesh, concrete: boolean, shelter: Shelter, far = false): THREE.Material => {
      if (far) {
        const base = plain(m, concrete, shelter) as THREE.MeshLambertMaterial;
        if (!concrete || base.alphaMap || base.alphaTest || base.side !== THREE.FrontSide) return base;
        const known = skylines.get(base);
        if (known) return known;
        const made = dissolving(new THREE.MeshLambertMaterial({
          map: base.map, color: base.color, vertexColors: base.vertexColors,
          alphaToCoverage: true,
        }), shelter, m.matrixWorld, this.paint, concrete, this.concreteFinish);
        made.defines = { WALL_FAR: '' };
        wallSurfaces.set(made, wallSurfaces.get(base)!);
        this.surfaceDetail(made);
        this.materials.push(made);
        skylines.set(base, made);
        return made;
      }
      if (!lit.has(m)) {
        const s = m.material as THREE.MeshStandardMaterial, cut = s.alphaTest > 0 || s.transparent;
        // (Lifted a little: the pack's concrete is dark, made for a lit scene with a bright sky in it.)
        // (UNTILE, laying a map on without its repeat showing, is off: with it the walls came out lighter and flatter,
        // their darks gone, for a reason not yet found. Pass true here to try it.)
        const made = dissolving(new THREE.MeshLambertMaterial({
          map: s.map, alphaMap: s.alphaMap, color: this.tone.clone(), vertexColors: s.vertexColors,
          alphaToCoverage: concrete,
          alphaTest: s.alphaMap ? s.alphaTest : cut ? 0.5 : 0, side: cut ? THREE.DoubleSide : THREE.FrontSide,
        }), shelter, m.matrixWorld, this.paint, concrete, this.concreteFinish);
        if (concrete) wallSurfaces.set(made, { shelter, uv: shelter.toUV.clone().multiply(m.matrixWorld) });
        else rebarSurfaces.add(made);
        this.surfaceDetail(made);
        this.materials.push(made);
        lit.set(m, made);
      }
      return lit.get(m)!;
    };
    // (The file's positions are packed small, each mesh unpacked by its node's own matrix: kept, and put on every
    // instance of it.)
    scene.updateMatrixWorld(true);
    const made: Made[] = [];
    const bakedShelters: Shelter[] = [];
    const contactPositions: (THREE.BufferAttribute | undefined)[] = [];
    for (const [id, parts] of found) {
      if (pack) {
        const i = made.length, model = pack.models[i], spec = pack.specs[i];
        const box = (a: number[]) => new THREE.Box3(new THREE.Vector3().fromArray(a), new THREE.Vector3().fromArray(a, 3));
        const full = box(model.fullBounds);
        made.push({ id, size: full.getSize(new THREE.Vector3()), box: box(model.bounds), seat: model.seat, parts });
        bakedShelters.push(restoreShelter(full, this.cityShadow?.uniforms ?? cityShadowUniforms(), i, model.top, model.volume, model.depths));
        // Physics can't wait for a network request on a teleport. The
        // original triangles have sequential indices up to solidCount.
        this.walls.push({
          at: () => contactPositions[i] ??= kindGeometry(spec, 0).building.attributes.position as THREE.BufferAttribute,
          count: model.solidCount, unpack: new THREE.Matrix4(),
        });
        continue;
      }
      // (What she can hit and stand on is the near version's walls: what she sees when she's close enough to touch.)
      const body = parts.building0, walls = parts.building0;
      if (!body || !walls || !body.geometry.getAttribute('position').count) continue;
      body.geometry.computeBoundingBox();
      const box = body.geometry.boundingBox!.clone().applyMatrix4(body.matrixWorld), size = box.getSize(new THREE.Vector3());
      const seat = roofSeat(body, box, size);
      // Include protruding rebar and every level of detail. Tall storeys
      // have a sphere in view even when the whole wall is out.
      for (const part of Object.values(parts)) {
        if (!part) continue;
        if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
        box.union(part.geometry.boundingBox!.clone().applyMatrix4(part.matrixWorld));
      }
      made.push({ id, size, box, seat, parts });
      // Only walls and heavy rubble need contacts. The procedural mesh
      // has one vertex per index, with chips and rebar after the solids.
      const positions = walls.geometry.getAttribute('position') as THREE.BufferAttribute;
      const indices = walls.geometry.getIndex()!.array;
      const count = walls.geometry.userData.solidVertices;
      const contacts = count === undefined ? positions : new THREE.BufferAttribute(positions.array.subarray(0, count * 3), 3);
      this.walls.push({ at: () => contacts, count: contacts.count, index: Uint32Array.from(count === undefined ? indices : indices.subarray(0, count)), unpack: walls.matrixWorld.clone() });
    }
    if (!made.length) throw new Error('No building meshes in ' + url);
    // Only the painted procedural city needs a fourth camera mesh. Pack
    // the far walls once and overlap the worker with the shelter bake.
    const farWalls = pack ? made.map(k => k.parts.building2!.geometry) : world.ruins && this.concreteFinish
      ? made.map(k => indexedRuin(k.parts.building2!.geometry)) : [];
    const simplifying = pack ? pack.models.map(m => m.skyline) : distantIndices(farWalls);
    const bodies = made.map(k => k.parts.building0!);
    // Only the generated kit has opaque, sequential triangles in local
    // coordinates. Imported models can also depend on external alpha maps.
    const keys = !pack && world.ruins && this.cityShadow && canCacheShadows()
      ? bodies.map(mesh => shadowKey(mesh.geometry.getAttribute('position').array as Float32Array)) : undefined;
    const shelters = pack ? bakedShelters : keys ? await cachedShelters(bodies, keys, this.cityShadow!.uniforms)
      : bodies.map((mesh, i) => buildingShelter(mesh, this.cityShadow?.uniforms, i));
    this.paint.gardenMap.value = roofContacts(shelters.map(s => s.garden.atlas));

    if (world.ruins) this.placeRuins(world.ruins, made, shelters);
    // The storeys: for each box, buildings one on another from the cloud up to its top.
    const rnd = random(11), cloud = world.bottom === undefined ? 0 : world.bottom - 60;
    const counts = made.map(() => 0);
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    if (!world.ruins) for (const b of world.blocks) {
      if (b.kind === 'platform') continue;
      const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], y0 = Math.max(b.min[1], cloud), tall = b.max[1] - y0;
      if (tall <= 0) continue;
      const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
      // (The buildings whose foot is nearest the box's shape, one way round or the other: any of the best three.)
      const fits = made.map((k, i) => {
        const straight = Math.abs(Math.log((w / d) / (k.size.x / k.size.z))), turned = Math.abs(Math.log((w / d) / (k.size.z / k.size.x)));
        return { i, turned: turned < straight, off: Math.min(straight, turned) };
      }).sort((a, c) => a.off - c.off).slice(0, 3);
      const scaleOf = (fit: (typeof fits)[number]) => {
        const k = made[fit.i], sx = (fit.turned ? d : w) / k.size.x, sz = (fit.turned ? w : d) / k.size.z, sy = Math.sqrt(sx * sz);
        return { fit, sx, sz, sy, rise: k.size.y * sy * k.seat };
      };
      // (A box much lower than any building that fits its foot, such as a step on a roof or the tower's ledge, has
      // nothing: a building squashed flat into it would be a smear.)
      if (tall < Math.min(...fits.map((f) => scaleOf(f).rise)) * 0.4) continue;
      // One on another until they reach the top, then all stretched or squeezed a little to end exactly there. Each
      // sits on the one below at its seat, where that one's walls still stand most of the way round, not on the
      // tips of what's left above (it would hang in the air): the broken top of the lower is inside the upper. The
      // top one's seat is the box's top, its broken walls standing up past it; and it's the most whole of the
      // three, so they don't stand far.
      const top = scaleOf(fits.reduce((a, c) => (made[c.i].seat > made[a.i].seat ? c : a)));
      const stack: ReturnType<typeof scaleOf>[] = [];
      let sum = top.rise;
      while (sum < tall * 0.999) {
        const s = scaleOf(fits[Math.floor(rnd() * fits.length)]);
        // (The last isn't begun for a sliver: the rest take it up between them.)
        if (tall - sum < s.rise * 0.45) break;
        stack.push(s);
        sum += s.rise;
      }
      stack.push(top);
      const stretch = tall / sum;
      // All the storeys share a single continuous wash, including the turned and inset ones.
      const washScale = new THREE.Vector4(1 / w, 1 / Math.sqrt(w * d), 1 / d, 1 / tall);
      // (Every building and every storey the one shade of concrete: the same material everywhere, so a slab in the
      // sun and one in the shade differ by the light alone. They had each their own, pale to dark, warmer or cooler;
      // this is the middle of that. The chances are still drawn, so the city's laid out as it was.)
      const SHADE = 0.93;
      rnd();
      let y = y0;
      stack.forEach((s, level) => {
        const k = made[s.fit.i], sy = s.sy * stretch;
        // Turn to fit and sometimes turn half a turn more. Inset alternate
        // storeys a little so overlapping walls don't flicker.
        q.setFromAxisAngle(up, (s.fit.turned ? Math.PI / 2 : 0) + (rnd() < 0.5 ? Math.PI : 0));
        const inset = level % 2 ? STOREY_INSET : 1;
        const matrix = new THREE.Matrix4().compose(new THREE.Vector3(cx, y, cz), q, new THREE.Vector3(s.sx * inset, sy, s.sz * inset));
        const h = k.size.y * sy, light = SHADE + 0 * rnd();
        const box = k.box.clone().applyMatrix4(matrix).expandByScalar(0.1);
        const storey: Storey = { kind: s.fit.i, matrix, box, washScale, centre: new THREE.Vector3(cx, y + h / 2, cz), reach: Math.hypot(w, h, d) / 2, tint: new THREE.Color(light + 0 * rnd(), light, light + 0 * rnd()), lod: -1, casting: false };
        this.storeys.push(storey);
        if (level === stack.length - 1) {
          storey.roof = b;
          const shelter = shelters[s.fit.i];
          // Cull just the crown. The rest of the tower can be kilometres tall.
          const roof = matrix.clone().multiply(shelter.toUV.clone().invert());
          const bounds = new THREE.Box3(new THREE.Vector3(0, GARDEN_FROM, 0), new THREE.Vector3(1, 1, 1))
            .applyMatrix4(roof).expandByScalar(3);
          storey.garden = { matrix: roof, bounds, moss: shelter.garden };
          this.roofProjections.set(b, { toUV: roof.clone().invert(), layer: shelter.garden.layer });
        } else {
          // Adjacent sections share the same centre and alternate inset.
          // The upper one's base slab is outside this model's shelter volume.
          const nextInset = level % 2 ? 1 : STOREY_INSET;
          storey.slabAbove = new THREE.Vector2(k.seat, 0.5 * nextInset / inset);
        }
        counts[s.fit.i]++;
        y += h * k.seat;
      });
    }

    if (world.ruins) this.storeys.forEach(st => counts[st.kind]++);
    if (!this.storeys.length) throw new Error('No buildings fit the world');
    const reduced = await simplifying;
    const staticBatches: CityShadowBatch[] = [];
    const simpleShadows = farWalls.length > 0;
    made.forEach((k, i) => {
      const shelter = shelters[i];
      // A tower far up the sun ray can shade a nearby bank even behind
      // the eye. Let each light cull the full set when it redraws its map.
      const casters = this.storeys.filter(s => s.kind === i);
      const lods: Batch[] = [];
      const set = (lod: number, skyline?: THREE.BufferGeometry, from?: Batch): Batch => {
        const meshes: THREE.InstancedMesh[] = [];
        // The walls and rebar have different unpack matrices, but the
        // storey order, tint and dissolve are identical for both draws.
        const room = counts[i];
        const fade = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage);
        const colour = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3).setUsage(THREE.DynamicDrawUsage);
        const slabAbove = new THREE.InstancedBufferAttribute(new Float32Array(room * 2), 2).setUsage(THREE.DynamicDrawUsage);
        for (const [part, p] of PARTS.entries()) {
          if (skyline && p !== 'building') continue;
          const mesh = k.parts[`${p}${lod}`] ?? k.parts[`${p}${lod - 1}`];
          if (!mesh || !counts[i]) continue;
          // The middle LOD preserves open floors without retracing the
          // decorative rebar or changing geometry during screen-space fades.
          if (!from && !pack && lod === 1 && p === 'building' && !this.concreteFinish) this.rayModels.push({
            mesh, transforms: casters.map(s => new THREE.Matrix4().multiplyMatrices(s.matrix, mesh.matrixWorld)),
          });
          if (!from && !simpleShadows && lod === 0 && this.cityShadow) {
            const key = keys && (p === 'building' ? keys[i] : shadowKey(mesh.geometry.getAttribute('position').array as Float32Array));
            staticBatches.push({ mesh, storeys: casters, key });
          }
          // A dissolving storey appears once in each of two different batches.
          const packed = lod === 2 && p === 'building' ? farWalls[i] : undefined;
          const exteriorOnly = !!this.concreteFinish && p === 'building' && lod < 2;
          const geometry = from ? sharedGeometry(from.meshes[part].geometry) : skyline ?? packed ?? (pack ? mesh.geometry : world.ruins ? indexedRuin(mesh.geometry, exteriorOnly) : mesh.geometry.clone());
          const inst = new THREE.InstancedMesh(geometry, plain(mesh, p === 'building', shelter, !!from), room);
          if (p === 'building') inst.layers.enable(WALL_LAYER);
          else maskBuildingLines(inst); // Exposed rebar can cross the edge of a slab.
          if (!from && p === 'building' && lod < 2 && !(inst.material as THREE.Material).alphaTest) this.nearWalls.push(inst);
          inst.userData.unpack = mesh.matrixWorld.clone();
          inst.instanceColor = colour;
          inst.geometry.setAttribute('fade', fade);
          inst.geometry.setAttribute('slabAbove', slabAbove);
          if (p === 'building') inst.geometry.setAttribute('washScale', new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage));
          inst.count = 0;
          inst.visible = false;
          inst.frustumCulled = false;
          // (Where the sun's shadows are on, the buildings cast them and take them.)
          inst.receiveShadow = true;
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          this.add(inst);
          meshes.push(inst);
          if (skyline || from) continue; // No changes to shadow casters or baked facades.
          this.suns.forEach((_, j) => this.shadowMesh(inst, casters, j, lod, lods));
          if (p === 'building' && lod === 2) {
            this.facades.register(k.id, inst, facade => {
              facade.material.map = (mesh.material as THREE.MeshStandardMaterial).map;
              return plain(facade, true, shelter);
            });
          }
        }
        return { meshes, lod, slots: [], count: 0, changed: false, first: 0, fade, slabAbove, fading: false, base: from?.meshes[0]?.material };
      };
      // Soar2 never draws the original renderer's pencil ribbons.
      const edges = !this.concreteFinish && counts[i] ? this.makeEdges(k.parts.building0!, counts[i], shelter) : undefined;
      if (pack) {
        const distant = set(2);
        lods.push(distant, distant, distant);
        this.detail!.add(i, async () => {
          const data = await loadDetail(pack.base, pack.specs[i]);
          const material = k.parts.building2!.material;
          k.parts.building0 = new THREE.Mesh(restoreMesh(data.near), material);
          k.parts.building1 = new THREE.Mesh(restoreMesh(data.middle), material);
          contactPositions[i] = new THREE.BufferAttribute(data.contacts, 3);
          lods[0] = set(0);
          lods[1] = set(1);
          if (far) for (const j of [0, 1]) far[j] = set(j, undefined, lods[j]);
          for (const { shadow } of this.suns) {
            if (casters.some(s => s.casting && (!shadow.map || intersectsStorey(shadow.getFrustum(), s)))) {
              shadow.needsUpdate = true;
            }
          }
        });
      } else lods.push(set(0), set(1), set(2));
      const indices = reduced[i];
      const skyline = indices && distantGeometry(farWalls[i], indices);
      if (skyline) lods.push(set(2, skyline));
      // The same storeys again with the skyline's code alone. Those still
      // crossing to it or dissolving stay with the complete material.
      let far: Batch[] | undefined;
      if (this.concreteFinish && world.ruins && counts[i]) {
        // Until the detail arrives one batch stands in for all three.
        const copies = new Map<Batch, Batch>();
        far = lods.map((batch, j) => {
          if (!copies.has(batch)) copies.set(batch, set(batch.lod, j === 3 ? skyline : undefined, batch));
          return copies.get(batch)!;
        });
      }
      // Share the distant wall buffers across the whole sun view. Never
      // bake camera-dependent LODs, dissolves or subpixel rebar into it.
      if (simpleShadows && casters.length) {
        staticBatches.push({ mesh: k.parts.building2!, geometry: skyline ?? farWalls[i], storeys: casters });
      }
      this.kinds.push({ size: k.size, shelter, seat: k.seat, lods, far, edges });
    });
    this.cityShadow?.setCasters(staticBatches, simpleShadows ? 'single' : 'tiled');
    // Every draw and the distant shadow now have packed copies. The kit's
    // own triangles are several times larger, and closures such as the
    // facades' would keep them for good.
    if (simpleShadows && !pack) for (const k of made) for (const mesh of Object.values(k.parts)) mesh!.geometry = NO_GEOMETRY;
    // Always have detailed collision and camera meshes on the opening
    // roof, including a shared link to a distant part of the city.
    if (this.detail) await this.detail.request(this.storeys, new THREE.Vector3(...start), 600);
    this.ready = true;
  }

  /** The generated ruins' sections, each a storey of its kind placed as the plan has it. */
  private placeRuins(plan: RuinPlan, made: Made[], shelters: Shelter[]) {
    const byId = new Map(made.map((k, i) => [k.id, i]));
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), size = new THREE.Vector3();
    const placement = (sec: RuinSection) => {
      q.setFromAxisAngle(up, (sec.turn * Math.PI) / 2);
      return new THREE.Matrix4().compose(new THREE.Vector3(...sec.pos), q, new THREE.Vector3(...sec.scale));
    };
    this.horizon = plan.horizon?.map(stack => stack.map(s => ({
      kind: byId.get(plan.kinds[s.kind].id)!, matrix: placement(s),
    })));
    // Keep the same brush size up the whole tower, even where the
    // shaft narrows or a rooftop fitting has a much smaller footprint.
    const spans = plan.buildings.map(() => 0);
    for (const sec of plan.sections) {
      if (!sec.column) continue;
      const [w, , d] = plan.kinds[sec.kind].size;
      const span = Math.sqrt(w * sec.scale[0] * d * sec.scale[2]);
      spans[sec.building] = Math.max(spans[sec.building], span);
    }
    // Some cut roofs still carry equipment even if the remaining deck
    // has no landing rectangle large enough for a crew.
    const equipped = new Set(plan.roofSites?.map(site => site.section));
    plan.sections.forEach((sec, section) => {
      const spec = plan.kinds[sec.kind], kind = byId.get(spec.id);
      if (kind === undefined) return;
      const k = made[kind];
      const matrix = placement(sec);
      const box = k.box.clone().applyMatrix4(matrix).expandByScalar(0.1);
      const fw = spec.size[0] * sec.scale[0], fd = spec.size[2] * sec.scale[2];
      const building = plan.buildings[sec.building];
      const height = building ? building.top - building.base : spec.size[1] * sec.scale[1];
      const storey: Storey = {
        kind, matrix, box, centre: box.getCenter(new THREE.Vector3()), reach: box.getSize(size).length() / 2,
        washScale: new THREE.Vector4(1 / fw, 1 / (spans[sec.building] || Math.sqrt(fw * fd)), 1 / fd, 1 / Math.max(height, 1)),
        tint: RUIN_TINT[spec.role === 'ring' ? 'scifi' : spec.style].clone(), lod: -1, casting: false, clipPlane: -1,
        // The launch complex should be visible only at the centre of the map.
        building: sec.building, column: sec.column && !!building && spec.role !== 'launch',
      };
      if (this.concreteFinish && spec.plinthCorner !== undefined) {
        storey.plinth = { foot: sec.pos, yaw: sec.turn * Math.PI / 2, width: fw, depth: fd,
          corner: spec.plinthCorner * Math.min(sec.scale[0], sec.scale[2]) };
      }
      const shelter = shelters[kind];
      if (sec.roofs?.length || equipped.has(section)) {
        const toUV = shelter.toUV.clone().multiply(matrix.clone().invert());
        const projection = { toUV, layer: shelter.garden.layer };
        if (equipped.has(section)) this.roofProjections.set(section, projection);
        for (const b of sec.roofs ?? []) this.roofProjections.set(b, projection);
      }
      if (sec.roofs?.length) {
        storey.roof = sec.roofs[0];
        storey.roofs = sec.roofs;
        const roof = matrix.clone().multiply(shelter.toUV.clone().invert());
        const bounds = new THREE.Box3(new THREE.Vector3(0, GARDEN_FROM, 0), new THREE.Vector3(1, 1, 1)).applyMatrix4(roof).expandByScalar(3);
        storey.garden = { matrix: roof, bounds, moss: shelter.garden };
      }
      const next = sec.above !== undefined ? plan.sections[sec.above] : undefined;
      if (next) {
        // The next section's foot in this one's shelter (its own top), and half its footprint as a share of this one's.
        const nextSpec = plan.kinds[next.kind];
        const share = Math.min(nextSpec.size[0] * next.scale[0] / fw, nextSpec.size[2] * next.scale[2] / fd, 1);
        storey.slabAbove = new THREE.Vector2((spec.size[1] - k.box.min.y) / k.size.y, 0.5 * share);
      } else if (sec.column && building && sec.pos[1] + spec.size[1] * sec.scale[1] < building.top - 0.1) {
        // A podium can carry several offset towers. Keep their joins closed
        // without casting a fictitious centred shadow across the podium.
        storey.slabAbove = new THREE.Vector2(1, 0);
      }
      this.storeys.push(storey);
    });
  }

  /** Inspect only window reveals, walls and slabs. Skip the post chain
   * and all direct lighting so the wash reads against flat white. */
  drawWallAO(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const mask = camera.layers.mask, background = scene.background, target = renderer.getRenderTarget();
    const { autoClear, shadowMap } = renderer;
    const { autoUpdate, needsUpdate } = shadowMap;
    try {
      camera.layers.set(WALL_LAYER);
      scene.background = WHITE;
      shadowMap.autoUpdate = shadowMap.needsUpdate = false;
      renderer.autoClear = true;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    } finally {
      camera.layers.mask = mask;
      scene.background = background;
      renderer.setRenderTarget(target);
      renderer.autoClear = autoClear;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
    }
  }

  /** One set of pencil strokes per building model, instanced on the nearby storeys. */
  makeEdges(mesh: THREE.Mesh, count: number, shelter?: Shelter) {
    let strokes: Creases | undefined = creases(mesh);
    if (!strokes.segments.length) return;
    const geo = new THREE.InstancedBufferGeometry();
    // The nearby storeys have their own instance order. Keep the tint and wash scale beside each transform.
    const data = new Float32Array(count * 25);
    const instances = new THREE.InstancedInterleavedBuffer(data, 25).setUsage(THREE.DynamicDrawUsage);
    for (let c = 0; c < 4; c++) geo.setAttribute(`m${c}`, new THREE.InterleavedBufferAttribute(instances, 4, c * 4));
    geo.setAttribute('color', new THREE.InterleavedBufferAttribute(instances, 3, 16));
    geo.setAttribute('washScale', new THREE.InterleavedBufferAttribute(instances, 4, 19));
    geo.setAttribute('slabAbove', new THREE.InterleavedBufferAttribute(instances, 2, 23));
    const setInstance = (index: number, transform: THREE.Matrix4, tint = WHITE, washScale?: THREE.Vector4, slabAbove?: THREE.Vector2) => {
      const offset = index * instances.stride;
      transform.toArray(data, offset);
      tint.toArray(data, offset + 16);
      washScale?.toArray(data, offset + 19);
      data[offset + 23] = slabAbove?.x ?? 0;
      data[offset + 24] = slabAbove?.y ?? 0;
    };
    geo.instanceCount = 0;
    // (Its own material for its own texture: each line takes the colour of the concrete it runs along.)
    const map = (mesh.material as THREE.MeshStandardMaterial).map;
    const material = edgeMaterial(map, this.tone, this.paint, shelter, false);
    const depth = edgeMaterial(map, this.tone, this.paint, shelter, true);
    if (shelter) wallSurfaces.set(material, { shelter, uv: shelter.toUV });
    this.edges.materials.push(material, depth);
    const lines = new THREE.Mesh(geo, material);
    lines.receiveShadow = true;
    // All opaque depth draws precede the transparent pencils, including
    // crossings between instances of the same mesh. Share the geometry,
    // transform, draw range and visibility with the colour draw.
    const depthLines = new THREE.Mesh(geo, depth);
    lines.add(depthLines);
    if (this.edges.layer >= 0) lines.layers.set(this.edges.layer);
    depthLines.layers = lines.layers;
    lines.frustumCulled = depthLines.frustumCulled = false;
    lines.visible = false;
    this.add(lines);
    // The ribbons are five times the size of the creases, and a whole city
    // of them fills more than a gigabyte. Make them as a model comes near.
    const make = () => {
      if (strokes) ribbons(geo, strokes);
      strokes = undefined;
    };
    return { lines, instances, make, setInstance, slots: [] as Storey[], count: 0, changed: false };
  }

  /** How bright the buildings are drawn (1: as their textures are; the pack's are dark) and the colour they're tinted. */
  setTone(brightness: number, tint: THREE.ColorRepresentation = 0xffffff) {
    this.tone.set(tint).multiplyScalar(brightness);
    for (const m of this.materials) m.color.copy(this.tone);
    // (The edges' concrete as the walls'.)
    for (const m of this.edges.materials) m.color.copy(this.tone);
  }

  /** The edge lines' colour, as a scene value (main.ts gives the one that comes out bright red on the screen). */
  setEdgeColour(c: THREE.Color) { EDGE_UNIFORMS.debugColour.value.copy(c); }

  /** Width is in page pixels and wobble in metres. Sketchiness adds passes and breaks within the edge. */
  setEdgeStyle(debug: boolean, width: number, sketch = CLEAR.edgeSketch, wobble = CLEAR.edgeWobble, opacity = CLEAR.edgeOpacity) {
    EDGE_UNIFORMS.debug.value = debug ? 1 : 0;
    EDGE_UNIFORMS.width.value = width;
    EDGE_UNIFORMS.edgeOpacity.value = opacity;
    EDGE_UNIFORMS.sketch.value = sketch;
    EDGE_UNIFORMS.wobble.value = wobble;
    for (const material of this.edges.materials) edgeWobble(material, wobble);
  }

  /** The edge lines (see `edges`): on or off, and how far from the camera (m) they're drawn. */
  setEdges(on: boolean, reach: number) {
    this.edges.on = on;
    this.edges.reach = reach;
    EDGE_UNIFORMS.reach.value = reach;
    for (const edges of this.activeEdges) edges.lines.visible = on;
  }

  /** The spine test uses the saved world depth. The live depth buffer
   * holds the objects that can cover individual samples of the stroke. */
  drawEdgesAfterWorld(layer: number, uniforms: Record<string, THREE.IUniform>) {
    this.edges.layer = layer;
    for (const k of ['tSceneDepth', 'tCloudDist', 'tCloudNear', 'uRes', 'uProjInv'] as const) (EDGE_UNIFORMS as Record<string, THREE.IUniform>)[k] = uniforms[k];
    EDGE_UNIFORMS.after.value = 1;
    for (const k of this.kinds) k.edges?.lines.layers.set(layer);
  }

  /** The pencil strokes the edges are drawn with (an image of four, one to a row: see scripts/make_pencil_texture.py). */
  async loadStrokes(url: string) {
    const t = await new THREE.TextureLoader().loadAsync(url);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 8;
    EDGE_UNIFORMS.strokeMap.value = t;
  }

  /** The drawing buffer's size and its pixels to a page pixel, for the edges' widths (main.ts, each frame). */
  setEdgeScreen(bufferWidth: number, bufferHeight: number, ratio: number) {
    EDGE_UNIFORMS.resolution.value.set(bufferWidth, bufferHeight);
    EDGE_UNIFORMS.ratio.value = ratio;
  }

  /** Use the separate skyline where available. Legacy maps supply their own stacks. */
  skylineSource(): SkylineSource {
    const common = { profiles: this.kinds, tone: this.tone, paintConcrete: this.paint.paintConcrete };
    const towers: Storey[][] = [];
    if (this.horizon && this.ruins?.horizon) {
      const tops = this.ruins.horizon.map(stack => this.ruins!.buildings[stack[0].building].top);
      return { ...common, towers: this.horizon, tops };
    }
    if (this.ruins) {
      // Each tower's column, whole: those standing up out of the banks and tall enough to be seen over them.
      const columns = new Map<number, Storey[]>();
      for (const s of this.storeys) if (s.column && s.building !== undefined) {
        const b = this.ruins.buildings[s.building];
        if (b.base <= 0 && b.top >= 150) (columns.get(s.building) ?? columns.set(s.building, []).get(s.building)!).push(s);
      }
      return { ...common, towers: [...columns.values()] };
    }
    let stack: Storey[] = [];
    for (const s of this.storeys) {
      stack.push(s);
      if (!s.roof) continue;
      // The low blocks and individual roof steps would be buried in the banks.
      if (s.roof.min[1] <= 0 && s.roof.max[1] >= 150) towers.push(stack);
      stack = [];
    }
    return { ...common, towers };
  }

  /** Every storey's walls, for the physics: where it is and how far it reaches, and its triangles when asked for. */
  solids(): SolidPiece[] {
    return this.storeys.map((s) => {
      const w = this.walls[s.kind];
      const length = w.index?.length ?? w.count;
      const parts = Math.ceil(length / WALL_INDICES);
      return {
        centre: s.centre.toArray(), reach: s.reach, roof: s.roof, roofs: s.roofs,
        bounds: [s.box.min.toArray(), s.box.max.toArray()], parts,
        mesh: (part?: number) => {
          const m = M.multiplyMatrices(s.matrix, w.unpack), v = new THREE.Vector3();
          // A slice follows the original index order and duplicates shared
          // vertices only at identical positions. Keep whole meshes indexed.
          const slice = part !== undefined && parts > 1;
          const start = slice ? part * WALL_INDICES : 0;
          const at = w.at();
          const count = slice ? Math.min(WALL_INDICES, length - start) : w.count;
          const vertices = new Float32Array(count * 3);
          for (let i = 0; i < count; i++) {
            const vertex = slice && w.index ? w.index[start + i] : start + i;
            v.fromBufferAttribute(at, vertex).applyMatrix4(m).toArray(vertices, i * 3);
          }
          if (!slice && w.index) return { vertices, indices: w.index };
          const indices = count <= WALL_INDICES ? localIndices.subarray(0, count) : Uint32Array.from({ length: count }, (_, i) => i);
          return { vertices, indices };
        },
      };
    });
  }

  /** Draw visible storeys up to the draw distance. Callers can use the
   * look's detail scale alone or supply the resolved mesh transitions. */
  update(
    eye: THREE.Vector3, far: number, dt: number, detail: number | BuildingLevels = 1,
    camera?: THREE.Camera, shadowReach = Infinity,
  ): boolean {
    if (!this.ready) return false;
    // Only visible storeys need colour, fade and pencil data for the main view.
    if (camera) FRUSTUM.setFromProjectionMatrix(VIEW.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const pencil = this.edges.on && camera instanceof THREE.PerspectiveCamera ? pencilFrustum(VIEW) : null;
    let changed = false;
    const levels = typeof detail === 'number' ? buildingLevels(detail, this.quality.longBuildings) : detail;
    const { near, far: lowPoly, next } = levels;
    const skyline = !this.quality.distantRebar && this.paint.paintConcrete.value
      ? skylineDistance(levels) : Infinity;
    // A camera LOD dissolve cannot blend two depth maps. Keep the near
    // map at full detail and choose one mesh for the wide map at the
    // distance where its shadows start to fade (soarShadowEdge).
    const wide = this.suns[0]?.shadow;
    const range = 0.55 * (wide?.camera.right ?? 0);
    const wideLod = range < near ? 0 : range < lowPoly ? next : 2;
    if (wide && wideLod !== this.wideLod) {
      this.wideLod = wideLod;
      wide.needsUpdate = changed = true;
    }
    const setCasting = (s: Storey, casting: boolean) => {
      if (s.casting === casting) return;
      s.casting = casting;
      // Only invalidate a cached map if this storey could affect it.
      // followShadows handles the light moving to a new volume.
      for (const { shadow } of this.suns) {
        if (!shadow.map || intersectsStorey(shadow.getFrustum(), s)) {
          shadow.needsUpdate = true;
          changed = true;
        }
      }
    };
    const trim = (this.clock += dt) >= 0.2;
    if (trim) {
      this.clock = 0;
      if (this.detail) {
        // Start fetching before the outer edge of the dissolve band.
        const reach = (next === 2 ? near : lowPoly) * (1 + BAND) + 250;
        void this.detail.request(this.storeys, eye, Math.min(far, Math.max(600, reach)));
      }
    }
    // Most models and detail levels have no visible instances. Keep
    // last frame's draws until the end so an exiting batch is hidden
    // once. Append new draws only on the first slot of a vacant batch.
    this.rest();
    const { activeBatches, activeEdges } = this;
    for (const edges of activeEdges) { edges.count = 0; edges.changed = false; }
    for (const batch of activeBatches) {
      batch.count = 0;
      batch.changed = batch.fading = false;
    }
    let gardens = 0, count = 0;
    this.nearPlinths.length = 0;
    const { visible, distances, occlusion } = this;
    // (Edges only on what's drawn in full, and no further than that.)
    const edgeReach = this.edges.on ? Math.min(this.edges.reach, near) : -Infinity;
    const tightBounds = this.concreteFinish && this.ruins;
    const skylineOnly = optimized('wallRanges') && !this.inspecting && this.paint.paintConcrete.value
      && camera instanceof THREE.PerspectiveCamera && this.cityShadow?.uniforms.cityBakedOn.value;
    let drawn = 0;
    const put = (s: Storey, lod: number, fade: number, distance = 0) => {
      const { lods, far } = this.kinds[s.kind];
      let batch = lods[lod];
      // A baked facade can replace the far wall's material at any time.
      if (skylineOnly && far && fade === 1 && distance > SKYLINE_FROM
          && far[lod].base === batch.meshes[0]?.material) batch = far[lod];
      const at = batch.count++;
      if (!at) batch.first = drawn++;
      if (!at && !batch.slots.length) {
        activeBatches.push(batch);
        if (this.resting) for (const mesh of batch.meshes) this.group.add(mesh);
      }
      // Only the fade can change while a storey keeps its slot.
      if (batch.slots[at] === s) {
        if (batch.fade.getX(at) !== Math.fround(fade)) {
          batch.fade.setX(at, fade);
          batch.fading = true;
        }
        return;
      }
      batch.slots[at] = s;
      batch.changed = true;
      batch.fade.setXYZW(at, fade, s.centre.x, s.centre.y, s.centre.z);
      batch.slabAbove.setXY(at, s.slabAbove?.x ?? 0, s.slabAbove?.y ?? 0);
      batch.meshes[0]?.setColorAt(at, s.tint);
      for (const mesh of batch.meshes) {
        mesh.setMatrixAt(at, M.multiplyMatrices(s.matrix, mesh.userData.unpack as THREE.Matrix4));
        const scale = mesh.geometry.getAttribute('washScale');
        if (scale) scale.setXYZW(at, s.washScale.x, s.washScale.y, s.washScale.z, s.washScale.w);
      }
    };
    for (const s of this.storeys) {
      const d = s.centre.distanceTo(eye) - s.reach;
      // At short draw distances a fast approach can cross the margin
      // before the next trim. Admit storeys every frame while still faded.
      if (s.lod < 0) {
        if (d <= far * (1 - SLACK)) s.lod = 2;
      } else if (trim && d > far * (1 + SLACK)) {
        s.lod = -1;
      }
      setCasting(s, s.lod >= 0 && shadowReach > 0);
      if (s.lod < 0) continue;
      // A fitting just outside the picture still shades the floor in front of it.
      if (d < 32 && s.plinth) this.nearPlinths.push(s.plinth);
      if (this.paint.gardens.value && s.garden && d < this.gardenReach.value
          && s.garden.bounds.distanceToPoint(eye) < this.gardenReach.value && (!camera || FRUSTUM.intersectsBox(s.garden.bounds))) {
        // Only the roofs in this view need plant buffers. Reuse a slot as
        // we fly between buildings, leaving just the moss in the distance.
        if (gardens === this.gardens.length) {
          this.grass ??= gardenMaterial(this.wind, SATURATION, this.paint.plantShadows, this.gardenReach);
          const garden = new RoofGarden(this.grass, this.paint.plantShadows, this.gardenReach);
          this.gardens.push(garden);
          this.group.add(garden);
        }
        const closeMoss = !!this.concreteFinish && s.garden.bounds.distanceToPoint(eye) < TUFT_REACH;
        this.gardens[gardens++].show(s.garden.moss, s.garden.matrix, eye, camera ? FRUSTUM : undefined,
          this.quality.plantDetail, closeMoss);
      }
      const seen = !camera || (tightBounds ? inView(s) : intersectsStorey(FRUSTUM, s));
      // A ribbon can extend past the viewport boundary. Only boxes outside
      // the main view need the extra check against the wider pencil view.
      const edges = this.kinds[s.kind].edges;
      if (edges && d < edgeReach && s.box.distanceToPoint(eye) < this.edges.reach
          && (seen || (FRUSTUM.intersectsSphere(bounds(s)) && (!pencil || pencil.intersectsBox(s.box))))) {
        const slot = edges.count++;
        if (!slot && !edges.slots.length) {
          activeEdges.push(edges);
          edges.make();
          if (this.resting) this.group.add(edges.lines);
        }
        if (edges.slots[slot] !== s) {
          edges.slots[slot] = s;
          edges.setInstance(slot, s.matrix, s.tint, s.washScale, s.slabAbove);
          edges.changed = true;
        }
      }
      if (!seen) continue;
      visible[count] = s;
      distances[count++] = s.box.distanceToPoint(eye);
    }
    visible.length = count;
    // Only the procedural Soar2 camera meshes use this test. Lights,
    // gardens and edge ribbons retain their own independent lists.
    const cull = this.concreteFinish && this.ruins && camera instanceof THREE.PerspectiveCamera
      && occlusion.begin(camera, visible);
    if (cull) for (let i = 0; i < count; i++) {
      if (distances[i] > 12 || detailShare(distances[i], near) !== 1) continue;
      const s = visible[i], lods = this.kinds[s.kind].lods;
      if (lods[0] === lods[2]) continue; // Don't cache faces of a temporary mesh.
      const wall = lods[0].meshes[0];
      if (wall?.layers.isEnabled(WALL_LAYER) && wall.layers.test(camera.layers)) {
        occlusion.consider(wall, s.matrix, wall.userData.unpack);
      }
    }
    // Steps of about 13%: a storey keeps its slot in the instance buffers
    // until it clearly passes another one.
    const sorted = !!this.concreteFinish && !!this.ruins && optimized('wallOrder');
    if (sorted) {
      for (let i = 0; i < count; i++) {
        this.order[i] = Math.floor(8 * Math.log(distances[i] + 8)) * 65536 + i;
      }
      this.order.subarray(0, count).sort();
    }
    for (let k = 0; k < count; k++) {
      const i = sorted ? this.order[k] % 65536 : k;
      const s = visible[i], distance = distances[i];
      if (cull && occlusion.hidden(s.box, distance, s.reach)) continue;
      // Positive and negative shares keep complementary pixels. A direct
      // 80% reduction dissolves from mesh 0 to mesh 2, skipping mesh 1.
      // A tall tower's sphere can reach the eye hundreds of metres before
      // its walls do. Keep the draw horizon but dissolve from the box.
      const full = detailShare(distance, near);
      let share = full > 0 ? full : detailShare(distance, lowPoly);
      s.lod = full > 0 ? 0 : share > 0 ? next : 2;
      let target: 1 | 2 | 3 = full > 0 ? next : 2;
      // The facade toggle is on by default, even for a generated kit
      // with no matching masks. Only skip a wall actually using a cutout.
      const lods = this.kinds[s.kind].lods;
      if (lods[0] === lods[2]) {
        s.lod = 2;
        share = 1;
      }
      if (s.lod === 2 && lods[3] && lods[3].meshes[0].material === lods[2].meshes[0].material) {
        share = detailShare(distance, skyline);
        target = 3;
        if (share === 0) s.lod = 3;
      }
      if (share > 0 && share < 1) {
        const fade = Math.max(share, 1e-3);
        put(s, s.lod, fade);
        put(s, target, -fade);
      } else put(s, s.lod, 1, distance);
    }
    for (let i = gardens; i < this.gardens.length && this.gardens[i].visible; i++) this.gardens[i].hide();
    let edgeCount = 0;
    for (const edges of activeEdges) {
      const { lines, instances, count } = edges;
      if (count) activeEdges[edgeCount++] = edges;
      else if (this.resting) this.idle.add(edges.lines);
      edges.slots.length = lines.geometry.instanceCount = count;
      lines.visible = count > 0;
      if (edges.changed) uploadPrefix(instances, count * instances.stride);
    }
    activeEdges.length = edgeCount;
    let batchCount = 0;
    for (const batch of activeBatches) {
      const { count, changed, fade } = batch;
      if (count) activeBatches[batchCount++] = batch;
      else if (this.resting) this.idle.add(...batch.meshes);
      batch.slots.length = count;
      if (changed || batch.fading) uploadPrefix(fade, count * 4);
      if (changed) uploadPrefix(batch.slabAbove, count * 2);
      const colour = batch.meshes[0]?.instanceColor;
      if (changed && colour) uploadPrefix(colour, count * 3);
      for (const mesh of batch.meshes) {
        // Three cannot sort instances spread over the city by itself.
        // Stay below zero: the other opaque objects keep their order.
        mesh.renderOrder = sorted ? batch.first / 65536 - 0.9 : 0;
        mesh.count = count;
        // Keep exposed bars on nearby storeys. The complementary fades
        // already take the full mesh down to zero at the first transition.
        const distantBars = !this.quality.distantRebar && batch.lod !== 0 && !mesh.layers.isEnabled(WALL_LAYER);
        mesh.visible = count > 0 && !distantBars;
        if (!changed) continue;
        uploadPrefix(mesh.instanceMatrix, count * 16);
        const scale = mesh.geometry.getAttribute('washScale');
        if (scale) uploadPrefix(scale as THREE.InstancedBufferAttribute, count * scale.itemSize);
      }
    }
    activeBatches.length = batchCount;
    return changed;
  }
}
const NO_GEOMETRY = new THREE.BufferGeometry();
const FRUSTUM = new THREE.Frustum(), VIEW = new THREE.Matrix4(), BALL = new THREE.Sphere();
const PENCIL = new THREE.Frustum(), WIDEN = new THREE.Matrix4();
function pencilFrustum(view: THREE.Matrix4) {
  const { width, wobble, resolution, ratio } = EDGE_UNIFORMS;
  const { x, y } = resolution.value;
  if (x <= 0 || y <= 0) return null;
  // Bound the half width and maximum wobble in edgeMaterial.
  const w = width.value, sway = wobble.value > 0 ? 3 * w + 6 : 0;
  const pad = 2 + ratio.value * (1.2 * w + sway);
  WIDEN.makeScale(x / (x + 2 * pad), y / (y + 2 * pad), 1);
  PENCIL.setFromProjectionMatrix(WIDEN.multiply(view));
  // The shader clips edges crossing the eye. Test only the sides.
  PENCIL.planes[4].constant = PENCIL.planes[5].constant = Infinity;
  return PENCIL;
}

/** How much brighter than its texture a building's drawn. */
const LIFT = 1.7;
export const rebarSurfaces = new WeakSet<THREE.Material>();
/** The native wall pass uses the same model-space volume as bindShelter. */
export const wallSurfaces = new WeakMap<THREE.Material, { shelter: Shelter; uv: THREE.Matrix4 }>();

export { SATURATION };

/** How strongly the concrete relief tilts the surface. */
const RELIEF = 0.5;
// A texture can switch between a painted and a photographic image.
const reliefs = new WeakMap<object, THREE.Texture | null>();
/**
 * A normal map made from a colour map (its darks read as hollows, the usual trick when there's no height map): the
 * gradient of its brightness, wrapped as the map tiles, laid on exactly as the map is (its repeat, offset and flip).
 */
function relief(map: THREE.Texture): THREE.Texture | null {
  const img = map.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!img) return null;
  if (reliefs.has(img)) return reliefs.get(img)!;
  let made: THREE.Texture | null = null;
  if (img.width > 0 && typeof document !== 'undefined') {
    const w = Math.min(img.width, 1024), h = Math.max(1, Math.round(img.height * w / img.width));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, L = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) L[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
    const at = (x: number, y: number) => L[((y + h) % h) * w + ((x + w) % w)];
    const out = g.createImageData(w, h), o = out.data, k = 3 * (w / 512);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      // (Sobel.)
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      // (glTF: v runs down the image, as y does here.)
      let nx = -dx * k / 4, ny = -dy * k / 4, nz = 1;
      const len = Math.hypot(nx, ny, nz); nx /= len; ny /= len; nz /= len;
      const i = (y * w + x) * 4;
      o[i] = (nx * 0.5 + 0.5) * 255; o[i + 1] = (ny * 0.5 + 0.5) * 255; o[i + 2] = (nz * 0.5 + 0.5) * 255; o[i + 3] = 255;
    }
    g.putImageData(out, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.NoColorSpace;
    t.flipY = map.flipY;
    t.wrapS = map.wrapS; t.wrapT = map.wrapT;
    t.repeat.copy(map.repeat); t.offset.copy(map.offset); t.center.copy(map.center); t.rotation = map.rotation;
    t.channel = map.channel;
    t.anisotropy = map.anisotropy;
    t.needsUpdate = true;
    made = t;
  }
  reliefs.set(img, made);
  return made;
}

// Apply the same storey tint and saturation to the concrete and the pencil before lighting.
const BUILDING_COLOUR = /* glsl */ `
  #include <color_fragment>
  diffuseColor.rgb = max(mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, saturation), 0.0);`;

/**
 * A building's material: its colours drawn as rich as SATURATION says, and able to be dissolved, an instance at a time: by its `fade` (1: all there), a share of its dots on
 * the screen are left out, in a pattern too fine to see as one. Positive, that share of them is kept; negative,
 * the others are: so one version at `t` and another at `-t` fill each other's holes exactly.
 */
function dissolving<T extends THREE.Material>(m: T, shelter: Shelter, unpack: THREE.Matrix4, painted: BuildingPaint, concrete: boolean,
  finish?: (shader: THREE.WebGLProgramParametersWithUniforms) => void, untile = false): T {
  m.customProgramCacheKey = () => `city:${concrete}:${untile}${concrete && finish ? ':finish' : ''}`;
  m.onBeforeCompile = (shader) => {
    surfaceShadows(shader);
    bindShelter(shader, shelter, unpack);
    if (untile) {
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', UNTILE + '\nvoid main() {')
        .replace('#include <map_fragment>', THREE.ShaderChunk.map_fragment.replace('texture2D( map, vMapUv )', 'untiled( map, vMapUv )'))
        .replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replaceAll('texture2D( normalMap, vNormalMapUv )', 'untiledAgain( normalMap, vNormalMapUv )'));
    }
    // Evaluate logarithmic depth on the covered part of a pixel. At grazing angles the pixel
    // centre can lie beyond the sill and extrapolate its depth through the wall behind it.
    const centroid = (s: string) => s.replace('varying float vFragDepth;', 'centroid varying float vFragDepth;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <logdepthbuf_pars_fragment>', centroid(THREE.ShaderChunk.logdepthbuf_pars_fragment));
    shader.vertexShader = shader.vertexShader
      .replace('#include <logdepthbuf_pars_vertex>', centroid(THREE.ShaderChunk.logdepthbuf_pars_vertex));
    bindDissolve(shader);
    shader.uniforms.saturation = SATURATION;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', BUILDING_COLOUR)
      .replace('void main() {', 'uniform float saturation;\nvoid main() {');
    if (concrete) {
      bindConcrete(shader, painted);
      if (!finish && m instanceof THREE.MeshLambertMaterial && m.alphaMap) {
        bindFacadePaint(shader, 'paintConcrete ? brushwork * bareConcrete : 0.0');
      }
      finish?.(shader);
    } else {
      // The exposed bars use a separate photographic rust map. Keep its
      // cutouts and a little variation over a common steel undercoat.
      bindPlaster(shader);
      shader.uniforms.paintConcrete = painted.paintConcrete;
      shader.fragmentShader = 'uniform bool paintConcrete;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
        #ifdef SOAR_SKY_ACCESS
          // Oxide in the steel atlas and streaks of primer scatter the
          // highlight. Use the colour before the common undercoat.
          float oxide = smoothstep(0.01, 0.12, diffuseColor.r - diffuseColor.b);
          float steelPolish = -0.29 * oxide;
        #endif
        if (paintConcrete) {
          // Keep the exposed frame just below the value of the concrete.
          // Let the rust show through up close without drawing black bars
          // across a whole broken storey at a distance.
          float distanceM = length(vViewPosition);
          float steel = mix(0.75, 0.86, smoothstep(70.0, 480.0, distanceM));
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * vec3(0.160, 0.166, 0.172), steel);
          float wet = brushwork * (1.0 - smoothstep(20.0, 145.0, distanceM));
          if (wet > 0.0) {
            vec3 p = cameraPosition - vViewPosition * mat3(viewMatrix);
            vec4 streak = texture(plaster, vec2(p.x - p.z, p.y) / 5.0) - 0.5;
            #ifdef SOAR_SKY_ACCESS
              steelPolish += wet * (0.31 * streak.a - 0.16 * streak.b);
            #endif
            vec3 rust = vec3(0.168, 0.142, 0.119) * (1.0 + streak.r + vec3(0.64, 0.12, -0.48) * streak.g);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * rust, 0.72 * wet);
          }
        }
        #include <color_fragment>`).replace('#include <opaque_fragment>', `
        #if defined(SOAR_SKY_ACCESS) && NUM_DIR_LIGHTS > 0
          float roughness = mappedRoughness(0.47, steelPolish + 0.07 * surfaceWetness);
          float shine = paintedHighlight(normal, geometryViewDir, directionalLights[0].direction, roughness);
          outgoingLight += reflectedLight.directDiffuse * (0.14 * buildingSpecular * surfaceSpecularity * shine);
        #endif
        #include <opaque_fragment>`);
    }
  };
  return m;
}

/**
 * A tiling map laid on without its repeat showing (Inigo Quilez's "texture repetition", his third way): the wall's
 * divided by a smooth noise, a few tiles across, into eight kinds of patch; each kind takes the map shifted its own
 * way, and between one patch and the next the two are blended, where they differ least first, so no seam shows.
 * Near a shifted map's own edge (where it doesn't quite meet itself) the other shift is taken, so no edge shows.
 * Two samples where there was one. The relief's taken with the same shifts and the same blend (untiledAgain).
 */
const UNTILE = /* glsl */ `
  float untileHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
  float untileNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(untileHash(i), untileHash(i + vec2(1.0, 0.0)), f.x), mix(untileHash(i + vec2(0.0, 1.0)), untileHash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  vec2 untileA, untileB;
  float untileMix;
  vec4 untiled(sampler2D t, vec2 uv) {
    float k = 0.65 * untileNoise(uv * 0.43) + 0.35 * untileNoise(uv * 1.07 + 13.7);
    float l = k * 8.0, f = fract(l), ia = floor(l), ib = ia + 1.0;
    untileA = sin(vec2(3.0, 7.0) * ia); untileB = sin(vec2(3.0, 7.0) * ib);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    vec4 a = textureGrad(t, uv + untileA, dx, dy), b = textureGrad(t, uv + untileB, dx, dy);
    float m = smoothstep(0.2, 0.8, f - 0.1 * dot(a.rgb - b.rgb, vec3(1.0)));
    // (The maps don't quite meet themselves at their edges, and a shifted map's edge is a line across the wall. So
    // near either one's own edge the other is taken, whose edge lies somewhere else.)
    vec2 ea = abs(fract(uv + untileA) - 0.5), eb = abs(fract(uv + untileB) - 0.5);
    float sa = smoothstep(0.5, 0.43, max(ea.x, ea.y)), sb = smoothstep(0.5, 0.43, max(eb.x, eb.y));
    float wa = (1.0 - m) * sa + (1.0 - sb) * sa, wb = m * sb + (1.0 - sa) * sb;
    untileMix = wa + wb > 1e-4 ? wb / (wa + wb) : m;
    return mix(a, b, untileMix);
  }
  vec4 untiledAgain(sampler2D t, vec2 uv) {
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    return mix(textureGrad(t, uv + untileA, dx, dy), textureGrad(t, uv + untileB, dx, dy), untileMix);
  }`;

/** How sharp a corner (degrees between its two faces' facings) has to be for its edge to be drawn. */
const CREASE = 30;

/** Per segment, two endpoints, two face normals and both faces' UVs at each end. */
interface Creases { segments: Float32Array; normals: Float32Array; uvs: Float32Array }

/**
 * A building's hard edges, unpacked to metres as modelled: every edge where its two faces meet at more than CREASE,
 * and every edge with a face on one side only (the broken tops, the holes' rims), as CAD views and LDraw find them
 * (three.js's EdgesGeometry does the same), done once as it loads. Keep the faces separate until the shader
 * knows how the storey is stretched and which sides of the corner are visible.
 */
function creases(mesh: THREE.Mesh): Creases {
  // (Unpacked first: the file's positions are packed by a matrix that isn't the same each way, which would bend the
  // angles between faces.)
  const at = mesh.geometry.getAttribute('position'), n = at.count, p = new Float32Array(n * 3), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) v.fromBufferAttribute(at, i).applyMatrix4(mesh.matrixWorld).toArray(p, i * 3);
  // Corners at the same place are one (a model's are split wherever its UVs or normals are).
  const weld = new Map<string, number>(), id = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(p[i * 3] * 1e3)},${Math.round(p[i * 3 + 1] * 1e3)},${Math.round(p[i * 3 + 2] * 1e3)}`;
    let w = weld.get(key);
    if (w === undefined) { w = i; weld.set(key, w); }
    id[i] = w;
  }
  const index = mesh.geometry.getIndex(), tris = index ? index.count / 3 : n / 3, corner = (t: number, c: number) => (index ? index.getX(t * 3 + c) : t * 3 + c);
  // Key by welded endpoints, retaining the original corners on each side of a UV seam.
  type Face = { normal: THREE.Vector3; start: number; end: number };
  const faces = new Map<number, Face[]>(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < tris; t++) {
    const k = [id[corner(t, 0)], id[corner(t, 1)], id[corner(t, 2)]];
    if (k[0] === k[1] || k[1] === k[2] || k[0] === k[2]) continue;
    a.fromArray(p, k[0] * 3); b.fromArray(p, k[1] * 3); c.fromArray(p, k[2] * 3);
    const normal = new THREE.Vector3().crossVectors(c.sub(b), a.sub(b)).normalize();
    // (A sliver with no area has no facing: three's normalize leaves it nought, not NaN. An edge given that for its
    // bevel was lit by nothing and drawn its ribbon's whole width: thick black dashes by the open floors.)
    if (!(normal.lengthSq() > 0.5)) continue;
    for (let e = 0; e < 3; e++) {
      const i = k[e], j = k[(e + 1) % 3], key = Math.min(i, j) * n + Math.max(i, j);
      const list = faces.get(key), face = { normal, start: corner(t, e), end: corner(t, (e + 1) % 3) };
      if (list) list.push(face); else faces.set(key, [face]);
    }
  }
  const uv = mesh.geometry.getAttribute('uv');
  const segments: number[] = [], normals: number[] = [], uvs: number[] = [], cos = Math.cos(THREE.MathUtils.degToRad(CREASE));
  const addUV = (index: number) => uv ? uvs.push(uv.getX(index), uv.getY(index)) : uvs.push(0, 0);
  for (const [first, second] of faces.values()) {
    if (second && first.normal.dot(second.normal) > cos) continue;
    const other = second ?? first; // A rim uses its sole face twice.
    const i = id[first.start], j = id[first.end];
    // A concave fold is shaded by the wall wash. The first triangle
    // traverses i -> j. Swapping the faces reverses both vectors.
    const same = id[other.start] === i;
    if (!same && a.crossVectors(first.normal, other.normal)
      .dot(b.fromArray(p, j * 3).sub(c.fromArray(p, i * 3)).normalize()) < -1e-5) continue;
    segments.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], p[j * 3], p[j * 3 + 1], p[j * 3 + 2]);
    first.normal.toArray(normals, normals.length);
    other.normal.toArray(normals, normals.length);
    // Adjacent triangles usually traverse the edge in opposite directions.
    addUV(first.start); addUV(same ? other.start : other.end);
    addUV(first.end); addUV(same ? other.end : other.start);
  }
  return { segments: new Float32Array(segments), normals: new Float32Array(normals), uvs: new Float32Array(uvs) };
}

/**
 * Each segment as a ribbon of two triangles (four corners, each knowing both ends of its segment, which end it's at,
 * which side, and both faces), so the shader can widen it across the screen and draw a stroke in it: WebGL's
 * own lines are one device pixel wide, half a page pixel on a sharp screen. As three.js's fat lines
 * (LineSegments2) do it, but instanced per storey.
 */
function ribbons(geo: THREE.InstancedBufferGeometry, creases: Creases) {
  const { segments, normals, uvs } = creases;
  const n = segments.length / 6, corner = new Float32Array(n * 8), index = new Uint32Array(n * 6);
  // Both ends are needed even at a single vertex when the near plane clips the segment.
  const addPair = (data: Float32Array, size: number, first: string, second: string) => {
    const values = new Float32Array(n * 4 * size * 2);
    for (let i = 0; i < n; i++) {
      const pair = data.subarray(i * size * 2, (i + 1) * size * 2);
      for (let c = 0; c < 4; c++) values.set(pair, (i * 4 + c) * size * 2);
    }
    const buffer = new THREE.InterleavedBuffer(values, size * 2);
    geo.setAttribute(first, new THREE.InterleavedBufferAttribute(buffer, size, 0));
    geo.setAttribute(second, new THREE.InterleavedBufferAttribute(buffer, size, size));
  };
  addPair(segments, 3, 'position', 'b');
  addPair(normals, 3, 'normal', 'otherNormal');
  addPair(uvs, 4, 'uvStart', 'uvEnd');
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 4; c++) {
      corner[(i * 4 + c) * 2] = c >> 1; corner[(i * 4 + c) * 2 + 1] = c & 1 ? 1 : -1;
    }
    // Always wind the screen quad towards the camera. Its winding must never flip the bevel normal.
    index.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 1], i * 6);
  }
  geo.setAttribute('corner', new THREE.BufferAttribute(corner, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
}

/** The edges' settings, shared by every building's lines (see edgeMaterial). */
export const EDGE_UNIFORMS = {
  reach: { value: CLEAR.edgeReach }, width: { value: CLEAR.edgeWidth }, sketch: { value: CLEAR.edgeSketch }, wobble: { value: CLEAR.edgeWobble },
  edgeOpacity: { value: CLEAR.edgeOpacity },
  ratio: { value: 1 }, resolution: dissolveRes,
  debug: { value: 0 }, debugColour: { value: new THREE.Color(1, 0, 0) },
  /** The pencil strokes (public/edges/pencil.png): four rows, each a stroke along it, white, its darkness in the alpha. */
  strokeMap: { value: null as THREE.Texture | null },
  /** Drawn after the world (1), seen through its depth (see drawEdgesAfterWorld), or with it (0). */
  after: { value: 0 },
  tSceneDepth: { value: null as THREE.Texture | null },
  tCloudDist: { value: null as THREE.Texture | null },
  tCloudNear: { value: null as THREE.Texture | null },
  uRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() },
};

// Most looks use straight pencil. Compile out the sine hashes
// per pass and the projected sway axes until the artist enables wobble.
function edgeWobble(material: THREE.MeshLambertMaterial, wobble: number) {
  const defines = material.defines ??= {};
  if (('STRAIGHT_PENCIL' in defines) === (wobble <= 0)) return;
  if (wobble <= 0) defines.STRAIGHT_PENCIL = 1;
  else delete defines.STRAIGHT_PENCIL;
  material.needsUpdate = true;
}

/**
 * The edges' material: a pencil stroke along each, lit as the buildings are (three.js's Lambert, by the sun, the sky's
 * light and the sun's shadows). Outside corners catch light on a bevel. Recesses keep their painted occlusion.
 * Debug mode draws the strokes in red. Both fade over the last third of `reach`.
 *
 * The stroke is a drawn pencil line, a texture laid along the edge, as WYSIWYG NPR draws its strokes (the image's own
 * graphite streaks, pressure and paper tooth: public/edges/pencil.png, made by scripts/make_pencil_texture.py). It
 * follows the true edge unless `wobble` is raised. The pencil tapers at the corners and lifts off the paper
 * between strokes. The `sketch` control adds two fainter passes within the same endpoints. Pencil
 * grain and pressure use page pixels along and across the projected edge. Only the coverage
 * tapers between the endpoint widths. The concrete underneath keeps its own perspective UVs.
 *
 * In the world pass a small depth bias keeps faces from hiding their own lines.
 * In the separate pencil pass use the exact depth to test against other objects.
 */
function edgeMaterial(map: THREE.Texture | null, tone: THREE.Color, painted: BuildingPaint, shelter: Shelter | undefined, depthOnly: boolean) {
  const m = new THREE.MeshLambertMaterial({
    map, color: tone.clone(), vertexColors: true,
    transparent: !depthOnly, colorWrite: !depthOnly, depthWrite: depthOnly,
    depthFunc: depthOnly ? THREE.LessDepth : THREE.EqualDepth,
  });
  if (depthOnly) m.defines = { PENCIL_DEPTH: 1 };
  edgeWobble(m, EDGE_UNIFORMS.wobble.value);
  m.customProgramCacheKey = () => `city-edge:${!!shelter}`;
  m.onBeforeCompile = (shader) => {
    surfaceShadows(shader);
    if (shelter) bindShelter(shader, shelter);
    Object.assign(shader.uniforms, EDGE_UNIFORMS);
    shader.uniforms.saturation = SATURATION;
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', /* glsl */ `
        invariant gl_Position;
        attribute vec4 m0, m1, m2, m3;
        attribute vec3 b, otherNormal;
        flat varying vec4 vEdgeFace; // second normal and direction of the open side
        #ifdef USE_MAP
          attribute vec4 uvStart, uvEnd;
          flat varying vec4 vUvStart, vUvEnd;
          flat varying vec3 vSurface; // second face's share and the two endpoint depths
          vec4 faceUV(vec4 coords) {
            return vec4((mapTransform * vec3(coords.xy, 1.0)).xy, (mapTransform * vec3(coords.zw, 1.0)).xy);
          }
        #endif
        attribute vec2 corner;
        uniform float reach, width, ratio, debug, wobble, after;
        uniform vec2 resolution;
        varying float vFade;
        // The stroke hash must be constant across both triangles of the ribbon.
        flat varying float vSeed;
        // Projected wobble per metre and width at this end of the stroke.
        varying vec3 vPencil;
        // (Screen-straight values, kept from perspective's interpolation: each times w, and w.)
        varying vec4 vScreen;
        // The direction across the edge on screen for the spine test.
        varying vec2 vSide;
        vec4 pulled(vec4 v) {
          if (after > 0.5) return v;
          float far = length(v.xyz);
          v.xyz -= v.xyz / max(far, 1e-3) * (0.04 + far * 0.0015);
          return v;
        }
        void main() {
          mat4 inst = mat4(m0, m1, m2, m3);
          mat4 mv = modelViewMatrix * inst;
          vec4 va = mv * vec4(position, 1.0), vb = mv * vec4(b, 1.0);`)
      .replace('#include <uv_vertex>', '')
      .replace('#include <defaultnormal_vertex>', /* glsl */ `
          // A storey can stretch differently along each axis. Bisect the unit normals *after* that stretch.
          mat3 toView = normalMatrix * transpose(inverse(mat3(inst)));
          vec3 first = normalize(toView * objectNormal), second = normalize(toView * otherNormal);
          // These dot products are constant along the edge. Their ratio gives the
          // relative projected area of equal patches on the two faces.
          vec3 toEye = isOrthographic ? vec3(0.0, 0.0, 1.0) : -va.xyz;
          vec2 facing = vec2(dot(first, toEye), dot(second, toEye));
          vec3 bevel = first + second;
          // Opposite faces of a thin wall have no bisector. Use the face we can see.
          vec3 transformedNormal = dot(bevel, bevel) > 0.04 ? normalize(bevel) : (facing.x >= facing.y ? first : second);
          // The first face projects to the left of the directed edge.
          // On a silhouette the opposite side must open onto deeper space.
          bool hidden = max(facing.x, facing.y) <= 0.0;
          float outside = facing.x <= 0.0 ? 1.0 : (facing.y <= 0.0 ? -1.0 : 0.0);
          vEdgeFace = vec4(second, outside);`)
      .replace('#include <project_vertex>', /* glsl */ `
          vSeed = fract(sin(dot(position + b * 1.7, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float near = -0.05, startT = 0.0, endT = 1.0;
          vec4 mvPosition;
          if (hidden || (va.z > near && vb.z > near)) { mvPosition = va; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vFade = 0.0; vScreen = vec4(0.0); vPencil = vec3(0.0); vSide = vec2(0.0); }
          else {
            if (va.z > near) { startT = (va.z - near) / (va.z - vb.z); va = mix(va, vb, startT); }
            if (vb.z > near) { endT = (va.z - near) / (va.z - vb.z); vb = mix(va, vb, endT); }
            #ifdef USE_MAP
              vUvStart = faceUV(mix(uvStart, uvEnd, startT));
              vUvEnd = faceUV(mix(uvStart, uvEnd, endT));
              vec2 visible = max(facing, 0.0);
              float total = visible.x + visible.y;
              vSurface = vec3(total > 1e-5 ? visible.y / total : 0.5, -va.z, -vb.z);
            #endif
            mvPosition = corner.x < 0.5 ? va : vb;
            vFade = 1.0 - smoothstep(reach * 0.66, reach, length(mvPosition.xyz));
            vec4 ca = projectionMatrix * pulled(va), cb = projectionMatrix * pulled(vb);
            vec2 sa = ca.xy / ca.w * resolution * 0.5, sb = cb.xy / cb.w * resolution * 0.5;
            float px = length(sb - sa);
            vec2 dir = px < 1e-4 ? vec2(1.0, 0.0) : (sb - sa) / px;
            vec2 side = vec2(-dir.y, dir.x);
            float s1 = 0.0, s2 = 0.0;
            // Project the two axes perpendicular to the edge for a wandering pencil.
            #ifndef STRAIGHT_PENCIL
            if (wobble > 0.0 && debug < 0.5) {
              vec3 e = normalize(mat3(mv) * (b - position));
              vec3 n1 = transformedNormal, n2 = cross(e, n1);
              vec2 se = (corner.x < 0.5 ? ca : cb).xy / (corner.x < 0.5 ? ca : cb).w * resolution * 0.5;
              vec4 p1 = projectionMatrix * pulled(mvPosition + vec4(n1, 0.0)), p2 = projectionMatrix * pulled(mvPosition + vec4(n2, 0.0));
              s1 = dot(p1.xy / p1.w * resolution * 0.5 - se, side);
              s2 = dot(p2.xy / p2.w * resolution * 0.5 - se, side);
            }
            #endif
            // Bound both draws by the tapered ink plus its antialiasing
            // fringe. Preserve the full displacement range for wobble.
            float w = width * ratio;
            float taper = isOrthographic ? 1.0 : 15.0 / (10.0 + max(5.0, -mvPosition.z));
            float sway = wobble * 1.3 * (abs(s1) + abs(s2));
            float hw = 0.5 * w * taper + min(sway, 3.0 * w + 6.0 * ratio) + 0.25 * ratio + 1.0;
            vec4 c = corner.x < 0.5 ? ca : cb;
            c.xy += side * corner.y * hw * 2.0 / resolution * c.w;
            gl_Position = c;
            // (Across from the edge, along it from its start, and its length: pixels.)
            vScreen = vec4(corner.y * hw, corner.x * px, px, 1.0) * c.w;
            // Linearly interpolate pressure on screen, including on a
            // foreshortened edge. Share the perspective correction with vScreen.
            vPencil = vec3(s1, s2, w * taper) * c.w;
            vSide = side;
          }
          float edgeT = mix(startT, endT, corner.x);`)
      .replace('#include <worldpos_vertex>', /* glsl */ `
          vec4 worldPosition = modelMatrix * inst * vec4(mix(position, b, edgeT), 1.0);`);
    // The depth and colour passes use identical stroke coverage and cutouts.
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', /* glsl */ `
        #define CITY_EDGE
        uniform float width, ratio, debug, sketch, wobble, edgeOpacity, saturation;
        uniform vec3 debugColour;
        uniform sampler2D strokeMap;
        flat varying vec4 vEdgeFace;
        varying vec4 vScreen;
        varying vec3 vPencil;
        uniform float after;
        ${SCENE_DEPTH_GLSL}
        ${CLOUD_LAYERS_GLSL}
        uniform highp sampler2D tCloudDist;
        uniform vec2 uRes;
        #ifdef USE_MAP
          flat varying vec4 vUvStart, vUvEnd;
          flat varying vec3 vSurface;
        #endif
        varying vec2 vSide;
        vec3 scenePoint(vec2 uv, float depth) {
          vec3 ray = (uProjInv * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
          return isOrthographic ? vec3(ray.xy, -depth) : ray * (-depth / ray.z);
        }
        // Closer plaster may be one of the edge's own sloping faces.
        // Compare with the actual planes, allowing for the resolved MSAA
        // sample's offset within the texel. So can a surface that runs into
        // the edge from outside, as the ground does at the foot of a wall:
        // continue it from the next texel out, away from the spine.
        float clearAt(vec2 px, vec2 away, vec3 first, vec3 second) {
          vec2 uv = (floor(px) + 0.5) / uRes;
          float depth = sceneViewDepth(uv);
          if (depth >= vViewPosition.z - 0.0005) return 1.0;
          vec3 point = scenePoint(uv, depth);
          float pixel = 2.0 * uProjInv[1][1] * (isOrthographic ? 1.0 : depth) / uRes.y;
          vec3 delta = point + vViewPosition;
          vec2 next = (floor(floor(px) + 0.5 + away) + 0.5) / uRes;
          vec3 run = point - scenePoint(next, sceneViewDepth(next));
          float reach = length(cross(delta, run)) / max(length(run), 1e-6);
          float gap = min(min(abs(dot(first, delta)), abs(dot(second, delta))), reach);
          return 1.0 - smoothstep(0.45 * pixel + 0.0005, 0.85 * pixel + 0.001, gap);
        }
        float seen() {
          if (after < 0.5) return 1.0;
          // The cloud mask cleared the buried wall's colour but kept its
          // depth. Never paint it back as a foreground stroke. The cloud
          // front and contact span are both weighted by cloud coverage.
          vec2 uv = gl_FragCoord.xy / uRes;
          vec4 cloud = texture2D(tCloudDist, uv);
          float edge = length(vViewPosition);
          vec4 layers = cloudLayers(uv, cloud);
          vec2 inside = (edge - layers.xy) * cloud.a;
          vec2 covered = smoothstep(vec2(0.0), vec2(max(cloud.y, 0.001)), inside);
          float ink = 1.0 - cloud.a * dot(layers.zw, covered);
          if (ink < 0.01) return 0.0;
          vec3 s = vScreen.xyz / vScreen.w;
          vec2 spine = gl_FragCoord.xy - vSide * s.x;
          if (vEdgeFace.w != 0.0) {
            // Slabs can meet a wall without a shared mesh edge. The end
            // of that slab looks like a silhouette in isolation, but in a
            // room the adjoining surface comes toward us at the joint.
            float beyond = sceneViewDepth((spine + vSide * vEdgeFace.w * 1.5) / uRes);
            float pixel = 2.0 * uProjInv[1][1] * (isOrthographic ? 1.0 : vViewPosition.z) / uRes.y;
            ink *= smoothstep(0.2 * pixel, 0.95 * pixel, beyond - vViewPosition.z);
          }
          // Test the two depth texels straddling the spine, then the
          // actual stroke pixel. A narrow lip can cover only one side.
          vec3 first = reflect(-vEdgeFace.xyz, normalize(vNormal));
          vec2 halfPixel = 0.5 * vSide;
          float spineClear = min(clearAt(spine - halfPixel, -vSide, first, vEdgeFace.xyz),
                                 clearAt(spine + halfPixel, vSide, first, vEdgeFace.xyz));
          return ink * min(spineClear, clearAt(gl_FragCoord.xy, s.x > 0.0 ? vSide : -vSide, first, vEdgeFace.xyz));
        }
        varying float vFade;
        flat varying float vSeed;
        float hash1(float x) { return fract(sin(x * 127.1) * 43758.5453); }
        float noise1(float x) { float i = floor(x), f = fract(x); return mix(hash1(i), hash1(i + 1.0), f * f * (3.0 - 2.0 * f)); }
        float wander(float seed, float along) {
          return (noise1(along / 240.0 + seed * 91.0) - 0.5) * 1.2 + (noise1(along / 64.0 + seed * 13.0) - 0.5) * 0.6 + (noise1(along / 14.0 + seed * 7.0) - 0.5) * 0.2;
        }
        float pass(float across, float along, float seed, float w) {
          float off = 0.0;
          #ifndef STRAIGHT_PENCIL
          if (wobble > 0.0 && debug < 0.5) {
            vec2 sway = vPencil.xy / vScreen.w;
            off = wobble * (wander(seed, along) * sway.x + wander(seed + 0.5, along) * sway.y);
          }
          #endif
          // (Never further off its edge than a few of its own widths: the wobble's in the world, so right by a wall
          // it came to hundreds of pixels, and the strokes were drawn out across the face, nowhere near their edge.)
          float most = 3.0 * width * ratio + 6.0 * ratio;
          off = clamp(off, -most, most);
          // The atlas contains four 1024 x 64 strokes. Keep a fixed
          // texel pitch on both axes and trim the ink with the width mask.
          float side = across - off;
          float row = floor(hash1(seed * 17.3) * 4.0);
          vec2 uv = vec2(along / 1024.0 + hash1(seed * 29.1), (row + 0.5 + side / (64.0 * ratio)) * 0.25);
          float ink = texture2D(strokeMap, uv).a;
          float edge = abs(side) - 0.5 * w;
          // Subpixel tips carry proportionally less ink. A whole extra
          // pixel of feather would give a thin line a second, fixed width.
          float core = clamp(0.5 - edge, 0.0, min(1.0, w));
          ink *= clamp(0.5 - edge + min(0.25 * ratio, 0.15 * w), 0.0, min(1.0, w));
          return mix(ink, max(ink, core), max(2.0 * edgeOpacity - 1.0, 0.0));
        }
        float stroke() {
          vec3 s = vScreen.xyz / vScreen.w;
          float w = vPencil.z / vScreen.w, end = min(s.y, s.z - s.y);
          float along = s.y / ratio;
          // Keep the tips identical even when the pencil lifts off in the middle.
          float breaks = min(sketch, 1.0) * smoothstep(0.5 * w, 1.5 * w, end);
          float extra = breaks * (0.7 + 0.15 * clamp(sketch - 1.0, 0.0, 2.0));
          float a = 0.0;
          for (int k = 0; k < 3; k++) {
            float seed = vSeed + float(k) * 0.37, gone = noise1(along / 400.0 + seed * 53.0);
            float p = pass(s.x, along, seed, w * (1.0 - 0.15 * float(k))) * (k == 0 ? 1.0 : extra)
              * mix(1.0, smoothstep(0.18, 0.38, gone), breaks);
            a = max(a, p);
          }
          return a * smoothstep(-0.5 * w, 1.5 * w, end);
        }
        vec3 shadeFace(vec3 normal, vec3 texel, vec3 wallAO, float shelterAtEdge) {`)
      .replace('#include <logdepthbuf_fragment>', '')
      .replace('#include <map_fragment>', 'diffuseColor.rgb *= texel;')
      .replace('#include <color_fragment>', BUILDING_COLOUR)
      .replace('#include <normal_fragment_begin>', '')
      .replace('#include <opaque_fragment>', /* glsl */ `
          #if NUM_DIR_LIGHTS > 0
            if (debug > 0.5) return debugColour * (1.0 - 0.65 * soarCast);
          #endif
          return outgoingLight;
        }
        void main() {
          if (vFade <= 0.0) discard;
          // Fade unresolved sills independently of the stroke width.
          float metres = after > 0.5 && debug < 0.5
            ? 2.0 * uProjInv[1][1] * (isOrthographic ? 1.0 : vViewPosition.z) * ratio / uRes.y : 0.0;
          if (metres >= 0.60) discard;
          // Visibility bounds coverage. Skip all three pencil passes behind
          // walls and clouds, before computing their wobble and sampling ink.
          float visibility = seen();
          if (visibility < 0.01) discard;
          float coverage = stroke() * (1.0 - smoothstep(0.27, 0.60, metres)) * vFade * visibility;
          if (coverage < 0.01) discard;
          #include <logdepthbuf_fragment>
          vec3 texel = vec3(1.0);
          #ifdef USE_MAP
            // Follow the actual edge in perspective.
            float x = clamp(vScreen.y / max(vScreen.z, 1e-5), 0.0, 1.0);
            float t = x * vSurface.y / mix(vSurface.z, vSurface.y, x);
            vec4 coords = mix(vUvStart, vUvEnd, t);
            vec4 a = texture2D(map, coords.xy), b = texture2D(map, coords.zw);
            vec2 weights = vec2(1.0 - vSurface.x, vSurface.x) * vec2(a.a, b.a);
            float opacity = weights.x + weights.y;
            coverage *= smoothstep(0.25, 0.75, opacity);
            texel = (a.rgb * weights.x + b.rgb * weights.y) / max(opacity, 1e-5);
          #endif
          if (coverage <= 0.0) discard;
          #ifdef PENCIL_DEPTH
            gl_FragColor = vec4(0.0);
            return;
          #endif
          vec3 n = normalize(vNormal);
          vec3 joint = vec3(1.0);
          float shelterAtEdge = 0.0;
          #ifdef CITY_CONCRETE
            shelterAtEdge = skyCover();
            float eye = length(vViewPosition);
            vec3 outer = reflect(-vEdgeFace.xyz, n);
            joint = min(wallOcclusion(wallNormal(outer), eye),
                        wallOcclusion(wallNormal(vEdgeFace.xyz), eye));
          #endif
          gl_FragColor.rgb = shadeFace(n, texel, joint, shelterAtEdge);
          // Pencil pressure changes coverage. Keep the corner's full Lambert colour.
          float alpha = debug > 0.5 ? coverage : coverage * (1.38 - 0.38 * coverage);
          gl_FragColor.a = alpha * min(2.0 * edgeOpacity, 1.0);`);
    if (shelter) bindConcrete(shader, painted);
  };
  return m;
}
