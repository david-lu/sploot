import * as THREE from 'three';
import type { FrameSettings } from '../frameSettings';
import { EDGE_LAYER, SEE_THROUGH_LAYER } from '../takram';
import { SOLDIER_LAYER } from '../actorShadows';
import { EDGE_UNIFORMS, rebarSurfaces, wallSurfaces } from '../city';
import { bind, buffer } from '../../engine/device';
import { Binding } from './binding';
import type { SchoolLight } from '../fishLight';
import { type Drawable, Geometry, Kind, kindOf, layouts } from './geometry';
import { Textures, volume } from './textures';
import { charcoalSurfaces, paper } from '../charcoal';
import { OUTPOST_FINISHES } from '../outpostFinish';
import { brushTexture } from '../brushstroke';
import { leafBrush } from '../garden';
import { instanceRanges } from '../uploads';
import { plasterTexture, rubbleReliefTexture, stippleTexture, washField } from '../plaster';
import { isShaderOptimization, onOptimization, optimized, shaderOverrideKey, shaderOverrides } from '../optimizations';

const uniformStride = 256;
type WorldPass = 'buildingDepth' | 'meshColour' | 'effectColour' | 'particleColour' | 'boltColour' | 'sightColour' | 'pencilDepth' | 'pencilColour';
type Material = THREE.Material & {
  color?: THREE.Color;
  map?: THREE.Texture;
  alphaMap?: THREE.Texture;
  normalMap?: THREE.Texture;
  normalScale?: THREE.Vector2;
  uniforms?: Record<string, THREE.IUniform>;
};
interface Item {
  mesh: Drawable;
  material: Material;
  start: number;
  count: number;
  instances: number;
  kind: Kind;
  distance: number;
  offset?: number;
}
// The shading override in mesh.wgsl. 0 compiles every material path.
const enum Shading { Any, Wall, Figure, Plant, Plain }
// Read every frame, like the draw parameters, so a material registered as
// a wall or a figure after its first frame is never drawn with the wrong class.
function shadingOf(material: Material, kind: Kind): Shading {
  const wall = wallSurfaces.has(material), figure = charcoalSurfaces.get(material) !== undefined;
  const plant = kind === Kind.Plant;
  const animal = !!material.defines && 'CHARCOAL_WHALE' in material.defines;
  return animal || +wall + +figure + +plant > 1 ? Shading.Any
    : wall ? Shading.Wall : figure ? Shading.Figure : plant ? Shading.Plant : Shading.Plain;
}
const scratch = new THREE.Matrix4();
const centre = new THREE.Vector3();
const white = new THREE.Color();
const opaqueFirst = (a: Item, b: Item) => a.mesh.renderOrder - b.mesh.renderOrder || a.distance - b.distance;
const transparentLast = (a: Item, b: Item) => a.mesh.renderOrder - b.mesh.renderOrder || b.distance - a.distance;

export class SceneDraw {
  outpostDabs!: GPUTextureView;
  private emptySchools?: GPUBuffer;
  schools?: { pipeline: GPUComputePipeline; light: SchoolLight; centres: GPUBuffer; samples: GPUBuffer; output: GPUBuffer; group: GPUBindGroup };
  private readonly wash: GPUTextureView;
  private readonly geometry: Geometry;
  private readonly textures: Textures;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly pencilLayout: GPUPipelineLayout;
  private readonly pencilMaterial: GPUBindGroupLayout;
  private readonly effectDepth: GPUBindGroupLayout;
  private readonly pencilDepth: GPUBindGroupLayout;
  private readonly lines: Item[] = [];
  private readonly shadowLayout: GPUPipelineLayout;
  private readonly layout: GPUPipelineLayout;
  private readonly effects: GPUPipelineLayout;
  private readonly material: GPUBindGroupLayout;
  private readonly frustum = new THREE.Frustum();
  private readonly solid: Item[] = [];
  private readonly buildings: Item[] = [];
  private readonly translucent: Item[] = [];
  private readonly uniform: GPUBuffer;
  private readonly values = new Float32Array((4096 * uniformStride) / 4);
  private projections = new WeakMap<THREE.DataArrayTexture, GPUBuffer>();
  private bindings = new WeakMap<THREE.Material, WeakMap<GPUBuffer, Binding>>();
  private cursor = 0;
  private fast = false;
  private cachedSun = false;
  private effectAA = true;
  setFrameSettings({ fastShading: fast, cachedAir: cachedSun, multisampleEffects: effectAA }: FrameSettings) {
    if (fast === this.fast && cachedSun === this.cachedSun && effectAA === this.effectAA) return;
    this.cachedSun = cachedSun;
    this.fast = fast;
    this.effectAA = effectAA;
    this.warmWorld();
  }
  mask = false;
  private players: THREE.Object3D[] = [];

