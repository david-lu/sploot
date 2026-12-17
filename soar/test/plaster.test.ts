import { expect, it } from 'vitest';
import { plasterTexture } from '../src/plaster';

it('paints long upright marks in the building reflection mask without shifting the average gloss', () => {
  const { data, width, height } = plasterTexture().image;
  const pressure = (x: number, y: number) => data![4 * ((y % height) * width + x % width) + 3];
  let across = 0, along = 0, total = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = pressure(x, y);
    total += value;
    across += Math.abs(value - pressure(x + 4, y));
    along += Math.abs(value - pressure(x, y + 4));
  }
  expect(Math.abs(total / (width * height) - 128)).toBeLessThan(10);
  expect(across).toBeGreaterThan(1.5 * along);
});
