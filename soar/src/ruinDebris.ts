/** Closed concrete fragments and exposed reinforcement, in the local
 * space of a building. Anchors come from the surviving cut surfaces. */
import { rng } from './kitBlocks';
import { clip3, type Cut, type KindSpec, type Plane } from './ruins';
import type { Vec3 as V } from './world';

type Wash = (x: number, y: number, z: number) => V;
type Face = (points: V[], normal: V, tint: V, wash?: Wash) => void;
type Beam = (from: V, to: V, width: number, depth: number, tint: V) => void;
type Patch = { poly: V[]; centre: V; area: number; seed: number; height: number };
type Heap = { patch: Patch; p: V; radius: number; yaw: number; seed: number };
type Break = { p: V; n: V; side: V; radius: number; seed: number };

// Counts are per damaged section, independent of the number of cut volumes.
// Keep the largest piles and their silhouettes as distance increases.
const detail = [
  { heaps: 8, rocks: 7, chips: 17, scars: 24, bars: 6, facets: 720 },
  { heaps: 5, rocks: 2, chips: 0, scars: 8, bars: 0, facets: 145 },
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
  private readonly splinters: { foot: V[]; tip: V; tint: V }[] = [];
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
        // A broken flake keyed into the adjacent facet. Its broad side
        // follows the edge and its root lies just behind the cut.
        if (!this.lod && this.splinters.length < 54 && length(delta(prev, q)) > 0.8 && r() < 0.49) {
          const mid = mix(prev, q, 0.32 + r() * 0.38);
          const reach = Math.min(0.8, radius * 0.56) * (0.42 + r() * 0.56);
          const tip = along(mid, n, reach);
          const foot = [mix(mid, prev, 0.78), mix(mid, q, 0.76), mix(mid, center, Math.min(0.56, reach / radius))]
            .map(v => along(v, n, -0.045));
          if (this.inside(tip) && foot.every(v => this.inside(v))) this.splinters.push({ foot, tip, tint: mix(tint, chalk, 0.25) });
        }
        prev = q;
      }
    }
    return true;
  }

  private inside(p: V, margin = 0) {
    const [w, h, d] = this.k.size;
    return Math.abs(p[0]) + margin <= w / 2 && Math.abs(p[2]) + margin <= d / 2 && p[1] >= margin && p[1] <= h - margin;
  }

  /** A closed, skewed prism. Winding follows the perimeter, including
   * the underside and the short end of a slab tipped onto its edge. */
  private prism(foot: V[], top: V[], tint: V, cap: V) {
    const centre = centreOf(foot);
    const shade = mix(slate, tint, 0.2);
    this.face(foot, down, shade);
    this.face(top, up, cap);
    for (let i = 0; i < foot.length; i++) {
      const j = (i + 1) % foot.length;
      const out = delta(mix(foot[i], foot[j], 0.5), centre);
      const paint = i % 3 === 0 ? mix(tint, chalk, 0.27) : tint;
      this.face([foot[i], foot[j], top[j], top[i]], out, tint,
        (x, y, z) => same(foot[i], x, y, z) || same(foot[j], x, y, z) ? shade : paint);
    }
  }

  /** A closed shard. All three edges share the exact corners of the base. */
  private shard(base: V[], apex: V, tint: V) {
    const interior = mix(centreOf(base), apex, 0.25);
    this.face(base, delta(base[0], interior), mix(slate, tint, 0.25));
    for (let i = 0; i < base.length; i++) {
      const a = base[i], b = base[(i + 1) % base.length];
      const light = i === 0 ? mix(tint, chalk, 0.54) : tint;
      const shade = mix(tint, slate, 0.55);
      this.face([a, b, apex], delta(a, interior), tint,
        (x, y, z) => same(apex, x, y, z) ? light : shade);
    }
  }

  private chunk(site: Heap, p: V, a: number, b: number, h: number, yaw: number, seed: number, plate = false) {
    const r = rng(seed), c = Math.cos(yaw), s = Math.sin(yaw);
    const local = (u: number, v: number, y: number): V => [p[0] + a * u * c - b * v * s, p[1] + y, p[2] + a * u * s + b * v * c];
    const tint = mix(slate, stone, 0.08 + r() * 0.98);
    const chip = h < 0.51 || this.lod === 2;
    const ring = plate ? [[-1, -0.68], [-0.72, -1], [1, -0.8], [0.78, 1], [-1, 0.82]]
      : Array.from({ length: chip ? 3 : 5 }, (_, i) => {
        const angle = (i + r() * 0.31) * 2 * Math.PI / (chip ? 3 : 5);
        return [Math.cos(angle), Math.sin(angle)];
      });
    const lift = (u: number) => plate ? (u + 1) * h * 0.45 : 0;
    const foot = ring.map(([u, v]) => local(u, v, lift(u) - Math.min(0.012, p[1])));
    const fits = (q: V) => this.inside(q) && contains(site.patch.poly, q);
    if (!foot.every(fits)) return;
    if (chip && !plate) {
      const peak = local(0, 0, h);
      if (fits(peak)) this.shard(foot, peak, tint);
      return;
    }
    // A homothetic upper ring keeps every side planar. The tilt and the
    // clipped corner make a broken plate read separately from a boulder.
    const t = plate ? 0.985 : 0.42 + 0.29 * r();
    const top = ring.map(([u, v]) => local(u * t, v * t, lift(u * t) + h * (plate ? 0.32 : 0.79)));
    if (top.every(fits)) this.prism(foot, top, tint, mix(tint, chalk, plate ? 0.46 + 0.42 * r() : 0.21));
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

  /** A broken plate rests at an angle on the compacted centre. Chunks
   * around the toe get smaller and more widely scattered as they travel. */
  private pile(site: Heap, fine: boolean) {
    const { p, radius: R, yaw, seed } = site;
    const r = rng(seed ^ (fine ? 0x29881 : 0x1502));
    if (!fine) {
      this.chunk(site, p, R * 0.97, R * 0.9, R * 0.47, yaw, seed);
      if (this.lod < 2 && R > 0.88 && r() > 0.24) {
        this.chunk(site, p, R * 0.82, R * (0.27 + 0.19 * r()), R * (0.45 + r() * 0.87), yaw, seed + 1, true);
        const side: V = [-Math.sin(yaw), 0, Math.cos(yaw)];
        if (this.lod === 0 && r() > 0.45) this.chunk(site, along(p, side, R * 0.41), R * 0.54, R * 0.21, R * 0.61, yaw + Math.PI + 0.24, seed + 2, true);
      }
    }
    const count = fine ? this.budget.chips : this.budget.rocks;
    for (let n = 0; n < count; n++) {
      const angle = r() * 2 * Math.PI;
      const dist = fine ? 0.69 + r() ** 2 * 1.38 : 0.45 + r() * 0.56;
      const q = along(p, [Math.cos(angle), 0, Math.sin(angle)], dist * R);
      const w = R * (fine ? 0.06 + r() ** 2 * 0.24 : 0.19 + r() * 0.28);
      const d = w * (0.46 + r() * 0.51), h = Math.min(fine ? 0.49 : Infinity, w * (0.37 + r() * 0.75));
      const turn = r() * Math.PI, key = Math.floor(r() * 0x100000000);
      if (this.clear(q, w * 1.35)) this.chunk(site, q, w, d, h, turn, key, !fine && key % 3 === 0);
    }
    if (fine && R > 1.1 && r() < 0.4) {
      // A snapped girder with a rusted upper flange.
      const angle = yaw + (r() - 0.5) * 1.25;
      const run: V = [Math.cos(angle), 0, Math.sin(angle)], side: V = [-run[2], 0, run[0]];
      const a = along(along(p, run, -R * 0.72), side, -R * 0.52);
      const b = along(along(p, run, R * 0.45), side, -R * 0.23);
      a[1] += R * 0.09;
      b[1] += R * (0.38 + r() * 0.68);
      if (!this.inside(a, R * 0.08) || !this.inside(b, R * 0.18)) return;
      this.beam(a, b, R * 0.066, R * 0.16, iron);
      for (const t of [-1, 1]) this.beam(along(a, up, R * 0.074 * t), along(b, up, R * 0.074 * t), R * 0.16, R * 0.03, t < 0 ? iron : rust);
    }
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
      const elbow = along(start, n, bend * (0.38 + r() * 0.39));
      const end = along(along(elbow, n, bend * 0.33), down, bend * (0.2 + r() * 0.68));
      end[0] += (r() - 0.5) * bend * 0.5;
      end[2] += (r() - 0.5) * bend * 0.5;
      if (![root, elbow, end].every(q => this.inside(q, size))) continue;
      const tint = r() < 0.27 ? rust : iron;
      this.beam(root, elbow, size, size, tint);
      this.beam(elbow, end, size, size, tint);
    }
  }

  finish(vertexCount: () => number) {
    this.floors.sort((a, b) => b.area - a.area);
    const sites = this.floors.slice(0, 10).flatMap(f => this.sites(f)).sort((a, b) => b.radius - a.radius).slice(0, this.budget.heaps);
    for (const site of sites) this.pile(site, false);
    const solid = vertexCount();
    if (this.lod === 0) {
      for (const { foot, tip, tint } of this.splinters) this.shard(foot, tip, tint);
      for (const site of sites) this.pile(site, true);
      const edges = this.breaks.sort((a, b) => b.radius - a.radius);
      for (const edge of edges.slice(0, this.budget.bars)) this.steel(edge);
    }
    return solid;
  }
}
