/**
 * The same triangles, each with its own winding, in an order that reuses the GPU's recently shaded vertices
 * (Sander, Nehab and Barczak, "Fast Triangle Reordering for Vertex Locality and Reduced Overdraw", 2007). The
 * vertices keep their numbers, so attributes that refer to other vertices by index stay valid.
 */
export function cacheOrder<T extends Uint16Array | Uint32Array>(index: T, cache = 16): T {
  const triangles = index.length / 3;
  let vertices = 0;
  for (let i = 0; i < index.length; i++) vertices = Math.max(vertices, index[i] + 1);
  // Each vertex's triangles, as offsets into one list.
  const start = new Uint32Array(vertices + 1);
  for (let i = 0; i < index.length; i++) start[index[i] + 1]++;
  for (let v = 0; v < vertices; v++) start[v + 1] += start[v];
  const fill = start.slice(0, vertices), adjacent = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) adjacent[fill[index[i]]++] = (i / 3) | 0;
  const live = new Int32Array(vertices);
  for (let v = 0; v < vertices; v++) live[v] = start[v + 1] - start[v];
  const stamp = new Float64Array(vertices).fill(-Infinity), emitted = new Uint8Array(triangles);
  const out = new (index.constructor as { new (n: number): T })(index.length);
  const dead: number[] = [], candidates: number[] = [];
  let written = 0, time = cache + 1, cursor = 0, fan = vertices ? 0 : -1;
  while (fan >= 0) {
    candidates.length = 0;
    for (let k = start[fan]; k < start[fan + 1]; k++) {
      const t = adjacent[k];
      if (emitted[t]) continue;
      emitted[t] = 1;
      for (let j = 0; j < 3; j++) {
        const v = index[3 * t + j];
        out[written++] = v;
        dead.push(v);
        candidates.push(v);
        live[v]--;
        if (time - stamp[v] > cache) stamp[v] = time++;
      }
    }
    // The next fan: a vertex still in the cache with triangles left, preferring the one that stays longest.
    let next = -1, best = -1;
    for (const v of candidates) {
      if (live[v] <= 0) continue;
      const priority = time - stamp[v] + 2 * live[v] <= cache ? time - stamp[v] : 0;
      if (priority > best) { best = priority; next = v; }
    }
    while (next < 0 && dead.length) {
      const v = dead.pop()!;
      if (live[v] > 0) next = v;
    }
    if (next < 0) {
      while (cursor < vertices && live[cursor] <= 0) cursor++;
      next = cursor < vertices ? cursor : -1;
    }
    fan = next;
  }
  return out;
}

/** Vertices shaded per triangle by a first-in first-out cache of the given size. */
export function missRatio(index: ArrayLike<number>, cache = 16) {
  const queue: number[] = [];
  let misses = 0;
  for (let i = 0; i < index.length; i++) {
    if (queue.includes(index[i])) continue;
    misses++;
    queue.push(index[i]);
    if (queue.length > cache) queue.shift();
  }
  return misses / (index.length / 3);
}
