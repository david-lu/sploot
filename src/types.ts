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
 * splotches with pooled edges. `pencil`: sketchy graphite lines.
 * `splat`: the plain Gaussians, for comparing against the painted look.
 */
export type BrushShape =
  | 'oil' | 'sweep' | 'dry' | 'dab' | 'splatter'
  | 'flat' | 'round' | 'comet' | 'watercolor' | 'pencil' | 'splat';

/**
 * How each splat is turned into a stroke. Lengths in px are screen pixels
 * (device pixels, so they stay consistent across pixel ratios).
 */
export interface BrushSettings {
  /** Brush for splats that are neither round nor long (or all splats if the two below are null). */
  shape: BrushShape;
  /** Brush for the roundest splats; null = use `shape`. */
  roundShape: BrushShape | null;
  /** Brush for the most needle-like splats; null = use `shape`. */
  longShape: BrushShape | null;
  /**
   * Brush for faint splats (opacity below `faintOpacity`), whatever their
   * shape; null = pick by shape only. A splat's opacity doesn't change, so
   * neither does its brush.
   */
  faintShape: BrushShape | null;
  /** Splat opacity, 0-1, below which `faintShape` applies. */
  faintOpacity: number;
  /**
   * Share of the scene's splats, 0-1, ranked by 3D elongation (longest /
   * middle axis), that count as round. Relative, so it works the same on any capture.
   */
  roundShare: number;
  /** Share of the scene's splats, 0-1, that count as long. */
  longShare: number;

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
  /** Screen-space hatch direction, radians. */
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
  /** Pencil line width, px. */
  pencilWidth: number;
  /** 0 = graphite grey, 1 = coloured pencil in the splat's colour. */
  pencilColor: number;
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
  /** Limit each colour channel to this many levels, for a flat, poster-like palette. 0 = off. */
  posterize: number;
}

export const defaultBrush: BrushSettings = {
  shape: 'oil',
  roundShape: 'dab',
  longShape: 'dry',
  faintShape: 'watercolor',
  faintOpacity: 0.25,
  roundShare: 0.3,
  longShare: 0.3,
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
  pencilColor: 0.6,
  opacity: 1,
  opacityGamma: 0.8,
  colorJitter: 0.35,
  saturation: 1.1,
  posterize: 0,
};

const single = { roundShape: null, longShape: null } as const;

/** Ready-made looks; merge over `defaultBrush`. */
export const brushPresets: Record<string, Partial<BrushSettings>> = {
  /** Scanned oil strokes, round blots for round splats, dry brush for long ones. */
  mixed: {},
  oil: { ...single },
  splatter: { ...single, shape: 'splatter', thickness: 1.1 },
  /** The procedural mix: oil strokes, watercolour splotches, pencil lines. */
  classic: { shape: 'flat', roundShape: 'watercolor', longShape: 'pencil' },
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
  pencil: {
    ...single,
    shape: 'pencil',
    thickness: 0.8,
    minAspect: 5,
    length: 1.3,
    angleJitter: 0.1,
    pencilColor: 0.15,
    opacity: 0.7,
    opacityGamma: 0.8,
    colorJitter: 0,
  },
  sketchbook: {
    shape: 'round',
    roundShape: 'watercolor',
    longShape: 'pencil',
    roundShare: 0.5,
    longShare: 0.5,
    wash: 0.45,
    pencilColor: 0.25,
    bristles: 0.3,
    impasto: 0.2,
  },
  impressionist: {
    ...single,
    shape: 'round',
    brushSizes: [3, 6, 12, 24],
    thickness: 1.2,
    length: 1,
    minAspect: 2,
    angleJitter: 0.35,
    bend: 0.4,
    bristles: 0.4,
    dryness: 0.2,
    impasto: 0.7,
    colorJitter: 0.55,
    saturation: 1.3,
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
