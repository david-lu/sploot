import { expect, it } from 'vitest';
import { bakeFacade } from '../scripts/facade-geometry.mjs';

it('bakes both sides of a wall into one plane and leaves a window open', () => {
  const vertices = [], indices = [];
  const quad = (x, y, w, h, z) => {
    const i = vertices.length / 3;
    vertices.push(x, y, z, x + w, y, z, x + w, y + h, z, x, y + h, z);
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  for (const z of [0, 0.2]) {
    quad(0, 0, 6, 1, z);
    quad(0, 3, 6, 1, z);
    quad(0, 1, 2, 2, z);
    quad(4, 1, 2, 2, z);
  }
  quad(0, 0, 6, 4, -3);
  const { rgba, width, height, uv1, position, index } = bakeFacade(vertices, indices);
  expect(index).toHaveLength(12);
  const front = position[2] > position[14] ? 0 : 1, back = 1 - front;
  expect(position[front * 12 + 2]).toBeCloseTo(0.1);
  expect(position[back * 12 + 2]).toBeCloseTo(-3);
  const sample = (card, u, v) => {
    const i = card * 8;
    const x = Math.floor((uv1[i] + u * (uv1[i + 4] - uv1[i])) * width);
    const y = Math.floor((uv1[i + 1] + v * (uv1[i + 5] - uv1[i + 1])) * height);
    return rgba[4 * (y * width + x) + 3];
  };
  expect(sample(front, 0.5, 0.5)).toBe(0);
  expect(sample(front, 0.5, 0.1)).toBe(255);
  expect(sample(front, 0.8, 0.5)).toBe(255);
  expect(sample(back, 0.5, 0.5)).toBe(255);
});

it('bakes the textured wall through the original UVs before the paint pass', () => {
  const vertices = [0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0];
  const texture = {
    uv: [-1, 0, 0, 0, 0, 1, -1, 1],
    size: 2,
    image: [200, 0, 0, 0, 150, 0, 0, 0, 100, 50, 50, 50],
  };
  const { rgba, uv1, width, height } = bakeFacade(vertices, [0, 1, 2, 0, 2, 3], texture);
  const pixel = (x, y) => {
    const p = 4 * ((uv1[1] * height + y) * width + uv1[0] * width + x);
    return [...rgba.slice(p, p + 4)];
  };
  expect(pixel(3, 3)).toEqual([200, 0, 0, 255]);
  expect(pixel(12, 3)).toEqual([0, 150, 0, 255]);
  expect(pixel(3, 12)).toEqual([0, 0, 100, 255]);
  expect(pixel(12, 12)).toEqual([50, 50, 50, 255]);
  expect(pixel(-1, 3)).toEqual([0, 0, 0, 0]);
});
