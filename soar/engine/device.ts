import { fitRatio } from '../src/frameSettings';

/** Own a single native presentation surface. The WebGL fallback gets a fresh canvas. */
export class GpuRenderer {
  readonly isWebGPURenderer = true;
  private requestedRatio = 1;
  private ratio = 1;
  private width = 1;
  private height = 1;

  static async attach(canvas: HTMLCanvasElement) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU requires a compatible browser on localhost or HTTPS.');
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU canvas unavailable.');
    // (The whole city goes in at once: its triangles in one storage buffer for the diffuse rays (field.ts), a layer
    // for each of its buildings in the skyline's facades (skyline.ts). Ask for as much as the adapter allows, not the
    // defaults, 128 MB and 256 layers.)
    const { maxStorageBufferBindingSize, maxBufferSize, maxTextureArrayLayers } = adapter.limits;
    const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize, maxTextureArrayLayers } });
    const format = navigator.gpu.getPreferredCanvasFormat();
    try {
      context.configure({ device, format, alphaMode: 'opaque' });
      return new GpuRenderer(device, canvas, context, format);
    } catch (error) {
      device.destroy();
      throw error;
    }
  }

  static async create() {
    if (!navigator.gpu) return null;
    try {
      const surface = await GpuRenderer.attach(document.createElement('canvas'));
      const { device } = surface;
      device.lost.then((info) => {
        if (info.reason !== 'destroyed') fallback('Device lost. ' + info.message);
      });
      device.addEventListener('uncapturederror', (e) => fallback(e.error.constructor.name + ' • ' + e.error.message));
      return surface;
    } catch (error) {
      console.warn('WebGPU unavailable, using WebGL', error);
      return null;
    }
  }

  private constructor(
    readonly device: GPUDevice,
    readonly domElement: HTMLCanvasElement,
    readonly context: GPUCanvasContext,
    readonly format: GPUTextureFormat
  ) {}

  get pageWidth() {
    return this.width;
  }
  get pageHeight() {
    return this.height;
  }
  getPixelRatio() {
    return this.ratio;
  }
  setPixelRatio(value: number) {
    this.setDrawingBufferSize(this.width, this.height, value);
  }
  setSize(width: number, height: number, updateStyle = true) {
    this.setDrawingBufferSize(width, height, this.requestedRatio);
    if (updateStyle) Object.assign(this.domElement.style, { width: width + 'px', height: height + 'px' });
  }
  setDrawingBufferSize(width: number, height: number, ratio: number) {
    this.width = width;
    this.height = height;
    // A window spanning displays can exceed the device's texture limit.
    // Keep the requested scale so shrinking the window restores sharpness.
    this.requestedRatio = ratio;
    const limit = this.device.limits.maxTextureDimension2D;
    this.ratio = fitRatio(width, height, ratio, limit);
    const w = Math.max(1, Math.floor(width * this.ratio));
    const h = Math.max(1, Math.floor(height * this.ratio));
    if (this.domElement.width !== w) this.domElement.width = w;
    if (this.domElement.height !== h) this.domElement.height = h;
  }
}

// A failed device needs a new canvas and scene. Only use WebGL for the
// recovery load. A normal refresh should try the native renderer again.
const recoveryKey = 'soar.webgpu.recovery';
export function takeGpuFailure(): string | null {
  try {
    const saved = sessionStorage.getItem(recoveryKey);
    if (!saved) return null;
    sessionStorage.removeItem(recoveryKey);
    const { url, reason } = JSON.parse(saved);
    if (url === location.href && typeof reason === 'string') {
      console.warn('Soar recovered in WebGL after a WebGPU error.', reason);
      return reason;
    }
  } catch {
    // Storage can be disabled in embedded browsers.
  }
  return null;
}

let restarting = false;
export function fallback(reason: string) {
  if (restarting) return;
  restarting = true;
  console.warn('Switching Soar to WebGL', reason);
  try {
    sessionStorage.setItem(recoveryKey, JSON.stringify({ url: location.href, reason }));
  } catch {
    // Avoid a reload loop if the browser cannot store the recovery flag.
    const url = new URL(location.href);
    url.searchParams.set('renderer', 'webgl');
    location.replace(url);
    return;
  }
  location.reload();
}

export function buffer(device: GPUDevice, label: string, size: number, usage: GPUBufferUsageFlags) {
  return device.createBuffer({
    label,
    size: Math.max(4, Math.ceil(size / 4) * 4),
    usage: usage | GPUBufferUsage.COPY_DST,
  });
}

export function upload(device: GPUDevice, data: ArrayBufferView, usage: GPUBufferUsageFlags, label: string) {
  const result = buffer(device, label, data.byteLength, usage);
  const bytes = new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
  const padded = bytes.length === result.size ? bytes : new Uint8Array(result.size);
  if (padded !== bytes) padded.set(bytes);
  device.queue.writeBuffer(result, 0, padded);
  return result;
}

export function bind(device: GPUDevice, layout: GPUBindGroupLayout, ...resources: GPUBindingResource[]) {
  return device.createBindGroup({ layout, entries: resources.map((resource, binding) => ({ binding, resource })) });
}
