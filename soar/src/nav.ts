/**
 * Where a soldier can go on foot, and how to get there.
 *
 * The world is sampled into cells half a metre across: a cell is a place
 * the body fits, on a floor it can stand on, with floor continuing a stride
 * away on every side. Cells are found by looking straight down through the
 * same collision shapes the player lands on, so rooftop cargo, parapets,
 * stairs and the floors of a ruin all come out of one rule and nothing is
 * marked up by hand.
 *
 * Cells are kept in tiles 16 m on a side and 16 m deep, built a few at a
 * time as a path search asks for them and thrown away when the collision
 * under them changes (a storey streaming in, cargo arriving on a roof).
 *
 * Two kinds of link join cells. A walk joins neighbours whose floors are
 * within a step of each other, which is all a staircase or a ramp is. A
 * leap is a hop along a ballistic arc: up onto a crate, across a gap, or
 * off a ledge to a floor below. Leaps are only looked for where walking
 * stops, in the direction it stops, and each arc is swept with the body
 * before it's offered.
 *
 * A search is A* over both kinds of link, run a few hundred cells at a
 * time so a long or hopeless path never holds up a frame. It returns the
 * best partial path when the goal can't be reached or its tiles aren't
 * built yet. Metres, seconds, y up.
 */
import { crossesBlock, gridOf, key as gridKey } from './blockGrid';
import { GUNNER_HEIGHT, GUNNER_SCALE } from './figureSize';
import type { Block, Solid, Vec3, World } from './world';

/** Metres across a cell, cells across a tile, and metres of height in a tile. */
export const CELL = 0.5, TILE = 32, SLAB = 16;
/** A floor's layer is decided by its height to one of this many to the metre (a power of two, so whole metres stay exact). */
const GRAIN = 1024;
const SIDE = CELL * TILE;
const GRAVITY = 9.81;

/** What a body can do. Radius is expected to be at least a cell. */
export interface NavAgent {
  radius: number; height: number;
  /** Tallest rise it walks over, m. */
  step: number;
  /** Running speed, m/s. */
  speed: number;
  /** Tallest ledge it can leap onto, furthest level gap it can clear, deepest drop it will take and the furthest out it lands from one, m. */
  leapUp: number; leapAcross: number; drop: number; dropAcross: number;
  /** Fastest it can travel across the ground while in the air, m/s. */
  leapSpeed: number;
}

export const SOLDIER: NavAgent = {
  radius: 0.45 * GUNNER_SCALE, height: GUNNER_HEIGHT, step: 0.7, speed: 4.6,
  leapUp: 2.6, leapAcross: 5.5, drop: 12, dropAcross: 9, leapSpeed: 6.5,
};

/** Crouch before a leap, and the pause after landing (plus a little for every metre fallen), s. */
export const LEAP_WINDUP = 0.28, LEAP_LAND = 0.22, LEAP_LAND_PER_METRE = 0.035;
/** A leap counts for more than its time, so a walk of similar length wins. */
const LEAP_WEIGHT = 1.4;

/** What the cells are sampled from. */
export interface NavProbe {
  /** Narrow the next surfaces and fits to a box. False if nothing solid is in it. */
  enter(min: Vec3, max: Vec3): boolean;
  /**
   * Upward faces under a point from top down to bottom, highest first: pairs of height and 1 if level
   * enough to stand on. It may stop once there's too little room left under a face for the body.
   */
  surfaces(x: number, z: number, top: number, bottom: number, out: number[]): void;
  /** Room for the body standing on a floor, from a step above it upward. */
  fits(x: number, floor: number, z: number): boolean;
  /** Nothing in the way of the body moving between two places for its feet, in the air. */
  clear(from: Vec3, to: Vec3): boolean;
  /**
   * Nothing on the line its middle would take between the same two places: a quick look before `clear`. Something
   * on that line is in the way of the whole body too, so an arc is given up on the first such line it meets
   * without sweeping the body along any of it. (Optional: without it every arc is swept.)
   */
  line?(from: Vec3, to: Vec3): boolean;
}

/**
 * A hop from one cell to another. Height follows launch speed `up` under gravity for `time` seconds.
 * `ease` is 1 for a plain hop, which crosses the ground at a steady speed. A climb (2) goes up the face
 * first and over the lip after, as a body hauling itself onto a ledge does.
 */
export interface Leap { from: Vec3; to: Vec3; up: number; time: number; cell: number; ease: number }
export interface RouteStep { pos: Vec3; leap?: Leap }
export interface Route {
  steps: RouteStep[];
  /** Reaches the goal. Otherwise it ends at the nearest place found. */
  complete: boolean;
  /** Some tiles on the way weren't built yet, so a later search may do better. */
  pending: boolean;
  /** Seconds to travel. */
  cost: number;
}

