/** Closed concrete fragments and exposed reinforcement, in the local
 * space of a building. Anchors come from the surviving cut surfaces. */
import { rng } from './kitBlocks';
import { clip3, type Cut, type KindSpec, type Plane } from './ruins';
import type { Vec3 as V } from './world';

type Wash = (x: number, y: number, z: number) => V;
type Face = (points: V[], normal: V, tint: V, wash?: Wash, amount?: number, fade?: number) => void;
type Beam = (from: V, to: V, width: number, depth: number, tint: V) => void;
type Patch = { poly: V[]; centre: V; area: number; seed: number; height: number };
type Heap = { patch: Patch; p: V; radius: number; yaw: number; seed: number };
type Fragment = { foot: V[]; top: V[]; c: number; s: number; a: number; seed: number };
type Break = { p: V; n: V; side: V; radius: number; seed: number };

// Counts are per damaged section, independent of the number of cut volumes.
// Keep the largest piles and their silhouettes as distance increases.
const detail = [
  { heaps: 6, rocks: 8, chips: 19, scars: 20, bars: 3, facets: 440 },
  { heaps: 4, rocks: 1, chips: 0, scars: 8, bars: 0, facets: 145 },
  { heaps: 3, rocks: 0, chips: 0, scars: 0, bars: 0, facets: 0 },
];
const up: V = [0, 1, 0], down: V = [0, -1, 0];
const iron: V = [0.065, 0.084, 0.115], rust: V = [0.41, 0.145, 0.075];
const chalk: V = [1.05, 0.94, 0.75], stone: V = [0.67, 0.595, 0.51], slate: V = [0.22, 0.24, 0.305];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const delta = (p: V, q: V): V => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot = (p: V, q: V) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const same = (v: V, x: number, y: number, z: number) => v[0] === x && v[1] === y && v[2] === z;
const times = (p: V, s: number): V => [p[0] * s, p[1] * s, p[2] * s];
const along = (p: V, dir: V, t: number): V => [p[0] + dir[0] * t, p[1] + dir[1] * t, p[2] + dir[2] * t];
const mix = (p: V, q: V, t: number) => along(p, delta(q, p), t);
const length = (p: V) => Math.hypot(...p);
const centreOf = (poly: V[]) => times(poly.reduce((sum, p) => along(sum, p, 1), [0, 0, 0] as V), 1 / poly.length);
// Key local detail by the fracture, so an extra trim piece at close range
// cannot move an entire pile of concrete.
const seedAt = (seed: number, [x, y, z]: V) => seed ^ Math.imul(Math.round(x * 32), 73856093)
  ^ Math.imul(Math.round(y * 32), 19349663) ^ Math.imul(Math.round(z * 32), 83492791);

function contains(poly: V[], q: V) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const cross = (b[0] - a[0]) * (q[2] - a[2]) - (b[2] - a[2]) * (q[0] - a[0]);
    if (Math.abs(cross) < 1e-5) continue;
    if (sign * cross < 0) return false;
    sign = Math.sign(cross);
  }
  return true;
}

export class RuinDebris {
  private readonly floors: Patch[] = [];
  private readonly breaks: Break[] = [];
  private readonly landings: V[];
  private readonly cuts: { cut: Cut; planes: Plane[] }[];
  private readonly budget;
  private facetsLeft: number;
  constructor(private readonly k: KindSpec, private readonly lod: number,
    private readonly face: Face, private readonly beam: Beam, planesOf: (c: Cut) => Plane[]) {
    this.budget = detail[lod];
    this.facetsLeft = this.budget.facets;
    this.landings = k.decks.map(d => [(d.min[0] + d.max[0]) / 2, d.y, (d.min[1] + d.max[1]) / 2]);
    this.cuts = k.cuts!.map(cut => ({ cut, planes: planesOf(cut) }));
  }