  get plaster() { return this.textures.view(plasterTexture()); }

  constructor(
    private device: GPUDevice,
    private module: GPUShaderModule,
    private frame: GPUBindGroupLayout,
    private world: GPUBindGroupLayout,
    fog: GPUBindGroupLayout
  ) {
    this.geometry = new Geometry(device);
    this.wash = volume(device, washField.value, 4, true).createView();
    this.textures = new Textures(device);
    this.uniform = buffer(device, 'Draw parameters', this.values.byteLength, GPUBufferUsage.UNIFORM);
    const vertex = GPUShaderStage.VERTEX,
      fragment = GPUShaderStage.FRAGMENT;
    // The pencil samples both cloud layers and the sun grid. Omitting
    // the moss brush keeps its fragment stage within the 16-texture limit.
    const common: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: vertex | fragment, buffer: { hasDynamicOffset: true } },
      { binding: 1, visibility: vertex, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: fragment, texture: {} },
      { binding: 3, visibility: fragment, sampler: {} },
      { binding: 4, visibility: fragment, texture: {} },
      { binding: 5, visibility: fragment, texture: { viewDimension: '3d' } },
      { binding: 6, visibility: fragment, texture: {} },
      { binding: 7, visibility: fragment, texture: {} },
      { binding: 8, visibility: vertex | fragment, texture: { viewDimension: '3d' } },
      { binding: 9, visibility: fragment, texture: {} },
      { binding: 11, visibility: fragment, buffer: { type: 'read-only-storage' } },
    ];
    this.pencilMaterial = device.createBindGroupLayout({
      entries: [...common, { binding: 10, visibility: fragment, sampler: {} }],
    });
    this.material = device.createBindGroupLayout({
      entries: [
        ...common,
        { binding: 10, visibility: fragment, texture: {} },
        { binding: 12, visibility: fragment, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.shadowLayout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.material] });
    this.layout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.material, world, fog] });
    const depth: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: fragment, texture: { sampleType: 'depth', multisampled: true } },
      { binding: 1, visibility: fragment, texture: {} },
      { binding: 3, visibility: fragment, texture: {} },
    ];
    this.effectDepth = device.createBindGroupLayout({ entries: depth });
    this.pencilDepth = device.createBindGroupLayout({
      entries: [...depth, { binding: 4, visibility: fragment, texture: { viewDimension: '3d' } }],
    });
    this.effects = device.createPipelineLayout({ bindGroupLayouts: [frame, this.material, world, this.effectDepth] });
    this.pencilLayout = device.createPipelineLayout({
      bindGroupLayouts: [frame, this.pencilMaterial, world, this.pencilDepth],
    });
    // Warm the common variants before the first combat encounter.
    this.pipeline('back', 'buildingDepth');
    this.pipeline('none', 'buildingDepth');
    this.warmWorld();
    onOptimization((key) => { if (key === 'shaderClasses' || isShaderOptimization(key)) this.warmWorld(); });
  }

  private readonly compiling = new Set<string>();
  private readonly soldierMeshes: THREE.Object3D[] = [];

  private warmWorld() {
    this.pipeline('back', 'pencilColour');
    this.pipeline('none', 'boltColour');
    this.pipeline('none', 'sightColour');
    this.pipeline('back', 'meshColour');
    this.pipeline('none', 'meshColour');
    // Each class compiles on its own, in the background. Start them now,
    // not when a figure or plant first comes into view.
    if (optimized('shaderClasses')) {
      for (const shading of [Shading.Wall, Shading.Figure, Shading.Plant, Shading.Plain]) {
        for (const cull of ['back', 'none'] as const) this.pipeline(cull, 'meshColour', false, false, shading);
      }
    }
    for (const pass of ['effectColour', 'particleColour'] as const) {
      this.pipeline('none', pass);
      this.pipeline('none', pass, true);
    }
  }

  setSchools(light: SchoolLight) {
    const { device, module, frame, world } = this;
    const requests = device.createBindGroupLayout({
      entries: [0, 1, 2].map((binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: binding === 2 ? 'storage' : 'read-only-storage' },
      })),
    });
    const pipeline = device.createComputePipeline({
      label: 'Fish school lighting',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame, requests, world] }),
      compute: { module, entryPoint: 'lightSchools' },
    });
    const make = (size: number) => buffer(this.device, 'Fish lighting', size, GPUBufferUsage.STORAGE);
    const centres = make(light.centres.array.byteLength),
      samples = make(light.samples.array.byteLength);
    const output = make(light.width ** 2 * 8);
    const group = bind(
      this.device,
      pipeline.getBindGroupLayout(1),
      { buffer: centres },
      { buffer: samples },
      { buffer: output }
    );
    this.schools = { pipeline, light, centres, samples, output, group };
  }

  lightSchools(encoder: GPUCommandEncoder, frame: GPUBindGroup, world: GPUBindGroup) {
    if (!this.schools) return;
    const { pipeline, light, centres, samples, group } = this.schools;
    const count = light.sampleCount;
    if (!count) return;
    const copy = (buffer: GPUBuffer, data: THREE.TypedArray) =>
      this.device.queue.writeBuffer(buffer, 0, data.buffer as ArrayBuffer, data.byteOffset, count * 12);
    copy(centres, light.centres.array);
    copy(samples, light.samples.array);
    const pass = encoder.beginComputePass({ label: 'Fish school lighting' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, frame);
    pass.setBindGroup(1, group);
    pass.setBindGroup(2, world);
    pass.dispatchWorkgroups(Math.ceil(count / 64));
    pass.end();
  }

  private shadow(cullMode: GPUCullMode, cutout: boolean) {
    const key = 'Shadow ' + cullMode + (cutout ? ' cutout' : '');
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      const module = this.module;
      pipeline = this.device.createRenderPipeline({
        label: key,
        layout: this.shadowLayout,
        vertex: { module, entryPoint: cutout ? 'cutoutVertex' : 'depthVertex', buffers: layouts },
        fragment: cutout ? { module, entryPoint: 'cutoutDepth', targets: [] } : undefined,
        primitive: { cullMode },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      });
      this.pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  private pipeline(cullMode: GPUCullMode, entryPoint: WorldPass, additive = false, lines = false, shading = Shading.Any): GPURenderPipeline {
    const depthOnly = entryPoint === 'buildingDepth' || entryPoint === 'pencilDepth';
    const pencil = entryPoint === 'pencilColour' || entryPoint === 'pencilDepth';
    const bolt = entryPoint === 'boltColour', sight = entryPoint === 'sightColour';
    const transparent = pencil || bolt || sight || entryPoint === 'effectColour' || entryPoint === 'particleColour';
    const single = transparent && !pencil && !this.effectAA;
    const shaded = (pencil && !depthOnly) || entryPoint === 'meshColour' || entryPoint === 'effectColour';
    const cachedSun = this.cachedSun && shaded && (pencil || entryPoint === 'meshColour');
    const key =
      cullMode +
      ' ' +
      entryPoint +
      (shaded && this.fast ? ' fast' : '') +
      (cachedSun ? ' sun' : '') +
      (single ? ' 1x' : '') +
      (lines ? ' lines' : '') +
      (shading ? ' class' + shading : '') +
      (shaded ? ' o' + shaderOverrideKey() : '') +
      (additive ? '+' : '');
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      // A class pipeline draws exactly what the general one does. Compile it
      // in the background and draw with the general one until it is ready.
      if (shading && this.compiling.has(key)) return this.pipeline(cullMode, entryPoint, additive, lines);
      const blend: GPUBlendState | undefined = transparent
        ? {
            color: { srcFactor: bolt || sight ? 'one' : 'src-alpha', dstFactor: additive ? 'one' : 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          }
        : undefined;
      const module = this.module;
      const descriptor: GPURenderPipelineDescriptor = {
        label: 'World ' + key,
        layout: pencil ? this.pencilLayout : transparent ? this.effects : this.layout,
        vertex: { module, entryPoint: pencil ? 'pencilVertex' : bolt ? 'boltVertex' : sight ? 'sightVertex' : 'meshVertex', buffers: layouts },
        fragment: {
          module,
          entryPoint: bolt && single ? 'boltSingle' : entryPoint,
          constants: shaded
            ? { translucent: +transparent, fastLighting: +this.fast, cachedSun: +cachedSun, shading, ...shaderOverrides() }
            : undefined,
          targets: [{ format: 'rgba16float', blend, writeMask: depthOnly ? 0 : GPUColorWrite.ALL }],
        },
        primitive: { cullMode, topology: lines ? 'line-list' : 'triangle-list' },
        multisample: {
          count: pencil || single ? 1 : 4,
          alphaToCoverageEnabled: entryPoint === 'buildingDepth' || entryPoint === 'meshColour',
        },
        depthStencil: single ? undefined : pencil
          ? { format: 'depth32float', depthWriteEnabled: depthOnly, depthCompare: depthOnly ? 'greater' : 'equal' }
          : { format: 'depth32float', depthWriteEnabled: !transparent, depthCompare: 'greater-equal' },
      };
      if (shading) {
        this.compiling.add(key);
        this.device.createRenderPipelineAsync(descriptor).then(
          (ready) => { this.pipelines.set(key, ready); this.compiling.delete(key); },
          // Leave it marked as compiling: the general pipeline keeps drawing.
          (error) => console.warn('Soar: class pipeline failed', key, error)
        );
        return this.pipeline(cullMode, entryPoint, additive, lines);
      }
      pipeline = this.device.createRenderPipeline(descriptor);
      this.pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  prepare(roots: readonly THREE.Object3D[]) {
    for (const root of roots)
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) || !obj.geometry.attributes.position) return;
        this.geometry.vertex(obj.geometry);
        if (obj.geometry.index) this.geometry.index(obj.geometry.index);
        const materials: Material[] = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const material of materials) {
          this.textures.view(material.map);
          this.textures.view(material.alphaMap);
          this.textures.view(material.normalMap);
        }
      });
  }

  begin() {
    this.geometry.frame++;
    this.cursor = 0;
  }
  end() {
    this.device.queue.writeBuffer(this.uniform, 0, this.values, 0, this.cursor);
  }
  playerShadow(roots: THREE.Object3D[]) {
    this.players = roots;
  }

  collect(scene: THREE.Scene, camera: THREE.Camera, cascade = -1) {
    this.frustum.setFromProjectionMatrix(scratch.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.solid.length = this.translucent.length = this.lines.length = 0;
    const visit = (obj: THREE.Object3D) => {
      if (!(obj instanceof THREE.Mesh || (cascade < 0 && obj instanceof THREE.LineSegments))) return;
      if (cascade === -1) {
        if (!(
          obj.layers.test(camera.layers) ||
          obj.layers.isEnabled(SEE_THROUGH_LAYER) ||
          obj.layers.isEnabled(EDGE_LAYER)
        ))
          return;
      } else if (cascade === 2) {
        if (!obj.layers.isEnabled(SOLDIER_LAYER) && !obj.layers.isEnabled(0)) return;
      } else if (cascade >= 3 && cascade < 6) {
        if (!obj.layers.isEnabled(SOLDIER_LAYER)) return;
      } else if (cascade !== 6 && (!obj.castShadow || !obj.layers.test(camera.layers))) return;
      // City shadow meshes fill their instance list inside intersectsFrustum.
      if (obj.frustumCulled && !obj.intersectsFrustum(this.frustum)) return;
      const g = obj.geometry as THREE.BufferGeometry;
      if (!g.attributes.position) return;
      const instances =
        obj instanceof THREE.InstancedMesh
          ? obj.count
          : g instanceof THREE.InstancedBufferGeometry
            ? g.instanceCount
            : 1;
      if (!Number.isFinite(instances) || !instances) return;
      const total = g.index?.count ?? g.attributes.position.count;
      const r = g.drawRange;
      const kind = kindOf(obj);
      const distance = centre.setFromMatrixPosition(obj.matrixWorld).distanceToSquared(camera.position);
      const add = (material: Material, first = 0, length = total) => {
        if (cascade < 0 && this.mask && !wallSurfaces.has(material)) return;
        if (!material?.visible || (cascade < 0 && !material.colorWrite)) return;
        const start = Math.max(first, r.start);
        const count = Math.min(total, r.start + r.count, first + length) - start;
        if (count <= 0) return;
        const transparent = cascade < 0 && (material.transparent || kind >= Kind.Particle);
        const items = kind === Kind.Pencil && cascade < 0 ? this.lines : transparent ? this.translucent : this.solid;
        items.push({ mesh: obj, material, start, count, instances, kind, distance });
      };
      if (Array.isArray(obj.material)) {
        for (const group of g.groups) add(obj.material[group.materialIndex ?? 0], group.start, group.count);
      } else add(obj.material);
    };
    if (cascade === 2) {
      for (const player of this.players) player.traverseVisible(visit);
    } else if (cascade >= 3 && cascade < 6 && optimized('soldierCasters')) {
      // The three soldier cascades run one after another in a frame and look
      // for the same meshes. Walk the scene for them once, at the first.
      if (cascade === 3) {
        this.soldierMeshes.length = 0;
        scene.traverseVisible((obj) => { if (obj.layers.isEnabled(SOLDIER_LAYER)) this.soldierMeshes.push(obj); });
      }
      for (const obj of this.soldierMeshes) visit(obj);
    } else scene.traverseVisible(visit);
    if (cascade === -1) {
      this.solid.sort(opaqueFirst);
      this.translucent.sort(transparentLast);
      this.lines.sort(transparentLast);
    }
  }

  hasCasters() {
    return this.solid.length > 0;
  }

  // The common mesh layout binds one vec2 even in scenes without fish.
  private schoolBuffer() {
    return this.schools?.output ?? (this.emptySchools ??= buffer(this.device, 'Empty school lighting', 8, GPUBufferUsage.STORAGE));
  }

  // The pencil already uses all 16 sampled textures. Put the five RGBA
  // projections and the three side-light layers in one read-only buffer per model.
  // Prop batches use the same slot for all their roofs, in model order.
  private projectionBuffer(atlas?: THREE.DataArrayTexture | null) {
    if (!atlas) return this.schoolBuffer();
    let gpu = this.projections.get(atlas);
    if (!gpu) {
      const beds = atlas.image.data as Uint8Array<ArrayBuffer>;
      gpu = buffer(this.device, 'Moss and openings', beds.byteLength, GPUBufferUsage.STORAGE);
      this.device.queue.writeBuffer(gpu, 0, beds);
      this.projections.set(atlas, gpu);
    }
    return gpu;
  }

  private binding(item: Item, map: THREE.Texture | undefined) {
    const { mesh, material } = item;
    const bones = this.geometry.bones(mesh);
    // Wisps reuse the albedo and bump slots for the wash and directional brush.
    const wisp = item.kind === Kind.Wisp ? material.uniforms : undefined;
    const paint = wisp?.uBrush.value ?? map;
    const view = this.textures.view(paint);
    const sampler = this.textures.sampler(paint);
    const surface = charcoalSurfaces.get(material);
    const charcoal = surface !== undefined;
    const outpost = typeof surface === 'object';
    const pencil = item.kind === Kind.Pencil;
    const stroke = pencil ? this.textures.sampler(EDGE_UNIFORMS.strokeMap.value) : undefined;
    // Only baked facades use an alpha mask. Procedural walls reuse
    // that binding for the two height gradients on damaged concrete.
    const wall = wallSurfaces.get(material);
    const mask = this.textures.view(
      item.kind === Kind.Particle
        ? material.uniforms?.tBillows.value
        : pencil
          ? EDGE_UNIFORMS.strokeMap.value
          : (leafBrush.get(material) ?? material.alphaMap ?? (wall && material.normalMap ? rubbleReliefTexture() : undefined))
    );
    const bump = this.textures.view(wisp?.uBristles.value ?? (charcoal ? paper.value : material.normalMap));
    const projections = this.projectionBuffer(outpost ? surface.moss?.gardenMap.value : wall?.shelter.garden.atlas);
    const relief = this.textures.view(outpost ? material.normalMap : (wall || rebarSurfaces.has(material)) ? plasterTexture() : undefined);
    let cache = this.bindings.get(material);
    if (!cache) this.bindings.set(material, (cache = new WeakMap()));
    let binding = cache.get(bones);
    if (!binding) cache.set(bones, binding = new Binding());
    return binding.get(
      this.device,
      pencil ? this.pencilMaterial : this.material,
      { buffer: this.uniform, size: uniformStride },
      { buffer: bones },
      view,
      sampler,
      mask,
      // Outposts reuse the wall volume and plaster slots for pigment
      // and tangent-space relief. Keep the charcoal paper in its own slot.
      outpost ? this.outpostDabs : this.textures.shelter(wall?.shelter.texture),
      this.textures.view(charcoal ? brushTexture('wet') : item.kind === Kind.Plant ? brushTexture() : undefined),
      bump,
      this.wash,
      relief,
      stroke ?? this.textures.view((wall || outpost) ? stippleTexture() : undefined),
      { buffer: projections },
      ...(stroke ? [] : [{ buffer: this.schoolBuffer() }])
    );
  }

  private parameters(item: Item, cascade: number, map: THREE.Texture | undefined) {
    const { mesh, material, kind } = item;
    const d = this.values,
      at = this.cursor;
    this.cursor += uniformStride / 4;
    if (this.cursor > d.length) throw new Error('WebGPU draw list capacity exceeded');
    if (mesh instanceof THREE.SkinnedMesh) {
      scratch.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse).toArray(d, at);
      mesh.bindMatrix.toArray(d, at + 16);
    } else mesh.matrixWorld.toArray(d, at);
    (material.color ?? white).toArray(d, at + 32);
    d[at + 35] = material.opacity;
    d[at + 36] = kind;
    d[at + 37] = material.alphaTest;
    d[at + 38] = cascade;
    d[at + 39] = +(kind >= Kind.Particle || material instanceof THREE.MeshBasicMaterial || material instanceof THREE.LineBasicMaterial);
    const u = material.uniforms;
    // The first two material parameters are free on ordinary opaque meshes.
    d[at + 44] = material instanceof THREE.MeshStandardMaterial ? material.roughness : 1;
    d[at + 45] = material instanceof THREE.MeshStandardMaterial ? material.metalness : 0;
    d[at + 46] = +!!mesh.geometry.attributes.fishPaint;
    const school = mesh.geometry.attributes.school;
    if (school && this.schools) {
      const { light } = this.schools;
      d[at + 40] = school.getX(0) + school.getY(0) * light.width;
      d[at + 41] = school.getZ(0);
      d[at + 42] = +light.uniforms.fullFishMesh.value;
      d[at + 47] = school.getW(0);
    }
    if (kind === Kind.Streak && u) {
      u.uAir.value.toArray(d, at + 40);
      d[at + 43] = u.uLongest.value;
      d[at + 44] = u.uWidest.value;
      d[at + 45] = u.uBright.value;
      d[at + 46] = u.uAround.value;
      d[at + 47] = +u.uSmooth.value;
    } else if ((kind === Kind.Particle || kind === Kind.Bolt) && u) {
      d[at + 40] = u.uUnit.value;
      d[at + 41] = +(material.blending === THREE.AdditiveBlending);
    } else if (kind === Kind.Rain && u) {
      u.travel.value.toArray(d, at + 40);
      d[at + 43] = u.seconds.value;
      d[at + 44] = u.roofs.value;
    } else if (kind === Kind.Wisp && u) {
      d[at + 40] = u.uTime.value;
      d[at + 41] = u.uRange.value;
      d[at + 42] = u.uDistantOpacity.value;
      u.uShade.value.toArray(d, at + 16);
      u.uSun.value.toArray(d, at + 20);
      u.uSunDir.value.toArray(d, at + 24);
    } else if (kind === Kind.Plant) {
      centre.setFromMatrixScale(mesh.matrixWorld).toArray(d, at + 44);
    } else if (kind === Kind.Pencil) {
      const edge = EDGE_UNIFORMS;
      if (edge.debug.value) edge.debugColour.value.toArray(d, at + 32);
      d[at + 42] = edge.sketch.value;
      d[at + 43] = edge.wobble.value;
      d[at + 44] = edge.debug.value;
      d[at + 35] = edge.edgeOpacity.value;
      d[at + 40] = edge.width.value;
      d[at + 41] = edge.reach.value;
    }
    d[at + 51] = +!!material.alphaMap;
    const wall = wallSurfaces.get(material);
    d[at + 55] = wall ? 1 : rebarSurfaces.has(material) ? -1 : 0;
    const surface = charcoalSurfaces.get(material);
    const defines = material.defines ?? {};
    d[at + 56] = +(surface !== undefined);
    d[at + 57] = +(surface === 'hair');
    d[at + 58] = surface === 'portrait' ? 1 : typeof surface === 'string' && /^(skin|feet|face)$/.test(surface) ? 0.72 : 0;
    d[at + 59] = surface === 'metal' ? 1 : surface === 'prop' ? 2 : 0;
    if (typeof surface === 'object') {
      const finish = OUTPOST_FINISHES[surface.paint];
      d[at + 59] = 3;
      finish.tint.toArray(d, at + 40);
      d[at + 43] = finish.grey;
      d[at + 44] = finish.brush;
      d[at + 45] = +surface.edges;
      d[at + 47] = material.normalMap ? (material.normalScale?.x ?? 1) : 0;
    }
    d[at + 60] = 'CHARCOAL_WHALE' in defines ? 2 : +('CHARCOAL_WALRUS' in defines);
    d[at + 61] = +('CHARCOAL_PLAYER' in defines);
    d[at + 62] = +material.vertexColors;
    d[at + 63] = +!!map;
    if (wall) {
      wall.uv.toArray(d, at + 16);
      if (kind !== Kind.Pencil) d[at + 40] = material.normalMap ? (material.normalScale?.x ?? 1) : 0;
    }
    if (!map) {
      d[at + 48] = d[at + 53] = 1;
      d[at + 49] = d[at + 50] = d[at + 52] = d[at + 54] = 0;
    } else {
      if (map.matrixAutoUpdate) map.updateMatrix();
      const e = map.matrix.elements;
      d[at + 48] = e[0];
      d[at + 49] = e[3];
      d[at + 50] = e[6];
      d[at + 52] = e[1];
      d[at + 53] = e[4];
      d[at + 54] = e[7];
    }
    return at * 4;
  }

  visibility(depth: GPUTextureView, near: GPUTextureView, dist: GPUTextureView, sun: GPUTextureView) {
    const entries = [
      { binding: 0, resource: depth },
      { binding: 1, resource: near },
      { binding: 3, resource: dist },
    ];
    return {
      effects: this.device.createBindGroup({ layout: this.effectDepth, entries }),
      pencil: this.device.createBindGroup({
        layout: this.pencilDepth,
        entries: [...entries, { binding: 4, resource: sun }],
      }),
    };
  }

  drawLines(
    encoder: GPUCommandEncoder,
    view: GPUTextureView,
    pencilDepth: GPUTextureView,
    frame: GPUBindGroup,
    lighting: GPUBindGroup,
    depth: GPUBindGroup
  ) {
    if (!this.lines.length || this.mask) return;
    const pass = encoder.beginRenderPass({
      label: 'Building edges',
      depthStencilAttachment: { view: pencilDepth, depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setBindGroup(0, frame);
    pass.setBindGroup(2, lighting);
    pass.setBindGroup(3, depth);
    this.draw(pass, false, -1, this.lines, true);
    this.draw(pass, false, -1, this.lines);
    pass.end();
  }

  drawWorld(pass: GPURenderPassEncoder) {
    // Resolve building visibility in the same multisampled depth attachment.
    // Keep the original order for colour, including coplanar surfaces.
    this.buildings.length = 0;
    for (const item of this.solid) {
      if (item.kind === Kind.Solid && item.mesh.geometry.attributes.fade) this.buildings.push(item);
    }
    this.draw(pass, false, -1, this.buildings, true);
    this.draw(pass);
  }

  draw(
    pass: GPURenderPassEncoder,
    transparent = false,
    cascade = -1,
    items = transparent ? this.translucent : this.solid,
    depthOnly = false
  ) {
    let previous: GPURenderPipeline | undefined;
    for (const item of items) {
      const { mesh, material, kind, instances, count, start } = item;
      const g = mesh.geometry;
      const cull =
        material.side === THREE.DoubleSide || kind >= Kind.Plant
          ? 'none'
          : (material.side === THREE.BackSide) !== mesh.matrixWorld.determinant() < 0
            ? 'front'
            : 'back';
      let pipeline: GPURenderPipeline;
      if (kind === Kind.Pencil && cascade < 0) pipeline = this.pipeline('back', depthOnly ? 'pencilDepth' : 'pencilColour');
      else if (kind === Kind.Bolt && cascade < 0) pipeline = this.pipeline('none', 'boltColour');
      else if (kind === Kind.Sight && cascade < 0) pipeline = this.pipeline('none', 'sightColour');
      else if (cascade < 0) {
        const entry = depthOnly
          ? 'buildingDepth'
          : !transparent
            ? 'meshColour'
            : kind === Kind.Particle
              ? 'particleColour'
              : 'effectColour';
        const shading = entry === 'meshColour' && optimized('shaderClasses') ? shadingOf(material, kind) : Shading.Any;
        pipeline = this.pipeline(cull, entry, transparent && material.blending === THREE.AdditiveBlending,
          mesh instanceof THREE.LineSegments, shading);
      } else {
        // Three reverses the default side when generating directional
        // shadows. The static city and actor cameras render depth directly.
        // Actors cast both sides, save a closed skin that brings its own
        // back-face caster to keep self-shadow off its lit side.
        const side =
          cascade >= 2
            ? cascade < 6 && !(material.side === THREE.BackSide && material.allowOverride === false)
              ? THREE.DoubleSide
              : material.side
            : (material.shadowSide ??
              (material.side === THREE.FrontSide
                ? THREE.BackSide
                : material.side === THREE.BackSide
                  ? THREE.FrontSide
                  : THREE.DoubleSide));
        const mode =
          side === THREE.DoubleSide
            ? 'none'
            : (side === THREE.BackSide) !== mesh.matrixWorld.determinant() < 0
              ? 'front'
              : 'back';
        pipeline = this.shadow(mode, material.alphaTest > 0 && (cascade < 2 || cascade === 6));
      }
      if (previous !== pipeline) pass.setPipeline(pipeline);
      previous = pipeline;
      const map = material.map;
      item.offset ??= this.parameters(item, cascade, map);
      pass.setBindGroup(1, this.binding(item, map), [item.offset]);
      pass.setVertexBuffer(0, this.geometry.vertex(g));
      pass.setVertexBuffer(1, this.geometry.instance(mesh, instances, kind));
      const ranges = mesh.frustumCulled && instanceRanges.get(mesh);
      if (g.index) {
        pass.setIndexBuffer(this.geometry.index(g.index), g.index.array instanceof Uint32Array ? 'uint32' : 'uint16');
        if (!ranges) pass.drawIndexed(count, instances, start);
        else for (let i = 0; i < ranges.length; i += 2) pass.drawIndexed(count, ranges[i + 1], start, 0, ranges[i]);
      } else if (ranges) {
        for (let i = 0; i < ranges.length; i += 2) pass.draw(count, ranges[i + 1], start, ranges[i]);
      } else pass.draw(count, instances, start);
    }
  }
}
