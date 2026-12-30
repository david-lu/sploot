import { describe, expect, it } from 'vitest';
import { STROKE_ROWS } from '../src/brushstroke';
import { bristleAtlas } from '../../soar2/engine/bristleRelief';
import { BRUSH_SHEETS, subjectBrush } from '../../soar2/engine/subjectBrush';

describe('Soar2 brush selection by material and placement', () => {
  const { data, width, height } = subjectBrush();
  const rows = width / STROKE_ROWS;

  it('keeps all four cloud relief channels and repeats exactly after a reload', () => {
    const oil = bristleAtlas();
    expect(height).toBe(width * BRUSH_SHEETS);
    expect(width).toBe(oil.size);
    expect(oil.data.every((v, i) => v === data[i])).toBe(true);
    const other = subjectBrush().data;
    expect(other.every((v, i) => v === data[i])).toBe(true);
  });

  for (let row = 0; row < STROKE_ROWS; ++row) {
    const at = (sheet: number, x: number, y: number, channel: number) =>
      data[4 * (((sheet * width + row * rows + y) * width) + x) + channel];
    const load = (sheet: number, channel: number, t: number) => {
      let ink = 0;
      for (let y = 0; y < rows; ++y) ink += at(sheet, Math.floor(width * t), y, channel);
      return ink / (255 * rows);
    };

    it(`has a broad flat, a narrow bevel and a short dry mark in row ${row}`, () => {
      const flat = load(1, 0, 0.44);
      const bevel = load(1, 1, 0.44);
      expect(flat).toBeGreaterThan(bevel);
      expect(bevel).toBeGreaterThan(0.16);
      expect(load(1, 2, 0.28)).toBeGreaterThan(0.07);
      expect(load(1, 2, 0.81)).toBe(0);
      expect(load(1, 0, 0.81)).toBeGreaterThan(0.25);
    });

    it(`tapers towards the growing tip and separates the fan bristles in row ${row}`, () => {
      expect(load(2, 0, 0.5)).toBeGreaterThan(load(2, 0, 0.8));
      expect(load(2, 1, 0.75)).toBeLessThan(0.55 * load(2, 1, 0.25));
      expect(load(2, 2, 0.8)).toBeGreaterThan(0.12);
      const x = Math.floor(width * 0.83);
      expect(at(2, x, rows / 2, 2)).toBeLessThan(at(2, x, rows * 3 / 4, 2));
    });
  }
});