/** Where a leap has got to after t seconds. */
export function leapAt(leap: Leap, t: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const u = Math.max(0, Math.min(1, t / leap.time)), s = u * leap.time, along = leap.ease === 1 ? u : u ** leap.ease;
  out[0] = leap.from[0] + (leap.to[0] - leap.from[0]) * along;
  out[2] = leap.from[2] + (leap.to[2] - leap.from[2]) * along;
  out[1] = u >= 1 ? leap.to[1] : leap.from[1] + leap.up * s - 0.5 * GRAVITY * s * s;
  return out;
}

export const landingTime = (leap: Leap) => LEAP_LAND + LEAP_LAND_PER_METRE * Math.max(0, leap.from[1] - leap.to[1]);

interface Tile {
  i: number; j: number; k: number;
  /** Cells of each column, highest first: start[c] to start[c + 1]. */
  start: Uint16Array;
  y: Float64Array;
  col: Uint16Array;
  leaps: Map<number, Leap[]>;
  /** Cells whose leaps wait on tiles not yet built, and the grid's revision when that was found. */
  unready: Map<number, number>;
  used: number;
}

interface Job { key: number; tile: Tile; row: number; spent: number; flat: number[]; offset: Int32Array; sift: number; ys: number[]; cols: number[]; start: Uint16Array }

export const NONE = -1, UNKNOWN = -2;
const NO_LEAPS: Leap[] = [];
/** Room for every cell of a tile in its id. */
const IDS = 8192;
const tileKey = (i: number, j: number, k: number) => ((i + 1024) * 2048 + (j + 1024)) * 256 + (k + 128);
/** Cardinals first. A diagonal needs both of the cardinals beside it. */
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];
const EMPTY = new Uint16Array(TILE * TILE + 1);

export class NavGrid {
  private tiles = new Map<number, Tile>();
  private wanted = new Map<number, [number, number, number]>();
  private clock = 0;
  /** Stretches of arcs swept with the body so far (the costly part of a search), and looked along first. */
  sweeps = 0; lines = 0;
  /** Goes up whenever a tile is built or thrown away, and whenever one is thrown away. */
  revision = 0; dropped = 0;
  /** Tiles kept before the least recently used are dropped. */
  capacity = 900;
  private scratch: number[] = [];
  private found: number[] = [];
  private heights: number[] = [];
  private job: Job | null = null;

  constructor(readonly probe: NavProbe, readonly agent: NavAgent = SOLDIER) {}

  get tileCount() { return this.tiles.size; }
  get waiting() { return this.wanted.size + (this.job ? 1 : 0); }

  /**
   * Sample up to `rows` more rows of columns for the tiles that have been asked for (a tile is 34).
   * Returns how many tiles were finished. Empty air costs nothing.
   */
  work(rows = 12): number {
    let built = 0, empty = 0;
    while (rows > 0) {
      let job = this.job;
      if (!job) {
        const next = this.wanted.entries().next();
        if (next.done) break;
        const [key, [i, j, k]] = next.value;
        this.wanted.delete(key);
        if (this.tiles.has(key)) continue;
        job = this.begin(key, i, j, k);
        if (!job) { built++; if (++empty >= 64) break; continue; }
        this.job = job;
      }
      const tile = this.scan(job, rows);
      rows -= job.spent;
      if (!tile) break;
      this.job = null;
      this.tiles.set(job.key, tile);
      built++;
    }
    if (built) {
      this.revision++;
      if (this.tiles.size > this.capacity) this.trim();
    }
    return built;
  }

  /** Ask for every tile touching a box, ahead of anyone needing it. The grid is otherwise only sampled where a soldier has looked. */
  request(min: Vec3, max: Vec3) {
    for (let k = Math.floor(min[1] / SLAB); k <= Math.floor(max[1] / SLAB); k++)
      for (let j = Math.floor(min[2] / SIDE); j <= Math.floor(max[2] / SIDE); j++)
        for (let i = Math.floor(min[0] / SIDE); i <= Math.floor(max[0] / SIDE); i++) this.tile(i, j, k, true);
  }

  /** Build everything asked for, and whatever that turns out to need. For tests and loading screens. */
  settle() {
    while (this.wanted.size || this.job) this.work(1e6);
  }

  private trim() {
    const old = [...this.tiles].sort((a, b) => a[1].used - b[1].used).slice(0, this.tiles.size - Math.floor(this.capacity * 0.8));
    for (const [key, t] of old) this.drop(key, t);
  }

