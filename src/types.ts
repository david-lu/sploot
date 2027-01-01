import type { BrushMask, MaskMode, textureModes, textures } from './brushes/catalog';
import { effectPresets, type ColorEffect } from './grade';
import type { Volumetric } from './volumetric';

/**
 * Splats in a flat, renderer-agnostic layout. Every loader produces this,
 * and you can build one yourself to render procedural content.
 */
export interface SplatData {
  count: number;
  /** Optional nonzero surface IDs. Simplification and colour smoothing keep parts separate. */
  surfaceIds?: Uint32Array;
  /** xyz per splat, world units. */
  positions: Float32Array;
  /** Per-axis standard deviation (linear, not log), xyz per splat. */
  scales: Float32Array;
  /** Unit quaternion per splat, stored as w, x, y, z. */
  rotations: Float32Array;
  /** RGBA per splat, 0-255. Alpha is the splat's opacity. */
  colors: Uint8Array;
  /**
   * Optional 0-1 rank of each splat's elongation within its scene, which
   * picks its brush (round splats → `roundShape`, long ones → `longShape`).
   * Computed when packing if absent. `simplifySplats` sets it so merged
   * splats keep the brush of the splats they were made from.
   */
  elongationRank?: Float32Array;
  /**
   * How many splats at the end are the scene's environment: the sky and far
   * surroundings a streamed SOG ships apart from its levels of detail
   * (`environment` in `lod-meta.json`). These splats draw in the back layer.
   */
  environment?: number;
}

/**
 * Scanned brushes (real strokes, from a CC0 set of scans; see
 * scripts/bake-brushes.mjs): `oil` (loaded flat-brush slabs), `sweep` (curved,
 * tapering strokes), `dry` (streaky dry brush), `dab` (round blots) and
 * `splatter` (ink splats). Each is the scan stretched over the splat.
 *
 * Procedural: `flat`, `round`, `comet`: oil-style strokes. `watercolor`: transparent
 * splotches with pooled edges.
 *
 * Pencils, in the splat's colour (use a grey `tint` for graphite):
 * `pencil`, a round graphite dab with a grainy edge, `scratch`, a scanned
 * bundle of strokes, and `crosshatch`, a
 * bundle laid at 45° to the tip's angle (on screen) and, where the colour is
 * dark, another across it (round ones).
 * Cut-outs, flat shapes stretched over the splat, made to be solid with a
 * halftone texture (`texture: 'dots'`, dots growing with opacity): `circle`,
 * `square`, `cluster` (a few circles) and `blob` (soft and grainy, fading
 * out, so all halftone toward its edge).
 * `stamp` uses a sampled PNG mask or a computed hard or soft round tip.
 * `splat`: the plain Gaussians, for comparing against the painted look.
 */
export type BrushShape =
  | 'oil' | 'sweep' | 'dry' | 'dab' | 'splatter'
  | 'flat' | 'round' | 'comet' | 'watercolor' | 'pencil' | 'crosshatch' | 'scratch'
  | 'circle' | 'square' | 'cluster' | 'blob' | 'splat' | 'stamp'
  /** No brush: the splats it is for aren't painted at all. */
  | 'none';

/**
 * One entry of `BrushSettings.rules`: a brush, and the splats it is for.
 * Only screen angle and screen size change with the camera.
 */
export interface BrushRule {
  brush: BrushShape;
  /**
   * Conditions; none = every splat. Read in order, with `and` binding
   * tighter than `or`. Use `{ on: 'group', when: [...] }` for parentheses.
   * `a, b, or c` means (a and b) or c.
   */
  when?: BrushCondition[];
  /** This rule's brush settings: shape, jitter and colour of its strokes. */
  tip?: BrushTip;
  /** Turned off: kept, with its settings, but it paints nothing (its splats go on down the list). */
  off?: boolean;
}

export type BrushControl = 'off' | 'pressure' | 'tilt' | 'rotation' | 'wheel' | 'fade';

