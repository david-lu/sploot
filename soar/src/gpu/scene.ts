import * as THREE from 'three';
import { EDGE_LAYER, SEE_THROUGH_LAYER } from '../takram';
import { SOLDIER_LAYER } from '../actorShadows';
import { EDGE_UNIFORMS, wallSurfaces } from '../city';
import { bind, buffer } from './device';
import { Geometry, Kind, kindOf, layouts } from './geometry';
import { Textures } from './textures';

const uniformStride = 256;
type Material = THREE.Material & {
  color?: THREE.Color;
  map?: THREE.Texture;
  alphaMap?: THREE.Texture;
  normalMap?: THREE.Texture;
  normalScale?: THREE.Vector2;
  uniforms?: Record<string, THREE.IUniform>;
};
interface Binding {
  group: GPUBindGroup;
  view: GPUTextureView;
  mask: GPUTextureView;
  bump: GPUTextureView;
  sampler: GPUSampler;
}
interface Item {
  mesh: THREE.Mesh;
  material: Material;
  start: number;
  count: number;
  instances: number;
  kind: Kind;
  distance: number;
}
const scratch = new THREE.Matrix4();
const centre = new THREE.Vector3();
const white = new THREE.Color();
const opaqueFirst = (a: Item, b: Item) => a.mesh.renderOrder - b.mesh.renderOrder || a.distance - b.distance;
const transparentLast = (a: Item, b: Item) => a.mesh.renderOrder - b.mesh.renderOrder || b.distance - a.distance;

export class SceneDraw {
  private readonly geometry: Geometry;
  private readonly textures: Textures;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly shadow: GPURenderPipeline;
  private readonly layout: GPUPipelineLayout;
  private readonly material: GPUBindGroupLayout;
  private readonly frustum = new THREE.Frustum();
  private readonly solid: Item[] = [];
  private readonly translucent: Item[] = [];
  private readonly uniform: GPUBuffer;
  private readonly values = new Float32Array((4096 * uniformStride) / 4);
  private bindings = new WeakMap<THREE.Material, WeakMap<GPUBuffer, Binding>>();
  private cursor = 0;
  mask = false;
  private players: THREE.Object3D[] = [];

