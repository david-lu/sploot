/**
 * The gunners: figures on the rooftops who shoot at her with lasers. They
 * can't fly, and each keeps to its own roof, but on it they walk about on
 * patrol and run to get a shot. (No renderer in here: who they are and what
 * they do; scene code draws them.)
 *
 * A gunner in range that can't see her runs to the edge of its roof nearest
 * her for a look. One that can stands and takes aim: a thin beam tracks her while the shot
 * charges, so she knows she's being lined up. Then it fires a burst of
 * bolts, each roughly at where she'll be if she holds her course. A bolt takes a
 * second or two to arrive, so turning, diving or pulling up while they're on
 * their way makes them miss: the answer to being aimed at is to move, not
 * to wait. A bolt that finds her knocks her down (in the air she tumbles
 * out of the sky; on her feet she's bowled over), and she comes round as
 * from any crash. They shoot at her wherever she is, in the air or on her
 * feet, but not while she's down.
 *
 * Built to scale, in how many there are and how far the world goes: each
 * step only the gunners in the cells of a grid round her are thought about
 * at all (the rest stand as they were, costing nothing), and sight lines
 * and bolts are tested against only the blocks in the grid cells they pass
 * through.
 */
import type { Block, Vec3, World } from './world';

/** How far (m) a gunner can see and shoot. */
export const GUNNER_RANGE = 280;
/** How long (s) a burst takes to charge, with her in sight the whole time. */
export const AIM_TIME = 0.9;
/** How fast (m/s) a bolt flies, and how long (s) it lasts. */
export const BOLT_SPEED = 168, BOLT_LIFE = 2.2;
/** How near (m) her a bolt has to pass to hit. */
export const HIT_RADIUS = 1.4;
/** A burst: how many bolts, and the time (s) between them. Then the wait (s) before it can start another. */
export const BURST = 4, BURST_GAP = 0.16, RELOAD = 1.5;
/** How far (radians) a bolt can be off the aim: they're not marksmen. */
export const SPREAD = 0.013;
/** Further off they're worse shots: the scatter as much again for every FAR metres, and her speed misjudged by up to MISLEAD of it at SIGHTED metres and beyond (so the lead's off). */
export const FAR = 100, MISLEAD = 0.35, SIGHTED = 200;
/** How high (m) above its feet a gunner's weapon is. */
export const MUZZLE = 1.5;
/** How fast (m/s) they walk on patrol and run to get a shot, and how wide (m) one is. */
export const WALK = 1.4, RUN = 4.6, GIRTH = 0.45;
/** How fast (m/s) one backs away from her on its own roof: slower than she runs, so she can close with it and strike. */
export const BACK_OFF = 2.4;
/** How far (m) in from its roof's edge a gunner keeps. */
const EDGE = 1.2;
/** How many blows a gunner takes before it goes down, how long (s) one staggers it, and how long (s) it stays down. */
export const GUNNER_HP = 3, REEL = 0.7, DOWN = 12;
/** The grid they're kept in (m to a cell): the ones in the cells round her are awake. */
const CELL = GUNNER_RANGE;

export interface Gunner {
  /** Feet, on its roof. */
  pos: Vec3;
  block: Block;
  /** Which way it faces (radians about y; 0 faces +z). */
  yaw: number;
  /** The burst's charge (0-1), and the time (s) until it can start another. */
  aim: number; cool: number;
  /** Whether it has her in sight, and where it's aiming. */
  sees: boolean; at: Vec3;
  /** (Until it looks again, s.) */
  look: number;
  /** How long ago (s) it last fired. */
  since: number;
  /** Where it's walking or running to on its roof (null: standing), how fast it's going (m/s), and how long (s) it'll stand before its next patrol. */
  goal: [number, number] | null; speed: number; wait: number;
  /** The spot it last ran to for a shot. */
  post: [number, number] | null;
  /** Bolts left in the burst it's firing, and the time (s) to the next. */
  burst: number; gap: number;
  /** What it can take (blows), how long (s) it's still reeling from the last one, and how long (s) it's down for (0: on its feet). */
  hp: number; reel: number; down: number;
}
export interface Bolt { pos: Vec3; vel: Vec3; life: number }
/** What they shoot at: where it is, how it's moving, and what it's doing ('crashed': down, and left alone). */
export interface Target { pos: Vec3; vel: Vec3; mode: string }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** A world's blocks by where they are: the ones in each cell of a grid over it. */
interface BlockGrid { cell: number; cells: Map<number, Block[]>; stamp: number; seen: WeakMap<Block, number> }
const GRIDS = new WeakMap<Block[], BlockGrid>();
const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
function gridOf(world: World): BlockGrid {
  let g = GRIDS.get(world.blocks);
  if (g) return g;
  g = { cell: 160, cells: new Map(), stamp: 0, seen: new WeakMap() };
  for (const b of world.blocks) {
    for (let i = Math.floor(b.min[0] / g.cell); i <= Math.floor(b.max[0] / g.cell); i++) for (let j = Math.floor(b.min[2] / g.cell); j <= Math.floor(b.max[2] / g.cell); j++) {
      const k = key(i, j), at = g.cells.get(k);
      if (at) at.push(b); else g.cells.set(k, [b]);
    }
  }
  GRIDS.set(world.blocks, g);
  return g;
}

