import { describe, it, expect } from 'vitest';
import { brushStrokes, STROKE_ROWS } from '../src/brushstroke';
import { bristleAtlas } from '../../soar2/engine/bristleRelief';

describe('Soar2 oil relief', () => {
  it('keeps the original coverage and height while packing both shoulders of each brush', () => {
    const ref = brushStrokes();
    const { data, size } = bristleAtlas();
    expect(size).toBe(ref.size);
    expect(data.every((v, i) => (i % 4 >= 2) || v === ref.data[i])).toBe(true);
    const height = size / STROKE_ROWS;
    const step = Math.round(0.12 * height);
    for (let row = 0; row < STROKE_ROWS; ++row) {
      let left = 0, right = 0, leaked = 0;
      for (let y = 0; y < height; ++y) {
        for (let x = 0; x < size; ++x) {
          const i = 4 * ((row * height + y) * size + x);
          const a = data[i + 2], b = data[i + 3];
          if (y < step) leaked += a;
          if (y >= height - step) leaked += b;
          if (data[i] < 64) continue;
          if (a - b > 16) ++left;
          if (b - a > 16) ++right;
        }
      }
      expect(leaked).toEqual(0);
      expect(Math.min(left, right)).toBeGreaterThan(size);
    }
  });
});
