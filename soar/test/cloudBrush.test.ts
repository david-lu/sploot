import { describe, expect, it } from 'vitest';
import { cloudDabs } from '../../soar2/engine/cloudDabs';
import { cloudImpressions } from '../../soar2/engine/cloudBrush';

describe('Soar2 cloud brushes', () => {
  const { data, size } = cloudImpressions();

  it('repeats on reload and keeps the distant mip neutral', () => {
    const next = cloudImpressions();
    expect(data.length).toBe(4 * size * size);
    expect(data.every((v, i) => v === next.data[i])).toBe(true);
    const sums = [0, 0, 0, 0];
    for (let i = 0; i < data.length; ++i) sums[i % 4] += data[i];
    for (const total of sums) expect(Math.abs(total / (size * size) - 128)).toBeLessThan(1);
  });

  it('has long washes with a smaller broken tip and sparse relief', () => {
    const coverage = [0, 0, 0, 0];
    for (let c = 0; c < 4; ++c) {
      let along = 0, across = 0;
      for (let y = 0; y < size; ++y) for (let x = 0; x < size; ++x) {
        const value = data[4 * (y * size + x) + c];
        if (Math.abs(value - 128) > 44) coverage[c]++;
        along += Math.abs(value - data[4 * (y * size + (x + 1) % size) + c]);
        across += Math.abs(value - data[4 * (((y + 1) % size) * size + x) + c]);
      }
      expect(across).toBeGreaterThan(1.5 * along);
    }
    expect(coverage[0]).toBeGreaterThan(coverage[2]);
    expect(coverage[2]).toBeGreaterThan(0.1 * size * size);
    expect(coverage[3]).toBeGreaterThan(0);
    expect(coverage[3]).toBeLessThan(0.1 * coverage[0]);
  });
});

it('repeats the cloud relief with outward slopes across all three tile seams', () => {
  const { data, size } = cloudDabs();
  const other = cloudDabs();
  expect(data.length).toBe(4 * size ** 3);
  expect(data.every((v, i) => v === other.data[i])).toBe(true);

  let total = 0, error = 0;
  for (let i = 0; i < size ** 3; i++) {
    total += data[4 * i];
    for (let axis = 0, stride = 1; axis < 3; axis++, stride *= size) {
      const coord = Math.floor(i / stride) % size;
      const at = (offset: number) => data[4 * (i + stride * ((coord + offset + size) % size - coord))];
      const slope = 128 + (at(-1) - at(1)) * (191 / 255);
      const expected = Math.max(0, Math.min(255, slope));
      error = Math.max(error, Math.abs(data[4 * i + axis + 1] - expected));
    }
  }
  expect(total / (255 * size ** 3)).toBeCloseTo(0.465, 2);
  // Half a unit for slope quantization plus two half-unit inputs.
  expect(error).toBeLessThan(1.26);
});
