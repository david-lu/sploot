import { shadowMatrix } from './shadow';
import type { BrushTips } from '../brushes/packing';
import { SHAPES } from '../brushes/packing';
import { ruleBoxes } from '../rules';
import { COV_SCALE } from '../pack';
import { CAST_SHADOW_BLENDS, type FrameParams } from '../renderer';
import { VOLUMETRIC_MAX_BLUR } from '../volumetric';
import { level, type Pipeline, type Uniforms, type Target } from './pipeline';

const clamp = (v: number, lo = 0, hi = 1) => Math.min(Math.max(v, lo), hi);

export function common(f: FrameParams, detail: boolean): Uniforms {
  const s = f.seeThrough,
    v = f.view,
    c = f.castShadow;
  const values: Uniforms = {
    uView: v,
    uProj: f.proj,
    uCovScale: 1 / COV_SCALE,
    uDetailOn: +detail,
    uBackCore: f.backCore ?? [0, 0, 0, 0],
    uVolScale: f.volumetric?.scale ?? 0,
  };
  if (s && s.radius > 0) {
    const [x, y, z] = s.to;
    const to = [0, 1, 2].map((i) => v[i] * x + v[4 + i] * y + v[8 + i] * z + v[12 + i]);
    values.uSee = [...to, s.radius];
    values.uSeeEnd = [Math.max(1 - s.stop / (Math.hypot(...to) || 1), 0), clamp(s.opacity)];
  }
  if (c && c.depth > 0 && c.width > 0 && c.strength > 0) {
    values.uShadowMat = c.map instanceof GPUTexture && c.clipSpace !== 'webgl' ? shadowMatrix(c.matrix) : c.matrix;
    values.uShadowColor = [...c.color, clamp(c.strength)];
    values.uShadowB = [c.depth, c.width, Math.max(c.bias || 0, 0), Math.max(0, CAST_SHADOW_BLENDS.indexOf(c.blend))];
    values.uShadowC = [
      Math.max(c.softness || 0, 0),
      Math.max(c.reach, 1e-6),
      clamp(c.fade || 0),
      Math.max(c.fadeOver ?? c.reach, 1e-6),
    ];
  }
  return values;
}

export function projection(f: FrameParams, t: BrushTips, jitterByColour: boolean): Uniforms {
  const b = f.brush,
    k = f.pxScale,
    bo = f.boil;
  const boxes = ruleBoxes(t.rules);
  const sizes = b.brushSizes.slice(0, 8).map((x) => Math.max(x, 0.1) * k);
  return {
    uFocal: [(f.proj[0] * f.width) / 2, (f.proj[5] * f.height) / 2],
    uViewport: [f.width, f.height],
    uVolBlurPx: VOLUMETRIC_MAX_BLUR * k,
    uHide: +!!f.occlusion,
    uSizes: sizes,
    uSizeCount: sizes.length,
    uMinWidth: b.minWidth * k,
    uMaxWidth: Math.max(b.maxWidth, b.minWidth) * k,
    uMinAspect: b.minAspect,
    uMaxLength: b.maxLength * k,
    uShape: SHAPES[b.shape] ?? 0,
    uRuleCount: boxes.length,
    uRuleShape: boxes.map((x) => SHAPES[t.rules[x.rule].brush]),
    uRuleSlot: boxes.map((x) => x.rule + 1),
    uRuleA: boxes.flatMap((x) => [...x.ratio, ...x.opacity]),
    uRuleB: boxes.flatMap((x) => [...x.rank, ...x.hue]),
    uRuleC: boxes.flatMap((x) => [...x.saturation, ...x.brightness]),
    uRuleD: boxes.flatMap((x) => [...x.lightness, 0, 0]),
    uPencilWidth: Math.max(b.pencilWidth, 0.3) * k,
    uTip: t.tip,
    uTint: t.tint,
    uJitter: t.jitter,
    uScatterExtent: t.list.map((x) => x.scatter),
    uPaint: t.paint,
    uThin: clamp(b.thinning ?? 0),
    uJitterByColour: +jitterByColour,
    uBoil: bo
      ? [
          (clamp(bo.turn, 0, 90) * Math.PI) / 180,
          bo.moveBy === 'screen' ? 0 : clamp(bo.move, 0, 2),
          clamp(bo.size, 0, 0.95),
          clamp(bo.curve, 0, 2),
        ]
      : undefined,
    uBoilPx: bo?.moveBy === 'screen' ? clamp(bo.movePx ?? 0, 0, 200) * k : 0,
    uBoilColour: bo ? [(clamp(bo.hue, 0, 180) * Math.PI) / 180, clamp(bo.saturation), clamp(bo.brightness)] : undefined,
    uBoilStep: bo?.step,
  };
}

