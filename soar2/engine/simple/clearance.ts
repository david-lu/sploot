const GAP = 2; // voxels of the puff field to each cell of the clearance, each way
const GAP_UNIT = 8; // metres
export const CLEARANCE_RANGE = 255 * GAP_UNIT;
/** Metres of clear air around each place, so that a ray can cross the sky in
 * a few strides. Every point is at least this far from any cloud. */
export function cloudClearance(
  { data, width, height, depth }: { data: ArrayLike<number>; width: number; height: number; depth: number },
  size: readonly [number, number, number], solid = 51,
) {
  const n = [width, height, depth].map(v => Math.ceil(v / GAP));
  const h = [size[0] / width, size[1] / height, size[2] / depth].map(v => v * GAP);
  const [nx, ny, nz] = n, far = 1e9;
  const field = new Float32Array(nx * ny * nz).fill(far);
  for (let z = 0, i = 0; z < depth; z++) for (let y = 0; y < height; y++) {
    const row = ((z / GAP | 0) * ny + (y / GAP | 0)) * nx;
    for (let x = 0; x < width; x++, i++) if (data[i] > solid) field[row + (x / GAP | 0)] = 0;
  }
  // Squared distances, one axis after another (Felzenszwalb and
  // Huttenlocher). The lower envelope of the parabolas along each line.
  const longest = Math.max(nx, ny, nz);
  const f = new Float64Array(longest), at = new Int32Array(longest), from = new Float64Array(longest + 1);
  for (let axis = 0, step = 1; axis < 3; step *= n[axis++]) {
    const length = n[axis], metres = h[axis] * h[axis], block = step * length;
    for (let b = 0; b < field.length; b += block) for (let o = b; o < b + step; o++) {
      let k = -1;
      // Measure from the near side of a cell to the near side of the cloud.
      const cell = (q: number) => field[o + q * step];
      for (let q = 0; q < length; q++) {
        f[q] = Math.min(cell(q), q > 0 ? cell(q - 1) : far, q + 1 < length ? cell(q + 1) : far);
        if (f[q] >= far) continue;
        const g = f[q] / metres + q * q;
        let s = -Infinity;
        while (k >= 0) {
          const v = at[k];
          s = (g - f[v] / metres - v * v) / (2 * (q - v));
          if (s > from[k]) break;
          k--;
        }
        at[++k] = q;
        from[k] = k ? s : -Infinity;
      }
      if (k < 0) continue;
      for (let q = 0, j = 0; q < length; q++) {
        while (j < k && from[j + 1] < q) j++;
        field[o + q * step] = (q - at[j]) ** 2 * metres + f[at[j]];
      }
    }
  }
  // The field is read between its voxels, so it can reach one further.
  const margin = Math.max(...h) / GAP;
  const out = new Uint8Array(field.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.max(0, (Math.sqrt(field[i]) - margin) / GAP_UNIT));
  return { data: out, width: nx, height: ny, depth: nz };
}
