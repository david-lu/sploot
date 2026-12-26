/**
 * Where a spider tank can go on its building, and the way there. The soldiers' grid (nav.ts) is of floors: a
 * spider tank stands on any face, whichever way it faces, so it has a map of its own, of faces.
 *
 * The map is of places on the building's faces a SPACING apart, joined where the tank can get from one to the
 * next. Places are found as it feels its way: by looking at the building along rays, here from above and from
 * the four sides, on a grid. Each ray's first hit is a place on a face. (Only the first: the walls are open
 * shells, and a ray that has gone in through one meets the back of the next as if it were a face.) A face is
 * taken by the rays most square on to it, so each face is sampled once, evenly. Undersides aren't looked for:
 * nothing over it, it can't be.
 *
 * A place is kept where the tank could stand: with the same face all round it, a SPACING away each way (all six
 * feet need something under them), and with open air over it one way or the other (as `shut` in spider.ts:
 * not in the rooms behind a broken wall).
 *
 * Two kinds of link join places. A walk joins neighbours on one face, with nothing between their hips. A fold
 * joins places on two faces that meet in a line between them: over an edge (a roof to its wall, a wall round
 * its corner) or up into a corner (a floor to a wall standing on it). Each is near enough the fold, and the two
 * square enough across it, for the tank to go straight over; and its hips have room on the way: round the
 * outside of an edge, across the inside of a corner.
 *
 * The map doesn't drive the tank. It says which place to make for next; the tank walks there and crosses folds
 * as it always has, by feel (spider.ts). A place it fails to get to is marked off for a while (`avoid`).
 *
 * It's built a few hundred rays at a time (`build`) so it never holds up a frame. Metres, seconds, y up.
 */
import type { Vec3 } from './world';

export type Ray = (from: Vec3, dir: Vec3, reach: number) => { point: Vec3; normal: Vec3 } | null;

/** What the tank is and can do: how high its hips ride, the step its feet take, how far two faces may differ and still be one, what counts as open air (m), and its speeds walking and crossing (m/s). */
export interface Climber { ride: number; step: number; fold: number; open: number; speed: number; cross: number }

/** Metres between places on a face. */
export const SPACING = 2;
/** The sharpest fold the map will cross (rad): square, and a little over. */
const SHARPEST = 1.75;
/** A crossing counts for this many seconds more than its walk, so a way along one face wins when it's no longer. */
const FOLD_COST = 0.5;
/** How long (s) a place it failed to get to stays marked off, and what it costs to go there meanwhile (s). */
const AVOID_FOR = 20, AVOID_COST = 60;

const Y: Vec3 = [0, 1, 0];
/** Rays down, then along +x, -x, +z and -z. */
const DIRS: readonly Vec3[] = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
const AXIS = [1, 0, 0, 2, 2];
/** The two axes across each axis. */
const ACROSS: Record<number, [number, number]> = { 0: [2, 1], 1: [0, 2], 2: [0, 1] };
const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** The axis a face is most square on to: up first, then x, then z, where it's as square on to two. */
function squareOn(n: Vec3) {
  const x = Math.abs(n[0]), y = Math.abs(n[1]), z = Math.abs(n[2]), most = Math.max(x, y, z) - 1e-3;
  return y >= most ? 1 : x >= most ? 0 : 2;
}

interface Sample { p: Vec3; n: Vec3; dir: number; i: number; j: number }

/** The map of one building's faces. */
export class SurfaceNav {
  /** Each place: the point on its face, and the face's normal. */
  readonly p: Vec3[] = [];
  readonly n: Vec3[] = [];
  /** Each place's links: the place at the other end, its cost (s), and whether it crosses a fold. */
  readonly links: number[][] = [];
  readonly costs: number[][] = [];
  readonly folds: boolean[][] = [];
  ready = false;
  /** Rays cast so far, all told. */
  rays = 0;
  /** When it was last asked for, and when it last changed under it (s, on the clock it's given). */
  wanted = 0; changed = -Infinity;
  /** Places marked off until a time. */
  private avoided = new Map<number, number>();
  private phase: 'cast' | 'sift' | 'link' = 'cast';
  private cursor = 0;
  private samples: Sample[] = [];
  private grids: Map<number, number>[] = DIRS.map(() => new Map());
  private hash = new Map<number, number[]>();
  // (Search scratch, kept from one search to the next.)
  private cost = new Float64Array(0);
  private prev = new Int32Array(0);
  private stamp = new Int32Array(0);
  private done = new Int32Array(0);
  private generation = 0;
  /** (Places waiting to be gone out from, each with the cost it was put there at: one may be in more than once.) */
  private heap: number[] = [];
  private keys: number[] = [];

