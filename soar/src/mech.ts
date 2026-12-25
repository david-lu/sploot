/**
 * The mech: a walker that guards a broad rooftop alongside its crew. It can't be put down in one go.
 * Each of its parts has its own health and is knocked out on its own:
 *
 *   cannon  the rail cannon it carries in both hands. Bursts of heavy slugs. Gone, it fires no more.
 *   pod     the missile rack over its left. A pair of seekers at a time. Gone, no more of those.
 *   legL/R  one gone and it limps at under half its pace. Both gone and it's down on its haunches and can't stomp.
 *   core    in its chest, behind armour while any of the others still works. Once they're all out the
 *           doors fall away, and breaking the core is what destroys it.
 *
 * It is built to be the heaviest thing on a roof and the slowest to come about: a few of its slugs or one
 * salvo is the end of her, every part takes a beating to break, and its feet and hull turn at about 25 degrees
 * a second. The answer to it is to get round behind what it's pointing at.
 *
 * It walks the same kind of navigation grid as the soldiers (nav.ts), sampled for its own size, with no
 * leaps: it stays on its roof. It hears the crews' radio and puts its own sightings on it. Its bolts and
 * missiles fly with the soldiers' (npcs.ts), so they hit, sound and draw the same way.
 */
import { NavGrid, blockProbe, solidProbe, type NavAgent, type Route, type Search } from './nav';
import { FAR, GUNNER_RANGE, blocked, detectionTime, type Gunners, type Missile, type Target } from './npcs';
import type { Block, Vec3 } from './world';

/** Its height and half its breadth (m). */
export const MECH_HEIGHT = 4.5, MECH_GIRTH = 1.5;
/** One on every so many staffed roofs that are at least this broad (m) each way. */
export const MECH_EVERY = 4, MECH_ROOF = 36;
export const WALKER: NavAgent = { radius: MECH_GIRTH, height: MECH_HEIGHT, step: 0.9, speed: 2.4, leapUp: 0, leapAcross: 0, drop: 0, dropAcross: 0, leapSpeed: 0 };

export const PARTS = ['cannon', 'pod', 'legL', 'legR', 'core'] as const;
export type PartName = typeof PARTS[number];
export const PART_HP: Record<PartName, number> = { cannon: 5, pod: 4, legL: 5, legR: 5, core: 8 };
/** Seconds it reels when a part goes. */
export const STAGGER = 1.1;
/** The cannon: seconds to aim, bolts in a burst and between them, the reload, and each bolt's speed, life and cost. */
export const CANNON = { aim: 1.2, burst: 5, gap: 0.2, reload: 2.4, speed: 200, life: 2, cost: 0.3, spread: 0.012 };
/** The pod: seconds to lock, missiles in a salvo and between them, and the reload. */
export const POD = { lock: 1.6, salvo: 4, gap: 0.3, reload: 6 };
/** The stomp: how near (m) she has to be on foot, the wind-up (s), its reach, what it costs her and the rest after. */
export const STOMP = { range: 3.4, windup: 0.7, reach: 4.6, cost: 0.6, rest: 2.6 };
/**
 * How fast its feet and its hull come about (rad/s), and how far the hull can be turned off the feet. Slow on purpose:
 * on foot within a dozen metres she can run round it faster than it can follow.
 */
export const TURN = 0.45, AIM_TURN = 0.42, TWIST = 0.8;
const EYE = 3.7, PATROL = 7, HIPS = 0.9;

/**
 * Each part's box in the mech's own frame (+z ahead, +x its left): centre and half-size, fitted to the model
 * (scripts/bake-mech.py puts the weapons where these say). The weapons and the core turn with the hull, the
 * legs with the feet. The cannon is held in its hands and tips about `pivot`, the box and the muzzle with it.
 */