/**
 * One brush's own settings, like Photoshop's brush panel: the shape of its
 * strokes (Brush Tip Shape), how much they vary (Shape and Color Dynamics)
 * and their colour. The default brush (`BrushSettings.tip`) and every rule
 * have one. See `tipDefaults` for the defaults by shape.
 */
export interface BrushTip {
  /** For stamp brushes, null gives a computed round tip. */
  head?: BrushMask | null;
  /** Name of the selected library preset, when different from the head. */
  brushName?: string;
  /** Relative to the projected splat. Zero spacing stretches one mark across the stroke. */
  size?: number;
  spacing?: number;
  roundness?: number;
  hardness?: number;
  flipX?: boolean;
  flipY?: boolean;
  shapeDynamics?: boolean;
  /** Pressure defaults to the projected splat opacity. Pose can supply a constant input. */
  sizeControl?: BrushControl;
  sizeSteps?: number;
  angleControl?: BrushControl;
  angleSteps?: number;
  roundnessControl?: BrushControl;
  roundnessSteps?: number;
  minimumDiameter?: number;
  roundnessJitter?: number;
  minimumRoundness?: number;
  flipXJitter?: boolean;
  flipYJitter?: boolean;
  scattering?: boolean;
  scatter?: number;
  bothAxes?: boolean;
  count?: number;
  countJitter?: number;
  scatterControl?: BrushControl;
  scatterSteps?: number;
  countControl?: BrushControl;
  countSteps?: number;
  colorDynamics?: boolean;
  hueJitter?: number;
  saturationJitter?: number;
  brightnessJitter?: number;
  purity?: number;
  tintJitter?: number;
  transfer?: boolean;
  opacityControl?: BrushControl;
  opacitySteps?: number;
  minimumOpacity?: number;
  flowControl?: BrushControl;
  flowSteps?: number;
  minimumFlow?: number;
  colorPerTip?: boolean;
  brushPose?: boolean;
  overridePressure?: boolean;
  posePressure?: number;
  poseTiltX?: number;
  poseTiltY?: number;
  poseRotation?: number;
  poseWheel?: number;
  opacityJitter?: number;
  flow?: number;
  flowJitter?: number;
  noise?: boolean;
  wetEdges?: boolean;
  buildUp?: boolean;
  textureEnabled?: boolean;
  textureMap?: BrushMask | null;
  textureInvert?: boolean;
  textureBrightness?: number;
  textureContrast?: number;
  textureEachTip?: boolean;
  textureDepthJitter?: number;
  textureMinDepth?: number;
  depthControl?: BrushControl;
  depthSteps?: number;
  protectTexture?: boolean;
  dualBrush?: boolean;
  dualShape?: BrushShape;
  dualHead?: BrushMask | null;
  dualMode?: MaskMode;
  dualSize?: number;
  dualSpacing?: number;
  dualScatter?: number;
  dualCount?: number;
  dualBothAxes?: boolean;
  dualFlip?: boolean;
  dualAngle?: number;
  dualRoundness?: number;
  dualHardness?: number;
  /** Stroke width × this, of the width the splat projects to. Default 1. */
  width?: number;
  /** Stroke length × this, of the splat's projected length. Default 1. */
  length?: number;
  /** Degrees, counter-clockwise. Default 0. */
  angle?: number;
  /**
   * How far strokes are locked to `angle` on screen, 0-1. 0 (default): `angle`
   * turns each stroke from its splat's direction (Photoshop's angle control
   * set to Direction). 1: every stroke lies at `angle` on screen, like hatching
   * (control off). In between, each turns that share of the way from its
   * splat's direction to the screen angle.
   */
  angleLock?: number;
  /** How much strokes curve, 0-1. Default 0.25, or 0 for pencil. */
  bend?: number;

