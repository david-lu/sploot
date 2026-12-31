import { describe, expect, it } from 'vitest';
import { BED_HEIGHT, CAST_DEPTH, castMap, weatherMap } from '../../soar2/engine/concreteMaps';

describe('Soar2 concrete and moss', () => {
  it('keeps pores isolated in a continuous wall and roof surface', () => {
    const map = castMap();
    const { width, height } = map.image;
    const data = map.image.data!;
    const coverage: number[] = [];
    for (let layer = 0; layer < 2; layer++) {
      const start = layer * width * height;
      const rows = new Uint32Array(height), cols = new Uint32Array(width);
      let pores = 0, deepest = 0;
      for (let i = 0; i < width * height; i++) {
        const depth = data[4 * (start + i) + 3] * CAST_DEPTH / 255;
        deepest = Math.max(deepest, depth);
        if (depth < 0.008) continue;
        pores++;
        rows[Math.floor(i / width)]++;
        cols[i % width]++;
      }
      // Recessed seams would cover much of a row or column. Voids
      // should be local and rare, with the intact paste between them.
      expect(Math.max(...rows)).toBeLessThan(width * 0.1);
      expect(Math.max(...cols)).toBeLessThan(height * 0.1);
      expect(deepest).toBeGreaterThan(0.011);
      expect(deepest).toBeLessThan(CAST_DEPTH);
      expect(pores).toBeGreaterThan(100);
      coverage.push(pores);
    }
    expect(coverage[0]).toBeGreaterThan(coverage[1]);
    map.dispose();
  });

  it('channels runoff vertically without banding the curing colour', () => {
    const map = weatherMap();
    expect(map.image.depth).toBe(2);
    const { width, height } = map.image;
    const data = map.image.data!;
    const ratio = (channel: number) => {
      let across = 0, down = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const at = (x: number, y: number) => data[4 * (y * width + x) + channel];
        across += Math.abs(at(x, y) - at((x + 1) % width, y));
        down += Math.abs(at(x, y) - at(x, (y + 1) % height));
      }
      return across / down;
    };
    expect(ratio(0)).toBeGreaterThan(3);
    expect(ratio(1)).toBeLessThan(1.6);
    map.dispose();
  });

  it('groups raised moss tips into strokes and leaves quiet ground between them', () => {
    const map = castMap();
    const { width, height, depth } = map.image;
    expect(depth).toBe(3);
    const data = map.image.data!.subarray(8 * width * height);
    let tips = 0, neighbours = 0, base = 0, tipHeight = 0, baseHeight = 0, clipped = 0;
    for (let i = 0; i < data.length; i += 4) {
      const h = BED_HEIGHT * data[i + 3] / 255;
      if (data[i + 2] > 168) {
        tips++;
        tipHeight += h;
        const right = (i + 4) % (4 * width) === 0 ? i + 4 - 4 * width : i + 4;
        if (data[right + 2] > 168) neighbours++;
        if (data[(i + 4 * width + 2) % data.length] > 168) neighbours++;
      }
      if (data[i + 2] < 60) { base++; baseHeight += h; }
      if (data[i + 3] === 255) clipped++;
    }
    // Isolated rosettes lose their tips at the first mip. Most bright
    // texels should share the stroke with the next one on either axis.
    expect(neighbours / (2 * tips)).toBeGreaterThan(0.7);
    expect(tips).toBeGreaterThan(0.05 * width * height);
    expect(base).toBeGreaterThan(0.45 * width * height);
    expect(tipHeight / tips).toBeGreaterThan(baseHeight / base + 0.003);
    expect(clipped).toBeLessThan(0.001 * data.length / 4);
    map.dispose();
  });
});
