/** Exactly one live set of attachments. A resize retires the old dimensions
 * before allocating new ones. Quality edits can keep matching attachments. */
export class FrameTextures {
  private current: GPUTexture[] = [];
  private previous: GPUTexture[] = [];
  allocations = 0;

  begin(width: number, height: number, cloudWidth: number, cloudHeight: number) {
    for (const texture of this.current) {
      if ((texture.width === width && texture.height === height) ||
          (texture.width === cloudWidth && texture.height === cloudHeight)) this.previous.push(texture);
      else texture.destroy();
    }
    this.current = [];
  }

  take(device: GPUDevice, width: number, height: number, format: GPUTextureFormat, usage: GPUTextureUsageFlags, samples = 1) {
    const i = this.previous.findIndex(t => t.width === width && t.height === height &&
      t.format === format && t.usage === usage && t.sampleCount === samples);
    if (i === -1) this.allocations++;
    const texture = i === -1
      ? device.createTexture({ size: [width, height], format, usage, sampleCount: samples })
      : this.previous.splice(i, 1)[0];
    this.current.push(texture);
    return texture;
  }

  end() {
    for (const texture of this.previous) texture.destroy();
    this.previous = [];
  }

  /** Logical descriptor bytes, counting depth24plus as four bytes per sample. */
  get bytes() {
    return this.current.reduce((sum, t) => sum + t.width * t.height * t.sampleCount *
      (t.format === 'rgba16float' ? 8 : t.format === 'rg8unorm' ? 2 : 4), 0);
  }
}
