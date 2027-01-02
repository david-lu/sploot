import * as THREE from 'three';
import { GpuRenderer, takeGpuFailure } from '../engine/device';
import type { CloudBake } from './cloudBake';
import { optimized } from './optimizations';
import { createRenderer, Picture } from './takram';

function bindRenderer<Device, Pipeline>(device: Device, Renderer: new (
  device: Device, scene: THREE.Scene, camera: THREE.PerspectiveCamera, sun: THREE.Vector3, base: string, clouds: CloudBake
) => Pipeline) {
  return (scene: THREE.Scene, camera: THREE.PerspectiveCamera, sun: THREE.Vector3, clouds: CloudBake) =>
    new Renderer(device, scene, camera, sun, import.meta.env.BASE_URL, clouds);
}

export function requestedRenderer(query: URLSearchParams) {
  return query.get('renderer') ?? (import.meta.env.SOAR2 ? 'soar2' : 'webgpu');
}

/** Select the device and matching frame pipeline together. A renderer URL
 * override lets both builds open the same saved view with the same settings. */
export async function renderBackend(query: URLSearchParams, parkCanvas?: HTMLCanvasElement) {
  const requested = requestedRenderer(query);
  const gpuFailure = requested === 'soar2' ? null : takeGpuFailure();
  if (!gpuFailure && requested !== 'webgl' && requested !== 'soar2') {
    const gpu = await GpuRenderer.create();
    if (gpu) {
      const { GameRenderer } = await import('../engine/gameRenderer');
      return {
        gpu, gpuFailure, renderer: gpu, rendererName: 'WebGPU',
        createPicture: bindRenderer(gpu, GameRenderer),
      } as const;
    }
  }

  if (requested === 'soar2') {
    const { ForwardRenderer } = await import('../../soar2/engine/forward');
    // The page then lays the canvas down as it is, without blending it.
    const renderer = createRenderer(parkCanvas, optimized('shortPaint'));
    renderer.shadowMap.enabled = true;
    return {
      gpu: null, gpuFailure, renderer, rendererName: 'Soar2',
      createPicture: bindRenderer(renderer, ForwardRenderer),
    } as const;
  }

  // The original movement park draws directly to an antialiased canvas.
  const renderer = parkCanvas ? new THREE.WebGLRenderer({ canvas: parkCanvas, antialias: true }) : createRenderer();
  renderer.shadowMap.enabled = true;
  return {
    gpu: null, gpuFailure, renderer, rendererName: 'WebGL',
    createPicture: bindRenderer(renderer, Picture),
  } as const;
}

export type RenderBackend = Awaited<ReturnType<typeof renderBackend>>;
