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
  /** Logical bytes for raster attachments. Shadow maps and scene data are separate. */
  targetBudgetBytes?: number;
}

// Includes bloom and postprocessing. Matching sizes share two 4x RGBA16F
// attachments. Round up slightly for mip dimensions and narrow viewports.
export function targetBudgetRatio(width: number, height: number, nativeClouds: boolean, bytes: number) {
  const perPixel = bytes / Math.max(1, width * height);
  const shared = Math.sqrt(perPixel / 232);
  if (nativeClouds || shared <= 1) return shared;
  // Only the world grows past CSS resolution. Never cross the discontinuity
  // at 1x unless the budget also covers the separate cloud attachments.
  return Math.sqrt(Math.max(1, (perPixel - 156) / 140));
}

function ratioForPixels(pixels: number, pageArea: number) {
  return Math.max(0.5, Math.floor(Math.sqrt(pixels / pageArea) * 8) / 8);
}

/** Only pacing varies between resizes and edits. A temporary viewport or
 * device limit must never become the next requested sharpness. */
export class FrameResolution {
  private pace?: FramePace;
  private pageArea = 0;
  private pacedPixels = 0;

  constructor(private readonly adaptiveStartPixels?: number) {}
  limit = 1;
  ratio = 1;

  configure({ sharpness, adaptive, nativeClouds = false }: Pick<FrameSettings, 'sharpness' | 'adaptive'> &
    { nativeClouds?: boolean }, display: Display) {
    const { width, height, deviceRatio, maxDimension, mobile } = display;
    const bytes = display.targetBudgetBytes ?? (mobile ? 160 : 1408) * 1024 ** 2;
    const budget = Math.min(mobile ? mobileRatio(width, height) : 2,
      targetBudgetRatio(width, height, nativeClouds, bytes));
    const limit = fitRatio(width, height, Math.min(sharpness, deviceRatio, budget), maxDimension);
    const area = Math.max(1, width * height);
    if (adaptive && this.pace && this.adaptiveStartPixels && area !== this.pageArea) {
      // Entering fullscreen can multiply raster work without changing the
      // device limit. Compare with the last pacing decision, so dragging
      // slowly also counts. Leave more room before increasing detail on
      // the way back to avoid bouncing between scales near a threshold.
      const pixels = this.pacedPixels || this.adaptiveStartPixels;
      const load = area * this.ratio ** 2 / pixels;
      const refit = area > this.pageArea ? load > 1.1 : load < 0.65;
      const ratio = Math.min(limit, refit ? ratioForPixels(pixels, area) : this.ratio);
      this.limit = limit;
      if (ratio !== this.ratio) {
        this.ratio = ratio;
        this.pace = new FramePace(true);
      }
    } else if (limit !== this.limit || adaptive !== !!this.pace) {
      this.limit = this.ratio = limit;
      this.pacedPixels = 0;
      if (adaptive && this.adaptiveStartPixels) {
        // A large or high-DPI display can otherwise allocate several
        // generations of oversized targets before pacing has any data.
        // Keep the requested limit for recovery and cloud mesh selection.
        this.ratio = Math.min(limit, ratioForPixels(this.adaptiveStartPixels, area));
      }
      this.pace = adaptive ? new FramePace(!!this.adaptiveStartPixels) : undefined;
    }
    this.pageArea = area;
    return this.ratio;
  }

  advance(seconds: number) {
    if (this.pace) {
      const next = this.pace.sample(seconds, this.ratio, this.limit);
      if (next !== this.ratio) this.pacedPixels = this.pageArea * next ** 2;
      this.ratio = next;
    }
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