export function fillGaps(p: Pipeline, f: FrameParams, paint: Target, out: Target, gauss: GPUTextureView | undefined) {
  const b = f.fill!,
    r = Math.min(b.gaps * f.pxScale, 512);
  const blend = clamp((b.backgroundBlend ?? 0) * f.pxScale, 0, 1024);
  const w = Math.max(1, Math.ceil(f.width / 4)),
    h = Math.max(1, Math.ceil(f.height / 4));
  const layer = paint.view;
  let near = layer,
    mask = layer;
  const radius = r * clamp(b.spread ?? 1, 0.25, 3);
  // The two tent filters sample log2(radius) with trilinear filtering.
  // Enclosure uses level 2. Background blending can search farther out.
  const last = blend ? paint.tex.mipLevelCount - 1 : Math.max(2, Math.ceil(Math.log2(Math.max(r, radius))));
  p.mipmaps(paint.tex, last);
  if (blend || b.enclosedOnly) {
    const seeds = p.target('seeds', w, h, 'rgba16sint');
    let a = seeds,
      other = p.target('flood', w, h, 'rgba16sint');
    p.screen('gapSeed', a, { uLevel: 2 }, { uLayer: layer });
    const jump = (step: number) => {
      p.screen('jumpFlood', other, { uStep: step }, { uSeeds: a.view });
      [a, other] = [other, a];
    };
    for (let s = 2 ** Math.ceil(Math.log2(Math.max(b.enclosedOnly ? r / 4 : 0, blend / 4, 1))); s >= 1; s /= 2) jump(s);
    jump(1);
    if (a !== seeds) jump(1); // Match the last refinement of the WebGL flood.
    if (blend) {
      const t = p.target('near', w, h, 'r8unorm');
      p.screen('gapNear', t, { uR: blend / 4 }, { uSeeds: a.view });
      near = t.view;
    }
    if (b.enclosedOnly) {
      p.screen('gapFar', other, { uR: r / 4 }, { uSeeds: a.view });
      const reach = [p.target('reach0', w, h, 'r8unorm'), p.target('reach1', w, h, 'r8unorm')];
      p.screen('gapReachInit', reach[0], { uLevel: 2 }, { uFar: other.view, uLayer: layer });
      for (let i = 0; i < 12; i++)
        p.screen('gapReach', reach[1 - (i % 2)], { uK: clamp(Math.ceil(r / 8), 2, 24) }, { uReach: reach[i % 2].view });
      const t = p.target('mask', w, h, 'r8unorm');
      p.screen('gapMask', t, {}, { uReach: reach[0].view });
      mask = t.view;
    }
  }
  p.screen(
    'gapComposite',
    out,
    {
      uBackfill: +!!(b.backfill && gauss),
      uEnclosed: +!!b.enclosedOnly,
      uGap: r,
      uSoft: clamp(b.softness ?? 0),
      uR: radius,
      uMaxLevel: Math.min(last, paint.tex.mipLevelCount - 1),
      uOpacity: clamp(b.opacity ?? 1),
      uTexture: clamp(b.texture ?? 0),
      uPx: f.pxScale,
      uBlend: blend,
    },
    { uLayer: layer, uMask: mask, uGauss: gauss ?? layer, uNear: near },
    'over'
  );
}

export function surface(t: Target) {
  return t.tex.mipLevelCount > 1 ? level(t.tex, 0) : t;
}
