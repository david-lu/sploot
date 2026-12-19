import { FramePace } from './framePace';
import { mobileRatio } from './mobile';
import type { Quality } from './quality';

type Backend = 'webgl' | 'webgpu';
type Preferences = {
  quality: Quality;
  nearCloudRange?: number;
  cloudSharp?: boolean;
  sharp?: number;
  adaptiveSharpness?: boolean;
};

/** Take a snapshot when settings change. The panel continues to edit the
 * requested values, including options unavailable on the current backend. */
export function resolveFrameSettings(request: Preferences, backend: Backend) {
  const quality = Object.freeze({ ...request.quality });
  const cachedAir = backend === 'webgpu' && !quality.perPixelAir;
  const fastShading = backend === 'webgpu' && !quality.fullShading;
  return {
    quality, cachedAir, fastShading,
    probeRays: backend === 'webgl' ? 0 : !cachedAir ? 12 : quality.richPaint ? 8 : fastShading ? 2 : 4,
    multisampleEffects: quality.effectAA === 4,
    nearCloudRange: request.nearCloudRange ?? 0,
    nativeClouds: request.cloudSharp ?? false,
    sharpness: request.sharp ?? 1,
    adaptive: request.adaptiveSharpness ?? false,
  } as const;
}
export type FrameSettings = ReturnType<typeof resolveFrameSettings>;

export function fitRatio(width: number, height: number, ratio: number, maxDimension: number) {
  return Math.min(ratio, maxDimension / Math.max(1, width, height));
}

export interface Display {
  width: number;
  height: number;
  deviceRatio: number;
  maxDimension: number;
  mobile: boolean;
}

/** Only pacing varies between resizes and edits. A temporary viewport or
 * device limit must never become the next requested sharpness. */
export class FrameResolution {
  private pace?: FramePace;
  limit = 1;
  ratio = 1;

  configure({ sharpness, adaptive }: Pick<FrameSettings, 'sharpness' | 'adaptive'>, display: Display) {
    const { width, height, deviceRatio, maxDimension, mobile } = display;
    const budget = mobile ? mobileRatio(width, height) : 2;
    const limit = fitRatio(width, height, Math.min(sharpness, deviceRatio, budget), maxDimension);
    if (limit !== this.limit || adaptive !== !!this.pace) {
      this.limit = this.ratio = limit;
      this.pace = adaptive ? new FramePace() : undefined;
    }
    return this.ratio;
  }

  advance(seconds: number) {
    if (this.pace) this.ratio = this.pace.sample(seconds, this.ratio, this.limit);
    return this.ratio;
  }
}

/** The actual drawing buffer determines raster work. Mesh selection uses the
 * chosen resolution so adaptive steps never move a cloud boundary. */
export function frameTargets(
  pageWidth: number, pageHeight: number, width: number, height: number,
  chosenRatio: number, nativeClouds: boolean,
) {
  const meshRatio = nativeClouds ? chosenRatio : Math.min(1, chosenRatio);
  return {
    width, height,
    cloudWidth: Math.max(1, nativeClouds ? width : Math.min(width, pageWidth)),
    cloudHeight: Math.max(1, nativeClouds ? height : Math.min(height, pageHeight)),
    meshRatio,
    meshHeight: Math.max(1, Math.floor(pageHeight * meshRatio)),
  };
}

export function cloudDetailScale(settings: FrameSettings, meshRatio: number) {
  const fine = settings.quality.cloudMesh;
  if (settings.cachedAir) return (fine ? 0.8 : 0.6) / Math.max(1, meshRatio);
  return fine ? 1 : 0.5;
}
