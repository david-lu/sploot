import { MAX_LAYER_PARTS, MeshLayer, type MeshGeometry, type Layer, type WebGPULayerDrawContext } from '../layers';
import type { FrameParams } from '../renderer';
import { Pseudo } from './pseudo';
import { Textures } from './textures';
import { blend, depthStencil, type Pipeline, type Target, type Uniforms } from './pipeline';

/** Immutable geometry is cached by key. Only the pose and changed contours
 * need to be streamed when a skinned layer moves. */
export interface WebGPUModel {
  key: object;
  attributes: (Float32Array | Uint16Array)[];
  indices: Uint32Array;
  parts: { start: number; count: number }[];
  joints: Float32Array;
  textures: { image: ImageBitmap; cutoff: number; soft?: number }[];
  grade: Uint8Array | null;
  uniforms: Uniforms;
  lines?: {
    contours: { version: number; verts: Float32Array; index: Uint32Array; vertCount: number; indexCount: number };
    uniforms: Uniforms;
    folds: boolean;
  };
  shadowSize: number;
  pseudo?: {
    samples: Float32Array;
    bones: Uint16Array;
    weights: Float32Array;
    passes: (Uniforms & { uCount: number })[];
  };
}

const skin: GPUVertexBufferLayout[] = (
  [
    'float32x3',
    'float32x3',
    'float32x3',
    'uint16x4',
    'float32x4',
    'float32x2',
    'float32',
    'float32',
  ] as GPUVertexFormat[]
).map((format, shaderLocation) => ({
  arrayStride: [12, 12, 12, 8, 16, 8, 4, 4][shaderLocation],
  attributes: [{ shaderLocation, format, offset: 0 }],
}));
const sizes = [3, 3, 3, 3, 3, 2, 1, 3, 4, 1];
const ribbon: GPUVertexBufferLayout[] = [
  {
    arrayStride: 104,
    attributes: sizes.map((n, shaderLocation) => ({
      shaderLocation,
      format: ('float32' + (n > 1 ? 'x' + n : '')) as GPUVertexFormat,
      offset: sizes.slice(0, shaderLocation).reduce((s, n) => s + n * 4, 0),
    })),
  },
];
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
type LayerStrokes = { draw?: (pass: GPURenderPassEncoder) => void };
type Part = { depth: number; draw(pass: GPURenderPassEncoder): void };

class Geometry {
  pseudo?: Pseudo;
  private vertices: GPUBuffer[];
  private indices: GPUBuffer;
  private textures: Textures;
  private joints: GPUTexture;
  private grade?: Uint8Array;
  private contours?: { v: GPUBuffer; i: GPUBuffer; version: number };
  readonly key: object;

  constructor(
    private d: GPUDevice,
    m: WebGPUModel
  ) {
    this.key = m.key;
    this.vertices = m.attributes.map((a) => this.upload(a));
    this.indices = this.upload(m.indices, true);
    const t = (this.textures = new Textures(d, () => {}, false));
    this.joints = t.put('uJoints', m.joints.length / 4, 1, 'rgba32float');
    const maps = m.textures;
    if (maps.length) {
      const size = Math.min(1024, Math.max(...maps.map(({ image: i }) => Math.max(i.width, i.height))));
      t.images('uTextures', size, size, maps.length, (ctx, i) => {
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(maps[i].image, 0, 0, size, size);
        return { source: ctx.canvas };
      });
    } else t.views.uTextures = t.views.uMasks;
  }

  private upload(a: Float32Array | Uint32Array | Uint16Array, index = false, b?: GPUBuffer) {
    if (!b || b.size < a.byteLength) {
      b?.destroy();
      b = this.d.createBuffer({
        size: a.byteLength,
        usage: (index ? GPUBufferUsage.INDEX : GPUBufferUsage.VERTEX) | GPUBufferUsage.COPY_DST,
      });
    }
    this.d.queue.writeBuffer(
      b,
      0,
      a as Uint16Array<ArrayBuffer> | Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>
    );
    return b;
  }