  /** The collision in a box has changed: forget what was sampled from it. */
  invalidate(min: Vec3, max: Vec3) {
    const { radius, height, step } = this.agent;
    const i0 = Math.floor((min[0] - radius - CELL) / SIDE), i1 = Math.floor((max[0] + radius + CELL) / SIDE);
    const j0 = Math.floor((min[2] - radius - CELL) / SIDE), j1 = Math.floor((max[2] + radius + CELL) / SIDE);
    const k0 = Math.floor((min[1] - height) / SLAB), k1 = Math.floor((max[1] + step) / SLAB);
    // Start a half-sampled tile again.
    const job = this.job?.tile;
    if (job && job.i >= i0 && job.i <= i1 && job.j >= j0 && job.j <= j1 && job.k >= k0 && job.k <= k1) {
      this.wanted.set(this.job!.key, [job.i, job.j, job.k]);
      this.job = null;
    }
    // Usually far more tiles in the box than there are tiles at all.
    if ((i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1) > this.tiles.size) {
      for (const [key, t] of this.tiles) if (t.i >= i0 && t.i <= i1 && t.j >= j0 && t.j <= j1 && t.k >= k0 && t.k <= k1) this.drop(key, t);
    } else {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
        const key = tileKey(i, j, k), t = this.tiles.get(key);
        if (t) this.drop(key, t);
      }
    }
  }

  clear() {
    if (!this.tiles.size && !this.wanted.size && !this.job) return;
    this.tiles.clear();
    this.wanted.clear();
    this.job = null;
    this.revision++; this.dropped++;
  }

  private drop(key: number, t: Tile) {
    this.tiles.delete(key);
    this.revision++; this.dropped++;
    // A leap cached next door may land here, or have been blocked by what was here.
    const reach = Math.ceil((this.agent.dropAcross + SIDE) / SIDE), deep = Math.ceil(this.agent.drop / SLAB);
    for (const o of this.tiles.values()) {
      if (o.leaps.size && Math.abs(o.i - t.i) <= reach && Math.abs(o.j - t.j) <= reach && Math.abs(o.k - t.k) <= deep) o.leaps.clear();
    }
  }

  private tile(i: number, j: number, k: number, ask: boolean): Tile | undefined {
    const key = tileKey(i, j, k), t = this.tiles.get(key);
    if (t) { t.used = ++this.clock; return t; }
    if (ask && !this.wanted.has(key)) this.wanted.set(key, [i, j, k]);
    return undefined;
  }

  /** Start on a tile. Null if there's nothing solid in it: it's stored empty at once. */
  private begin(key: number, i: number, j: number, k: number): Job | null {
    const { step, height } = this.agent;
    const x0 = i * SIDE, z0 = j * SIDE, y0 = k * SLAB, top = y0 + SLAB + height, bottom = y0 - step - 0.05;
    const tile: Tile = { i, j, k, start: EMPTY, y: new Float64Array(0), col: new Uint16Array(0), leaps: new Map(), unready: new Map(), used: ++this.clock };
    const W = TILE + 2;
    if (!this.probe.enter([x0 - CELL, bottom, z0 - CELL], [x0 + SIDE + CELL, top, z0 + SIDE + CELL])) {
      this.tiles.set(key, tile);
      return null;
    }
    return { key, tile, row: 0, spent: 0, flat: [], offset: new Int32Array(W * W + 1), sift: 0, ys: [], cols: [], start: new Uint16Array(TILE * TILE + 1) };
  }

  /** Carry on with a tile for a few rows. Returns it once every column has been sampled and sifted. */
  private scan(job: Job, rows: number): Tile | null {
    const { step, height } = this.agent, probe = this.probe, { tile, flat, offset } = job;
    const x0 = tile.i * SIDE, z0 = tile.j * SIDE, y0 = tile.k * SLAB, y1 = y0 + SLAB;
    const top = y1 + height, bottom = y0 - step - 0.05;
    // Every column, with one more all round for the footing check at the tile's edge.
    const W = TILE + 2, one = this.scratch, end = Math.min(W, job.row + rows);
    job.spent = end - job.row;
    // Another tile may have been sampled since this one's last rows.
    probe.enter([x0 - CELL, bottom, z0 - CELL], [x0 + SIDE + CELL, top, z0 + SIDE + CELL]);
    for (let r = job.row; r < end; r++) for (let cx = -1; cx <= TILE; cx++) {
      one.length = 0;
      probe.surfaces(x0 + (cx + 0.5) * CELL, z0 + (r - 0.5) * CELL, top, bottom, one);
      for (const v of one) flat.push(v);
      offset[r * W + cx + 2] = flat.length;
    }
    job.row = end;
    if (end < W) return null;
    const near = (c: number, y: number) => {
      for (let s = offset[c]; s < offset[c + 1]; s += 2) if (Math.abs(flat[s] - y) <= step) return true;
      return false;
    };
    // Then sift the floors, a few rows at a time as well: each needs the body fitted to it.
    const { start, ys, cols } = job, last = Math.min(TILE, job.sift + Math.max(1, rows - job.spent));
    job.spent += last - job.sift;
    for (let cz = job.sift; cz < last; cz++) for (let cx = 0; cx < TILE; cx++) {
      const c = (cz + 1) * W + cx + 1;
      for (let s = offset[c]; s < offset[c + 1]; s += 2) {
        // Which layer a floor belongs to goes by its height to the millimetre. The physics reports the same
        // floor a hair differently from one ray to the next, and one right on the seam between two layers must
        // fall in one of them, not in neither.
        const y = flat[s], level = Math.round(y * GRAIN) / GRAIN;
        if (level < y0 || level >= y1 || !flat[s + 1]) continue;
        // Headroom under whatever is over this column.
        if (s > offset[c] && flat[s - 2] - y < height) continue;
        // Floor a stride away on every side, or it's a ledge, a rail or a beam.
        if (!near(c - 1, y) || !near(c + 1, y) || !near(c - W, y) || !near(c + W, y)) continue;
        if (!probe.fits(x0 + (cx + 0.5) * CELL, y, z0 + (cz + 0.5) * CELL)) continue;
        ys.push(y); cols.push(cz * TILE + cx);
      }
      start[cz * TILE + cx + 1] = ys.length;
    }
    job.sift = last;
    if (last < TILE) return null;
    if (ys.length >= IDS) throw new Error('Too many floors in one nav tile');
    tile.start = start; tile.y = Float64Array.from(ys); tile.col = Uint16Array.from(cols);
    return tile;
  }

  /** The cell in a column of cells (counted from the world's origin) nearest a height, within reach of it. */
  private cellIn(gx: number, gz: number, y: number, up: number, down: number, ask: boolean): number {
    const i = Math.floor(gx / TILE), j = Math.floor(gz / TILE), c = (gz - j * TILE) * TILE + (gx - i * TILE);
    let best = NONE, gap = Infinity, unknown = false;
    for (let k = Math.floor((y - down) / SLAB), k1 = Math.floor((y + up) / SLAB); k <= k1; k++) {
      const t = this.tile(i, j, k, ask);
      if (!t) { unknown = true; continue; }
      for (let s = t.start[c]; s < t.start[c + 1]; s++) {
        const d = t.y[s] - y;
        if (d > up || d < -down || Math.abs(d) >= gap) continue;
        gap = Math.abs(d);
        best = tileKey(i, j, k) * IDS + s;
      }
    }
    return best === NONE && unknown ? UNKNOWN : best;
  }

  /** Every cell of a column between two heights, highest first. False if a tile it needs isn't built. */
  private column(gx: number, gz: number, bottom: number, top: number, out: number[]): boolean {
    const i = Math.floor(gx / TILE), j = Math.floor(gz / TILE), c = (gz - j * TILE) * TILE + (gx - i * TILE);
    let known = true;
    for (let k = Math.floor(top / SLAB), k0 = Math.floor(bottom / SLAB); k >= k0; k--) {
      const t = this.tile(i, j, k, true);
      if (!t) { known = false; continue; }
      for (let s = t.start[c]; s < t.start[c + 1]; s++) if (t.y[s] <= top && t.y[s] >= bottom) out.push(tileKey(i, j, k) * IDS + s);
    }
    return known;
  }

  /** A cell's place: the middle of its column, on its floor. */
  pos(id: number, out: Vec3 = [0, 0, 0]): Vec3 {
    const t = this.tiles.get(Math.floor(id / IDS))!, s = id % IDS, c = t.col[s];
    out[0] = (t.i * TILE + c % TILE + 0.5) * CELL;
    out[1] = t.y[s];
    out[2] = (t.j * TILE + Math.floor(c / TILE) + 0.5) * CELL;
    return out;
  }

  has(id: number) {
    const t = this.tiles.get(Math.floor(id / IDS));
    return !!t && id % IDS < t.y.length;
  }

  /** The cell under a point: NONE if there isn't one, UNKNOWN if its tile hasn't been built (it's asked for). */
  at(x: number, y: number, z: number, up = this.agent.step, down = this.agent.step, ask = true): number {
    return this.cellIn(Math.floor(x / CELL), Math.floor(z / CELL), y, up, down, ask);
  }

  /** The cell nearest a point, within `reach` metres across and `tall` metres up or down. */
  nearest(x: number, y: number, z: number, reach = 1.5, tall = this.agent.step, ask = true): number {
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL), r = Math.ceil(reach / CELL);
    let best = NONE, gap = Infinity, unknown = false;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const px = (gx + dx + 0.5) * CELL - x, pz = (gz + dz + 0.5) * CELL - z, flat = Math.hypot(px, pz);
      if (flat > reach + CELL / 2 || flat >= gap) continue;
      const id = this.cellIn(gx + dx, gz + dz, y, tall, tall, ask);
      if (id === UNKNOWN) unknown = true;
      if (id < 0) continue;
      const d = Math.hypot(flat, this.tiles.get(Math.floor(id / IDS))!.y[id % IDS] - y);
      if (d < gap) { gap = d; best = id; }
    }
    return best === NONE && unknown ? UNKNOWN : best;
  }

  /** The highest cell at or under a height, near a point: where something that stepped off there would come down. */
  below(x: number, y: number, z: number, depth = this.agent.drop, reach = 2.5): number {
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL), r = Math.ceil(reach / CELL), ids = this.found;
    let best = NONE, score = Infinity, unknown = false;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const flat = Math.hypot((gx + dx + 0.5) * CELL - x, (gz + dz + 0.5) * CELL - z);
      if (flat > reach) continue;
      ids.length = 0;
      if (!this.column(gx + dx, gz + dz, y - depth, y + this.agent.step, ids)) unknown = true;
      if (!ids.length) continue;
      // Nearest across first. A metre down counts for a fifth of a metre along.
      const k = flat + 0.2 * (y - this.tiles.get(Math.floor(ids[0] / IDS))!.y[ids[0] % IDS]);
      if (k < score) { score = k; best = ids[0]; }
    }
    return best === NONE && unknown ? UNKNOWN : best;
  }

  /** The cell a stride away in one of eight directions, if it can be walked to. */
  neighbour(id: number, d: number, ask = true): number {
    const t = this.tiles.get(Math.floor(id / IDS))!, s = id % IDS, c = t.col[s];
    const gx = t.i * TILE + c % TILE, gz = t.j * TILE + Math.floor(c / TILE), y = t.y[s], step = this.agent.step;
    const [dx, dz] = DIRS[d];
    if (d < 4) return this.cellIn(gx + dx, gz + dz, y, step, step, ask);
    // No cutting a corner past something only one side clears.
    const a = this.cellIn(gx + dx, gz, y, step, step, ask), b = this.cellIn(gx, gz + dz, y, step, step, ask);
    if (a === NONE || b === NONE) return NONE;
    if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN;
    return this.cellIn(gx + dx, gz + dz, y, step, step, ask);
  }

  /**
   * Whether the body can walk straight from one place to another. The line and one each side of it
   * must stay on cells, each within a step of the last.
   */
  walkable(from: Vec3, to: Vec3, ask = true): boolean | undefined {
    const dx = to[0] - from[0], dz = to[2] - from[2], d = Math.hypot(dx, dz), step = this.agent.step;
    const n = Math.max(1, Math.ceil(d / (CELL / 2))), w = Math.min(0.25, this.agent.radius / 2);
    const sx = d > 1e-6 ? -dz / d * w : 0, sz = d > 1e-6 ? dx / d * w : 0;
    const floor = this.heights;
    floor.length = 0;
    let y = from[1];
    for (let k = 0; k <= n; k++) {
      const u = k / n, id = this.at(from[0] + dx * u, y, from[2] + dz * u, step, step, ask);
      if (id === UNKNOWN) return undefined;
      if (id === NONE) return false;
      floor.push(y = this.tiles.get(Math.floor(id / IDS))!.y[id % IDS]);
    }
    if (Math.abs(y - to[1]) > step) return false;
    // The two ends are where it stands now and where it was told to go: only the middle keeps a margin.
    for (let k = 0; k <= n; k++) {
      const u = k / n, along = u * d;
      if (along <= 2 * CELL || d - along <= 2 * CELL) continue;
      for (const side of [1, -1]) {
        const id = this.at(from[0] + dx * u + sx * side, floor[k], from[2] + dz * u + sz * side, step, step, ask);
        if (id === UNKNOWN) return undefined;
        if (id === NONE) return false;
      }
    }
    return true;
  }

  /**
   * The hops out of a cell, in the directions it can't be walked out of: the nearest landing no lower
   * than it and the nearest below it, each way. Null if tiles they'd land in aren't built yet.
   */
  leaps(id: number): Leap[] | null {
    const t = this.tiles.get(Math.floor(id / IDS))!, s = id % IDS;
    const cached = t.leaps.get(s);
    if (cached) return cached;
    // Nothing has been built since it last came up short.
    if (t.unready.get(s) === this.revision) return null;
    // (One that only walks has none to look for.)
    if (!this.agent.leapAcross && !this.agent.dropAcross) return NO_LEAPS;
    const a = this.agent, c = t.col[s], gx = t.i * TILE + c % TILE, gz = t.j * TILE + Math.floor(c / TILE), y = t.y[s];
    const ids = this.found, open: number[] = [];
    let known = true;
    // Ask for every tile a landing could be in before sweeping a single arc: the sweeps are the cost.
    for (let d = 0; d < 8; d++) {
      const walk = this.neighbour(id, d);
      if (walk !== NONE) { if (walk === UNKNOWN) known = false; continue; }
      open.push(d);
      const [dx, dz] = DIRS[d], unit = CELL * Math.hypot(dx, dz);
      for (let n = 1; n * unit <= a.dropAcross; n += TILE / 4) {
        ids.length = 0;
        if (!this.column(gx + n * dx, gz + n * dz, y - a.drop, y + a.leapUp, ids)) known = false;
      }
      ids.length = 0;
      if (!this.column(gx + Math.floor(a.dropAcross / unit) * dx, gz + Math.floor(a.dropAcross / unit) * dz, y - a.drop, y + a.leapUp, ids)) known = false;
    }
    if (!known) { t.unready.set(s, this.revision); return null; }
    const from = this.pos(id), out: Leap[] = [];
    for (const d of open) {
      const [dx, dz] = DIRS[d], unit = CELL * Math.hypot(dx, dz);
      let up = false, down = false, triedUp = 0, triedDown = 0;
      for (let n = 1; n * unit <= a.dropAcross && !(up && down) && (triedUp < 4 || triedDown < 4); n++) {
        const dist = n * unit;
        ids.length = 0;
        this.column(gx + n * dx, gz + n * dz, y - a.drop, y + a.leapUp, ids);
        for (const cell of ids) {
          const to = this.pos(cell), dy = to[1] - y, level = dy > -a.step;
          if (level ? up || triedUp >= 4 || dist > a.leapAcross : down || triedDown >= 4) continue;
          // A stride or two at the same height is a walk round, not a hop.
          if (Math.abs(dy) <= a.step && dist < 1.25) continue;
          // Far enough out to have fallen that far.
          if (!level && dist > a.leapSpeed * (0.6 + Math.sqrt(2 * -dy / GRAVITY))) continue;
          const leap = this.arc(from, to, cell);
          if (leap) { out.push(leap); if (level) up = true; else down = true; }
          else if (level) triedUp++; else triedDown++;
        }
      }
    }
    t.unready.delete(s);
    t.leaps.set(s, out);
    return out;
  }

  /**
   * A hop between two floors that the body clears: a low one first, then a higher one, and for a ledge
   * above it the same two as climbs.
   */
  private arc(from: Vec3, to: Vec3, cell: number): Leap | null {
    const a = this.agent, dx = to[0] - from[0], dz = to[2] - from[2], d = Math.hypot(dx, dz);
    const high = Math.max(from[1], to[1]), most = from[1] + a.leapUp + 0.6;
    for (const ease of to[1] - from[1] > a.step ? [1, 2] : [1]) for (const rise of [0.45, 1.2]) {
      let apex = high + rise, time = 0;
      // Stay up long enough to cover the ground.
      for (;;) {
        if (apex > most + 1e-6) { time = 0; break; }
        time = Math.sqrt(2 * (apex - from[1]) / GRAVITY) + Math.sqrt(2 * (apex - to[1]) / GRAVITY);
        if (d / time <= a.leapSpeed) break;
        apex += 0.3;
      }
      if (!time) continue;
      const leap: Leap = { from, to, up: Math.sqrt(2 * GRAVITY * (apex - from[1])), time, cell, ease };
      const n = Math.max(4, Math.ceil(time * 7)), points: Vec3[] = [from];
      for (let k = 1; k <= n; k++) points.push(k === n ? to : leapAt(leap, time * k / n));
      // The whole arc by its middle first (a ray a stretch): only an arc clear all the way along that is swept with the body.
      let ok = true;
      if (this.probe.line) for (let k = 1; k <= n && ok; k++) { this.lines++; ok = this.probe.line(points[k - 1], points[k]); }
      for (let k = 1; k <= n && ok; k++) { this.sweeps++; ok = this.probe.clear(points[k - 1], points[k]); }
      if (ok) return leap;
    }
    return null;
  }

  /**
   * Start looking for a way from one place to another. Null if there's no cell to start from or aim for. `leaping`
   * false: on foot only, which is far quicker to look for (the leaps out of a cell are what's costly to find).
   */
  search(from: Vec3, to: Vec3, reach = 2, limit = 6000, leaping = true): Search | null | undefined {
    const a = this.agent;
    let start = this.at(from[0], from[1], from[2], a.step, a.step);
    if (start === NONE) start = this.nearest(from[0], from[1], from[2], 1.5);
    const goal = this.nearest(to[0], to[1], to[2], reach, Math.max(a.step, 1.2));
    if (start === UNKNOWN || goal === UNKNOWN) return undefined;
    if (start === NONE || goal === NONE) return null;
    return new Search(this, start, goal, from, to, limit, leaping);
  }

  /** Cells and cached leaps near a point, for drawing. */
  *cellsNear(at: Vec3, reach: number): Generator<Vec3> {
    const p: Vec3 = [0, 0, 0];
    for (const [key, t] of this.tiles) {
      if (Math.abs((t.i + 0.5) * SIDE - at[0]) > reach + SIDE || Math.abs((t.j + 0.5) * SIDE - at[2]) > reach + SIDE || Math.abs((t.k + 0.5) * SLAB - at[1]) > reach + SLAB) continue;
      for (let s = 0; s < t.y.length; s++) yield this.pos(key * IDS + s, p);
    }
  }
  *leapsNear(at: Vec3, reach: number): Generator<Leap> {
    for (const t of this.tiles.values()) {
      if (Math.abs((t.i + 0.5) * SIDE - at[0]) > reach + SIDE || Math.abs((t.j + 0.5) * SIDE - at[2]) > reach + SIDE) continue;
      for (const list of t.leaps.values()) yield* list;
    }
  }
}