/** Whether anything's in the way between two points (a block, or the ground). Only the blocks in the grid cells the line passes over are tried. */
export function blocked(world: World, a: Vec3, b: Vec3): boolean {
  // (Where the buildings' own walls are what's solid, it's those that are in the way or aren't: a gunner doesn't
  // see her, and a bolt doesn't pass, through a wall that's there to look at.)
  if (world.solid) return a[1] < (world.bottom ?? 0) || b[1] < (world.bottom ?? 0) || world.solid.blocked(a, b);
  if (a[1] < 0 || b[1] < 0) return true;
  const g = gridOf(world), d = sub(b, a), stamp = ++g.stamp;
  const i0 = Math.floor(Math.min(a[0], b[0]) / g.cell), i1 = Math.floor(Math.max(a[0], b[0]) / g.cell);
  const j0 = Math.floor(Math.min(a[2], b[2]) / g.cell), j1 = Math.floor(Math.max(a[2], b[2]) / g.cell);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const at = g.cells.get(key(i, j));
    if (!at) continue;
    for (const k of at) {
      if (g.seen.get(k) === stamp) continue;
      g.seen.set(k, stamp);
      // (The stretch of the line inside the block's slabs, if any.)
      let t0 = 0, t1 = 1;
      for (let c = 0; c < 3 && t0 <= t1; c++) {
        if (Math.abs(d[c]) < 1e-9) { if (a[c] < k.min[c] || a[c] > k.max[c]) t0 = 2; continue; }
        const u = (k.min[c] - a[c]) / d[c], v = (k.max[c] - a[c]) / d[c];
        t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
      }
      if (t0 <= t1) return true;
    }
  }
  return false;
}

export class Gunners {
  readonly gunners: Gunner[] = [];
  readonly bolts: Bolt[] = [];
  /** The gunners that have been put on top of their buildings (where the buildings' own walls are what's solid). */
  private topped = new WeakSet<Gunner>();
  /** The gunners thought about last step: the ones in the grid cells round her. */
  awake: Gunner[] = [];
  /** Shots fired, and shots that found her. */
  fired = 0; hits = 0;
  private cells = new Map<number, Gunner[]>();
  private seed: number;
  private rnd = () => (this.seed = (this.seed * 16807) % 2147483647) / 2147483647;

  /** One to a rooftop, on buildings tall and broad enough to stand on, spread about the world (not the tower she starts on, or the platforms she lands on). */
  constructor(readonly world: World, count = 150, seed = 23, apart = 60) {
    this.seed = seed;
    const rnd = this.rnd;
    const roofs = world.blocks.filter((b) => {
      if (b.kind === 'platform') return false;
      const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], top = b.max[1];
      if (w < 8 || d < 8 || top < 30) return false;
      // (Nothing built on top of it where the gunner would walk.)
      if (world.blocks.some((o) => o !== b && o.min[1] < top + 3 && o.max[1] > top + 0.1 && o.max[0] > b.min[0] && o.min[0] < b.max[0] && o.max[2] > b.min[2] && o.min[2] < b.max[2])) return false;
      const x = (b.min[0] + b.max[0]) / 2, z = (b.min[2] + b.max[2]) / 2;
      return Math.hypot(x - world.spawn.pos[0], z - world.spawn.pos[2]) > 300;
    });
    // (Shuffled, then taken while they're not on top of each other.)
    for (let i = roofs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [roofs[i], roofs[j]] = [roofs[j], roofs[i]]; }
    for (const b of roofs) {
      if (this.gunners.length >= count) break;
      const pos: Vec3 = [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
      if (this.gunners.some((g) => Math.hypot(g.pos[0] - pos[0], g.pos[2] - pos[2]) < apart)) continue;
      const g: Gunner = { pos, block: b, yaw: rnd() * Math.PI * 2, aim: 0, cool: rnd() * RELOAD, sees: false, at: [pos[0], pos[1] + MUZZLE, pos[2] + 1], look: rnd() * 0.2, since: 99, goal: null, speed: 0, wait: rnd() * 4, post: null, burst: 0, gap: 0, hp: GUNNER_HP, reel: 0, down: 0 };
      this.gunners.push(g);
      // (Filed by its roof's middle: it never leaves the roof, so it never changes cell.)
      const k = key(Math.floor(pos[0] / CELL), Math.floor(pos[2] / CELL)), at = this.cells.get(k);
      if (at) at.push(g); else this.cells.set(k, [g]);
    }
  }

