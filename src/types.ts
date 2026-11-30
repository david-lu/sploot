/**
 * Splats in a flat, renderer-agnostic layout. Every loader produces this,
 * and you can build one yourself to render procedural content.
 */
export interface SplatData {
  count: number;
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
 * Pencils, scanned pencil marks in the splat's colour (a grey `tint` makes them graphite):
 * `pencil`, a single line along the splat, at most `pencilWidth` thick (for long
 * ones); `scratch`, a bundle of strokes over it (in between); `crosshatch`, a
 * bundle laid at `hatchAngle` and, where the colour is dark, another across it
 * (round ones).
 * `splat`: the plain Gaussians, for comparing against the painted look.
 */
export type BrushShape =
  | 'oil' | 'sweep' | 'dry' | 'dab' | 'splatter'
  | 'flat' | 'round' | 'comet' | 'watercolor' | 'pencil' | 'crosshatch' | 'scratch' | 'splat';

/**
 * One entry of `BrushSettings.rules`: a brush, and the splats it is for.
 * What the conditions test is fixed per splat, so a splat's brush never
 * changes as the camera moves.
 */
export interface BrushRule {
  brush: BrushShape;
  /**
   * Conditions; none = every splat. Read in order, with `and` binding
   * tighter than `or` (a condition with `or: true` starts a new group):
   * `a, b, or c` means (a and b) or c.
   */
  when?: BrushCondition[];
  /** The brush tip: size, angle and tint of this rule's strokes. */
  tip?: BrushTip;
}

/**
 * A brush's tip, like Photoshop's Brush Tip Shape: it scales, turns and
 * tints the strokes of one brush (a rule's, or the default brush's), on top
 * of the brush settings that hold for all of them.
 */
export interface BrushTip {
  /** Stroke width × this. Default 1. */
  width?: number;
  /** Stroke length × this. Default 1. */
  length?: number;
  /** Degrees, counter-clockwise. Default 0. */
  angle?: number;
  /**
   * `'splat'` (default): `angle` turns each stroke from its splat's direction.
   * `'screen'`: every stroke lies at `angle` on screen.
   */
  angleFrom?: 'splat' | 'screen';
  /** Tint colour (CSS hex), blended like Photoshop's Color mode: its hue and saturation, the splat's lightness. */
  tint?: string;
  /** How much of the tint, 0-1. Default 0. */
  tintAmount?: number;
}

/**
 * One test of a splat, strictly `value op threshold`. What it tests:
 * - `ratio`: 3D elongation, longest / middle axis (1 = round; 10 = a 10:1 needle).
 * - `opacity`: the splat's opacity, 0-1.
 * - `rank`: elongation as a 0-1 rank within the scene (0.7 = longer than 70%
 *   of the scene's splats). Captures differ a lot in how elongated their
 *   splats are, so this picks the same share of any scene.
 */
export interface BrushCondition {
  on: 'ratio' | 'opacity' | 'rank';
  op: '>' | '<';
  value: number;
  /** Joined to the condition before it by `or` instead of `and`. */
  or?: boolean;
}

/**
 * How each splat is turned into a stroke. Lengths in px are screen pixels
 * (device pixels, so they stay consistent across pixel ratios).
 */
export interface BrushSettings {
  /** Default brush: for splats that no rule matches. */
  shape: BrushShape;
  /**
   * Brush rules, checked first to last; the first whose conditions hold
   * gives the splat its brush. At most 8, with at most 16 `or` groups in all.
   */
  rules: BrushRule[];