  /** Random size variation per stroke, 0-2. Default 0.35. */
  sizeJitter?: number;
  /** Random rotation per stroke, up to ± this many degrees. Default 9, or 0 for pencil. */
  angleJitter?: number;
  /** Hue, saturation and brightness variation per stroke, plus unmixed-paint streaks within one, 0-1. Default 0.35. */
  colorJitter?: number;

  /**
   * How much each stroke takes the colour the plain Gaussian render has where
   * its splat lies, instead of the splat's own colour, 0-1 (default 0.7).
   * Overlapping transparent splats average into one even colour in the
   * Gaussian render; painted one by one, each shows its own colour as a
   * blotch. 0 keeps every splat's own colour.
   */
  sampleColor?: number;
  /** Blend from the brush's opacity response to the splat's opacity and Gaussian falloff, 0-1. Default 1 for pencil, otherwise 0. */
  sampleOpacity?: number;
  /** Blend from the brush's angle, bend and size to the projected Gaussian ellipse, 0-1. Default 1 for pencil, otherwise 0. */
  sampleShape?: number;
  /** Random variation of the Gaussian mix on each splat, ±0–1, clamped to the slider range. */
  sampleColorJitter?: number;
  sampleOpacityJitter?: number;
  sampleShapeJitter?: number;
  /** Parts inherit Shape and its jitter. Length and width amounts above 1 scale the projected dimension, up to 2. */
  sampleShapeParts?: Partial<Record<GaussianShapePart, { amount?: number; jitter?: number }>> | null;
  /** Tint colour (CSS hex), blended like Photoshop's Color mode: its hue and saturation, the splat's lightness. */
  tint?: string;
  /** How much of the tint, 0-1. Default 0. */
  tintAmount?: number;
  /** Multiplier on the splat's opacity. Default 1. */
  opacity?: number;
  /** Opacity curve: below 1 makes faint splats more solid. Default 0.8. */
  opacityGamma?: number;

  /**
   * Paint texture inside strokes: bristle streaks, dry brush, relief and
   * unmixed tint; watercolour blooms, granulation and pooled rims; pencil
   * paper tooth. Off (default) paints every stroke as a solid shape, which
   * stays steady while the camera moves. The settings marked *detail* need it.
   */
  detail?: boolean;
  /** Visibility of bristle streaks, 0-1 (*detail*). Default 0.6. */
  bristles?: number;
  /** Bristles per px of stroke width. Default 0.35. */
  bristleDensity?: number;
  /** Raggedness of the stroke's edges and ends, 0-1. Default 0.5. */
  roughness?: number;
  /** How much paint runs out toward the end of the stroke, 0-1 (*detail*). Default 0.35. */
  dryness?: number;
  /** Fake paint relief: streak and ridge shading, 0-1 (*detail*). Default 0.5. */
  impasto?: number;
  /** Edge feather, in units of stroke half-width, 0-1. Default 0.15. */
  softness?: number;
  /** Watercolour wash opacity, 0-1 (*detail*). Default 0.55. */
  wash?: number;
  /** Darkness of the pigment pooled at a watercolour splotch's edge, 0-1 (*detail*). Default 0.25. */
  rim?: number;
  /**
   * Texture, like Photoshop's brush Texture, laid over the stroke and
   * combined with it by `textureMode`: `'none'` (default), `'dots'`,
   * `'squares'`, `'lines'`, `'charcoal'` (a scan of charcoal hatching on laid
   * paper), `'noise'` (fine, even grain) or `'custom'` with a `textureMap`.
   * The cut-out brushes
   * are made for a dot halftone.
   */
  texture?: typeof textures[number];
  /**
   * How the texture combines with the stroke:
   * - `'halftone'` (default): solid wherever the stroke's opacity beats the
   *   texture, so its marks grow with opacity: nothing is see-through.
   * - `'and'`: only on the texture's marks (their size is `textureDepth`).
   * - `'subtract'`: everywhere but on them.
   * - `'multiply'`: the texture fades the stroke by `textureDepth`.
   */
  textureMode?: typeof textureModes[number];
  /** The texture's pitch, of the stroke's width (0.01-10). Bigger strokes get bigger marks. Default 0.2. */
  textureScale?: number;
  /** The texture's angle, in degrees, counter-clockwise from the stroke (or the screen: `textureFrom`). Default 45. */
  textureAngle?: number;
  /**
   * What `textureAngle` is measured from: each `stroke`, so the texture turns
   * with it (default), or the `screen`, so it runs the same way across the
   * whole picture, like a print. Either way it moves with its stroke.
   */
  textureFrom?: 'stroke' | 'screen';
  /** For `'and'` and `'subtract'`, how much of each cell the marks cover; for `'multiply'`, how strong (0-1). Default 0.5. */
  textureDepth?: number;
}

