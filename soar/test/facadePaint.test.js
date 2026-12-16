import { expect, it } from 'vitest';
import { paintFacades } from '../scripts/facade-paint.mjs';

function wall(width, height, colour) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a = 255] = colour(x, y);
    rgba.set([r, g, b, a], 4 * (x + y * width));
  }
  return rgba;
}

it('carries paint across a colour boundary in the finished texture', () => {
  const source = wall(48, 32, x => x < 24 ? [92, 92, 92] : [102, 102, 102]);
  const original = source.slice();
  const paint = paintFacades(source, 48);
  const value = x => paint[3 * (16 * 48 + x)];
  expect(value(12)).toBeLessThan(128);
  expect(value(36)).toBeGreaterThan(128);
  const across = Array.from({ length: 8 }, (_, i) => value(20 + i));
  expect(across.some(v => v > value(12) && v < value(36))).toBe(true);
  expect(source).toEqual(original);
  expect(paintFacades(source, 48)).toEqual(paint);
});

it('drags paint into openings and keeps the original mask for zero brushwork', () => {
  const make = fill => wall(32, 32, (x, y) => {
    const a = y > 5 && y < 26 ? [191, 128, 64, 0, 0, 0, 64, 128, 191][x - 12] : 255;
    return a === 0 ? [fill, 0, fill, 0] : [100, 96, 69, a];
  });
  const rgba = make(0);
  const paint = paintFacades(rgba, 32);
  expect(paint.filter((_, i) => i % 3 === 1)).toEqual(rgba.filter((_, i) => i % 4 === 3));
  const painted = paint.filter((_, i) => i % 3 === 2);
  expect(painted.some((a, i) => a > 0 && rgba[4 * i + 3] === 0)).toBe(true);
  expect(paintFacades(make(255), 32)).toEqual(paint);
  const hole = 3 * (32 * 16 + 16);
  expect([...paint.slice(hole, hole + 3)]).toEqual([128, 0, 0]);
});

it('merges fine texture grain into flat paint', () => {
  const rgba = wall(48, 48, (x, y) => {
    const v = (x + y) % 2 ? 94 : 106;
    return [v, v, v];
  });
  const paint = paintFacades(rgba, 48);
  const centre = 3 * (24 * 48 + 24);
  expect(paint[centre]).toBe(paint[centre + 3]);
});
