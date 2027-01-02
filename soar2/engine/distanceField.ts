// Distance to the nearest wall on a grid around the eye, straight from the
// collision triangles. Shared by the worker and the tests.

export const CELLS = 128;
export const CELL = 0.35;
/** The farthest distance a texel can hold, in metres. */
export const FAR = 8;
/** Grid cells around a triangle that receive its exact distance. */
const BAND = 2;

/** Squared distance from a point to a triangle (Ericson, Real-Time Collision Detection). */
export function triangleDistance2(px: number, py: number, pz: number, t: ArrayLike<number>, o: number) {
  const ax = t[o], ay = t[o + 1], az = t[o + 2];
  const abx = t[o + 3] - ax, aby = t[o + 4] - ay, abz = t[o + 5] - az;
  const acx = t[o + 6] - ax, acy = t[o + 7] - ay, acz = t[o + 8] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let v = 0, w = 0;
  if (!(d1 <= 0 && d2 <= 0)) {
    const ab2 = abx * abx + aby * aby + abz * abz, ac2 = acx * acx + acy * acy + acz * acz;
    const abac = abx * acx + aby * acy + abz * acz;
    const d3 = d1 - ab2, d4 = d2 - abac, d5 = d1 - abac, d6 = d2 - ac2;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) v = 1;
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3);
    else if (d6 >= 0 && d5 <= d6) w = 1;
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6);
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + d5 - d6); v = 1 - w; }
    else { const s = 1 / (va + vb + vc); v = vb * s; w = vc * s; }
  }
  const x = apx - v * abx - w * acx, y = apy - v * aby - w * acy, z = apz - v * abz - w * acz;
  return x * x + y * y + z * z;
}

/** Squared distance to the nearest seed along one row, and which one it was
 * (Felzenszwalb and Huttenlocher). Rows without a seed return false. */
function transformRow(f: Float32Array, out: Float32Array, from: Int32Array, at: Int32Array, edge: Float32Array, n: number) {
  let k = -1;
  for (let q = 0; q < n; q++) {
    if (f[q] === Infinity) continue;
    let s = -Infinity;
    while (k >= 0) {
      const p = at[k];
      s = (f[q] + q * q - f[p] - p * p) / (2 * (q - p));
      if (s > edge[k]) break;
      k--;
      s = -Infinity;
    }
    at[++k] = q;
    edge[k] = s;
  }
  if (k < 0) return false;
  edge[k + 1] = Infinity;
  for (let q = 0, j = 0; q < n; q++) {
    while (edge[j + 1] < q) j++;
    from[q] = at[j];
    out[q] = (q - at[j]) ** 2 + f[at[j]];
  }
  return true;
}

/** One byte per cell, x fastest. `origin` is the corner of the first cell.
 * Each piece holds nine numbers per triangle in world metres. */
export function buildField(pieces: readonly Float32Array[], origin: readonly number[], n = CELLS, cell = CELL) {
  const squared = new Float32Array(n * n * n).fill(Infinity);
  const nearest = new Int32Array(squared.length).fill(-1);
  const kept: number[] = [];
  const local = new Float32Array(9);
  for (const piece of pieces) for (let t = 0; t + 9 <= piece.length; t += 9) {
    // Work in cells, with integer coordinates at the cell centres.
    for (let i = 0; i < 9; i++) local[i] = (piece[t + i] - origin[i % 3]) / cell - 0.5;
    const lo = [0, 0, 0], hi = [0, 0, 0];
    let outside = false;
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.max(0, Math.ceil(Math.min(local[a], local[a + 3], local[a + 6]) - BAND));
      hi[a] = Math.min(n - 1, Math.floor(Math.max(local[a], local[a + 3], local[a + 6]) + BAND));
      if (lo[a] > hi[a]) outside = true;
    }
    if (outside) continue;
    const ux = local[3] - local[0], uy = local[4] - local[1], uz = local[5] - local[2];
    const vx = local[6] - local[0], vy = local[7] - local[1], vz = local[8] - local[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-9) continue;
    nx /= length; ny /= length; nz /= length;
    const id = kept.length;
    kept.push(...local);
    const plane = nx * local[0] + ny * local[1] + nz * local[2];
    for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) {
      // Only the stretch of this row inside the slab around the plane.
      let x0 = lo[0], x1 = hi[0];
      const rest = plane - ny * y - nz * z;
      if (Math.abs(nx) > 1e-6) {
        const a = (rest - BAND) / nx, b = (rest + BAND) / nx;
        x0 = Math.max(x0, Math.ceil(Math.min(a, b)));
        x1 = Math.min(x1, Math.floor(Math.max(a, b)));
      } else if (Math.abs(rest) > BAND) continue;
      const row = n * (y + n * z);
      for (let x = x0; x <= x1; x++) {
        const d = triangleDistance2(x, y, z, local, 0);
        if (d < squared[row + x] && d <= BAND * BAND) { squared[row + x] = d; nearest[row + x] = id; }
      }
    }
  }
  // Spread outward from the cells that touch a wall. Carry the triangle along
  // and measure it again at the end, so the distance stays true to the wall
  // instead of to the centres of the cells.
  const seeds = squared.map(d => d <= 1 ? 0 : Infinity);
  const source = nearest.slice();
  const f = new Float32Array(n), out = new Float32Array(n), from = new Int32Array(n);
  const at = new Int32Array(n), edge = new Float32Array(n + 1), ids = new Int32Array(n);
  for (const stride of [1, n, n * n]) {
    const [a, b] = stride === 1 ? [n, n * n] : stride === n ? [1, n * n] : [1, n];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const row = i * a + j * b;
      for (let q = 0; q < n; q++) { f[q] = seeds[row + q * stride]; ids[q] = source[row + q * stride]; }
      if (!transformRow(f, out, from, at, edge, n)) continue;
      for (let q = 0; q < n; q++) { seeds[row + q * stride] = out[q]; source[row + q * stride] = ids[from[q]]; }
    }
  }
  const triangles = Float32Array.from(kept), limit = (FAR / cell + 1) ** 2;
  const bytes = new Uint8Array(squared.length).fill(255), scale = 255 * cell / FAR;
  for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, i++) {
    let d = squared[i];
    if (d === Infinity && seeds[i] <= limit) d = triangleDistance2(x, y, z, triangles, source[i]);
    if (d < Infinity) bytes[i] = Math.min(255, Math.round(Math.sqrt(d) * scale));
  }
  return bytes;
}
