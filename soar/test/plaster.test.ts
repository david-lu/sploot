import { expect, it } from 'vitest';
import { plasterTexture, stippleTexture } from '../src/plaster';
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
