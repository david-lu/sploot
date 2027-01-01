/** Cut the arris shared by a cast face and a newly exposed one. All
 * points stay in the two adjacent fans. Even a thin, raked panel can
 * lose a chip without moving a corner shared with another pour. */
import type { CutFace } from './blockCuts';
import { rng } from './kitBlocks';
import { centreOf, cross, delta, dot, length, mix, seedAt, times } from './ruinVectors';
import type { Vec3 as V } from './world';

type Edge = { wall: CutFace; cut: CutFace; a: V; b: V; span: number };
export type Surface = CutFace & { wear?: 'chip' | 'split' };

// cutPour stitches common vertices by identity. Ignore internal seams
// between convex pieces, upward landing faces and near-tangent cuts.
function openings(faces: CutFace[], front?: V) {
  const edges: Edge[] = [];
  for (const cut of faces) {
    if (!cut.broken || (!front && cut.n[1] > 0.85)) continue;
    for (let i = 0; i < cut.pts.length; i++) {
      const b = cut.pts[i], a = cut.pts[(i + 1) % cut.pts.length];
      const span = length(delta(a, b));
      if (span < 2.2) continue;
      const wall = faces.find(f => {
        if (f.broken || Math.abs(f.n[1]) > 0.68 || (front && f.n !== front)) return false;
        const j = f.pts.indexOf(a);
        return j >= 0 && f.pts[(j + 1) % f.pts.length] === b;
      });
      if (wall && Math.abs(dot(wall.n, cut.n)) < 0.95) edges.push({ wall, cut, a, b, span });
    }
  }
  return edges;
}

// Adapt edge_damage/chains.py to the intersection of the tool with
// the two faces. A zero-radius sample shares a single point on both
// fans. Adjacent zeroes leave that stretch of the arris untouched.
export function damageRuns(span: number, seed: number) {
  const r = rng(seed);
  const run = Math.max(5, span / 3.8), gap = 0.26 * run;
  const vary = (size: number) => size * (0.46 + 1.08 * r());
  const spans = [];
  for (let d = -vary(run) * r(); d < span;) {
    const end = d + vary(run);
    const start = Math.max(0, d), stop = Math.min(span, end);
    if (stop - start >= Math.min(span, 0.34 * run)) spans.push([start, stop]);
    d = end + vary(gap);
  }
  if (!spans.length) spans.push([0, span]);
  return spans;
}

// The sweep in Blender displaces each ring with separate broad and
// fine noises. Sample them along the rim at the same scale in metres.
function noise(distance: number, seed: number) {
  const i = Math.floor(distance), t = distance - i;
  const sample = (x: number) => rng(seed ^ Math.imul(x, 73856093))();
  return sample(i) * (1 - t * t * (3 - 2 * t)) + sample(i + 1) * t * t * (3 - 2 * t);
}

function profile(span: number, seed: number, strength: number, coarse: boolean) {
  const runs = damageRuns(span, seed);
  const r = rng(seed ^ 0x10a4);
  const longest = Math.max(...runs.map(([a, b]) => b - a));
  const points = [];
  for (const [start, end] of runs) {
    const size = end - start;
    const radius = Math.min(3.95, size * 0.52) * strength * (0.74 + r() * 0.82);
    // Resolve the fine cutter noise along the silhouette at arm's length.
    const count = coarse ? 3 : Math.max(7, Math.min(24, Math.ceil(size / 0.42)));
    if (start > 0.02) points.push({ t: start / span, bite: 0 });
    for (let i = 1; i < count; i++) {
      const fraction = i / count, d = start + fraction * size;
      const edge = Math.min(1, Math.min(fraction, 1 - fraction) / 0.34);
      const taper = edge * edge * (3 - 2 * edge);
      const broad = noise(d / 2.1, seed), grain = noise(d / 0.43, seed ^ 313);
      points.push({ t: d / span, bite: radius * taper * (0.14 + broad + 0.66 * grain),
        split: size === longest && i === Math.ceil(count / 2) });
    }
    points.push({ t: end > span - 0.02 ? 1 : end / span, bite: 0 });
  }
  if (points[points.length - 1].t < 1) points.push({ t: 1, bite: 0 });
  return points;
}