/** How much a brush follows each part of the projected ellipse. */
export type GaussianShapePart = 'length' | 'width' | 'angle' | 'straightness' | 'position';

/** A brush tip's settings when left out. */
export const defaultTip: Required<BrushTip> = {
  head: null, brushName: '',
  size: 1, spacing: 0, roundness: 1, hardness: 1, flipX: false, flipY: false,
  shapeDynamics: true, sizeControl: 'off', minimumDiameter: 0,
  sizeSteps: 5, angleControl: 'off', angleSteps: 5, roundnessSteps: 5, roundnessControl: 'off',
  opacitySteps: 5, flowSteps: 5, minimumFlow: 0, minimumOpacity: 0, depthControl: 'off', depthSteps: 5,
  brushPose: false, overridePressure: false, posePressure: 1, poseTiltX: 0, poseTiltY: 0, poseRotation: 0, poseWheel: 1,
  colorPerTip: true,
  roundnessJitter: 0, minimumRoundness: 0.25, flipXJitter: false, flipYJitter: false,
  scattering: true, scatter: 0, bothAxes: false, count: 1, countJitter: 0,
  scatterControl: 'off', scatterSteps: 5, countControl: 'off', countSteps: 5,
  colorDynamics: true, hueJitter: 0, saturationJitter: 0, brightnessJitter: 0, purity: 0, tintJitter: 0,
  transfer: true, opacityControl: 'off', flowControl: 'off', opacityJitter: 0, flow: 1, flowJitter: 0,
  noise: false, wetEdges: false, buildUp: false,
  textureEnabled: true, textureMap: null, textureInvert: false, textureBrightness: 0, textureContrast: 0,
  textureEachTip: true, textureDepthJitter: 0, textureMinDepth: 0, protectTexture: false,
  dualBrush: false, dualShape: 'splatter', dualHead: null, dualMode: 'multiply',
  dualSize: 1, dualSpacing: 0, dualScatter: 0, dualCount: 1, dualBothAxes: false, dualFlip: false,
  dualAngle: 0, dualRoundness: 1, dualHardness: 1,
  width: 1,
  length: 1,
  angle: 0,
  angleLock: 0,
  bend: 0.25,
  sizeJitter: 0.35,
  angleJitter: 9,
  colorJitter: 0.35,
  sampleColor: 0.7,
  sampleOpacity: 0,
  sampleShape: 0,
  sampleColorJitter: 0, sampleOpacityJitter: 0, sampleShapeJitter: 0, sampleShapeParts: null,
  tint: '#3a3d45',
  tintAmount: 0,
  opacity: 1,
  opacityGamma: 0.8,
  detail: false,
  bristles: 0.6,
  bristleDensity: 0.35,
  roughness: 0.5,
  dryness: 0.35,
  impasto: 0.5,
  softness: 0.15,
  wash: 0.55,
  rim: 0.25,
  texture: 'none',
  textureMode: 'halftone',
  textureScale: 0.2,
  textureAngle: 45,
  textureFrom: 'stroke',
  textureDepth: 0.5,
};

