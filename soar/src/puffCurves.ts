import * as THREE from 'three';

type Weights = Map<number, number>;
const single = (i: number) => new Map([[i, 1]]);
function add(weights: Weights, i: number, w: number) {
  weights.set(i, (weights.get(i) ?? 0) + w);
}

/** Split the displaced triangles once, without taking any new noise samples.
 * Use a lighter version of Loop subdivision so the tips of the folds stay
 * close to their original heights. Share each midpoint between both faces. */
export function curvedPuffGeometry(base: THREE.InstancedBufferGeometry, threshold: number, previous?: Weights[]) {
  const samples = base.getAttribute('position'), triangles = base.getIndex()!.array;
  const fine = Array.from({ length: samples.count }, (_, i) => single(i));
  // The first curved mesh starts on the ordinary mesh. Each following one
  // starts on the preceding curved mesh, including its normals and coverage.
  const coarse = previous ? previous.slice() : fine.map((_, i) => single(i));
  const midpoints = new Map<number, number>(), index: number[] = [];
  const positions = Array.from(samples.array);
  function mid(a: number, b: number, opposite: number) {
    const key = Math.min(a, b) * 65536 + Math.max(a, b);
    let i = midpoints.get(key);
    if (i === undefined) {
      i = fine.length;
      midpoints.set(key, i);
      const dir = new THREE.Vector3().fromBufferAttribute(samples, a);
      dir.add(new THREE.Vector3().fromBufferAttribute(samples, b)).normalize().toArray(positions, i * 3);
      fine.push(new Map([[a, 7 / 16], [b, 7 / 16]]));
      const start: Weights = new Map();
      for (const [v, other] of [[a, b], [b, a]]) {
        // Round the shoulders more gently underneath, where the deeper
        // folds catch reflected light. Use 64ths so halves pack exactly.
        const weight = Math.round(3 + 2 * THREE.MathUtils.smoothstep(samples.getY(v), -0.7, 0)) / 64;
        add(fine[v], v, -weight);
        add(fine[v], other, weight);
        for (const [id, w] of coarse[v]) add(start, id, 0.5 * w);
      }
      coarse.push(start);
    }
    add(fine[i], opposite, 1 / 16);
    return i;
  }
  for (let j = 0; j < triangles.length; j += 3) {
    const a = triangles[j], b = triangles[j + 1], c = triangles[j + 2];
    const ab = mid(a, b, c), bc = mid(b, c, a), ca = mid(c, a, b);
    index.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('samples', samples);
  geo.setIndex(index);
  // Up to seven contributions per vertex. Pack the sample ID and weight
  // (in 128ths) exactly in a float. The spare component marks the blend
  // distance, negative to distinguish these edges from ordinary splits.
  function pack(rows: Weights[], name: string) {
    const first = new Float32Array(rows.length * 4), last = new Float32Array(rows.length * 4);
    rows.forEach((row, i) => {
      if (row.size > 7) throw new Error('Too many neighbours for a puff vertex');
      let j = 0;
      for (const [v, w] of row) {
        const data = j < 4 ? first : last;
        data[4 * i + j % 4] = v * 256 + w * 128;
        j++;
      }
      last[4 * i + 3] = -threshold;
    });
    geo.setAttribute(name + 'A', new THREE.BufferAttribute(last, 4));
    geo.setAttribute(name + 'B', new THREE.BufferAttribute(first, 4));
  }
  pack(fine, 'edge');
  pack(coarse, 'coarse');
  return { geo, weights: fine };
}
