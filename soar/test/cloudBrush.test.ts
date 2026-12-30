import { describe, expect, it } from 'vitest';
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
