import type { BrushShape, BrushTip } from '../types';

/** A portable greyscale PNG. White deposits paint, black leaves the paper bare. */
export interface BrushMask {
  name: string;
  png: string;
  width: number;
  height: number;
}

/** One reusable brush, independent of the scene's rules and colour grade. */
export interface BrushPreset {
  name: string;
  group: string;
  shape: BrushShape;
  tip?: BrushTip;
}

export const maskModes = ['multiply', 'darken', 'overlay', 'color-burn', 'linear-burn', 'hard-mix', 'height', 'linear-height'] as const;
export type MaskMode = typeof maskModes[number];
export const textureModes = ['halftone', 'and', 'subtract', ...maskModes] as const;
export const textures = ['none', 'dots', 'squares', 'lines', 'charcoal', 'noise', 'custom'] as const;

/** Stable ids are also the keys used by saved looks, links and rules. */
export const brushHeads = {
  oil: { style: 6, name: 'Oil', group: 'Scanned' },
  sweep: { style: 7, name: 'Sweep', group: 'Scanned' },
  dry: { style: 8, name: 'Dry', group: 'Scanned' },
  dab: { style: 9, name: 'Dab', group: 'Scanned' },
  splatter: { style: 10, name: 'Splatter', group: 'Scanned' },
  flat: { style: 0, name: 'Flat', group: 'Paint' },
  round: { style: 1, name: 'Round', group: 'Paint' },
  comet: { style: 2, name: 'Comet', group: 'Paint' },
  watercolor: { style: 4, name: 'Watercolor', group: 'Paint' },
  pencil: { style: 5, name: 'Pencil head', group: 'Pencil' },
  crosshatch: { style: 11, name: 'Crosshatch', group: 'Pencil' },
  scratch: { style: 12, name: 'Scratch', group: 'Pencil' },
  circle: { style: 13, cut: 1, name: 'Circle', group: 'Cut-outs' },
  square: { style: 13, cut: 2, name: 'Square', group: 'Cut-outs' },
  cluster: { style: 13, cut: 3, name: 'Cluster', group: 'Cut-outs' },
  blob: { style: 13, cut: 4, name: 'Blob', group: 'Cut-outs' },
  stamp: { style: 15, name: 'Hard round', group: 'Basic' },
  splat: { style: 3, name: 'Gaussian splat', group: 'Utility' },
  none: { style: 14, name: 'Hidden', group: 'Utility' },
} satisfies Record<BrushShape, { style: number; cut?: number; name: string; group: string }>;

export const stampDefaults: BrushTip = { bend: 0, sizeJitter: 0, angleJitter: 0, colorJitter: 0, opacityGamma: 1 };
export const builtInBrushes: BrushPreset[] = [
  { name: 'Hard round', group: 'Basic', shape: 'stamp', tip: stampDefaults },
  { name: 'Soft round', group: 'Basic', shape: 'stamp', tip: { ...stampDefaults, hardness: 0 } },
  ...(Object.keys(brushHeads) as BrushShape[]).filter(shape => shape !== 'stamp').map((shape): BrushPreset => {
    const { name, group } = brushHeads[shape];
    return { name, group, shape, tip: group === 'Cut-outs' ? { texture: 'dots' } : undefined };
  }),
];

/** Consolidate settings for the renderer, without overwriting saved values when a section is switched off. */
export const dynamicsGroups = {
  shapeDynamics: ['sizeJitter', 'angleJitter', 'roundnessJitter', 'flipXJitter', 'flipYJitter', 'sizeControl', 'angleControl', 'roundnessControl'],
  scattering: ['scatter', 'count', 'countJitter', 'scatterControl', 'countControl'],
  colorDynamics: ['colorJitter', 'hueJitter', 'saturationJitter', 'brightnessJitter', 'purity', 'tintJitter'],
  transfer: ['opacityJitter', 'flowJitter', 'opacityControl', 'flowControl'],
} as const;

export type DynamicsGroup = keyof typeof dynamicsGroups;
