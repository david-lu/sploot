import type { Vec3 } from './math';

/** The value at index k in numeric order. Reorders the scratch sample in place. */
export function selectRank(values: Float64Array, k: number): number {
  // Keep the typed array's ordering of NaNs and signed zeros.
  for (let i = 0; i < values.length; i++) {
    if (Number.isNaN(values[i]) || Object.is(values[i], -0)) return values.sort()[k];
  }
  let lo = 0, hi = values.length - 1, budget = values.length * 6;
  while (hi - lo > 32) {
    // Bound the work on samples that repeatedly give poor pivots.
    budget -= hi - lo + 1;
    if (budget < 0) break;
    // Use interior points so the two ends of a folded scan don't dominate.
    const q = (hi - lo) >>> 2;
    const a = values[lo + q], b = values[(lo + hi) >>> 1], c = values[hi - q];
    const pivot = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
    let i = lo, j = hi;
    while (i <= j) {
      while (values[i] < pivot) i++;
      while (values[j] > pivot) j--;
      if (i <= j) {
        const v = values[i];
        values[i++] = values[j];
        values[j--] = v;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return pivot;
  }
  return values.subarray(lo, hi + 1).sort()[k - lo];
}

/** Per-axis medians and median distance from that centre. Keep distant
 * background splats from setting the scale of the whole scene. */
export function medianSphere(positions: Float32Array, count: number, sampleSize: number) {
  const center: Vec3 = [0, 0, 0];
  if (!count) return { center, radius: 1 };
  const step = Math.max(1, Math.floor(count / sampleSize));
  const sample = new Float64Array(Math.ceil(count / step));
  const middle = sample.length >> 1;
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < sample.length; i++) sample[i] = positions[i * step * 3 + axis];
    center[axis] = selectRank(sample, middle);
  }
  // Measure from the original triples, since selection permutes the sample.
  for (let i = 0, j = 0; i < sample.length; i++, j += step * 3)
    sample[i] = Math.hypot(positions[j] - center[0], positions[j + 1] - center[1], positions[j + 2] - center[2]);
  return { center, radius: selectRank(sample, middle) || 1 };
}