const pencilTip = { ...defaultTip, bend: 0, angleJitter: 0, sampleOpacity: 1, sampleShape: 1 };
/** The pencil head follows the splat by default. Other tips keep their own shape and opacity response. */
export function tipDefaults(shape: BrushShape) {
  return shape === 'pencil' ? pencilTip : defaultTip;
}

/**
 * One test of a splat, strictly `value op threshold`. What it tests:
 * - `ratio`: 3D elongation, longest / middle axis (1 = round; 10 = a 10:1 needle).
 * - `opacity`: the splat's opacity, 0-1.
 * - `rank`: elongation as a 0-1 rank within the scene (0.7 = longer than 70%
 *   of the scene's splats). Captures differ a lot in how elongated their
 *   splats are, so this picks the same share of any scene.
 * - `screenAngle`: projected long axis in degrees counter-clockwise from
 *   the right, modulo 180. Horizontal is 0, vertical is 90.
 * - `screenSize`: length of the projected long axis (−2σ to +2σ) in CSS
 *   pixels, before brush settings, jitter or size limits.
 * - `random`: a repeatable number in [0, 1) per splat, shared by all rules.
 */
export interface ValueCondition {
  on: 'ratio' | 'opacity' | 'rank' | 'screenAngle' | 'screenSize' | 'random';
  op: '>' | '<';
  value: number;
  /** Joined to the condition before it by `or` instead of `and`. */
  or?: boolean;
}

/** What a colour condition can test, each as a range. */
export type ColorChannel = 'hue' | 'saturation' | 'brightness' | 'lightness' | 'opacity';
/** A range a colour condition tests, ends included; `off` keeps it but doesn't test it. */
export interface ChannelRange {
  min: number;
  max: number;
  off?: boolean;
}

/**
 * The splat's colour, as on a colour picker (HSV): each channel set (and not
 * off) must be in its range.
 * - `hue`, in degrees (0 red, 120 green, 240 blue). A range can wrap past red:
 *   `{ min: 330, max: 30 }` is the reds. Greys have no hue, so they're in no hue range.
 * - `saturation` and `brightness`, 0-1.
 * - `lightness`, how light it looks, 0-1 (luma, so yellow is lighter than blue).
 * - `opacity`, 0-1.
 */
export type ColorCondition = { on: 'color'; or?: boolean } & Partial<Record<ColorChannel, ChannelRange>>;

/** Parentheses. The group's own `or` joins it to the preceding condition outside it. */
export interface ConditionGroup {
  on: 'group';
  when: BrushCondition[];
  or?: boolean;
}

export type BrushCondition = ValueCondition | ColorCondition | ConditionGroup;

/**
 * How each splat is turned into a stroke. Lengths in px are screen pixels
 * (device pixels, so they stay consistent across pixel ratios).
 */
export interface BrushSettings {
  /** Default brush: for splats that no rule matches. */
  shape: BrushShape;
  /**
   * Brush rules, checked first to last; the first whose conditions hold
   * gives the splat its brush. At most 8 rules and 16 alternatives in all
   * after distributing `and` over parenthesised `or` groups.
   */
  rules: BrushRule[];

  /**
   * A painter's brush set, in px. When non-empty, each stroke snaps to the
   * nearest brush (in log space), so the image is made of a few distinct
   * stroke thicknesses instead of a continuum. Up to 8 sizes.
   */
  brushSizes: number[];
  /** Clamp on final stroke width, px. */
  minWidth: number;
  maxWidth: number;
  /**
   * Thins out splats smaller than the smallest stroke, 0 (off) to 1.
   * Such a splat still becomes a minimum-size stroke that paints far more
   * area than the splat itself; large scenes are mostly these. Each is kept
   * at random so that they paint about 1 / thinning times the splats' own
   * area (0.5: twice). Faster, with little visible change.
   */
  thinning: number;

