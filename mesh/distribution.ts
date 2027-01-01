/** Linked lists in model space. A query visits the cell and 26 neighbours.
 * The longest axis of a prepared model is two units. */
export function neighbourhood(positions: Float32Array, count: number, radius: number) {
  const side = Math.ceil(2 / radius) + 3;
  const cells = new Map<number, number>(), next = new Int32Array(count);
  const cell = (k: number) => Math.floor(positions[k] / radius) +
    side * (Math.floor(positions[k + 1] / radius) + side * Math.floor(positions[k + 2] / radius));
  for (let i = 0; i < count; i++) {
    const key = cell(i * 3);
    next[i] = cells.get(key) ?? -1;
    cells.set(key, i);
  }
  const offsets: number[] = [];
  for (let z = -1; z <= 1; z++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++)
    offsets.push(x + side * (y + side * z));
  return { cells, next, offsets, cell };
}

/** Weighted sample elimination (Yuksel, 2015), with an additional distance in
 * colour and normal space. Crowded samples of the *same* feature go first.
 * Samples on the other side of a part boundary never compete. */
export function eliminate(count: number, keep: number, spacing: number, detail: number,
  p: Float32Array, n: Float32Array, c: Uint8Array, ids: Uint32Array) {
  const radius = 1.45 * spacing, inv = 1 / (radius * radius);
  const { cell, cells, next, offsets } = neighbourhood(p, count, radius);
  const score = new Float64Array(count);
  const heap = new Int32Array(count), rank = new Int32Array(count);
  let end = count;
  function sink(k: number) {
    const root = heap[k];
    while (2 * k + 1 < end) {
      let child = 2 * k + 1;
      if (child + 1 < end && score[heap[child + 1]] > score[heap[child]]) child++;
      if (score[root] >= score[heap[child]]) break;
      heap[k] = heap[child];
      rank[heap[k]] = k;
      k = child;
    }
    heap[k] = root;
    rank[root] = k;
  }
  function neighbours(i: number, remove: boolean) {
    const a = i * 3, key = cell(a);
    for (const offset of offsets) {
      for (let j = cells.get(key + offset) ?? -1; j >= 0; j = next[j]) {
        if ((remove ? rank[j] < 0 : j <= i) || ids[i] !== ids[j]) continue;
        const b = j * 3;
        const dist = inv * ((p[a] - p[b]) ** 2 + (p[a + 1] - p[b + 1]) ** 2 + (p[a + 2] - p[b + 2]) ** 2);
        if (dist >= 1) continue;
        const turn = 1 - (n[a] * n[b] + n[a + 1] * n[b + 1] + n[a + 2] * n[b + 2]);
        const colour = (c[i * 4] - c[j * 4]) ** 2 + (c[i * 4 + 1] - c[j * 4 + 1]) ** 2 + (c[i * 4 + 2] - c[j * 4 + 2]) ** 2;
        const x = Math.max(0, 1 - dist - detail * (turn + colour / 65025));
        const w = x * x * x * x;
        if (!w) continue;
        if (remove) {
          score[j] -= w;
          sink(rank[j]);
        } else {
          score[i] += w;
          score[j] += w;
        }
      }
    }
  }
  for (let i = 0; i < count; i++) {
    rank[i] = heap[i] = i;
    neighbours(i, false);
  }
  for (let i = (end >> 1) - 1; i >= 0; i--) sink(i);
  while (end > keep) {
    const i = heap[0];
    heap[0] = heap[--end];
    rank[i] = -1;
    sink(0);
    neighbours(i, true);
  }
  return rank;
}
