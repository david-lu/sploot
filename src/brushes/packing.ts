import { MAX_RULES, ruleBoxes } from '../rules';
import { tipDefaults, type BrushControl, type BrushSettings, type BrushRule, type BrushTip, type BrushShape, type GaussianShapePart } from '../types';
import { brushHeads, dynamicsGroups, maskModes, textures, textureModes, type BrushMask, type DynamicsGroup } from './catalog';
import { validMask } from './masks';

export const SHAPES: Record<string, number> = Object.fromEntries(Object.entries(brushHeads).map(([id, h]) => [id, h.style]));
const cut = (shape: BrushShape) => {
  const h = brushHeads[shape];
  return h && 'cut' in h ? h.cut : 0;
};
const clamp = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v));
const rad = Math.PI / 180;
// Negative codes carry the fade length in dabs.
function control(value: BrushControl, steps: number) {
  return value === 'fade' ? -Math.max(steps, 1) : value === 'pressure' ? 1 : value === 'tilt' ? 2 : value === 'rotation' ? 3 : value === 'wheel' ? 4 : 0;
}

function resolve(shape: BrushShape, tip?: BrushTip) {
  const defaults = tipDefaults(shape);
  const t = { ...defaults, ...tip };
  for (const group of Object.keys(dynamicsGroups) as DynamicsGroup[]) {
    if (t[group] === false) for (const key of dynamicsGroups[group]) {
      Object.assign(t, { [key]: typeof t[key] === 'number' ? (key === 'count' ? 1 : 0) : defaults[key] });
    }
  }
  if (!t.textureEnabled || (t.texture === 'custom' && !validMask(t.textureMap))) t.texture = 'none';
  return t;
}

export function activeRules(b: BrushSettings) {
  return (b.rules ?? []).filter(r => Object.prototype.hasOwnProperty.call(brushHeads, r.brush)).slice(0, MAX_RULES);
}

/** Identical interval and slot layout for WebGL and WebGPU. */
export function ruleUniforms(rules: BrushRule[]) {
  const boxes = ruleBoxes(rules);
  return {
    uRuleCount: boxes.length,
    uRuleAngle: +boxes.some(b => b.screenAngle[0] >= 0 || b.screenAngle[1] <= 180),
    uRuleShape: boxes.map(b => SHAPES[rules[b.rule].brush]),
    uRuleSlot: boxes.map(b => b.rule + 1),
    uRuleA: boxes.flatMap(b => [...b.ratio, ...b.opacity]),
    uRuleB: boxes.flatMap(b => [...b.rank, ...b.hue]),
    uRuleC: boxes.flatMap(b => [...b.saturation, ...b.brightness]),
    uRuleD: boxes.flatMap(b => [...b.lightness, ...b.random]),
    uRuleE: boxes.flatMap(b => [...b.screenAngle, ...b.screenSize]),
  };
}

/** Slot zero is the fallback brush. The remaining slots follow rule order.
 * Names match the corresponding vec4 arrays in the stroke shaders. */