  /** Strokes are at least this many times longer than they are wide. */
  minAspect: number;
  /** Clamp on final stroke length, px. */
  maxLength: number;

  /** Maximum pencil thickness in CSS px at sampleShape 0, before width and jitter. */
  pencilWidth: number;
  /** The default brush's own settings: shape, jitter and colour of its strokes (rules have their own). */
  tip?: BrushTip;
  /**
   * Colour effects that come with these settings, a preset's look (see
   * `SplootViewer.setEffects`). `setBrush` applies them to the viewer
   * instead of keeping them in the brush; switching to a preset that has
   * none clears the effects.
   */
  effects?: ColorEffect[];
  /**
   * Opacity, tint and blur by distance that come with these settings (see
   * `SplootViewer.setVolumetric`). Like `effects`, `setBrush` applies it to
   * the viewer instead of keeping it in the brush; switching to a preset
   * without it turns volumetric off (its keypoints kept).
   */
  volumetric?: Partial<Volumetric>;
}

export const defaultBrush: BrushSettings = {
  shape: 'oil',
  rules: [
    // The faintest splats aren't painted; pencil for very long ones; faint
    // ones as watercolour with a noise grain; the longest as dry brush with
    // charcoal grain; blots for the roundest.
    { brush: 'none', when: [{ on: 'opacity', op: '<', value: 0.2 }] },
    { brush: 'pencil', when: [{ on: 'ratio', op: '>', value: 18.9 }] },
    { brush: 'watercolor', when: [{ on: 'opacity', op: '<', value: 0.37 }], tip: { texture: 'noise' } },
    { brush: 'dry', when: [{ on: 'rank', op: '>', value: 0.7 }], tip: { texture: 'charcoal' } },
    { brush: 'dab', when: [{ on: 'rank', op: '<', value: 0.3 }] },
  ],
  brushSizes: [],
  minWidth: 1.5,
  maxWidth: 120,
  thinning: 0.5,
  minAspect: 2.5,
  maxLength: 400,
  pencilWidth: 1.3,
};

/**
 * Filling the bare paper the strokes leave in small gaps with the colours
 * around them (see `SplootViewer.setFill`). Kept apart from the brush:
 * presets don't change it. Sploot mode only.
 */
export interface FillOptions {
  /**
   * Fill gaps up to about this many CSS px across (0 = off, the default; 24
   * is a good start). Larger empty areas stay paper, the fill fading out
   * into them along the paint's outline.
   */
  gaps: number;
  /** How much the fill covers, 0-1 (default 1); below 1 the paper shows through, like a thin wash. */
  opacity: number;
  /** How far around a gap its colours are averaged, × the gap size, 0.25-3 (default 1): less keeps more local colour, more blends smoother. */
  spread: number;
  /** Feather where the fill meets bare paper, 0-1 (default 0: the narrowest, about a quarter of the gap size). */
  softness: number;
  /** Break the fill up with a grainy, scumbled texture, 0-1 (default 0: flat). */
  texture: number;
  /**
   * Underpaint the bare paper that isn't a gap with the plain Gaussian render,
   * wherever that is covered (default false). It fills holes too big for
   * `gaps` where a scan is thin, but the Gaussians' soft edges reach past the
   * strokes, so it also leaves a solid rim round the outline of a subject.
   */
  backfill: boolean;
  /**
   * Fill only gaps the paint closes all the way round (default false). Off,
   * any paper the strokes nearly close is filled, notches and bays along an
   * outline too; on, paper with a way out to the open paper beyond stays
   * paper (up to about 6 gap sizes along the way: the far end of a longer
   * crack still fills).
   */
  enclosedOnly: boolean;
  /**
   * Background interpolation, CSS px (default 0: off). The paper left empty
   * past the gaps (and the underpaint) fades from the colour of the paint
   * beside it into the background (the paper colour or the sky) over this
   * many px out from the paint, so the painting's edges melt into what's
   * behind instead of stopping.
   */
  backgroundBlend: number;
}

