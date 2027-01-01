import { Matrix4, Quaternion, Vector3 } from 'three';
import type { SplatData } from '../src';
import { stride, type SamplePrimitive } from './model';
import { directions, features } from './contours';
import { eliminate } from './distribution';

export const defaults = {
  sampling: 'adaptive' as 'adaptive' | 'even' | 'area',
  samples: 65000, size: 1, stretch: 2.1,
  light: 1, azimuth: -38, elevation: 48, shadows: .9, gloss: .65,
  fill: .5, occlusion: .8, softness: .55, ground: .62, exposure: 0, relief: .6,
  clip: 'parts' as 'parts' | 'silhouette' | 'off',
  view: 'paint' as 'paint' | 'mesh' | 'lines',
  base: 0.94, outlines: true, width: 2.4, ink: '#302236', strength: 0.96, crease: 0.45,
  pressure: .7, wobble: .6, grain: .65,
};
export type MeshOptions = typeof defaults;

function address(v: number, wrap: number) {
  if (wrap === 1) return v - Math.floor(v);
  if (wrap === 2) return Math.abs(v - 2 * Math.floor((v + 1) / 2));
  return Math.max(0, Math.min(v, 1));
}

/** Build stable, surface-attached Gaussians at a fixed budget. Sampling
 * sees the material colour before lighting so changing the sun never moves
 * marks or changes which parts get detail. */
