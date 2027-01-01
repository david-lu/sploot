/** Closed concrete fragments and broken floor supports, in the local
 * space of a building. Anchors come from the surviving cut surfaces. */
import { rng } from './kitBlocks';
import { bayCost, brokenBays, chippedRocks, rockCost, rocks, sectionAt, slabBreak, type Section, type Wall } from './ruinBays';
import { DebrisBed } from './debrisBed';
import { gravelHeight } from './rubblePaint';
import { clip3, DEFAULT_DESTRUCTION, FLOOR, type Cut, type KindSpec, type Plane } from './ruins';
import { along, centreOf, cross, delta, dot, length, mix, seedAt, times } from './ruinVectors';
import type { Vec3 as V } from './world';

type Wash = (x: number, y: number, z: number) => V;
type Face = (points: V[], normal: V, tint: V, wash?: Wash, amount?: number, fade?: number, smooth?: boolean) => void;
type Beam = (from: V, to: V, width: number, depth: number, tint: V) => void;
type Patch = { poly: V[]; centre: V; area: number; seed: number; height: number; planes: Plane[] };
type Heap = { patch: Patch; p: V; radius: number; yaw: number; seed: number };
type Ceiling = { poly: V[]; p: V; n: V; area: number; depth: number; planes: Plane[] };
type Rebar = { root: V; edge: V; out: V; side: V; planes: Plane[] };
type Layer = 'rim' | 'soffit' | 'lip' | 'slab' | 'gravel' | 'rubble';
type Row = { y: number; kind: Layer; floor: number };

// Counts are per damaged section, independent of the number of cut volumes.
// Keep the largest piles and their silhouettes as distance increases.
const detail = [
  { heaps: 6, rocks: 6, chips: 15, facets: 5300 },
  { heaps: 3, rocks: 0, chips: 0, facets: 640 },
  { heaps: 3, rocks: 0, chips: 0, facets: 0 },
];
// Leave room in the near mesh for extra cuts through facade panels.
const nearBudget = 9600, maxRods = 16, trianglesPerRod = 14;
const up: V = [0, 1, 0], down: V = [0, -1, 0];
const chalk: V = [1.02, 0.99, 0.93], stone: V = [0.65, 0.62, 0.58], slate: V = [0.23, 0.24, 0.26];
const same = (v: V, x: number, y: number, z: number) => v[0] === x && v[1] === y && v[2] === z;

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

// Two overlapping blocks can expose the same cutter face twice. Keep
// only the unused part, in convex patches for sectionAt and pile fitting.
function uncovered(poly: V[], normal: V, placed: { poly: V[]; n?: V }[]) {
  let parts = [poly];
  for (const { poly: rim, n = up } of placed) {
    if (!parts.length) break;
    if (dot(n, normal) < 0.999999 || Math.abs(dot(delta(rim[0], poly[0]), normal)) > 1e-5) continue;
    const centre = centreOf(rim);
    const sides: Plane[] = [];
    for (let i = 0; i < rim.length; i++) {
      const a = rim[i], edge = cross(normal, delta(rim[(i + 1) % rim.length], a));
      const size = length(edge);
      if (size < 1e-6) continue;
      const out = times(edge, (dot(edge, delta(a, centre)) > 0 ? 1 : -1) / size);
      sides.push({ n: out, d: dot(out, a) });
    }
    parts = parts.flatMap(part => {
      if (sides.some(s => part.every(v => dot(v, s.n) >= s.d - 1e-6))) return [part];
      const outside: V[][] = [];
      for (const s of sides) {
        if (!part.some(v => dot(v, s.n) > s.d + 1e-6)) continue;
        const piece = clip3(part, { n: times(s.n, -1), d: -s.d });
        const ring = piece.filter((a, i) => length(delta(a, piece[(i + 1) % piece.length])) > 1e-6);
        if (ring.length >= 3) outside.push(ring);
        part = clip3(part, s);
        if (part.length < 3) break;
      }
      return outside;
    });
  }
  return parts;
}

export class RuinDebris {
  readonly seed: number;
  private readonly settings;
  private readonly steel: Rebar[] = [];
  private readonly ties: { from: V; to: V; wall: Wall }[] = [];
  private readonly floors: Patch[] = [];
  private readonly landings: V[];
  private readonly cuts: { cut: Cut; planes: Plane[] }[];
  private readonly budget;
  private readonly missing: { p: V; volume: number; planes: Plane[] }[] = [];
  private readonly walls: Wall[] = [];
  private readonly ceilings: Ceiling[] = [];
  constructor(private readonly k: KindSpec, private readonly lod: number,
    private readonly face: Face, private readonly beam: Beam, planesOf: (c: Cut) => Plane[]) {
    this.budget = detail[lod];
    this.settings = k.destruction ?? DEFAULT_DESTRUCTION;
    this.seed = k.seed ^ Math.imul(this.settings.seed, 7919);
    this.landings = k.decks.map(d => [(d.min[0] + d.max[0]) / 2, d.y, (d.min[1] + d.max[1]) / 2]);
    this.cuts = k.cuts!.map(cut => ({ cut, planes: planesOf(cut) }));
  }

