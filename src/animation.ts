type Space = 'screen' | 'object';

/**
 * Each step redraws each stroke from its original pose and colour. The
 * three transforms have independent units and remember both amounts.
 */
export interface AnimationOptions {
  /** Steps per second (default 6). */
  fps: number;
  /** Turn by an angle (default) or by how far the longer axis's tip travels. */
  turnBy?: Space;
  /** Object rotation in degrees either way (default 1). */
  turn: number;
  /** Screen rotation in CSS px of tip displacement (default 0.4). */
  turnPx?: number;
  /** Screen pixels (default) or a fraction of stroke width. 'width' is the old name for 'object'. */
  moveBy: Space | 'width';
  /** Object movement along and across the stroke as a fraction of its width (default 0.04). */
  move: number;
  /** Screen movement along and across the stroke in CSS px (default 0.4). */
  movePx: number;
  /** Scale by a fraction (default) or by how far the longer axis's tip travels. */
  sizeBy?: Space;
  /** Object scaling as a fraction of the stroke's size either way (default 0.02). */
  size: number;
  /** Screen scaling in CSS px of tip displacement (default 0.4). */
  sizePx?: number;
  /** Curve (for brushes that bend), up to ± this × the stroke's width of bow at its middle (default 0.08). */
  curve: number;
  /** Hue, turned up to ± this many degrees (default 3). */
  hue: number;
  /** Saturation, up to ± this × itself (default 0.05). */
  saturation: number;
  /** Brightness, up to ± this × itself (default 0). */
  brightness: number;
}

// Preserve the units of existing setAnimation calls, saved looks and links.
export const defaultAnimation: Required<AnimationOptions> = {
  fps: 6,
  turnBy: 'object', turn: 1, turnPx: 0.4,
  moveBy: 'screen', move: 0.04, movePx: 0.4,
  sizeBy: 'object', size: 0.02, sizePx: 0.4,
  curve: 0.08, hue: 3, saturation: 0.05, brightness: 0,
};

// The low-level renderer also accepts frames from before moveBy was added.
export type AnimationStep = Omit<AnimationOptions, 'fps' | 'moveBy' | 'movePx'> & {
  step: number;
  moveBy?: AnimationOptions['moveBy'];
  movePx?: number;
};

export function hasJitter(a: AnimationOptions) {
  return (a.turnBy === 'screen' ? a.turnPx ?? 0 : a.turn) > 0 ||
    (a.moveBy === 'screen' ? a.movePx : a.move) > 0 ||
    (a.sizeBy === 'screen' ? a.sizePx ?? 0 : a.size) > 0 ||
    a.curve > 0 || a.hue > 0 || a.saturation > 0 || a.brightness > 0;
}

const off = { uBoil: [0, 0, 0, 0], uBoilPx: [0, 0, 0], uBoilColour: [0, 0, 0], uBoilStep: 0 };
const amount = (v: number, max = 1) => Math.min(Math.max(v || 0, 0), max);

/** Both renderers convert CSS pixels to render pixels after resolution scaling. */
export function animationUniforms(a: AnimationStep | null | undefined, pxScale: number) {
  if (!a) return off;
  const turn = a.turnBy === 'screen', move = a.moveBy === 'screen', size = a.sizeBy === 'screen';
  return {
    uBoil: [
      turn ? 0 : amount(a.turn, 90) * Math.PI / 180,
      move ? 0 : amount(a.move, 2),
      size ? 0 : amount(a.size, 0.95),
      amount(a.curve, 2),
    ],
    uBoilPx: [
      turn ? amount(a.turnPx ?? 0, 200) * pxScale : 0,
      move ? amount(a.movePx ?? 0, 200) * pxScale : 0,
      size ? amount(a.sizePx ?? 0, 200) * pxScale : 0,
    ],
    uBoilColour: [amount(a.hue, 180) * Math.PI / 180, amount(a.saturation), amount(a.brightness)],
    uBoilStep: a.step >>> 0,
  };
}
