/** Closed concrete fragments and exposed reinforcement, in the local
 * space of a building. Anchors come from the surviving cut surfaces. */
import { rng } from './kitBlocks';
import { clip3, FLOOR, type Cut, type KindSpec, type Plane } from './ruins';
import type { Vec3 as V } from './world';

type Wash = (x: number, y: number, z: number) => V;
type Face = (points: V[], normal: V, tint: V, wash?: Wash, amount?: number, fade?: number) => void;
type Beam = (from: V, to: V, width: number, depth: number, tint: V) => void;
type Patch = { poly: V[]; centre: V; area: number; seed: number; height: number };
type Heap = { patch: Patch; p: V; radius: number; yaw: number; seed: number };
type Fragment = { foot: V[]; top: V[]; c: number; s: number; a: number; seed: number };
type Wall = { poly: V[]; n: V; planes: Plane[]; out: V; side: V; lo: number; hi: number; area: number; seed: number };
type Ceiling = { poly: V[]; p: V; n: V; area: number; depth: number };
type Layer = 'rim' | 'soffit' | 'lip' | 'slab' | 'gravel' | 'rubble';
type Row = { y: number; kind: Layer; floor: number };
type Break = { p: V; n: V; side: V; radius: number; seed: number };

// Counts are per damaged section, independent of the number of cut volumes.
// Keep the largest piles and their silhouettes as distance increases.
const detail = [
  { heaps: 6, rocks: 5, chips: 10, bars: 3, facets: 1390 },
  { heaps: 3, rocks: 0, chips: 0, bars: 0, facets: 310 },
  { heaps: 3, rocks: 0, chips: 0, bars: 0, facets: 0 },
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
  private readonly walls: Wall[] = [];
  private readonly ceilings: Ceiling[] = [];
  constructor(private readonly k: KindSpec, private readonly lod: number,
    private readonly face: Face, private readonly beam: Beam, planesOf: (c: Cut) => Plane[]) {
    this.budget = detail[lod];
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
        // The underside of a leaning wall can cover the toe of a
        // pile even where the floor point itself is in the cut.
        const rise = Math.min(0.18, (cut.y1 - y) * 0.25);
        poly = clip3(poly, pl.n[1] > 0 ? { ...pl, d: pl.d - pl.n[1] * rise } : pl);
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

  /** The sealed cut is the backing for the broken floors. Save the actual
   * exposed polygons so a second cut can remove part of a bay. Choose the
   * broadest sections first, independently of trim emission order. */
  fracture(poly: V[], n: V) {
    if (this.lod === 2 || n[1] > 0.86) return;
    const p = centreOf(poly);
    const cutter = this.cuts.find(c => c.planes.every(pl => dot(pl.n, p) <= pl.d + 1e-5));
    if (!cutter) return;
    if (n[1] < -0.86) {
      const area = poly.reduce((sum, a, i) => sum + length(cross(delta(a, p), delta(poly[(i + 1) % poly.length], p))) / 2, 0);
      const gap = cutter.cut.y1 - cutter.cut.y0;
      if (!this.lod && area > 7 && gap > 3) this.ceilings.push({ poly, p, n, area, depth: Math.min(0.92, gap * 0.1) });
      return;
    }
    const h = Math.hypot(n[0], n[2]);
    const out: V = [n[0] / h, 0, n[2] / h], side: V = [out[2], 0, -out[0]];
    const lo = Math.min(...poly.map(v => v[1])), hi = Math.max(...poly.map(v => v[1]));
    let area = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = delta(poly[i], p), b = delta(poly[(i + 1) % poly.length], p);
      area += Math.abs(dot(a, side) * b[1] - dot(b, side) * a[1]) * 0.5;
    }
    if (hi - lo < 1.7 || area < 6 || area < (hi - lo) * 0.88) return;
    this.walls.push({ poly, n, planes: cutter.planes, out, side, lo, hi, area, seed: seedAt(this.k.seed, p) });
  }

  /** The underside has no floor lines. Let cracked pieces hang from
   * the remaining concrete, tapering to the shared cut boundary. */
  private overhang({ poly, p, n, depth }: Ceiling) {
    const r = rng(seedAt(this.k.seed, p));
    const back = along(p, n, -0.035), low = along(p, n, depth * 0.43);
    const ring = poly.map(a => along(mix(a, p, 0.12 + r() * 0.46), n, depth * (0.28 + r() * 0.72)));
    if (![back, low, ...ring].every(q => this.inside(q))) return 0;
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length, a = poly[i], b = poly[j], c = ring[i], d = ring[j];
      this.face([back, b, a], times(n, -1), slate);
      this.face([a, b, d], n, stone, undefined, 0.88);
      this.face([a, d, c], n, mix(stone, slate, r()), undefined, 0.82);
      this.face([low, c, d], n, mix(stone, slate, 0.42 + 0.57 * r()), undefined, -0.84);
    }
    return poly.length * 4;
  }

  /** Displace along a single direction for the whole face. A fourth
   * of the available width leaves room to pass through narrow cuts. */
  private heave(wall: Wall, p: V, depth: number) {
    const { out, planes, poly } = wall;
    const base = dot(delta(p, poly[0]), wall.n) / dot(out, wall.n);
    for (const pl of planes) {
      const slope = dot(out, pl.n);
      if (slope > 1e-6) depth = Math.min(depth, (pl.d - dot(pl.n, p)) * 0.24 / slope - base * 0.76);
    }
    for (const axis of [0, 2]) {
      const d = out[axis];
      if (Math.abs(d) > 1e-6) depth = Math.min(depth, (this.k.size[axis] * 0.5 - Math.sign(d) * p[axis]) / Math.abs(d));
    }
    return along(p, out, Math.max(0, depth));
  }

  /** Bring a broken chunk through the gravel. Cut the corners off
   * a whole cell so the piece can span both triangles. Keeping the
   * original four edges makes it part of the same closed surface. */
  private spall(wall: Wall, cell: V[], r: () => number) {
    const [a, b, c, d] = cell, mid = centreOf(cell);
    const inset = 0.17 + 0.28 * r(), depth = 0.22 + 0.29 * r();
    const face = [mix(a, b, 0.08 + r() * 0.28), mix(a, b, 0.72 + r() * 0.25), mix(b, c, 0.24 + r() * 0.5),
      mix(c, d, 0.04 + 0.31 * r()), mix(c, d, 0.67 + r() * 0.29), mix(d, a, 0.37 + r() * 0.35)]
      .map(p => this.heave(wall, mix(p, mid, inset), depth * (0.61 + 0.72 * r())));
    const [u, v, w, x, y, z] = face;
    const core = mix(stone, slate, 0.25 + r() * 0.68);
    const bevel = (p: V, q: V, t: V) => this.face([p, q, t], wall.out, times(core, 0.32 + 0.44 * r()), undefined, 0.87);
    bevel(a, b, v); bevel(a, v, u);
    bevel(b, c, w); bevel(b, w, v); bevel(c, x, w);
    bevel(c, d, y); bevel(c, y, x);
    bevel(d, a, z); bevel(d, z, y); bevel(a, u, z);
    for (const tri of [[u, v, w], [u, w, z], [z, w, y], [w, x, y]]) {
      this.face(tri, wall.out, times(core, 0.8 + r() * 0.32), undefined, r() < 0.23 ? 0.53 : -1);
    }
  }

  /** Select the storeys before tessellating, so narrow strips and
   * distant faces can share a much cheaper profile. */
  private profile({ lo, hi, area }: Wall, budget: number, r: () => number) {
    const rows: Row[] = [];
    const bottom = lo + 0.035, top = hi - 0.035;
    const row = (y: number, kind: Layer, floor = 0) => {
      if (y <= bottom || y >= top) return;
      rows.push({ y, kind, floor });
    };
    // Each row needs two ends and at least one displaced point.
    // Group floors only when even that coarse strip wouldn't fit.
    const limit = Math.floor((budget - 6) / 6);
    if (limit < 1) return;
    const storeys = Math.floor((limit - 1) / (this.lod ? 3 : 5));
    const pitch = FLOOR * Math.max(1, Math.ceil((hi - lo) / (FLOOR * Math.max(1, storeys))));
    const narrow = area < (hi - lo) * 3.2 || !storeys;
    if (narrow) {
      const count = Math.min(limit, Math.ceil((hi - lo) / 2.3));
      for (let i = 1; i <= count; i++) row(lo + (hi - lo) * (i + r() * 0.56 - 0.28) / (count + 1), 'rubble');
    } else for (let y = Math.ceil(lo / pitch) * pitch; y < hi; y += pitch) {
      if (y < bottom + 0.92 || y > top - 0.4) continue;
      if (!this.lod) row(y - 0.69, 'soffit');
      row(y - 0.51, 'lip', y);
      row(y, 'slab', y);
      if (!this.lod && r() < 0.53) row(y + 0.18, 'gravel');
      row(y + 1.25 + 0.94 * r(), 'rubble');
    }
    if (!rows.length || (rows.length < limit && rows[0].y > lo + 2.5)) {
      rows.unshift({ y: lo + Math.min(1.16, (hi - lo) * 0.46), kind: 'rubble', floor: 0 });
    }
    rows.unshift({ y: bottom, kind: 'rim', floor: 0 });
    rows.push({ y: top, kind: 'rim', floor: 0 });
    return { rows, narrow };
  }

  /** Hinge a split slab towards the crushed concrete below it. The
   * underside, lip and loose topping move together. Keep both possible
   * diagonals of every cell facing out, even on sharply tapered cuts. */
  private buckle(wall: Wall, rows: Row[], grid: V[][]) {
    const { out, seed } = wall;
    const shape = rng(seed ^ 0x861df);
    const centre = 0.23 + shape() * 0.54;
    const sound = (a: V[], b: V[]) => {
      for (let j = 1; j < b.length; j++) {
        const cell = [a[j - 1], a[j], b[j], b[j - 1]];
        for (let k = 0; k < 4; k++) {
          const p = cell[k], u = delta(cell[(k + 1) % 4], p), v = delta(cell[(k + 3) % 4], p);
          if (dot(cross(u, v), out) <= 0.0001) return false;
        }
      }
      return true;
    };
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].kind !== 'slab') continue;
      const a = i - (this.lod ? 1 : 2), b = i + (rows[i + 1].kind === 'gravel' ? 1 : 0);
      const under = grid[a - 1];
      if (under.length === 2 || grid[b + 1].length === 2) continue;
      const r = rng(seed ^ Math.imul(rows[i].floor, 5791));
      if (r() < 0.17) continue;
      const pivot = centre + 0.72 * (r() - 0.5), strength = 0.68 + r() * 0.27;
      const weights = under.map((_, j) => Math.max(0, 1 - Math.abs(j / (under.length - 1) - pivot) * 2.15) * strength);
      const original = grid.slice(a, b + 1);
      for (const step of [1, 0.55, 0.24]) {
        const bent = original.map(row => row.map((p, j) => j === 0 || j === row.length - 1 ? p : mix(p, under[j], step * weights[j])));
        const run = [under, ...bent, grid[b + 1]];
        if (run.some((row, n) => n > 0 && !sound(run[n - 1], row))) continue;
        grid.splice(a, bent.length, ...bent);
        break;
      }
    }
  }

  /** Sweep the break horizontally. The section narrows with the actual
   * clipped face, including the shear of an oblique cutter. The outer
   * ring stays on the backing while the interior projects outwards
   * and the broken floors sag into the rubble. */
  private infill(wall: Wall, budget: number) {
    const { poly, out, side, lo, hi, seed, area } = wall;
    const r = rng(seed), profile = this.profile(wall, budget, r);
    if (!profile) return 0;
    const { rows, narrow } = profile;
    const spans: { left: V; right: V; width: number }[] = [];
    for (const { y } of rows) {
      let left: V | undefined, right: V | undefined;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        if ((a[1] > y) === (b[1] > y)) continue;
        const q = mix(a, b, (y - a[1]) / (b[1] - a[1]));
        if (!left || dot(q, side) < dot(left, side)) left = q;
        if (!right || dot(q, side) > dot(right, side)) right = q;
      }
      if (!left || !right) return 0;
      const width = length(delta(right, left));
      if (width < 0.003) return 0;
      spans.push({ left, right, width });
    }
    // A closed triangulated shell costs 2V-4. Reserve one vertex for
    // the back and spend the rest on longer rows of crushed concrete.
    const available = Math.floor(budget / 2) + 1 - rows.length * 2;
    if (available < rows.length - 2) return 0;
    const cols = Math.min(Math.floor(available / (rows.length - 2)), Math.ceil(area / (hi - lo) / (this.lod ? 5.2 : 2.95)));
    const cost = (rows.length - 2) * (cols + 2) * 2 + 6;
    const scale = Math.min(1.16, Math.sqrt(area) / 7);
    const grid = rows.map(({ kind, floor }, i) => {
      const { left, right, width } = spans[i];
      const points: V[] = [left];
      const lip = kind === 'lip' || kind === 'slab';
      const noise = lip ? rng(seed ^ Math.imul(floor, 7193)) : r;
      const ledge = 0.93 + noise() * 0.92;
      const snap = noise() < 0.84 ? noise() : -1;
      const extent = Math.min(scale, width / 2.3);
      for (let j = 1; kind !== 'rim' && j <= cols; j++) {
        const t = (j + (noise() - 0.5) * (lip ? 0.37 : 0.79)) / (cols + 1);
        const p = mix(left, right, t);
        const torn = Math.abs(t - snap) < 0.22;
        const depth = lip ? ledge * (torn ? 0.12 : 0.63 + 0.5 * noise()) + (kind === 'slab' ? 0.05 : 0)
          : kind === 'soffit' ? 0.13 + r() * 0.35 : kind === 'gravel' ? 0.53 + 0.97 * r() : 0.22 + r() ** 1.15 * 1.47;
        points.push(this.heave(wall, p, extent * depth));
      }
      points.push(right);
      return points;
    });
    if (!narrow) this.buckle(wall, rows, grid);
    const border = grid.map(row => row[0]).concat(grid.map(row => row[row.length - 1]).reverse());
    const back = along(centreOf(border), out, -0.052);
    if (!this.inside(back)) return 0;
    // Connect consecutive rows even at a taper. The front has a common
    // projected winding, and the back fan closes every perimeter edge.
    let used = cost;
    const chunks = rng(seed ^ 35261), frame = rng(seed ^ 73076);
    const dark = times(slate, 0.41);
    let prev: V[] | undefined;
    for (let i = 0; i < border.length; i++) this.face([back, border[i], border[(i + 1) % border.length]], times(out, -1), dark);
    for (let i = 1; i < grid.length; i++) {
      const a = grid[i - 1], b = grid[i], layer = rows[i].kind;
      const slab = layer === 'slab', shadow = layer === 'lip';
      const cast = mix(stone, chalk, 0.07 + 0.52 * r());
      const exposed = layer === 'rubble' && chunks() < 0.38;
      let stones = this.lod || narrow ? 0 : Math.max(1, Math.floor(cols / 4));
      const face = (v: V[]) => {
        const buried = slab && v.some(p => p[1] < rows[i].y - 0.72);
        const tint = buried ? mix(slate, stone, 0.31) : slab ? times(cast, 0.89 + r() * 0.25) : shadow ? times(slate, 0.31 + 0.34 * r())
          : times(mix(slate, stone, 0.21 + 0.54 * r()), narrow ? 0.76 : 0.57);
        const crease = layer === 'soffit' || (this.lod && layer === 'rubble');
        const shade = times(tint, 0.19);
        this.face(v, out, tint, crease ? (_x, y) => y > a[0][1] + 0.01 ? shade : tint : undefined,
          buried ? 0.89 : slab ? -0.98 : exposed ? 0.58 : layer === 'gravel' ? 0.72 : 0.95);
      };
      // Alternate diagonals through the rubble to avoid long parallel
      // folds in the light. The end rows taper to a single edge.
      if (a.length === b.length) {
        for (let j = 1; j < b.length; j++) {
          if (stones && (layer === 'rubble' || layer === 'soffit') && used + 12 <= budget && chunks() < 0.38) {
            this.spall(wall, [a[j - 1], a[j], b[j], b[j - 1]], chunks);
            stones--;
            used += 12;
          } else if (r() < 0.5) {
            face([a[j - 1], a[j], b[j]]);
            face([a[j - 1], b[j], b[j - 1]]);
          } else {
            face([a[j - 1], a[j], b[j - 1]]);
            face([b[j - 1], a[j], b[j]]);
          }
        }
      } else {
        const [ends, run] = a.length === 2 ? [a, b] : [b, a];
        const mid = Math.floor(run.length / 2);
        face([ends[0], ends[1], run[mid]]);
        for (let j = 1; j < run.length; j++) face([ends[j > mid ? 1 : 0], run[j - 1], run[j]]);
      }
      if (!slab) continue;
      const j = 1 + Math.floor(frame() * cols);
      const anchor = mix(a[j], b[j], 0.58);
      if (this.roomForFrame(wall, anchor)) {
        this.breaks.push({ p: anchor, n: out, side, seed: seed ^ i, radius: Math.min(1.4, spans[i].width / 4) });
      }
      if (prev && !this.lod && spans[i].width > 4.8) {
        used += this.posts(prev, a, spans[i].width, wall, frame, budget - used);
      }
      prev = b;
    }
    return used;
  }

  // In a tight slot bury the frame completely. The gravel profile
  // already fits to the opposite wall, but bars and posts have width.
  private roomForFrame({ planes, out }: Wall, p: V) {
    return planes.every(pl => dot(pl.n, out) <= 0 || dot(pl.n, along(p, out, 3)) <= pl.d);
  }

  private posts(lower: V[], upper: V[], span: number, wall: Wall, r: () => number, budget: number) {
    const { side, out } = wall;
    let used = 0;
    const posts = Math.min(upper.length - 2, Math.max(1, Math.floor(span / 7.8)));
    for (let post = 1; post <= posts && used + 12 <= budget; post++) {
      if (r() < 0.1) continue;
      const col = Math.round(post * (upper.length - 1) / (posts + 1));
      const low = lower[col], high = upper[col];
      if (!this.roomForFrame(wall, low) || !this.roomForFrame(wall, high)) continue;
      // A post can topple with the projecting edge of its slab.
      // Embed the ends in the actual deformed lips of the two floors.
      const width = 0.53 + r() * 0.29;
      const foot = along(along(low, out, -0.06), down, 0.13);
      const head = along(along(high, out, -0.08), up, 0.13);
      if (this.inside(foot, width) && this.inside(head, width) && Math.abs(dot(delta(low, high), side)) < 3.2) {
        this.beam(foot, head, width, width, mix(slate, stone, 0.21 + r() * 0.54));
        used += 12;
      }
    }
    return used;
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
    const peak = along(p, up, R * (0.48 + r() * 0.29));
    const foot: V[] = [], ridge: V[] = [], surface: V[][] = [];
    const base = times(slate, 0.47);
    const soil = times(mix(slate, stone, 0.42 + r() * 0.4), 0.6);
    for (let i = 0; i < count; i++) {
      const a = yaw + (i + 0.31 * r()) * Math.PI * 2 / count;
      const dir: V = [Math.cos(a), 0, Math.sin(a)];
      let reach = R * (1.68 + 1.04 * r());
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
      ridge.push(along(mix(p, q, 0.49 + 0.25 * r()), up, R * (0.16 + 0.23 * r())));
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
    const slope = slab ? 0.23 + 0.82 * r() : sheet ? 0.42 + 0.78 * r() : 0.14 + 0.38 * r();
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
    const coat = sheet ? mix(r() < 0.22 ? rust : slate, chalk, 0.25 + 0.59 * r()) : times(pigment, 0.9 + 0.28 * r());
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
        let radius = Math.min(6.3, Math.sqrt(area) * 0.36, height * 0.28);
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
    const slab = R > 1 && r() < 0.72
      ? this.fragment(site, seat, p, R * (0.53 + r() * 0.24), R * (0.31 + 0.15 * r()), R * (0.37 + 0.21 * r()), yaw, seed, 'slab')
      : undefined;
    if (!slab) this.fragment(site, seat, p, R * 0.52, R * 0.38, R * 0.42, yaw, seed, 'rock');
    const scatter = (fine: boolean, extra = 0) => {
      const random = rng(seed ^ (fine ? 0x29881 : 0x49043));
      const count = fine ? this.budget.chips + extra : this.budget.rocks;
      for (let i = 0; i < count; i++) {
        // Break up the silhouette in clumps. Bigger blocks stop short,
        // small loose stones roll right down the toe of the bank.
        const angle = yaw + i * 2.39996 + random() * 0.96;
        const flake = !fine && (i === 1 || i === 4);
        const dist = fine ? 0.67 + random() ** 1.34 * 1.28 : (slab ? 0.58 : 0.46) + random() * 0.57;
        const q = along(p, [Math.cos(angle), 0, Math.sin(angle)], dist * R);
        const w = R * (fine ? 0.081 + random() * 0.206 : ((flake ? 0.49 : 0.32) + 0.29 * random()) * (1.32 - 0.53 * dist));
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
    return (extra: number) => {
      scatter(true, extra);
      if (slab && R > 1.5 && r() > 0.22) this.reinforcement(slab);
    };
  }

  /** Sink the root into the actual cut face. Check the full swept bar
   * against the building envelope before emitting either segment. */
  private steel(edge: Break) {
    const { p, n, side, seed, radius } = edge;
    const r = rng(seed ^ 0x4ca713), bend = Math.min(1.84, radius * 1.8);
    for (let i = 0; i < 2; i++) {
      const start = along(p, side, (i - 0.5) * Math.min(0.47, radius));
      const size = 0.065 + r() * 0.063;
      const root = along(mix(p, start, 0.3), n, -0.15);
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
    const start = vertexCount();
    const walls = this.walls.sort((a, b) => b.area - a.area);
    let left = this.budget.facets;
    for (const ceiling of this.ceilings.sort((a, b) => b.area - a.area).slice(0, 2)) {
      if (ceiling.poly.length <= 12) left -= this.overhang(ceiling);
    }
    // Share detail among the main sides of the opening. In a deep
    // recess the two side walls can each be larger than the back.
    const rims = !this.lod && walls.length > 3 && walls[3].area > 20 ? 178 : 0;
    let mainArea = walls.slice(0, 3).reduce((sum, wall) => sum + wall.area, 0);
    const narrow = walls.findIndex((wall, i) => i >= 3 && wall.area < 3.2 * (wall.hi - wall.lo));
    if (narrow > 3 && rims) walls.splice(3, 0, ...walls.splice(narrow, 1));
    for (const [i, wall] of walls.entries()) {
      if (left < 18) break;
      const share = i < 3 ? Math.floor((left - rims) * wall.area / mainArea) : left;
      left -= this.infill(wall, Math.min(left, share));
      mainArea -= wall.area;
    }
    this.floors.sort((a, b) => b.area - a.area);
    const sites = this.floors.slice(0, 10).flatMap(f => this.sites(f)).sort((a, b) => b.radius - a.radius).slice(0, this.budget.heaps);
    const loose = sites.map(site => this.pile(site));
    const solid = vertexCount();
    if (this.lod === 0) {
      const edges = this.breaks.sort((a, b) => b.radius - a.radius || b.seed - a.seed);
      for (const edge of edges.slice(0, this.budget.bars)) this.steel(edge);
      // Reuse any unspent triangles for finer gravel. A chip costs
      // at most 12 triangles, and the two bent rods cost at most 36.
      for (const [i, scatter] of loose.entries()) {
        const perSite = (3400 - (vertexCount() - start) / 3) / (loose.length - i);
        const extra = Math.max(0, Math.floor((perSite - 36) / 12) - this.budget.chips);
        scatter?.(Math.min(18, extra));
      }
    }
    return solid;
  }
}
