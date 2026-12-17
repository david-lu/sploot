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
import { buildingLevels, detailShare, type BuildingLevels } from './buildingLod';
import { maskBuildingLines } from './actorShadows';
import { bindConcrete, bindPlaster, BuildingPaint } from './plaster';
import { GARDEN_FROM, GARDEN_REACH, RoofGarden, gardenMaterial } from './garden';
import { CLOUD_LAYERS_GLSL, SCENE_DEPTH_GLSL } from './cloudDepth';
import { CLEAR } from './looks';
import { bindShelter, buildingShelter, type Shelter } from './shelter';
import type { CityShadowScene, CityShadowBatch } from './cityShadow';
import { bindDissolve, dissolveRes } from './dissolve';
import { surfaceShadows } from './shadowColour';
import { uploadPrefix } from './uploads';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { SolidPiece } from './solid';
import type { SkylineSource } from './skyline';
import { random, type Block, type World } from './world';

// Hysteresis at the draw distance keeps storeys from flickering in and out.
const SLACK = 0.08;
const PARTS = ['building', 'rebar'];
const WHITE = new THREE.Color(1, 1, 1), M = new THREE.Matrix4();

interface Batch {
  meshes: THREE.InstancedMesh[];
  slots: Storey[];
  count: number;
  changed: boolean;
  fade: THREE.InstancedBufferAttribute;
  fading: boolean;
}
interface Kind { size: THREE.Vector3; shelter: Shelter; seat: number; lods: Batch[]; edges?: ReturnType<City['makeEdges']> }
interface Storey {
  kind: number; matrix: THREE.Matrix4; centre: THREE.Vector3; reach: number; tint: THREE.Color; box: THREE.Box3;
  roof?: Block;
  garden?: { matrix: THREE.Matrix4; bounds: THREE.Box3; moss: Shelter['garden'] };
  /** One scale for the whole stack, including its turned and inset storeys. */
  washScale: THREE.Vector3;
  /** The nearest version it's drawn as (-1: not at all, past the draw distance). */
  lod: number;
  casting: boolean;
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

export class City {
  readonly group = new THREE.Group();
  readonly facades = new BakedFacades();
  readonly wind = new THREE.Uniform(0);
  private grass?: THREE.Material;
  private readonly gardens: RoofGarden[] = [];
  ready = false;
  private kinds: Kind[] = [];
  private storeys: Storey[] = [];
  /** Each building's walls for the physics: positions (as the file packs them) and triangles, and the matrix that unpacks them. */
  private walls: { at: THREE.BufferAttribute; index: Uint32Array; unpack: THREE.Matrix4 }[] = [];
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
  get hasEdges() { return this.kinds.some(k => k.edges?.lines.visible); }

  constructor(private readonly suns: THREE.DirectionalLight[] = [], private readonly cityShadow?: CityShadowScene) {
    suns.forEach((sun, i) => sun.shadow.camera.layers.enable(SHADOW_LAYER + i));
  }

  private wideLod = 0;
  private shadowMesh(source: THREE.InstancedMesh, casters: Storey[], cascade: number, lod = 0) {
    if (cascade === 1 && lod !== 0) return;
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
      if (cascade === 0 && lod !== this.wideLod) return false;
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
    this.group.add(mesh);
  }

  /** The colour maps that have a painted version: each as the file has it (a photograph) and repainted. */
  private readonly paints: { map: THREE.Texture; photo: unknown; paint: HTMLImageElement }[] = [];
  readonly paint = new BuildingPaint();
  /** The buildings' colour maps as paint (scripts/paint_textures.py) or as the pack's photographs. */
  setPainted(on: boolean) {
    this.paint.paintConcrete.value = on;
    for (const p of this.paints) {
      const want = on ? p.paint : p.photo;
      if (p.map.image !== want) { p.map.image = want; p.map.needsUpdate = true; }
    }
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
    const bumps = this.quality.wallRelief ? relief(map) : null;
    if (bumps !== material.normalMap) {
      material.normalMap = bumps;
      material.normalScale.set(RELIEF, RELIEF);
      material.needsUpdate = true;
    }
  }

  /** Fit the building models to the world footprints. The same geometry supplies the collision meshes. */
  async load(url: string, world: World) {
    const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);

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