  constructor(readonly min: Vec3, readonly max: Vec3, readonly agent: Climber) {}

  get size() { return this.p.length; }

  /** Where a place's hips would be. */
  hip(id: number): Vec3 { return add(this.p[id], mul(this.n[id], this.agent.ride)); }

  /** Whether a box overlaps what it covers. */
  overlaps(min: Vec3, max: Vec3) {
    return min[0] <= this.max[0] && max[0] >= this.min[0] && min[1] <= this.max[1] && max[1] >= this.min[1] && min[2] <= this.max[2] && max[2] >= this.min[2];
  }

  /** The rays along one direction: how many across each way, and the first of each. */
  private grid(d: number) {
    const [b, c] = ACROSS[AXIS[d]];
    const b0 = Math.floor(this.min[b] / SPACING), c0 = Math.floor(this.min[c] / SPACING);
    return { b, c, b0, c0, nb: Math.ceil(this.max[b] / SPACING) - b0, nc: Math.ceil(this.max[c] / SPACING) - c0 };
  }

  /** Carry on building with up to `budget` rays. Returns how many were cast. Once it's `ready` it's done. */
  build(ray: Ray, budget: number): number {
    let spent = 0;
    while (!this.ready && spent < budget) {
      if (this.phase === 'cast') spent += this.cast(ray, budget - spent);
      else if (this.phase === 'sift') spent += this.sift(ray, budget - spent);
      else spent += this.link(ray, budget - spent);
    }
    this.rays += spent;
    return spent;
  }

  private cast(ray: Ray, budget: number) {
    let spent = 0;
    for (;;) {
      // (The cursor counts through every ray of every direction in turn.)
      let k = this.cursor, d = 0, g = this.grid(0);
      while (d < DIRS.length && k >= g.nb * g.nc) { k -= g.nb * g.nc; if (++d < DIRS.length) g = this.grid(d); }
      if (d >= DIRS.length) { this.phase = 'sift'; this.cursor = 0; return spent; }
      if (spent >= budget) return spent;
      const i = Math.floor(k / g.nc), j = k % g.nc, a = AXIS[d], dir = DIRS[d], from: Vec3 = [0, 0, 0];
      from[g.b] = (g.b0 + i + 0.5) * SPACING; from[g.c] = (g.c0 + j + 0.5) * SPACING;
      from[a] = dir[a] > 0 ? this.min[a] - 1 : this.max[a] + 1;
      const hit = ray(from, dir, this.max[a] - this.min[a] + 2);
      spent++; this.cursor++;
      if (!hit) continue;
      const { point: p, normal } = hit, n = unit(normal);
      if (p[0] < this.min[0] || p[0] > this.max[0] || p[1] < this.min[1] || p[1] > this.max[1] || p[2] < this.min[2] || p[2] > this.max[2]) continue;
      if (n[1] < -0.3 || dot(n, dir) > -0.2 || squareOn(n) !== a) continue;
      this.grids[d].set(i * g.nc + j, this.samples.length);
      this.samples.push({ p: [...p], n, dir: d, i, j });
    }
  }

