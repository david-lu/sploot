import type { FrameParams } from './renderer';
import type { SplatData } from './types';
import type { Pipeline, Target } from './webgpu/pipeline';

/** A surface rasterized with the same camera and pixel grid as the strokes.
 * Both textures are RGBA32UI. Pixels store ID (zero for paper), positive
 * view depth as float bits and two application values. Points store xyz
 * float bits and the corresponding ID, in splat order, 1024 to a row. */
export interface SurfaceMap<T> {
  pixels: T;
  points: T;
}

/** Composite the transparent paint over the paper before the effect stack. */
export interface SplatSurface {
  mode: 0 | 1 | 2; // off, silhouette or visible part
  reach: number;
  webgl(gl: WebGL2RenderingContext, frame: FrameParams, data: SplatData): SurfaceMap<WebGLTexture> & {
    composite(paint: WebGLTexture): void;
  };
  webgpu(p: Pipeline, frame: FrameParams, data: SplatData): SurfaceMap<GPUTextureView> & {
    composite(paint: Target, paper: Target): void;
  };
  dispose(): void;
}

export function clipParams(f: FrameParams, w = f.width, h = f.height) {
  const s = f.surface?.source;
  return [f.width / w, f.height / h, s?.reach ?? 0, s?.mode ?? 0];
}