  constructor(
    private device: GPUDevice,
    private module: GPUShaderModule,
    frame: GPUBindGroupLayout,
    world: GPUBindGroupLayout,
    fog: GPUBindGroupLayout
  ) {
    this.geometry = new Geometry(device);
    this.textures = new Textures(device);
    this.uniform = buffer(device, 'Draw parameters', this.values.byteLength, GPUBufferUsage.UNIFORM);
    const vertex = GPUShaderStage.VERTEX,
      fragment = GPUShaderStage.FRAGMENT;
    this.material = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: vertex | fragment, buffer: { hasDynamicOffset: true } },
        { binding: 1, visibility: vertex, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: fragment, texture: {} },
        { binding: 3, visibility: fragment, sampler: {} },
        { binding: 4, visibility: fragment, texture: {} },
        { binding: 5, visibility: fragment, texture: { viewDimension: '3d' } },
        { binding: 6, visibility: fragment, texture: {} },
        { binding: 7, visibility: fragment, texture: {} },
      ],
    });
    this.shadow = device.createRenderPipeline({
      label: 'Cast shadow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame, this.material] }),
      vertex: { module, entryPoint: 'depthVertex', buffers: layouts },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 1,
        depthBiasSlopeScale: 1.2,
      },
    });
    this.layout = device.createPipelineLayout({ bindGroupLayouts: [frame, this.material, world, fog] });
    // Warm the common variants before the first combat encounter.
    this.pipeline('back', false, false);
    this.pipeline('none', false, false);
    this.pipeline('none', true, false);
    this.pipeline('none', true, true);
  }

  private pipeline(cullMode: GPUCullMode, transparent: boolean, additive: boolean) {
    const key = cullMode + (additive ? '+' : transparent ? 'a' : '');
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      const blend: GPUBlendState | undefined = transparent
        ? {
            color: { srcFactor: 'src-alpha', dstFactor: additive ? 'one' : 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          }
        : undefined;
      const module = this.module;
      pipeline = this.device.createRenderPipeline({
        label: 'World ' + key,
        layout: this.layout,
        vertex: { module, entryPoint: 'meshVertex', buffers: layouts },
        fragment: {
          module,
          entryPoint: 'meshColour',
          constants: { translucent: +transparent },
          targets: [{ format: 'rgba16float', blend }],
        },
        primitive: { cullMode },
        multisample: { count: 4 },
        depthStencil: { format: 'depth32float', depthWriteEnabled: !transparent, depthCompare: 'greater-equal' },
      });
      this.pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  prepare(roots: readonly THREE.Object3D[]) {
    for (const root of roots)
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.geometry.attributes.position) return;
        this.geometry.vertex(obj.geometry);
        if (obj.geometry.index) this.geometry.index(obj.geometry.index);
        const materials: Material[] = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const material of materials) {
          this.textures.view(material.map);
          this.textures.view(material.alphaMap);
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
    this.solid.length = this.translucent.length = 0;
    const visit = (obj: THREE.Object3D) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (cascade === -1) {
        if (!(obj.layers.test(camera.layers) || obj.layers.isEnabled(SEE_THROUGH_LAYER) || obj.layers.isEnabled(EDGE_LAYER)))
          return;
      } else if (cascade === 2) {
        if (!obj.layers.isEnabled(SOLDIER_LAYER) && !obj.layers.isEnabled(0)) return;
      } else if (!obj.castShadow || !obj.layers.test(camera.layers)) return;
      // City shadow meshes fill their instance list inside intersectsFrustum.
      if (obj.frustumCulled && !obj.intersectsFrustum(this.frustum)) return;
      const g = obj.geometry as THREE.BufferGeometry;
      if (!g.attributes.position) return;
      const instances =
        obj instanceof THREE.InstancedMesh ? obj.count : g instanceof THREE.InstancedBufferGeometry ? g.instanceCount : 1;
      if (!Number.isFinite(instances) || !instances) return;
      const total = g.index?.count ?? g.attributes.position.count;
      const r = g.drawRange;
      const kind = kindOf(obj);
      const distance = centre.setFromMatrixPosition(obj.matrixWorld).distanceToSquared(camera.position);
      const add = (material: Material, first = 0, length = total) => {
        if (this.mask && !wallSurfaces.has(material)) return;
        if (!material?.visible || (cascade < 0 && !material.colorWrite)) return;
        const start = Math.max(first, r.start);
        const count = Math.min(total, r.start + r.count, first + length) - start;
        if (count <= 0) return;
        const transparent = cascade < 0 && (material.transparent || kind >= Kind.Particle);
        (transparent ? this.translucent : this.solid).push({ mesh: obj, material, start, count, instances, kind, distance });
      };
      if (Array.isArray(obj.material)) {
        for (const group of g.groups) add(obj.material[group.materialIndex ?? 0], group.start, group.count);
      } else add(obj.material);
    };
    if (cascade === 2) {
      for (const player of this.players) player.traverseVisible(visit);
      scene.traverseVisible((obj) => {
        if (obj.layers.isEnabled(SOLDIER_LAYER)) visit(obj);
      });
    } else scene.traverseVisible(visit);
    if (cascade === -1) {
      this.solid.sort(opaqueFirst);
      this.translucent.sort(transparentLast);
    }
  }

  private binding(item: Item, map: THREE.Texture | undefined) {
    const { mesh, material } = item;
    const bones = this.geometry.bones(mesh);
    const view = this.textures.view(map);
    const sampler = this.textures.sampler(map);
    const mask = this.textures.view(material.alphaMap);
    const bump = this.textures.view(material.normalMap);
    let cache = this.bindings.get(material);
    if (!cache) this.bindings.set(material, (cache = new WeakMap()));
    const old = cache.get(bones);
    if (old && old.view === view && old.mask === mask && old.bump === bump && old.sampler === sampler) return old.group;
    const wall = wallSurfaces.get(material);
    const group = bind(
      this.device,
      this.material,
      { buffer: this.uniform, size: uniformStride },
      { buffer: bones },
      view,
      sampler,
      mask,
      this.textures.shelter(wall?.shelter.texture),
      this.textures.view(wall?.shelter.garden.map),
      bump
    );
    cache.set(bones, { group, view, sampler, mask, bump });
    return group;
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
    d[at + 39] = +(kind >= Kind.Particle || material instanceof THREE.MeshBasicMaterial);
    const u = material.uniforms;
    d[at + 46] = +!!mesh.geometry.attributes.fishPaint;
    d[at + 47] = mesh.geometry.attributes.school?.getW(0) ?? 0;
    if (kind === Kind.Streak && u) {
      u.uAir.value.toArray(d, at + 40);
      d[at + 43] = u.uLongest.value;
      d[at + 44] = u.uWidest.value;
      d[at + 45] = u.uBright.value;
    } else if (kind === Kind.Rain && u) {
      u.travel.value.toArray(d, at + 40);
      d[at + 43] = u.seconds.value;
    } else if (kind === Kind.Wisp && u) {
      d[at + 40] = u.uTime.value;
      d[at + 41] = u.uRange.value;
      d[at + 42] = u.uDistantOpacity.value;
    } else if (kind === Kind.Plant) {
      centre.setFromMatrixScale(mesh.matrixWorld).toArray(d, at + 44);
    } else if (kind === Kind.Pencil) {
      const edge = EDGE_UNIFORMS;
      if (edge.debug.value) edge.debugColour.value.toArray(d, at + 32);
      else d[at + 32] = d[at + 33] = d[at + 34] = 0;
      d[at + 35] = edge.edgeOpacity.value;
      d[at + 40] = edge.width.value;
      d[at + 41] = edge.reach.value;
    }
    d[at + 51] = +!!material.alphaMap;
    const wall = wallSurfaces.get(material);
    d[at + 55] = +!!wall;
    if (wall) {
      wall.uv.toArray(d, at + 16);
      d[at + 40] = material.normalMap ? (material.normalScale?.x ?? 1) : 0;
    }
    if (map) {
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

  draw(pass: GPURenderPassEncoder, transparent = false, cascade = -1) {
    let previous: GPURenderPipeline | undefined;
    for (const item of transparent ? this.translucent : this.solid) {
      const { mesh, material, kind, instances, count, start } = item;
      const g = mesh.geometry;
      const cull =
        material.side === THREE.DoubleSide || kind >= Kind.Plant
          ? 'none'
          : (material.side === THREE.BackSide) !== mesh.matrixWorld.determinant() < 0
            ? 'front'
            : 'back';
      const pipeline =
        cascade >= 0 ? this.shadow : this.pipeline(cull, transparent, material.blending === THREE.AdditiveBlending);
      if (previous !== pipeline) pass.setPipeline(pipeline);
      previous = pipeline;
      const map = kind === Kind.Pencil ? undefined : material.map;
      pass.setBindGroup(1, this.binding(item, map), [this.parameters(item, cascade, map)]);
      pass.setVertexBuffer(0, this.geometry.vertex(g));
      pass.setVertexBuffer(1, this.geometry.instance(mesh, instances, kind));
      if (g.index) {
        pass.setIndexBuffer(this.geometry.index(g.index), g.index.array instanceof Uint32Array ? 'uint32' : 'uint16');
        pass.drawIndexed(count, instances, start);
      } else pass.draw(count, instances, start);
    }
  }
}
