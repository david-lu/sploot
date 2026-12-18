import { STRIDE } from './scene';

/** A flat, threaded triangle BVH. The next child follows its parent and
 * each node records the index just past its subtree, so WGSL needs no
 * per-ray stack. The same reordered indices drive indexed rasterization. */
export function buildTree(vertices: Float32Array, indices: Uint32Array) {
  const n = indices.length / 3;
  const bounds = new Float32Array(6 * n);
  const coords = (t: number, v: number) => STRIDE * indices[3 * t + v];
  for (let t = 0; t < n; ++t) {
    for (let a = 0; a < 3; ++a) {
      const x = vertices[coords(t, 0) + a], y = vertices[coords(t, 1) + a], z = vertices[coords(t, 2) + a];
      bounds[6 * t + a] = Math.min(x, y, z);
      bounds[6 * t + 3 + a] = Math.max(x, y, z);
    }
  }
  const { nodes, order } = hierarchy(bounds);
  const triangles = new Uint32Array(indices.length);
  for (let j = 0; j < n; ++j) {
    for (let a = 0; a < 3; ++a) triangles[j * 3 + a] = indices[order[j] * 3 + a];
  }
  return { nodes, triangles };
}

/** Each leaf indexes a consecutive run in order. This layout is shared
 * by object-space triangles and world-space instance boxes. */
export function hierarchy(bounds: Float32Array, leafSize: 1 | 4 = 4) {
  const n = bounds.length / 6;
  if (!n || !Number.isInteger(n)) throw new Error('Expected at least one bounding box.');
  const order = Uint32Array.from({ length: n }, (_, i) => i);
  const centres = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) centres[3 * i + a] = (bounds[6 * i + a] + bounds[6 * i + 3 + a]) / 2;
  }
  // [min.xyz, skip, max.xyz, count << 28 | first triangle]
  const data = new Float32Array(8 * 2 * n);
  const words = new Uint32Array(data.buffer);
  let nodes = 0;
  function split(start: number, end: number) {
    const at = 8 * nodes++;
    const low = [Infinity, Infinity, Infinity],
      high = [-Infinity, -Infinity, -Infinity];
    for (let a = 0; a < 3; ++a) {
      data[at + a] = Infinity;
      data[at + a + 4] = -Infinity;
    }
    for (let j = start; j < end; ++j) {
      const t = order[j];
      for (let a = 0; a < 3; ++a) {
        low[a] = Math.min(low[a], centres[3 * t + a]);
        high[a] = Math.max(high[a], centres[3 * t + a]);
        data[at + a] = Math.min(data[at + a], bounds[6 * t + a]);
        data[at + 4 + a] = Math.max(data[at + 4 + a], bounds[6 * t + 3 + a]);
      }
    }
    if (end - start <= leafSize) {
      words[at + 7] = ((end - start) << 28) | start;
    } else {
      let axis = 0;
      for (let a = 1; a < 3; ++a) if (high[a] - low[a] > high[axis] - low[axis]) axis = a;
      const mid = (high[axis] + low[axis]) / 2;
      let cut = start;
      for (let j = start; j < end; ++j) {
        if (centres[order[j] * 3 + axis] < mid) {
          const t = order[cut];
          order[cut++] = order[j];
          order[j] = t;
        }
      }
      // Avoid a deep tree for coincident centres or long thin shards.
      if (Math.min(cut - start, end - cut) < (end - start) / 8) {
        order.subarray(start, end).sort((a, b) => centres[a * 3 + axis] - centres[b * 3 + axis]);
        cut = (start + end) >>> 1;
      }
      split(start, cut);
      split(cut, end);
    }
    words[at + 3] = nodes;
  }
  split(0, n);
  return { nodes: data.slice(0, nodes * 8), order };
}
