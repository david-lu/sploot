import { expect, it } from 'vitest';
import { plasterTexture, rubbleReliefTexture, stippleTexture } from '../src/plaster';
import { gravelHeight, rubbleTile } from '../src/rubblePaint';
import { mossDabs } from '../src/moss';

it('packs gravel and concrete cracks into the shared brush tile without changing moss', () => {
  const { data: moss, size } = mossDabs();
  const texture = stippleTexture(), { data, width, height } = texture.image;
  expect(stippleTexture()).toBe(texture);
  expect(texture.generateMipmaps).toBe(true);
  expect([width, height, data!.length]).toEqual([size, size, 4 * size * size]);
  expect(moss.every((v, i) => v === data![4 * (i >> 1) + (i % 2)])).toBe(true);
  let grit = 0, cracks = 0;
  for (let i = 0; i < data!.length; i += 4) {
    if (data![i + 2] < 64) grit++;
    if (data![i + 3] < 64) cracks++;
  }
  expect(grit).toBeGreaterThan(size * size * 0.1);
  expect(cracks).toBeGreaterThan(size * size * 0.005);
  expect(cracks).toBeLessThan(size * size * 0.1);
});

it('carves the painted fissures and wraps both bump gradients across the height tile', () => {
  const { size, colour, heights } = rubbleTile();
  const relief = rubbleReliefTexture();
  expect(relief.generateMipmaps).toBe(true);
  expect(relief.flipY).toBe(false);
  const slopes = relief.image.data!;
  let recessed = 0, joints = 0;
  for (let i = 0; i < size * size; i++) {
    if (colour[4 * i + 3] >= 64) continue;
    joints++;
    if (heights[2 * i + 1] < 100) recessed++;
  }
  expect(recessed / joints).toBeGreaterThan(0.98);
  for (const c of [0, 1]) {
    const height = (x: number, y: number) => heights[2 * (((y + size) % size) * size + (x + size) % size) + c];
    for (let i = 0; i < size; i += 7) {
      const slope = (h: (v: number) => number) => 0.7 * (h(1) - h(-1)) + 0.3 * (h(2) - h(-2));
      expect(Math.abs(slopes[i * size * 4 + 2 * c] - 128 - slope(x => height(x, i)))).toBeLessThan(1);
      expect(Math.abs(slopes[i * 4 + 2 * c + 1] - 128 - slope(y => height(i, y)))).toBeLessThan(1);
    }
  }
  // One repeat in U after the gravel projection's rotation.
  const step = 3.65 / (1 + 0.21 ** 2);
  expect(gravelHeight(-0.8, 1.1)).toBeCloseTo(gravelHeight(-0.8 + step, 1.1 - 0.21 * step), 7);
});

it.each(Array.from(['value', 'warmth', 'wear', 'gloss'].entries()))(
  'pulls plaster channel %i (%s) vertically without shifting the average',
  (channel) => {
    const { data, width, height } = plasterTexture().image;
    const sample = (x: number, y: number) => data![4 * ((y % height) * width + x % width) + channel];
    let across = 0, along = 0, total = 0, jumps = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = sample(x, y);
      total += value;
      across += Math.abs(value - sample(x + 4, y));
      along += Math.abs(value - sample(x, y + 4));
      if (Math.abs(value - sample(x + 1, y)) > 24) jumps++;
    }
    const area = width * height;
    expect(Math.abs(total / area - 128)).toBeLessThan(10);
    expect(across).toBeGreaterThan(3 * along);
    // The colour should still vary across a stroke, with few hard steps
    // between neighbours. The worn tips and glints can be sharper.
    if (channel < 2) {
      expect(across / area).toBeGreaterThan(10);
      expect(jumps / area).toBeLessThan(0.08);
    }
  },
);