interface Node { id: number; x: number; y: number; z: number; g: number; f: number; h: number; parent: Node | null; leap: Leap | null; closed: boolean; at: number }

/** One path search, run a little at a time. */
export class Search {
  route: Route | null = null;
  done = false;
  private nodes = new Map<number, Node>();
  private heap: Node[] = [];
  private best: Node;
  private pending = false;
  private expanded = 0;
  private readonly box: [number, number, number, number, number, number];
  private p: Vec3 = [0, 0, 0];
  private readonly goalPos: Vec3;

  constructor(private nav: NavGrid, start: number, private goal: number, private from: Vec3, private to: Vec3, private limit: number, private leaping = true) {
    const a = nav.agent, g = nav.pos(goal);
    this.goalPos = g;
    // Stay near the line between the two, with room to go round a building's worth of obstacle.
    const m = 28;
    this.box = [Math.min(from[0], g[0]) - m, Math.max(from[0], g[0]) + m, Math.min(from[1], g[1]) - a.drop, Math.max(from[1], g[1]) + 8,
      Math.min(from[2], g[2]) - m, Math.max(from[2], g[2]) + m];
    this.best = this.open(start, null, null, 0);
  }

  private open(id: number, parent: Node | null, leap: Leap | null, g: number): Node {
    const [x, y, z] = this.nav.pos(id, this.p), t = this.goalPos, a = this.nav.agent;
    // Falling is quick and climbing isn't: a goal overhead is further than one underfoot.
    const rise = t[1] - y, h = (Math.hypot(t[0] - x, t[2] - z) + (rise > 0 ? 2 * rise : -0.2 * rise)) / a.speed;
    const node: Node = { id, x, y, z, g, h, f: g + 1.15 * h, parent, leap, closed: false, at: -1 };
    this.nodes.set(id, node);
    this.push(node);
    return node;
  }

