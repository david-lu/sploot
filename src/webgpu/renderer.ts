import { resolutionTransitions } from '../depth-resolution';
import { EffectStack } from '../effect-passes';
import type { ColorEffect } from '../grade';
import type { PackedSplats } from '../pack';
import { RANK_TABLE, type Layer } from '../layers';
import { GaussianCache, rankTable, strokeFeatures, type FrameParams } from '../renderer';
import type { BrushSettings } from '../types';
import { clipParams, type SurfaceMap } from '../surface';
import type { SkyImage } from '../sky';
import { brushTips, type BrushTips } from '../brushes/packing';
import layout from '../brushes/layout.json';
import { RadixSort, type SortLayers } from './radix';
import { Pipeline, type Bindings, type Target, type Uniforms } from './pipeline';
import { Compact } from './compact';
import { Draws } from './draws';
import { Dabs } from './dabs';
import { Textures } from './textures';
import { common, projection, surface, fillGaps } from './frame';
import { WebGPUTimer } from './timer';
import { Models } from './models';
import { externalShadow } from './shadow';
import { programs } from './programs';

const families = { ...layout.long.families, ...layout.round.families };
const brushSet = [families.oil, families.sweep, families.dry, families.dab, families.splatter].flat();
const pencilSet = [layout.pencil.families.line, layout.pencil.families.scratch].flat();

export class WebGPURenderer {
  private dabs?: Dabs;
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
  private readonly effects: EffectStack<Target>;
  private readonly draws: Draws;
  private readonly models: Models;
  private detail = false;
  private sort: RadixSort | null = null;
  private compact?: Compact;
  private counted = 0;
  private lastCount = -Infinity;
  private counting = false;
  private pending: { view: Float32Array; layers: SortLayers } | null = null;
  private ranks: Float32Array = new Float32Array(RANK_TABLE);
  private sortedView: Float32Array | null = null;
  private count = 0;
  private drawCount = 0;
  private seen = false;
  private covarianceRows = 0;
  private gaussians = new GaussianCache();
  get needsSettling() { return this.drawCount > 0 && this.seen; }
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
    this.effects = new EffectStack((data, size) => {
      const tex = device.createTexture({
        label: 'colour grade',
        dimension: '3d',
        size: [size, size, size],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture({ texture: tex }, data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: size * 4, rowsPerImage: size }, [size, size, size]);
      return { tex, view: tex.createView() };
    }, ({ tex }) => tex.destroy());
    this.draws = new Draws(device, this.timer);
    this.models = new Models(device);
  }

  private variants?: Promise<void>;

  // The default path only loads the normal brush programs. While the
  // optional variants load, the current shader can still paint the frame.
  private prepareVariants() {
    if (!this.slimVaryings && this.textureDerivatives) return;
    return (this.variants ??= import('./variants')
      .then(({ variants }) => {
        Object.assign(programs, variants);
        this.onChange?.();
      })
      .catch((error) => console.warn('sploot: using default WebGPU brush shaders', error)));
  }