    // The colour maps repainted (scripts/paint_textures.py: the pack's photographic concrete as flat touches of paint,
    // public/city/paint/<the map's name>.webp), laid over the file's own where they're there. Before the materials
    // are made, so the relief's taken from the paint: its strokes catch the light, not the photograph's grain.
    {
      await Promise.all([...maps].map((map) => new Promise<void>((done) => {
        const img = new Image();
        img.onload = () => { this.paints.push({ map, photo: map.image, paint: img }); done(); };
        img.onerror = () => done();
        img.src = url.replace(/[^/]+$/, '') + 'paint/' + map.name.replace(/[^A-Za-z0-9]+/g, '_') + '.webp';
      })));
      this.setPainted(this.paint.paintConcrete.value);
    }

    // Each building's meshes by its number and version; its materials lit as plainly as the rest of the world,
    // and able to dissolve (see `dissolving`).
    const lit = new Map<THREE.Mesh, THREE.Material>();
    const plain = (m: THREE.Mesh, concrete: boolean, shelter: Shelter) => {
      if (!lit.has(m)) {
        const s = m.material as THREE.MeshStandardMaterial, cut = s.alphaTest > 0 || s.transparent;
        // (Lifted a little: the pack's concrete is dark, made for a lit scene with a bright sky in it.)
        // (UNTILE, laying a map on without its repeat showing, is off: with it the walls came out lighter and flatter,
        // their darks gone, for a reason not yet found. Pass true here to try it.)
        const made = dissolving(new THREE.MeshLambertMaterial({
          map: s.map, alphaMap: s.alphaMap, color: this.tone.clone(),
          alphaTest: s.alphaMap ? s.alphaTest : cut ? 0.5 : 0, side: cut ? THREE.DoubleSide : THREE.FrontSide,
        }), shelter, m.matrixWorld, this.paint, concrete);
        if (concrete) wallSurfaces.set(made, { shelter, uv: shelter.toUV.clone().multiply(m.matrixWorld) });
        this.surfaceDetail(made);
        this.materials.push(made);
        lit.set(m, made);
      }
      return lit.get(m)!;
    };
    // (The file's positions are packed small, each mesh unpacked by its node's own matrix: kept, and put on every
    // instance of it.)
    scene.updateMatrixWorld(true);
    const made: { id: number; size: THREE.Vector3; box: THREE.Box3; /** How far up it (0-1) its outer walls still stand most of the way round: where the next can sit. */ seat: number; parts: Partial<Record<string, THREE.Mesh>> }[] = [];
    for (const [id, parts] of found) {
      // (What she can hit and stand on is the near version's walls: what she sees when she's close enough to touch.)
      const body = parts.building0, walls = parts.building0;
      if (!body || !walls) continue;
      body.geometry.computeBoundingBox();
      const box = body.geometry.boundingBox!.clone().applyMatrix4(body.matrixWorld), size = box.getSize(new THREE.Vector3());
      // These are ruins, their tops broken off unevenly. How high the outer walls still stand: the highest point in
      // each cell round the edge of the foot (an 8 by 8 grid over it), and the height seven in ten of them reach.
      const N = 8, tops = new Float32Array(N * N), at = body.geometry.getAttribute('position'), v = new THREE.Vector3();
      for (let j = 0; j < at.count; j++) {
        v.fromBufferAttribute(at, j).applyMatrix4(body.matrixWorld);
        const cx = Math.min(N - 1, Math.floor(((v.x - box.min.x) / size.x) * N)), cz = Math.min(N - 1, Math.floor(((v.z - box.min.z) / size.z) * N));
        tops[cz * N + cx] = Math.max(tops[cz * N + cx], (v.y - box.min.y) / size.y);
      }
      const ring = [...tops].filter((_, c) => c % N === 0 || c % N === N - 1 || c < N || c >= N * (N - 1)).sort((a, c) => a - c);
      // Include protruding rebar and every level of detail. Tall storeys
      // have a sphere in view even when the whole wall is out.
      for (const part of Object.values(parts)) {
        if (!part) continue;
        if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
        box.union(part.geometry.boundingBox!.clone().applyMatrix4(part.matrixWorld));
      }
      made.push({ id, size, box, seat: Math.min(1, Math.max(0.5, ring[Math.floor(ring.length * 0.3)])), parts });
      this.walls.push({ at: walls.geometry.getAttribute('position') as THREE.BufferAttribute, index: Uint32Array.from(walls.geometry.getIndex()!.array), unpack: walls.matrixWorld.clone() });
    }
    if (!made.length) throw new Error('No building meshes in ' + url);
    const shelters = made.map(k => buildingShelter(k.parts.building0!, this.cityShadow?.uniforms));