  /** Clip the *remaining* upward surface against the bottom of the hole.
   * In particular, overlapping cutters cannot leave a pile in midair. */
  floor(points: V[]) {
    const y = points[0][1];
    for (const { cut, planes } of this.cuts) {
      if (Math.abs(cut.y0 - y) > 1e-5) continue;
      let poly = points;
      for (const pl of planes) {
        if (pl.n[1] === -1) continue;
        poly = clip3(poly, pl);
        if (poly.length < 3) break;
      }
      if (poly.length < 3) continue;
      const area = Math.abs(poly.reduce((s, p, i) => {
        const q = poly[(i + 1) % poly.length];
        return s + p[0] * q[2] - p[2] * q[0];
      }, 0)) / 2;
      if (area < 1.6) continue;
      const centre = centreOf(poly);
      const seed = seedAt(this.k.seed, centre);
      if (!this.floors.some(p => p.seed === seed)) this.floors.push({ poly, centre, area, seed, height: cut.y1 - y });
    }
  }

  /** Keep the border identical to the clipped concrete, including the
   * splits it shares with neighbouring faces. Paint a broken chalk rim
   * fading into a cooler exposed core, with no floating overlay polygons. */
  fracture(poly: V[], n: V, base: V, solid: { pts: V[]; n: V }[]) {
    if (this.lod === 2 || n[1] > 0.999999 || poly.length > 12) return false;
    const p = centreOf(poly), seed = seedAt(this.k.seed, p), r = rng(seed);
    let radius = Infinity, longest = 0, side: V = up;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], ab = delta(poly[(i + 1) % poly.length], a), len = length(ab);
      if (len < 1e-5) return false;
      radius = Math.min(radius, length(cross(delta(p, a), ab)) / len);
      if (len > longest) { side = times(ab, 1 / len); longest = len; }
    }
    if (radius < 0.22 || longest < 1.8) return false;
    if (this.breaks.length >= this.budget.scars || radius < (this.lod ? 1.3 : 0.31)) return false;
    // Limit relief by the thickness behind the face. The entire inset
    // stays in the convex hull of the perimeter and this deepest point.
    let depth = Math.min(0.51, radius * 0.48);
    for (const wall of solid) {
      const slope = -dot(n, wall.n);
      if (slope > 1e-6) depth = Math.min(depth, 0.85 * dot(delta(wall.pts[0], p), wall.n) / slope);
    }
    if (depth < 0.002) return false;
    const center = along(p, n, -depth * (0.23 + 0.53 * r()));
    const inset = Math.min(0.54, (0.46 + r() * 0.74) / radius);
    // Leave a rim on the actual cutter plane. Vary depth only between
    // its corners so the silhouette stays exact at all distances.
    const inner = poly.map(v => mix(v, p, inset));
    const steps = inner.map((v, i) => this.lod ? 1 : Math.min(7, Math.ceil(length(delta(v, inner[(i + 1) % inner.length])) / 2.4)));
    // Stop between complete faces. The caller closes a plain face if
    // there isn't room for its entire rim and centre.
    const cost = steps.reduce((s, n) => s + 1 + n * 2, 0);
    if (cost > this.facetsLeft) return false;
    this.facetsLeft -= cost;
    this.breaks.push({ p: center, n, side, radius, seed });
    const pigment = mix(slate, stone, 0.32 + r() * 0.52);
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      const a = poly[i], b = poly[j], c = inner[i], d = inner[j];
      const edge = mix(base, chalk, 0.08 + r() * 0.4);
      const count = steps[i];
      this.face([a, b, d], n, base, (x, y, z) => same(d, x, y, z) ? pigment : edge);
      let prev = c;
      for (let s = 1; s <= count; s++) {
        const t = (s - 0.35 + 0.7 * r()) / count;
        const q = s === count ? d : along(mix(mix(a, b, t), p, inset), n, -depth * inset * r());
        const tint = times(pigment, 0.78 + 0.39 * r());
        this.face([a, q, prev], n, base, (x, y, z) => same(a, x, y, z) ? edge : tint);
        this.face([prev, q, center], n, base, (x, y, z) => same(center, x, y, z) ? pigment : tint);
        prev = q;
      }
    }
    return true;
  }

  private inside(p: V, margin = 0) {
    const [w, h, d] = this.k.size;
    return Math.abs(p[0]) + margin <= w / 2 && Math.abs(p[2]) + margin <= d / 2 && p[1] >= margin && p[1] <= h - margin;
  }

  /** Compacted fines bank against the large pieces. The foot spreads
   * beyond the coarse rubble, stopping at surviving ledges. The same
   * triangles also tell us where to seat each stone on this slope. */
  private bank(site: Heap) {
    const { p, radius: R, yaw, seed, patch } = site;
    const r = rng(seed ^ 7191), count = this.lod === 2 ? 3 : this.lod ? 7 : 10;
    const centre = along(p, down, Math.min(0.012, p[1]));
    const peak = along(p, up, R * (0.31 + r() * 0.18));
    const foot: V[] = [], ridge: V[] = [], surface: V[][] = [];
    const base = times(slate, 0.47);
    const soil = times(mix(slate, stone, 0.42 + r() * 0.4), 0.6);
    for (let i = 0; i < count; i++) {
      const a = yaw + (i + 0.31 * r()) * Math.PI * 2 / count;
      const dir: V = [Math.cos(a), 0, Math.sin(a)];
      let reach = R * (1.53 + 0.87 * r());
      // Use the supporting line of each landing disc. Clipping just
      // the endpoints of a triangle can leave its middle over the disc.
      for (const landing of this.landings) {
        if (Math.abs(p[1] - landing[1]) >= 0.1) continue;
        const axis = delta(landing, p), distance = length(axis), toward = dot(axis, dir);
        if (toward > 0) reach = Math.min(reach, (distance - 1.1) * distance / toward);
      }
      let q = along(centre, dir, reach);
      while (reach > R * 0.55 && (!contains(patch.poly, q) || !this.inside(q))) {
        reach *= 0.93;
        q = along(centre, dir, reach);
      }
      foot.push(q);
      ridge.push(along(mix(p, q, 0.49 + 0.25 * r()), up, R * (0.061 + 0.21 * r())));
    }
    const bankFace = (a: V, b: V, c: V) => {
      surface.push([a, b, c]);
      this.face([a, b, c], up, soil, (x, y, z) => same(peak, x, y, z) ? base
        : y <= p[1] ? [0.49, 0.465, 0.43] : soil, 1, p[1]);
    };
    if (this.lod === 2) this.face(foot, down, base);
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      if (this.lod < 2) this.face([centre, foot[i], foot[j]], down, base);
      if (this.lod) bankFace(foot[i], foot[j], peak);
      else {
        bankFace(foot[i], foot[j], ridge[j]);
        bankFace(foot[i], ridge[j], ridge[i]);
        bankFace(ridge[i], ridge[j], peak);
      }
    }
    return (q: V) => {
      for (const [a, b, c] of surface) {
        const x = q[0] - a[0], z = q[2] - a[2];
        const bx = b[0] - a[0], bz = b[2] - a[2], cx = c[0] - a[0], cz = c[2] - a[2];
        const det = bx * cz - cx * bz;
        const u = (x * cz - z * cx) / det, v = (z * bx - x * bz) / det;
        if (u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001) return Math.max(p[1], a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]));
      }
      return p[1];
    };
  }

  /** A torn sheet of reinforced concrete retains a flat cast face, one
   * straight edge and a ragged break across its thickness. Other chunks
   * have a weathered high corner and independently chipped shoulders. */
  private fragment(site: Heap, seat: (q: V) => number, p: V, a: number, b: number, h: number,
    yaw: number, seed: number, shape: 'slab' | 'flake' | 'rock' | 'chip' | 'grit'): Fragment | undefined {
    const slab = shape === 'slab', grit = shape === 'grit' || shape === 'chip', sheet = slab || shape === 'flake';
    const r = rng(seed), c = Math.cos(yaw), s = Math.sin(yaw);
    const corners = shape === 'chip' ? 4 : grit ? 3 : 5;
    // Keep both contours in angular order around the same centre.
    const outline = slab ? [[-1, -0.23 - r() * 0.4], [-0.23 - 0.43 * r(), -1], [0.21 + 0.35 * r(), -1], [0.95, -0.69],
      [0.41 + r() * 0.28, -0.23], [1, 0.08], [0.44 + r() * 0.28, 0.29], [0.73, 0.74], [0.24, 1], [-0.48 - 0.47 * r(), 0.81]]
      : sheet ? [[-1, -0.14 - r() * 0.5], [-0.42, -1], [0.96, -0.43], [0.42 + r() * 0.51, 0.34], [0.09 - r() * 0.7, 0.98]]
      : Array.from({ length: corners }, (_, i) => {
        const angle = (i + r() * (corners === 4 ? 0.16 : grit ? 0.29 : 0.56)) * Math.PI * 2 / corners;
        const radius = corners === 4 ? 0.76 + 0.32 * r() : 0.61 + 0.47 * r();
        return [Math.cos(angle) * radius, Math.sin(angle) * radius];
      });
    const level = seat(p), floor = site.p[1] - Math.min(0.012, site.p[1]);
    const slope = slab ? 0.19 + 0.44 * r() : sheet ? 0.42 + 0.78 * r() : 0.14 + 0.38 * r();
    const bank = (r() - 0.5) * (sheet ? 0.72 : 0.36);
    const point = (u: number, v: number, t: number): V => {
      const low = Math.max(floor, level + h * (u * slope + v * bank - (sheet ? 0.14 : 0.27)));
      return [p[0] + a * u * c - b * v * s, low + h * t, p[2] + a * u * s + b * v * c];
    };
    const foot = outline.map(([u, v]) => {
      const q = point(u, v, 0);
      if (!sheet) q[1] = Math.min(q[1], Math.max(floor, seat(q) - h * 0.06));
      return q;
    });
    const top = outline.map(([u, v], i) => {
      const t = sheet ? 0.89 + r() * 0.11 : corners === 4 ? 0.65 + 0.29 * r() : 0.48 + 0.46 * r();
      const thick = sheet ? (i >= 3 && i < 8 ? 0.16 + 0.26 * r() : 0.46) : 0.38 + 0.61 * r();
      return point(u * t, v * t, thick);
    });
    const high = point(0, 0, sheet ? 0.46 : 0.73 + 0.34 * r()), low = point(0, 0, 0);
    if (![...foot, ...top, high, low].every(q => this.inside(q) && contains(site.patch.poly, q))) return;

    const pigment = mix([0.12, 0.134, 0.15], stone, 0.11 + r() * 0.92);
    const core = times(pigment, 0.78), shadow = times(core, 0.23);
    const coat = sheet ? mix(r() < 0.17 ? rust : slate, chalk, 0.2 + 0.59 * r()) : times(pigment, 0.9 + 0.28 * r());
    if (grit) {
      // Split on the shorter diagonal of a chip so the two facets
      // take different light. The smaller chips have just one facet.
      const start = corners === 4 && length(delta(top[1], top[3])) < length(delta(top[2], top[0])) ? 1 : 0;
      for (let i = 1; i < corners - 1; i++) {
        const j = start + i, k = (j + 1) % corners;
        this.face([foot[start], foot[j], foot[k]], down, shadow);
        this.face([top[start], top[j], top[k]], up, coat, undefined, 0.54);
      }
    }
    for (let i = 0; i < foot.length; i++) {
      const j = (i + 1) % foot.length, a = foot[i], b = foot[j], u = top[i], v = top[j];
      const hue = times(core, 0.67 + 0.72 * r());
      const shade: Wash = (x, y, z) => same(a, x, y, z) || same(b, x, y, z) ? shadow : hue;
      // The rings can be concave at the break. Wind the sides from
      // their shared edges instead of guessing outward from the centre.
      const side = (x: V, y: V, z: V) => {
        const n = cross(delta(y, x), delta(z, x));
        this.face([x, y, z], times(n, 1 / length(n)), core, shade, sheet ? 0.8 : -0.84);
      };
      side(a, u, v);
      side(a, v, b);
      if (grit) continue;
      this.face([low, a, b], down, shadow);
      const worn = sheet && i >= 3 && i < 7;
      this.face([high, u, v], up, coat, (x, y, z) => same(high, x, y, z) ? coat : worn ? mix(coat, hue, 0.45) : times(coat, 0.84),
        worn ? 0.79 : sheet ? -1 : -0.67);
    }
    return { foot, top, c, s, a, seed };
  }

  private clear(p: V, radius: number) {
    return !this.landings.some(q => Math.abs(q[1] - p[1]) < 0.1 && Math.hypot(q[0] - p[0], q[2] - p[2]) < radius + 1.15);
  }

  /** Find room for a heap between an exposed edge and the landing zone.
   * The radius fits entirely on a surviving face, including slanted cuts. */
  private sites(patch: Patch): Heap[] {
    const { poly, centre, area, height, seed } = patch, r = rng(seed);
    const sites: Heap[] = [];
    const count = Math.min(5, Math.ceil(Math.sqrt(area) / 5));
    for (let n = 0; n < count; n++) {
      let best: Heap | undefined;
      for (let i = 0; i < 26; i++) {
        const j = Math.floor(r() * poly.length), a = poly[j], b = poly[(j + 1) % poly.length];
        const p = mix(mix(a, b, r()), centre, 0.2 + r() * 0.56);
        let radius = Math.min(4.6, Math.sqrt(area) * 0.32, height * 0.28);
        for (let q = 0; q < poly.length; q++) {
          const u = poly[q], v = poly[(q + 1) % poly.length];
          const dx = v[0] - u[0], dz = v[2] - u[2], l = Math.hypot(dx, dz);
          if (l > 1e-5) radius = Math.min(radius, Math.abs(dx * (p[2] - u[2]) - dz * (p[0] - u[0])) / l);
        }
        for (const q of this.landings) if (Math.abs(q[1] - p[1]) < 0.1) radius = Math.min(radius, length(delta(p, q)) - 1.1);
        for (const q of sites) radius = Math.min(radius, length(delta(p, q.p)) - q.radius * 0.87);
        if (radius > (best?.radius ?? 0.36)) {
          best = { patch, p, radius, yaw: Math.atan2(b[2] - a[2], b[0] - a[0]) + (r() - 0.5) * 1.4, seed: seed + 997 * n };
        }
      }
      if (best) sites.push(best);
    }
    return sites;
  }

  /** Bars emerge from the split end of an actual slab and curl down.
   * Keep them in the decorative portion, away from player collision. */
  private reinforcement(slab: Fragment) {
    const { foot, top, c, s, a, seed } = slab, r = rng(seed ^ 3187);
    for (const i of r() < 0.52 ? [4] : [4, 6]) {
      const anchor = mix(foot[i], top[i], 0.48), size = Math.min(0.066, a * 0.029);
      const run: V = [c, r() * 0.29, s], twist = (r() - 0.5) * 1.43;
      const start = along(anchor, run, -a * 0.08);
      const elbow = along(anchor, run, a * (i === 6 ? 0.18 + r() * 0.23 : 0.33 + 0.42 * r()));
      const end = along(elbow, [c - s * twist, -0.28 - r(), s + c * twist], a * (0.22 + r() * 0.3));
      if (!this.inside(start, size) || !this.inside(elbow, size)) continue;
      const steel = mix(iron, rust, 0.14 + 0.53 * r());
      this.beam(start, elbow, size, size, steel);
      if (i === 4 && this.inside(end, size)) this.beam(elbow, end, size, size, steel);
    }
  }

  private pile(site: Heap) {
    const { radius: R, seed, p, yaw } = site, seat = this.bank(site);
    if (this.lod === 2) return;
    const r = rng(seed ^ 0x1502);
    const slab = R > 1 && r() < 0.48
      ? this.fragment(site, seat, p, R * (0.48 + r() * 0.23), R * (0.27 + 0.18 * r()), R * (0.33 + 0.19 * r()), yaw, seed, 'slab')
      : undefined;
    if (!slab) this.fragment(site, seat, p, R * 0.52, R * 0.38, R * 0.42, yaw, seed, 'rock');
    const scatter = (fine: boolean) => {
      const random = rng(seed ^ (fine ? 0x29881 : 0x49043));
      const count = fine ? this.budget.chips : this.budget.rocks;
      for (let i = 0; i < count; i++) {
        // Break up the silhouette in clumps. Bigger blocks stop short,
        // small loose stones roll right down the toe of the bank.
        const angle = yaw + i * 2.39996 + random() * 0.96;
        const flake = !fine && (i === 1 || i === 4);
        const dist = fine ? 0.67 + random() ** 1.34 * 1.28 : (slab ? 0.58 : 0.46) + random() * 0.57;
        const q = along(p, [Math.cos(angle), 0, Math.sin(angle)], dist * R);
        const w = R * (fine ? 0.067 + random() * 0.206 : ((flake ? 0.43 : 0.28) + 0.25 * random()) * (1.32 - 0.53 * dist));
        const d = w * (0.45 + 0.47 * random()), h = w * (0.29 + (flake ? 0.31 : 0.57) * random());
        const turn = random() * Math.PI * 2, key = Math.floor(random() * 0x100000000);
        const shape = fine ? (i % 2 ? 'chip' : 'grit') : flake ? 'flake' : 'rock';
        const reach = w * (flake ? 1.21 : 1.12);
        if (this.clear(q, reach) && this.fragment(site, seat, q, w, d, h, turn, key, shape)) continue;
        // A narrow ledge catches fragments on the uphill side. Fit one
        // smaller piece instead of letting the pile lose a whole layer.
        const nearer = mix(p, q, 0.7);
        if (this.clear(nearer, reach * 0.78)) {
          this.fragment(site, seat, nearer, w * 0.78, d * 0.78, h * 0.78, turn, key, shape);
        }
      }
    };
    scatter(false);
    return () => {
      scatter(true);
      if (slab && R > 1.5 && r() > 0.22) this.reinforcement(slab);
    };
  }

  /** Sink the root into the actual cut face. Check the full swept bar
   * against the building envelope before emitting either segment. */
  private steel(edge: Break) {
    const { p, n, side, seed, radius } = edge;
    const r = rng(seed ^ 0x4ca713), bend = Math.min(1.84, radius * 1.8);
    for (let i = 0; i < 2; i++) {
      const start = along(p, side, (i - 0.5) * Math.min(0.39, radius));
      const size = 0.065 + r() * 0.063;
      const root = along(start, n, -0.095);
      const elbow = along(start, n, bend * (0.23 + r() * 0.49));
      const end = along(along(elbow, n, bend * 0.23), down, bend * (0.28 + r() * 0.6));
      end[0] += (r() - 0.5) * bend * 0.5;
      end[2] += (r() - 0.5) * bend * 0.5;
      if (!this.inside(root, size) || !this.inside(elbow, size)) continue;
      const tint = r() < 0.27 ? rust : iron;
      this.beam(root, elbow, size, size, tint);
      if (i === 0 && this.inside(end, size)) this.beam(elbow, end, size, size, tint);
    }
  }

  finish(vertexCount: () => number) {
    this.floors.sort((a, b) => b.area - a.area);
    const sites = this.floors.slice(0, 10).flatMap(f => this.sites(f)).sort((a, b) => b.radius - a.radius).slice(0, this.budget.heaps);
    const loose = sites.map(site => this.pile(site));
    const solid = vertexCount();
    if (this.lod === 0) {
      for (const scatter of loose) scatter?.();
      const edges = this.breaks.sort((a, b) => b.radius - a.radius);
      for (const edge of edges.slice(0, this.budget.bars)) this.steel(edge);
    }
    return solid;
  }
}
