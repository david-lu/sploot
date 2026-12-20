import type { PackedSplats } from '../pack';
import type { Layer } from '../layers';
import { rankTable, strokeFeatures, type FrameParams } from '../renderer';
import type { BrushSettings } from '../types';
import type { SkyImage } from '../sky';
import { brushTips, type BrushTips } from '../brushes/packing';
import layout from '../brushes/layout.json';
import { RadixSort, type SortLayers } from './radix';
import { Pipeline, type Bindings, type Target, type Uniforms } from './pipeline';
import { Compact } from './compact';
import { Draws } from './draws';
import { Textures } from './textures';
import { common, projection, surface, fillGaps } from './frame';
import { WebGPUTimer } from './timer';
import { Models } from './models';

const families = { ...layout.long.families, ...layout.round.families };
const brushSet = [families.oil, families.sweep, families.dry, families.dab, families.splatter].flat();
const pencilSet = [layout.pencil.families.line, layout.pencil.families.scratch].flat();

export class WebGPURenderer {
  readonly context: GPUCanvasContext;
  readonly maxSplats: number;
  readonly maxSkyWidth = 4096;
  readonly timer: WebGPUTimer;
  frontToBack = true;
  gaussiansFrontToBack = true;
  slimVaryings = false;
  textureDerivatives = true;
  jitterByColour = false;
  countStrokes = false;
  strokesDrawn: number | null = null;
  layers: Layer[] = [];
  onChange?: () => void;
  /** Run before presentation. Return a replacement to keep overlays out of the fade history. */
  onFrame?: (p: Pipeline, frame: FrameParams, image: Target) => Target | undefined;
  sortLayered = false;
  private readonly p: Pipeline;
  private readonly textures: Textures;
  private readonly draws: Draws;
  private readonly models: Models;
  private detail = false;
  private sort: RadixSort | null = null;
  private compact?: Compact;
  private counted = 0;
  private lastCount = -Infinity;
  private counting = false;
  private pending: { view: Float32Array; layers: SortLayers } | null = null;
  private ranks: Float32Array = new Float32Array(0);
  private count = 0;
  private drawCount = 0;
  private seen = false;
  private swap = 0;
  private frame = 0;