  setup(m: WebGPUModel) {
    const t = this.textures;
    this.d.queue.writeTexture({ texture: this.joints }, m.joints as Float32Array<ArrayBuffer>, {}, [
      this.joints.width,
      1,
    ]);
    if (m.grade && m.grade !== this.grade) {
      const size = Math.round(Math.cbrt(m.grade.length / 4));
      t.write('uLut', size, size, 'rgba8unorm', m.grade, size);
      this.grade = m.grade;
    }
    t.views.uGrade = t.views.uLut;
    return {
      res: t.views,
      values: {
        ...m.uniforms,
        uCutoff: m.textures.map((t) => t.cutoff),
        uSoft: m.textures.map((t) => t.soft ?? 0),
        uHasTex: +!!m.textures.length,
        uGradeSize: m.grade ? Math.round(Math.cbrt(m.grade.length / 4)) : 0,
      },
    };
  }

  bind(pass: GPURenderPassEncoder) {
    this.vertices.forEach((v, i) => pass.setVertexBuffer(i, v));
    pass.setIndexBuffer(this.indices, 'uint32');
  }

  lines(p: Pipeline, t: Target, edges: Target, l: NonNullable<WebGPUModel['lines']>, values: Uniforms) {
    const res = { ...this.textures.views, uEdges: edges.view };
    const u = { ...values, ...l.uniforms };
    const c = l.contours;
    const pass = p.pass([t], false);
    if (l.folds) {
      p.render('fold', [t.tex.format], u, res)(pass);
      pass.draw(3);
    }
    if (c.indexCount) {
      if (this.contours?.version !== c.version) {
        this.contours = {
          version: c.version,
          v: this.upload(c.verts.subarray(0, c.vertCount * 26), false, this.contours?.v),
          i: this.upload(c.index.subarray(0, c.indexCount), true, this.contours?.i),
        };
      }
      p.render('ribbon', [t.tex.format], u, res, 'over', undefined, ribbon)(pass);
      pass.setVertexBuffer(0, this.contours.v);
      pass.setIndexBuffer(this.contours.i, 'uint32');
      pass.drawIndexed(c.indexCount);
    }
    pass.end();
  }

  dispose() {
    for (const v of this.vertices) v.destroy();
    this.indices.destroy();
    this.pseudo?.dispose();
    this.contours?.i.destroy();
    this.contours?.v.destroy();
    this.textures.dispose();
  }
}

class Mesh {
  private buffers: GPUBuffer[];
  constructor(d: GPUDevice, g: MeshGeometry) {
    const colors =
      g.colors instanceof Float32Array ? g.colors : Float32Array.from(g.positions, (_, i) => g.colors[i % 3]);
    this.buffers = [g.positions, g.normals, colors, new Uint32Array(g.indices)].map((a, i) => {
      const b = d.createBuffer({
        size: a.byteLength,
        usage: i === 3 ? GPUBufferUsage.INDEX : GPUBufferUsage.VERTEX,
        mappedAtCreation: true,
      });
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
      b.unmap();
      return b;
    });
  }
  draw(pass: GPURenderPassEncoder) {
    const [pos, norm, col, index] = this.buffers;
    pass.setVertexBuffer(0, pos);
    pass.setVertexBuffer(1, norm);
    pass.setVertexBuffer(2, col);
    pass.setIndexBuffer(index, 'uint32');
    pass.drawIndexed(index.size / 4);
  }
  dispose() {
    for (const b of this.buffers) b.destroy();
  }
}

function partDepths(layer: Layer, view: Float32Array, limit: number) {
  const c = layer.centers(),
    near = layer.nearer?.();
  const length = Math.min(Math.floor(c.length / 3), limit);
  return Array.from(
    { length },
    (_, i) => -view[2] * c[3 * i] - view[6] * c[3 * i + 1] - view[10] * c[3 * i + 2] - view[14] - (near?.[i] ?? 0)
  );
}