export function brushTips(b: BrushSettings, sampleColour = true) {
  const rules = activeRules(b);
  const list = [resolve(b.shape, b.tip), ...rules.map(r => resolve(r.brush, r.off ? undefined : r.tip))];
  const shapes = [b.shape, ...rules.map(r => r.brush)];
  const vec4 = () => new Float32Array(4 * (MAX_RULES + 1));
  const tip = vec4(), tint = vec4(), jitter = vec4(), paint = vec4();
  const gaussianShape = vec4(), gaussianJitter = vec4(), gaussianPosition = vec4();
  const detail = new Float32Array(MAX_RULES + 1);
  const stroke = {
    uFromGaussian: vec4(),
    uPaintA: vec4(), uPaintB: vec4(), uTextureA: vec4(), uTextureB: vec4(), uPattern: vec4(), uDepthRange: vec4(),
    uControl: vec4(), uDabControl: vec4(), uPose: vec4(), uDab: vec4(), uShapeDynamics: vec4(), uFlip: vec4(), uTransfer: vec4(), uColorDynamics: vec4(),
    uHead: vec4(), uFinish: vec4(), uDual: vec4(), uDualDab: vec4(), uDualTip: vec4(),
  };
  const urls: string[] = [];
  function layer(m: BrushMask | null) {
    if (!validMask(m)) return -1;
    const i = urls.indexOf(m.png);
    return i >= 0 ? i : urls.push(m.png) - 1;
  }
  let copies = 1, dabs = false, finish = false;
  list.forEach((t, k) => {
    const i = k * 4;
    const size = clamp(t.size, 0.01, 10);
    const tiltX = t.brushPose ? clamp(t.poseTiltX, -89, 89) * rad : 0;
    const tiltY = t.brushPose ? clamp(t.poseTiltY, -89, 89) * rad : 0;
    const rotation = t.brushPose ? t.poseRotation : 0;
    tip.set([Math.max(t.width, 0.01) * size * Math.cos(tiltY), Math.max(t.length, 0.01) * 1.1 * size * Math.cos(tiltX),
      (t.angle + rotation) * rad, clamp(t.angleLock)], i);
    // Without a pose, unsupported pen inputs leave strength at 100%.
    stroke.uPose.set([t.brushPose && t.overridePressure ? clamp(t.posePressure) : -1,
      t.brushPose ? clamp(Math.hypot(tiltX, tiltY) * 2 / Math.PI) : 1,
      t.brushPose ? clamp(Math.abs(rotation) / 180) : 1, +t.colorPerTip], i);
    // Rotation itself is applied in tip.z, so avoid turning twice.
    stroke.uDabControl.set([t.angleControl === 'rotation' ? 0 : control(t.angleControl, t.angleSteps),
      control(t.scatterControl, t.scatterSteps), control(t.countControl, t.countSteps), t.brushPose ? clamp(t.poseWheel) : 1], i);
    stroke.uControl.set([control(t.sizeControl, t.sizeSteps), control(t.roundnessControl, t.roundnessSteps),
      control(t.opacityControl, t.opacitySteps), control(t.flowControl, t.flowSteps)], i);
    const hex = /^#?([0-9a-f]{6})$/i.exec(t.tint)?.[1];
    const n = hex ? parseInt(hex, 16) : 0;
    tint.set([(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, hex ? clamp(t.tintAmount) : 0], i);
    jitter.set([Math.max(t.sizeJitter, 0), Math.max(t.angleJitter, 0) * rad, Math.max(t.colorJitter, 0), Math.max(t.bend, 0)], i);
    paint.set([Math.max(t.opacity, 0), Math.max(t.opacityGamma, 0.01), t.scatter, clamp(t.tintJitter)], i);
    if (shapes[k] !== 'splat') {
      stroke.uFromGaussian.set([sampleColour ? clamp(t.sampleColor) : 0, clamp(t.sampleOpacity),
        sampleColour ? clamp(t.sampleColorJitter) : 0, clamp(t.sampleOpacityJitter)], i);
      const parts = t.sampleShapeParts;
      const shape = clamp(t.sampleShape);
      const amount = (part: GaussianShapePart) => clamp(parts?.[part]?.amount ?? shape, 0, part === 'length' || part === 'width' ? 2 : 1);
      const variation = (part: GaussianShapePart) => clamp(parts?.[part]?.jitter ?? t.sampleShapeJitter);
      gaussianShape.set([amount('length'), amount('width'), amount('angle'), amount('straightness')], i);
      gaussianJitter.set([variation('length'), variation('width'), variation('angle'), variation('straightness')], i);
      gaussianPosition.set([amount('position'), variation('position'), +!!parts, 0], i);
    }
    stroke.uPaintA.set([clamp(t.bristles), Math.max(t.bristleDensity, 0.01), clamp(t.roughness), clamp(t.dryness)], i);
    stroke.uPaintB.set([clamp(t.impasto), clamp(t.softness), clamp(t.wash), clamp(t.rim)], i);
    detail[k] = +t.detail;
    stroke.uTextureA.set([Math.max(textures.indexOf(t.texture), 0), Math.max(textureModes.indexOf(t.textureMode), 0),
      clamp(t.textureScale, 0.01, 10), t.textureAngle * rad], i);
    stroke.uTextureB.set([clamp(t.textureDepth), +(t.textureFrom === 'screen'), cut(shapes[k]), t.texture === 'custom' ? layer(t.textureMap) : -1], i);
    stroke.uPattern.set([+t.textureInvert, t.textureBrightness, t.textureContrast, +t.textureEachTip], i);
    stroke.uDepthRange.set([clamp(t.textureMinDepth), clamp(t.textureDepthJitter), t.textureMap ? t.textureMap.width / t.textureMap.height : 1, t.textureEachTip ? control(t.depthControl, t.depthSteps) : 0], i);

    const count = clamp(Math.round(t.count), 1, 16), spacing = clamp(t.spacing, 0, 10);
    // Bound vertex work even for dense ABRs on million-splat scenes.
    const budget = spacing ? Math.min(16, Math.ceil(2 / spacing) * count + count) : count;
    copies = Math.max(copies, budget);
    dabs ||= !!(spacing || count > 1 || t.scatter || t.roundness !== 1 || t.roundnessJitter || t.flipX || t.flipY ||
      t.flipXJitter || t.flipYJitter || t.opacityJitter || t.flow !== 1 || t.flowJitter || t.hueJitter ||
      t.saturationJitter || t.brightnessJitter || t.purity || t.sizeControl !== 'off' || t.angleControl !== 'off' || t.roundnessControl !== 'off' ||
      t.opacityControl !== 'off' || t.flowControl !== 'off' || (t.textureEachTip && t.depthControl !== 'off') || t.buildUp);
    stroke.uDab.set([spacing, count, clamp(t.scatter, 0, 10) * (t.bothAxes ? -1 : 1), clamp(t.countJitter)], i);
    stroke.uShapeDynamics.set([clamp(t.roundness, 0.01), clamp(t.roundnessJitter), clamp(t.minimumRoundness),
      clamp(t.minimumDiameter)], i);
    stroke.uFlip.set([+t.flipX, +t.flipY, +t.flipXJitter, +t.flipYJitter], i);
    stroke.uTransfer.set([clamp(t.flow), clamp(t.flowJitter), clamp(t.opacityJitter),
      clamp(t.minimumOpacity)], i);
    stroke.uColorDynamics.set([t.hueJitter * Math.PI, t.saturationJitter, t.brightnessJitter, t.purity], i);
    const head = shapes[k] === 'stamp' ? layer(t.head) : -1;
    stroke.uHead.set([head, clamp(t.hardness), head >= 0 && t.head ? t.head.width / t.head.height : 1, budget], i);
    finish ||= t.noise || t.wetEdges;
    stroke.uFinish.set([+t.noise, +t.wetEdges, +t.buildUp, clamp(t.minimumFlow)], i);
    if (t.dualBrush) {
      stroke.uDual.set([SHAPES[t.dualShape] ?? 15, t.dualShape === 'stamp' ? layer(t.dualHead) : -1,
        maskModes.indexOf(t.dualMode) + 3, clamp(t.dualSize, 0.01, 5)], i);
      stroke.uDualDab.set([clamp(t.dualSpacing, 0, 10), clamp(Math.round(t.dualCount), 1, 16),
        clamp(t.dualScatter, 0, 10) * (t.dualBothAxes ? -1 : 1), +t.dualFlip], i);
      stroke.uDualTip.set([t.dualAngle * rad, clamp(t.dualRoundness, 0.01), clamp(t.dualHardness), cut(t.dualShape)], i);
    }
  });
  const sample = sampleColour && list.some(t => t.sampleColor > 0 || t.sampleColorJitter > 0);
  return { rules, shapes, list, sample, tip, tint, jitter, paint, gaussianShape, gaussianJitter, gaussianPosition,
    detail, stroke, urls, copies, dabs, finish };
}
export type BrushTips = ReturnType<typeof brushTips>;