  /** Clip the *remaining* upward surface against the bottom of the hole.
   * In particular, overlapping cutters cannot leave a pile in midair. */
  floor(points: V[]) {
    if (!this.settings.debris) return;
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
      for (const patch of uncovered(poly, up, this.floors)) {
        const area = Math.abs(patch.reduce((s, p, i) => {
          const q = patch[(i + 1) % patch.length];
          return s + p[0] * q[2] - p[2] * q[0];
        }, 0)) / 2;
        if (area < 1.6) continue;
        const centre = centreOf(patch);
        this.floors.push({ poly: patch, centre, area, seed: seedAt(this.seed, centre), height: cut.y1 - y, planes });
      }
    }
  }

  /** The sealed cut is the backing for the broken floors. Save the actual
   * exposed polygons so a second cut can remove part of a bay. Choose the
   * broadest sections first, independently of trim emission order. */
  fracture(poly: V[], n: V) {
    if (this.lod === 2 || n[1] > 0.86) return;
    for (const patch of uncovered(poly, n, n[1] < -0.86 ? this.ceilings : this.walls)) this.patch(patch, n);
  }

  private patch(poly: V[], n: V) {
    const p = centreOf(poly);
    const cutter = this.cuts.find(c => c.planes.every(pl => dot(pl.n, p) <= pl.d + 1e-5));
    if (!cutter) return;
    if (n[1] < -0.86) {
      const area = poly.reduce((sum, a, i) => sum + length(cross(delta(a, p), delta(poly[(i + 1) % poly.length], p))) / 2, 0);
      const gap = cutter.cut.y1 - cutter.cut.y0;
      if (!this.lod && area > 7 && gap > 3) this.ceilings.push({ poly, p, n, area, depth: Math.min(0.92, gap * 0.1), planes: cutter.planes });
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
    this.walls.push({ poly, n, planes: cutter.planes, out, side, lo, hi, area, seed: seedAt(this.seed, p) });
  }

  /** Key each ceiling fragment into its own patch. Leave a narrow
   * crease so two neighbouring shells never share a four-face edge. */
  private overhang({ poly, p, n, depth, planes }: Ceiling) {
    const r = rng(seedAt(this.seed, p));
    const back = along(p, n, -0.035), low = along(p, n, depth * 0.43);
    const rim = poly.map(a => mix(a, p, 0.025));
    const ring = poly.map(a => along(mix(a, p, 0.12 + r() * 0.46), n, depth * (0.28 + r() * 0.72)));
    if (![back, low, ...ring].every(q => this.inside(q))) return 0;
    const edge = ring[Math.floor(r() * ring.length)];
    if (this.settings.rebar) {
      this.steel.push({ root: mix(low, edge, 0.42), edge, out: down, side: [1, 0, 0], planes });
    }
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length, a = rim[i], b = rim[j], c = ring[i], d = ring[j];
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
      if (y <= bottom + 0.06 || y >= top - 0.06) return;
      rows.push({ y, kind, floor });
    };
    // Each row needs two ends and at least one displaced point.
    // Group floors only when even that coarse strip wouldn't fit.
    const limit = Math.floor((budget - 6) / (this.lod ? 6 : 8));
    if (limit < 1) return;
    // Lose the thin scree and soffit before skipping a whole storey
    // when a fallen slab already takes part of the allocation.
    const lean = this.lod || limit < 1 + 5 * Math.ceil((hi - lo) / FLOOR);
    const storeys = Math.floor((limit - 1) / (lean ? 3 : 5));
    const pitch = FLOOR * Math.max(1, Math.ceil((hi - lo) / (FLOOR * Math.max(1, storeys))));
    const narrow = area < (hi - lo) * 3.2 || !storeys;
    if (narrow) {
      const count = Math.min(limit, Math.ceil((hi - lo) / 2.3));
      for (let i = 1; i <= count; i++) row(lo + (hi - lo) * (i + r() * 0.56 - 0.28) / (count + 1), 'rubble');
    } else for (let y = Math.ceil(lo / pitch) * pitch; y < hi; y += pitch) {
      if (y < bottom + 0.92 || y > top - 0.4) continue;
      if (!lean) row(y - 0.69, 'soffit');
      row(y - 0.51, 'lip', y);
      row(y, 'slab', y);
      if (!lean && r() < 0.53) row(y + 0.18, 'gravel');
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
      const a = i - (rows[i - 2].kind === 'soffit' ? 2 : 1), b = i + (rows[i + 1].kind === 'gravel' ? 1 : 0);
      const under = grid[a - 1];
      if (under.length === 2 || grid[b + 1].length === 2) continue;
      const r = rng(seed ^ Math.imul(rows[i].floor, 5791));
      if (r() < 0.17) continue;
      const pivot = centre + 0.72 * (r() - 0.5), strength = 0.68 + r() * 0.27;
      const weights = under.map((_, j) => Math.max(0, 1 - Math.abs(j / (under.length - 1) - pivot) * 2.15) * strength);
      // Keep a bearing at the sound end of each broken slab.
      if (weights.length > 3) weights[pivot < 0.5 ? weights.length - 2 : 1] = 0;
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

  /** Place the add-on's broken walls over the core. Leave the rear of
   * the slabs inside the building, just as for the broken floor lips. */
  private bays(wall: Wall, budget: number) {
    const reach = (p: V) => length(delta(this.heave(wall, p, 5), p));
    const level = this.settings.level ?? DEFAULT_DESTRUCTION.level;
    const bays = brokenBays(wall, level, Math.floor(budget * 0.53), reach);
    let used = 0;
    for (const { vertices, indices, reverse, lost, y } of bays) {
      if (!vertices.every(p => this.inside(p))) continue;
      this.missing.push({ p: centreOf(vertices), volume: lost, planes: wall.planes });
      let anchor = false;
      for (let i = 0; i < indices.length; i += 3) {
        const a = vertices[indices[i]], b = vertices[indices[i + (reverse ? 1 : 2)]], c = vertices[indices[i + (reverse ? 2 : 1)]];
        const normal = cross(delta(b, a), delta(c, a));
        const n = times(normal, 1 / length(normal)), p = centreOf([a, b, c]);
        const facing = dot(n, wall.out), sill = p[1] < y + 0.01 || (p[1] >= y + 3.48 && p[1] <= y + 4);
        const scarp = Math.abs(facing) < 0.94 && Math.abs(n[1]) < 0.96;
        const tint = n[1] < -0.65 ? times(slate, 0.52) : facing < -0.3 ? slate : scarp ? times(stone, 0.62)
          : mix(stone, chalk, sill ? 0.36 : 0.18);
        this.face([a, b, c], n, tint, undefined, scarp ? 0.86 : sill ? -0.98 : -0.53);
        if (!anchor && facing > 0.5 && p[1] < y && dot(delta(p, wall.poly[0]), wall.n) > 1.3) {
          this.steel.push({ root: p, edge: a, out: wall.out, side: wall.side, planes: wall.planes });
          anchor = true;
        }
      }
      used += bayCost;
    }
    return used;
  }

  private fallenFloor(wall: Wall, y: number, budget: number) {
    const ribs = slabBreak(wall, y, p => length(delta(this.heave(wall, p, 5), p)));
    if (!ribs) return 0;
    const cost = 8 * (ribs.length - 1) + 4;
    if (cost > budget || ribs.some(rib => Object.values(rib).some(p => !this.inside(p)))) return 0;
    const r = rng(seedAt(wall.seed, ribs[0].toe));
    const concrete = mix(stone, chalk, r() * 0.61);
    const quad = (a: V, b: V, c: V, d: V, tint: V, cut = false) => {
      for (const tri of [[a, b, c], [a, c, d]]) {
        const n = cross(delta(tri[1], a), delta(tri[2], a));
        this.face(tri, times(n, 1 / length(n)), cut ? times(tint, .55 + r() * .64) : tint, undefined, cut ? .83 : -.98);
      }
    };
    for (let i = 1; i < ribs.length; i++) {
      const a = ribs[i - 1], b = ribs[i];
      quad(a.back, a.toe, b.toe, b.back, concrete);
      quad(a.base, b.base, b.chip, a.chip, times(slate, .54));
      quad(a.back, b.back, b.base, a.base, slate);
      quad(a.toe, a.chip, b.chip, b.toe, stone, true);
    }
    const first = ribs[0], last = ribs[ribs.length - 1];
    quad(first.back, first.base, first.chip, first.toe, stone, true);
    quad(last.back, last.toe, last.chip, last.base, stone, true);
    // Anchor both ends in the concrete on opposite sides of the split.
    const socket = (i: number) => mix(ribs[i].toe, ribs[i].chip, .42);
    const bearing = (ribs.length - 1) / 6;
    this.ties.push({ from: socket(bearing), to: socket(ribs.length - 1 - bearing), wall });
    this.steel.push({ root: socket(2 * bearing), edge: ribs[2 * bearing + 1].toe, out: wall.out, side: wall.side, planes: wall.planes });
    return cost;
  }

  /** Sweep the break horizontally. The section narrows with the actual
   * clipped face, including the shear of an oblique cutter. The outer
   * ring stays on the backing while the interior projects outwards
   * and the broken floors sag into the rubble. */
  private infill(wall: Wall, budget: number) {
    const { poly, out, side, lo, hi, seed, area } = wall;
    const bays = !this.lod && budget * 0.53 >= bayCost ? this.bays(wall, budget) : 0;
    let fallen = 0;
    if (!this.lod && budget - bays >= 242) {
      const r = rng(seed ^ 31211);
      const floors = [];
      for (let y = Math.ceil((lo + 4.4) / FLOOR) * FLOOR; y < hi - .46; y += FLOOR) {
        floors.push({ y, score: r() });
      }
      for (const { y } of floors.sort((a, b) => b.score - a.score)) {
        fallen = this.fallenFloor(wall, y, budget - bays - 94);
        if (fallen) break;
      }
    }
    const built = fallen + bays;
    budget -= built;
    const r = rng(seed), profile = this.profile(wall, budget, r);
    if (!profile) return built;
    const { rows, narrow } = profile;
    const spans: Section[] = [];
    for (const { y, kind } of rows) {
      let span = sectionAt(wall, y);
      // A cut ending in a point can leave a millimetre-wide cap on a
      // storeys-high face. Stop the rim a little short of that point.
      if (kind === 'rim' && (!span || span.width < 0.05)) {
        span = sectionAt(wall, y + (y < (lo + hi) / 2 ? 0.04 : -0.04));
      }
      if (!span || span.width < 0.012) return built;
      spans.push(span);
    }
    // Adjacent cut planes often share both ends of an entire strip.
    // Inset by a constant width, preserving convexity of the rear fan.
    const inset = Math.min(0.04, ...spans.map(s => s.width * 0.1));
    for (const span of spans) {
      span.left = along(span.left, side, inset);
      span.right = along(span.right, side, -inset);
      span.width -= 2 * inset;
    }
    // A closed triangulated shell costs 2V-4. Reserve one vertex for
    // the back and spend the rest on longer rows of crushed concrete.
    const available = Math.floor(budget / 2) + 1 - rows.length * 2;
    if (available < rows.length - 2) return built;
    const cols = Math.min(Math.floor(available / (rows.length - 2)), Math.ceil(area / (hi - lo) / (this.lod ? 3.6 : 1.35)));
    const cost = (rows.length - 2) * (cols + 2) * 2 + 6;
    const scale = Math.min(1.16, Math.sqrt(area) / 7);
    const fault = rng(seed ^ 0x6a18)() * 0.7 + 0.15;
    const grid = rows.map(({ kind, floor }, i) => {
      const { left, right, width } = spans[i];
      const points: V[] = [left];
      const lip = kind === 'lip' || kind === 'slab';
      const noise = lip ? rng(seed ^ Math.imul(floor, 7193)) : r;
      const ledge = 1.21 + noise() * 1.25;
      // One fault crosses several storeys, with the occasional slab
      // surviving across it. Let the floor and its lower lip tear together.
      const snap = noise() < 0.81 ? fault + 0.28 * (noise() - 0.5) : -1;
      const extent = Math.min(scale, width / 2.3);
      for (let j = 1; kind !== 'rim' && j <= cols; j++) {
        const t = (j + (noise() - 0.5) * (lip ? 0.37 : 0.79)) / (cols + 1);
        const p = mix(left, right, t);
        const torn = Math.abs(t - snap) < 0.17;
        const depth = lip ? ledge * (torn ? 0.045 : 0.56 + 0.53 * noise()) + (kind === 'slab' ? 0.05 : 0)
          : kind === 'soffit' ? 0.13 + r() * 0.35 : kind === 'gravel' ? 0.39 + 0.84 * r() : 0.21 + r() ** 1.3 * 1.21;
        points.push(this.heave(wall, p, extent * depth * (bays ? 0.42 : 1)));
      }
      points.push(right);
      return points;
    });
    if (!narrow) this.buckle(wall, rows, grid);
    // A grazing cut can clamp the entire front to the wall. Its thin
    // hidden backing alone should never count as a piece of concrete.
    if (!grid.some(row => row.some(p => dot(delta(p, poly[0]), wall.n) > 0.1))) return built;
    const border = grid.map(row => row[0]).concat(grid.map(row => row[row.length - 1]).reverse());
    const back = along(centreOf(border), out, -0.052);
    if (!this.inside(back)) return built;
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
        if (slab && !this.lod && this.settings.rebar && v[0] !== a[0]) {
          // Take the edge of an actual triangle of the buckled lip.
          // The neighboring rods follow the same sloping edge.
          const j = a.indexOf(v[0]);
          if (j > 0 && v[2] === b[j]) {
            const root = mix(a[j], b[j], 0.44);
            if (dot(delta(root, poly[0]), wall.n) > 0.48 && this.roomForFrame(wall, root)) {
              this.steel.push({ root, edge: v[1], out, side, planes: wall.planes });
            }
          }
        }
        const buried = slab && v.some(p => p[1] < rows[i].y - 1.26);
        const tint = buried ? mix(slate, stone, 0.31) : slab ? times(cast, 0.89 + r() * 0.25) : shadow ? times(slate, 0.31 + 0.34 * r())
          : times(mix(slate, stone, 0.21 + 0.54 * r()), narrow ? 0.76 : 0.57);
        const crease = layer === 'soffit' || (this.lod && layer === 'rubble');
        const shade = times(tint, 0.19);
        const colour = bays ? times(tint, slab ? .68 : .55) : tint;
        this.face(v, out, colour, crease ? (_x, y) => y > a[0][1] + 0.01 ? shade : colour : undefined,
          buried ? 0.67 : slab ? -0.98 : exposed ? -0.71 : layer === 'gravel' ? 0.68 : 0.46);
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
      if (prev && !this.lod && !bays && spans[i].width > 4.8) {
        used += this.posts(prev, a, spans[i].width, wall, frame, budget - used);
      }
      prev = b;
    }
    return used + built;
  }

  /** Parallel triangular sections keep the bends welded. Each segment
   * costs six faces, plus a cap at either end of the entire sweep. */
  private bar(base: V, path: V[], radius: number, out: V, side: V) {
    const across = cross(out, side);
    const metal: V = [0.119, 0.103, 0.096];
    const ring = (q: V) => [along(q, across, radius), along(along(q, side, -radius), across, -radius * 0.62),
      along(along(q, side, radius), across, -radius * 0.62)];
    let prev = ring(base);
    this.face(prev, times(out, -1), metal, undefined, 0);
    for (const q of path) {
      const next = ring(q);
      for (let i = 0; i < 3; i++) {
        const k = (i + 1) % 3;
        const n = cross(delta(prev[k], prev[i]), delta(next[i], prev[i]));
        this.face([prev[i], prev[k], next[k], next[i]], n, i ? metal : [0.25, 0.226, 0.201], undefined, 0);
      }
      prev = next;
    }
    this.face(prev, out, stone, undefined, 0);
  }

  /** A surviving tie sags between two embedded ends. Use the add-on's
   * wires spline envelope to taper both gravity and sideways drift. */
  private saggingTies(limit: number) {
    let drawn = 0;
    for (const { from, to, wall } of this.ties) {
      if (drawn + 4 > limit) break;
      const r = rng(seedAt(this.seed, from));
      const sag = Math.min(1.76, .31 * length(delta(to, from))) * (.75 + .5 * r());
      const radius = .055 + .026 * r(), drift = .35 + r() * .47;
      const path = [];
      // Nine segments and two caps cost the same as four broken rods.
      for (let i = 1; i <= 9; i++) {
        const t = i / 9, w = Math.sin(t * Math.PI);
        const p = along(mix(from, to, t), wall.out, w * (drift + .13 * r()));
        path.push(along(p, down, sag * w));
      }
      if ([from, ...path].some(p => !this.inside(p, radius) ||
        wall.planes.some(pl => dot(pl.n, p) + radius > pl.d))) continue;
      this.bar(from, path, radius, wall.side, wall.out);
      drawn += 4;
    }
    return drawn;
  }

  /** Rebar is drawn after the solid prefix. Three triangular rings per
   * rod share a bend, with the free end pulled down by gravity. */
  private reinforcement() {
    const limit = Math.round(maxRods * this.settings.rebar);
    let drawn = this.saggingTies(Math.min(8, limit - 2));
    const order = (p: V) => seedAt(this.seed ^ 0x1852, p);
    this.steel.sort((a, b) => order(a.root) - order(b.root));
    for (const { root, edge, out, side, planes } of this.steel) {
      const across = cross(out, side);
      const r = rng(order(root)), reach = 1.15 + 1.38 * r(), lean = r() - 0.5;
      const count = r() < 0.65 ? 2 : 3;
      for (let j = 0; j < count; j++) {
        if (drawn >= limit) return;
        const p = mix(root, edge, j * Math.min(0.31, 0.36 / length(delta(root, edge))));
        const radius = 0.05 + r() * 0.031;
        const base = along(p, out, -0.22);
        const bend = along(along(p, out, reach * (0.23 + r() * 0.36)), across, r() * 0.28 - 0.22);
        const end = along(along(along(p, out, reach * (0.65 + 0.53 * r())), side, lean + 0.42 * (r() - 0.5)),
          down, reach * (0.13 + 0.67 * r()));
        if (!this.inside(base, radius) || ![bend, end].every(q => this.inside(q, radius)
          && planes.every(pl => dot(pl.n, q) + radius <= pl.d))) continue;
        this.bar(base, [bend, end], radius, out, side);
        drawn++;
      }
    }
  }

  // In a tight slot bury the frame completely. The gravel profile
  // already fits to the opposite wall, but posts have width.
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
        const tint = mix(slate, stone, 0.21 + r() * 0.54);
        if (used + 24 <= budget && r() < 0.47) {
          // A sheared post leaves a stump at each bearing. The gap is
          // clear even when the two ends lean towards each other.
          this.beam(foot, mix(foot, head, 0.16 + 0.24 * r()), width, width, tint);
          this.beam(mix(foot, head, 0.71 + 0.16 * r()), head, width, width, tint);
          used += 12;
        } else this.beam(foot, head, width, width, tint);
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
  private bank(site: Heap, bed: DebrisBed, lost: number) {
    const { p, radius: R, yaw, seed, patch } = site;
    const r = rng(seed ^ 7191), count = this.lod === 2 ? 3 : this.lod ? 7 : 16;
    const centre = along(p, down, Math.min(0.012, p[1]));
    const peak = along(p, up, R * (0.26 + r() * 0.14) + Math.min(0.23 * R, Math.cbrt(lost) * 0.29));
    const foot: V[] = [], ridge: V[] = [];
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
      const shoulder = mix(p, q, 0.51 + 0.23 * r());
      ridge.push(along(shoulder, up, (peak[1] - p[1]) * (0.68 + 0.32 * r())));
    }
    // Subdivide before displacing. Only lift the interior, once per
    // shared vertex, before using these very triangles to seat the rocks.
    const inner: V[] = [];
    if (!this.lod) {
      for (const q of ridge) inner.push(mix(peak, q, 0.52));
      for (const q of [peak, ...inner, ...ridge]) {
        q[1] += Math.min(0.08, R * 0.095) * gravelHeight(q[0], q[2]);
      }
    }
    const bankFace = (a: V, b: V, c: V) => {
      bed.add(a, b, c);
      this.face([a, b, c], up, soil, (x, y, z) => same(peak, x, y, z) ? base
        : y <= p[1] ? [0.49, 0.465, 0.43] : soil, 1, p[1], this.lod < 2);
    };
    if (this.lod === 2) this.face(foot, down, base);
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      if (this.lod < 2) this.face([centre, foot[i], foot[j]], down, base);
      if (this.lod) bankFace(foot[i], foot[j], peak);
      else {
        bankFace(foot[i], foot[j], ridge[j]);
        bankFace(foot[i], ridge[j], ridge[i]);
        bankFace(ridge[i], ridge[j], inner[j]);
        bankFace(ridge[i], inner[j], inner[i]);
        bankFace(inner[i], inner[j], peak);
      }
    }
  }

  /** A torn sheet of concrete retains a flat cast face, one
   * straight edge and a ragged break across its thickness. Other chunks
   * have a weathered high corner and independently chipped shoulders. */
  private fragment(site: Heap, bed: DebrisBed, p: V, a: number, b: number, h: number,
    yaw: number, seed: number, shape: 'slab' | 'flake' | 'rock' | 'chip' | 'grit') {
    const slab = shape === 'slab', grit = shape === 'grit' || shape === 'chip', sheet = slab || shape === 'flake';
    const spacing = a * (sheet ? 0.9 : 0.8);
    if (!bed.free(p, spacing)) return;
    const r = rng(seed), c = Math.cos(yaw), s = Math.sin(yaw);
    const corners = shape === 'chip' ? 4 : 3;
    // Keep both contours in angular order around the same centre.
    const corners2D = slab ? [[-1, -0.23 - r() * 0.4], [-0.23 - 0.43 * r(), -1], [0.21 + 0.35 * r(), -1], [0.95, -0.69],
      [0.41 + r() * 0.28, -0.23], [1, 0.08], [0.44 + r() * 0.28, 0.29], [0.73, 0.74], [0.24, 1], [-0.48 - 0.47 * r(), 0.81]]
      : sheet ? [[-1, -0.14 - r() * 0.5], [-0.42, -1], [0.96, -0.43], [0.42 + r() * 0.51, 0.34], [0.09 - r() * 0.7, 0.98]]
      : shape === 'rock' ? [] : Array.from({ length: corners }, (_, i) => {
        const angle = (i + r() * (corners === 4 ? 0.16 : 0.29)) * Math.PI * 2 / corners;
        const radius = corners === 4 ? 0.76 + 0.32 * r() : 0.61 + 0.47 * r();
        return [Math.cos(angle) * radius, Math.sin(angle) * radius];
      });
    const point = (u: number, v: number, t: number): V =>
      [p[0] + a * u * c - b * v * s, p[1] + h * t, p[2] + a * u * s + b * v * c];
    const fits = (q: V) => this.inside(q) && contains(site.patch.poly, q)
      && site.patch.planes.every(pl => dot(pl.n, q) <= pl.d + 1e-5);
    if (shape === 'rock') {
      const shapes = this.lod ? rocks : chippedRocks;
      const rock = shapes[Math.floor(r() * shapes.length)];
      // Keep the rocks broad where they bear on the slope. Tilting the
      // casting slightly exposes different facets without balancing it on end.
      const a = (r() - 0.5) * 0.96, ca = Math.cos(a), sa = Math.sin(a);
      const vertices = rock.vertices.map(([x, y, z]) => point((x * ca - z * sa) * 2.05, -y * 2.02, (x * sa + z * ca) * 1.86));
      if (!bed.settle(vertices, vertices, h, h * 0.12) || !vertices.every(fits)) return;
      const colour = mix(slate, stone, 0.28 + r() * 0.69);
      // Shade the foot from the gap to the previous layer. Share the
      // value across every face meeting here, even across a UV seam.
      const tints = vertices.map(([x, y, z]) => {
        const t = Math.max(0, Math.min(1, (y - bed.height(x, z)) / (0.48 * h)));
        return times(colour, 0.48 + 0.52 * t * t * (3 - 2 * t));
      });
      for (let i = 0; i < rock.indices.length; i += 3) {
        const a = rock.indices[i], b = rock.indices[i + 1], c = rock.indices[i + 2];
        const u = vertices[a], v = vertices[b], w = vertices[c];
        const n = cross(delta(v, u), delta(w, u));
        if (n[1] > 0) bed.add(u, v, w);
        this.face([u, v, w], times(n, 1 / length(n)), colour,
          (x, y, z) => tints[same(u, x, y, z) ? a : same(v, x, y, z) ? b : c], 0.75, undefined, true);
      }
      bed.reserve(p, spacing);
      return true;
    }
    // Break the long sides of near sheets again, leaving the straight
    // cast edge intact. The inset scales both axes together so the new
    // corner stays between its neighbours even at a concave notch.
    const bevel = !this.lod && sheet;
    const outline = !bevel ? corners2D : corners2D.flatMap((a, i) => {
      if (i === 1 || r() < 0.32) return [a];
      const b = corners2D[(i + 1) % corners2D.length];
      const t = 0.22 + 0.56 * r();
      const reach = 1 - Math.min(0.17, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.18) * r();
      return [a, a.map((x, j) => (x + (b[j] - x) * t) * reach)];
    });
    const foot = outline.map(([u, v]) => point(u, v, 0));
    const shoulder: V[] = [];
    const top = outline.map(([u, v], i) => {
      const t = bevel ? 0.81 + r() * 0.14 : sheet ? 0.89 + r() * 0.11
        : corners === 4 ? 0.65 + 0.29 * r() : 0.48 + 0.46 * r();
      const thick = sheet ? (i >= 3 && i < outline.length - 1 ? 0.34 + 0.19 * r() : 0.55) : 0.48 + 0.51 * r();
      if (bevel) shoulder.push(point(u * 0.98, v * 0.98, thick * (0.56 + 0.27 * r())));
      return point(u * t, v * t, thick);
    });
    const high = point(0, 0, 0.55), low = point(0, 0, 0);
    const vertices = grit ? [...foot, ...top] : [...foot, ...shoulder, ...top, high, low];
    if (!bed.settle(vertices, foot, h, h * 0.05) || !vertices.every(fits)) return;
    bed.reserve(p, spacing);

    const pigment = mix([0.12, 0.134, 0.15], stone, 0.11 + r() * 0.92);
    const core = times(pigment, 0.78), shadow = times(core, 0.23);
    const coat = sheet ? mix(slate, chalk, 0.25 + 0.59 * r()) : times(pigment, 0.9 + 0.28 * r());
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
      const side = (x: V, y: V, z: V, worn = false) => {
        const n = cross(delta(y, x), delta(z, x));
        if (worn) bed.add(x, y, z);
        this.face([x, y, z], times(n, 1 / length(n)), worn ? mix(hue, coat, 0.56) : core,
          worn ? undefined : shade, sheet ? 0.8 : -0.84, undefined, bevel);
      };
      const m = shoulder[i] ?? u, n = shoulder[j] ?? v;
      side(a, m, n);
      side(a, n, b);
      if (bevel) {
        side(m, u, v, true);
        side(m, v, n, true);
      }
      if (grit) continue;
      bed.add(high, u, v);
      this.face([low, a, b], down, shadow);
      const worn = sheet && i >= 3 && i < outline.length - 1;
      this.face([high, u, v], up, coat, (x, y, z) => same(high, x, y, z) ? coat : worn ? mix(coat, hue, 0.45) : times(coat, 0.84),
        worn ? 0.79 : sheet ? -1 : -0.67, undefined, bevel);
    }
    return true;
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

  private crown(site: Heap, bed: DebrisBed) {
    const { radius: R, seed, p, yaw } = site, r = rng(seed ^ 0x1502);
    if (R > 1 && r() < 0.66 && this.fragment(site, bed, p, R * (0.61 + r() * 0.22),
      R * (0.34 + 0.15 * r()), R * (0.62 + 0.2 * r()), yaw, seed, 'slab')) return;
    this.fragment(site, bed, p, R * 0.63, R * 0.49, R * 0.67, yaw, seed, 'rock');
  }

  private scatter(site: Heap, bed: DebrisBed, fine: boolean, count: number) {
    const { radius: R, seed, p, yaw } = site;
    const random = rng(seed ^ (fine ? 0x29881 : 0x49043));
    if (count <= 0) return;
    const points = [];
    for (let i = 0; i < count * 2; i++) {
      const angle = yaw + i * 2.39996 + random() * 0.96;
      const flake = !fine && i % 3 === 1;
      // Most chips collect in low pockets. Occasionally a shard comes
      // to rest on the flat upper face of a larger piece.
      const dist = fine ? 0.27 + random() ** 0.74 * 1.81 : 0.51 + random() * 0.73;
      const q = along(p, [Math.cos(angle), 0, Math.sin(angle)], dist * R);
      const w = R * (fine ? 0.06 + random() * 0.157 : ((flake ? 0.37 : 0.24) + 0.26 * random()) * (1.26 - 0.47 * dist));
      const d = w * (0.45 + 0.47 * random()), h = w * (fine ? 0.39 + 0.57 * random() : 0.69 + 0.67 * random());
      const turn = random() * Math.PI * 2, key = Math.floor(random() * 0x100000000);
      points.push({ p: q, radius: w * 0.8, w, d, h, turn, key, flake });
    }
    bed.flow(points, R * (fine ? 0.34 : 0.21));
    let placed = 0;
    for (const [i, { p: q, w, d, h, turn, key, flake }] of points.entries()) {
      if (placed >= count) break;
      const shape = fine ? (i % 2 ? 'chip' : 'grit') : flake ? 'flake' : 'rock';
      if (!this.clear(q, w * 1.24) || !contains(site.patch.poly, q)) continue;
      if (this.fragment(site, bed, q, w, d, h, turn, key, shape)) placed++;
    }
  }

  finish(vertexCount: () => number, carved: number) {
    const start = vertexCount() - carved * 3;
    const walls = this.walls.sort((a, b) => b.area - a.area);
    let left = this.budget.facets - Math.floor(carved * (this.lod ? 1 : 0.3));
    for (const ceiling of this.ceilings.sort((a, b) => b.area - a.area).slice(0, 2)) {
      if (ceiling.poly.length <= 12) left -= this.overhang(ceiling);
    }
    // Share detail among the main sides of the opening. In a deep
    // recess the two side walls can each be larger than the back.
    const rims = !this.lod && walls.length > 3 && walls[3].area > 20 ? 460 : 0;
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
    const density = this.settings.debris;
    const candidates = this.floors.slice(0, 10).flatMap(f => this.sites(f));
    // Assign the volume lost from each bay to the closest heap below
    // it in the same cut. Never send rubble across an intervening gap.
    const lossAt = new Map<Heap, number>();
    for (const { p, volume, planes } of this.missing) {
      const below = candidates.filter(s => s.patch.planes === planes && s.p[1] < p[1]);
      const distance = (s: Heap) => Math.hypot(s.p[0] - p[0], s.p[2] - p[2]);
      const site = below.sort((a, b) => distance(a) - distance(b))[0];
      if (site) lossAt.set(site, (lossAt.get(site) ?? 0) + volume);
    }
    const priority = (s: Heap) => s.radius + Math.cbrt(lossAt.get(s) ?? 0);
    const sites = candidates.sort((a, b) => priority(b) - priority(a)).slice(0, Math.ceil(this.budget.heaps * density));
    const beds = new Map<number, DebrisBed>();
    const piles = sites.map(site => {
      const y = site.p[1];
      if (!beds.has(y)) beds.set(y, new DebrisBed(y));
      const bed = beds.get(y)!;
      // A shallow grazing cut should leave less material than the loss
      // of several floors, even for the same available ledge width.
      const loss = Math.min(1, site.patch.height / (4 * FLOOR));
      site.radius *= (0.46 + 0.54 * Math.sqrt(density)) * (0.72 + 0.28 * loss);
      this.bank(site, bed, lossAt.get(site) ?? 0);
      return { site, bed };
    });
    if (this.lod === 2) return vertexCount();
    for (const bed of beds.values()) bed.beginLayer();
    for (const { site, bed } of piles) this.crown(site, bed);
    if (this.lod) return vertexCount();

    // Finish each size class across the whole ledge before the next one
    // drops. Reserve the steel allowance even when it is hidden, so the
    // rebar control cannot move a single piece of concrete.
    const remaining = () => nearBudget - maxRods * trianglesPerRod - (vertexCount() - start) / 3;
    const layer = (fine: boolean) => {
      for (const bed of beds.values()) bed.beginLayer();
      for (const [i, { site, bed }] of piles.entries()) {
        const reserve = fine ? 0 : 36 * piles.length;
        const share = (remaining() - reserve) / (piles.length - i);
        const count = Math.round((fine ? this.budget.chips : this.budget.rocks) * density);
        this.scatter(site, bed, fine, Math.min(count, Math.floor(share / (fine ? 12 : rockCost))));
      }
    };
    layer(false);
    const solid = vertexCount();
    layer(true);
    this.reinforcement();
    return solid;
  }
}
