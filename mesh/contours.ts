import { Vector3 } from 'three';
import { neighbourhood } from './distribution';
import { stride, type SamplePrimitive } from './model';

interface Features {
  area: Float64Array;
  bend: Float32Array;
  edges: Float32Array;
  totalArea: number;
  totalEdge: number;
}

const cache = new WeakMap<SamplePrimitive, Features>();

/** A half-edge on each side of a fold, so both faces get their own ink.
 * Weld position duplicates for adjacency only. Keep the original normals
 * to distinguish hard shading seams from ordinary UV splits. */
export function features(part: SamplePrimitive) {
  const saved = cache.get(part);
  if (saved) return saved;
  const { vertices: v, indices, welded } = part;
  const n = indices.length / 3;
  const area = new Float64Array(n), bend = new Float32Array(n);
  const faces = new Float32Array(indices.length), edges = new Float32Array(indices.length);
  const pairs = new Map<number, number>();
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const na = new Vector3(), nb = new Vector3(), nc = new Vector3();
  let totalArea = 0, totalEdge = 0;
  const next = (e: number) => e % 3 === 2 ? e - 2 : e + 1;
  const normalDot = (i: number, j: number) => {
    const x = indices[i] * stride + 3, y = indices[j] * stride + 3;
    return v[x] * v[y] + v[x + 1] * v[y + 1] + v[x + 2] * v[y + 2];
  };
  for (let j = 0; j < indices.length; j += 3) {
    const i0 = stride * indices[j], i1 = stride * indices[j + 1], i2 = stride * indices[j + 2];
    a.fromArray(v, i0); b.fromArray(v, i1); c.fromArray(v, i2);
    const lengths = a.distanceToSquared(b) + b.distanceToSquared(c) + c.distanceToSquared(a);
    b.sub(a).cross(c.sub(a));
    const doubleArea = b.length();
    if (!doubleArea) continue;
    b.divideScalar(doubleArea).toArray(faces, j);
    totalArea += area[j / 3] = doubleArea * .5;
    na.fromArray(v, i0 + 3); nb.fromArray(v, i1 + 3); nc.fromArray(v, i2 + 3);
    // Approximate change of normal per unit of surface distance.
    const turn = na.distanceToSquared(nb) + nb.distanceToSquared(nc) + nc.distanceToSquared(na);
    bend[j / 3] = Math.sqrt(turn / lengths);
    for (let e = j; e < j + 3; e++) {
      const x = welded[indices[e]], y = welded[indices[next(e)]];
      const key = Math.min(x, y) * welded.length + Math.max(x, y);
      const other = pairs.get(key);
      if (other === undefined) {
        pairs.set(key, e);
        edges[e] = 1;
        continue;
      }
      const aligned = welded[indices[other]] === x;
      const crease = Math.min(normalDot(e, aligned ? other : next(other)), normalDot(next(e), aligned ? next(other) : other));
      const fold = b.dot(c.fromArray(faces, other - other % 3));
      // Fade in between 22 and 50 degrees. A smooth tessellated curve
      // doesn't need an extra row on every small change of face normal.
      const sharp = Math.max((.93 - crease) / .29, (.76 - fold) / .34);
      edges[other] = edges[e] = Math.min(1, Math.max(0, sharp));
    }
  }
  for (let e = 0; e < indices.length; e++) {
    if (!edges[e]) continue;
    a.fromArray(v, indices[e] * stride);
    b.fromArray(v, indices[next(e)] * stride);
    edges[e] *= a.distanceTo(b);
    totalEdge += edges[e];
  }
  const result = { area, bend, edges, totalArea, totalEdge };
  cache.set(part, result);
  return result;
}

/** Fit the change in normal and colour over a brush-sized neighbourhood.
 * The direction of LEAST change follows the surface or colour contour.
 * All positions are in model space so orbiting never moves the samples. */