  constructor(
    canvas: HTMLCanvasElement,
    readonly device: GPUDevice,
    readonly fast: boolean
  ) {
    const context = canvas.getContext('webgpu');
    if (!context) throw Error('sploot: no WebGPU canvas');
    this.context = context;
    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'premultiplied' });
    this.maxSplats = Math.min(
      device.limits.maxTextureDimension2D * 1024,
      Math.floor(device.limits.maxStorageBufferBindingSize / 8)
    );
    this.timer = new WebGPUTimer(device);
    this.p = new Pipeline(device, this.timer);
    this.textures = new Textures(device, () => this.onChange?.());
    this.draws = new Draws(device, this.timer);
    this.models = new Models(device);
  }

  prepareBrush(brush: BrushSettings) {
    return this.textures.ready(brushTips(brush).urls);
  }
  setSky(s: SkyImage | null) {
    this.textures.sky(s);
  }
  setGradeLUT(lut: Uint8Array | null, size = 33) {
    if (lut) this.textures.write('uLut', size, size, 'rgba8unorm', lut, size);
    this.textures.lutSize = lut ? size : 0;
  }
  setDetailSplats(ids: Uint16Array | null) {
    this.detail = !!ids;
    this.textures.detail('uDetail', ids);
  }
  setDetailWeights(w: Float32Array) {
    this.textures.detail('uDetailW', w);
  }
  setSplats(packed: PackedSplats, count: number, back?: Uint8Array | null) {
    this.sort?.dispose();
    this.compact?.dispose();
    this.compact = undefined;
    this.sort = null;
    this.pending = null;
    this.count = this.drawCount = count;
    this.ranks = rankTable(packed.data, count);
    this.seen = false;
    this.strokesDrawn = null;
    if (back) for (let i = 0; i < count; i++) if (back[i]) packed.data[i * 8 + 7] |= 0x8000;
    const t = this.textures;
    const splats = t.write('uSplats', packed.width, packed.height, 'rgba32uint', packed.data);
    if (!count) return;
    const h = Math.ceil(count / 1024);
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    for (const key of ['uStroke0', 'uStroke1', 'old', 'new'])
      t.put(key, 1024, h, key.startsWith('u') ? 'rgba32uint' : 'rg32uint', 1, 1, '2d', usage);
    this.sort = new RadixSort(this.device, count, splats.createView(), this.fast);
    this.compact = new Compact(
      this.device,
      count,
      this.draws.params,
      this.sort.order,
      t.views.uStroke1 as GPUTextureView
    );
    const order = new Uint32Array(count * 2);
    for (let i = 0; i < count; i++) order[i * 2] = i;
    this.device.queue.writeBuffer(this.sort.order, 0, order);
  }
  canSortOnGPU(n: number) {
    return n > 0 && n <= this.maxSplats;
  }
  sortOnGPU(view: Float32Array, layers: SortLayers) {
    this.pending = { view, layers };
    this.drawCount = this.count;
  }
  setOrder(indices: Uint32Array) {
    if (!this.sort) return;
    this.pending = null;
    this.drawCount = Math.min(indices.length, this.count);
    const pairs = new Uint32Array(this.drawCount * 2);
    for (let i = 0; i < this.drawCount; i++) pairs[i * 2] = indices[i];
    this.device.queue.writeBuffer(this.sort.order, 0, pairs);
  }

  private mark(depth: Target, alpha: Target) {
    const bind = this.p.render('markOpaque', [], { uOpaque: 254 / 255 }, { uLayer: alpha.view }, undefined, 'mark');
    const pass = this.p.pass([], false, depth);
    bind(pass);
    pass.draw(3);
    pass.end();
  }

  private gaussian(f: FrameParams, tips: BrushTips, values: Uniforms, res: Bindings, marks: boolean) {
    const p = this.p;
    const w = Math.max(1, Math.round(f.width / f.pxScale / 2)),
      h = Math.max(1, Math.round(f.height / f.pxScale / 2));
    const targets = ['moments', 'colour', 'whole'].map((name) => p.target(name, w, h));
    const depth = marks ? p.target('gaussian marks', w, h, 'depth24plus') : undefined;
    const k = (f.pxScale * w) / f.width,
      b = f.brush;
    const bind = p.render(
      'gauss',
      targets.map((t) => t.tex.format),
      {
        ...values,
        uFocal: [(f.proj[0] * w) / 2, (f.proj[5] * h) / 2],
        uViewport: [w, h],
        uDrawCount: this.drawCount,
        uBlur: 1,
        uThickness: tips.tip[0],
        uLength: tips.tip[1],
        uMaxWidth: Math.max(b.minWidth, b.maxWidth) * k,
        uMaxLength: b.maxLength * k,
        uReverse: +this.gaussiansFrontToBack,
      },
      res,
      this.gaussiansFrontToBack ? 'under' : 'over',
      depth ? 'test' : undefined
    );
    for (let i = 0; i < (depth ? 4 : 1); i++) {
      if (i && depth) this.mark(depth, targets[1]);
      const pass = p.pass(targets, i > 0, depth, i === 0);
      bind(pass);
      this.draws.draw(pass, i);
      pass.end();
    }
    res.uDepth = targets[0].view;
    res.uGauss = targets[1].view;
    values.uDepthSize = [w, h];
    if (f.ao && f.ao.radius > 0 && f.ao.strength > 0) {
      const a = p.target('ao', w, h, 'r8unorm'),
        b = p.target('ao blur', w, h, 'r8unorm');
      p.screen('ao', a, { uInvFocal: [1 / f.proj[0], 1 / f.proj[5]], uRadius: f.ao.radius, uSize: [w, h] }, res);
      p.screen('aoBlur', b, {}, { ...res, uAO: a.view });
      res.uAO = b.view;
      values.uAOStrength = Math.min(1, f.ao.strength);
    }
    return targets[2].view;
  }

  private scene(f: FrameParams, target: Target, gaps: boolean) {
    const p = this.p,
      t = this.textures,
      tex = t.views;
    const tips = brushTips(f.brush, f.colorSampling !== false);
    void t.use(tips.urls);
    if (f.volumetric) t.volumetric(f.volumetric.data);
    const sampling = f.brush.shape !== 'splat' && !!(tips.sample || f.occlusion || f.ao);
    const gaussMarks = this.gaussiansFrontToBack && this.drawCount >= 65536;
    const ftb = this.frontToBack,
      marks = ftb && this.drawCount >= 65536;
    const models = this.models.prepare(p, this.layers, f, ftb, this.ranks, this.fast);
    const parts = models.parts;
    const order = this.sort!.order;
    this.draws.prepare(
      p.encoder,
      f,
      this.drawCount,
      tips.copies,
      parts.map((x) => x.depth),
      this.sortLayered,
      ftb,
      gaussMarks,
      marks
    );
    const values = common(f, this.detail);
    const res: Bindings = {
      ...tex,
      order,
      ranges: this.draws.ranges,
      uShadowMap: models.shadow ?? tex.blank,
      uDepth: tex.blank,
      uGauss: tex.blank,
      uAO: tex.blank,
      uPrevSeen: tex.old,
      stroke0: tex.uStroke0,
      stroke1: tex.uStroke1,
      history: tex.new,
    };
    const whole = sampling || (gaps && f.fill?.backfill) ? this.gaussian(f, tips, values, res, gaussMarks) : undefined;
    p.compute(
      'project',
      {
        ...values,
        ...projection(f, tips, this.jitterByColour),
        uCount: this.count,
        uOcclude: +sampling,
        uSeenK: this.seen ? Math.min(1, Math.max(0, f.settle ?? 1)) : 1,
      },
      res,
      8,
      Math.ceil(this.count / 1024)
    );
    [tex.old, tex.new] = [tex.new, tex.old];
    this.seen = sampling;
    const compact = this.compact!;
    compact.run(p.encoder, this.drawCount, this.timer);
    res.order = compact.order;
    this.draws.strokes(p.encoder, tex.uSplats as GPUTextureView, compact.order, compact.total, parts.length);
    const depth = models.depth ?? (marks ? p.target('opaque marks', f.width, f.height, 'depth24plus') : undefined);
    const mode = ftb ? 'under' : 'over';
    const dabs = tips.dabs || tips.finish || tips.list.some((b) => b.dualBrush);
    const simple = strokeFeatures(tips).every((feature) =>
      ['S_SCANNED', 'T_ANY', 'T_CHARCOAL', 'M_HALFTONE'].includes(feature)
    );
    const shader = f.brush.shape === 'splat' ? 'splat' : dabs ? 'dabs' : simple ? 'scan' : 'paint';
    const stroke = {
      ...tips.stroke,
      uBrushSet: brushSet,
      uPencilSet: pencilSet,
      uDrawCount: this.drawCount,
      uCopies: tips.copies,
      uDetail: tips.detail,
      uUseDabs: +tips.dabs,
      uViewport: [f.width / 2, f.height / 2],
      uReverse: +ftb,
    };
    const bind = p.render(shader, [target.tex.format], stroke, res, mode, depth ? 'test' : undefined);
    for (const [set, own] of models.sets) {
      const ownTips = brushTips(f.brush, false);
      const setup = {
        ...common({ ...f, castShadow: null }, false),
        ...projection(f, ownTips, this.jitterByColour),
        uDepthSize: values.uDepthSize,
        uOcclude: +sampling,
        uSeenK: f.settle ?? 1,
      };
      const draw = set.project(p, res, setup, stroke, shader, ftb);
      own.draw = (pass) => draw(pass, this.draws.indices);
    }
    const into = surface(target);
    let pass = p.pass([into], !ftb && !gaps, depth, !models.depth);
    for (let i = 0; i < parts.length; i++) {
      bind(pass);
      this.draws.draw(pass, 4 + i);
      parts[i].draw(pass);
    }
    for (let i = 0; i < (marks ? 8 : 1); i++) {
      if (i && depth) {
        pass.end();
        this.mark(depth, into);
        pass = p.pass([into], true, depth);
      }
      bind(pass);
      this.draws.draw(pass, 4 + parts.length + i);
    }
    pass.end();
    return whole;
  }

  render(frame: FrameParams) {
    const k = Math.min(1, Math.max(0.1, frame.resolution ?? 1));
    const w = Math.max(1, Math.round(frame.width * k)),
      h = Math.max(1, Math.round(frame.height * k));
    const f = { ...frame, width: w, height: h, pxScale: (frame.pxScale * w) / frame.width };
    const p = this.p,
      t = this.textures;
    p.begin();
    if (this.pending && this.sort) {
      this.sort.sort(p.encoder, this.pending.view, this.pending.layers, this.timer);
      this.pending = null;
    }
    const low = p.target('scene', w, h);
    const gaps = !!this.sort && (f.fill?.gaps ?? 0) * f.pxScale >= 2;
    const paper = (under: boolean) =>
      p.screen(
        'paper',
        low,
        {
          uColor: f.background,
          uViewport: [w, h],
          uGrain: f.grain,
          uSkyMode: f.sky ? t.skyMode : 0,
          uSkyRay: f.sky?.ray,
          uSkyExposure: f.sky?.exposure,
          uSkyTurn: f.sky?.turn,
        },
        t.views,
        under ? 'under' : undefined
      );
    if (!this.sort || gaps || !this.frontToBack) paper(false);
    if (this.sort) {
      const target = gaps ? p.target('paint', w, h, 'rgba16float', true) : low;
      const whole = this.scene(f, target, gaps);
      if (gaps) fillGaps(p, f, target, low, whole);
      else if (this.frontToBack) paper(true);
    }
    const out = p.target('frame' + this.swap, frame.width, frame.height, 'rgba8unorm');
    this.swap = 1 - this.swap;
    const prev = p.target('frame' + this.swap, frame.width, frame.height, 'rgba8unorm');
    p.screen(
      'grade',
      out,
      { uUseLut: +!!(t.lutSize && f.brush.shape !== 'splat'), uLutSize: t.lutSize, uFade: this.frame ? frame.fade : 0 },
      { uLut: t.views.uLut, uScene: low.view, uPrev: prev.view }
    );
    const display = this.onFrame?.(p, frame, out) ?? out;
    const tex = this.context.getCurrentTexture();
    p.screen('present', { tex, view: tex.createView() }, {}, { image: display.view });
    p.submit();
    this.frame++;
  }

  pollStrokeCount(now = performance.now()) {
    const c = this.compact;
    if (!c || this.counting || this.counted === this.frame || now - this.lastCount < 250) return;
    this.counted = this.frame;
    this.lastCount = now;
    this.counting = true;
    void c
      .count()
      .then((n) => {
        if (c === this.compact && this.countStrokes) this.strokesDrawn = n;
      })
      .catch((e) => {
        if (c === this.compact) console.error(e);
      })
      .finally(() => {
        this.counting = false;
      });
  }
  dispose() {
    this.sort?.dispose();
    this.compact?.dispose();
    this.compact = undefined;
    this.models.dispose();
    this.draws.dispose();
    this.textures.dispose();
    this.timer.reset();
    this.p.dispose();
    this.context.unconfigure();
    this.device.destroy();
  }
}