export const defaultFill: FillOptions = { gaps: 0, opacity: 1, spread: 1, softness: 0, texture: 0, backfill: false, enclosedOnly: false, backgroundBlend: 0 };

const single = { rules: [] };

/** A preset whose tip settings hold for its default brush and all its rules. */
function allTips(tip: BrushTip, p: Partial<BrushSettings>): Partial<BrushSettings> {
  return { ...p, tip: { ...tip, ...p.tip }, rules: p.rules?.map((r) => ({ ...r, tip: { ...tip, ...r.tip } })) };
}

// Keep each mark centred and turned along its projected splat. Change the
// pencil's footprint with length and width, and leave direction alone.
const pencilGrain = { sampleShape: 1, angleJitter: 0, detail: true, roughness: 0.72, dryness: 0.95 };
const colouredPencil = {
  ...pencilGrain, length: 1.25, sizeJitter: 0.22,
  sampleOpacity: 0.12, opacity: 1.7, opacityGamma: 0.68, sampleColor: 0.42, colorJitter: 0.32,
};

/** Ready-made looks; merge over `defaultBrush`. */
export const brushPresets: Record<string, Partial<BrushSettings>> = {
  mixed: {
    shape: 'oil',
    tip: {
      brushName: 'Oil', size: 0.6, minimumRoundness: 0.23, width: 0.66, angle: 162, sizeJitter: 0, angleJitter: 0,
      sampleOpacity: 0.15, sampleShape: 1, sampleShapeParts: { length: { amount: 1.037 }, width: { amount: 0.183 } },
      texture: 'charcoal', textureMode: 'multiply', textureScale: 1.34,
    },
    rules: [
      { brush: 'none', when: [{ on: 'opacity', op: '<', value: 0.2 }] },
      { brush: 'watercolor', when: [{ on: 'opacity', op: '<', value: 0.4 }], tip: {
        sampleColor: 0.39, sampleOpacity: 0.38, sampleShapeJitter: 0.7,
        sampleShapeParts: { position: { jitter: 1 }, straightness: { jitter: 1 }, angle: { jitter: 1 } },
        texture: 'charcoal', textureMode: 'and',
      } },
      { brush: 'dry', when: [{ on: 'ratio', op: '>', value: 2.5 }], tip: {
        shapeDynamics: false, scattering: false, colorDynamics: false, transfer: false,
        width: 0.33, sampleOpacity: 0.46, sampleShape: 1, sampleShapeParts: { width: { amount: 0.769 } },
        texture: 'charcoal',
      } },
    ],
  },
  /**
   * Impressionist: splatter strokes, one brush throughout, with charcoal
   * grain, bristles and relief, strong opacity and half the colour from the
   * splats' own; fewer tiny splats thinned out.
   */
  impressionist: {
    ...single,
    shape: 'splatter',
    thinning: 0.25,
    tip: {
      width: 0.85, length: 1.05, bend: 0.47, sizeJitter: 0, colorJitter: 0.36, sampleColor: 0.37, opacity: 1.44,
      bristles: 0.51, impasto: 0.7, texture: 'charcoal',
    },
  },
  splatter: { ...single, shape: 'splatter', tip: { width: 1.1 } },
  watercolor: {
    ...single,
    shape: 'watercolor',
    tip: { width: 1.1, colorJitter: 0.4, roughness: 0.6, softness: 0.2, wash: 0.5 },
  },
  ponyo: {
    shape: 'pencil', pencilWidth: 4, minWidth: 2, maxWidth: 130, thinning: 0.4,
    tip: {
      ...colouredPencil, width: 0.74, sampleShapeParts: { length: { amount: 0.82 }, width: { amount: 0.38 } },
    },
    rules: [
      // Filter before choosing a tip so faint, long splats never become dark outlines.
      { brush: 'none', when: [{ on: 'opacity', op: '<', value: 0.12 }] },
      { brush: 'pencil', when: [{ on: 'opacity', op: '<', value: 0.4 }], tip: {
        ...pencilGrain, dryness: 0.54, sampleOpacity: 0.76,
        opacity: 1.1, opacityGamma: 0.95, sampleColor: 0.67, colorJitter: 0.18,
      } },
      // Broad, lightly grained sky and water. Keep the full ellipse for coverage.
      { brush: 'pencil', when: [{ on: 'color', hue: { min: 172, max: 245 }, brightness: { min: 0.57, max: 1 } }], tip: {
        ...pencilGrain, roughness: 0.55, dryness: 0.35, sampleOpacity: 0.38,
        opacity: 1.27, opacityGamma: 0.82, sampleColor: 0.75, colorJitter: 0.13,
      } },
      { brush: 'pencil', when: [{ on: 'rank', op: '>', value: 0.69 }], tip: {
        ...colouredPencil, width: 0.7, sampleShapeParts: { length: { amount: 0.85 }, width: { amount: 0.22 } },
      } },
      { brush: 'scratch', when: [{ on: 'color', hue: { min: 53, max: 162 }, saturation: { min: 0.25, max: 1 } }], tip: {
        ...pencilGrain, width: 0.92, length: 1.06, sizeJitter: 0.31, bend: 0.45,
        sampleShapeParts: { length: { amount: 0.47 }, width: { amount: 0.28 }, straightness: { amount: 0.5 } },
        sampleOpacity: 0.3, opacity: 1.64, opacityGamma: 0.81, sampleColor: 0.5, colorJitter: 0.36,
      } },
    ],
  },
  /** A pencil sketch: lines for long splats, crosshatching for round ones, scribbles in between. */
  pencil: allTips({ angleJitter: 6, opacityGamma: 0.6, colorJitter: 0 }, {
    shape: 'scratch',
    rules: [
      { brush: 'pencil', when: [{ on: 'rank', op: '>', value: 0.65 }] },
      { brush: 'crosshatch', when: [{ on: 'rank', op: '<', value: 0.35 }] },
    ],
  }),
  /** Streaky dry brush, with charcoal grain cut out of the strokes. */
  dryBrush: { ...single, shape: 'dry', tip: { width: 1.3, texture: 'charcoal', textureMode: 'subtract', textureDepth: 0.35 } },
  /**
   * Cut-outs: thin squares, all upright on screen and solid; dotted blobs
   * for the faintest splats; squares with fine lines for the roundest.
   */
  graphic: {
    shape: 'square',
    tip: { width: 0.35, length: 0.5, angle: 90, angleLock: 1, sizeJitter: 0, angleJitter: 0, colorJitter: 0, sampleColor: 0.82, opacityGamma: 1 },
    rules: [
      { brush: 'blob', when: [{ on: 'opacity', op: '<', value: 0.1 }],
        tip: { sizeJitter: 0.2, angleJitter: 4, colorJitter: 0.1, opacityGamma: 1, texture: 'dots' } },
      { brush: 'square', when: [{ on: 'rank', op: '<', value: 0.4 }],
        tip: { sizeJitter: 0.2, angleJitter: 4, colorJitter: 0.1, opacityGamma: 1, texture: 'lines', textureMode: 'and', textureScale: 0.06 } },
    ],
  },
  /** Every stroke at 45° on screen. */
  hatching: {
    ...single,
    shape: 'comet',
    brushSizes: [1.5, 3],
    minAspect: 6,
    tip: {
      length: 1.36, angle: 45, angleLock: 1, sizeJitter: 0.2, angleJitter: 6, bend: 0.05, opacityGamma: 0.7,
      bristles: 0, roughness: 0.1, dryness: 0, impasto: 0, softness: 0.1,
    },
  },
};

// Give each built-in its own editable copy of the default Effects preset.
for (const preset of Object.values(brushPresets)) preset.effects = effectPresets.vivid();
