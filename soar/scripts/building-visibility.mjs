/**
 * Offline alternative for the single-sided, opaque building shells. Rank the
 * original triangles by the area they actually contribute to exterior views.
 * Windows stay open because this never moves vertices or creates new faces.
 * A low budget can still leave gaps, especially when looking into a ruin.
 */
export function rankExterior(positions, indices) {
  const scores = new Uint32Array(indices.length / 3);
  const render = projector(positions, indices);
  for (const pitch of [-1.1, -0.45, 0, 0.45, 1.1]) {
    for (let i = 0; i < 12; i++) {
      const { front, layers } = render(i * Math.PI / 6, pitch);
      for (let p = 0; p < front.length; p++) {
        // Give extra weight to faces whose removal would expose the sky.
        if (front[p] >= 0) scores[front[p]] += layers[p] === 1 ? 3 : 1;
      }
    }
  }
  return Uint32Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]);
}

/** Use the same ranking for both levels so the far shell is a subset of
 * the middle one. Preserve the source order for the vertex cache. */
export function exteriorIndices(indices, rank, triangles) {
  const selected = rank.slice(0, triangles).sort();
  const result = new Uint32Array(selected.length * 3);
  for (let i = 0; i < selected.length; i++) {
    const at = 3 * selected[i];
    for (let c = 0; c < 3; c++) result[3 * i + c] = indices[at + c];
  }
  return result;
}

// Orthographic depth and face IDs. Normalise to the bounding sphere so
// packed glTF positions and unpacked positions get the same sampling density.
function projector(positions, indices) {
  const size = 448;
  const depth = new Float32Array(size * size);
  const front = new Int32Array(depth.length);
  const layers = new Uint8Array(depth.length);
  const screen = new Float32Array(positions.length);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    min[axis] = Math.min(min[axis], positions[i]);
    max[axis] = Math.max(max[axis], positions[i]);
  }
  const centre = min.map((lo, i) => (lo + max[i]) / 2);
  const scale = (size - 2) / Math.hypot(...min.map((lo, i) => max[i] - lo));
  return (yaw, pitch) => {
    const u = Math.sin(yaw), v = Math.cos(yaw), s = Math.sin(pitch), c = Math.cos(pitch);
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i] - centre[0], y = positions[i + 1] - centre[1], z = positions[i + 2] - centre[2];
      const forward = x * u + z * v;
      screen[i] = (x * v - z * u) * scale + size / 2;
      screen[i + 1] = (y * c - forward * s) * scale + size / 2;
      screen[i + 2] = y * s + forward * c;
    }
    front.fill(-1);
    depth.fill(-Infinity);
    layers.fill(0);
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, d = indices[i + 2] * 3;
      const ax = screen[a], ay = screen[a + 1], az = screen[a + 2];
      const bx = screen[b], by = screen[b + 1], dx = screen[d], dy = screen[d + 1];
      const area = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
      if (area <= 0) continue; // Back faces are culled in the game too.
      const left = Math.ceil(Math.min(ax, bx, dx)), right = Math.floor(Math.max(ax, bx, dx));
      const bottom = Math.ceil(Math.min(ay, by, dy)), top = Math.floor(Math.max(ay, by, dy));
      for (let y = bottom; y <= top; y++) {
        for (let x = left; x <= right; x++) {
          const r = ((x - ax) * (dy - ay) - (y - ay) * (dx - ax)) / area;
          const t = ((y - ay) * (bx - ax) - (x - ax) * (by - ay)) / area;
          if (r < 0 || t < 0 || r + t > 1) continue;
          const z = az + r * (screen[b + 2] - az) + t * (screen[d + 2] - az);
          const p = y * size + x;
          if (layers[p] < 2) layers[p]++;
          if (z > depth[p]) { depth[p] = z; front[p] = i / 3; }
        }
      }
    }
    return { front, layers };
  };
}