  async prepareBrush(brush: BrushSettings) {
    await Promise.all([this.textures.ready(brushTips(brush).urls), this.prepareVariants()]);
  }
  setSky(s: SkyImage | null) {
    this.textures.sky(s);
  }
  setGradeLUT(lut: Uint8Array | null, size = 33) {
    this.effects.setLUT(lut, size);
  }
  setEffects(effects: ColorEffect[]) {
    this.effects.set(effects);
  }
  setDetailSplats(ids: Uint16Array | null) {
    this.gaussians.invalidate();
    this.detail = !!ids;
    this.textures.detail('uDetail', ids);
  }
  setDetailWeights(w: Float32Array) {
    this.gaussians.invalidate();
    this.textures.detail('uDetailW', w);
  }
  setSplats(packed: PackedSplats, count: number, back?: Uint8Array | null) {
    this.gaussians.invalidate();
    this.dabs?.dispose();
    this.dabs = undefined;
    this.sort?.dispose();
    this.compact?.dispose();
    this.compact = undefined;
    this.sort = null;
    this.pending = null;
    this.sortedView = null;
    this.count = this.drawCount = count;
    this.ranks = rankTable(packed.data, count);
    this.seen = false;
    this.strokesDrawn = null;
    if (back) for (let i = 0; i < count; i++) if (back[i]) packed.data[i * 8 + 7] |= 0x8000;
    if (!count) return;
    const t = this.textures;
    const splats = t.write('uSplats', packed.width, packed.height, 'rgba32uint', packed.data);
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
    this.gaussians.invalidate();
    this.pending = { view, layers };
    this.drawCount = this.count;
  }
  setOrder(indices: Uint32Array) {
    this.gaussians.invalidate();
    if (!this.sort) return;
    this.pending = null;
    this.sortedView = null;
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

  private gaussian(
    f: FrameParams, tips: BrushTips, values: Uniforms, res: Bindings,
    marks: boolean, underpaint: boolean, reuse: boolean
  ) {
    const p = this.p;
    const w = Math.max(1, Math.round(f.width / f.pxScale / 2)),
      h = Math.max(1, Math.round(f.height / f.pxScale / 2));
    const targets = [p.target('moments', w, h), p.target('colour', w, h)];
    // Only gap underpainting samples the unfaded Gaussian image.
    if (underpaint) targets.push(p.target('whole', w, h));
    const depth = marks ? p.target('gaussian marks', w, h, 'depth24plus') : undefined;
    const k = (f.pxScale * w) / f.width,
      b = f.brush;
    const rows = Math.ceil(this.count / 1024);
    if (rows !== this.covarianceRows) {
      this.textures.put('uCovariance', 1024, rows, 'rgba32uint', 1, 1, '2d',
        GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING);
      this.covarianceRows = rows;
    }
    res.uCovariance = this.textures.views.uCovariance;
    if (!reuse) {
      res.uCentres = res.history;
      res.gaussianExtra = this.compact!.order;
      const scale = w / f.width;
      const exact = h / f.height === scale && Number.isInteger(Math.log2(scale));
      p.compute('ellipses', {
        ...values,
        uCount: this.count,
        uFullFocal: [(f.proj[0] * f.width) / 2, (f.proj[5] * f.height) / 2],
        uFocal: [(f.proj[0] * w) / 2, (f.proj[5] * h) / 2],
        uExactScale: exact ? scale : 0,
        uViewport: [w, h],
        uBlur: 1,
        uThickness: tips.tip[0],
        uLength: tips.tip[1],
        uMaxWidth: Math.max(b.minWidth, b.maxWidth) * k,
        uMaxLength: b.maxLength * k,
      }, res, 8, rows);
      const bind = p.render(
        underpaint ? 'gaussWhole' : 'gauss',
        targets.map((t) => t.tex.format),
        { uDrawCount: this.drawCount, uReverse: +this.gaussiansFrontToBack, uViewport: [w, h],
          uClip: clipParams(f, w, h), uClipAxis: values.uClipAxis },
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
    }
    res.uDepth = targets[0].view;
    res.uGauss = targets[1].view;
    values.uDepthSize = [w, h];
    const ao = f.ao && f.ao.radius > 0 && f.ao.strength > 0 ? f.ao : null;
    const reuseAO = this.gaussians.reuseAO(reuse, ao?.radius);
    if (ao) {
      const a = p.target('ao', w, h, 'r8unorm'),
        b = p.target('ao blur', w, h, 'r8unorm');
      if (!reuseAO) {
        p.screen('ao', a, { uInvFocal: [1 / f.proj[0], 1 / f.proj[5]], uRadius: ao.radius, uSize: [w, h] }, res);
        p.screen('aoBlur', b, {}, { ...res, uAO: a.view });
      }
      res.uAO = b.view;
      values.uAOStrength = Math.min(1, ao.strength);
    }
    return targets[2]?.view;
  }

  private scene(f: FrameParams, target: Target, gaps: boolean, map?: SurfaceMap<GPUTextureView>) {
    const p = this.p,
      t = this.textures,
      tex = t.views;
    const tips = brushTips(f.brush, f.colorSampling !== false);
    void t.use(tips.urls);
    if (f.volumetric) t.volumetric(f.volumetric.data);
    const sampling = this.drawCount > 0 && f.brush.shape !== 'splat' && !!(tips.sample || f.occlusion || f.ao);
    const gaussMarks = this.gaussiansFrontToBack && this.drawCount >= 65536;
    const ftb = this.frontToBack,
      marks = ftb && this.drawCount >= 65536;
    const models = this.models.prepare(p, this.layers, f, ftb, this.ranks, this.fast);
    const parts = models.parts;
    const order = this.drawCount ? this.sort?.order : undefined;
    // Never trim an old order during translation.
    const last = this.sortedView;
    const trim = !!last && [2, 6, 10, 14].every((i) => last[i] === f.view[i]);
    const underpaint = gaps && !!f.fill?.backfill;
    const gaussian = sampling || underpaint;
    // Unused targets are released on submit, so reuse only consecutive frames.
    if (!order || !gaussian) this.gaussians.invalidate();
    const reuse = !!order && gaussian && this.gaussians.reuse(f, tips, underpaint, this.gaussiansFrontToBack, this.sortLayered);
    // The depth cuts and projection use the same camera axis. Only split a
    // single sorted stream. Mesh insertion and explicit back layers have
    // their own ordering constraints.
    const bands = order && !this.layers.length && !this.sortLayered && f.resolutionBands?.length
      ? resolutionTransitions(f.resolutionBands).map(({ start, end, scale }, index) => ({
          index, start, end,
          width: Math.max(1, Math.round(f.width * scale)),
          height: Math.max(1, Math.round(f.height * scale)),
        }))
      : undefined;
    // Partition the sorted stream into disjoint cores and overlaps.
    const cuts = bands ? bands.slice(1).flatMap(b => [b.start, b.end]) : parts.map(x => x.depth);
    if (bands && !ftb) cuts.reverse();
    // Two passes per resolution interval, four for a plain scene. The
    // interleaved character benefits from more frequent opaque marks.
    const batches = marks ? (bands ? 2 : parts.length ? 8 : 4) : 1;
    if (order)
      this.draws.prepare(
        p.encoder,
        f,
        this.drawCount,
        tips.copies,
        cuts,
        this.sortLayered,
        ftb,
        batches,
        !!bands,
        gaussian && !reuse ? { order, trim, reverse: this.gaussiansFrontToBack, marks: gaussMarks } : null
      );
    const shadowMap = f.castShadow?.map;
    const shadow = shadowMap instanceof GPUTexture ? externalShadow(p, shadowMap) : models.shadow;
    const values = common(f.castShadow && !shadow ? { ...f, castShadow: null } : f, this.detail);
    const v = f.view;
    values.uClipAxis = [-v[2], -v[6], -v[10], -v[14]];
    values.uClip = clipParams(f);
    const res: Bindings = {
      ...tex,
      uSurface: map?.pixels ?? tex.uDetail,
      uSurfacePoints: map?.points ?? tex.uDetail,
      order,
      ranges: this.draws.ranges,
      uShadowMap: shadow ?? tex.blank,
      uDepth: tex.blank,
      uGauss: tex.blank,
      uAO: tex.blank,
      uPrevSeen: tex.old,
      stroke0: tex.uStroke0,
      stroke1: tex.uStroke1,
      history: tex.new,
    };
    const whole = order && gaussian ? this.gaussian(f, tips, values, res, gaussMarks, underpaint, reuse) : undefined;
    if (order) {
      p.compute(
        gaussian ? 'projectShared' : 'project',
        {
          ...values,
          ...projection(f, tips, this.jitterByColour),
          uResolutionSteps: bands
            ?.filter((b) => b.start > 0 || b.width !== f.width || b.height !== f.height)
            .flatMap((b) => [b.start, b.width / f.width, b.height / f.height, b.end]),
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
    }
    const depth =
      models.depth ??
      (!bands && (marks || models.unplaced.length) ? p.target('opaque marks', f.width, f.height, 'depth24plus') : undefined);
    const mode = ftb ? 'under' : 'over';
    const dabs = tips.dabs || tips.finish || tips.list.some((b) => b.dualBrush);
    const simple = strokeFeatures(tips).every((feature) =>
      ['S_SCANNED', 'T_ANY', 'T_CHARCOAL', 'M_HALFTONE'].includes(feature)
    );
    const base = f.brush.shape === 'splat' ? 'splat' : dabs ? 'dabs' : simple ? 'scan' : 'paint';
    const variant =
      base +
      (this.slimVaryings && base !== 'dabs' ? 'Slim' : '') +
      (!this.textureDerivatives && base !== 'splat' ? 'Pixel' : '');
    if (!programs[variant]) void this.prepareVariants();
    // A custom frame may omit the blur flag. Keep full sampling in that case.
    const sharp = !f.volumetric || f.volumetric.blur === false;
    const shader = variant === 'scan' && sharp ? 'scanSharp' : programs[variant] ? variant : base;
    const stroke = {
      ...tips.stroke,
      uClip: values.uClip,
      uClipAxis: values.uClipAxis,
      uBrushSet: brushSet,
      uPencilSet: pencilSet,
      uDrawCount: this.drawCount,
      uCopies: tips.copies,
      uDetail: tips.detail,
      uUseDabs: +tips.dabs,
      uViewport: [f.width / 2, f.height / 2],
      uReverse: +ftb,
    };
    res.dabIDs = res.order;
    if (order && base === 'dabs' && tips.copies > 1 && tips.copies <= 16 && this.count <= 0x10000000) {
      const compact = this.compact!;
      this.dabs ??= new Dabs(
        this.device,
        this.sort!,
        compact.order,
        this.draws.ranges,
        this.draws.packets,
        compact.total
      );
      this.dabs.run(p, stroke, res, 4, bands ? (cuts.length + 1) * batches : parts.length + batches);
    }
    if (bands) {
      const into = surface(target);
      const hits = f.surface?.source.mode === 2 ? map?.pixels : undefined;
      let load = !ftb && !gaps && !map;
      type Band = (typeof bands)[number];
      // A transition and its adjacent core can reuse the same scratch
      // texture: resolve it to mip zero before starting the next interval.
      const paint = (band: Band, interval: number, transition?: Band) => {
        const { width, height, index } = band;
        const full = width === f.width && height === f.height;
        const direct = full && !transition;
        const color = direct ? into : p.target(full ? 'transition full' : 'splat band ' + index, width, height);
        const weight = transition ? p.target('blend weight ' + index, width, height, 'rgba8unorm') : undefined;
        const targets = weight ? [color, weight] : [color];
        const mask = marks && !transition ? p.target('band marks ' + index, width, height, 'depth24plus') : undefined;
        const bind = p.render(shader, targets.map(t => t.tex.format), {
          ...stroke,
          uViewport: [width / 2, height / 2],
          uBandAxis: values.uClipAxis,
          uClip: clipParams(f, width, height),
          uBandFade: transition && [transition.start, transition.end],
        }, res, mode, mask ? 'test' : undefined);
        let pass = p.pass(targets, direct && load, mask, true);
        bind(pass);
        for (let i = 0; i < batches; i++) {
          if (i && mask) {
            pass.end();
            this.mark(mask, color);
            pass = p.pass(targets, true, mask);
            bind(pass);
          }
          this.draws.draw(pass, 4 + interval * batches + i);
        }
        pass.end();
        if (hits && !full) {
          const resolved = transition ? p.target('surface band ' + index, f.width, f.height) : into;
          p.screen('surfaceBlit', resolved, {}, { image: color.view, hits }, !transition && load ? mode : undefined);
          return { color: resolved, weight };
        }
        return { color, weight };
      };
      for (let i = 0; i <= cuts.length; i++) {
        const interval = ftb ? i : cuts.length - i;
        const index = Math.ceil(interval / 2);
        const band = bands[index];
        if (interval % 2 === 0) {
          const { color } = paint(band, i);
          if (color !== into) p.screen('blit', into, {}, { image: color.view }, load ? mode : undefined);
        } else {
          if (band.start === band.end) continue;
          // Both images contain the same strokes at normal opacity. Blend
          // the completed images once, preserving depth order on both sides.
          const near = paint(bands[index - 1], i, band);
          const far = paint(band, i, band);
          p.screen('resolveBand', into, {}, {
            nearPaint: near.color.view, farPaint: far.color.view,
            nearWeight: near.weight!.view, farWeight: far.weight!.view,
          }, load ? mode : undefined);
        }
        load = true;
      }
      return whole;
    }
    const bind = order && p.render(shader, [target.tex.format], stroke, res, mode, depth ? 'test' : undefined);
    for (const [set, own] of models.sets) {
      const ownTips = brushTips(f.brush, false);
      const setup = {
        ...common({ ...f, castShadow: null, backCore: undefined }, false),
        ...projection(f, ownTips, this.jitterByColour),
        uDepthSize: values.uDepthSize,
        uOcclude: +sampling,
        uSeenK: f.settle ?? 1,
      };
      const draw = set.project(p, res, setup, stroke, shader, ftb);
      own.draw = (pass) => draw(pass, this.draws.indices);
    }
    const into = surface(target);
    let pass = p.pass([into], !ftb && !gaps && !map, depth, !models.depth);
    for (let i = 0; i < parts.length; i++) {
      if (bind) {
        bind(pass);
        this.draws.draw(pass, 4 + i);
      }
      parts[i].draw(pass);
    }
    if (bind)
      for (let i = 0; i < batches; i++) {
        if (i && depth) {
          pass.end();
          this.mark(depth, into);
          pass = p.pass([into], true, depth);
        }
        bind(pass);
        this.draws.draw(pass, 4 + parts.length + i);
      }
    for (const own of models.unplaced) own.draw?.(pass);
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
      this.sortedView = this.pending.view.slice();
      this.pending = null;
    }
    const low = p.target('scene', w, h);
    const hasScene = !!this.sort || this.layers.length > 0;
    if (!hasScene) this.models.dispose();
    const gaps = hasScene && (f.fill?.gaps ?? 0) * f.pxScale >= 2;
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
    const map = f.surface?.source.webgpu(p, f, f.surface.data);
    if (!hasScene || gaps || !this.frontToBack || map) paper(false);
    if (hasScene) {
      const paint = map ? p.target('surface paint', w, h) : low;
      const target = gaps ? p.target('paint', w, h, 'rgba16float', true) : paint;
      const whole = this.scene(f, target, gaps, map);
      if (gaps) {
        if (map) p.pass([paint], false).end();
        fillGaps(p, f, target, paint, whole, map?.pixels ?? t.views.uDetail as GPUTextureView);
      }
      if (map) map.composite(paint, low);
      else if (!gaps && this.frontToBack) paper(true);
    }
    const out = p.target('frame' + this.swap, frame.width, frame.height, 'rgba8unorm');
    this.swap = 1 - this.swap;
    const prev = p.target('frame' + this.swap, frame.width, frame.height, 'rgba8unorm');
    this.effects.render(f.brush.shape !== 'splat', low, out, f.pxScale,
      (i, size) => p.target('surface blur' + i, Math.ceil(w / size), Math.ceil(h / size)),
      ({ source, target, table, coarse, blur, halve }) => {
        if (halve) p.screen('surfaceHalve', target, { uSpread: halve }, { uScene: source.view });
        else p.screen(blur ? 'surfaceBlur' : 'grade', target, {
          uUseLut: +!!table, uLutSize: table?.size ?? 2, uBlur: blur,
          uFade: target === out && this.frame ? frame.fade : 0,
        }, {
          uLut: table?.texture.view ?? t.views.uLut, uScene: source.view, uPrev: prev.view,
          uCoarse: (coarse ?? source).view,
        });
      });
    const display = this.onFrame?.(p, frame, out) ?? out;
    const tex = this.context.getCurrentTexture();
    p.screen('present', { tex, view: tex.createView() }, {}, { image: display.view });
    p.submit();
    this.frame++;
  }

  pollStrokeCount(now = performance.now()) {
    const c = this.compact;
    if (!this.drawCount) {
      this.strokesDrawn = 0;
      return;
    }
    if (!c || this.counting || this.counted === this.frame || now - this.lastCount < 250) return;
    this.counted = this.frame;
    this.lastCount = now;
    this.counting = true;
    void c
      .count()
      .then((n) => {
        if (c === this.compact && this.countStrokes && this.drawCount) this.strokesDrawn = n;
      })
      .catch((e) => {
        if (c === this.compact) console.error(e);
      })
      .finally(() => {
        this.counting = false;
      });
  }
  dispose() {
    this.dabs?.dispose();
    this.dabs = undefined;
    this.sort?.dispose();
    this.compact?.dispose();
    this.compact = undefined;
    this.models.dispose();
    this.draws.dispose();
    this.effects.setLUT(null);
    this.textures.dispose();
    this.timer.reset();
    this.p.dispose();
    this.context.unconfigure();
    this.device.destroy();
  }
}
