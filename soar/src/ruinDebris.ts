/** Fracture surfaces, reinforcement and fallen concrete in the local space
 * of one building. All anchors come from faces that survived subtraction. */
import { rng } from './kitBlocks';
import { clip3, type Cut, type KindSpec, type Plane } from './ruins';
import type { Vec3 as V } from './world';

type Face = (points: V[], normal: V, tint: V) => void;
type Beam = (from: V, to: V, width: number, depth: number, tint: V) => void;
type Patch = { poly: V[]; centre: V; area: number; seed: number; height: number };
type Heap = { patch: Patch; p: V; radius: number; yaw: number; seed: number };
type Break = { a: V; b: V; normal: V; seed: number; width: number; slab: boolean };
const up: V = [0, 1, 0], down: V = [0, -1, 0];
const iron: V = [0.08, 0.088, 0.094], rust: V = [0.285, 0.136, 0.071];
const stone: V = [0.64, 0.58, 0.49], dust: V = [0.45, 0.415, 0.368];
const delta = (p: V, q: V): V => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot = (p: V, q: V) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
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
  private readonly cracks: { path: V[]; normal: V; axis: V }[] = [];
  private readonly breaks: Break[] = [];
  private readonly lips: { strip: V[][]; normal: V; seed: number; slab: boolean }[] = [];
  private readonly landings: V[];
  private readonly cuts: { cut: Cut; planes: Plane[] }[];

  constructor(private readonly k: KindSpec, private readonly lod: number,
    private readonly face: Face, private readonly beam: Beam, planesOf: (c: Cut) => Plane[]) {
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

  /** Hairline cracks run into the adjacent panel from a cut edge. Keep
   * each branch on the surviving convex face, even around a corner. */
  panel(poly: V[], normal: V) {
    if (this.lod || Math.abs(normal[1]) > 0.3 || this.cracks.length >= 42) return;
    const centre = centreOf(poly);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], line = delta(b, a);
      const span = length(line);
      if (span < 2.2) continue;
      const axis = times(line, 1 / span);
      const inward = delta(delta(centre, a), times(axis, dot(delta(centre, a), axis)));
      if (length(inward) < 0.48) continue;
      const dir = times(inward, 1 / length(inward));
      const r = rng(seedAt(this.k.seed, mix(a, b, 0.5)));
      for (const { planes } of this.cuts) {
        if (!planes.some(pl => !pl.internal && Math.abs(dot(a, pl.n) - pl.d) < 1e-4 && Math.abs(dot(b, pl.n) - pl.d) < 1e-4)) continue;
        const count = Math.min(5, Math.ceil(span / 5));
        for (let k = 0; k < count; k++) {
          const start = mix(a, b, (k + 0.18 + 0.61 * r()) / count);
          if (planes.some(pl => dot(start, pl.n) - pl.d > 0.01)) continue;
          if (r() < 0.3) continue;
          const distance = Math.min(length(inward) * 1.35, 1.1 + 5.4 * r());
          const path = [start];
          for (let j = 0; j < 5; j++) {
            const end = along(along(path[j], axis, distance * (r() - 0.5) * 0.41), dir, distance * (0.08 + r() * 0.25));
            // The point must be on the centre's side of every line.
            if (poly.some((p, m) => {
              const e = delta(poly[(m + 1) % poly.length], p);
              const side = (q: V) => dot(delta(q, p), dir) * dot(e, axis) - dot(delta(q, p), axis) * dot(e, dir);
              return side(end) * side(centre) < 0;
            })) break;
            path.push(end);
          }
          if (path.length > 1) this.cracks.push({ path, normal, axis });
        }
      }
    }
  }

  private drawCracks() {
    for (const { path, normal, axis } of this.cracks) {
      const point = (i: number, t: number) => along(along(path[i], normal, 0.018), axis, t * Math.pow(1 - i / (path.length - 1), 1.35));
      for (let i = 1; i < path.length; i++) {
        this.face([point(i - 1, -0.08), point(i - 1, 0.12), point(i, 0.12), point(i, -0.08)], normal, dust);
        this.face([point(i - 1, -0.055), point(i - 1, 0.054), point(i, 0.054), point(i, -0.055)].map(p => along(p, normal, 0.012)), normal, iron);
      }
    }
  }

  /** Split a long section into short, uneven facets. The outside boundary
   * is shared with the intact faces. Only the broken middle is recessed. */
  fracture(poly: V[], normal: V, slab: boolean, base: V) {
    if (normal[1] > 0.9999) this.floor(poly);
    if (this.lod > 1 || normal[1] > 0.9999) {
      this.face(poly, normal, base);
      return;
    }
    let axis = delta(poly[1], poly[0]);
    for (let i = 1; i < poly.length; i++) {
      const e = delta(poly[(i + 1) % poly.length], poly[i]);
      if (dot(e, e) > dot(axis, axis)) axis = e;
    }
    const len = length(axis);
    if (len < 1.2) { this.face(poly, normal, base); return; }
    axis = times(axis, 1 / len);
    const seed = seedAt(this.k.seed, centreOf(poly)), r = rng(seed);
    const proj = poly.map(p => dot(p, axis)), start = Math.min(...proj), end = Math.max(...proj);
    const span = end - start, n = Math.min(28, Math.ceil(span / (this.lod ? 3.5 : 1.4)));
    const steps = [...proj];
    for (let i = 1; i < n; i++) steps.push(start + span * (i + r() * 0.6 - 0.3) / n);
    steps.sort((a, b) => a - b);
    const strip: V[][] = [];
    let last: V[] | undefined, first: V | undefined, tail: V | undefined, width = 0;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (i && s - steps[i - 1] < 1e-5) continue;
      const row: V[] = [];
      for (let j = 0; j < poly.length; j++) {
        const k = (j + 1) % poly.length, a = proj[j], b = proj[k];
        if (Math.abs(a - b) < 1e-7 || s < Math.min(a, b) - 1e-6 || s > Math.max(a, b) + 1e-6) continue;
        row[a < b ? 0 : 2] = mix(poly[j], poly[k], (s - a) / (b - a));
      }
      if (!row[0] || !row[2]) continue;
      const w = length(delta(row[0], row[2]));
      width = Math.max(width, w);
      const mid = mix(row[0], row[2], 0.27 + r() * 0.46);
      first ??= mid;
      tail = mid;
      const depth = Math.min(w * 0.39, slab ? 0.31 : 0.49);
      row[1] = along(mid, normal, s === start || s === end ? 0 : -depth * (0.15 + 0.85 * r()));
      if (last) for (let j = 0; j < 2; j++) {
        this.face([last[j], row[j], row[j + 1]], normal, times(base, 0.75 + 0.34 * r()));
        this.face([last[j], row[j + 1], last[j + 1]], normal, times(base, 0.68 + 0.47 * r()));
      }
      strip.push(row);
      last = row;
    }
    if (first && tail && width > 0.24 && span > 2.1) {
      this.breaks.push({ a: first, b: tail, normal, seed, width, slab });
      this.lips.push({ strip, normal, seed, slab });
    }
  }

  /** Concrete chunks have sheared faces, with a dusty core beneath the
   * painted outside. The broad end of a tipped plate rests on the rubble. */
  private chunk(patch: Patch, p: V, a: number, b: number, h: number, yaw: number, seed: number, plate = false) {
    const r = rng(seed), c = Math.cos(yaw), s = Math.sin(yaw);
    const ring = plate ? [[-1, -0.72], [-0.72, -1], [0.85, -1], [1, 0.38], [0.73, 1], [-1, 1]]
      : Array.from({ length: h > 0.45 ? 6 : 4 }, (_, i) => {
        const angle = (i + r() * 0.52) * Math.PI * 2 / (h > 0.45 ? 6 : 4);
        return [Math.cos(angle), Math.sin(angle)];
      });
    const local = (u: number, v: number, y: number): V => [p[0] + a * u * c - b * v * s, p[1] + y, p[2] + a * u * s + b * v * c];
    const foot = ring.map(([u, v]) => local(u, v, plate ? (u + 1) * h * 0.45 : -0.015));
    if (foot.some(q => !contains(patch.poly, q))) return;
    if (h < 0.42 && !plate) {
      const top = local(r() * 0.56 - 0.28, r() * 0.56 - 0.28, h);
      for (let i = 0; i < foot.length; i++) {
        this.face([foot[i], foot[(i + 1) % foot.length], top], up, times(stone, 0.32 + r() * 0.87));
      }
      return;
    }
    const cap = ring.map(([u, v]) => {
      const t = plate ? 0.98 : 0.48 + r() * 0.49;
      return local(u * t, v * t, plate ? ((u + 1) * 0.45 + 0.29) * h : h * (0.42 + 0.5 * r() + 0.17 * u));
    });
    const tint = times(stone, 0.37 + r() * 0.83);
    const apex = local(0, 0, plate ? 0.74 * h : h);
    if (plate) this.face(foot, down, dust);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const out = delta(mix(foot[i], foot[j], 0.5), p);
      out[1] = 0;
      this.face([foot[i], foot[j], cap[j]], out, times(tint, 0.53 + r() * 0.35));
      this.face([foot[i], cap[j], cap[i]], out, times(tint, 0.56 + r() * 0.45));
      this.face([cap[i], cap[j], apex], up, plate ? [0.92, 0.88, 0.81] : times(tint, 0.8 + r() * 0.47));
    }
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
    const { patch, p, radius: R, yaw, seed } = site;
    const r = rng(seed ^ (fine ? 0x29881 : 0x1502));
    if (!fine) {
      this.chunk(patch, p, R * 0.97, R * 0.9, R * 0.47, yaw, seed);
      if (R > 0.88 && r() > 0.24) {
        this.chunk(patch, p, R * 0.82, R * (0.27 + 0.19 * r()), R * (0.45 + r() * 0.87), yaw, seed + 1, true);
        const side: V = [-Math.sin(yaw), 0, Math.cos(yaw)];
        if (r() > 0.45) this.chunk(patch, along(p, side, R * 0.41), R * 0.54, R * 0.21, R * 0.61, yaw + Math.PI + 0.24, seed + 2, true);
      }
    }
    const count = fine ? 40 : this.lod === 0 ? 14 : this.lod === 1 ? 6 : 1;
    for (let n = 0; n < count; n++) {
      const angle = r() * 2 * Math.PI;
      const dist = fine ? 0.69 + r() ** 2 * 1.38 : 0.45 + r() * 0.56;
      const q = along(p, [Math.cos(angle), 0, Math.sin(angle)], dist * R);
      const w = R * (fine ? 0.06 + r() ** 2 * 0.24 : 0.19 + r() * 0.28);
      const d = w * (0.46 + r() * 0.51), h = w * (0.37 + r() * 0.75);
      const turn = r() * Math.PI, key = Math.floor(r() * 0x100000000);
      if (this.clear(q, w * 1.35)) this.chunk(patch, q, w, d, h, turn, key, !fine && key % 3 === 0);
    }
    if (fine && R > 1.1 && r() < 0.4) {
      // A snapped girder with a rusted upper flange.
      const angle = yaw + (r() - 0.5) * 1.25;
      const run: V = [Math.cos(angle), 0, Math.sin(angle)], side: V = [-run[2], 0, run[0]];
      const a = along(along(p, run, -R * 0.72), side, -R * 0.52);
      const b = along(along(p, run, R * 0.45), side, -R * 0.23);
      a[1] += R * 0.09;
      b[1] += R * (0.38 + r() * 0.68);
      this.beam(a, b, R * 0.066, R * 0.16, iron);
      for (const t of [-1, 1]) this.beam(along(a, up, R * 0.074 * t), along(b, up, R * 0.074 * t), R * 0.16, R * 0.03, t < 0 ? iron : rust);
    }
  }

  /** Ends of floor bays shear away at the reinforcement. A piece of slab
   * still fixed along its back edge drops forward under its own weight. */
  private hanging(edge: Break) {
    const { a, b, normal, seed } = edge, span = length(delta(b, a));
    const r = rng(seed ^ 0x3ab165);
    if (span < 3.1 || !edge.slab || Math.abs(normal[1]) > 0.65 || r() < 0.73) return;
    const u = r() * 0.37 + 0.06, v = Math.min(0.95, u + (1.9 + 3.2 * r()) / span);
    const drop = 0.45 + r() * 2.02, reach = 1.05 + 0.79 * r();
    const start = mix(a, b, u), end = mix(a, b, v);
    const h = Math.min(0.21, edge.width * 0.34);
    const point = (t: number, s: number) => {
      const p = mix(start, end, t);
      return along(along(p, normal, s * reach - 0.31), down, s * drop);
    };
    const outline = [point(0, 0), point(1, 0), point(1, 0.23 + 0.67 * r()),
      point(0.52 + 0.35 * r(), 0.48 + 0.55 * r()), point(0.1 + 0.31 * r(), 0.8 + 0.25 * r()), point(0.02, 0.16 + 0.39 * r())];
    const top = outline.map(p => along(p, up, h)), bottom = outline.map(p => along(p, down, h));
    // A low break has no room for a hanging slab above the sill.
    if (bottom.some(p => p[1] < 0 || this.cuts.some(({ cut, planes }) =>
      p[1] < cut.y0 && cut.y0 <= start[1] && planes.every(pl => pl.n[1] === -1 || dot(p, pl.n) <= pl.d)))) return;
    const middle = point(0.5, 0.38);
    for (let i = 0; i < top.length; i++) {
      const j = (i + 1) % top.length;
      this.face([top[i], top[j], along(middle, up, h)], up, [0.43, 0.42, 0.395]);
      this.face([bottom[i], bottom[j], along(middle, down, h)], down, [0.19, 0.185, 0.17]);
      const out = delta(mix(top[i], top[j], 0.5), middle);
      out[1] = 0;
      this.face([top[i], top[j], bottom[j], bottom[i]], out, times(stone, 0.65 + 0.38 * r()));
    }
    if (!this.lod) {
      this.breaks.push({ a: outline[3], b: outline[4], normal: down, width: 0.44, seed: seed + 12, slab: true });
    }
  }

  /** The broken lip is made of irregular wedges bonded into the rough
   * face. Their roots and taper follow the actual section at each end. */
  private lip(strip: V[][], normal: V, seed: number, slab: boolean) {
    const r = rng(seed ^ 0x76328);
    if (strip.length < 3) return;
    const middle = (a: V[]) => mix(a[0], a[2], 0.5);
    const step = this.lod ? 1 : 2;
    for (let i = 0; i + step < strip.length; i += step) {
      const left = strip[i], right = strip[i + step];
      const w = Math.min(length(delta(left[0], left[2])), length(delta(right[0], right[2])));
      if (w < 0.22 || r() < (slab ? 0.41 : 0.57) || length(delta(middle(left), middle(right))) < 0.46) continue;
      const reach = Math.min(0.76, w) * (0.16 + r() * 0.88);
      const m = 0.05 + 0.2 * r(), n = 0.74 + 0.25 * r();
      const root = (s: V[], t: number) => along(mix(s[0], s[2], t), normal, -Math.min(w * 0.48, 0.64));
      const p = [root(left, m), root(left, n), root(right, 0.99), root(right, 0.01)];
      const tooth = (t: number, q: number, depth: number) =>
        along(mix(mix(left[0], right[0], t), mix(left[2], right[2], t), q), normal, depth);
      const a = tooth(0.15 + r() * 0.4, 0.02, reach);
      const b = tooth(0.5 + r() * 0.45, 0.87, reach * (0.3 + r() * 0.67));
      const centre = centreOf(p);
      const triangle = (u: V, v: V, z: V) => {
        const side = delta(centreOf([u, v, z]), centre);
        this.face([u, v, z], side, times(slab ? dust : stone, 0.49 + r() * 0.62));
      };
      triangle(p[0], p[1], a); triangle(p[1], b, a); triangle(p[1], p[2], b);
      triangle(p[2], p[3], b); triangle(p[3], a, b); triangle(p[3], p[0], a);
    }
  }

  private steel(edge: Break) {
    const { a, b, normal, seed, width, slab } = edge, r = rng(seed ^ 0x4ca713);
    const span = length(delta(a, b));
    if (span < 1 || r() > (slab ? 0.5 : 0.44)) return;
    const t = 0.19 + 0.62 * r(), count = Math.min(Math.floor(span / 1.4) + 1, 1 + Math.floor(r() * 4));
    const reach = Math.min(2.55, Math.max(0.95, width * 1.4)) * (0.75 + r() * 0.6);
    for (let i = 0; i < count; i++) {
      const start = mix(a, b, t + (i - (count - 1) / 2) * 0.42 / span);
      const size = 0.051 + r() * 0.06, L = reach * (0.42 + r() * 0.83);
      const elbow = along(start, normal, L * (0.32 + 0.48 * r()));
      const end = along(elbow, normal, L * (0.1 + r() * 0.5));
      end[1] -= L * (0.06 + 0.79 * r());
      end[0] += (r() - 0.5) * L * 0.76;
      end[2] += (r() - 0.5) * L * 0.76;
      const tint = r() > 0.25 ? iron : rust;
      this.beam(along(start, normal, -Math.min(0.64, width * 0.5)), elbow, size, size, tint);
      this.beam(elbow, end, size, size, tint);
    }
  }

  finish(vertexCount: () => number) {
    this.floors.sort((a, b) => b.area - a.area);
    const sites = this.floors.slice(0, 10).flatMap(f => this.sites(f)).sort((a, b) => b.radius - a.radius).slice(0, 12);
    for (const site of sites) this.pile(site, false);
    for (const edge of this.breaks.slice(0, 60)) this.hanging(edge);
    const solid = vertexCount();
    for (const { strip, normal, seed, slab } of this.lips.slice(0, 65)) this.lip(strip, normal, seed, slab);
    if (this.lod === 0) {
      this.drawCracks();
      for (const site of sites) this.pile(site, true);
      for (const edge of this.breaks.slice(0, 60)) this.steel(edge);
    }
    return solid;
  }
}