  /** Keep the samples it could stand on. */
  private sift(ray: Ray, budget: number) {
    const { ride, open } = this.agent;
    let spent = 0;
    while (this.cursor < this.samples.length && spent < budget) {
      const s = this.samples[this.cursor++], nc = this.grid(s.dir).nc, grid = this.grids[s.dir];
      // The same face all round: every neighbour on its grid on it, near enough flat.
      const broad = NEAR.every(([di, dj]) => {
        // (Off the end of its row is off the grid, not the far end of the next.)
        if (s.j + dj < 0 || s.j + dj >= nc) return false;
        const o = grid.get((s.i + di) * nc + s.j + dj);
        if (o === undefined) return false;
        const t = this.samples[o];
        return dot(t.n, s.n) > 0.8 && Math.abs(dot(sub(t.p, s.p), s.n)) < 0.5;
      });
      if (!broad) continue;
      // Open air over it: as `shut` in spider.ts.
      const hips = add(s.p, mul(s.n, ride));
      spent++;
      if (ray(hips, s.n, open) && (s.n[1] > 0.95 || (spent++, ray(hips, Y, open)))) continue;
      const id = this.p.length;
      this.p.push(s.p); this.n.push(s.n); this.links.push([]); this.costs.push([]); this.folds.push([]);
      const key = this.key(s.p);
      const cell = this.hash.get(key);
      if (cell) cell.push(id); else this.hash.set(key, [id]);
    }
    if (this.cursor >= this.samples.length) { this.phase = 'link'; this.cursor = 0; this.samples = []; this.grids = []; }
    return spent;
  }

  /** The links from each place to those after it. */
  private link(ray: Ray, budget: number) {
    const { ride, fold, step, speed, cross: slow } = this.agent;
    const cosFold = Math.cos(fold), cosSharp = Math.cos(SHARPEST), reach = 3 * SPACING;
    let spent = 0;
    const clear = (a: Vec3, b: Vec3) => {
      const d = sub(b, a), l = len(d);
      spent++;
      return l < 1e-3 || !ray(a, mul(d, 1 / l), l);
    };
    const join = (i: number, j: number, cost: number, isFold: boolean) => {
      this.links[i].push(j); this.costs[i].push(cost); this.folds[i].push(isFold);
      this.links[j].push(i); this.costs[j].push(cost); this.folds[j].push(isFold);
    };
    while (this.cursor < this.p.length && spent < budget) {
      const i = this.cursor++, pi = this.p[i], ni = this.n[i], hi = this.hip(i);
      for (const j of this.around(pi, reach)) {
        if (j <= i) continue;
        // (Each pair weighed counts for a little: a fiftieth of a ray.)
        spent += 0.02;
        const pj = this.p[j], nj = this.n[j], to = sub(pj, pi), d = len(to), c = dot(ni, nj);
        if (d > reach) continue;
        if (c >= cosFold) {
          // A walk: a neighbour on the same face, a step or less off it.
          if (d > 1.5 * SPACING || Math.abs(dot(to, ni)) > step) continue;
          if (clear(hi, this.hip(j))) join(i, j, d / speed, false);
          continue;
        }
        if (c < cosSharp) continue;
        // A fold: over an edge, each place is under the other's face; into a corner, each is over it.
        const below = dot(to, ni), behind = -dot(to, nj);
        const convex = below < -0.05 && behind < -0.05, concave = below > 0.05 && behind > 0.05;
        if (!convex && !concave) continue;
        // The line the faces meet in, and how far each place is from it across its own face.
        const e = unit(cross(ni, nj)), gi = unit(cross(e, ni)), gj = unit(cross(e, nj));
        const ti = dot(to, nj) / dot(gi, nj), tj = -dot(to, ni) / dot(gj, ni);
        if (!Number.isFinite(ti) || !Number.isFinite(tj)) continue;
        if (Math.abs(ti) > 2.2 * SPACING || Math.abs(tj) > 2.2 * SPACING || Math.abs(dot(to, e)) > 0.75 * SPACING) continue;
        const edge = add(pi, mul(gi, ti)), hj = this.hip(j);
        // Room for its hips on the way: round the outside of an edge, or across the inside of a corner.
        if (convex) {
          const out = add(edge, mul(add(ni, nj), ride));
          if (!clear(hi, out) || !clear(out, hj)) continue;
        } else if (!clear(hi, hj)) continue;
        join(i, j, (Math.abs(ti) + Math.abs(tj)) / slow + FOLD_COST, true);
      }
    }
    if (this.cursor >= this.p.length) {
      this.ready = true;
      const n = this.p.length;
      this.cost = new Float64Array(n); this.prev = new Int32Array(n); this.stamp = new Int32Array(n); this.done = new Int32Array(n);
    }
    return spent;
  }