  /** Multiplier on the width the splat projects to on screen. */
  thickness: number;
  /**
   * A painter's brush set, in px. When non-empty, each stroke snaps to the
   * nearest brush (in log space), so the image is made of a few distinct
   * stroke thicknesses instead of a continuum. Up to 8 sizes.
   */
  brushSizes: number[];
  /** Random per-stroke thickness variation, 0-1. */
  thicknessJitter: number;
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
  /**
   * Deal with splats the plain Gaussian render hides (default true): drop
   * those that show nowhere, and paint those that mostly hide in the colour
   * the render has where they show. Captures have many splats inside objects
   * whose bigger, longer strokes would otherwise poke out past the surface
   * in front, in arbitrary colours.
   */
  hideOccluded: boolean;
  /**
   * How much each stroke takes the colour the plain Gaussian render has where
   * its splat lies, instead of the splat's own colour, 0-1 (default 0.7).
   * Overlapping transparent splats average into one even colour in the
   * Gaussian render; painted one by one, each shows its own colour as a
   * blotch. 0 keeps every splat's own colour.
   */
  sampleColor: number;

  /** Multiplier on the splat's projected length. */
  length: number;
  /** Strokes are at least this many times longer than they are wide. */
  minAspect: number;
  /** Clamp on final stroke length, px. */
  maxLength: number;

  /** Random rotation per stroke (and watercolour splotch), up to ± this many radians. */
  angleJitter: number;
  /** 0 = follow splat orientation, 1 = all strokes at `hatchAngle`. */
  hatch: number;
  /** Screen-space hatch direction, radians (also the `crosshatch` brush's). */
  hatchAngle: number;
  /** How much strokes curve, 0-1. */
  bend: number;

  /**
   * Paint texture inside strokes: bristle streaks, dry brush, relief and
   * unmixed tint; watercolour blooms, granulation and pooled rims; pencil
   * paper tooth and multiple lines. Off (default) paints every stroke as a
   * solid shape, which stays steady while the camera moves.
   */
  texture: boolean;
  /** Visibility of bristle streaks, 0-1 (with `texture`). */
  bristles: number;
  /** Bristles per px of stroke width. */
  bristleDensity: number;
  /** Raggedness of the stroke's edges and ends, 0-1. */
  roughness: number;
  /** How much paint runs out toward the end of the stroke, 0-1. */
  dryness: number;
  /** Watercolour wash opacity, 0-1. */
  wash: number;
  /** Darkness of the pigment pooled at a watercolour splotch's edge, 0-1. */
  rim: number;
  /** Most a pencil line may be thick, CSS px. */
  pencilWidth: number;
  /** The default brush's tip (rules have their own). */
  tip?: BrushTip;
  /**
   * Fill gaps between strokes up to this many CSS px across with the colours
   * around them (0 = off). Larger empty areas stay paper.
   */
  fillGaps?: number;
  /** Fake paint relief: streak and ridge shading, 0-1. */
  impasto: number;
  /** Edge feather, in units of stroke half-width, 0-1. */
  softness: number;