export const BOXES: Record<PartName, { at: Vec3; half: Vec3; hull: boolean; pivot?: Vec3 }> = {
  cannon: { at: [-0.1, 2.72, 2.45], half: [0.42, 0.42, 1.85], hull: true, pivot: [-0.1, 2.72, 1.05] },
  pod: { at: [1.0, 4.82, -0.5], half: [0.52, 0.46, 0.72], hull: true },
  legL: { at: [0.92, 1.5, 0.15], half: [0.56, 1.5, 0.86], hull: false },
  legR: { at: [-0.92, 1.5, 0.15], half: [0.56, 1.5, 0.86], hull: false },
  core: { at: [0, 3.7, -0.35], half: [1.0, 0.7, 1.3], hull: true },
};
/** How far ahead of the cannon's pivot its muzzle is. */
export const MUZZLE = 3.35;
/** How far the hull sinks once both legs are out: down onto its haunches, the core at the height of her head. */
export const KNEEL = 1.6;

export interface Part { hp: number; /** Seconds since it was last hit. */ struck: number }
export interface Mech {
  block: Block;
  /** Where it stands (at its feet), and the place it was first set down. Not `placed` until its roof is solid under it. */
  pos: Vec3; home: Vec3; placed: boolean;
  /** Heading of the feet and of the hull (radians about y, 0 along +z), and how far the weapons are raised. */
  yaw: number; aim: number; pitch: number;
  parts: Record<PartName, Part>;
  detection: number; hostile: boolean; sees: boolean;
  /** Where it's looking, and where she was last known to be (with how long ago). */
  at: Vec3; lastSeen: { pos: Vec3; age: number } | null;
  goal: [number, number] | null;
  route: Route | null; step: number; plan: Search | null; planned: number;
  wait: number;
  /** Metres walked, for the stride. Whether it moved last step. */
  walked: number; moving: boolean;
  cannon: { aim: number; burst: number; gap: number; cool: number; since: number };
  pod: { aim: number; left: number; gap: number; cool: number; missile: Missile | null; since: number };
  /** Seconds into a stomp (null: none), and until the next. */
  stomp: number | null; stompCool: number;
  stagger: number;
  /** Destroyed, and for how long. */
  down: boolean; wrecked: number;
  retry: number;
}
/** A part hit, broken (`broke`) or shrugging it off behind its armour (`deflected`). `final`: the mech went with it. */
export interface MechHit { mech: Mech; part: PartName; at: Vec3; broke: boolean; deflected: boolean; final: boolean }
export interface Stomp { at: Vec3; hurt: number; push: Vec3 }

