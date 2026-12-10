/**
 * The gunners: figures standing on the rooftops who shoot at her with
 * lasers. They can't fly, or leave their roofs. (No renderer in here: who
 * they are and what they do; scene code draws them.)
 *
 * A gunner who can see her in range takes aim: a thin beam tracks her while
 * the shot charges, so she knows she's being lined up. Then it fires a bolt
 * at where she'll be if she holds her course. A bolt takes a second or so
 * to arrive, so turning, diving or pulling up while it's on its way makes
 * it miss: the answer to being aimed at is to fly, not to hide. A bolt that
 * finds her knocks her out of the sky (she tumbles, and comes round as from
 * any crash). They leave her alone on her feet, and while she's tumbling.
 */
import type { Block, Vec3, World } from './world';

/** How far (m) a gunner can see and shoot. */
export const GUNNER_RANGE = 420;
/** How long (s) a shot takes to charge, with her in sight the whole time. */
export const AIM_TIME = 1.3;
/** How fast (m/s) a bolt flies, and how long (s) it lasts. */
export const BOLT_SPEED = 240, BOLT_LIFE = 2.4;
/** How near (m) her a bolt has to pass to hit. */
export const HIT_RADIUS = 1.4;
/** Between shots (s), at least. */
const RELOAD = 2.4;
/** How high (m) above the roof a gunner's weapon is. */
export const MUZZLE = 1.5;

export interface Gunner {
  /** Feet, on the roof. */
  pos: Vec3;
  block: Block;
  /** Which way it faces (radians about y; 0 faces +z). */
  yaw: number;
  /** The shot's charge (0-1), and the time (s) until it can fire again. */
  aim: number; cool: number;
  /** Whether it has her in sight, and where it's aiming. */
  sees: boolean; at: Vec3;
  /** (Until it looks again, s.) */
  look: number;
  /** How long ago (s) it last fired. */
  since: number;
}
export interface Bolt { pos: Vec3; vel: Vec3; life: number }
/** What they shoot at. */
export interface Target { pos: Vec3; vel: Vec3; mode: string }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** Whether anything's in the way between two points (a block, or the ground). */
export function blocked(world: World, a: Vec3, b: Vec3): boolean {
  if (a[1] < 0 || b[1] < 0) return true;
  const d = sub(b, a);
  for (const k of world.blocks) {
    // (The stretch of the line inside the block's slabs, if any.)
    let t0 = 0, t1 = 1;
    for (let i = 0; i < 3 && t0 <= t1; i++) {
      if (Math.abs(d[i]) < 1e-9) { if (a[i] < k.min[i] || a[i] > k.max[i]) t0 = 2; continue; }
      const u = (k.min[i] - a[i]) / d[i], v = (k.max[i] - a[i]) / d[i];
      t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
    }
    if (t0 <= t1) return true;
  }
  return false;
}

export class Gunners {
  readonly gunners: Gunner[] = [];
  readonly bolts: Bolt[] = [];
  /** Shots fired, and shots that found her. */
  fired = 0; hits = 0;

  /** One to a rooftop, on buildings tall and broad enough to stand on, spread about the world (not the tower she starts on, or the platforms she lands on). */
  constructor(readonly world: World, count = 48, seed = 23) {
    let s = seed;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const roofs = world.blocks.filter((b) => {
      if (b.kind === 'platform') return false;
      const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], top = b.max[1];
      if (w < 8 || d < 8 || top < 30) return false;
      // (Nothing built on top of it where the gunner would stand.)
      const x = (b.min[0] + b.max[0]) / 2, z = (b.min[2] + b.max[2]) / 2;
      if (world.blocks.some((o) => o !== b && o.min[1] < top + 3 && o.max[1] > top + 0.1 && x > o.min[0] - 1 && x < o.max[0] + 1 && z > o.min[2] - 1 && z < o.max[2] + 1)) return false;
      return Math.hypot(x - world.spawn.pos[0], z - world.spawn.pos[2]) > 300;
    });
    // (Shuffled, then taken while they're not on top of each other.)
    for (let i = roofs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [roofs[i], roofs[j]] = [roofs[j], roofs[i]]; }
    for (const b of roofs) {
      if (this.gunners.length >= count) break;
      const pos: Vec3 = [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
      if (this.gunners.some((g) => Math.hypot(g.pos[0] - pos[0], g.pos[2] - pos[2]) < 260)) continue;
      this.gunners.push({ pos, block: b, yaw: rnd() * Math.PI * 2, aim: 0, cool: rnd() * RELOAD, sees: false, at: [pos[0], pos[1] + MUZZLE, pos[2] + 1], look: rnd() * 0.2, since: 99 });
    }
  }

  /** Where a gunner's weapon is. */
  muzzle(g: Gunner): Vec3 { return [g.pos[0], g.pos[1] + MUZZLE, g.pos[2]]; }

  /**
   * A step of time: they look, aim and fire, and the bolts fly. Returns the
   * velocity of a bolt that hit her this step (null: none did).
   */
  step(target: Target, dt: number): Vec3 | null {
    const fair = target.mode === 'flying' || target.mode === 'air';
    for (const g of this.gunners) {
      g.cool = Math.max(0, g.cool - dt);
      g.since += dt;
      const m = this.muzzle(g), to = sub(target.pos, m), d = len(to);
      if (!fair || d > GUNNER_RANGE) { g.sees = false; g.aim = Math.max(0, g.aim - dt * 2); continue; }
      // (A look every fifth of a second is plenty.)
      if ((g.look -= dt) <= 0) { g.look = 0.2; g.sees = !blocked(this.world, m, target.pos); }
      if (!g.sees) { g.aim = Math.max(0, g.aim - dt * 2); continue; }
      g.at = [...target.pos];
      g.yaw = Math.atan2(to[0], to[2]);
      g.aim = Math.min(1, g.aim + dt / AIM_TIME);
      if (g.aim >= 1 && g.cool <= 0) {
        // Fired at where she'll be when it gets there, if she holds her course.
        let t = d / BOLT_SPEED, lead: Vec3 = to;
        for (let i = 0; i < 3; i++) {
          lead = [to[0] + target.vel[0] * t, to[1] + target.vel[1] * t, to[2] + target.vel[2] * t];
          t = len(lead) / BOLT_SPEED;
        }
        const l = len(lead) || 1;
        this.bolts.push({ pos: m, vel: [(lead[0] / l) * BOLT_SPEED, (lead[1] / l) * BOLT_SPEED, (lead[2] / l) * BOLT_SPEED], life: BOLT_LIFE });
        this.fired++;
        g.cool = RELOAD; g.aim = 0; g.since = 0;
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
}