export function meshToSplats(model: { primitives: SamplePrimitive[] }, settings: Partial<MeshOptions> = {}) {
  const { samples, size, stretch, sampling } = { ...defaults, ...settings };
  const adaptive = sampling === 'adaptive';
  const budget = Math.round(samples);
  if (!Number.isFinite(budget) || budget < 1 || budget > 2000000) throw Error('Invalid sample count');
  let seed = 15;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  let area = 0, length = 0;
  for (const part of model.primitives) {
    const f = features(part);
    area += f.totalArea;
    length += f.totalEdge;
  }
  if (!(area > 0)) throw Error('Mesh has no surface area');
  const spacing = Math.sqrt(area / budget);
  // Reserve a row along each open or sharply creased side. Cap its share
  // so intricate models still get enough paint over the broad surfaces.
  const edgeBudget = adaptive ? Math.round(Math.min(.20 * budget, .85 * length / spacing)) : 0;
  const interior = budget - edgeBudget;
  const extra = sampling === 'area' ? 0 : Math.min(interior * 2, 120000);
  const capacity = budget + extra;
  const p = new Float32Array(capacity * 3), n = new Float32Array(capacity * 3);
  const c = new Uint8Array(capacity * 4), ids = new Uint32Array(capacity);
  const guides = new Float32Array(edgeBudget * 3);
  const a = new Vector3(), b = new Vector3(), normal = new Vector3(), tangent = new Vector3(), across = new Vector3();
  let count = 0;

  function emit(part: SamplePrimitive, i0: number, i1: number, i2: number, w0: number, w1: number, w2: number) {
    const { vertices: v, map, wrap, cutoff } = part;
    const at = (k: number) => v[i0 + k] * w0 + v[i1 + k] * w1 + v[i2 + k] * w2;
    const x = Math.min(map.width - 1, Math.floor(address(at(10), wrap[0]) * map.width));
    const y = Math.min(map.height - 1, Math.floor(address(at(11), wrap[1]) * map.height));
    const pixel = 4 * (x + y * map.width);
    if (cutoff && map.data[pixel + 3] * at(9) < 255 * cutoff) return false;
    const k = count * 3;
    p[k] = at(0); p[k + 1] = at(1); p[k + 2] = at(2);
    normal.set(at(3), at(4), at(5)).normalize();
    if (!normal.lengthSq()) {
      a.fromArray(v, i0);
      normal.crossVectors(b.fromArray(v, i1).sub(a), across.fromArray(v, i2).sub(a)).normalize();
    }
    normal.toArray(n, k);
    for (let ch = 0; ch < 3; ch++) c[count * 4 + ch] = Math.min(255, Math.round(at(ch + 6) * map.data[pixel + ch]));
    c[count * 4 + 3] = 244;
    ids[count++] = v[i0 + 12];
    return true;
  }

  if (edgeBudget) {
    let run = 0, mark = 0;
    for (const part of model.primitives) {
      const { indices, vertices } = part;
      const { edges, area } = features(part);
      for (let e = 0; e < edges.length; e++) {
        if (!edges[e]) continue;
        const face = Math.floor(e / 3);
        const i0 = indices[e] * stride;
        const i1 = indices[face * 3 + (e + 1) % 3] * stride;
        const i2 = indices[face * 3 + (e + 2) % 3] * stride;
        tangent.fromArray(vertices, i1).sub(a.fromArray(vertices, i0));
        const height = 2 * area[face] / tangent.length();
        tangent.normalize();
        const end = Math.round((run += edges[e]) * edgeBudget / length);
        const start = mark;
        for (; mark < end; mark++) {
          const t = (mark - start + .25 + .5 * random()) / (end - start);
          const inset = Math.min(.18, .22 * spacing / height);
          if (emit(part, i0, i1, i2, (1 - t) * (1 - inset), t * (1 - inset), inset))
            tangent.toArray(guides, (count - 1) * 3);
        }
      }
    }
  }
  const edgeCount = count;
  const weight = (bend: number) => adaptive ? 1 + Math.min(1.5, 3 * bend * spacing) : 1;
  let total = 0;
  for (const part of model.primitives) {
    const f = features(part);
    for (let i = 0; i < f.area.length; i++) total += f.area[i] * weight(f.bend[i]);
  }
  let sample = 0, cumulative = 0;
  for (const part of model.primitives) {
    const { indices } = part;
    const f = features(part);
    for (let i = 0; i < f.area.length; i++) {
      cumulative += f.area[i] * weight(f.bend[i]);
      const end = Math.round(cumulative * (capacity - edgeCount) / total);
      for (; sample < end; sample++) {
        const root = Math.sqrt(random()), w1 = root * random();
        emit(part, indices[3 * i] * stride, indices[3 * i + 1] * stride, indices[3 * i + 2] * stride,
          1 - root, w1, root - w1);
      }
    }
  }
  if (!count) throw Error('No visible surface samples');
  if (count > budget) {
    const rank = eliminate(count - edgeCount, budget - edgeCount, spacing, +adaptive,
      p.subarray(edgeCount * 3), n.subarray(edgeCount * 3), c.subarray(edgeCount * 4), ids.subarray(edgeCount));
    let out = edgeCount;
    for (let i = edgeCount; i < count; i++) {
      if (rank[i - edgeCount] < 0) continue;
      p.copyWithin(out * 3, i * 3, i * 3 + 3);
      n.copyWithin(out * 3, i * 3, i * 3 + 3);
      c.copyWithin(out * 4, i * 4, i * 4 + 4);
      ids[out++] = ids[i];
    }
    count = out;
  }

  const scales = new Float32Array(count * 3), rotations = new Float32Array(count * 4);
  const basis = new Matrix4(), rotation = new Quaternion();
  const direction = adaptive ? directions(count, p, n, c, ids, guides.subarray(0, edgeCount * 3), spacing) : null;
  for (let i = 0; i < count; i++) {
    const m = i * 3, k = i * 4;
    normal.fromArray(n, m);
    tangent.set(1, .35, .18).projectOnPlane(normal);
    if (tangent.lengthSq() < .02) tangent.set(0, 1, 0).projectOnPlane(normal);
    tangent.normalize();
    across.crossVectors(normal, tangent);
    const edge = i < edgeCount;
    const local = direction?.(i, normal, tangent, across);
    tangent.applyAxisAngle(normal, (local?.angle ?? 0) + (random() - .5) * (edge ? .10 : adaptive ? .36 : 1.5));
    across.crossVectors(normal, tangent);
    rotation.setFromRotationMatrix(basis.makeBasis(tangent, across, normal)).normalize();
    rotations[k] = rotation.w; rotations[k + 1] = rotation.x;
    rotations[k + 2] = rotation.y; rotations[k + 3] = rotation.z;
    const radius = spacing * size * (local?.radius ?? 1) * (.72 + random() * .55);
    const ratio = Math.sqrt(1 + (stretch - 1) * (adaptive ? .95 + random() * .6 : .25 + 1.5 * random()));
    scales[m] = radius * ratio;
    scales[m + 1] = radius / ratio * (edge ? .58 : 1);
    scales[m + 2] = radius * .14;
  }
  const data: SplatData = {
    count, positions: p.slice(0, count * 3), scales, rotations, colors: c.slice(0, count * 4), surfaceIds: ids.slice(0, count),
  };
  return { data, spacing };
}
