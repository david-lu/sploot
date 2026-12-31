import { expect, it } from 'vitest';
import { Data3DTexture, Vector3 } from 'three';
import { BALL_STRIDE } from '../src/cloudBake';
import { puffsOf, type PuffMeta } from '../src/puffs';
import { puffSoftness } from '../../soar2/engine/cloudSoftness';

function section(centre: number) {
  // A five-cell vertical section, with centres at y = 900 through 1100.
  const puffs = new Data3DTexture(new Uint8Array(40), 10, 2, 2);
  const data = new Float32Array(2 * BALL_STRIDE);
  for (let i = 0; i < 2; i++) {
    const at = i * BALL_STRIDE;
    data[at + 1] = 950 + 100 * i;
    data.fill(140, at + 4, at + 7);
    data[at + 9] = centre;
    data[at + 11] = 0.2 + i * 0.6;
    data[at + 13] = 67;
  }
  const balls = {
    data, radius: new Float32Array([140, 140]), start: new Int32Array([0]),
    count: new Int32Array([2]), at: new Float32Array(4),
  };
  return puffSoftness({
    puffs, balls,
    puffMin: new Vector3(-25, 875, -25), puffMax: new Vector3(25, 1125, 25),
  });
}

it('keeps one condensation level across different overlapping puffs', () => {
  const { data, width, height, depth } = section(1033);
  expect([width, height, depth]).toEqual([5, 1, 1]);
  expect(Array.from(data.filter((_, i) => i % 2 === 0))).toEqual([51, 51, 51, 204, 204]);
  expect(Array.from(data.filter((_, i) => i % 2 === 1))).toEqual([56, 92, 128, 164, 200]);
});

it('leaves the low deck firm and fully clear of the upper layer cutoff', () => {
  expect(Array.from(section(200).data)).toEqual([0, 255, 0, 255, 0, 255, 0, 255, 0, 255]);
});

it('uses the floor of the closest bank even when its softness is zero', () => {
  const meta: PuffMeta = { cloud: [], form: [] };
  const shapes = puffsOf([
    { shape: 'ball', min: [300, 1000, -100], max: [500, 1200, 100] },
    { shape: 'ball', min: [200, 900, -200], max: [600, 1300, 200] },
  ], 11, undefined, meta);
  const data = new Float32Array(shapes.length * BALL_STRIDE);
  shapes.forEach((p, i) => {
    const at = i * BALL_STRIDE;
    data.set([p.x, p.y, p.z, 0, p.rx, p.ry, p.rz], at);
    data.set(meta.form.slice(6 * i, 6 * i + 3), at + 8);
    data[at + 11] = i === 0 ? 1 : 0;
    data.set(meta.form.slice(6 * i + 3, 6 * i + 6), at + 12);
  });
  const puffs = new Data3DTexture(new Uint8Array(14 * 6 * 6), 14, 6, 6);
  const grid = puffSoftness({
    puffs, puffMin: new Vector3(-600, 550, -750), puffMax: new Vector3(600, 1250, 750),
    balls: {
      data, radius: Float32Array.from(shapes, p => p.rx), start: new Int32Array([0, 1]),
      count: new Int32Array([1, 1]), at: new Float32Array(8),
    },
  });
  // The height axis is contiguous. At x = 400 and z = 0 the larger
  // bank's floor is y = 900. The opposite column contains only air.
  const column = (x: number, z: number) => {
    const offset = 2 * grid.width * (z * grid.height + x);
    return Array.from(grid.data.subarray(offset, offset + 2 * grid.width));
  };
  expect(column(2, 1)).toEqual([0, 0, 0, 0, 0, 56, 0, 128, 0, 200, 0, 255, 0, 255]);
  expect(column(0, 1)).toEqual([0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255]);
});
