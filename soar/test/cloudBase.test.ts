import { expect, it } from 'vitest';
import { Data3DTexture, Vector3 } from 'three';
import { BALL_STRIDE } from '../src/cloudBake';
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