  private key(p: Vec3, cell = 3 * SPACING) {
    return ((Math.floor(p[0] / cell) + 4096) * 8192 + (Math.floor(p[2] / cell) + 4096)) * 4096 + (Math.floor(p[1] / cell) + 2048);
  }

  /** The places in the cells round a point (cells 3 SPACING across: everything within that, and some further). */
  private *around(p: Vec3, reach: number): Generator<number> {
    const cell = 3 * SPACING, r = Math.ceil(reach / cell);
    const x = Math.floor(p[0] / cell), y = Math.floor(p[1] / cell), z = Math.floor(p[2] / cell);
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= r; c++) {
      const ids = this.hash.get(((x + a + 4096) * 8192 + (z + c + 4096)) * 4096 + (y + b + 2048));
      if (ids) yield* ids;
    }
  }

  /** The nearest place within `reach` of a point on a face facing `up` (-1: none). */
  nearest(at: Vec3, up: Vec3, reach = 2 * SPACING, ok?: (id: number) => boolean): number {
    let best = -1, gap = reach;
    for (const id of this.around(at, reach)) {
      if (dot(this.n[id], up) < 0.9 || (ok && !ok(id))) continue;
      const d = len(sub(this.p[id], at));
      if (d < gap) { gap = d; best = id; }
    }
    return best;
  }

  /** Mark a place off for a while: it failed to get there. */
  avoid(id: number, now: number) { this.avoided.set(id, now + AVOID_FOR); }

  /**
   * Go out from a place by the cheapest ways first, to no more than `limit` seconds, showing `visit` each place
   * as it's reached with what it cost to get to. `visit` returns true to stop there. Returns the route to the
   * last place it was shown, or to `best` once it's set.
   */
  explore(start: number, limit: number, now: number, visit: (id: number, cost: number) => boolean | void): { route: (to: number) => number[] } {
    const gen = ++this.generation, cost = this.cost, prev = this.prev, stamp = this.stamp, done = this.done;
    this.heap.length = this.keys.length = 0;
    for (const [id, until] of this.avoided) if (until <= now) this.avoided.delete(id);
    stamp[start] = gen; cost[start] = 0; prev[start] = -1;
    this.push(start, 0);
    while (this.heap.length) {
      const [id, g] = this.pop();
      if (done[id] === gen || g > cost[id]) continue;
      done[id] = gen;
      if (g > limit) break;
      if (visit(id, g)) break;
      const links = this.links[id], costs = this.costs[id];
      for (let k = 0; k < links.length; k++) {
        const o = links[k], c = g + costs[k] + (this.avoided.has(o) ? AVOID_COST : 0);
        if (stamp[o] === gen && c >= cost[o]) continue;
        stamp[o] = gen; cost[o] = c; prev[o] = id;
        this.push(o, c);
      }
    }
    return {
      route: (to: number) => {
        const out: number[] = [];
        if (stamp[to] !== gen) return out;
        for (let id = to; id >= 0; id = prev[id]) out.push(id);
        return out.reverse();
      },
    };
  }

  private push(id: number, key: number) {
    const heap = this.heap, keys = this.keys;
    let i = heap.length;
    heap.push(id); keys.push(key);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (keys[up] <= key) break;
      heap[i] = heap[up]; keys[i] = keys[up]; i = up;
    }
    heap[i] = id; keys[i] = key;
  }

  private pop(): [number, number] {
    const heap = this.heap, keys = this.keys, first = heap[0], firstKey = keys[0], last = heap.pop()!, lastKey = keys.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= lastKey) break;
        heap[i] = heap[c]; keys[i] = keys[c]; i = c;
      }
      heap[i] = last; keys[i] = lastKey;
    }
    return [first, firstKey];
  }
}
