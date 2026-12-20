import type { WebGPURenderer } from './renderer';

/** A single viewer owns the device and releases it on disposal. */
export interface WebGPUBackend {
  create(canvas: HTMLCanvasElement): WebGPURenderer;
}

/** Request before creating the viewer. A null result selects WebGL2. */
export async function requestWebGPU(): Promise<WebGPUBackend | null> {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const fast =
      adapter.features.has('subgroups') &&
      adapter.info?.subgroupMinSize === 32 &&
      adapter.info.subgroupMaxSize === 32 &&
      navigator.gpu.wgslLanguageFeatures?.has('subgroup_id');
    const requiredFeatures: GPUFeatureName[] = fast ? ['subgroups'] : [];
    if (adapter.features.has('timestamp-query')) requiredFeatures.push('timestamp-query');
    if (adapter.features.has('float32-filterable')) requiredFeatures.push('float32-filterable');
    const { WebGPURenderer } = await import('./renderer');
    const device = await adapter.requestDevice({ requiredFeatures });
    device.addEventListener('uncapturederror', (e) => console.error('sploot WebGPU', e.error.message));
    return { create: (canvas) => new WebGPURenderer(canvas, device, fast) };
  } catch (error) {
    console.warn('sploot: could not initialize WebGPU', error);
    return null;
  }
}
