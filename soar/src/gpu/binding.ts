import { bind } from '../../engine/device';

// Buffer bindings are descriptors. A fresh wrapper for the same buffer range
// is equivalent. Texture views and samplers are compared by object identity.
function same(a: GPUBindingResource, b: GPUBindingResource) {
  return a === b || ('buffer' in a && 'buffer' in b && a.buffer === b.buffer &&
    a.offset === b.offset && a.size === b.size);
}

/** Use the exact resources passed to the GPU as the cache key. */
export class Binding {
  private layout?: GPUBindGroupLayout;
  private resources: GPUBindingResource[] = [];
  private group?: GPUBindGroup;

  get(device: GPUDevice, layout: GPUBindGroupLayout, ...resources: GPUBindingResource[]) {
    if (this.group && this.layout === layout && this.resources.length === resources.length &&
        resources.every((r, i) => same(r, this.resources[i]))) return this.group;
    const group = bind(device, layout, ...resources);
    this.layout = layout;
    this.resources = resources;
    this.group = group;
    return group;
  }
}