  /** Multiplier on splat opacity. */
  opacity: number;
  /** Opacity curve; < 1 makes faint splats more solid. */
  opacityGamma: number;
  /** Per-stroke hue, saturation and brightness variation, plus unmixed-paint streaks within a stroke, 0-1. */
  colorJitter: number;
  /** Saturation multiplier. */
  saturation: number;
  /** Brightness multiplier on stroke colour. */
  brightness: number;
  /** Limit each colour channel to this many levels, for a flat, poster-like palette. 0 = off. */
  posterize: number;
}

export const defaultBrush: BrushSettings = {
  shape: 'oil',
  rules: [
    { brush: 'watercolor', when: [{ on: 'opacity', op: '<', value: 0.25 }] },
    { brush: 'dry', when: [{ on: 'rank', op: '>', value: 0.7 }] },
    { brush: 'dab', when: [{ on: 'rank', op: '<', value: 0.3 }] },
  ],
  thickness: 1,
  brushSizes: [],
  thicknessJitter: 0.35,
  minWidth: 1.5,
  maxWidth: 120,
  thinning: 0.5,
  hideOccluded: true,
  sampleColor: 0.7,
  length: 1.1,
  minAspect: 2.5,
  maxLength: 400,
  angleJitter: 0.15,
  hatch: 0,
  hatchAngle: Math.PI / 4,
  bend: 0.25,
  texture: false,
  bristles: 0.6,
  bristleDensity: 0.35,
  roughness: 0.5,
  dryness: 0.35,
  impasto: 0.5,
  softness: 0.15,
  wash: 0.55,
  rim: 0.25,
  pencilWidth: 1.3,
  fillGaps: 0,
  opacity: 1,
  opacityGamma: 0.8,
  colorJitter: 0.35,
  saturation: 1.1,
  brightness: 1,
  posterize: 0,
};

const single = { rules: [] };

/** Ready-made looks; merge over `defaultBrush`. */
export const brushPresets: Record<string, Partial<BrushSettings>> = {
  /** Scanned oil strokes; watercolour for faint splats, dry brush for the longest, blots for the roundest. */
  mixed: {},
  oil: { ...single },
  splatter: { ...single, shape: 'splatter', thickness: 1.1 },
  /** The procedural mix: oil strokes, watercolour splotches, pencil lines. */
  classic: {
    shape: 'flat',
    rules: [
      { brush: 'pencil', when: [{ on: 'rank', op: '>', value: 0.7 }] },
      { brush: 'watercolor', when: [{ on: 'rank', op: '<', value: 0.3 }] },
    ],
  },
  watercolor: {
    ...single,
    shape: 'watercolor',
    thickness: 1.1,
    roughness: 0.6,
    softness: 0.2,
    wash: 0.5,
    colorJitter: 0.4,
    saturation: 1.2,
  },
  /** A pencil sketch: lines for long splats, crosshatching for round ones, scribbles in between. */
  pencil: {
    shape: 'scratch',
    rules: [
      { brush: 'pencil', when: [{ on: 'rank', op: '>', value: 0.65 }] },
      { brush: 'crosshatch', when: [{ on: 'rank', op: '<', value: 0.35 }] },
    ],
    length: 1.1,
    angleJitter: 0.1,
    opacityGamma: 0.6,
    colorJitter: 0,
  },
  sketchbook: {
    shape: 'round',
    rules: [
      { brush: 'watercolor', when: [{ on: 'rank', op: '<', value: 0.5 }] },
      { brush: 'pencil', when: [{ on: 'rank', op: '>', value: 0.5 }], tip: { tint: '#3a3d45', tintAmount: 0.75 } },
    ],
    wash: 0.45,
    bristles: 0.3,
    impasto: 0.2,
  },
  /** Bright, saturated dabs and short strokes with lots of colour and size jitter. */
  impressionist: {
    shape: 'dab',
    rules: [
      { brush: 'watercolor', when: [{ on: 'opacity', op: '<', value: 0.2 }] },
      { brush: 'oil', when: [{ on: 'rank', op: '>', value: 0.6 }] },
    ],
    thickness: 1.15,
    thicknessJitter: 0.7,
    length: 1,
    angleJitter: 0.5,
    bend: 0.4,
    colorJitter: 0.8,
    saturation: 1.45,
    brightness: 1.12,
  },
  ink: {
    ...single,
    shape: 'comet',
    thickness: 0.7,
    thicknessJitter: 0.5,
    minAspect: 4,
    length: 1.4,
    bend: 0.35,
    bristles: 0,
    roughness: 0.2,
    dryness: 0,
    impasto: 0,
    softness: 0.05,
    opacityGamma: 0.6,
    colorJitter: 0.15,
  },
  dryBrush: { ...single, shape: 'dry', thickness: 1.3 },
  marker: {
    ...single,
    shape: 'flat',
    brushSizes: [4, 10],
    thicknessJitter: 0,
    minAspect: 3,
    angleJitter: 0.05,
    bend: 0.1,
    bristles: 0,
    roughness: 0.05,
    dryness: 0,
    impasto: 0,
    softness: 0.08,
    colorJitter: 0,
    saturation: 1,
  },
  hatching: {
    ...single,
    shape: 'comet',
    brushSizes: [1.5, 3],
    thicknessJitter: 0.2,
    minAspect: 6,
    length: 1.5,
    hatch: 0.85,
    angleJitter: 0.1,
    bend: 0.05,
    bristles: 0,
    roughness: 0.1,
    dryness: 0,
    impasto: 0,
    softness: 0.1,
    opacityGamma: 0.7,
  },
};
