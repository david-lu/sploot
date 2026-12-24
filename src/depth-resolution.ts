/** One change in the raster resolution of splats, in camera-space world units. */
export interface DepthResolutionKey {
  /** Forward distance from the eye. Zero applies to the whole frame. */
  depth: number;
  /** Fraction of both dimensions of the current render target. */
  scale: number;
  /** Total transition width as a fraction of depth, centred on this point. Zero gives a hard cut. */
  blend?: number;
}

export interface DepthResolutionOptions {
  enabled: boolean;
  keys: DepthResolutionKey[];
}

// Each active step needs a colour attachment, draw ranges and a projection entry.
export const MAX_RESOLUTION_KEYS = 4;
export const DEFAULT_RESOLUTION_BLEND = 0.8;
export const defaultDepthResolution: DepthResolutionOptions = {
  enabled: false, keys: [{ depth: 4, scale: 0.5 }],
};

export function normalizeDepthResolution(
  patch: Partial<DepthResolutionOptions>,
  previous = defaultDepthResolution,
): DepthResolutionOptions {
  const keys = new Map<number, DepthResolutionKey>();
  for (const key of Array.isArray(patch.keys) ? patch.keys : previous.keys) {
    if (!Number.isFinite(key?.depth) || !Number.isFinite(key?.scale)) continue;
    const depth = Math.fround(Math.max(0, key.depth));
    if (!Number.isFinite(depth)) continue;
    const entry: DepthResolutionKey = { depth, scale: Math.max(0.25, Math.min(1, key.scale)) };
    if (typeof key.blend === 'number' && Number.isFinite(key.blend))
      entry.blend = Math.max(0, Math.min(1, key.blend));
    keys.set(depth, entry);
  }
  return {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : previous.enabled,
    keys: Array.from(keys.values())
      .sort((a, b) => a.depth - b.depth).slice(0, MAX_RESOLUTION_KEYS),
  };
}

/** Collapse adjacent matching scales. A constant profile uses the ordinary frame renderer. */
export function resolutionBands(options: DepthResolutionOptions): DepthResolutionKey[] {
  const bands = [{ depth: 0, scale: 1 }];
  if (options.enabled) for (const k of options.keys) {
    if (k.depth === 0) bands[0].scale = k.scale;
    else if (k.scale !== bands[bands.length - 1].scale) bands.push(k);
  }
  return bands;
}

/** Stop each fade at the midpoint to its neighbours so only two targets ever share a splat. */
export function resolutionTransitions(bands: readonly DepthResolutionKey[]) {
  return bands.map((band, i) => {
    const depth = band.depth;
    const width = Math.min(
      (band.blend ?? DEFAULT_RESOLUTION_BLEND) * depth,
      depth - (bands[i - 1]?.depth ?? 0),
      (bands[i + 1]?.depth ?? Infinity) - depth,
    );
    const start = Math.fround(depth - width / 2);
    const end = Math.fround(depth + width / 2);
    return { ...band, start, end };
  });
}