    // The storeys: for each box, buildings one on another from the cloud up to its top.
    const rnd = random(11), cloud = world.bottom === undefined ? 0 : world.bottom - 60;
    const counts = made.map(() => 0);
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    for (const b of world.blocks) {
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
      // One wash spans the full width of either facade. Match its height to the footprint.
      const washScale = new THREE.Vector3(1 / w, 1 / Math.sqrt(w * d), 1 / d);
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
        const inset = level % 2 ? 0.985 : 1;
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
        }
        counts[s.fit.i]++;
        y += h * k.seat;
      });
    }

    if (!this.storeys.length) throw new Error('No buildings fit the world');
    const staticBatches: CityShadowBatch[] = [];
    made.forEach((k, i) => {
      const shelter = shelters[i];
      // A tower far up the sun ray can shade a nearby bank even behind
      // the eye. Let each light cull the full set when it redraws its map.
      const casters = this.storeys.filter(s => s.kind === i);
      const set = (lod: number): Batch => {
        const meshes: THREE.InstancedMesh[] = [];
        // The walls and rebar have different unpack matrices, but the
        // storey order, tint and dissolve are identical for both draws.
        const room = counts[i];
        const fade = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage);
        const colour = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3).setUsage(THREE.DynamicDrawUsage);
        for (const p of PARTS) {
          const mesh = k.parts[`${p}${lod}`] ?? k.parts[`${p}${lod - 1}`];
          if (!mesh || !counts[i]) continue;
          // Even a distant wall needs the full slabs and reveals as casters.
          // Simplifying those openings lets sunlight leak through whole floors.
          if (lod === 0 && this.cityShadow) staticBatches.push({ mesh, storeys: casters });
          // A dissolving storey appears once in each of two different batches.
          const inst = new THREE.InstancedMesh(mesh.geometry.clone(), plain(mesh, p === 'building', shelter), room);
          if (p === 'building') inst.layers.enable(WALL_LAYER);
          else maskBuildingLines(inst); // Exposed rebar can cross the edge of a slab.
          inst.userData.unpack = mesh.matrixWorld.clone();
          inst.instanceColor = colour;
          inst.geometry.setAttribute('fade', fade);
          if (p === 'building') inst.geometry.setAttribute('washScale', new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3).setUsage(THREE.DynamicDrawUsage));
          inst.count = 0;
          inst.frustumCulled = false;
          // (Where the sun's shadows are on, the buildings cast them and take them.)
          inst.receiveShadow = true;
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          this.group.add(inst);
          meshes.push(inst);
          this.suns.forEach((_, j) => this.shadowMesh(inst, casters, j, lod));
          if (p === 'building' && lod === 2) {
            this.facades.register(k.id, inst, facade => {
              facade.material.map = (mesh.material as THREE.MeshStandardMaterial).map;
              return plain(facade, true, shelter);
            });
          }
        }
        return { meshes, slots: [], count: 0, changed: false, fade, fading: false };
      };
      const edges = counts[i] ? this.makeEdges(k.parts.building0!, counts[i], shelter) : undefined;
      this.kinds.push({ size: k.size, shelter, seat: k.seat, lods: [set(0), set(1), set(2)], edges });
    });
    this.cityShadow?.setCasters(staticBatches);
    this.ready = true;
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
    const edges = creases(mesh);
    if (!edges.segments.length) return;
    const geo = ribbons(edges);
    // The nearby storeys have their own instance order. Keep the tint and wash scale beside each transform.
    const data = new Float32Array(count * 22);
    const instances = new THREE.InstancedInterleavedBuffer(data, 22).setUsage(THREE.DynamicDrawUsage);
    for (let c = 0; c < 4; c++) geo.setAttribute(`m${c}`, new THREE.InterleavedBufferAttribute(instances, 4, c * 4));
    geo.setAttribute('color', new THREE.InterleavedBufferAttribute(instances, 3, 16));
    geo.setAttribute('washScale', new THREE.InterleavedBufferAttribute(instances, 3, 19));
    const setInstance = (index: number, transform: THREE.Matrix4, tint = WHITE, washScale?: THREE.Vector3) => {
      const offset = index * instances.stride;
      transform.toArray(data, offset);
      tint.toArray(data, offset + 16);
      washScale?.toArray(data, offset + 19);
    };
    geo.instanceCount = 0;
    // (Its own material for its own texture: each line takes the colour of the concrete it runs along.)
    const material = edgeMaterial((mesh.material as THREE.MeshStandardMaterial).map, this.tone, this.paint, shelter);
    if (shelter) wallSurfaces.set(material, { shelter, uv: shelter.toUV });
    this.edges.materials.push(material);
    const lines = new THREE.Mesh(geo, material);
    lines.receiveShadow = true;
    if (this.edges.layer >= 0) lines.layers.set(this.edges.layer);
    lines.frustumCulled = false;
    lines.visible = this.edges.on;
    this.group.add(lines);
    return { lines, instances, setInstance, slots: [] as Storey[], count: 0, changed: false };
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
    for (const k of this.kinds) if (k.edges) k.edges.lines.visible = on;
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

  /** Reuse whole stacks in the distance, including the fit and turn of each ruin. */
  skylineSource(): SkylineSource {
    const towers: Storey[][] = [];
    let stack: Storey[] = [];
    for (const s of this.storeys) {
      stack.push(s);
      if (!s.roof) continue;
      // The low blocks and individual roof steps would be buried in the banks.
      if (s.roof.min[1] <= 0 && s.roof.max[1] >= 150) towers.push(stack);
      stack = [];
    }
    return { towers, profiles: this.kinds, tone: this.tone };
  }

  /** Every storey's walls, for the physics: where it is and how far it reaches, and its triangles when asked for. */
  solids(): SolidPiece[] {
    return this.storeys.map((s) => ({
      centre: [s.centre.x, s.centre.y, s.centre.z], reach: s.reach, roof: s.roof,
      mesh: () => {
        const w = this.walls[s.kind], m = M.multiplyMatrices(s.matrix, w.unpack).clone(), v = new THREE.Vector3();
        const vertices = new Float32Array(w.at.count * 3);
        for (let i = 0; i < w.at.count; i++) { v.fromBufferAttribute(w.at, i).applyMatrix4(m); vertices[i * 3] = v.x; vertices[i * 3 + 1] = v.y; vertices[i * 3 + 2] = v.z; }
        return { vertices, indices: w.index };
      },
    }));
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
    const { near, far: lowPoly, next } = typeof detail === 'number'
      ? buildingLevels(detail, this.quality.longBuildings) : detail;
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
    const look = (this.clock += dt) >= 0.2;
    if (look) this.clock = 0;
    for (const k of this.kinds) {
      if (k.edges) { k.edges.count = 0; k.edges.changed = false; }
      for (const batch of k.lods) {
        batch.count = 0;
        batch.changed = batch.fading = false;
      }
    }
    let gardens = 0;
    // (Edges only on what's drawn in full, and no further than that.)
    const edgeReach = this.edges.on ? Math.min(this.edges.reach, near) : -Infinity;
    const put = (s: Storey, lod: number, fade: number) => {
      const batch = this.kinds[s.kind].lods[lod];
      const at = batch.count++;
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
      batch.meshes[0]?.setColorAt(at, s.tint);
      for (const mesh of batch.meshes) {
        mesh.setMatrixAt(at, M.multiplyMatrices(s.matrix, mesh.userData.unpack as THREE.Matrix4));
        const scale = mesh.geometry.getAttribute('washScale');
        if (scale) scale.setXYZ(at, s.washScale.x, s.washScale.y, s.washScale.z);
      }
    };
    for (const s of this.storeys) {
      const d = s.centre.distanceTo(eye) - s.reach;
      // (Into sight or out of it at the draw distance, the haze has it: no fade, and a little slack so it isn't
      // taken up and dropped by turns.)
      if (look) {
        const shown = s.lod >= 0, want = d <= far * (shown ? 1 + SLACK : 1 - SLACK);
        if (want !== shown) s.lod = want ? 2 : -1;
      }
      setCasting(s, s.lod >= 0 && shadowReach > 0);
      if (s.lod < 0) continue;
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
        this.gardens[gardens++].show(s.garden.moss, s.garden.matrix, eye, camera ? FRUSTUM : undefined, this.quality.plantDetail);
      }
      const inRange = !camera || FRUSTUM.intersectsSphere(bounds(s));
      const seen = inRange && (!camera || FRUSTUM.intersectsBox(s.box));
      // A ribbon can extend past the viewport boundary. Only boxes outside
      // the main view need the extra check against the wider pencil view.
      const edges = this.kinds[s.kind].edges;
      if (edges && inRange && d < edgeReach && s.box.distanceToPoint(eye) < this.edges.reach
          && (seen || !pencil || pencil.intersectsBox(s.box))) {
        const slot = edges.count++;
        if (edges.slots[slot] !== s) {
          edges.slots[slot] = s;
          edges.setInstance(slot, s.matrix, s.tint, s.washScale);
          edges.changed = true;
        }
      }
      if (!seen) continue;
      // Positive and negative shares keep complementary pixels. A direct
      // 80% reduction dissolves from mesh 0 to mesh 2, skipping mesh 1.
      const full = detailShare(d, near);
      const share = full > 0 ? full : detailShare(d, lowPoly);
      s.lod = full > 0 ? 0 : share > 0 ? next : 2;
      if (share > 0 && share < 1) {
        const fade = Math.max(share, 1e-3);
        put(s, s.lod, fade);
        put(s, full > 0 ? next : 2, -fade);
      } else put(s, s.lod, 1);
    }
    for (let i = gardens; i < this.gardens.length && this.gardens[i].visible; i++) this.gardens[i].hide();
    for (const { edges } of this.kinds) {
      if (!edges) continue;
      const { lines, instances, count } = edges;
      edges.slots.length = lines.geometry.instanceCount = count;
      lines.visible = count > 0;
      if (edges.changed) uploadPrefix(instances, count * instances.stride);
    }
    for (const k of this.kinds) for (const batch of k.lods) {
      const { count, changed, fade } = batch;
      batch.slots.length = count;
      if (changed || batch.fading) uploadPrefix(fade, count * 4);
      const colour = batch.meshes[0]?.instanceColor;
      if (changed && colour) uploadPrefix(colour, count * 3);
      for (const mesh of batch.meshes) {
        mesh.count = count;
        // Keep exposed bars on nearby storeys. The complementary fades
        // already take the full mesh down to zero at the first transition.
        const distantBars = !this.quality.distantRebar && batch !== k.lods[0] && !mesh.layers.isEnabled(WALL_LAYER);
        mesh.visible = count > 0 && !distantBars;
        if (!changed) continue;
        uploadPrefix(mesh.instanceMatrix, count * 16);
        const scale = mesh.geometry.getAttribute('washScale');
        if (scale) uploadPrefix(scale as THREE.InstancedBufferAttribute, count * 3);
      }
    }
    return changed;
  }
}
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
/** The native wall pass uses the same model-space volume as bindShelter. */
export const wallSurfaces = new WeakMap<THREE.Material, { shelter: Shelter; uv: THREE.Matrix4 }>();