function chip({ a, b, wall, cut, span }: Edge, seed: number, strength: number, coarse: boolean, crack: boolean) {
  const axis = times(delta(b, a), 1 / span);
  const outer = centreOf(wall.pts), inner = centreOf(cut.pts);
  const width = length(cross(axis, delta(outer, a))), depth = length(cross(axis, delta(inner, a)));
  if (width < 0.12 || depth < 0.065) return;
  const key = seedAt(seed, mix(a, b, 0.5));
  const r = rng(key);
  const out: Surface[] = [];
  const triangle = (p: V, q: V, s: V, wear: Surface['wear'] = 'chip') => {
    const normal = cross(delta(q, p), delta(s, p));
    out.push({ pts: [p, q, s], n: times(normal, 1 / length(normal)), broken: true, wear });
  };
  const flat = (f: CutFace, p: V, q: V, s: V) => out.push({ ...f, pts: [p, q, s] });
  for (const f of [wall, cut]) {
    const start = f === wall ? a : b;
    f.pts.forEach((p, i) => {
      if (p !== start) flat(f, p, f.pts[(i + 1) % f.pts.length], f === wall ? outer : inner);
    });
  }

  let u = a, v = a;
  for (const { t, bite, split } of profile(span, key, strength, coarse)) {
    const p = t === 1 ? b : mix(a, b, t);
    // Independent chips on the outer edge and the reveal. The irregular
    // limit matters even where the cladding is thinner than the cutter.
    const x = bite ? mix(p, outer, Math.min(0.41 + 0.42 * r(), bite * (0.44 + 0.94 * r()) / width)) : p;
    const lip = mix(p, inner, Math.min(0.36 + 0.43 * r(), bite * (0.47 + 0.6 * r()) / depth));
    const y = bite ? mix(lip, x, 0.18 + r() * 0.53) : p;
    if (u === v && x === y) flat(cut, y, v, inner);
    else triangle(y, v, inner);
    if (crack && split && u !== v && x !== y && width > 1.7 && span > 4) {
      // Replace the triangle leading away from the chip by a V groove.
      // Its two sides and recessed valley converge on one point. Keep
      // the original three edges to meet the next fan without a seam.
      const mouth = mix(u, x, 0.5), back = mix(v, y, 0.5);
      let low = mix(mouth, back, 0.38), left = u, right = x;
      triangle(u, v, low);
      triangle(v, y, low);
      triangle(y, x, low);
      const tip = mix(mouth, outer, Math.min(0.94, 12 * strength / length(delta(mouth, outer))));
      const path = rng(seedAt(seed, mouth));
      let start = u, end = x;
      for (const t of [0.12, 0.36, 0.58, 0.83, 1]) {
        const bend = 0.2 + path() * 0.6, w = 0.145 * (1 - t);
        const next = t === 1 ? tip : mix(u, tip, t);
        const last = t === 1 ? tip : mix(x, tip, t);
        const l = t === 1 ? tip : mix(next, last, bend - w);
        const h = t === 1 ? tip : mix(next, last, bend + w);
        const floor = mix(mix(l, h, 0.5), back, 0.6 * w);
        flat(wall, start, next, outer);
        flat(wall, last, end, outer);
        if (left !== start) flat(wall, start, left, next);
        if (right !== end) flat(wall, right, end, last);
        if (w) {
          flat(wall, next, left, l);
          flat(wall, right, last, h);
        }
        triangle(left, low, l, 'split');
        triangle(low, right, h, 'split');
        if (w) {
          triangle(l, low, floor, 'split');
          triangle(floor, low, h, 'split');
        }
        left = l; right = h; low = floor; start = next; end = last;
      }
    } else {
      flat(wall, u, x, outer);
      if (v !== u) triangle(u, v, y);
      if (x !== y) triangle(u, y, x);
    }
    u = x; v = y;
  }
  return out;
}

export class RuinEdges {
  triangles = 0;
  private readonly candidates: { edge: Edge; score: number }[] = [];
  // cutPour retains each original plane's normal by identity. Only the
  // plaster on that plane can carry cracks from one of its torn edges.
  private readonly rims = new Map<V, { edges: Edge[]; cache: Map<V, number> }>();
  private readonly pours: { faces: CutFace[]; draw: (face: Surface) => void }[] = [];
  constructor(private readonly seed: number, private readonly strength: number, private readonly lod: number) {}

  /** Rank the whole breach before committing triangles. The first pours
   * are normally the core, hidden behind the outer plates and ribs. */
  collect(faces: CutFace[], front: V | undefined, draw: (face: Surface) => void) {
    this.pours.push({ faces, draw });
    for (const edge of openings(faces, front)) {
      const { a, b, wall, span } = edge;
      const width = length(cross(delta(b, a), delta(centreOf(wall.pts), a))) / span;
      const score = Math.min(24, span) * Math.min(1, width / 2) * (front ? 2.8 : 1);
      this.candidates.push({ edge, score });
      if (!this.lod) {
        if (!this.rims.has(wall.n)) this.rims.set(wall.n, { edges: [], cache: new Map() });
        this.rims.get(wall.n)!.edges.push(edge);
      }
    }
  }

  /** Distance to the finite tear, not the infinite cutting plane. The
   * latter also catches parallel strips of trim outside the opening. */
  distance(n: V, p: V) {
    const rim = this.rims.get(n);
    if (!rim) return 32;
    const known = rim.cache.get(p);
    if (known !== undefined) return known;
    let nearest = 32;
    for (const { a, b, span } of rim.edges) {
      const t = dot(delta(p, a), delta(b, a)) / (span * span);
      const q = t <= 0 ? a : t >= 1 ? b : mix(a, b, t);
      nearest = Math.min(nearest, length(delta(p, q)));
    }
    rim.cache.set(p, nearest);
    return nearest;
  }

  finish() {
    const limit = this.lod ? 156 : 1656;
    const replacements = new Map<CutFace, Surface[]>();
    for (const { edge } of this.candidates.sort((a, b) => b.score - a.score)) {
      const left = limit - this.triangles;
      if (left < 8) break;
      if (replacements.has(edge.wall) || replacements.has(edge.cut)) continue;
      const coarse = !!this.lod || left < 156;
      let pieces = chip(edge, this.seed, this.strength, coarse, !coarse && this.triangles < 800);
      if (!pieces) continue;
      const original = edge.wall.pts.length + edge.cut.pts.length - 4;
      if (!coarse && pieces.length - original > left) pieces = chip(edge, this.seed, this.strength, true, false);
      if (!pieces || pieces.length - original > left) continue;
      this.triangles += pieces.length - original;
      replacements.set(edge.wall, pieces);
      replacements.set(edge.cut, []);
    }
    for (const { faces, draw } of this.pours) for (const f of faces) {
      const pieces = replacements.get(f);
      if (pieces) pieces.forEach(draw);
      else draw(f);
    }
  }
}
