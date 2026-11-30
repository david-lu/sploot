export { SplootViewer, type ViewerOptions, type LoadOptions } from './viewer';
export { OrbitControls, type OrbitState } from './controls';
export { StrokeRenderer, type FrameParams } from './renderer';
export { DepthSorter } from './sorter';
export { packSplats, type PackedSplats } from './pack';
export { parsePly, parseSplat, parseSplatFile, loadSplatUrl } from './loaders';
export { createDemoScene } from './procedural';
export {
  cleanupSplats,
  defaultCleanup,
  type CleanupOptions,
  type CleanupResult,
  type CleanupStats,
} from './cleanup';
export {
  defaultBrush,
  brushPresets,
  type BrushSettings,
  type BrushShape,
  type SplatData,
} from './types';
export type { Vec3 } from './math';