/** How rich the buildings' colours are drawn (1 keeps the full palette). */
export const SATURATION = { value: 0.35 };

/** How strongly the relief made from the concrete's colours tilts its surface. */
const RELIEF = 0.5;
const reliefs = new Map<THREE.Texture, THREE.Texture | null>();
/**
 * A normal map made from a colour map (its darks read as hollows, the usual trick when there's no height map): the
 * gradient of its brightness, wrapped as the map tiles, laid on exactly as the map is (its repeat, offset and flip).
 */
function relief(map: THREE.Texture): THREE.Texture | null {
  if (reliefs.has(map)) return reliefs.get(map)!;
  const img = map.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  let made: THREE.Texture | null = null;
  if (img && img.width > 0 && typeof document !== 'undefined') {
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
  reliefs.set(map, made);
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
function dissolving<T extends THREE.Material>(m: T, shelter: Shelter, unpack: THREE.Matrix4, painted: BuildingPaint, concrete: boolean, untile = false): T {
  m.customProgramCacheKey = () => `city:${concrete}:${untile}`;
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
      bindConcrete(shader, painted, shelter.garden.map);
      if (m instanceof THREE.MeshLambertMaterial && m.alphaMap) {
        bindFacadePaint(shader, 'paintConcrete ? brushwork * bareConcrete : 0.0');
      }
    } else {
      // The exposed bars use a separate photographic rust map. Keep its
      // cutouts and a little variation over a common steel undercoat.
      bindPlaster(shader);
      shader.uniforms.paintConcrete = painted.paintConcrete;
      shader.fragmentShader = 'uniform bool paintConcrete;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
        if (paintConcrete) {
          float steel = mix(0.2, 0.68, smoothstep(70.0, 480.0, length(vViewPosition)));
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * vec3(0.044, 0.049, 0.055), steel);
        }
        #include <color_fragment>`);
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
    segments.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], p[j * 3], p[j * 3 + 1], p[j * 3 + 2]);
    first.normal.toArray(normals, normals.length);
    other.normal.toArray(normals, normals.length);
    // Adjacent triangles usually traverse the edge in opposite directions.
    const same = id[other.start] === i;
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
function ribbons(creases: Creases): THREE.InstancedBufferGeometry {
  const { segments, normals, uvs } = creases;
  const n = segments.length / 6, corner = new Float32Array(n * 8), index = new Uint32Array(n * 6);
  const geo = new THREE.InstancedBufferGeometry();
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
  return geo;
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
 * light and the sun's shadows). Outside corners catch light on a bevel. Inside corners average the two lit faces.
 * Debug mode draws the strokes in red. Both are `width` page pixels wide and fade over the last third of `reach` so they
 * don't pop.
 *
 * The stroke is a drawn pencil line, a texture laid along the edge, as WYSIWYG NPR draws its strokes (the image's own
 * graphite streaks, pressure and paper tooth: public/edges/pencil.png, made by scripts/make_pencil_texture.py). It
 * follows the true edge unless `wobble` is raised. The pencil tapers at the corners and lifts off the paper
 * between strokes. The `sketch` control adds two fainter passes within the same endpoints. The
 * texture, wobble and breaks are keyed to the distance along the edge in the world, so they stay on the building
 * as the camera moves rather than crawling. All of it is drawn within the ribbon: no extra geometry.
 *
 * In the world pass a small depth bias keeps faces from hiding their own lines.
 * In the separate pencil pass use the exact depth to test against other objects.
 */
function edgeMaterial(map: THREE.Texture | null, tone: THREE.Color, painted: BuildingPaint, shelter?: Shelter) {
  const m = new THREE.MeshLambertMaterial({
    map, color: tone.clone(), vertexColors: true, transparent: true, depthWrite: false,
    depthFunc: THREE.LessDepth,
  });
  edgeWobble(m, EDGE_UNIFORMS.wobble.value);
  m.customProgramCacheKey = () => `city-edge:${!!shelter}`;
  m.onBeforeCompile = (shader) => {
    surfaceShadows(shader);
    if (shelter) bindShelter(shader, shelter);
    Object.assign(shader.uniforms, EDGE_UNIFORMS);
    shader.uniforms.saturation = SATURATION;
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', /* glsl */ `
        attribute vec4 m0, m1, m2, m3;
        attribute vec3 b, otherNormal;
        flat varying vec4 vInnerFace; // second normal and whether the corner folds inward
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
        varying float vFade, vAlong;
        // The stroke hash must be constant across both triangles of the ribbon.
        flat varying float vSeed;
        // (How many pixels across the line a metre's wobble one way or the other off the edge comes to, there.)
        varying vec3 vSway;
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
          // The segment follows the first triangle's winding. Swapping the faces
          // reverses both the cross product and the segment, preserving the sign.
          bool concave = dot(cross(objectNormal, otherNormal), normalize(b - position)) < -1e-5;
          // A ridge can form a silhouette. A recess is hidden as soon as
          // either wall turns away from the camera.
          bool hidden = (concave ? min(facing.x, facing.y) : max(facing.x, facing.y)) <= 0.0;
          vInnerFace = vec4(second, concave ? 1.0 : 0.0);`)
      .replace('#include <normal_vertex>', /* glsl */ `
          // Keep the common shadow bias and wobble independent of face order.
          // Lighting and visibility use the individual normals.
          vNormal = concave ? first : transformedNormal;`)
      .replace('#include <project_vertex>', /* glsl */ `
          float worldLength = length((modelMatrix * inst * vec4(b - position, 0.0)).xyz);
          vSeed = fract(sin(dot(position + b * 1.7, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float near = -0.05, startT = 0.0, endT = 1.0;
          vec4 mvPosition;
          if (hidden || (va.z > near && vb.z > near)) { mvPosition = va; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vFade = 0.0; vScreen = vec4(0.0); vSway = vec3(0.0); vSide = vec2(0.0); }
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
            // Widen the ribbon across the edge only, keeping its projected endpoints fixed.
            float w = width * ratio, sway = wobble * 1.3 * (abs(s1) + abs(s2)), hw = 1.2 * w + min(sway, 3.0 * w + 6.0 * ratio) + 1.5;
            vec4 c = corner.x < 0.5 ? ca : cb;
            c.xy += side * corner.y * hw * 2.0 / resolution * c.w;
            gl_Position = c;
            // (Across from the edge, along it from its start, and its length: pixels.)
            vScreen = vec4(corner.y * hw, corner.x * px, px, 1.0) * c.w;
            vSway = vec3(s1, s2, 1.0) * c.w;
            vSide = side;
          }
          float edgeT = mix(startT, endT, corner.x);
          vAlong = edgeT * worldLength;`)
      .replace('#include <worldpos_vertex>', /* glsl */ `
          vec4 worldPosition = modelMatrix * inst * vec4(mix(position, b, edgeT), 1.0);`);
    // Wrap Lambert and surfaceShadows in a function so a concave stroke can
    // shade each texel with its own normal before blending in linear space.
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', /* glsl */ `
        #define CITY_EDGE
        uniform float width, ratio, debug, sketch, wobble, edgeOpacity, saturation;
        uniform vec3 debugColour;
        uniform sampler2D strokeMap;
        flat varying vec4 vInnerFace;
        varying vec4 vScreen;
        varying vec3 vSway;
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
        /** How far off the world is at a place on the screen (pixels; very far where there's nothing). */
        float worldAt(vec2 px) {
          vec2 suv = px / uRes;
          return sceneDistance(suv);
        }
        // Check the surface actually drawn at a depth texel against the plane
        // of the adjoining face. Either face can be closer than the seam itself,
        // especially at a grazing angle. Allow a pixel for MSAA depth resolve.
        float faceAt(vec2 px, float side) {
          vec2 uv = (floor(px) + 0.5) / uRes;
          float depth = sceneViewDepth(uv);
          if (depth >= 1e8) return 0.0;
          vec3 ray = (uProjInv * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
          vec3 point = isOrthographic ? vec3(ray.xy, -depth) : ray * (-depth / ray.z);
          float pixel = 2.0 * uProjInv[1][1] * (isOrthographic ? 1.0 : depth) / uRes.y;
          vec3 delta = point + vViewPosition;
          float first = abs(dot(vNormal, delta)), second = abs(dot(vInnerFace.xyz, delta));
          // The centre texel can resolve to either of the two faces.
          float gap = side > 0.0 ? first : (side < 0.0 ? second : min(first, second));
          return 1.0 - smoothstep(0.6 * pixel + 0.001, 1.2 * pixel + 0.002, gap);
        }
        /**
         * Whether the edge is seen here: the spine test (Cole and Finkelstein's, for stylized lines). Not this pixel's
         * own depth, which belongs to whatever face the stroke lies over, but the edge's: at the place on the edge
         * across from it, and a pixel or two either side (one side of an edge is its own face, the other may be
         * further), is the world at least as far off as the edge? Then the whole width of the stroke is drawn.
         */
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
          if (vInnerFace.w > 0.5) {
            // With both faces front-facing, the first lies to the left of
            // the directed edge. Stay within one depth texel of the centre
            // so a narrow obstruction can't fall between the samples.
            vec2 offset = 0.95 * vSide;
            float sides = min(faceAt(spine + offset, 1.0), faceAt(spine - offset, -1.0));
            return ink * min(sides, faceAt(spine, 0.0));
          }
          // (The edge's own place, between its ends in the world, and how far that is: exact all along, where the
          // distances of its ends blended wouldn't be on a long edge passing close.)
          float t = 0.15 + edge * 0.006, far = 0.0;
          for (int i = -1; i <= 1; i++) far = max(far, worldAt(spine + vSide * float(i) * 1.5 * ratio));
          return ink * smoothstep(edge - 1.5 * t, edge - 0.5 * t, far);
        }
        varying float vFade, vAlong;
        flat varying float vSeed;
        #define STROKE_LENGTH 6.0
        float hash1(float x) { return fract(sin(x * 127.1) * 43758.5453); }
        float noise1(float x) { float i = floor(x), f = fract(x); return mix(hash1(i), hash1(i + 1.0), f * f * (3.0 - 2.0 * f)); }
        /** How much of a pass of the pencil covers this pixel: its centre wobbling off the edge, its pressure varying. */
        /** A loose hand's wander off the edge (m per metre of wobble): a slow swing, a quicker waver and a tremble, along it in the world. */
        float wander(float seed) {
          return (noise1(vAlong * 0.3 + seed * 91.0) - 0.5) * 1.2 + (noise1(vAlong * 1.1 + seed * 13.0) - 0.5) * 0.6 + (noise1(vAlong * 5.0 + seed * 7.0) - 0.5) * 0.2;
        }
        /**
         * How much of a pass of the pencil covers this pixel: one of the texture's four strokes (by its seed), laid along
         * the edge (so many metres to the texture's length, from a point along it of its own), its middle wobbling
         * off the edge in the world.
         */
        float pass(float across, float seed, float w) {
          float off = 0.0;
          #ifndef STRAIGHT_PENCIL
          if (wobble > 0.0 && debug < 0.5) {
            vec2 sway = vSway.xy / vSway.z;
            off = wobble * (wander(seed) * sway.x + wander(seed + 0.5) * sway.y);
          }
          #endif
          // (Never further off its edge than a few of its own widths: the wobble's in the world, so right by a wall
          // it came to hundreds of pixels, and the strokes were drawn out across the face, nowhere near their edge.)
          float most = 3.0 * width * ratio + 6.0 * ratio;
          off = clamp(off, -most, most);
          // (The texture's strokes are about 9 of its row's 64 pixels wide.)
          float v = 0.5 + (across - off) / w * (9.0 / 64.0);
          float row = floor(hash1(seed * 17.3) * 4.0);
          float ink = texture2D(strokeMap, vec2(vAlong / STROKE_LENGTH + hash1(seed * 29.1), (row + v) / 4.0)).a;
          ink *= smoothstep(0.03, 0.08, min(v, 1.0 - v));
          // Above the original pencil strength, fill the core while keeping the ragged fringe.
          float core = 1.0 - smoothstep(0.5 * w - 0.5, 0.5 * w + 0.5, abs(across - off));
          return mix(ink, max(ink, core), max(2.0 * edgeOpacity - 1.0, 0.0));
        }
        /** The line's coverage of this pixel (0-1). */
        float stroke(float taper) {
          vec3 s = vScreen.xyz / vScreen.w;
          float w = width * ratio * taper, end = min(s.y, s.z - s.y);
          // Keep the tips identical even when the pencil lifts off in the middle.
          float breaks = min(sketch, 1.0) * smoothstep(0.5 * w, 1.5 * w, end);
          float extra = breaks * (0.7 + 0.15 * clamp(sketch - 1.0, 0.0, 2.0));
          float a = 0.0;
          for (int k = 0; k < 3; k++) {
            float seed = vSeed + float(k) * 0.37, gone = noise1(vAlong * 0.18 + seed * 53.0);
            float p = pass(s.x, seed, w * (1.0 - 0.15 * float(k))) * (k == 0 ? 1.0 : extra)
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
          // Keep a nearby pencil stroke at its chosen width. Once a page
          // pixel spans more than 15 cm of wall, narrow the stroke and
          // fade it out before adjacent sills and jambs merge.
          float metres = after > 0.5 && debug < 0.5
            ? 2.0 * uProjInv[1][1] * (isOrthographic ? 1.0 : vViewPosition.z) * ratio / uRes.y : 0.0;
          if (metres >= 0.60) discard;
          // Visibility bounds coverage. Skip all three pencil passes behind
          // walls and clouds, before computing their wobble and sampling ink.
          float visibility = seen();
          if (visibility < 0.01) discard;
          float taper = clamp(0.15 / max(metres, 0.15), 0.28, 1.0);
          float coverage = stroke(taper) * (1.0 - smoothstep(0.27, 0.60, metres)) * vFade * visibility;
          if (coverage < 0.01) discard;
          #include <logdepthbuf_fragment>
          bool concave = vInnerFace.w > 0.5;
          vec3 first = vec3(1.0), second = vec3(1.0);
          #ifdef USE_MAP
            // Follow the actual edge in perspective.
            float x = clamp(vScreen.y / max(vScreen.z, 1e-5), 0.0, 1.0);
            float t = x * vSurface.y / mix(vSurface.z, vSurface.y, x);
            vec4 coords = mix(vUvStart, vUvEnd, t);
            vec4 a = texture2D(map, coords.xy), b = texture2D(map, coords.zw);
            if (concave) {
              coverage *= smoothstep(0.25, 0.75, min(a.a, b.a));
              first = a.rgb;
              second = b.rgb;
            } else {
              vec2 weights = vec2(1.0 - vSurface.x, vSurface.x) * vec2(a.a, b.a);
              float alpha = weights.x + weights.y;
              coverage *= smoothstep(0.25, 0.75, alpha);
              first = (a.rgb * weights.x + b.rgb * weights.y) / max(alpha, 1e-5);
            }
          #endif
          if (coverage <= 0.0) discard;
          vec3 n = normalize(vNormal);
          vec3 joint = vec3(1.0);
          float shelterAtEdge = 0.0;
          #ifdef CITY_CONCRETE
            // A recess has one contact and one shelter value, even though
            // its two faces can have different colours and sun exposure.
            shelterAtEdge = texture(tShelter, vShelter).r;
            float eye = length(vViewPosition);
            if (concave) {
              joint = insideJoint(eye);
            } else {
              // Recover the other face by reflecting about the bevel.
              vec3 outer = reflect(-vInnerFace.xyz, n);
              joint = min(wallOcclusion(wallNormal(outer), eye),
                          wallOcclusion(wallNormal(vInnerFace.xyz), eye));
            }
          #endif
          vec3 colour = shadeFace(n, first, joint, shelterAtEdge);
          if (concave) colour = 0.5 * (colour + shadeFace(vInnerFace.xyz, second, joint, shelterAtEdge));
          gl_FragColor.rgb = colour;
          // Pencil pressure changes coverage. Keep the corner's full Lambert colour.
          float alpha = debug > 0.5 ? coverage : coverage * (1.38 - 0.38 * coverage);
          gl_FragColor.a = alpha * min(2.0 * edgeOpacity, 1.0);`);
    if (shelter) bindConcrete(shader, painted, shelter.garden.map);
  };
  return m;
}