export function directions(count: number, positions: Float32Array, normals: Float32Array,
  colors: Uint8Array, ids: Uint32Array, guides: Float32Array, spacing: number) {
  const radius = 3 * spacing;
  const { cell, cells, offsets, next } = neighbourhood(positions, count, radius);
  const d = new Vector3(), dn = new Vector3(), dc = new Vector3();
  const nx = new Vector3(), ny = new Vector3(), cx = new Vector3(), cy = new Vector3();
  const gx = new Vector3(), gy = new Vector3(), guide = new Vector3();
  const result = { angle: 0, radius: 1 };
  return (i: number, normal: Vector3, u: Vector3, v: Vector3) => {
    const k = i * 3;
    if (k < guides.length) {
      guide.fromArray(guides, k);
      result.angle = Math.atan2(guide.dot(v), guide.dot(u));
      result.radius = 1;
      return result;
    }
    nx.setScalar(0); ny.setScalar(0); cx.setScalar(0); cy.setScalar(0);
    let xx = 0, yy = 0, xy = 0, edgeX = 0, edgeY = 0, density = 0;
    const key = cell(k);
    for (const offset of offsets) {
      for (let j = cells.get(key + offset) ?? -1; j !== -1; j = next[j]) {
        if (i === j || ids[i] !== ids[j]) continue;
        const p = j * 3;
        d.set(positions[p] - positions[k], positions[p + 1] - positions[k + 1], positions[p + 2] - positions[k + 2]);
        const r2 = d.lengthSq() / (radius * radius);
        if (r2 >= 1 || Math.abs(d.dot(normal)) > spacing * .7) continue;
        dn.fromArray(normals, p);
        if (dn.dot(normal) < .6) continue;
        const x = d.dot(u) / spacing, y = d.dot(v) / spacing, w = (1 - r2) ** 2;
        density += w;
        xx += w * x * x; yy += w * y * y; xy += w * x * y;
        dn.sub(normal);
        dc.set(colors[j * 4] - colors[i * 4], colors[j * 4 + 1] - colors[i * 4 + 1],
          colors[j * 4 + 2] - colors[i * 4 + 2]).multiplyScalar(1 / 255);
        nx.addScaledVector(dn, x * w); ny.addScaledVector(dn, y * w);
        cx.addScaledVector(dc, x * w); cy.addScaledVector(dc, y * w);
        // Tangents are unoriented. Average double angles so that opposite
        // windings reinforce each other and perpendicular edges cancel.
        if (p >= guides.length) continue;
        guide.fromArray(guides, p);
        const a = guide.dot(u), b = guide.dot(v);
        edgeX += w * (a * a - b * b);
        edgeY += w * (2 * a * b);
      }
    }
    // Solve a two-parameter weighted least-squares fit for each channel.
    // A small ridge keeps the fit finite along thin features.
    xx += .01; yy += .01;
    const inv = 1 / (xx * yy - xy * xy);
    let dx = 0, dy = 0;
    function accumulate(x: Vector3, y: Vector3, noise: number) {
      gx.copy(x).multiplyScalar(yy).addScaledVector(y, -xy).multiplyScalar(inv);
      gy.copy(y).multiplyScalar(xx).addScaledVector(x, -xy).multiplyScalar(inv);
      const a = gx.lengthSq(), b = gy.lengthSq(), weight = 1 / (a + b + noise);
      dx += (b - a) * weight;
      dy -= 2 * gx.dot(gy) * weight;
    }
    accumulate(nx, ny, .0001);
    accumulate(cx, cy, .003);
    dx += 1.3 * edgeX; dy += 1.3 * edgeY;
    // Without a distinct principal axis, follow lines of constant height.
    // On a horizontal patch, keep the original projected brush axis.
    const horizontal = Math.atan2(u.y, -v.y);
    const fallback = .12 * (1 - normal.y * normal.y);
    // The falloff integrates to 3π on a plane at one sample per spacing².
    // As marks crowd together on details, reduce their footprint too.
    result.radius = Math.max(.48, Math.min(1.09, Math.sqrt(8 / (density + .75))));
    result.angle = .5 * Math.atan2(dy + fallback * Math.sin(2 * horizontal), dx + fallback * Math.cos(2 * horizontal) + .025);
    return result;
  };
}
