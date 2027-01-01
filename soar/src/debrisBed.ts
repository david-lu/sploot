import { centreOf } from './ruinVectors';
import type { Vec3 as V } from './world';

type Candidate = { p: V; radius: number };
type Support = { a: V; b: V; c: V; det: number; x0: number; x1: number; z0: number; z1: number };

/** Static, top-down settling. Keep the actual top triangles of each
 * layer so a chip can rest on the edge of a slab as well as on gravel. */
export class DebrisBed {
  private readonly surface: Support[] = [];
  private readonly occupied: Candidate[] = [];
  private layerEnd?: number;
  constructor(readonly floor: number) {}

  add(a: V, b: V, c: V) {
    const det = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
    if (Math.abs(det) < 1e-8) return;
    this.surface.push({ a, b, c, det,
      x0: Math.min(a[0], b[0], c[0]), x1: Math.max(a[0], b[0], c[0]),
      z0: Math.min(a[2], b[2], c[2]), z1: Math.max(a[2], b[2], c[2]) });
  }

  height(x: number, z: number, slope?: V) {
    let y = this.floor;
    const end = this.layerEnd ?? this.surface.length;
    if (slope) slope.fill(0);
    for (let i = 0; i < end; i++) {
      const tri = this.surface[i];
      if (x < tri.x0 || x > tri.x1 || z < tri.z0 || z > tri.z1) continue;
      const { a, b, c, det } = tri, dx = x - a[0], dz = z - a[2];
      const u = (dx * (c[2] - a[2]) - dz * (c[0] - a[0])) / det;
      const v = (dz * (b[0] - a[0]) - dx * (b[2] - a[2])) / det;
      if (u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001) {
        const dy = b[1] - a[1], rise = c[1] - a[1];
        const contact = a[1] + u * dy + v * rise;
        if (contact <= y) continue;
        y = contact;
        if (slope) {
          slope[0] = (dy * (c[2] - a[2]) - rise * (b[2] - a[2])) / det;
          slope[2] = (rise * (b[0] - a[0]) - dy * (c[0] - a[0])) / det;
        }
      }
    }
    return y;
  }

  /** Fit a resting plane to the gaps under a small hull. A stable set
   * of three contacts surrounds the projected centre and clears every
   * other sample. Apply the same shear to both skins so the piece keeps
   * its volume. Reject cliffs instead of stretching a chip across them. */
  settle(vertices: V[], feet: V[], size: number, sink: number) {
    const [x, y, z] = centreOf(vertices);
    const gaps = feet.map(([u, v, w]) => ({ x: u - x, z: w - z, gap: this.height(u, w) - v }));
    // The bevels on a close rock add many upper vertices. If another
    // point needs more lift than even a 45° tilt can supply between
    // them, this vertex cannot be a bearing. Prune before testing triples.
    const samples = gaps.length <= 12 ? gaps : gaps.filter(a => !gaps.some(b =>
      b.gap > a.gap && (b.gap - a.gap) ** 2 > (b.x - a.x) ** 2 + (b.z - a.z) ** 2));
    const det = (a: typeof samples[number], b: typeof a) => a.x * b.z - a.z * b.x;
    for (let i = 0; i < samples.length - 2; i++) {
      const a = samples[i];
      for (let j = i + 1; j < samples.length - 1; j++) {
        const b = samples[j], ab = det(a, b);
        for (let k = j + 1; k < samples.length; k++) {
          const c = samples[k], bc = det(b, c), ca = det(c, a);
          const area = ab + bc + ca;
          if (Math.abs(area) < 1e-8 || ab * area < 0 || bc * area < 0 || ca * area < 0) continue;
          const u = b.gap - a.gap, v = c.gap - a.gap;
          const dx = (u * (c.z - a.z) - v * (b.z - a.z)) / area;
          const dz = (v * (b.x - a.x) - u * (c.x - a.x)) / area;
          if (dx * dx + dz * dz > 1) continue;
          const rise = a.gap - dx * a.x - dz * a.z;
          if (samples.some(s => s.gap > rise + dx * s.x + dz * s.z + 1e-6)) continue;
          // Loose gravel yields slightly. The surviving floor never does.
          const offset = (p: V) => rise + dx * (p[0] - x) + dz * (p[2] - z);
          for (const p of feet) sink = Math.min(sink, p[1] + offset(p) - this.floor);
          const clearance = y + rise - sink - this.height(x, z);
          if (clearance < 0 || clearance > size * 0.8) return false;
          // The shoulder can catch a taller neighbour even when the
          // base fits. Check the top before committing any new points.
          if (vertices !== feet && vertices.some(p => !feet.includes(p)
            && p[1] + offset(p) - sink < this.height(p[0], p[2]) - size * 0.1)) return false;
          for (const p of vertices) p[1] += offset(p) - sink;
          return true;
        }
      }
    }
    return false;
  }

  /** Destruction Tools debris/flow.py on the game's height surface.
   * Project gravity into each triangle, shorten the step at a valley,
   * then separate neighbours simultaneously so order cannot bias the flow. */
  flow(points: Candidate[], step: number) {
    const slope: V = [0, 0, 0];
    for (const { p } of points) {
      for (let i = 0; i < 3; i++) {
        const y = this.height(p[0], p[2], slope);
        const [x, , z] = slope, steep = x * x + z * z;
        if (steep < 1e-6) break;
        let distance = step / (1 + steep);
        for (let j = 0; j < 7; j++, distance *= 0.5) {
          const u = p[0] - distance * x, v = p[2] - distance * z;
          if (this.height(u, v) < y - 1e-6) {
            p[0] = u; p[2] = v;
            break;
          }
        }
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      const shift = points.map(({ p, radius }) => {
        let x = 0, z = 0, count = 0;
        for (const q of points) {
          if (q.p === p) continue;
          const dx = p[0] - q.p[0], dz = p[2] - q.p[2];
          const separation = radius + q.radius, d2 = dx * dx + dz * dz;
          if (d2 >= separation * separation || d2 < 1e-9) continue;
          const push = 0.55 * (separation / Math.sqrt(d2) - 1);
          x += dx * push; z += dz * push; count++;
        }
        const scale = Math.max(1, Math.sqrt(count), Math.hypot(x, z) / radius);
        return [x / scale, z / scale];
      });
      points.forEach(({ p }, i) => { p[0] += shift[i][0]; p[2] += shift[i][1]; });
    }
  }

  /** Within one size class leave space between neighbours. A smaller
   * class can fill the gaps and stand on the previous class. */
  beginLayer() {
    this.layerEnd = this.surface.length;
    this.occupied.length = 0;
  }
  free(p: V, radius: number) {
    return this.occupied.every(q =>
      (p[0] - q.p[0]) ** 2 + (p[2] - q.p[2]) ** 2 >= (radius + q.radius) ** 2);
  }
  reserve(p: V, radius: number) { this.occupied.push({ p, radius }); }
}