  private push(n: Node) {
    const heap = this.heap;
    let i = heap.length;
    heap.push(n);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (heap[up].f <= n.f) break;
      heap[i] = heap[up]; heap[i].at = i;
      i = up;
    }
    heap[i] = n; n.at = i;
  }

  private pop(): Node {
    const heap = this.heap, first = heap[0], last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++;
        if (heap[c].f >= last.f) break;
        heap[i] = heap[c]; heap[i].at = i;
        i = c;
      }
      heap[i] = last; last.at = i;
    }
    return first;
  }

  private relax(id: number, parent: Node, leap: Leap | null, cost: number) {
    const g = parent.g + cost, seen = this.nodes.get(id);
    if (!seen) {
      const [x, y, z] = this.nav.pos(id, this.p), b = this.box;
      if (x < b[0] || x > b[1] || y < b[2] || y > b[3] || z < b[4] || z > b[5]) return;
      this.open(id, parent, leap, g);
    } else if (!seen.closed && g < seen.g - 1e-9) {
      seen.g = g; seen.f = g + 1.15 * seen.h; seen.parent = parent; seen.leap = leap;
      // Sift up from where it sits.
      const heap = this.heap;
      let i = seen.at;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heap[up].f <= seen.f) break;
        heap[i] = heap[up]; heap[i].at = i;
        i = up;
      }
      heap[i] = seen; seen.at = i;
    }
  }

  /** Look at up to `count` more cells, an arc swept with the body counting as eight. True once there's a route (or none). */
  run(count: number): boolean {
    const nav = this.nav, a = nav.agent;
    while (!this.done && count-- > 0) {
      const swept = nav.sweeps;
      if (!this.heap.length || this.expanded >= this.limit) { this.finish(this.best, false); break; }
      const n = this.pop();
      // A tile thrown away mid-search takes its cells with it.
      if (!nav.has(n.id)) { this.pending = true; continue; }
      n.closed = true;
      this.expanded++;
      if (n.id === this.goal) { this.finish(n, true); break; }
      if (n.h < this.best.h) this.best = n;
      let blocked = false;
      for (let d = 0; d < 8; d++) {
        const o = nav.neighbour(n.id, d);
        if (o === UNKNOWN) this.pending = true;
        else if (o === NONE) blocked = true;
        else {
          const p = nav.pos(o, this.p);
          this.relax(o, n, null, Math.hypot(p[0] - n.x, p[1] - n.y, p[2] - n.z) / a.speed);
        }
      }
      if (!blocked || !this.leaping) continue;
      const leaps = nav.leaps(n.id);
      count -= 8 * (nav.sweeps - swept);
      if (!leaps) { this.pending = true; continue; }
      for (const leap of leaps) {
        if (nav.has(leap.cell)) this.relax(leap.cell, n, leap, LEAP_WEIGHT * (LEAP_WINDUP + leap.time + landingTime(leap)));
      }
    }
    return this.done;
  }

  private finish(end: Node, complete: boolean) {
    const nav = this.nav, chain: Node[] = [];
    for (let n: Node | null = end; n; n = n.parent) chain.push(n);
    chain.reverse();
    const steps: RouteStep[] = [];
    // Pull each walked stretch straight, from where it actually stands.
    let anchor: Vec3 = this.from, last: Vec3 | null = null;
    const corner = (p: Vec3) => { steps.push({ pos: p }); anchor = p; last = null; };
    for (let i = 1; i < chain.length; i++) {
      const n = chain[i], p: Vec3 = [n.x, n.y, n.z];
      if (n.leap) {
        // Leave from the middle of the cell the arc was swept from.
        corner(n.leap.from);
        steps.push({ pos: n.leap.to, leap: n.leap });
        anchor = n.leap.to; last = null;
        continue;
      }
      if (last && nav.walkable(anchor, p, false) !== true) corner(last);
      last = p;
    }
    if (complete) {
      const end: Vec3 = last ?? anchor;
      // Finish on the very spot asked for when it's a clear walk from the last cell.
      const under = Math.abs(this.to[1] - end[1]) <= nav.agent.step ? nav.at(this.to[0], end[1], this.to[2], undefined, undefined, false) : NONE;
      const exact = under >= 0;
      const stop: Vec3 = exact ? [this.to[0], nav.pos(under)[1], this.to[2]] : end;
      if (last && nav.walkable(anchor, stop, false) !== true) corner(last);
      if (last || exact) steps.push({ pos: stop });
    } else if (last) steps.push({ pos: last });
    this.route = { steps, complete, pending: this.pending, cost: end.g };
    this.done = true;
    this.nodes.clear();
    this.heap.length = 0;
  }
}