  /** Where a gunner's weapon is. */
  muzzle(g: Gunner): Vec3 { return [g.pos[0], g.pos[1] + MUZZLE, g.pos[2]]; }

  /** The gunners in the grid cells round a point (the only ones that could reach it, or be seen moving from it). */
  near(x: number, z: number): Gunner[] {
    const out: Gunner[] = [], i = Math.floor(x / CELL), j = Math.floor(z / CELL);
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) { const at = this.cells.get(key(a, b)); if (at) for (const g of at) out.push(g); }
    return out;
  }

  /** The nearest point of a gunner's roof to a place (kept in from the edge). */
  private onRoof(g: Gunner, x: number, z: number): [number, number] {
    const b = g.block;
    return [Math.min(b.max[0] - EDGE, Math.max(b.min[0] + EDGE, x)), Math.min(b.max[2] - EDGE, Math.max(b.min[2] + EDGE, z))];
  }

  /**
   * A step of time: they patrol, look, run for a shot, aim and fire, and the
   * bolts fly. Returns the velocity of a bolt that hit her this step (null:
   * none did).
   */
  step(target: Target, dt: number): Vec3 | null {
    const fair = target.mode !== 'crashed';
    const awake = (this.awake = this.near(target.pos[0], target.pos[2]));
    for (const g of awake) {
      g.cool = Math.max(0, g.cool - dt);
      g.since += dt;
      // Where the buildings' own walls are what's solid, it's on top of its building: put there once the walls are
      // in the physics (the highest place on it with level footing), and its feet kept on what's under them after.
      if (this.world.solid) {
        const solid = this.world.solid;
        if (!this.topped.has(g)) {
          const b = g.block, over = b.max[1] + 250, lowest = b.max[1] - 40;
          let best: Vec3 | null = null, score = -Infinity;
          for (let i = 1; i <= 5; i++) for (let j = 1; j <= 5; j++) {
            const x = b.min[0] + ((b.max[0] - b.min[0]) * i) / 6, z = b.min[2] + ((b.max[2] - b.min[2]) * j) / 6;
            const y = solid.floorBelow(x, over, z);
            if (y === null || y < lowest) continue;
            // (Level: what's a stride away each way is at about the same height. A level place beats a higher point.)
            const level = [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([u, v]) => Math.abs((solid.floorBelow(x + u, over, z + v) ?? -1e9) - y) < 0.5);
            const k = y + (level ? 1000 : 0);
            if (k > score) { score = k; best = [x, y, z]; }
          }
          if (best) { g.pos = best; g.goal = null; g.post = null; g.speed = 0; this.topped.add(g); }
        } else {
          const floor = solid.floorBelow(g.pos[0], g.pos[1] + 1.5, g.pos[2]);
          if (floor !== null && Math.abs(floor - g.pos[1]) < 3) g.pos[1] += (floor - g.pos[1]) * Math.min(1, dt * 12);
        }
      }
      // Down, it does nothing till it's up again (whole); reeling from a blow, it can't aim or fire.
      if (g.down > 0) { if ((g.down -= dt) <= 0) { g.down = 0; g.hp = GUNNER_HP; } g.sees = false; g.aim = 0; g.burst = 0; g.goal = null; g.speed = 0; continue; }
      if (g.reel > 0) { g.reel -= dt; g.sees = false; g.aim = 0; g.burst = 0; g.speed = 0; continue; }
      const m = this.muzzle(g), to = sub(target.pos, m), d = len(to);
      const inRange = fair && d <= GUNNER_RANGE;
      // (A look every fifth of a second is plenty.)
      if (inRange) { if ((g.look -= dt) <= 0) { g.look = 0.2; g.sees = !blocked(this.world, m, target.pos); } } else g.sees = false;
      const engaged = inRange && g.sees;

      // Where to be. With her in sight, where it stands (unless she's on its roof and too near: then back to six
      // metres off, if there's roof to back onto). In range but hidden from it: a run to the edge of the roof nearest
      // her, for a look from there (again only when she's moved well round). Otherwise a patrol: a walk to somewhere
      // on the roof, and a wait.
      if (engaged) {
        const here = Math.hypot(target.pos[0] - g.pos[0], target.pos[2] - g.pos[2]) < 5 && Math.abs(target.pos[1] - g.pos[1]) < 4;
        if (here && g.burst === 0) {
          const ax = g.pos[0] - target.pos[0], az = g.pos[2] - target.pos[2], al = Math.hypot(ax, az) || 1;
          const [x, z] = this.onRoof(g, target.pos[0] + (ax / al) * 6, target.pos[2] + (az / al) * 6);
          if (Math.hypot(x - g.pos[0], z - g.pos[2]) > 0.5) { g.goal = [x, z]; g.speed = BACK_OFF; }
        } else if (g.goal && !here) { g.goal = null; g.speed = 0; }
        g.post = null;
      } else if (inRange) {
        const [x, z] = this.onRoof(g, target.pos[0], target.pos[2]);
        if (!g.post || Math.hypot(g.post[0] - x, g.post[1] - z) > 8) { g.post = [x, z]; g.goal = [x, z]; g.speed = RUN; }
      } else {
        g.post = null;
        if (g.goal && g.speed === RUN) g.speed = WALK;
        if (!g.goal && (g.wait -= dt) <= 0) {
          const b = g.block;
          g.goal = [b.min[0] + EDGE + this.rnd() * Math.max(0, b.max[0] - b.min[0] - 2 * EDGE), b.min[2] + EDGE + this.rnd() * Math.max(0, b.max[2] - b.min[2] - 2 * EDGE)];
          g.speed = WALK; g.wait = 2 + this.rnd() * 5;
        }
      }
      // On its feet: toward where it's going, never off the roof.
      if (g.goal) {
        const dx = g.goal[0] - g.pos[0], dz = g.goal[1] - g.pos[2], left = Math.hypot(dx, dz), go = g.speed * dt;
        if (left <= go) { g.pos = [g.goal[0], g.pos[1], g.goal[1]]; g.goal = null; g.speed = 0; }
        else {
          const [x, z] = this.onRoof(g, g.pos[0] + (dx / left) * go, g.pos[2] + (dz / left) * go);
          // (On a ruin's top it keeps to the level it's on: no further that way if a pace on is a drop, a wall or
          // nothing at all.)
          const ahead = this.world.solid ? this.world.solid.floorBelow(g.pos[0] + (dx / left) * 0.8, g.pos[1] + 1.5, g.pos[2] + (dz / left) * 0.8) : g.pos[1];
          if (ahead === null || Math.abs(ahead - g.pos[1]) > 0.7 || (this.world.solid && this.world.solid.touches(g.pos[0] + (dx / left) * 0.8, g.pos[1] + 1.1, g.pos[2] + (dz / left) * 0.8, 0.3))) { g.goal = null; g.speed = 0; g.wait = 1 + this.rnd() * 3; }
          else {
            g.pos = [x, g.pos[1], z];
            g.yaw = Math.atan2(dx, dz);
          }
        }
      } else g.speed = 0;

      // Standing with her in sight: the aim, then the burst.
      const steady = engaged && !g.goal;
      if (!engaged) g.burst = 0;
      if (!steady && g.burst === 0) { g.aim = Math.max(0, g.aim - dt * (engaged ? 0.5 : 2)); continue; }
      g.at = [...target.pos];
      g.yaw = Math.atan2(to[0], to[2]);
      if (g.burst === 0) {
        g.aim = Math.min(1, g.aim + dt / AIM_TIME);
        if (g.aim >= 1 && g.cool <= 0) { g.burst = BURST; g.gap = 0; }
      }
      if (g.burst > 0 && (g.gap -= dt) <= 0) {
        // Each bolt at where she'll be when it gets there, if she holds her course (and a touch off, as a burst is).
        // (From far off, less surely: her speed misjudged, and the scatter wider.)
        const judged = 1 + (this.rnd() - 0.5) * 2 * MISLEAD * Math.min(1, d / SIGHTED);
        let t = d / BOLT_SPEED, lead: Vec3 = to;
        for (let i = 0; i < 3; i++) {
          lead = [to[0] + target.vel[0] * judged * t, to[1] + target.vel[1] * judged * t, to[2] + target.vel[2] * judged * t];
          t = len(lead) / BOLT_SPEED;
        }
        const l = len(lead) || 1, off = SPREAD * (1 + l / FAR) * l;
        const aim: Vec3 = [lead[0] + (this.rnd() - 0.5) * 2 * off, lead[1] + (this.rnd() - 0.5) * 2 * off, lead[2] + (this.rnd() - 0.5) * 2 * off], al = len(aim) || 1;
        this.bolts.push({ pos: m, vel: [(aim[0] / al) * BOLT_SPEED, (aim[1] / al) * BOLT_SPEED, (aim[2] / al) * BOLT_SPEED], life: BOLT_LIFE });
        this.fired++;
        g.since = 0; g.gap = BURST_GAP;
        if (--g.burst === 0) { g.cool = RELOAD; g.aim = 0.3; }
      }
    }
    // The bolts: straight on, until they find her, hit something or fade.
    let hit: Vec3 | null = null;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i], from = b.pos;
      const next: Vec3 = [from[0] + b.vel[0] * dt, from[1] + b.vel[1] * dt, from[2] + b.vel[2] * dt];
      b.life -= dt;
      let gone = b.life <= 0;
      if (fair && !hit) {
        // (How near her it passes this step: she moves too.)
        const rel = sub(from, target.pos), rv: Vec3 = [b.vel[0] - target.vel[0], b.vel[1] - target.vel[1], b.vel[2] - target.vel[2]];
        const vv = rv[0] * rv[0] + rv[1] * rv[1] + rv[2] * rv[2];
        const t = Math.max(0, Math.min(dt, vv > 1e-9 ? -(rel[0] * rv[0] + rel[1] * rv[1] + rel[2] * rv[2]) / vv : 0));
        if (len([rel[0] + rv[0] * t, rel[1] + rv[1] * t, rel[2] + rv[2] * t]) < HIT_RADIUS) { hit = [...b.vel]; this.hits++; gone = true; }
      }
      if (!gone && blocked(this.world, from, next)) gone = true;
      b.pos = next;
      if (gone) this.bolts.splice(i, 1);
    }
    return hit;
  }

  /**
   * A body in the way: whether something of a given width at a point (its
   * middle, `tall` high from `foot`) is inside a gunner, and if so which,
   * and the way out of it (a push across the ground, m).
   */
  touching(pos: Vec3, radius: number, foot: number, tall: number): { gunner: Gunner; push: [number, number] } | null {
    for (const g of this.near(pos[0], pos[2])) {
      if (g.down > 0) continue;
      if (foot > g.pos[1] + 1.9 || foot + tall < g.pos[1]) continue;
      const dx = pos[0] - g.pos[0], dz = pos[2] - g.pos[2], d = Math.hypot(dx, dz), reach = radius + GIRTH;
      if (d >= reach) continue;
      const k = d > 1e-4 ? (reach - d) / d : 0;
      return { gunner: g, push: d > 1e-4 ? [dx * k, dz * k] : [reach, 0] };
    }
    return null;
  }

  /**
   * A blow: struck from `at`, the way `dir` points, reaching `reach` metres.
   * The nearest gunner on its feet in front of it takes it: staggered, and
   * down for a while on the one that's its last. Returns the gunner hit.
   */
  hit(at: Vec3, dir: Vec3, reach: number): Gunner | null {
    let best: Gunner | null = null, near = Infinity;
    for (const g of this.near(at[0], at[2])) {
      if (g.down > 0 || Math.abs(at[1] - (g.pos[1] + 1)) > 1.6) continue;
      const dx = g.pos[0] - at[0], dz = g.pos[2] - at[2], d = Math.hypot(dx, dz);
      if (d > reach + GIRTH || d >= near) continue;
      // (In front of her: within about 70 degrees of where she's facing. Right on top of her counts.)
      if (d > 0.3 && (dx * dir[0] + dz * dir[2]) / d < 0.35) continue;
      best = g; near = d;
    }
    if (!best) return null;
    best.hp--; best.reel = REEL; best.aim = 0; best.burst = 0; best.goal = null;
    best.yaw = Math.atan2(at[0] - best.pos[0], at[2] - best.pos[2]);
    if (best.hp <= 0) { best.down = DOWN; best.reel = 0; }
    return best;
  }
}