const fresh = (): Record<PartName, Part> => Object.fromEntries(PARTS.map(p => [p, { hp: PART_HP[p], struck: 9 }])) as Record<PartName, Part>;
const turn = (from: number, to: number, most: number) => {
  const d = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + Math.max(-most, Math.min(most, d));
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const off = (a: number, b: number) => Math.abs(wrap(a - b));

export const armoured = (m: Mech) => PARTS.some(p => p !== 'core' && m.parts[p].hp > 0);
export const kneeling = (m: Mech) => !m.parts.legL.hp && !m.parts.legR.hp;
/** A part's centre in the world. */
export function partCentre(m: Mech, part: PartName, out: Vec3 = [0, 0, 0]): Vec3 {
  const b = BOXES[part], yaw = b.hull ? m.aim : m.yaw, s = Math.sin(yaw), c = Math.cos(yaw);
  let [x, y, z] = b.at;
  if (b.pivot) {
    // Tipped with the weapon about its pivot.
    const ly = y - b.pivot[1], lz = z - b.pivot[2], ps = Math.sin(m.pitch), pc = Math.cos(m.pitch);
    y = b.pivot[1] + ly * pc + lz * ps; z = b.pivot[2] - ly * ps + lz * pc;
  }
  out[0] = m.pos[0] + x * c + z * s;
  out[1] = m.pos[1] + y - (b.hull && kneeling(m) ? KNEEL : 0);
  out[2] = m.pos[2] - x * s + z * c;
  return out;
}

/** A mech asked for by name: this roof, and (where the floor is known, as on the gallery's decks) exactly where on it and facing which way. */
export interface MechSpot { block: Block; pos?: Vec3; yaw?: number }
const middle = (b: Block): Vec3 => [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];

export class Mechs {
  readonly mechs: Mech[] = [];
  /** Parts hit since the last step, for the sparks and the sound of it. */
  readonly hits: MechHit[] = [];
  /** Stomps that came down this step. */
  readonly stomps: Stomp[] = [];
  nav: NavGrid | null = null;
  private navFor: unknown;
  private clock = 0;
  private seed = 71;
  private rnd = () => (this.seed = (this.seed * 16807) % 2147483647) / 2147483647;
  destroyed = 0;

  /** Where each mech given a spot of its own stands. */
  private spots = new Map<Mech, MechSpot>();

  /** One on every so many broad, staffed roofs. Or, given `spots`, one at each of exactly those. */
  constructor(readonly crew: Gunners, every = MECH_EVERY, broad = MECH_ROOF, spots?: readonly MechSpot[]) {
    if (spots) {
      for (const spot of spots) {
        const m = this.make(spot.block, middle(spot.block), spot);
        this.spots.set(m, spot);
        this.mechs.push(m);
      }
      return;
    }
    let n = 0;
    for (const [b, team] of crew.rooftops) {
      if (Math.min(b.max[0] - b.min[0], b.max[2] - b.min[2]) < broad || team.length < 2) continue;
      if (n++ % every) continue;
      this.mechs.push(this.make(b, middle(b)));
    }
  }

  private make(block: Block, middle: Vec3, spot?: MechSpot): Mech {
    // (Given a place to stand, it stands there from the start: nothing to wait for, so it's there the moment
    // she arrives and again the moment she starts over.)
    const pos = spot?.pos ?? middle, yaw = spot?.pos ? spot.yaw ?? 0 : 0;
    return {
      block, pos: [...pos], home: [...pos], placed: !!spot?.pos, yaw, aim: yaw, pitch: 0, parts: fresh(),
      detection: 0, hostile: false, sees: false, at: [pos[0], pos[1] + EYE, pos[2] + 1], lastSeen: null,
      goal: null, route: null, step: 0, plan: null, planned: -9, wait: 2, walked: 0, moving: false,
      cannon: { aim: 0, burst: 0, gap: 0, cool: 1, since: 9 }, pod: { aim: 0, left: 0, gap: 0, cool: 2, missile: null, since: 9 },
      stomp: null, stompCool: 0, stagger: 0, down: false, wrecked: 0, retry: 0,
    };
  }

  reset() {
    this.mechs.forEach((m, i) => { this.mechs[i] = Object.assign(m, this.make(m.block, middle(m.block), this.spots.get(m))); });
    this.hits.length = this.stomps.length = 0;
    this.clock = 0; this.seed = 71; this.destroyed = 0;
    this.nav?.clear();
  }

  /** The grid for its size, over whatever is solid now. It shares the soldiers' news of collision changing. */
  private navigation(): NavGrid | null {
    const world = this.crew.world, solid = world.solid;
    if (this.navFor === (solid ?? world)) return this.nav;
    this.navFor = solid ?? world;
    this.nav = !solid ? new NavGrid(blockProbe(world, WALKER), WALKER)
      : solid.surfaces && solid.anythingIn && solid.roomFor ? new NavGrid(solidProbe(solid, WALKER), WALKER) : null;
    if (solid && this.nav) {
      const nav = this.nav, before = solid.onChange;
      solid.onChange = (min, max) => { before?.(min, max); nav.invalidate(min, max); };
    }
    return this.nav;
  }

  /** Set it down on its roof: the nearest place it fits to a spot off to one side of where the crew gathers. */
  private place(m: Mech, nav: NavGrid) {
    if (this.clock < m.retry) return;
    m.retry = this.clock + 0.5;
    const team = this.crew.rooftops.get(m.block) ?? [];
    // Where the walls are solid the roof's real height is where its crew has found footing.
    const stood = team.find(g => this.crew.grounded(g));
    const cx = (m.block.min[0] + m.block.max[0]) / 2, cz = (m.block.min[2] + m.block.max[2]) / 2;
    const out = Math.min(12, Math.min(m.block.max[0] - m.block.min[0], m.block.max[2] - m.block.min[2]) / 2 - 5);
    // A roof it holds alone (the gallery's) has no crew to go by: the floor under each place tried, then.
    const solid = this.crew.world.solid, alone = this.crew.onWalls && !team.length;
    if (this.crew.onWalls && !stood && !(alone && solid && solid.roofReady?.(m.block) !== false)) return;
    const level = stood ? stood.roofStart[1] : m.block.max[1];
    let waiting = false;
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4 + 0.4, x = cx + Math.cos(a) * out, z = cz + Math.sin(a) * out;
      const y = alone ? solid!.floorBelow(x, m.block.max[1] + 150, z) : level;
      if (y === null || y < m.block.max[1] - 4) continue;
      const id = nav.nearest(x, y, z, 3, 2.5);
      if (id === -2) { waiting = true; continue; }
      if (id < 0) continue;
      const p = nav.pos(id);
      if (team.some(g => Math.hypot(g.roofStart[0] - p[0], g.roofStart[2] - p[2]) < 4)) continue;
      m.pos = [...p]; m.home = [...p]; m.placed = true;
      m.yaw = m.aim = Math.atan2(p[0] - cx, p[2] - cz);
      return;
    }
    if (!waiting) m.retry = this.clock + 3;
  }

  private eye(m: Mech): Vec3 { return [m.pos[0], m.pos[1] + EYE - (kneeling(m) ? KNEEL : 0), m.pos[2]]; }

  /** Whether one is on its feet and there to be fought. */
  active(m: Mech) { return m.placed && !m.down; }

  step(target: Target, dt: number) {
    this.hits.length = this.stomps.length = 0;
    this.clock += dt;
    const nav = this.navigation();
    const fair = target.mode !== 'crashed' && !target.landing;
    let near = false;
    for (const m of this.mechs) {
      if (Math.hypot(m.pos[0] - target.pos[0], m.pos[2] - target.pos[2]) > GUNNER_RANGE * 1.5) continue;
      near = true;
      for (const p of PARTS) m.parts[p].struck += dt;
      m.cannon.since += dt; m.pod.since += dt;
      if (m.down) { m.wrecked += dt; continue; }
      if (!m.placed) { if (nav) this.place(m, nav); if (!m.placed) continue; }
      this.footing(m, nav, dt);
      if (m.stagger > 0) { m.stagger -= dt; m.cannon.aim = m.cannon.burst = m.pod.aim = 0; m.stomp = null; m.moving = false; continue; }
      this.observe(m, target, fair, dt);
      this.decide(m, target, dt);
      this.walk(m, nav, dt);
      if (fair) { this.fire(m, target, dt); this.tread(m, target, dt); }
    }
    if (near && nav) {
      nav.work(2);
      for (const m of this.mechs) if (m.plan && !m.plan.done) { if (m.plan.run(120)) { m.route = m.plan.route; m.step = 0; m.plan = null; } break; }
    }
  }

  /** Keep its feet on what's under them. */
  private footing(m: Mech, nav: NavGrid | null, dt: number) {
    const solid = this.crew.world.solid;
    if (solid) {
      const floor = solid.floorBelow(m.pos[0], m.pos[1] + 1.5, m.pos[2]);
      if (floor !== null && Math.abs(floor - m.pos[1]) < 2) m.pos[1] += (floor - m.pos[1]) * Math.min(1, dt * 10);
    } else if (nav) {
      const id = nav.at(m.pos[0], m.pos[1], m.pos[2], undefined, undefined, false);
      if (id >= 0) m.pos[1] = nav.pos(id)[1];
    }
  }

  private observe(m: Mech, target: Target, fair: boolean, dt: number) {
    const eye = this.eye(m), d = Math.hypot(target.pos[0] - eye[0], target.pos[1] - eye[1], target.pos[2] - eye[2]);
    m.sees = fair && d < GUNNER_RANGE && !blocked(this.crew.world, eye, target.pos);
    if (m.sees) {
      m.detection = Math.min(1, m.detection + dt / detectionTime(d));
      if (m.detection >= 1) m.hostile = true;
      m.at = [...target.pos];
      if (m.hostile) { m.lastSeen = { pos: [...target.pos], age: 0 }; this.crew.call(eye, m.block, target); }
      return;
    }
    if (!m.hostile) m.detection = Math.max(0, m.detection - dt / 2);
    const call = this.crew.heardAt(eye);
    if (call) { m.lastSeen = { pos: [...call.pos], age: 0 }; m.at = [...call.pos]; }
    else if (m.lastSeen && (m.lastSeen.age += dt) > 12) { m.lastSeen = null; m.hostile = false; m.detection = 0; m.goal = null; }
    if (!fair) { m.lastSeen = null; m.hostile = false; m.detection = 0; }
  }

  /** Where to stand: toward her along its own roof while there's word of her, else a slow round of its post. */
  private decide(m: Mech, target: Target, dt: number) {
    const b = m.block, inset = MECH_GIRTH + 1.5;
    if (m.stomp !== null) { m.goal = null; return; }
    if (m.lastSeen) {
      const [hx, , hz] = m.lastSeen.pos;
      const gap = Math.hypot(hx - m.pos[0], hz - m.pos[2]);
      // Near enough to bring everything to bear: it stands and fights. A good deal nearer and it will try to tread on her.
      const reach = target.mode === 'ground' ? STOMP.range - 0.6 : 14;
      if (gap < reach) { m.goal = null; return; }
      const x = Math.min(b.max[0] - inset, Math.max(b.min[0] + inset, hx)), z = Math.min(b.max[2] - inset, Math.max(b.min[2] + inset, hz));
      if (!m.goal || Math.hypot(m.goal[0] - x, m.goal[1] - z) > 2) this.head(m, x, z);
      return;
    }
    if (m.goal) return;
    if ((m.wait -= dt) > 0) return;
    m.wait = 4 + this.rnd() * 5;
    const a = this.rnd() * Math.PI * 2, r = 2 + this.rnd() * PATROL;
    this.head(m, Math.min(b.max[0] - inset, Math.max(b.min[0] + inset, m.home[0] + Math.cos(a) * r)), Math.min(b.max[2] - inset, Math.max(b.min[2] + inset, m.home[2] + Math.sin(a) * r)));
  }

  private head(m: Mech, x: number, z: number) {
    m.goal = [x, z]; m.route = null; m.plan = null;
  }

  private walk(m: Mech, nav: NavGrid | null, dt: number) {
    m.moving = false;
    const legs = (m.parts.legL.hp ? 1 : 0) + (m.parts.legR.hp ? 1 : 0);
    if (!m.goal || !nav || !legs) { if (!legs) m.goal = null; return; }
    const to: Vec3 = [m.goal[0], m.pos[1], m.goal[1]];
    if (!m.route && !m.plan) {
      const straight = nav.walkable(m.pos, to);
      if (straight) m.route = { steps: [{ pos: to }], complete: true, pending: false, cost: 0 };
      else if (straight === false && this.clock - m.planned > 1) {
        m.planned = this.clock;
        const search = nav.search(m.pos, to, 3, 2500);
        if (search) m.plan = search;
        else if (search === null) m.goal = null;
      }
      if (!m.route) return;
      m.step = 0;
    }
    // (Standing while a way round is worked out.)
    if (!m.route) return;
    const next = m.route.steps[m.step];
    if (!next) { m.goal = null; m.route = null; return; }
    const dx = next.pos[0] - m.pos[0], dz = next.pos[2] - m.pos[2], left = Math.hypot(dx, dz);
    const pace = WALKER.speed * (legs === 2 ? 1 : 0.42), go = pace * dt;
    if (left <= go) { m.step++; return; }
    // It turns its feet before it sets off, and never walks through what its own grid says is closed.
    const heading = Math.atan2(dx, dz);
    m.yaw = turn(m.yaw, heading, TURN * dt);
    if (off(m.yaw, heading) > 0.5) return;
    const x = m.pos[0] + (dx / left) * go, z = m.pos[2] + (dz / left) * go;
    if (nav.at(x, m.pos[1], z, undefined, undefined, false) === -1) { m.goal = null; m.route = null; return; }
    m.pos[0] = x; m.pos[2] = z;
    m.walked += go; m.moving = true;
  }

  private fire(m: Mech, target: Target, dt: number) {
    const eye = this.eye(m), to: Vec3 = [m.at[0] - eye[0], m.at[1] - eye[1], m.at[2] - eye[2]];
    const flat = Math.hypot(to[0], to[2]), d = Math.hypot(flat, to[1]) || 1;
    // The hull follows what it's watching: her, or where she was reported.
    if (m.sees || m.lastSeen) {
      const bearing = Math.atan2(to[0], to[2]);
      m.aim = turn(m.aim, bearing, AIM_TURN * dt);
      // Standing, its feet come round under the hull. Either way the hull only turns so far off them.
      // (With somewhere to walk to, walking turns them.)
      if (!m.goal && m.stomp === null && off(m.yaw, bearing) > 0.25) m.yaw = turn(m.yaw, bearing, TURN * dt);
      m.aim = m.yaw + Math.max(-TWIST, Math.min(TWIST, wrap(m.aim - m.yaw)));
      m.pitch += (Math.max(-0.6, Math.min(1.1, Math.atan2(to[1], Math.max(1, flat)))) - m.pitch) * Math.min(1, dt * 6);
    } else {
      m.aim = turn(m.aim, m.yaw, AIM_TURN * dt);
      m.pitch += (0 - m.pitch) * Math.min(1, dt * 3);
    }
    const engaged = m.sees && m.hostile, onHer = engaged && off(m.aim, Math.atan2(to[0], to[2])) < 0.2;
    const c = m.cannon, p = m.pod;
    c.cool = Math.max(0, c.cool - dt); p.cool = Math.max(0, p.cool - dt);
    if (!engaged) { c.burst = 0; p.left = 0; }
    if (m.parts.cannon.hp > 0) {
      if (c.burst === 0) {
        c.aim = onHer ? Math.min(1, c.aim + dt / CANNON.aim) : Math.max(0, c.aim - dt);
        if (c.aim >= 1 && c.cool <= 0) { c.burst = CANNON.burst; c.gap = 0; }
      }
      if (c.burst > 0 && (c.gap -= dt) <= 0) {
        const from = this.muzzle(m, 'cannon'), at: Vec3 = [target.pos[0] - from[0], target.pos[1] - from[1], target.pos[2] - from[2]];
        let t = d / CANNON.speed, lead = at;
        for (let i = 0; i < 3; i++) {
          lead = [at[0] + target.vel[0] * t, at[1] + target.vel[1] * t, at[2] + target.vel[2] * t];
          t = Math.hypot(...lead) / CANNON.speed;
        }
        const l = Math.hypot(...lead) || 1, wide = CANNON.spread * (1 + l / FAR) * l;
        const aim: Vec3 = [lead[0] + (this.rnd() - 0.5) * 2 * wide, lead[1] + (this.rnd() - 0.5) * 2 * wide, lead[2] + (this.rnd() - 0.5) * 2 * wide];
        const al = Math.hypot(...aim) || 1;
        this.crew.bolts.push({ pos: from, vel: [(aim[0] / al) * CANNON.speed, (aim[1] / al) * CANNON.speed, (aim[2] / al) * CANNON.speed], life: CANNON.life, cost: CANNON.cost });
        this.crew.shots.push(from);
        c.since = 0; c.gap = CANNON.gap;
        if (--c.burst === 0) { c.cool = CANNON.reload; c.aim = 0.2; }
      }
    }
    if (m.parts.pod.hp > 0) {
      // The seekers are for what the cannon can't keep up with: a flyer, or anything a long way off.
      const worth = onHer && (target.mode === 'flying' || d > 30);
      if (p.left === 0) {
        p.aim = worth ? Math.min(1, p.aim + dt / POD.lock) : Math.max(0, p.aim - dt);
        if (p.aim >= 1 && p.cool <= 0) { p.left = POD.salvo; p.gap = 0; }
      }
      if (p.left > 0 && (p.gap -= dt) <= 0) {
        this.crew.fireMissile(this.muzzle(m, 'pod', p.left % 2 ? 0.25 : -0.25), target, p);
        p.since = 0; p.gap = POD.gap;
        if (--p.left === 0) { p.cool = POD.reload; p.aim = 0; }
      }
    }
  }

  /** Where what a weapon fires leaves from: the cannon's muzzle, tipped with it, or the front of the rack. */
  muzzle(m: Mech, part: 'cannon' | 'pod', across = 0): Vec3 {
    const b = BOXES[part], s = Math.sin(m.aim), c = Math.cos(m.aim), drop = kneeling(m) ? KNEEL : 0;
    const [px, py, pz] = b.pivot ?? b.at, reach = b.pivot ? MUZZLE : b.half[2] + 0.3;
    const x = px + across, ahead = pz + reach * Math.cos(m.pitch), up = py + reach * Math.sin(m.pitch) - drop;
    return [m.pos[0] + x * c + ahead * s, m.pos[1] + up, m.pos[2] - x * s + ahead * c];
  }

  /** Anyone on foot at its feet gets a foot brought down beside them: a moment's warning, then the shock of it. */
  private tread(m: Mech, target: Target, dt: number) {
    m.stompCool = Math.max(0, m.stompCool - dt);
    const dx = target.pos[0] - m.pos[0], dz = target.pos[2] - m.pos[2], d = Math.hypot(dx, dz);
    const level = Math.abs(target.pos[1] - HIPS - m.pos[1]) < 1.6;
    if (m.stomp === null) {
      if (kneeling(m) || !m.hostile || m.stompCool > 0 || target.mode !== 'ground' || d > STOMP.range || !level) return;
      m.stomp = 0;
      return;
    }
    const before = m.stomp;
    m.stomp += dt;
    if (before < STOMP.windup && m.stomp >= STOMP.windup) {
      const near = Math.max(0, 1 - d / STOMP.reach), l = d || 1;
      const felt = level && target.mode === 'ground' && d < STOMP.reach && !target.executing;
      this.stomps.push({ at: [m.pos[0] + (dx / l) * Math.min(d, 1.4), m.pos[1], m.pos[2] + (dz / l) * Math.min(d, 1.4)], hurt: felt ? STOMP.cost * (0.5 + 0.5 * near) : 0, push: [(dx / l) * 7, 3, (dz / l) * 7] });
    }
    if (m.stomp >= STOMP.windup + 0.5) { m.stomp = null; m.stompCool = STOMP.rest; }
  }

  /**
   * What a shot along a ray meets first: the part, and how far along. Arms that are gone aren't there to hit.
   * A dead leg still stands in the way.
   */
  trace(origin: Vec3, dir: Vec3, distance: number): { mech: Mech; part: PartName; distance: number } | null {
    let best: { mech: Mech; part: PartName; distance: number } | null = null;
    for (const m of this.mechs) {
      if (!this.active(m)) continue;
      const rx = m.pos[0] - origin[0], rz = m.pos[2] - origin[2];
      if (Math.abs(rx) > distance + 4 || Math.abs(rz) > distance + 4) continue;
      const drop = kneeling(m) ? KNEEL : 0;
      for (const part of PARTS) {
        const b = BOXES[part];
        if (b.hull && part !== 'core' && !m.parts[part].hp) continue;
        // Into the part's frame: turned with the hull or the feet about the mech's own axis.
        const yaw = b.hull ? m.aim : m.yaw, s = Math.sin(yaw), c = Math.cos(yaw);
        const ox = origin[0] - m.pos[0], oz = origin[2] - m.pos[2];
        const hub = b.pivot ?? b.at;
        const o: Vec3 = [ox * c - oz * s - hub[0], origin[1] - m.pos[1] - hub[1] + (b.hull ? drop : 0), ox * s + oz * c - hub[2]];
        const v: Vec3 = [dir[0] * c - dir[2] * s, dir[1], dir[0] * s + dir[2] * c];
        if (b.pivot) {
          // (And tipped back level, for a weapon that's raised.)
          const ps = Math.sin(m.pitch), pc = Math.cos(m.pitch);
          [o[1], o[2]] = [o[1] * pc - o[2] * ps, o[1] * ps + o[2] * pc];
          [v[1], v[2]] = [v[1] * pc - v[2] * ps, v[1] * ps + v[2] * pc];
          for (let i = 0; i < 3; i++) o[i] -= b.at[i] - b.pivot[i];
        }
        let t0 = 0, t1 = best ? best.distance : distance, hit = true;
        for (let i = 0; i < 3 && hit; i++) {
          if (Math.abs(v[i]) < 1e-9) { hit = Math.abs(o[i]) <= b.half[i]; continue; }
          const a = (-b.half[i] - o[i]) / v[i], z = (b.half[i] - o[i]) / v[i];
          t0 = Math.max(t0, Math.min(a, z)); t1 = Math.min(t1, Math.max(a, z));
          hit = t0 <= t1;
        }
        if (hit) best = { mech: m, part, distance: t0 };
      }
    }
    return best;
  }

  /** Her own blow, from `at` along `dir`: the nearest part she can reach from the ground. Legs, and the hull once it's down on them. */
  strike(at: Vec3, dir: Vec3, reach: number): MechHit | null {
    let best: { mech: Mech; part: PartName; d: number } | null = null;
    const c: Vec3 = [0, 0, 0];
    for (const m of this.mechs) {
      if (!this.active(m) || Math.abs(m.pos[0] - at[0]) > 8 || Math.abs(m.pos[2] - at[2]) > 8) continue;
      for (const part of PARTS) {
        const b = BOXES[part];
        if (b.hull && part !== 'core' && !m.parts[part].hp) continue;
        partCentre(m, part, c);
        const dx = c[0] - at[0], dz = c[2] - at[2], d = Math.hypot(dx, dz), size = Math.max(b.half[0], b.half[2]);
        // (Within her reach across, in front of her, and no higher or lower than she can get a fist or a boot to.)
        if (d > reach + size || at[1] < c[1] - b.half[1] - 0.6 || at[1] > c[1] + b.half[1] + 0.6) continue;
        if (d > 0.3 && (dx * dir[0] + dz * dir[2]) / d < 0.3) continue;
        // (Something still working is worth hitting before something that's already out.)
        const k = d + (m.parts[part].hp ? 0 : 3);
        if (!best || k < best.d) best = { mech: m, part, d: k };
      }
    }
    return best ? this.damage(best.mech, best.part, partCentre(best.mech, best.part)) : null;
  }

  /** A hit on one part. The core shrugs it off while anything else still works; breaking it ends the mech. */
  damage(m: Mech, part: PartName, at: Vec3, amount = 1): MechHit {
    const p = m.parts[part];
    const hit: MechHit = { mech: m, part, at: [...at], broke: false, deflected: !p.hp || (part === 'core' && armoured(m)), final: false };
    this.hits.push(hit);
    if (m.down || hit.deflected) return hit;
    p.hp = Math.max(0, p.hp - amount);
    p.struck = 0;
    // Whatever hits it, it knows where from soon enough.
    m.detection = 1; m.hostile = true;
    if (p.hp) return hit;
    hit.broke = true;
    m.stagger = STAGGER;
    if (part === 'cannon') m.cannon.burst = 0;
    if (part === 'pod') m.pod.left = 0;
    if (part === 'core') { hit.final = true; m.down = true; m.wrecked = 0; m.goal = null; m.moving = false; this.destroyed++; }
    return hit;
  }

  /** Whether something of a given width at a point is inside one, and the way out of it across the ground. */
  touching(pos: Vec3, radius: number, foot: number, tall: number): { mech: Mech; push: [number, number] } | null {
    for (const m of this.mechs) {
      if (!m.placed) continue;
      const top = m.pos[1] + (m.down || kneeling(m) ? MECH_HEIGHT - KNEEL - (m.down ? 0.6 : 0) : MECH_HEIGHT);
      if (foot > top || foot + tall < m.pos[1]) continue;
      const dx = pos[0] - m.pos[0], dz = pos[2] - m.pos[2], d = Math.hypot(dx, dz), reach = radius + MECH_GIRTH * 0.85;
      if (d >= reach) continue;
      const k = d > 1e-4 ? (reach - d) / d : 0;
      return { mech: m, push: d > 1e-4 ? [dx * k, dz * k] : [reach, 0] };
    }
    return null;
  }
}