/** Sample a world of plain blocks, with ground at y = 0 unless it has a bottom. */
export function blockProbe(world: World, agent: NavAgent = SOLDIER): NavProbe {
  let local: Block[] = [];
  const ground = world.bottom === undefined;
  const lift = 0.3, tucked = agent.height * 0.75, slim = agent.radius * 0.9;
  return {
    enter(min, max) {
      const g = gridOf(world), seen = new Set<Block>();
      local = [];
      for (let i = Math.floor(min[0] / g.cell); i <= Math.floor(max[0] / g.cell); i++) for (let j = Math.floor(min[2] / g.cell); j <= Math.floor(max[2] / g.cell); j++) {
        for (const b of g.cells.get(gridKey(i, j)) ?? []) {
          if (seen.has(b) || b.max[0] < min[0] || b.min[0] > max[0] || b.max[2] < min[2] || b.min[2] > max[2] || b.max[1] < min[1] || b.min[1] > max[1]) continue;
          seen.add(b); local.push(b);
        }
      }
      return local.length > 0 || (ground && min[1] <= 0 && max[1] >= 0);
    },
    surfaces(x, z, top, bottom, out) {
      for (const b of local) {
        if (x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2] || b.max[1] > top || b.max[1] < bottom) continue;
        out.push(b.max[1], 1);
      }
      if (ground && top >= 0 && bottom <= 0 && !local.some(b => x >= b.min[0] && x <= b.max[0] && z >= b.min[2] && z <= b.max[2] && b.min[1] <= 0 && b.max[1] >= 0)) out.push(0, 1);
      // Highest first: a handful at most.
      for (let i = 2; i < out.length; i += 2) for (let j = i; j > 0 && out[j] > out[j - 2]; j -= 2) {
        [out[j], out[j - 2]] = [out[j - 2], out[j]];
        [out[j + 1], out[j - 1]] = [out[j - 1], out[j + 1]];
      }
    },
    fits(x, floor, z) {
      const p: Vec3 = [x, floor + agent.step, z];
      return !crossesBlock(world, p, p, agent.radius, agent.height - agent.step);
    },
    clear(from, to) {
      const a: Vec3 = [from[0], from[1] + lift, from[2]], b: Vec3 = [to[0], to[1] + lift, to[2]];
      if (ground && (a[1] < 0 || b[1] < 0)) return false;
      return !crossesBlock(world, a, b, slim, tucked);
    },
  };
}

/** Sample the physics world: the buildings' own walls and whatever stands on their roofs. */
export function solidProbe(solid: Solid, agent: NavAgent = SOLDIER): NavProbe {
  if (!solid.surfaces || !solid.anythingIn || !solid.roomFor) throw new Error('This solid cannot be sampled for navigation');
  const lift = 0.3, tucked = agent.height * 0.75, slim = agent.radius * 0.9;
  return {
    enter: (min, max) => solid.anythingIn!(min, max),
    surfaces: (x, z, top, bottom, out) => solid.surfaces!(x, z, top, bottom, out, agent.height),
    fits: (x, floor, z) => solid.roomFor!(x, floor + agent.step + 0.02, z, agent.height - agent.step, agent.radius),
    clear(from, to) {
      const y = lift + tucked / 2;
      return !solid.sweep([from[0], from[1] + y, from[2]], [to[0], to[1] + y, to[2]], slim, tucked);
    },
    line(from, to) {
      const y = lift + tucked / 2;
      return !solid.blocked([from[0], from[1] + y, from[2]], [to[0], to[1] + y, to[2]]);
    },
  };
}
