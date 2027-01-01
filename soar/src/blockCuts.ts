/** Boundary surfaces of a convex pour minus the union of the cutters.
 * Clip faces rather than splitting the volume into hollow storeys. */
import { clip3, hullFaces, type Plane } from './ruins';
import { cross, delta as sub, dot, length } from './ruinVectors';
import type { Vec3 as V } from './world';

type Face = { pts: V[]; n: V };
export type CutFace = Face & { broken: boolean };
type Blade = Plane & { reverse: Plane; points: V[] };
const eps = 1e-7;
const distance = (p: V, plane: Plane) => dot(p, plane.n) - plane.d;
const flip = (p: Plane): Plane => ({ n: [-p.n[0], -p.n[1], -p.n[2]], d: -p.d });

export function cutterFaces(input: Plane[]): Blade[] {
  // Collinear points (including a reflex corner sitting on a splitting
  // diagonal) can give one convex part the same plane twice. Treat its
  // whole side as one face. Subtract the adjoining part only where the
  // two actually touch, since the rest of this side may still be exposed.
  const planes = input.filter((p, i) => !input.some((q, j) => j < i && Math.abs(p.d - q.d) < eps
    && Math.abs(p.n[0] - q.n[0]) < eps && Math.abs(p.n[1] - q.n[1]) < eps && Math.abs(p.n[2] - q.n[2]) < eps));
  const faces = hullFaces(planes);
  return planes.map((plane, i) => ({ ...plane, points: faces[i], reverse: flip(plane) }));
}

/** Keep the part of a polygon outside a cutter. On coincident faces,
 * keep one copy of a shared wall, or remove both for adjoining voids. */
function subtract(poly: V[], n: V, cutter: Blade[], owner: boolean) {
  for (const plane of cutter) {
    if (!poly.every(p => distance(p, plane) >= -eps)) continue;
    if (poly.some(p => distance(p, plane) > eps) || (owner && dot(n, plane.n) < 0)) return [poly];
  }
  const outside: V[][] = [];
  for (const plane of cutter) {
    if (!poly.some(p => distance(p, plane) > eps)) continue;
    const part = clip3(poly, plane.reverse);
    if (part.length >= 3) outside.push(part);
    poly = clip3(poly, plane);
    if (poly.length < 3) break;
  }
  return outside;
}

/** A clipped side may meet several pieces of the same adjacent face.
 * Split both sides at exactly the same points so rounding on the GPU
 * cannot open a hairline crack along one of those T junctions. */
function stitch(faces: Face[]) {
  const vertices: V[] = [];
  for (const f of faces) {
    const ring: V[] = [];
    for (const p of f.pts) {
      let q = vertices.find(v => Math.abs(v[0] - p[0]) < eps && Math.abs(v[1] - p[1]) < eps && Math.abs(v[2] - p[2]) < eps);
      if (!q) vertices.push(q = p);
      if (ring.at(-1) !== q && ring[0] !== q) ring.push(q);
    }
    f.pts = ring;
  }
  for (const f of faces) {
    const ring: V[] = [];
    for (let i = 0; i < f.pts.length; i++) {
      const a = f.pts[i], b = f.pts[(i + 1) % f.pts.length];
      ring.push(a);
      const ab = sub(b, a), length2 = dot(ab, ab);
      const splits: { p: V; t: number }[] = [];
      for (const p of vertices) {
        if (p === a || p === b) continue;
        const t = ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / length2;
        if (t <= 0 || t >= 1) continue;
        if (Math.abs(p[0] - a[0] - t * ab[0]) < eps && Math.abs(p[1] - a[1] - t * ab[1]) < eps
          && Math.abs(p[2] - a[2] - t * ab[2]) < eps) splits.push({ p, t });
      }
      if (splits.length) for (const { p } of splits.sort((a, b) => a.t - b.t)) ring.push(p);
    }
    f.pts = ring;
  }
}

