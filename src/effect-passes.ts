import { bakeEffectsLUT, isIdentity, type ColorEffect, type SurfaceBlurEffect } from './grade';

interface Table<L> { texture: L; size: number; key?: string }
interface Stage<L> { blur?: SurfaceBlurEffect; table?: Table<L> }
interface Draw<T, L> {
  source: T;
  target: T;
  table?: Table<L>;
  /** A blur's taps: the source, or a smaller copy of it. */
  coarse?: T;
  /** Tap spacing in texels of `coarse`, inverse squared RGB cutoff, strength, and 1 if `coarse` is a copy. */
  blur?: [number, number, number, number];
  /** Halve the source for a blur's taps instead: 1 if it is itself a halved copy, and 1 for the last halving. */
  halve?: [number, number];
}

/** Both renderers follow the same pass order. A stage filters the image, then
 * applies all colour adjustments up to the next active spatial filter. */
export class EffectStack<L> {
  private stages: Stage<L>[] = [];

  constructor(
    private upload: (data: Uint8Array, size: number) => L,
    private release: (texture: L) => void,
  ) {}

  set(effects: ColorEffect[]) {
    const stages: Stage<L>[] = [];
    let stage: Stage<L> = {};
    let colors: ColorEffect[] = [];
    const finish = () => {
      if (colors.length) {
        // Scrubbing the blur mustn't rebake or re-upload the surrounding grades.
        const key = JSON.stringify(colors);
        const cached = this.stages[stages.length]?.table;
        const size = 33;
        stage.table = cached?.key === key ? cached : { key, size, texture: this.upload(bakeEffectsLUT(colors, size), size) };
      }
      if (stage.blur || stage.table) stages.push(stage);
      colors = [];
    };
    for (const e of effects) {
      if (isIdentity([e])) continue;
      if (e.type === 'surfaceBlur') {
        finish();
        stage = { blur: e };
      } else colors.push(e);
    }
    finish();
    this.replace(stages);
  }

  /** Direct LUT input for the low-level renderer. */
  setLUT(data: Uint8Array | null, size = 33) {
    this.replace(data ? [{ table: { texture: this.upload(data, size), size } }] : []);
  }

  private replace(next: Stage<L>[]) {
    this.stages.forEach(({ table }, i) => {
      if (table && table !== next[i]?.table) this.release(table.texture);
    });
    this.stages = next;
  }

  /**
   * Draws `scene` through the stack into `out`. `scratch(0, 1)` is a second
   * image the size of the scene, and `scratch(n, size)` one 1/size as wide
   * and tall, for a blur's taps.
   */
  render<T>(enabled: boolean, scene: T, out: T, pxScale: number, scratch: (index: number, size: number) => T, draw: (pass: Draw<T, L>) => void) {
    if (!enabled || !this.stages.length) {
      draw({ source: scene, target: out });
      return;
    }
    let source = scene;
    for (let i = 0; i < this.stages.length; i++) {
      const { blur, table } = this.stages[i];
      // The scene is free to overwrite once a stage has read it.
      const target = i === this.stages.length - 1 ? out : source === scene ? scratch(0, 1) : scene;
      if (blur) {
        // A Gaussian of half the radius (see surfaceBlur in shaders.ts). The
        // taps alone make one as wide as their spacing, and reading them from
        // a copy `size` times smaller blurs by about size / 2 more. The copy
        // is the largest that keeps them under a texel and a half apart.
        const sigma = Math.min(24, blur.radius) * pxScale / 2;
        const halvings = Math.max(0, Math.floor(Math.log2(sigma / 0.75)));
        const size = 2 ** halvings;
        const spacing = halvings ? Math.sqrt((sigma / size) ** 2 - 0.25) : sigma;
        let coarse = source;
        for (let n = 1; n <= halvings; n++) {
          const half = scratch(n, 2 ** n);
          draw({ source: coarse, target: half, halve: [+(n > 1), +(n === halvings)] });
          coarse = half;
        }
        const cutoff = (255 / Math.max(0.001, Math.min(255, blur.threshold))) ** 2 / 3;
        draw({ source, target, coarse, table, blur: [spacing, cutoff, Math.min(1, blur.strength), +(halvings > 0)] });
      } else draw({ source, target, table });
      source = target;
    }
  }
}