export class Models {
  private warned = new WeakSet<Layer>();
  private meshes = new Map<MeshGeometry, Mesh>();
  private cache = new Map<Layer, Geometry>();
  private customSets = new Map<Layer, Pseudo>();
  constructor(private device: GPUDevice) {}
  prepare(p: Pipeline, layers: Layer[], f: FrameParams, ftb: boolean, ranks: Float32Array, fast: boolean) {
    const sets = new Map<Pseudo, LayerStrokes>();
    const parts: Part[] = [];
    const unplaced: LayerStrokes[] = [];
    const used = new Set<MeshGeometry>();
    const { width: w, height: h, view: v } = f;
    const mode = ftb ? 'under' : 'over';
    let depth: Target | undefined, shadow: GPUTextureView | undefined;
    for (const [layer, g] of this.cache)
      if (!layers.includes(layer)) {
        g.dispose();
        this.cache.delete(layer);
      }
    for (const [layer, set] of this.customSets)
      if (!layers.includes(layer)) {
        set.dispose();
        this.customSets.delete(layer);
      }
    for (const [id, layer] of layers.entries()) {
      if (layer.visible === false || parts.length >= MAX_LAYER_PARTS) continue;
      if (layer.drawWebGPU || layer.splatsWebGPU || layer.overWebGPU) {
        const own: LayerStrokes = {};
        const depths = partDepths(layer, v, MAX_LAYER_PARTS - parts.length);
        try {
          const packed = layer.splatsWebGPU?.({
            device: this.device,
            encoder: p.encoder,
            ranks,
            view: v,
            proj: f.proj,
            width: w,
            height: h,
            boil: f.boil?.step ?? null,
          });
          if (packed && packed.count > 0) {
            let set = this.customSets.get(layer);
            if (!set) this.customSets.set(layer, (set = new Pseudo(this.device)));
            set.use(p, f, packed, fast);
            sets.set(set, own);
            if (!depths.length) unplaced.push(own);
          }
        } catch (error) {
          console.error('sploot: a WebGPU layer failed to make its splats', error);
        }
        if (!depths.length) continue;
        const nearest = depths.indexOf(Math.min(...depths));
        const clear = !depth;
        depth ??= p.target('layer depth', w, h, 'depth24plus');
        const pre = p.pass([], false, depth, clear);
        const draw = (encoder: GPURenderPassEncoder, pass: WebGPULayerDrawContext['pass'], part: number) => {
          const ctx: WebGPULayerDrawContext = {
            device: this.device,
            encoder,
            pass,
            frontToBack: ftb,
            width: w,
            height: h,
            view: v,
            proj: f.proj,
            boil: f.boil?.step ?? null,
            depthStencil: depthStencil(pass === 'depth' ? 'write' : 'mesh'),
            targets: pass === 'depth' ? [] : [{ format: 'rgba16float', blend: blend(mode) }],
          };
          encoder.setViewport(0, 0, w, h, 0.5, 1);
          try {
            if (pass === 'over') layer.overWebGPU?.(ctx);
            else if (pass === 'depth' && layer.drawDepthWebGPU) layer.drawDepthWebGPU(depths.length, ctx);
            else layer.drawWebGPU?.(part, ctx);
          } catch (error) {
            console.error('sploot: a WebGPU layer failed to draw', error);
          } finally {
            encoder.setViewport(0, 0, w, h, 0, 1);
            encoder.setScissorRect(0, 0, w, h);
          }
        };
        depths.forEach((z, i) => {
          if (!layer.drawDepthWebGPU || i === 0) draw(pre, 'depth', i);
          const overlay = i === nearest && layer.overWebGPU;
          parts.push({
            depth: z,
            draw(pass) {
              if (overlay && ftb) draw(pass, 'over', i);
              if (i === nearest && ftb) own.draw?.(pass);
              if (layer.drawWebGPU) draw(pass, 'color', i);
              if (i === nearest && !ftb) own.draw?.(pass);
              if (overlay && !ftb) draw(pass, 'over', i);
            },
          });
        });
        pre.end();
        continue;
      }
      if (layer instanceof MeshLayer) {
        const clear = !depth;
        depth ??= p.target('layer depth', w, h, 'depth24plus');
        const pass = p.pass([], false, depth, clear);
        pass.setViewport(0, 0, w, h, 0.5, 1);
        const c = layer.centers();
        const norm = Math.hypot(...layer.light) || 1;
        const uLight = layer.light.map((x) => x / norm);
        for (const [i, m] of layer.meshes.entries()) {
          if (!m.visible || !m.geometry.indices.length || parts.length === MAX_LAYER_PARTS) continue;
          const g = m.geometry;
          used.add(g);
          let mesh = this.meshes.get(g);
          if (!mesh) this.meshes.set(g, (mesh = new Mesh(this.device, g)));
          const values = { uModel: m.matrix, uView: f.view, uProj: f.proj, uLight, uAmbient: layer.ambient };
          p.render('mesh', [], values, {}, undefined, 'write', skin.slice(0, 3))(pass);
          mesh.draw(pass);
          const bind = p.render('mesh', ['rgba16float'], values, {}, mode, 'mesh', skin.slice(0, 3));
          const z = -v[2] * c[3 * i] - v[6] * c[3 * i + 1] - v[10] * c[3 * i + 2] - v[14];
          parts.push({
            depth: z,
            draw(pass) {
              pass.setViewport(0, 0, w, h, 0.5, 1);
              bind(pass);
              mesh.draw(pass);
              pass.setViewport(0, 0, w, h, 0, 1);
            },
          });
        }
        pass.end();
        continue;
      }
      if (!layer.webgpu) {
        if (!this.warned.has(layer)) {
          this.warned.add(layer);
          console.warn('sploot: skipping a WebGL-only layer. Implement Layer.drawWebGPU or select WebGL2.', layer);
        }
        continue;
      }
      const m = layer.webgpu(f);
      if (!m) continue;
      let geo = this.cache.get(layer);
      if (!geo || geo.key !== m.key) {
        geo?.dispose();
        this.cache.set(layer, (geo = new Geometry(this.device, m)));
      }
      const { values, res } = geo.setup(m);
      const list = m.parts.slice(0, MAX_LAYER_PARTS - parts.length);
      const count = list.reduce((n, x) => n + x.count, 0);
      if (!count) continue;
      if (f.castShadow && !f.castShadow.map && m.shadowSize) {
        const size = m.shadowSize;
        const color = p.target(
            'shadow map',
            size,
            size,
            this.device.features.has('float32-filterable') ? 'r32float' : 'r16float'
          ),
          z = p.target('shadow depth', size, size, 'depth24plus');
        const pass = p.pass([color], false, z, true, true);
        p.render(
          'shadow',
          [color.tex.format],
          { ...values, uView: identity, uProj: f.castShadow.matrix },
          res,
          undefined,
          'write',
          skin
        )(pass);
        geo.bind(pass);
        pass.drawIndexed(count);
        pass.end();
        shadow = color.view;
      }
      const edges = p.target('edges' + id, w, h, 'rgba32float');
      const clear = !depth;
      depth ??= p.target('layer depth', w, h, 'depth24plus');
      const pass = p.pass([edges], false, depth, clear);
      pass.setViewport(0, 0, w, h, 0.5, 1);
      p.render('skin', [edges.tex.format], { ...values, uEdgePass: 1 }, res, undefined, 'write', skin)(pass);
      geo.bind(pass);
      pass.drawIndexed(count);
      pass.end();
      const bind = p.render('skin', ['rgba16float'], values, res, mode, 'mesh', skin);
      const depths = partDepths(layer, v, list.length);
      const nearest = depths.indexOf(Math.min(...depths));
      const own: LayerStrokes = {};
      if (m.pseudo) {
        const set = (geo.pseudo ??= new Pseudo(this.device, m.pseudo));
        set.generate(p, f, m.pseudo, values, { ...res, uEdges: edges.view }, ranks, fast);
        sets.set(set, own);
      }
      let overlay: ((pass: GPURenderPassEncoder) => void) | undefined;
      if (m.lines) {
        const lines = p.target('lines' + id, w, h, 'rgba8unorm');
        geo.lines(p, lines, edges, m.lines, values);
        overlay = p.render('blit', ['rgba16float'], {}, { image: lines.view }, mode, 'mesh');
      }
      list.forEach(({ start, count }, i) =>
        parts.push({
          depth: depths[i],
          draw(pass) {
            if (overlay && i === nearest && ftb) {
              overlay(pass);
              pass.draw(3);
            }
            if (i === nearest && ftb) own.draw?.(pass);
            pass.setViewport(0, 0, w, h, 0.5, 1);
            bind(pass);
            geo.bind(pass);
            pass.drawIndexed(count, 1, start);
            pass.setViewport(0, 0, w, h, 0, 1);
            if (i === nearest && !ftb) own.draw?.(pass);
            if (overlay && i === nearest && !ftb) {
              overlay(pass);
              pass.draw(3);
            }
          },
        })
      );
    }
    for (const [g, m] of this.meshes)
      if (!used.has(g)) {
        m.dispose();
        this.meshes.delete(g);
      }
    parts.sort((a, b) => (ftb ? a.depth - b.depth : b.depth - a.depth));
    return { parts, depth, shadow, sets, unplaced };
  }
  dispose() {
    for (const g of this.cache.values()) g.dispose();
    for (const m of this.meshes.values()) m.dispose();
    for (const set of this.customSets.values()) set.dispose();
    this.customSets.clear();
    this.cache.clear();
    this.meshes.clear();
  }
}
