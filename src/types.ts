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
}

/** `'splat'` draws the plain Gaussians, for comparing against the painted look. */
export type BrushShape = 'flat' | 'round' | 'comet' | 'splat';

/**
 * How each splat is turned into a stroke. Lengths in px are screen pixels
 * (device pixels, so they stay consistent across pixel ratios).
 */
export interface BrushSettings {
  /** Silhouette of the stroke along its length. */
  shape: BrushShape;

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

  /** Multiplier on the splat's projected length. */
  length: number;
  /** Strokes are at least this many times longer than they are wide. */
  minAspect: number;
  /** Clamp on final stroke length, px. */
  maxLength: number;

  /** Random rotation per stroke, radians. */
  angleJitter: number;
  /** 0 = follow splat orientation, 1 = all strokes at `hatchAngle`. */
  hatch: number;
  /** Screen-space hatch direction, radians. */
  hatchAngle: number;
  /** How much strokes curve, 0-1. */
  bend: number;

  /** Visibility of bristle streaks, 0-1. */
  bristles: number;
  /** Bristles per px of stroke width. */
  bristleDensity: number;
  /** Raggedness of the stroke's edges and ends, 0-1. */
  roughness: number;
  /** How much paint runs out toward the end of the stroke, 0-1. */
  dryness: number;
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
}

export const defaultBrush: BrushSettings = {
  shape: 'flat',
  thickness: 1,
  brushSizes: [],
  thicknessJitter: 0.35,
  minWidth: 1.5,
  maxWidth: 120,
  length: 1.1,
  minAspect: 2.5,
  maxLength: 400,
  angleJitter: 0.15,
  hatch: 0,
  hatchAngle: Math.PI / 4,
  bend: 0.25,
  bristles: 0.6,
  bristleDensity: 0.35,
  roughness: 0.5,
  dryness: 0.35,
  impasto: 0.5,
  softness: 0.15,
  opacity: 1,
  opacityGamma: 0.8,
  colorJitter: 0.35,
  saturation: 1.1,
};

/** Ready-made looks; merge over `defaultBrush`. */
export const brushPresets: Record<string, Partial<BrushSettings>> = {
  oil: {},
  impressionist: {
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
  dryBrush: {
    shape: 'flat',
    thickness: 1.3,
    minAspect: 3,
    bristles: 1,
    bristleDensity: 0.5,
    roughness: 0.8,
    dryness: 0.85,
    impasto: 0.4,
  },
  marker: {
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