// Choose a fan that preserves all split edges. Where every corner has
// a split beside it, a centre fan is cheaper than fixing a T junction.
function triangulate<T extends Face>(f: T): T[] {
  const p = f.pts;
  if (p.length < 3) return [];
  if (p.length === 3) return [f];
  const flat = p.map((v, i) => {
    const a = sub(p[(i + p.length - 1) % p.length], v), b = sub(p[(i + 1) % p.length], v);
    return Math.abs(a[1] * b[2] - a[2] * b[1]) + Math.abs(a[2] * b[0] - a[0] * b[2])
      + Math.abs(a[0] * b[1] - a[1] * b[0]) < eps;
  });
  const root = p.findIndex((_, i) => !flat[(i + 1) % p.length] && !flat[(i + p.length - 1) % p.length]);
  if (root >= 0) return [{ ...f, pts: p.slice(root).concat(p.slice(0, root)) }];
  const mid: V = [0, 0, 0];
  for (const v of p) for (let i = 0; i < 3; i++) mid[i] += v[i] / p.length;
  return p.map((v, i) => ({ ...f, pts: [v, p[(i + 1) % p.length], mid] }));
}

/** The outward normals of the cutter point into the remaining concrete.
 * Keep the reverse side of each exposed cutter face as a solid end cap. */
export function cutPour(solid: Face[], cutters: Blade[][], panel = false) {
  const walls = solid.map(f => ({ n: f.n, d: dot(f.pts[0], f.n) }));
  const result: CutFace[] = [];
  const emit = (points: V[], n: V, source: number) => {
    let parts = [points];
    for (let i = 0; i < cutters.length && parts.length; i++) {
      if (i !== source) parts = parts.flatMap(p => subtract(p, n, cutters[i], i > source));
    }
    for (const pts of parts) result.push({ pts, n, broken: source >= 0 });
  };
  for (const f of solid) emit(f.pts, f.n, -1);
  for (let i = 0; i < cutters.length; i++) for (const pl of cutters[i]) {
    let poly = pl.points;
    for (const wall of walls) {
      if (poly.length < 3) break;
      // A blade just grazing the outside must not paint over that face.
      if (poly.every(p => distance(p, wall) >= -eps)) { poly = []; break; }
      poly = clip3(poly, wall);
    }
    // Reverse before choosing a fan, so winding repair never moves the
    // fan root onto the end of a run of collinear boundary points.
    if (poly.length >= 3) emit(poly.reverse(), pl.reverse.n, i);
  }
  stitch(result);
  const faces = result.flatMap(triangulate);
  if (!panel) return faces;
  // The first side of a cladding pour is its fixing to the wall. A cut
  // can isolate a slice of its outer skin. Keep only the components
  // connected by whole edges to a surviving patch of that fixing.
  const edges = new Map<V, Map<V, CutFace>>();
  for (const f of faces) f.pts.forEach((a, i) => {
    if (!edges.has(a)) edges.set(a, new Map());
    edges.get(a)!.set(f.pts[(i + 1) % f.pts.length], f);
  });
  const seen = new Set<CutFace>(), supported = new Set<CutFace>();
  for (const root of faces) {
    if (root.n !== solid[0].n || seen.has(root)) continue;
    const group = new Set([root]);
    let closed = true, volume = 0, area = 0;
    for (const f of group) {
      seen.add(f);
      const p = f.pts;
      for (let i = 0; i < p.length; i++) {
        const neighbor = edges.get(p[(i + 1) % p.length])?.get(p[i]);
        if (neighbor) group.add(neighbor);
        else closed = false;
      }
      for (let i = 2; i < p.length; i++) {
        const n = cross(sub(p[i - 1], p[0]), sub(p[i], p[0]));
        volume += dot(sub(p[0], root.pts[0]), n) / 6;
        area += length(n) / 2;
      }
    }
    // 2V/A approaches the thickness of a broad sheet. Discard an
    // entire shaved remnant, never an individual face of a solid.
    if (closed && 2 * volume > 0.025 * area) for (const f of group) supported.add(f);
  }
  return faces.filter(f => supported.has(f));
}
