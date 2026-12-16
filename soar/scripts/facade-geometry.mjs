/** Bake the opaque faces of one building in metres, y up. A pair of
 * parallel faces on the two sides of a thin wall becomes a single
 * two-sided cutout. Keep separate planes for floors and interior walls
 * so they move behind each other when seen through the openings. */
function planes(positions, indices, texture) {
  const axes = [[], [], []];
  for (let i = 0; i < indices.length; i += 3) {
    const corners = [0, 1, 2].map(j => {
      const vertex = indices[i + j], p = 3 * vertex;
      const point = [positions[p], positions[p + 1], positions[p + 2]];
      if (texture) point.push(texture.uv[2 * vertex], texture.uv[2 * vertex + 1]);
      return point;
    });
    const [a, b, c] = corners;
    const area = [0, 1, 2].map(k => {
      const u = (k + 1) % 3, v = (k + 2) % 3;
      return Math.abs((b[u] - a[u]) * (c[v] - a[v]) - (c[u] - a[u]) * (b[v] - a[v])) / 2;
    });
    const axis = area.indexOf(Math.max(...area));
    if (area[axis] < 1e-6) continue;
    axes[axis].push({ corners, area: area[axis], depth: (a[axis] + b[axis] + c[axis]) / 3 });
  }

  const result = [];
  for (const [axis, triangles] of axes.entries()) {
    // Find the dominant planes first. A reveal or a chipped corner should
    // not pull a whole wall off its original plane.
    const radius = axis === 1 ? 0.72 : 0.55;
    const bins = new Map();
    for (const t of triangles) {
      const key = Math.round(t.depth * 10) / 10;
      bins.set(key, (bins.get(key) ?? 0) + t.area);
    }
    const groups = [];
    for (const [at] of [...bins].sort((a, b) => b[1] - a[1])) {
      if (!groups.some(g => Math.abs(g.at - at) <= radius)) groups.push({ at, faces: [], area: 0, sum: 0 });
    }
    for (const t of triangles) {
      const g = groups.reduce((best, next) => Math.abs(t.depth - next.at) < Math.abs(t.depth - best.at) ? next : best);
      g.faces.push(t.corners);
      g.area += t.area;
      g.sum += t.area * t.depth;
    }
    for (const g of groups) {
      if (g.area < 4) continue; // Isolated fragments and narrow reveals.
      const u = axis === 0 ? 2 : 0, v = axis === 1 ? 2 : 1;
      let x = Infinity, y = Infinity, right = -Infinity, top = -Infinity;
      for (const face of g.faces) for (const p of face) {
        x = Math.min(x, p[u]); y = Math.min(y, p[v]);
        right = Math.max(right, p[u]); top = Math.max(top, p[v]);
      }
      const width = right - x, height = top - y;
      // Very sparse planes are mostly discarded pixels.
      if (g.area < 0.05 * width * height) continue;
      const density = axis === 1 ? 2 : 4;
      result.push({ axis, u, v, depth: g.sum / g.area, faces: g.faces, x, y, width, height,
        w: Math.max(2, Math.ceil(width * density)), h: Math.max(2, Math.ceil(height * density)) });
    }
  }
  return result;
}

// Rasterise both sides at twice the mask resolution. The union is solid
// wherever there was concrete and transparent through the original openings.
function raster(plane, pixels, stride, texture) {
  const { w, h, x, y, u, v, width, height, left, top } = plane;
  const mask = new Uint8Array(w * h * 4);
  const rgb = new Uint8Array(mask.length * 3);
  for (const face of plane.faces) {
    const [a, b, c] = face;
    const [[ax, ay], [bx, by], [cx, cy]] = face.map(p => [(p[u] - x) * (2 * w) / width - 0.5, (p[v] - y) * (2 * h) / height - 0.5]);
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area) continue;
    const x0 = Math.ceil(Math.min(ax, bx, cx)), x1 = Math.floor(Math.max(ax, bx, cx));
    const y0 = Math.ceil(Math.min(ay, by, cy)), y1 = Math.floor(Math.max(ay, by, cy));
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const r = ((i - ax) * (cy - ay) - (j - ay) * (cx - ax)) / area;
      const t = ((j - ay) * (bx - ax) - (i - ax) * (by - ay)) / area;
      if (r < 0 || t < 0 || r + t > 1) continue;
      const at = j * w * 2 + i;
      mask[at] = 1;
      if (texture) {
        // Interpolate the source triangle's UVs before wrapping at tile seams.
        const texU = a[3] + (b[3] - a[3]) * r + (c[3] - a[3]) * t;
        const texV = a[4] + (b[4] - a[4]) * r + (c[4] - a[4]) * t;
        const col = Math.floor((texU - Math.floor(texU)) * texture.size);
        const row = Math.floor((texV - Math.floor(texV)) * texture.size);
        const texel = 3 * (row * texture.size + col);
        for (let k = 0; k < 3; k++) rgb[3 * at + k] = texture.image[texel + k];
      }
    }
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const p = j * w * 4 + 2 * i, q = p + 2 * w;
    const n = mask[p] + mask[p + 1] + mask[q] + mask[q + 1];
    if (!n) continue;
    const dst = 4 * ((j + top) * stride + left + i);
    pixels[dst + 3] = Math.round(255 * n / 4);
    for (let k = 0; k < 3; k++) {
      const a = 3 * p + k, b = 3 * q + k;
      pixels[dst + k] = Math.round((rgb[a] + rgb[a + 3] + rgb[b] + rgb[b + 3]) / n);
    }
  }
}

export function bakeFacade(positions, indices, texture) {
  const cards = planes(positions, indices, texture).sort((a, b) => b.h - a.h);
  // Eight empty texels between cards keep adjacent brush strokes separate.
  const pad = 4;
  const width = Math.max(512, ...cards.map(p => p.w + 2 * pad));
  let x = 0, y = 0, row = 0;
  for (const p of cards) {
    if (x + p.w + 2 * pad > width) { x = 0; y += row; row = 0; }
    p.left = x + pad;
    p.top = y + pad;
    row = Math.max(row, p.h + 2 * pad);
    x += p.w + 2 * pad;
  }
  const height = y + row;
  const rgba = new Uint8Array(width * height * 4);
  const position = [], normal = [], uv = [], uv1 = [], index = [];
  for (const p of cards) {
    raster(p, rgba, width, texture);
    const n = position.length / 3;
    for (const [i, j] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const point = [], direction = [0, 0, 0];
      point[p.axis] = p.depth;
      point[p.u] = p.x + i * p.width;
      point[p.v] = p.y + j * p.height;
      direction[p.axis] = p.axis === 2 ? 1 : -1;
      position.push(...point);
      normal.push(...direction);
      // UV0 tiles the existing concrete map, UV1 selects the baked cutout.
      uv.push(point[p.u] / 60, -point[p.v] / 60);
      uv1.push((p.left + i * p.w) / width, (p.top + j * p.h) / height);
    }
    index.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  return { position, normal, uv, uv1, index, rgba, width, height };
}
