import { programs } from './programs';
import type { Pipeline } from './pipeline';

// Projection and Gaussian colour sampling share a filterable red-channel
// map. Depth attachments and unfilterable R32F need one GPU-only resolve.
for (const depth of [true, false]) {
  programs[depth ? 'shadowDepth' : 'shadowFloat'] = {
    bindings: { source: 1 },
    fields: {},
    words: 0,
    fragment: /* wgsl */ `
@group(0) @binding(1) var source: ${depth ? 'texture_depth_2d' : 'texture_2d<f32>'};
@fragment fn main(@builtin(position) pos:vec4f, @location(0) uv:vec2f) -> @location(0) f32 {
  return textureLoad(source, vec2i(pos.xy), 0)${depth ? '' : '.r'};
}`,
  };
}

export function externalShadow(p: Pipeline, texture: GPUTexture) {
  const { width, height, format } = texture;
  const depth = format.startsWith('depth');
  if (
    texture.dimension !== '2d' ||
    texture.depthOrArrayLayers !== 1 ||
    texture.sampleCount !== 1 ||
    !(texture.usage & GPUTextureUsage.TEXTURE_BINDING) ||
    (!depth && !['r16float', 'r32float', 'r8unorm', 'rgba8unorm', 'rgba16float'].includes(format))
  )
    throw Error('sploot: a shadow map needs a sampleable 2D depth or red-channel texture');
  const source = texture.createView({ aspect: depth ? 'depth-only' : 'all', mipLevelCount: 1 });
  const full = p.device.features.has('float32-filterable');
  if (!depth && (format !== 'r32float' || full)) return source;
  const target = p.target('external shadow', width, height, full ? 'r32float' : 'r16float');
  p.screen(depth ? 'shadowDepth' : 'shadowFloat', target, {}, { source });
  return target.view;
}

// The shared shadow shader expects GL clip coordinates and bottom-up rows.
// For a native WebGPU projection, undo its depth range and invert Y.
export function shadowMatrix(matrix: Float32Array) {
  const m = matrix.slice();
  for (let i = 0; i < 16; i += 4) {
    m[i + 1] = -m[i + 1];
    m[i + 2] = 2 * m[i + 2] - m[i + 3];
  }
  return m;
}
