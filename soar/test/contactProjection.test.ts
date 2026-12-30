import { PerspectiveCamera, Vector4 } from 'three';
import { describe, expect, it } from 'vitest';

describe('Soar2 perspective depth taps', () => {
  it('can omit the zero terms of the inverse projection, including for a cropped view', () => {
    for (const fov of [42, 65, 98]) {
      const camera = new PerspectiveCamera(fov, 1.6, 0.1, 16000);
      for (const cropped of [false, true]) {
        if (cropped) {
          camera.filmOffset = 1.5;
          camera.setViewOffset(2048, 1280, 118, 201, 1280, 800);
        }
        const inv = camera.projectionMatrixInverse, m = inv.elements;
        for (const z of [-1, 0, 0.99, 0.99999, 1]) {
          for (const [x, y] of [[-1, 1], [0, 0], [1, -1], [0.51, 0.36]]) {
            // ContactLight.surfaceViewAt only reads these six coefficients.
            const tap = new Vector4(x * m[0] + m[12], y * m[5] + m[13], m[14], z * m[11] + m[15]);
            const full = new Vector4(x, y, z, 1).applyMatrix4(inv);
            expect(tap.divideScalar(tap.w).equals(full.divideScalar(full.w))).toBe(true);
          }
        }
      }
    }
  });
});
